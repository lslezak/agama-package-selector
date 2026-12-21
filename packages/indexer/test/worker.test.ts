import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Manifest } from "@aps/shared";
import { reindex } from "../src/indexer.ts";
import { discoverRepos } from "../src/repos.ts";
import { reindexInChild } from "../src/worker.ts";
import { FakeRoot, pkgs, readGz, sleep, tempDir } from "./helpers.ts";

// The worker is the bundle (built by global-setup), as on the live system.
const BUNDLE = path.resolve(import.meta.dirname, "../dist/indexer.mjs");
const FIXTURE = path.resolve(import.meta.dirname, "../../../sources/repodata");

async function setup() {
  const dir = await tempDir();
  const root = await FakeRoot.create(dir);
  const out = path.join(dir, "out");
  await mkdir(out);
  return { dir, root, out };
}

describe("reindexInChild", () => {
  it("publishes the same generation as an in-process reindex", async () => {
    const { dir, root, out } = await setup();
    await root.addRepo("oss", pkgs("a", 20));
    await root.addRepo("update", pkgs("a", 3, { ver: "2.0" }));
    const discovery = await discoverRepos(root.root);
    const options = { out, arch: "x86_64", daemonVersion: "1.0" };

    const child = await reindexInChild({ discovery, options, debug: false }, undefined, BUNDLE);
    if (child.waiting) throw new Error("unexpected");
    const inProcessOut = path.join(dir, "out2");
    await mkdir(inProcessOut);
    const local = await reindex(discovery, { ...options, out: inProcessOut });
    if (local.waiting) throw new Error("unexpected");

    expect(child.manifest.generation).toBe(local.manifest.generation);
    expect(child.manifest.packageCount).toBe(23);
    expect(child.bytes).toBe(local.bytes);
    const m = await readGz<Manifest>(path.join(out, "manifest.json.gz"));
    expect(m.generation).toBe(child.manifest.generation);
  });

  it("reports that there is nothing to index yet", async () => {
    const { root, out } = await setup();
    await root.writeRepoFile("oss");
    const discovery = await discoverRepos(root.root);
    const r = await reindexInChild(
      { discovery, options: { out, arch: "x86_64", daemonVersion: "1" }, debug: false },
      undefined,
      BUNDLE,
    );
    expect(r).toEqual({ waiting: true });
  });

  it("passes the worker's error to the caller", async () => {
    const { root, out } = await setup();
    await root.writeRepoFile("broken");
    await mkdir(path.join(root.rawDir, "broken/repodata"), { recursive: true });
    await writeFile(
      path.join(root.rawDir, "broken/repodata/repomd.xml"),
      `<repomd><data type="primary"><checksum type="sha256">x</checksum><location href="repodata/x-primary.xml.gz"/></data></repomd>`,
    );
    const discovery = await discoverRepos(root.root);
    await expect(
      reindexInChild(
        { discovery, options: { out, arch: "x86_64", daemonVersion: "1" }, debug: false },
        undefined,
        BUNDLE,
      ),
    ).rejects.toThrow(/could be indexed|no repository/i);
  });

  // Needs a primary large enough to abort in the middle: the sources/repodata/ fixture (not in git, §14).
  it.runIf(existsSync(FIXTURE))("stops the worker on abort and leaves no partial generation", async () => {
    const { root, out } = await setup();
    await root.writeRepoFile("oss");
    await mkdir(path.join(root.rawDir, "oss"), { recursive: true });
    await symlink(FIXTURE, path.join(root.rawDir, "oss/repodata"));
    const discovery = await discoverRepos(root.root);
    const abort = new AbortController();
    const reason = new Error("test abort");
    const started = performance.now();
    const p = reindexInChild(
      { discovery, options: { out, arch: "x86_64", daemonVersion: "1" }, debug: false },
      abort.signal,
      BUNDLE,
    );
    await sleep(300);
    abort.abort(reason);
    await expect(p).rejects.toBe(reason);
    // The full fixture takes more than a second; the abort cut it short.
    expect(performance.now() - started).toBeLessThan(1200);
    expect(await readdir(out)).toEqual([]);
  });

  it("rejects at once when already aborted", async () => {
    const { root, out } = await setup();
    const abort = new AbortController();
    abort.abort(new Error("early"));
    const discovery = await discoverRepos(root.root);
    await expect(
      reindexInChild(
        { discovery, options: { out, arch: "x86_64", daemonVersion: "1" }, debug: false },
        abort.signal,
        BUNDLE,
      ),
    ).rejects.toThrow("early");
  });
});
