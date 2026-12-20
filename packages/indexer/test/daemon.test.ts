// Integration tests of the bundled daemon against a mock Agama and a fake zypp root
// (SPECIFICATION.md §14: change detection, quiet period, release on stage change).

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DaemonStatus, Manifest } from "@aps/shared";
import { FakeRoot, pkgs, readGz, sleep, tempDir, waitFor } from "./helpers.ts";
import { MockAgama } from "./mock-agama.ts";

const BUNDLE = path.resolve(import.meta.dirname, "../dist/indexer.mjs");

interface Running {
  child: ChildProcess;
  output: string[];
  exited: Promise<number | null>;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function setup(options: { stage?: string; env?: Record<string, string>; args?: string[] } = {}) {
  const dir = await tempDir();
  const root = await FakeRoot.create(dir);
  const out = path.join(dir, "run/data");
  const webUi = path.join(dir, "web_ui");
  await mkdir(path.join(webUi, "packages"), { recursive: true });
  const products = path.join(dir, "products.d");
  await mkdir(products);
  await writeFile(
    path.join(products, "tw.yaml"),
    "id: Tumbleweed\nsoftware:\n  mandatory_packages: [NetworkManager]\n  base_product: openSUSE\n",
  );
  const agama = new MockAgama();
  if (options.stage) agama.status.stage = options.stage;
  await agama.start();
  const tokenFile = path.join(dir, "token");
  await writeFile(tokenFile, `${agama.token}\n`);
  cleanups.push(async () => {
    await agama.close();
    await rm(dir, { recursive: true, force: true });
  });

  const start = (): Running => {
    const output: string[] = [];
    const child = spawn(
      process.execPath,
      [
        BUNDLE,
        "--root",
        root.root,
        "--out",
        out,
        "--web-ui",
        webUi,
        "--agama-url",
        agama.url,
        "--token-file",
        tokenFile,
        "--products-dir",
        products,
        "--arch",
        "x86_64",
        "--debug",
        ...(options.args ?? []),
      ],
      { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...options.env } },
    );
    for (const s of [child.stdout!, child.stderr!]) {
      s.setEncoding("utf8");
      let buf = "";
      s.on("data", (d: string) => {
        buf += d;
        const lines = buf.split("\n");
        buf = lines.pop()!;
        output.push(...lines);
      });
    }
    const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    cleanups.push(async () => {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await exited;
      }
    });
    return { child, output, exited };
  };

  const manifest = () => readGz<Manifest>(path.join(out, "manifest.json.gz"));
  const status = () => readGz<DaemonStatus>(path.join(out, "status.json.gz"));
  const published = (r: Running) => r.output.filter((l) => l.startsWith("published generation"));
  const checks = (r: Running) => r.output.filter((l) => l.includes("fingerprint check #")).length;
  return { dir, root, out, webUi, agama, start, manifest, status, published, checks };
}

describe("daemon", () => {
  it("publishes the data, links it into web_ui and follows repository changes", async () => {
    const t = await setup();
    await t.root.addRepo("oss", pkgs("a", 10));
    const d = t.start();
    const m1 = await waitFor(
      async () => (await t.status()).state === "ready" && (await t.manifest()),
      10_000,
      "first generation",
    );
    expect(m1.packageCount).toBe(10);
    expect(m1.files.product).toBeTruthy();
    expect(existsSync(path.join(t.webUi, "packages/data/manifest.json.gz"))).toBe(true);
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");

    // A new repository, announced the way Agama does it.
    await t.root.addRepo("update", pkgs("u", 3));
    t.agama.send({
      type: "TaskFinished",
      task: { id: 1, name: "software_config", description: "", scope: "software" },
      remaining: 0,
    });
    const m2 = await waitFor(
      async () => {
        const m = await t.manifest();
        return m.generation !== m1.generation && m;
      },
      10_000,
      "second generation",
    );
    expect(m2.packageCount).toBe(13);
    // Old generation kept as "previous".
    expect((await readdir(t.out)).filter((f) => /^[0-9a-f]{16}$/.test(f)).sort()).toEqual(
      [m1.generation, m2.generation].sort(),
    );
    expect(d.child.exitCode).toBeNull();
  });

  it("detects a directory swap through inotify while the WebSocket is down", async () => {
    const t = await setup();
    t.agama.refuseWs = true;
    await t.root.addRepo("oss", pkgs("a", 2));
    const d = t.start();
    const m1 = await waitFor(() => t.manifest(), 10_000, "first generation");
    const t0 = Date.now();
    await t.root.writeMetadata("oss", pkgs("a", 4)); // libzypp-style swap
    const m2 = await waitFor(
      async () => {
        const m = await t.manifest();
        return m.generation !== m1.generation && m;
      },
      5000,
      "generation after swap",
    );
    expect(m2.packageCount).toBe(4);
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(d.output.some((l) => l.includes("check requested: fs:"))).toBe(true);
  });

  it("re-arms after the zypp root is wiped and re-created", async () => {
    const t = await setup();
    t.agama.refuseWs = true;
    await t.root.addRepo("oss", pkgs("a", 2));
    t.start();
    const m1 = await waitFor(() => t.manifest(), 10_000, "first generation");
    await rm(t.root.root, { recursive: true });
    await sleep(300);
    await mkdir(path.join(t.root.root, "etc/zypp/repos.d"), { recursive: true });
    await mkdir(t.root.rawDir, { recursive: true });
    await t.root.addRepo("oss", pkgs("b", 5));
    const m2 = await waitFor(
      async () => {
        const m = await t.manifest();
        return m.generation !== m1.generation && m.packageCount === 5 && m;
      },
      8000,
      "generation after re-creation",
    );
    expect(m2.repositories.map((r) => r.alias)).toEqual(["oss"]);
  });

  it("coalesces a burst of events into one fingerprint check", async () => {
    const t = await setup();
    await t.root.addRepo("oss", pkgs("a", 2));
    const d = t.start();
    await waitFor(() => t.manifest(), 10_000, "first generation");
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");
    await sleep(1500);
    const before = t.checks(d);
    for (let i = 0; i < 100; i++) t.agama.send({ type: "SystemChanged", scope: "software" });
    await sleep(2500);
    expect(t.checks(d) - before).toBe(1);
  });

  it("waits while Agama is busy with software (quiet period)", async () => {
    const t = await setup();
    t.agama.status.progresses = [{ scope: "software", size: 3, steps: [], step: "Refreshing", index: 1 }];
    await t.root.addRepo("oss", pkgs("a", 2));
    const d = t.start();
    await sleep(3000);
    expect(t.published(d)).toEqual([]);
    t.agama.status.progresses = [];
    t.agama.send({ type: "ProgressFinished", scope: "software" });
    await waitFor(() => t.manifest(), 8000, "generation after the quiet period");
  });

  it("detects changes with the safety poll alone", async () => {
    const t = await setup({ env: { APS_TEST_NO_WATCH: "1" }, args: ["--poll-interval", "1"] });
    t.agama.refuseWs = true;
    await t.root.addRepo("oss", pkgs("a", 2));
    t.start();
    const m1 = await waitFor(() => t.manifest(), 10_000, "first generation");
    await t.root.writeMetadata("oss", pkgs("a", 3));
    await waitFor(async () => (await t.manifest()).generation !== m1.generation, 8000, "generation from the poll");
  });

  it("waits for repositories, then indexes them", async () => {
    const t = await setup();
    const d = t.start();
    await waitFor(async () => (await t.status()).state === "waiting-for-repos", 8000, "waiting-for-repos");
    await t.root.addRepo("oss", pkgs("a", 2));
    await waitFor(async () => (await t.status()).state === "ready", 8000, "ready");
    expect(t.published(d)).toHaveLength(1);
  });

  it("releases the data and exits with 0 when the installation starts (§6.8)", async () => {
    const t = await setup();
    await t.root.addRepo("oss", pkgs("a", 5));
    const d = t.start();
    await waitFor(() => t.manifest(), 10_000, "first generation");
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");
    const t0 = Date.now();
    t.agama.status.stage = "installing";
    t.agama.send({ type: "StageChanged", stage: "installing" });
    expect(await d.exited).toBe(0);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(await readdir(t.out)).toEqual([]);
  });

  it("aborts a running reindex when the installation starts", async () => {
    const t = await setup();
    // Large enough that the reindex is still running when the stage changes.
    await t.root.addRepo("oss", pkgs("a", 60_000, { description: "x".repeat(200) }));
    const d = t.start();
    await waitFor(() => d.output.some((l) => l.includes("indexing")), 10_000, "reindex start");
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");
    t.agama.status.stage = "installing";
    t.agama.send({ type: "StageChanged", stage: "installing" });
    expect(await d.exited).toBe(0);
    expect(await readdir(t.out)).toEqual([]);
  });

  it("exits without writing anything when started during the installation", async () => {
    const t = await setup({ stage: "installing" });
    await t.root.addRepo("oss", pkgs("a", 2));
    const d = t.start();
    expect(await d.exited).toBe(0);
    expect(existsSync(t.out) ? await readdir(t.out) : []).toEqual([]);
  });

  it("releases after a reconnect that reports the installation stage", async () => {
    const t = await setup();
    await t.root.addRepo("oss", pkgs("a", 2));
    const d = t.start();
    await waitFor(() => t.manifest(), 10_000, "first generation");
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");
    // The StageChanged event is missed while the connection is down.
    t.agama.dropConnections();
    t.agama.status.stage = "installing";
    expect(await d.exited).toBe(0);
    expect(await readdir(t.out)).toEqual([]);
  });

  it("publishes a new product file when the product changes", async () => {
    const t = await setup();
    await writeFile(path.join(t.dir, "products.d/sr.yaml"), "id: Slowroll\nsoftware:\n  base_product: Slowroll\n");
    await t.root.addRepo("oss", pkgs("a", 2));
    t.start();
    const m1 = await waitFor(() => t.manifest(), 10_000, "first generation");
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");
    t.agama.config = { product: { id: "Slowroll" } };
    t.agama.send({ type: "ConfigChanged", scope: "product" });
    const m2 = await waitFor(
      async () => {
        const m = await t.manifest();
        return m.files.product !== m1.files.product && m;
      },
      8000,
      "new product",
    );
    expect(m2.generation).toBe(m1.generation);
    expect(await readGz(path.join(t.out, `${m2.files.product}.gz`))).toMatchObject({
      id: "Slowroll",
      baseProduct: "Slowroll",
    });
  });

  it("reuses the data after a crash restart without reindexing", async () => {
    const t = await setup();
    await t.root.addRepo("oss", pkgs("a", 3));
    const d1 = t.start();
    const m1 = await waitFor(() => t.manifest(), 10_000, "first generation");
    d1.child.kill("SIGKILL");
    await d1.exited;
    const d2 = t.start();
    await waitFor(() => d2.output.some((l) => l.includes(`generation ${m1.generation} is up to date`)), 8000, "reuse");
    expect(t.published(d2)).toEqual([]);
    expect((await t.status()).state).toBe("ready");
  });

  it("--once indexes without Agama", async () => {
    const t = await setup();
    await t.root.addRepo("oss", pkgs("a", 3));
    const child = spawn(process.execPath, [BUNDLE, "--once", "--root", t.root.root, "--out", t.out], {
      stdio: "ignore",
    });
    const code = await new Promise((r) => child.on("exit", r));
    expect(code).toBe(0);
    expect((await t.manifest()).packageCount).toBe(3);
    expect((await t.status()).state).toBe("ready");
    expect(t.agama.requests).toEqual([]);
  });
});
