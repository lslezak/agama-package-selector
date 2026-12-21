// The search engine on the real Tumbleweed fixture (52,722 packages), indexed by the daemon code.

import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Manifest, PackageIndex, PatternMap } from "@aps/shared";
import { reindex } from "../../indexer/src/indexer.ts";
import { discoverRepos } from "../../indexer/src/repos.ts";
import { buildRowModel, type RowModel } from "../src/model/rows.ts";
import { buildSearchData } from "../src/search/data.ts";
import { DEFAULT_HIDE, SearchEngine, type SearchQuery } from "../src/search/engine.ts";

const FIXTURE = path.resolve(import.meta.dirname, "../../../sources/repodata");
// The fixture is not in git (§14): without it, this file is skipped.
const HAS_FIXTURE = existsSync(FIXTURE);
let dir: string;
let model: RowModel;
let engine: SearchEngine;

const read = async <T>(file: string) => JSON.parse(gunzipSync(await readFile(file)).toString()) as T;

beforeAll(async () => {
  if (!HAS_FIXTURE) return;
  dir = await mkdtemp(path.join(tmpdir(), "aps-web-"));
  const root = path.join(dir, "zypp");
  await mkdir(path.join(root, "etc/zypp/repos.d"), { recursive: true });
  await mkdir(path.join(root, "var/cache/zypp/raw/oss"), { recursive: true });
  await writeFile(path.join(root, "etc/zypp/repos.d/oss.repo"), "[oss]\nenabled=1\nbaseurl=https://example.com/oss/\n");
  await symlink(FIXTURE, path.join(root, "var/cache/zypp/raw/oss/repodata"));
  const out = path.join(dir, "out");
  await mkdir(out);
  await reindex(await discoverRepos(root), { out, arch: "x86_64", daemonVersion: "test" });
  const manifest = await read<Manifest>(path.join(out, "manifest.json.gz"));
  const index = await read<PackageIndex>(path.join(out, `${manifest.files.index}.gz`));
  const patterns = await read<PatternMap>(path.join(out, `${manifest.files.patterns}.gz`));
  model = buildRowModel(manifest, index, patterns);
  engine = new SearchEngine(buildSearchData(model));
}, 60_000);

afterAll(() => (dir ? rm(dir, { recursive: true, force: true }) : undefined));

const query = (q: Partial<SearchQuery>) =>
  engine.query({ text: "", status: [], repos: [], archs: [], hide: DEFAULT_HIDE, sort: "relevance", ...q });
const names = (rows: Uint32Array, n = 5) => [...rows.subarray(0, n)].map((r) => model.index.name[model.rowFirst[r]!]);

describe.runIf(HAS_FIXTURE)("search on the Tumbleweed fixture", () => {
  it("has one row per name", () => {
    expect(model.rowCount).toBe(52_722);
  });

  it("finds htop first", () => {
    expect(names(query({ text: "htop" }).rows, 1)).toEqual(["htop"]);
  });

  it("knows the patterns", () => {
    // Direct requires/recommends only; kde pulls in more through other patterns.
    expect(model.patternRows.get("kde")?.length).toBeGreaterThan(5);
    expect(query({ pattern: "kde", hide: [] }).total).toBe(model.patternRows.get("kde")!.length);
    expect(model.patternsOfRow.get(model.rowOfName.get("htop")!) ?? []).not.toContain("kde");
  });

  it("answers the worst-case queries quickly", () => {
    const queries = ["a", "e", "lib", "python3", "process viewer", "zzzz-nothing", "*-devel", "name:kernel", "server"];
    const times: number[] = [];
    for (let round = 0; round < 5; round++) {
      for (const text of queries) {
        const t0 = performance.now();
        query({ text });
        times.push(performance.now() - t0);
      }
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)]!;
    // §8.4: ≤ 50 ms p95 in Firefox on the VM; Node on the development machine is faster.
    expect(p95).toBeLessThan(50);
  });

  it("stays fast on a synthetic 158k-row index (§9 headroom)", () => {
    const base = buildSearchData(model);
    const copies = 3;
    const big = new SearchEngine({
      ...base,
      names: Array.from({ length: copies }, (_v, c) => base.names.map((n) => (c ? `${n}-copy${c}` : n))).flat(),
      summaries: Array.from({ length: copies }, () => base.summaries).flat(),
      flags: new Uint8Array(base.flags.length * copies),
      installSize: new Float64Array(base.installSize.length * copies),
      bestRepo: new Uint16Array(base.bestRepo.length * copies),
      rowFirst: new Uint32Array(base.rowFirst.length * copies),
      rowVariantCount: new Uint16Array(base.rowVariantCount.length * copies).fill(1),
    });
    expect(big.rowCount).toBe(158_166);
    const times: number[] = [];
    for (let round = 0; round < 3; round++) {
      for (const text of ["a", "lib", "process viewer", "zzzz-nothing", "*-devel", "server"]) {
        const t0 = performance.now();
        big.query({ text, status: [], repos: [], archs: [], hide: DEFAULT_HIDE, sort: "relevance" });
        times.push(performance.now() - t0);
      }
    }
    times.sort((a, b) => a - b);
    expect(times[Math.floor(times.length * 0.95)]!).toBeLessThan(50);
  });
});
