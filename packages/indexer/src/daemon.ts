// The long-running daemon (SPECIFICATION.md §6.1, §6.2, §6.4, §6.5, §6.8).
//
// A serial job queue (reindex, product, estimate). Triggers never start a job directly; they call
// scheduleCheck(), which debounces, recomputes the repository fingerprint and queues a reindex
// only if it changed. Jobs run only while Agama is not busy with software (quiet period). When
// the stage leaves "configuring", the daemon deletes its data and exits (release).

import { stat } from "node:fs/promises";
import path from "node:path";
import { estimateFileName, FORMAT_VERSION, type InstallEstimate, type ProductInfo } from "@aps/shared";
import { AgamaClient, EventStream, softwareBusy, type AgamaEvent, type AgamaStatus } from "./agama-client.ts";
import type { Options } from "./cli.ts";
import {
  estimateIdOf,
  exactModeEnabled,
  inrArgs,
  parseSolverResult,
  parseZypperXml,
  publishEstimate,
  readSolverResult,
  runZypper,
  systemSupplementPackages,
  zypperArgs,
  zypperInputs,
  type ZypperResult,
} from "./estimate.ts";
import { generationId, publishProduct } from "./indexer.ts";
import { BOOTSTRAP_ATTEMPTS, removeBootstrapEntry } from "./bootstrap-entry.ts";
import { log } from "./log.ts";
import { loadProduct } from "./product.ts";
import { discoverRepos, rawDir, reposDir, type Discovery } from "./repos.ts";
import { patchIndexHtml } from "./ui-extension.ts";
import { PathWatcher } from "./watch.ts";
import { reindexInChild } from "./worker.ts";
import { ensureDataSymlink, readJsonGz, readManifest, releaseData, StatusWriter } from "./writer.ts";

export const DEBOUNCE_MS = 1000;
/** Retry interval while Agama is busy or unreachable. */
const BUSY_RETRY_MS = 2000;
/** Exact mode: without a new solver.result this long after a proposal, use zypper once (§6.4). */
export const TESTCASE_WAIT_MS = Number(process.env["APS_TEST_TESTCASE_WAIT_MS"] ?? 10_000);
/** zypper reruns without the names it did not find. */
const MAX_ZYPPER_RERUNS = 3;
/** §6.7: how often to check whether Agama is idle before removing the bootstrap entry. */
const BOOTSTRAP_POLL_MS = 1000;
/** §6.6: coalesces the events of a web UI update before checking index.html. */
export const UI_CHECK_DEBOUNCE_MS = 300;

type Job = "reindex" | "product" | "estimate";
const JOB_ORDER: Job[] = ["reindex", "product", "estimate"];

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
  private readonly retryTimers = new Map<Job, NodeJS.Timeout>();
  /** Exact mode: the zypper fallback for a proposal without a new solver.result. */
  private fallbackTimer: NodeJS.Timeout | undefined;
  private fallbackDue = false;
  /** When Agama last started a software proposal (Date.now()). */
  private proposalStartedAt: number | undefined;
  private readonly queue = new Set<Job>();
  private running: Promise<void> | undefined;
  private jobAbort: AbortController | undefined;
  private released = false;
  private stopped = false;
  /** Fingerprint of the last reindex attempt (successful or failed). */
  private indexedFingerprint: string | undefined;
  /** Product id/mode of the published product file. */
  private publishedProductKey: string | undefined;
  /** Id of the installation set in status.json. */
  private estimateId: string | undefined;
  /** §6.4.1: what `zypper inr` selects for this system, per generation. */
  private systemSupplements: { generation: string; names: string[] } | undefined;
  private bootstrapPending = false;
  private bootstrapRunning: Promise<void> | undefined;
  private uiCheckTimer: NodeJS.Timeout | undefined;
  private uiChecking: Promise<void> | undefined;
  private uiCheckAgain = false;
  /** The last result of the index.html check that was logged, so that it is logged once. */
  private uiLogged: string | undefined;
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
    await this.status.update({
      state: "starting",
      message: "Waiting for the Agama API",
      ...(this.opts.noEstimate ? { estimateState: "disabled" as const } : {}),
    });
    try {
      await ensureDataSymlink(this.opts.webUi, this.opts.out);
    } catch (e) {
      log.warn(`cannot create the data symlink: ${String(e)}`);
    }
    // §6.6: before Agama is up, so that the first page load at boot gets the card already.
    if (!this.opts.noUiExtension) {
      await this.checkUiExtension("startup");
      if (process.env["APS_TEST_NO_WATCH"] !== "1") {
        const w = new PathWatcher(this.opts.webUi, path.dirname(this.opts.webUi), (reason) =>
          this.scheduleUiCheck(reason),
        );
        this.watchers.push(w);
        await w.start();
      }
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
    this.scheduleBootstrapRemoval("startup");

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
        // Short: at boot (DUD, §7.2) the unit starts before Agama's API is up.
        delay = Math.min(delay * 2, 5000);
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
        if (e.task?.name === "software_config") this.proposalStartedAt = Date.now();
        if (e.task?.name === "software_config" || e.task?.scope === "software") this.abortForAgama("task started");
        return;
      case "ProgressChanged":
        if (e.progress?.scope === "software") this.abortForAgama("software progress");
        return;
      case "TaskFinished":
        // Every config apply runs the pre-scripts; a profile may have added the entry again.
        if (e.task?.name === "pre_scripts") this.scheduleBootstrapRemoval("pre_scripts finished");
        if (e.task?.name === "software_config") {
          // The installation set first: its latency is visible on the page (§9).
          this.enqueue("estimate");
          this.scheduleCheck("event:TaskFinished");
        }
        return;
      case "ProposalChanged":
        if (e.scope === "software") this.enqueue("estimate");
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
    this.scheduleUiCheck("poll");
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
        // Reindex first: it also publishes the product; the estimate refers to the generation.
        const job = JOB_ORDER.find((j) => this.queue.has(j))!;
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
      else if (job === "product") await this.updateProduct();
      else await this.estimate(abort.signal);
    } catch (e) {
      if (abort.signal.aborted) {
        if (abort.signal.reason instanceof AbortedByAgama && !this.released) this.retryLater(job);
        return;
      }
      const message = e instanceof Error ? e.message : String(e);
      log.error(`${job} failed: ${message}`);
      if (job === "estimate") {
        await this.status.update({
          ...(this.status.current.state === "estimating" ? { state: "ready" as const } : {}),
          estimateState: "failed",
        });
      } else await this.status.update({ state: "error", message: `${job} failed: ${message}` });
    } finally {
      if (this.jobAbort === abort) this.jobAbort = undefined;
    }
  }

  private retryLater(job: Job): void {
    clearTimeout(this.retryTimers.get(job));
    this.retryTimers.set(
      job,
      setTimeout(() => {
        this.retryTimers.delete(job);
        if (job === "reindex") this.scheduleCheck("retry");
        else this.enqueue(job);
      }, BUSY_RETRY_MS),
    );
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
    // The installation set refers to the generation (and to the repositories zypper reads).
    this.enqueue("estimate");
  }

  /** §6.4: the installation set, exact from Agama's testcase or estimated with zypper. */
  private async estimate(signal: AbortSignal): Promise<void> {
    if (this.opts.noEstimate) return;
    // Without repositories (Agama restarted, product changed) the published generation is stale.
    if (this.status.current.state === "waiting-for-repos") return;
    const manifest = await readManifest(this.opts.out);
    if (!manifest) return;
    const generation = manifest.generation;

    if (await exactModeEnabled(this.opts.cmdlineFile)) {
      const testcase = await readSolverResult(this.opts.testcaseDir);
      // Agama writes it during the proposal, before TaskFinished (§2.13).
      const fresh =
        testcase && (this.proposalStartedAt === undefined || testcase.mtimeMs >= this.proposalStartedAt - 1000);
      if (testcase && fresh) {
        this.clearFallback();
        await this.publishExact(testcase.text, generation, signal);
        return;
      }
      if (!this.fallbackDue) {
        this.armFallback();
        return;
      }
      this.fallbackDue = false;
      log.warn(`no new ${this.opts.testcaseDir}/solver.result after the proposal; estimating with zypper`);
    }
    await this.publishZypper(generation, signal);
  }

  private armFallback(): void {
    if (this.fallbackTimer) return;
    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = undefined;
      this.fallbackDue = true;
      this.enqueue("estimate");
    }, TESTCASE_WAIT_MS);
  }

  private clearFallback(): void {
    clearTimeout(this.fallbackTimer);
    this.fallbackTimer = undefined;
    this.fallbackDue = false;
  }

  private async usedSpaceKiB(signal: AbortSignal): Promise<number | undefined> {
    try {
      return (await this.client.getProposal(signal)).software?.usedSpace;
    } catch (e) {
      log.debug(`GET /api/proposal: ${String(e)}`);
      return undefined;
    }
  }

  private async publishExact(text: string, generation: string, signal: AbortSignal): Promise<void> {
    const id = estimateIdOf("agama-testcase", generation, text);
    if (id === this.estimateId) return;
    const t0 = Date.now();
    const set = parseSolverResult(text);
    if (set.ignored) log.debug(`solver.result: ${set.ignored} lines ignored`);
    const usedSpace = await this.usedSpaceKiB(signal);
    const estimate: InstallEstimate = {
      formatVersion: FORMAT_VERSION,
      id,
      source: "agama-testcase",
      generation,
      computedAt: new Date().toISOString(),
      durationMs: 0,
      result: set.problems.length ? "conflict" : "ok",
      ...(set.problems.length ? { problems: set.problems } : {}),
      packages: set.packages,
      patterns: set.patterns,
      products: set.products,
      ...(usedSpace !== undefined ? { agamaUsedSpaceKiB: usedSpace } : {}),
    };
    estimate.durationMs = Date.now() - t0;
    await this.publish(estimate);
  }

  private async publishZypper(generation: string, signal: AbortSignal): Promise<void> {
    const [config, proposal, product] = await Promise.all([
      this.client.getConfig(signal),
      this.client.getProposal(signal),
      this.currentProduct(),
    ]);
    const states = proposal.software?.patterns ?? {};
    const command = process.env["APS_TEST_ZYPPER"] ?? "zypper";
    const onlyRequired = config.software?.onlyRequired ?? false;
    const inputs = zypperInputs(
      product?.info,
      {
        packages: config.software?.packages ?? [],
        onlyRequired,
        patterns: Object.keys(states).filter((p) => states[p] === "user" || states[p] === "auto"),
      },
      onlyRequired ? [] : await this.systemSupplementsOf(generation, command, signal),
    );
    const id = estimateIdOf("zypper-dry-run", generation, JSON.stringify(inputs));
    if (id === this.estimateId) return;
    const kept = await readJsonGz<InstallEstimate>(path.join(this.opts.out, estimateFileName(id))).catch(
      () => undefined,
    );
    if (kept) {
      // The same inputs as before (for example a selection that was undone): reuse the file.
      this.estimateId = id;
      await this.status.update({ estimateId: id, estimateState: kept.result, estimateSource: kept.source });
      log.info(`installation set ${id} reused`);
      return;
    }

    // "estimating" only replaces "ready": an error or another state stays visible.
    const busyState = this.status.current.state === "ready" ? { state: "estimating" as const } : {};
    await this.status.update({ ...busyState, estimateState: "pending" });
    const t0 = Date.now();
    const skip = new Set<string>();
    const dropped = new Set<string>();
    let result: ZypperResult;
    for (let run = 0; ; run++) {
      const args = zypperArgs(this.opts.root, inputs, new Set([...skip, ...dropped]));
      const { code, stdout } = await runZypper(command, args, signal);
      const parsed = parseZypperXml(stdout, code);
      result = parsed;
      if (run >= MAX_ZYPPER_RERUNS) break;
      if (code === 104 && parsed.notFound.length) {
        for (const name of parsed.notFound) skip.add(name);
        continue;
      }
      // A system supplement is only a weak dependency for Agama: leave out the ones in conflicts.
      const conflicting = inputs.systemSupplements.filter(
        (n) => !dropped.has(n) && parsed.problems.some((p) => p.includes(n)),
      );
      if (code === 4 && conflicting.length) {
        log.info(`installation set without ${conflicting.join(", ")} (conflicts with the selection)`);
        for (const name of conflicting) dropped.add(name);
        continue;
      }
      break;
    }
    const outcome =
      result.exitCode === 0 ? "ok" : result.exitCode === 4 && result.problems.length ? "conflict" : "failed";
    const estimate: InstallEstimate = {
      formatVersion: FORMAT_VERSION,
      id,
      source: "zypper-dry-run",
      generation,
      computedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
      result: outcome,
      ...(result.problems.length ? { problems: result.problems } : {}),
      ...(outcome === "failed"
        ? {
            message:
              [...result.errors, ...result.notFound.map((n) => `No provider of '${n}' found.`)].join("\n") ||
              `zypper exited with ${result.exitCode}`,
          }
        : {}),
      inputs: {
        ...inputs,
        systemSupplements: inputs.systemSupplements.filter((n) => !dropped.has(n)),
        skippedUnknown: [...skip].sort(),
      },
      packages: result.packages,
      patterns: result.patterns,
      products: result.products,
      ...(result.downloadSize !== undefined ? { downloadSize: result.downloadSize } : {}),
      ...(result.installedSize !== undefined ? { installedSize: result.installedSize } : {}),
      ...(proposal.software?.usedSpace !== undefined ? { agamaUsedSpaceKiB: proposal.software.usedSpace } : {}),
    };
    await this.publish(estimate);
  }

  /**
   * §6.4.1: the packages `zypper inr` selects for the system's hardware, file systems and
   * languages. They depend on the machine and the repositories only, so they are computed once per
   * generation. Without them the estimate is still useful, so a failure only logs a warning.
   */
  private async systemSupplementsOf(generation: string, command: string, signal: AbortSignal): Promise<string[]> {
    if (this.systemSupplements?.generation === generation) return this.systemSupplements.names;
    const t0 = Date.now();
    let names: string[] = [];
    try {
      const { code, stdout } = await runZypper(command, inrArgs(this.opts.root), signal);
      const candidates = parseZypperXml(stdout, code).packages.map((p) => p.name);
      if (code === 0)
        names = await systemSupplementPackages(candidates, path.join(this.opts.out, generation, "details"));
      else log.warn(`zypper inr exited with ${code}; estimating without hardware and language packages`);
    } catch (e) {
      if (signal.aborted) throw e;
      log.warn(`zypper inr failed: ${(e as Error).message}; estimating without hardware and language packages`);
    }
    this.systemSupplements = { generation, names };
    log.info(`system supplements: ${names.join(", ") || "none"} (${Date.now() - t0} ms)`);
    return names;
  }

  private async publish(estimate: InstallEstimate): Promise<void> {
    const bytes = await publishEstimate(this.opts.out, estimate);
    this.estimateId = estimate.id;
    await this.status.update({
      ...(this.status.current.state === "estimating" ? { state: "ready" as const } : {}),
      estimateId: estimate.id,
      estimateState: estimate.result,
      estimateSource: estimate.source,
    });
    log.info(
      `published installation set ${estimate.id} (${estimate.source === "agama-testcase" ? "exact" : "zypper"}): ` +
        `${estimate.packages.length} packages, ${estimate.result}, ${estimate.durationMs} ms, ${(bytes / 1024).toFixed(0)} KiB`,
    );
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

  /** §6.6: self-healing; a replaced web UI package gets the script tag again. */
  private scheduleUiCheck(reason: string): void {
    if (this.opts.noUiExtension || this.released || this.stopped || this.uiCheckTimer) return;
    this.uiCheckTimer = setTimeout(() => {
      this.uiCheckTimer = undefined;
      void this.checkUiExtension(reason);
    }, UI_CHECK_DEBOUNCE_MS);
  }

  private async checkUiExtension(reason: string): Promise<void> {
    if (this.uiChecking) {
      this.uiCheckAgain = true;
      return this.uiChecking;
    }
    this.uiChecking = (async () => {
      do {
        this.uiCheckAgain = false;
        let result: string;
        try {
          result = await patchIndexHtml(this.opts.webUi);
        } catch (e) {
          result = `error: ${(e as Error).message}`;
        }
        this.logUiResult(result, reason);
      } while (this.uiCheckAgain && !this.released && !this.stopped);
    })().finally(() => (this.uiChecking = undefined));
    return this.uiChecking;
  }

  private logUiResult(result: string, reason: string): void {
    const file = path.join(this.opts.webUi, "index.html");
    if (result === "patched") log.info(`added the UI extension to ${file} (${reason})`);
    else if (result === "unchanged") log.debug(`${file} has the UI extension (${reason})`);
    else if (result !== this.uiLogged) {
      if (result === "no-index") log.info(`no ${file} yet; the UI extension is added when it appears`);
      else if (result === "no-script")
        log.warn(`${path.join(this.opts.webUi, "packages/ui-extension.js")} is missing; ${file} is not modified`);
      else if (result === "no-head") log.warn(`${file} has no </head>; the UI extension is not added`);
      else log.warn(`cannot add the UI extension to ${file}: ${result.slice("error: ".length)}`);
    }
    this.uiLogged = result;
  }

  /** §6.7: remove the bootstrap pre-script from the config once Agama is idle. */
  private scheduleBootstrapRemoval(reason: string): void {
    if (!this.opts.removeBootstrapEntry || this.released || this.stopped) return;
    log.debug(`bootstrap entry check: ${reason}`);
    this.bootstrapPending = true;
    this.bootstrapRunning ??= this.bootstrapLoop().finally(() => (this.bootstrapRunning = undefined));
  }

  private async bootstrapLoop(): Promise<void> {
    const name = this.opts.removeBootstrapEntry!;
    while (this.bootstrapPending && !this.released && !this.stopped) {
      // Idle: the config apply that ran the bootstrap script (or any other one) has finished, so
      // the change does not start an apply while another one runs (§6.7).
      const status = await this.client.getStatus().catch(() => undefined);
      if (!status || status.tasks.length > 0 || status.progresses.length > 0) {
        await new Promise((r) => setTimeout(r, BOOTSTRAP_POLL_MS).unref());
        continue;
      }
      if (status.stage !== "configuring") return;
      this.bootstrapPending = false;
      try {
        const result = await removeBootstrapEntry(this.client, name);
        if (result === "removed") {
          log.info(`removed the bootstrap entry "${name}" from the config`);
          await this.status.update({ bootstrapEntryRemoved: true });
        } else if (result === "failed") {
          log.warn(`the bootstrap entry "${name}" stays in the config: it was added again ${BOOTSTRAP_ATTEMPTS} times`);
        } else log.debug(`no bootstrap entry "${name}" in the config`);
      } catch (e) {
        log.warn(`cannot remove the bootstrap entry "${name}": ${(e as Error).message}`);
      }
    }
  }

  private shutdownTriggers(): void {
    clearTimeout(this.checkTimer);
    for (const t of this.retryTimers.values()) clearTimeout(t);
    this.retryTimers.clear();
    clearTimeout(this.fallbackTimer);
    clearTimeout(this.uiCheckTimer);
    this.uiCheckTimer = undefined;
    clearInterval(this.pollTimer);
    this.checkTimer = this.pollTimer = this.fallbackTimer = undefined;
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
