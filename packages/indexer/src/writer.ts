// Writing the published data (SPECIFICATION.md §5): gzip-only JSON files, atomic generation
// publishing, pruning, status.json, the web_ui symlink (§6.1) and the release cleanup (§6.8).

import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { DETAIL_SHARD_COUNT, FORMAT_VERSION, shardName, type DaemonStatus, type Manifest } from "@aps/shared";
import { log } from "./log.ts";

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

/** gzip level for all published files (§5, §2.8.6). */
export const GZIP_LEVEL = 6;

const tmpName = (file: string) => `${file}.tmp-${randomBytes(4).toString("hex")}`;

/** Writes `<file>.gz` atomically (temporary file + rename). Returns the compressed size. */
export async function writeJsonGz(file: string, data: unknown): Promise<number> {
  const json = typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  const gz = await gzip(json, { level: GZIP_LEVEL });
  const target = `${file}.gz`;
  const tmp = tmpName(target);
  await writeFile(tmp, gz);
  await rename(tmp, target);
  return gz.length;
}

export async function readJsonGz<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse((await gunzip(await readFile(`${file}.gz`))).toString("utf8")) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/** Runs async jobs with limited concurrency (gzip runs on the libuv thread pool). */
async function parallel<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export interface GenerationFiles {
  generation: string;
  /** index.json content (complete, with generation id). */
  index: unknown;
  /** Assembles the JSON of detail shard i. */
  shard: (i: number) => Buffer | string;
  patterns: unknown;
}

export interface WriteResult {
  /** Total compressed bytes. */
  bytes: number;
  /** False if the generation directory already existed and was reused. */
  written: boolean;
}

/**
 * Writes a generation into `<out>/.tmp-<random>/` and renames it to `<out>/<generation>/`. An
 * existing directory of the same generation is reused (same content by construction).
 */
export async function writeGeneration(out: string, files: GenerationFiles, signal?: AbortSignal): Promise<WriteResult> {
  const final = path.join(out, files.generation);
  if (await isDir(final)) return { bytes: await dirSize(final), written: false };

  const tmp = path.join(out, `.tmp-${randomBytes(6).toString("hex")}`);
  await mkdir(path.join(tmp, "details"), { recursive: true });
  try {
    const sizes: number[] = [];
    sizes.push(await writeJsonGz(path.join(tmp, "index.json"), files.index));
    sizes.push(await writeJsonGz(path.join(tmp, "patterns.json"), files.patterns));
    const shards = Array.from({ length: DETAIL_SHARD_COUNT }, (_, i) => i);
    await parallel(shards, 4, async (i) => {
      signal?.throwIfAborted();
      const size = await writeJsonGz(path.join(tmp, "details", `${shardName(i)}.json`), files.shard(i));
      sizes.push(size);
    });
    signal?.throwIfAborted();
    const bytes = sizes.reduce((a, b) => a + b, 0);
    await rename(tmp, final);
    return { bytes, written: true };
  } catch (e) {
    await rm(tmp, { recursive: true, force: true });
    throw e;
  }
}

export async function writeManifest(out: string, manifest: Manifest): Promise<void> {
  await writeJsonGz(path.join(out, "manifest.json"), manifest);
}

export async function readManifest(out: string): Promise<Manifest | undefined> {
  try {
    return await readJsonGz<Manifest>(path.join(out, "manifest.json"));
  } catch (e) {
    log.warn(`cannot read the manifest: ${String(e)}`);
    return undefined;
  }
}

export function manifestFiles(generation: string, product?: string): Manifest["files"] {
  return {
    index: `${generation}/index.json`,
    detailShards: { pathTemplate: `${generation}/details/{shard}.json`, count: DETAIL_SHARD_COUNT },
    patterns: `${generation}/patterns.json`,
    ...(product ? { product: `${generation}/${product}` } : {}),
  };
}

const GENERATION_RE = /^[0-9a-f]{16}$/;

/** Deletes generation directories other than `keep`, and stale temporary directories. */
export async function pruneGenerations(out: string, keep: string[]): Promise<void> {
  for (const entry of await readdir(out, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".tmp-") || (GENERATION_RE.test(entry.name) && !keep.includes(entry.name))) {
      await rm(path.join(out, entry.name), { recursive: true, force: true });
      log.debug(`pruned ${entry.name}`);
    }
  }
}

/** Deletes product files of a generation except `keep` (file names without .gz). */
export async function pruneProducts(out: string, generation: string, keep: string[]): Promise<void> {
  let names: string[];
  try {
    names = await readdir(path.join(out, generation));
  } catch {
    return;
  }
  for (const name of names) {
    if (/^product-[0-9a-f]+\.json\.gz$/.test(name) && !keep.includes(name.slice(0, -3))) {
      await rm(path.join(out, generation, name), { force: true });
    }
  }
}

/** Writes status.json; calls are serialised and the last state wins. */
export class StatusWriter {
  private status: DaemonStatus;
  private pending: Promise<void> = Promise.resolve();
  private readonly out: string;
  private disabled = false;

  constructor(out: string, daemonVersion: string) {
    this.out = out;
    this.status = {
      formatVersion: FORMAT_VERSION,
      daemonVersion,
      state: "starting",
      updatedAt: new Date().toISOString(),
    };
  }

  get current(): DaemonStatus {
    return this.status;
  }

  update(change: Partial<Omit<DaemonStatus, "formatVersion" | "daemonVersion" | "updatedAt">>): Promise<void> {
    const next: DaemonStatus = { ...this.status, ...change, updatedAt: new Date().toISOString() };
    if (!("message" in change)) delete next.message;
    this.status = next;
    const snapshot = next;
    this.pending = this.pending
      .then(async () => {
        if (this.disabled) return;
        await mkdir(this.out, { recursive: true });
        await writeJsonGz(path.join(this.out, "status.json"), snapshot);
      })
      .catch((e) => log.warn(`cannot write status.json: ${String(e)}`));
    return this.pending;
  }

  /** Stops writing (used by the release, §6.8). */
  async disable(): Promise<void> {
    this.disabled = true;
    await this.pending;
  }
}

/** Deletes everything the daemon published under `out` (§6.8 step 2). */
export async function releaseData(out: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(out);
  } catch {
    return;
  }
  // Generations and estimates first, then status.json and manifest.json.
  const last = new Set(["status.json.gz", "manifest.json.gz"]);
  for (const name of entries.filter((n) => !last.has(n))) {
    await rm(path.join(out, name), { recursive: true, force: true });
  }
  for (const name of last) await rm(path.join(out, name), { force: true });
}

/**
 * Makes `<webUi>/packages/data` a symlink to `out` (§6.1). Skipped when `out` is inside `webUi`.
 * Returns false if it was skipped or not possible.
 */
export async function ensureDataSymlink(webUi: string, out: string): Promise<boolean> {
  const absOut = path.resolve(out);
  const absWebUi = path.resolve(webUi);
  if (absOut === absWebUi || absOut.startsWith(absWebUi + path.sep)) return false;
  const pkgDir = path.join(absWebUi, "packages");
  if (!(await isDir(pkgDir))) {
    log.warn(`${pkgDir} does not exist; the page is not deployed, the data symlink is not created`);
    return false;
  }
  const link = path.join(pkgDir, "data");
  let st;
  try {
    st = await lstat(link);
  } catch {
    st = undefined;
  }
  if (st?.isSymbolicLink()) {
    if ((await readlink(link)) === absOut) return true;
  } else if (st?.isDirectory()) {
    log.warn(`replacing the directory ${link} with a symlink to ${absOut}`);
    await rm(link, { recursive: true, force: true });
  }
  const tmp = tmpName(link);
  await symlink(absOut, tmp);
  await rename(tmp, link);
  log.info(`${link} -> ${absOut}`);
  return true;
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) total += (await stat(path.join(entry.parentPath, entry.name))).size;
  }
  return total;
}
