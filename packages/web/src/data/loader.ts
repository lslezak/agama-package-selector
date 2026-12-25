// Loads the daemon's data files from its REST API (SPECIFICATION.md §4.2, §5, §8.2). Agama's login
// cookie authenticates the requests.

import {
  DATA_URL,
  DETAIL_SHARD_COUNT,
  estimateFileName,
  FORMAT_VERSION,
  fnv1a32,
  shardName,
  type DaemonStatus,
  type DetailShard,
  type InstallEstimate,
  type Manifest,
  type PackageDetail,
  type PackageIndex,
  type PatternMap,
  type ProductInfo,
} from "@aps/shared";
import { UnauthorizedError } from "../api/agama.ts";

/** No data: the daemon is not running (503), or it is replacing the file (404). */
export class DataNotFoundError extends Error {}

/** The data was written by a daemon with another format version (§8.2). */
export class FormatVersionError extends Error {
  readonly direction: "newer" | "older";
  constructor(found: unknown) {
    const newer = typeof found === "number" && found > FORMAT_VERSION;
    super(`The package data service is ${newer ? "newer" : "older"} than this page`);
    this.direction = newer ? "newer" : "older";
  }
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(DATA_URL + path, { cache: "no-store", credentials: "same-origin" });
  if (res.status === 401) throw new UnauthorizedError("Unauthorized", 401);
  if (res.status === 404 || res.status === 503) throw new DataNotFoundError(`${path} not found`);
  if (!res.ok) throw new Error(`${path}: ${res.status} ${res.statusText}`);
  return (await res.json()) as T;
}

function checkFormat<T extends { formatVersion?: unknown }>(data: T): T {
  if (data.formatVersion !== FORMAT_VERSION) throw new FormatVersionError(data.formatVersion);
  return data;
}

export const fetchDaemonStatus = async () => checkFormat(await fetchJson<DaemonStatus>("status.json"));
export const fetchManifest = async () => checkFormat(await fetchJson<Manifest>("manifest.json"));

export interface GenerationData {
  manifest: Manifest;
  index: PackageIndex;
  patterns: PatternMap;
}

/** Loads the index and patterns of one generation (files under a generation never change). */
export async function fetchGeneration(manifest: Manifest): Promise<GenerationData> {
  const [index, patterns] = await Promise.all([
    fetchJson<PackageIndex>(manifest.files.index).then(checkFormat),
    manifest.files.patterns ? fetchJson<PatternMap>(manifest.files.patterns) : Promise.resolve({}),
  ]);
  if (index.generation !== manifest.generation) throw new Error("The index does not match the manifest");
  return { manifest, index, patterns };
}

/** The installation set (§5.7); files are immutable per id. */
export const fetchEstimate = async (id: string) => checkFormat(await fetchJson<InstallEstimate>(estimateFileName(id)));

/** The product file (§5.6); it can change without the generation changing. */
export const fetchProduct = (file: string) => fetchJson<ProductInfo>(file);

/** Lazily loaded detail shards (§5.4), an LRU of 32 shards per generation. */
export class DetailCache {
  static readonly SIZE = 32;
  private readonly manifest: Manifest;
  private readonly shards = new Map<number, Promise<DetailShard>>();

  constructor(manifest: Manifest) {
    this.manifest = manifest;
  }

  get generation(): string {
    return this.manifest.generation;
  }

  private shard(i: number): Promise<DetailShard> {
    let p = this.shards.get(i);
    if (p) {
      // Most recently used goes last.
      this.shards.delete(i);
      this.shards.set(i, p);
      return p;
    }
    const { pathTemplate } = this.manifest.files.detailShards;
    p = fetchJson<DetailShard>(pathTemplate.replace("{shard}", shardName(i)));
    p.catch(() => this.shards.delete(i));
    this.shards.set(i, p);
    while (this.shards.size > DetailCache.SIZE) this.shards.delete(this.shards.keys().next().value!);
    return p;
  }

  /** Details of every variant of `name`, in index order; empty if the name is unknown. */
  async details(name: string): Promise<PackageDetail[]> {
    const count = this.manifest.files.detailShards.count || DETAIL_SHARD_COUNT;
    const shard = await this.shard(fnv1a32(name) % count);
    return shard[name] ?? [];
  }

  get cachedShards(): number {
    return this.shards.size;
  }
}
