// Integration tests of the bundled daemon against a mock Agama and a fake zypp root
// (SPECIFICATION.md §14: change detection, quiet period, release on stage change).

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DaemonStatus, InstallEstimate, Manifest } from "@aps/shared";
import { gunzipSync, gzipSync } from "node:zlib";
import { AGAMA_INDEX_HTML, FakeRoot, pkgs, readGz, sleep, tempDir, waitFor } from "./helpers.ts";
import { MockAgama } from "./mock-agama.ts";

const BUNDLE = path.resolve(import.meta.dirname, "../dist/indexer.mjs");

interface Running {
  child: ChildProcess;
  output: string[];
  exited: Promise<number | null>;
}

/**
 * Waits until the daemon has logged a line with the text. Its output arrives through a pipe, so the
 * files it writes and the requests it makes can be seen before the lines it logged earlier.
 */
const logged = (r: Running, text: string, count = 1) =>
  waitFor(() => r.output.filter((l) => l.includes(text)).length >= count, 5000, `"${text}" in the log`);

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/**
 * A zypper stand-in: logs its arguments, reports names starting with "unknown-" as not found
 * (exit 104), "postfix" + "exim" and "hwdriver" + "no-hw" as conflicts (exit 4), and otherwise
 * installs what it was asked for plus one dependency. `inr` proposes a hardware driver, its
 * dependency and a package that only another package supplements.
 */
const FAKE_ZYPPER = `
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_ZYPPER_LOG, JSON.stringify(args) + "\\n");
const names = args.slice(args.indexOf("--auto-agree-with-licenses") + 1).filter((a) => !a.startsWith("--"));
const out = (body) => process.stdout.write("<?xml version='1.0'?>\\n<stream>\\n" + body + "</stream>\\n");
const solvable = (n) => {
  const [type, name] = n.includes(":") ? n.split(":") : ["package", n];
  return '<solvable type="' + type + '" name="' + name + '" edition="1.0-1.1" arch="x86_64" repository="oss" summary="s"/>\\n';
};
if (args.includes("inr")) {
  out('<install-summary download-size="1" space-usage-installed="1">\\n<to-install>\\n' +
    ["hwdriver", "libhwdep", "wrongpreset"].map(solvable).join("") + "</to-install>\\n</install-summary>\\n");
  process.exit(0);
}
const unknown = names.filter((n) => n.includes("unknown-"));
if (unknown.length) {
  out(unknown.map((n) => '<message type="error">No provider of &apos;' + n + '&apos; found.</message>\\n').join(""));
  process.exit(104);
}
const conflict = (a, b) => {
  out('<prompt id="1">\\n<description>Problem: 1: Detailed information: \\n- ' + a + ' conflicts with ' + b + '-1.0-1.1.x86_64\\n Solution 1: do not install ' + a + '\\n</description>\\n</prompt>\\n');
  process.exit(4);
};
if (names.includes("postfix") && names.includes("exim")) conflict("postfix", "exim");
if (names.includes("no-hw") && names.includes("hwdriver")) conflict("no-hw", "hwdriver");
out('<install-summary download-size="' + names.length * 1000 + '" space-usage-installed="' + names.length * 4000 + '">\\n<to-install>\\n' +
  [...names, "libdep"].map(solvable).join("") + "</to-install>\\n</install-summary>\\n");
`;

async function setup(options: { stage?: string; env?: Record<string, string>; args?: string[]; exact?: boolean } = {}) {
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
  // Installation set (§6.4): boot options, Agama's testcase directory and a fake zypper.
  const cmdlineFile = path.join(dir, "agama.conf");
  await writeFile(cmdlineFile, options.exact ? "inst.solver_testcase=1\n" : "live.password=x\n");
  const testcaseDir = path.join(dir, "testcase");
  const zypperLog = path.join(dir, "zypper.log");
  const fakeZypper = path.join(dir, "zypper");
  await writeFile(fakeZypper, `#!${process.execPath}\n${FAKE_ZYPPER}`, { mode: 0o755 });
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
        "--cmdline-file",
        cmdlineFile,
        "--testcase-dir",
        testcaseDir,
        "--arch",
        "x86_64",
        "--debug",
        ...(options.args ?? []),
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          // Set on GitHub's runners (a systemd service): the daemon would prefix its lines with "<6>".
          JOURNAL_STREAM: "",
          APS_TEST_ZYPPER: fakeZypper,
          FAKE_ZYPPER_LOG: zypperLog,
          ...options.env,
        },
      },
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
  const estimate = async () => {
    const s = await status();
    return s.estimateId ? readGz<InstallEstimate>(path.join(out, `estimate-${s.estimateId}.json.gz`)) : undefined;
  };
  const zypperRuns = async () =>
    existsSync(zypperLog)
      ? (await readFile(zypperLog, "utf8"))
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as string[])
      : [];
  return {
    dir,
    root,
    out,
    webUi,
    agama,
    start,
    manifest,
    status,
    published,
    checks,
    estimate,
    zypperRuns,
    testcaseDir,
  };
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
    await logged(d, "check requested: fs:");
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
    await logged(d, "published generation");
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
    // Logged before the status is updated.
    await waitFor(async () => (await t.status()).state === "ready", 5000, "ready");
    expect(t.published(d2)).toEqual([]);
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

describe("installation set (§6.4)", () => {
  const taskFinished = { type: "TaskFinished", task: { id: 2, name: "software_config", scope: "software" } };
  const taskStarted = { type: "TaskStarted", task: { id: 2, name: "software_config", scope: "software" } };

  it("estimates with zypper and skips names it does not find", async () => {
    const t = await setup();
    t.agama.config = { product: { id: "Tumbleweed" }, software: { packages: ["htop", "unknown-x"] } };
    await t.root.addRepo("oss", pkgs("a", 5));
    t.start();
    const e = await waitFor(() => t.estimate(), 10_000, "estimate");
    expect(e.source).toBe("zypper-dry-run");
    expect(e.result).toBe("ok");
    expect(e.inputs).toEqual({
      product: "openSUSE",
      patterns: ["selinux"],
      packages: ["NetworkManager", "htop", "kernel-default", "unknown-x"],
      skippedUnknown: ["unknown-x"],
      systemSupplements: [],
      onlyRequired: false,
    });
    expect(e.packages.map((p) => p.name)).toEqual(["NetworkManager", "htop", "kernel-default", "libdep"]);
    expect(e.patterns).toEqual(["selinux"]);
    expect(e.products).toEqual(["openSUSE"]);
    expect(await t.status()).toMatchObject({ state: "ready", estimateState: "ok", estimateSource: "zypper-dry-run" });
    const [inr, ...runs] = await t.zypperRuns();
    expect(inr).toContain("inr");
    expect(runs).toHaveLength(2);
    expect(runs[0]).toContain("unknown-x");
    expect(runs[1]).not.toContain("unknown-x");
    expect(runs[1]!.slice(0, 2)).toEqual(["--root", t.root.root]);
  });

  it("follows the proposal, reports conflicts and reuses known results", async () => {
    const t = await setup();
    await t.root.addRepo("oss", pkgs("a", 5));
    t.start();
    const first = await waitFor(() => t.estimate(), 10_000, "estimate");
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");

    t.agama.config = { product: { id: "Tumbleweed" }, software: { packages: ["postfix", "exim"] } };
    t.agama.send(taskFinished);
    const conflict = await waitFor(async () => {
      const e = await t.estimate();
      return e && e.id !== first.id && e;
    });
    expect(conflict.result).toBe("conflict");
    expect(conflict.problems).toEqual(["postfix conflicts with exim-1.0-1.1.x86_64"]);
    expect((await t.status()).estimateState).toBe("conflict");

    // Back to the first selection: the kept file is used again, zypper does not run.
    const runs = (await t.zypperRuns()).length;
    t.agama.config = { product: { id: "Tumbleweed" } };
    t.agama.send({ type: "ProposalChanged", scope: "software" });
    await waitFor(async () => (await t.status()).estimateId === first.id, 5000, "reused estimate");
    expect((await t.zypperRuns()).length).toBe(runs);
  });

  it("adds what zypper inr selects for the system, unless it conflicts", async () => {
    const t = await setup();
    t.agama.config = { product: { id: "Tumbleweed" }, software: { packages: ["htop"] } };
    await t.root.addRepo("oss", [
      ...pkgs("a", 2),
      { name: "hwdriver", supplements: ["modalias(pci:v000080EEd0000CAFEsv*sd*bc*sc*i*)"] },
      { name: "libhwdep" },
      { name: "wrongpreset", supplements: ["(systemd and branding-MicroOS)"] },
    ]);
    const d = t.start();
    const e1 = await waitFor(() => t.estimate(), 10_000, "estimate");
    expect(e1.inputs?.systemSupplements).toEqual(["hwdriver"]);
    expect(e1.packages.map((p) => p.name)).toEqual(["NetworkManager", "htop", "kernel-default", "hwdriver", "libdep"]);
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");

    // A selection that conflicts with the driver: the driver is left out, as Agama would.
    t.agama.config = { product: { id: "Tumbleweed" }, software: { packages: ["no-hw"] } };
    t.agama.send(taskFinished);
    const e2 = await waitFor(async () => {
      const e = await t.estimate();
      return e && e.id !== e1.id && e;
    });
    expect(e2.result).toBe("ok");
    expect(e2.inputs?.systemSupplements).toEqual([]);
    expect(e2.packages.map((p) => p.name)).not.toContain("hwdriver");
    await logged(d, "without hwdriver");

    // Only required packages: no supplements (and no inr run needed).
    t.agama.config = { product: { id: "Tumbleweed" }, software: { packages: ["htop"], onlyRequired: true } };
    t.agama.send(taskFinished);
    const e3 = await waitFor(async () => {
      const e = await t.estimate();
      return e && e.inputs?.onlyRequired && e;
    });
    expect(e3.inputs?.systemSupplements).toEqual([]);
    // inr runs once per generation.
    expect((await t.zypperRuns()).filter((r) => r.includes("inr"))).toHaveLength(1);
  });

  it("waits while Agama is busy with software", async () => {
    const t = await setup();
    await t.root.addRepo("oss", pkgs("a", 5));
    t.start();
    await waitFor(() => t.estimate(), 10_000, "estimate");
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");
    const runs = (await t.zypperRuns()).length;
    t.agama.status.tasks = [{ id: 3, name: "software_config", description: "", scope: "software" }];
    t.agama.config = { product: { id: "Tumbleweed" }, software: { packages: ["vim"] } };
    t.agama.send({ type: "ProposalChanged", scope: "software" });
    await sleep(1000);
    expect((await t.zypperRuns()).length).toBe(runs);
    t.agama.status.tasks = [];
    t.agama.send(taskFinished);
    await waitFor(async () => (await t.estimate())?.inputs?.packages.includes("vim"), 5000, "estimate with vim");
  });

  it("does not estimate while waiting for repositories", async () => {
    const t = await setup();
    t.start();
    await waitFor(async () => (await t.status()).state === "waiting-for-repos", 10_000, "waiting state");
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");
    t.agama.send(taskFinished);
    await sleep(1500);
    expect((await t.status()).state).toBe("waiting-for-repos");
    expect(await t.zypperRuns()).toEqual([]);
  });

  it("uses Agama's solver testcase in exact mode", async () => {
    const t = await setup({ exact: true });
    await mkdir(t.testcaseDir);
    const result = (pkgs: string[]) =>
      writeFile(
        path.join(t.testcaseDir, "solver.result"),
        [
          "install pattern:base-1-1.1.x86_64@oss",
          "install product:openSUSE-20261219-0.x86_64@oss",
          ...pkgs.map((p) => `install ${p}-1.0-1.1.x86_64@oss`),
        ].join("\n") + "\n",
      );
    await result(["a0", "a1"]);
    await t.root.addRepo("oss", pkgs("a", 5));
    t.start();
    const e1 = await waitFor(() => t.estimate(), 10_000, "estimate");
    expect(e1).toMatchObject({ source: "agama-testcase", result: "ok", patterns: ["base"], products: ["openSUSE"] });
    expect(e1.packages.map((p) => p.name)).toEqual(["a0", "a1"]);
    expect(e1.inputs).toBeUndefined();
    expect(await t.status()).toMatchObject({ estimateSource: "agama-testcase", estimateState: "ok" });
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");

    // A proposal: Agama writes the new result before TaskFinished (§2.13).
    t.agama.send(taskStarted);
    await sleep(50);
    await result(["a0", "a1", "a2"]);
    const t0 = Date.now();
    t.agama.send(taskFinished);
    const e2 = await waitFor(async () => {
      const e = await t.estimate();
      return e && e.id !== e1.id && e;
    });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(e2.packages.map((p) => p.name)).toEqual(["a0", "a1", "a2"]);
    expect(await t.zypperRuns()).toEqual([]);
  });

  it.each([
    ["Agama's solver testcase", true],
    ["the zypper estimate", false],
  ])("publishes %s again after a crash restart", async (_name, exact) => {
    const t = await setup({ exact });
    if (exact) {
      await mkdir(t.testcaseDir);
      await writeFile(path.join(t.testcaseDir, "solver.result"), "install a0-1.0-1.1.x86_64@oss\n");
    }
    await t.root.addRepo("oss", pkgs("a", 5));
    const d1 = t.start();
    const before = await waitFor(() => t.estimate(), 10_000, "estimate");
    const estimates = async () => (await t.zypperRuns()).filter((r) => !r.includes("inr")).length;
    const runs = await estimates();
    d1.child.kill("SIGKILL");
    await d1.exited;

    const d2 = t.start();
    await logged(d2, "is up to date");
    // The repositories did not change and there is no new proposal.
    await waitFor(async () => (await t.status()).estimateId === before.id, 5000, "the same installation set");
    expect(await t.status()).toMatchObject({
      state: "ready",
      estimateState: "ok",
      estimateSource: exact ? "agama-testcase" : "zypper-dry-run",
    });
    expect(t.published(d2)).toEqual([]);
    // The kept file is used; zypper does not compute it again.
    expect(await estimates()).toBe(runs);
  });

  it("falls back to zypper when no new testcase appears after a proposal", async () => {
    const t = await setup({ exact: true, env: { APS_TEST_TESTCASE_WAIT_MS: "500" } });
    await t.root.addRepo("oss", pkgs("a", 5));
    const d = t.start();
    // No testcase at all (no proposal yet, or Agama failed to write it).
    const e = await waitFor(() => t.estimate(), 10_000, "estimate");
    expect(e.source).toBe("zypper-dry-run");
    await logged(d, "estimating with zypper");
  });
});

describe("bootstrap entry removal (§6.7)", () => {
  const entry = { name: "agama-package-selector", url: "http://lan/bootstrap.sh" };
  const other = { name: "mine.sh", content: "#!/bin/sh\necho hi\n" };
  const flag = ["--remove-bootstrap-entry=agama-package-selector"];
  const removed = async (t: Awaited<ReturnType<typeof setup>>) =>
    waitFor(async () => (await t.status()).bootstrapEntryRemoved, 10_000, "entry removed");

  it("removes the entry alone with a PUT, once Agama is idle", async () => {
    const t = await setup({ args: flag });
    t.agama.config = { product: { id: "Tumbleweed" }, scripts: { pre: [entry] } };
    // The config apply that runs the bootstrap script is still going on.
    t.agama.status.tasks = [{ id: 1, name: "pre_scripts", description: "", scope: "files" }];
    await t.root.addRepo("oss", pkgs("a", 2));
    const d = t.start();
    await waitFor(() => t.status().catch(() => undefined), 10_000, "status");
    await sleep(1500);
    expect(t.agama.writes).toEqual([]);
    t.agama.status.tasks = [];
    await removed(t);
    expect(t.agama.writes).toEqual([{ method: "PUT", body: { product: { id: "Tumbleweed" } } }]);
    expect(t.agama.config).toEqual({ product: { id: "Tumbleweed" } });
    await logged(d, 'removed the bootstrap entry "agama-package-selector"');
  });

  it("keeps the user's scripts and removes an entry added again by a profile", async () => {
    const t = await setup({ args: flag });
    t.agama.config = { product: { id: "Tumbleweed" }, scripts: { pre: [other, entry], post: [other] } };
    await t.root.addRepo("oss", pkgs("a", 2));
    t.start();
    await removed(t);
    expect(t.agama.writes).toEqual([{ method: "PATCH", body: { update: { scripts: { pre: [other] } } } }]);
    expect(t.agama.config["scripts"]).toEqual({ pre: [other], post: [other] });

    // A profile load adds it again; the config apply ends with the pre_scripts task.
    await waitFor(() => t.agama.connections > 0, 5000, "WebSocket");
    t.agama.config = { product: { id: "Tumbleweed" }, scripts: { pre: [entry], post: [other] } };
    t.agama.send({ type: "TaskFinished", task: { id: 9, name: "pre_scripts", scope: "files" } });
    await waitFor(() => t.agama.writes.length === 2, 5000, "second removal");
    expect(t.agama.writes[1]).toEqual({
      method: "PUT",
      body: { product: { id: "Tumbleweed" }, scripts: { post: [other] } },
    });
  });

  it("retries when the entry comes back, and gives up after three attempts", async () => {
    const t = await setup({ args: flag });
    t.agama.config = { product: { id: "Tumbleweed" }, scripts: { pre: [entry] } };
    let readds = 5;
    t.agama.afterWrite = () => {
      if (readds-- > 0) t.agama.config = { ...t.agama.config, scripts: { pre: [entry] } };
    };
    await t.root.addRepo("oss", pkgs("a", 2));
    const d = t.start();
    await waitFor(() => d.output.some((l) => l.includes("stays in the config")), 10_000, "give up");
    expect(t.agama.writes).toHaveLength(3);
    expect((await t.status()).bootstrapEntryRemoved).toBeUndefined();

    // A lost race that resolves itself on the second attempt.
    readds = 1;
    t.agama.send({ type: "TaskFinished", task: { id: 9, name: "pre_scripts", scope: "files" } });
    await removed(t);
    expect(t.agama.writes).toHaveLength(5);
  });

  it("does nothing without the flag", async () => {
    const t = await setup();
    t.agama.config = { product: { id: "Tumbleweed" }, scripts: { pre: [entry] } };
    await t.root.addRepo("oss", pkgs("a", 2));
    t.start();
    await waitFor(() => t.estimate(), 10_000, "estimate");
    expect(t.agama.writes).toEqual([]);
  });
});

describe("UI extension (§6.6)", () => {
  const TAG = '<!-- agama-package-selector --><script defer src="packages/ui-extension.js"></script></head>';

  async function withWebUi(options: Parameters<typeof setup>[0] = {}) {
    const t = await setup(options);
    await writeFile(path.join(t.webUi, "index.html"), AGAMA_INDEX_HTML);
    await writeFile(path.join(t.webUi, "index.html.gz"), gzipSync(AGAMA_INDEX_HTML));
    await writeFile(path.join(t.webUi, "packages/ui-extension.js"), "/* card */");
    const html = () => readFile(path.join(t.webUi, "index.html"), "utf8");
    const gz = async () => gunzipSync(await readFile(path.join(t.webUi, "index.html.gz"))).toString("utf8");
    return { ...t, html, gz };
  }

  it("patches index.html at startup and again after the web UI is replaced", async () => {
    const t = await withWebUi();
    await t.root.addRepo("oss", pkgs("a", 3));
    const d = t.start();
    // index.html.gz is written after index.html.
    await waitFor(async () => (await t.html()).includes(TAG) && (await t.gz()).includes(TAG), 5000, "patched files");
    expect(await t.gz()).toBe(await t.html());
    await waitFor(async () => (await t.status()).state === "ready", 10_000, "ready");

    // A newer agama-web-ui package: rpm writes a temporary file and renames it.
    const t0 = Date.now();
    await writeFile(path.join(t.webUi, "index.html.rpmtmp"), AGAMA_INDEX_HTML);
    await rename(path.join(t.webUi, "index.html.rpmtmp"), path.join(t.webUi, "index.html"));
    await writeFile(path.join(t.webUi, "index.html.gz"), gzipSync(AGAMA_INDEX_HTML));
    await waitFor(async () => (await t.html()).includes(TAG) && (await t.gz()).includes(TAG), 3000, "patched again");
    expect(Date.now() - t0).toBeLessThan(2000);
    expect((await t.html()).split("agama-package-selector")).toHaveLength(2);
    await logged(d, "added the UI extension", 2);
    expect(d.output.filter((l) => l.includes("added the UI extension"))).toHaveLength(2);
  });

  it("leaves index.html alone with --no-ui-extension", async () => {
    const t = await withWebUi({ args: ["--no-ui-extension"] });
    await t.root.addRepo("oss", pkgs("a", 3));
    t.start();
    await waitFor(async () => (await t.status()).state === "ready", 10_000, "ready");
    expect(await t.html()).toBe(AGAMA_INDEX_HTML);
  });

  it("--remove-ui-extension restores index.html and exits", async () => {
    const t = await withWebUi();
    await writeFile(path.join(t.webUi, "index.html"), AGAMA_INDEX_HTML.replace("</head>", TAG));
    const r = spawn(process.execPath, [BUNDLE, "--remove-ui-extension", "--web-ui", t.webUi], { stdio: "ignore" });
    expect(await new Promise((resolve) => r.on("exit", resolve))).toBe(0);
    expect(await t.html()).toBe(AGAMA_INDEX_HTML);
    expect(await t.gz()).toBe(AGAMA_INDEX_HTML);
    expect(t.agama.connections).toBe(0);
  });
});
