import { lstat, mkdir, readdir, readlink, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DaemonStatus, Manifest, PackageIndex, ProductInfo } from "@aps/shared";
import { generationId, publishProduct, reindex } from "../src/indexer.ts";
import { discoverRepos } from "../src/repos.ts";
import { ensureDataSymlink, releaseData, StatusWriter, writeGeneration } from "../src/writer.ts";
import { FakeRoot, pkgs, readGz, tempDir } from "./helpers.ts";

const PRODUCT: ProductInfo = {
  id: "Tumbleweed",
  baseProduct: "openSUSE",
  mandatoryPackages: ["NetworkManager"],
  optionalPackages: [],
  mandatoryPatterns: ["enhanced_base"],
  optionalPatterns: [],
};

async function setup() {
  const dir = await tempDir();
  const root = await FakeRoot.create(dir);
  const out = path.join(dir, "out");
  await mkdir(out);
  return { dir, root, out };
}

describe("reindex", () => {
  it("publishes a generation atomically with a manifest", async () => {
    const { root, out } = await setup();
    await root.addRepo("oss", [...pkgs("a", 5), { name: "src-only", arch: "src" }, { name: "arm", arch: "aarch64" }]);
    await root.addRepo("update", pkgs("a", 2, { ver: "2.0" }));
    const d = await discoverRepos(root.root);
    const r = await reindex(d, { out, arch: "x86_64", daemonVersion: "1.0", product: PRODUCT });
    if (r.waiting) throw new Error("unexpected");
    const m = await readGz<Manifest>(path.join(out, "manifest.json.gz"));
    expect(m.generation).toBe(generationId("1.0", "x86_64", true, d.fingerprint));
    expect(m.packageCount).toBe(7);
    expect(m.nameCount).toBe(5);
    expect(m.repositories.map((x) => [x.alias, x.packageCount, x.status])).toEqual([
      ["oss", 5, "ok"],
      ["update", 2, "ok"],
    ]);
    // Credentials are never published.
    expect(m.repositories[0]!.url).toBe("https://example.com/oss/");
    expect(m.files.product).toMatch(new RegExp(`^${m.generation}/product-[0-9a-f]{12}\\.json$`));

    const files = (await readdir(path.join(out, m.generation), { recursive: true })).sort();
    expect(files.filter((f) => f.startsWith("details/"))).toHaveLength(256);
    expect(files).toContain("index.json.gz");
    expect(files).toContain("patterns.json.gz");
    expect(files.every((f) => f === "details" || f.endsWith(".gz"))).toBe(true);
    expect((await readdir(out)).filter((f) => f.startsWith(".tmp-") || f.includes(".tmp-"))).toEqual([]);

    const index = await readGz<PackageIndex>(path.join(out, m.files.index + ".gz"));
    expect(index.generation).toBe(m.generation);
    expect(index.name.slice(0, 3)).toEqual(["a0", "a0", "a1"]);
    expect(index.edition.slice(0, 2)).toEqual(["2.0-1.1", "1.0-1.1"]);
    expect(await readGz(path.join(out, m.files.product! + ".gz"))).toEqual(PRODUCT);
  });

  it("keeps the current and the previous generation", async () => {
    const { root, out } = await setup();
    const gens: string[] = [];
    for (let i = 1; i <= 3; i++) {
      await root.addRepo("oss", pkgs("p", i));
      const r = await reindex(await discoverRepos(root.root), { out, arch: "x86_64", daemonVersion: "1" });
      if (!r.waiting) gens.push(r.manifest.generation);
    }
    const dirs = (await readdir(out)).filter((f) => /^[0-9a-f]{16}$/.test(f)).sort();
    expect(dirs).toEqual([gens[1]!, gens[2]!].sort());
  });

  it("reuses an existing generation and reports waiting without repos", async () => {
    const { root, out } = await setup();
    expect(await reindex(await discoverRepos(root.root), { out, arch: "x86_64", daemonVersion: "1" })).toEqual({
      waiting: true,
    });
    await root.addRepo("oss", pkgs("p", 3));
    const d = await discoverRepos(root.root);
    const r1 = await reindex(d, { out, arch: "x86_64", daemonVersion: "1" });
    const r2 = await reindex(d, { out, arch: "x86_64", daemonVersion: "1" });
    expect(!r1.waiting && r1.written).toBe(true);
    expect(!r2.waiting && r2.written).toBe(false);
  });

  it("rebuilds without dependency lists above the size limit", async () => {
    const { root, out } = await setup();
    await root.addRepo("oss", pkgs("p", 20, { requires: ["dep-a", "dep-b"] }));
    const r = await reindex(await discoverRepos(root.root), { out, arch: "x86_64", daemonVersion: "1", sizeLimit: 1 });
    if (r.waiting) throw new Error("unexpected");
    expect(r.withDeps).toBe(false);
    expect((await readdir(out)).filter((f) => /^[0-9a-f]{16}$/.test(f))).toEqual([r.manifest.generation]);
  });

  it("reports a broken repository and indexes the others", async () => {
    const { root, out } = await setup();
    await root.addRepo("good", pkgs("g", 2));
    await root.addRepo("bad", pkgs("b", 2));
    const d = await discoverRepos(root.root);
    const bad = d.repos.find((r) => r.section.alias === "bad")!;
    await writeFile(bad.primaryFile!, "not gzip");
    const r = await reindex(d, { out, arch: "x86_64", daemonVersion: "1" });
    if (r.waiting) throw new Error("unexpected");
    const info = r.manifest.repositories.find((x) => x.alias === "bad")!;
    expect(info.status).toBe("error");
    expect(info.message).toBeTruthy();
    expect(r.manifest.packageCount).toBe(2);
  });

  it("publishes a new product into the current generation", async () => {
    const { root, out } = await setup();
    await root.addRepo("oss", pkgs("p", 2));
    const r = await reindex(await discoverRepos(root.root), {
      out,
      arch: "x86_64",
      daemonVersion: "1",
      product: PRODUCT,
    });
    if (r.waiting) throw new Error("unexpected");
    const other = { ...PRODUCT, id: "Slowroll" };
    expect(await publishProduct(out, other)).toBe(true);
    const m = await readGz<Manifest>(path.join(out, "manifest.json.gz"));
    expect(m.generation).toBe(r.manifest.generation);
    expect(await readGz(path.join(out, m.files.product! + ".gz"))).toEqual(other);
    // The previous product file stays for pages that loaded the old manifest.
    expect(await readGz(path.join(out, r.manifest.files.product! + ".gz"))).toEqual(PRODUCT);
  });
});

describe("writeGeneration", () => {
  it("removes the temporary directory when aborted", async () => {
    const { out } = await setup();
    const abort = new AbortController();
    abort.abort();
    await expect(
      writeGeneration(
        out,
        { generation: "0123456789abcdef", index: {}, shard: () => "{}", patterns: {} },
        abort.signal,
      ),
    ).rejects.toThrow();
    expect(await readdir(out)).toEqual([]);
  });
});

describe("StatusWriter", () => {
  it("writes the latest status and stops after disable()", async () => {
    const { out } = await setup();
    const s = new StatusWriter(out, "1.2.3");
    void s.update({ state: "indexing" });
    await s.update({ state: "error", message: "boom" });
    let st = await readGz<DaemonStatus>(path.join(out, "status.json.gz"));
    expect(st).toMatchObject({ formatVersion: 1, daemonVersion: "1.2.3", state: "error", message: "boom" });
    await s.update({ state: "ready", generation: "g" });
    st = await readGz<DaemonStatus>(path.join(out, "status.json.gz"));
    expect(st.message).toBeUndefined();
    await s.disable();
    await s.update({ state: "indexing" });
    expect((await readGz<DaemonStatus>(path.join(out, "status.json.gz"))).state).toBe("ready");
  });
});

describe("releaseData", () => {
  it("deletes everything under out", async () => {
    const { root, out } = await setup();
    await root.addRepo("oss", pkgs("p", 2));
    await reindex(await discoverRepos(root.root), { out, arch: "x86_64", daemonVersion: "1" });
    await new StatusWriter(out, "1").update({ state: "ready" });
    await writeFile(path.join(out, "estimate-abc.json.gz"), "");
    await releaseData(out);
    expect(await readdir(out)).toEqual([]);
  });
});

describe("ensureDataSymlink", () => {
  it("creates, keeps and replaces the symlink", async () => {
    const dir = await tempDir();
    const webUi = path.join(dir, "web_ui");
    const out = path.join(dir, "run/data");
    expect(await ensureDataSymlink(webUi, out)).toBe(false); // page not deployed
    await mkdir(path.join(webUi, "packages/data"), { recursive: true });
    await writeFile(path.join(webUi, "packages/data/old.json"), "{}");
    expect(await ensureDataSymlink(webUi, out)).toBe(true);
    const link = path.join(webUi, "packages/data");
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readlink(link)).toBe(out);
    expect(await ensureDataSymlink(webUi, out)).toBe(true);
    // A link to somewhere else is replaced.
    await symlink("/elsewhere", path.join(webUi, "packages/x"));
    const other = path.join(dir, "other");
    expect(await ensureDataSymlink(webUi, other)).toBe(true);
    expect(await readlink(link)).toBe(other);
    // Output inside web_ui: nothing to do.
    expect(await ensureDataSymlink(webUi, path.join(webUi, "packages/data2"))).toBe(false);
  });
});
