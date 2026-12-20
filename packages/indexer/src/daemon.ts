// The long-running daemon (SPECIFICATION.md §6.1, §6.2, §6.5, §6.8).
//
// A serial job queue (reindex, product). Triggers never start a job directly; they call
// scheduleCheck(), which debounces, recomputes the repository fingerprint and queues a reindex
// only if it changed. Jobs run only while Agama is not busy with software (quiet period). When
// the stage leaves "configuring", the daemon deletes its data and exits (release).

import { stat } from "node:fs/promises";
import path from "node:path";
import type { ProductInfo } from "@aps/shared";
import { AgamaClient, EventStream, softwareBusy, type AgamaEvent, type AgamaStatus } from "./agama-client.ts";
import type { Options } from "./cli.ts";
import { generationId, publishProduct } from "./indexer.ts";
import { log } from "./log.ts";
import { loadProduct } from "./product.ts";
import { discoverRepos, rawDir, reposDir, type Discovery } from "./repos.ts";
import { PathWatcher } from "./watch.ts";
import { reindexInChild } from "./worker.ts";
import { ensureDataSymlink, readManifest, releaseData, StatusWriter } from "./writer.ts";

export const DEBOUNCE_MS = 1000;
/** Retry interval while Agama is busy or unreachable. */
const BUSY_RETRY_MS = 2000;

type Job = "reindex" | "product";

class AbortedByAgama extends Error {}

export interface DaemonDeps {
  /** Called once when the daemon wants the process to end. */
  exit: (code: number) => void;
}

export class Daemon {
  private readonly opts: Options;
  private readonly version: string;
  private readonly deps: DaemonDeps;
  private readonly status: StatusWriter;
  private readonly client: AgamaClient;
  private events: EventStream | undefined;
  private watchers: PathWatcher[] = [];
  private pollTimer: NodeJS.Timeout | undefined;
  private checkTimer: NodeJS.Timeout | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  private readonly queue = new Set<Job>();
  private running: Promise<void> | undefined;
  private jobAbort: AbortController | undefined;
  private released = false;
  private stopped = false;
  /** Fingerprint of the last reindex attempt (successful or failed). */
  private indexedFingerprint: string | undefined;
  /** Product id/mode of the published product file. */
  private publishedProductKey: string | undefined;
  /** Number of fingerprint checks, for tests and debug logs. */
  checks = 0;

  constructor(opts: Options, version: string, deps: DaemonDeps) {
    this.opts = opts;
    this.version = version;
    this.deps = deps;
    this.status = new StatusWriter(opts.out, version);
    this.client = new AgamaClient(opts.agamaUrl, opts.tokenFile);
  }

  async run(): Promise<void> {
    await this.status.update({ state: "starting", message: "Waiting for the Agama API" });
    if (!this.opts.noUiExtension || this.opts.removeBootstrapEntry || !this.opts.noEstimate) {
      log.info("not implemented yet: installation set (M4), UI extension (M5a), bootstrap entry removal");
    }
    try {
      await ensureDataSymlink(this.opts.webUi, this.opts.out);
    } catch (e) {
      log.warn(`cannot create the data symlink: ${String(e)}`);
    }

    // Wait for Agama; a daemon started outside "configuring" exits at once (§6.1).
    const status = await this.waitForAgama();
    if (this.stopped) return;
    if (status.stage !== "configuring") {
      log.info(`Agama is in stage "${status.stage}", nothing to do`);
      await this.release(`stage ${status.stage}`);
      return;
    }

    this.events = new EventStream(this.client, {
      onOpen: () => void this.onConnect(),
      onEvent: (e) => this.onEvent(e),
    });
    this.events.start();

    const root = this.opts.root;
    const stopAt = path.dirname(root);
    // Tests disable layer 2 to check that the safety poll alone detects changes.
    const watchDirs = process.env["APS_TEST_NO_WATCH"] === "1" ? [] : [rawDir(root), reposDir(root)];
    for (const dir of watchDirs) {
      const w = new PathWatcher(dir, stopAt, (reason) => this.scheduleCheck(reason));
      this.watchers.push(w);
      await w.start();
    }
    this.pollTimer = setInterval(() => void this.poll(), this.opts.pollInterval);
    this.scheduleCheck("startup");
  }

  /** SIGTERM: stop without deleting anything (systemd removes the runtime directory). */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.shutdownTriggers();
    this.jobAbort?.abort(new Error("stopping"));
    await this.running?.catch(() => undefined);
  }

  private async waitForAgama(): Promise<AgamaStatus> {
    let delay = 1000;
    let logged = false;
    for (;;) {
      try {
        return await this.client.getStatus();
      } catch (e) {
        if (!logged) log.info(`waiting for the Agama API at ${this.client.baseUrl}: ${String(e)}`);
        logged = true;
        if (this.stopped) throw e;
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 30_000);
      }
    }
  }

  private async onConnect(): Promise<void> {
    // A reconnect may follow an Agama restart (wiped zypp root) or a stage change we missed.
    if (await this.checkStage()) this.scheduleCheck("ws-connect");
  }

  /** Returns false if the daemon released its data because the stage is not "configuring". */
  private async checkStage(): Promise<boolean> {
    if (this.released) return false;
    try {
      const status = await this.client.getStatus();
      if (status.stage !== "configuring") {
        await this.release(`stage ${status.stage}`);
        return false;
      }
    } catch (e) {
      log.debug(`GET /api/status: ${String(e)}`);
    }
    return true;
  }

  private onEvent(e: AgamaEvent): void {
    if (this.released) return;
    switch (e.type) {
      case "StageChanged":
        if (e.stage !== "configuring") void this.release(`stage ${e.stage}`);
        return;
      case "TaskStarted":
        if (e.task?.name === "software_config" || e.task?.scope === "software") this.abortForAgama("task started");
        return;
      case "ProgressChanged":
        if (e.progress?.scope === "software") this.abortForAgama("software progress");
        return;
      case "TaskFinished":
        if (e.task?.name === "software_config") this.scheduleCheck("event:TaskFinished");
        return;
      case "SystemChanged":
      case "ProgressFinished":
        if (e.scope === "software") this.scheduleCheck(`event:${e.type}`);
        return;
      case "ConfigChanged":
        if (e.scope === "software" || e.scope === "product") {
          this.enqueue("product");
          this.scheduleCheck("event:ConfigChanged");
        }
        return;
    }
  }

  /** Agama started working on software: abort a running reindex, it is retried afterwards. */
  private abortForAgama(reason: string): void {
    if (this.jobAbort && !this.jobAbort.signal.aborted) {
      log.info(`Agama is busy (${reason}); aborting the running job`);
      this.jobAbort.abort(new AbortedByAgama(reason));
    }
  }

  private async poll(): Promise<void> {
    if (this.released) return;
    if (!(await this.checkStage())) return;
    for (const w of this.watchers) await w.check();
    this.scheduleCheck("poll");
  }

  /** Coalesces triggers within DEBOUNCE_MS, then compares the fingerprint (§6.2). */
  scheduleCheck(reason: string): void {
    if (this.released || this.stopped) return;
    log.debug(`check requested: ${reason}`);
    if (this.checkTimer) return;
    this.checkTimer = setTimeout(() => {
      this.checkTimer = undefined;
      this.enqueue("reindex");
    }, DEBOUNCE_MS);
  }

  private enqueue(job: Job): void {
    if (this.released || this.stopped) return;
    this.queue.add(job);
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = (async () => {
      while (this.queue.size > 0 && !this.released && !this.stopped) {
        // Reindex first: it also publishes the product.
        const job: Job = this.queue.has("reindex") ? "reindex" : "product";
        this.queue.delete(job);
        await this.runJob(job);
      }
    })().finally(() => (this.running = undefined));
    return this.running;
  }

  private async runJob(job: Job): Promise<void> {
    // Quiet period: wait while Agama works on software.
    let status: AgamaStatus;
    try {
      status = await this.client.getStatus();
    } catch (e) {
      log.debug(`GET /api/status: ${String(e)}; retrying`);
      this.retryLater(job);
      return;
    }
    if (status.stage !== "configuring") {
      // Not awaited: release() waits for the running job, which is this one.
      void this.release(`stage ${status.stage}`);
      return;
    }
    if (softwareBusy(status)) {
      log.debug(`Agama is busy with software; ${job} deferred`);
      this.retryLater(job);
      return;
    }

    const abort = new AbortController();
    this.jobAbort = abort;
    try {
      if (job === "reindex") await this.reindexIfChanged(abort.signal);
      else await this.updateProduct();
    } catch (e) {
      if (abort.signal.aborted) {
        if (abort.signal.reason instanceof AbortedByAgama && !this.released) this.retryLater(job);
        return;
      }
      const message = e instanceof Error ? e.message : String(e);
      log.error(`${job} failed: ${message}`);
      await this.status.update({ state: "error", message: `${job} failed: ${message}` });
    } finally {
      if (this.jobAbort === abort) this.jobAbort = undefined;
    }
  }

  private retryLater(job: Job): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (job === "reindex") this.scheduleCheck("retry");
      else this.enqueue(job);
    }, BUSY_RETRY_MS);
  }

  private async reindexIfChanged(signal: AbortSignal): Promise<void> {
    this.checks++;
    log.debug(`fingerprint check #${this.checks}`);
    const discovery: Discovery = await discoverRepos(this.opts.root);
    if (discovery.fingerprint === this.indexedFingerprint) {
      log.debug("repositories unchanged");
      return;
    }
    const manifest = await readManifest(this.opts.out);
    if (manifest && (await this.isCurrent(manifest.generation, discovery))) {
      // Restarted after a crash (RuntimeDirectoryPreserve=restart): the data is up to date.
      this.indexedFingerprint = discovery.fingerprint;
      log.info(`generation ${manifest.generation} is up to date`);
      await this.status.update({ state: "ready", generation: manifest.generation });
      this.enqueue("product");
      return;
    }
    log.info(`repositories changed (${discovery.repos.length} repos); indexing`);
    await this.status.update({ state: "indexing", generation: manifest?.generation });
    const product = await this.currentProduct();
    // In a child process, so that its memory goes back to the system afterwards (§6.1).
    const result = await reindexInChild(
      {
        discovery,
        options: { out: this.opts.out, arch: this.opts.arch, daemonVersion: this.version, product: product?.info },
        debug: this.opts.debug,
      },
      signal,
    );
    this.indexedFingerprint = discovery.fingerprint;
    if (result.waiting) {
      log.info("no repository with metadata yet; waiting");
      await this.status.update({
        state: "waiting-for-repos",
        message: "Waiting for Agama to load the repositories",
        generation: manifest?.generation,
      });
      return;
    }
    this.publishedProductKey = product?.key;
    const m = result.manifest;
    log.info(
      `published generation ${m.generation}: ${m.packageCount} packages, ${(result.bytes / 1e6).toFixed(1)} MB` +
        `${result.written ? "" : " (reused)"}${result.withDeps ? "" : ", without dependency lists"}, ${result.durationMs} ms`,
    );
    await this.status.update({ state: "ready", generation: m.generation });
  }

  /** True if `generation` was built from exactly these repositories by this version. */
  private async isCurrent(generation: string, discovery: Discovery): Promise<boolean> {
    const candidates = [true, false].map((deps) =>
      generationId(this.version, this.opts.arch, deps, discovery.fingerprint),
    );
    if (!candidates.includes(generation)) return false;
    try {
      return (await stat(path.join(this.opts.out, generation, "index.json.gz"))).isFile();
    } catch {
      return false;
    }
  }

  private async currentProduct(): Promise<{ key: string; info: ProductInfo | undefined } | undefined> {
    let config;
    try {
      config = await this.client.getConfig();
    } catch (e) {
      log.debug(`GET /api/config: ${String(e)}`);
      return undefined;
    }
    const id = config.product?.id;
    const mode = config.product?.mode;
    const key = JSON.stringify([id ?? null, mode ?? null]);
    if (!id) return { key, info: undefined };
    return { key, info: await loadProduct(this.opts.productsDir, id, mode) };
  }

  private async updateProduct(): Promise<void> {
    const product = await this.currentProduct();
    if (!product || product.key === this.publishedProductKey) return;
    if (await publishProduct(this.opts.out, product.info)) {
      this.publishedProductKey = product.key;
      log.info(`published product ${product.info?.id ?? "(none)"}`);
    }
  }

  private shutdownTriggers(): void {
    clearTimeout(this.checkTimer);
    clearTimeout(this.retryTimer);
    clearInterval(this.pollTimer);
    this.checkTimer = this.retryTimer = this.pollTimer = undefined;
    this.events?.close();
    for (const w of this.watchers) w.close();
    this.watchers = [];
    this.queue.clear();
  }

  /** §6.8: abort, delete the published data, exit with status 0. */
  async release(reason: string): Promise<void> {
    if (this.released) return;
    this.released = true;
    log.info(`releasing the package data (${reason})`);
    this.shutdownTriggers();
    this.jobAbort?.abort(new Error("release"));
    await this.running?.catch(() => undefined);
    await this.status.disable();
    try {
      await releaseData(this.opts.out);
    } catch (e) {
      log.error(`cannot delete the data: ${String(e)}`);
    }
    log.info("package data deleted; exiting");
    this.deps.exit(0);
  }
}
