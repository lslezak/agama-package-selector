// The reindex job (SPECIFICATION.md §6.3) and product publishing (§5.6).

import { createHash } from "node:crypto";
import path from "node:path";
import { FORMAT_VERSION, sanitizeUrl, type Manifest, type ProductInfo, type RepoInfo } from "@aps/shared";
import { compatibleArchs } from "./arch.ts";
import { GenerationBuilder } from "./generation.ts";
import { log } from "./log.ts";
import { scanPrimary } from "./primary-scanner.ts";
import { productFileName } from "./product.ts";
import { hasIndexableRepos, type Discovery } from "./repos.ts";
import {
  manifestFiles,
  pruneGenerations,
  pruneProducts,
  readManifest,
  writeGeneration,
  writeJsonGz,
  writeManifest,
} from "./writer.ts";

/** Above this size a generation is rebuilt without dependency lists (§5). */
export const GENERATION_SIZE_LIMIT = 25 * 1024 * 1024;

export interface ReindexOptions {
  out: string;
  arch: string;
  daemonVersion: string;
  product?: ProductInfo;
  signal?: AbortSignal;
  /** For tests: override the size limit. */
  sizeLimit?: number;
}

export type ReindexResult =
  | { waiting: true }
  | {
      waiting: false;
      manifest: Manifest;
      /** Compressed size of the generation. */
      bytes: number;
      written: boolean;
      withDeps: boolean;
      durationMs: number;
    };

export function generationId(daemonVersion: string, arch: string, withDeps: boolean, fingerprint: string): string {
  return createHash("sha256")
    .update(JSON.stringify([daemonVersion, FORMAT_VERSION, arch, withDeps, fingerprint]))
    .digest("hex")
    .slice(0, 16);
}

export async function reindex(discovery: Discovery, options: ReindexOptions): Promise<ReindexResult> {
  if (!hasIndexableRepos(discovery)) return { waiting: true };
  const started = performance.now();
  let result = await buildAndWrite(discovery, options, true);
  if (result.bytes > (options.sizeLimit ?? GENERATION_SIZE_LIMIT)) {
    log.warn(
      `generation ${result.generation} is ${(result.bytes / 1e6).toFixed(1)} MB, above the limit; ` +
        "rebuilding it without dependency lists in the details",
    );
    const big = result.generation;
    result = await buildAndWrite(discovery, options, false);
    await pruneGenerations(options.out, [
      result.generation,
      ...(await previousGeneration(options.out, result.generation)),
    ]);
    log.debug(`removed oversized generation ${big}`);
  }

  let productFile: string | undefined;
  if (options.product) {
    productFile = productFileName(options.product);
    await writeJsonGz(path.join(options.out, result.generation, productFile), options.product);
  }

  const manifest: Manifest = {
    formatVersion: FORMAT_VERSION,
    generation: result.generation,
    createdAt: new Date().toISOString(),
    packageCount: result.packageCount,
    nameCount: result.nameCount,
    repositories: result.repositories,
    files: manifestFiles(result.generation, productFile),
  };
  const previous = await previousGeneration(options.out, result.generation);
  options.signal?.throwIfAborted();
  await writeManifest(options.out, manifest);
  await pruneGenerations(options.out, [result.generation, ...previous]);
  await pruneProducts(options.out, result.generation, productFile ? [productFile] : []);
  return {
    waiting: false,
    manifest,
    bytes: result.bytes,
    written: result.written,
    withDeps: result.withDeps,
    durationMs: Math.round(performance.now() - started),
  };
}

/** The generation of the current manifest, if it differs from `current`. */
async function previousGeneration(out: string, current: string): Promise<string[]> {
  const m = await readManifest(out);
  return m && m.generation !== current ? [m.generation] : [];
}

interface Built {
  generation: string;
  repositories: RepoInfo[];
  packageCount: number;
  nameCount: number;
  bytes: number;
  written: boolean;
  withDeps: boolean;
}

async function buildAndWrite(discovery: Discovery, options: ReindexOptions, withDeps: boolean): Promise<Built> {
  const accept = compatibleArchs(options.arch);
  const acceptArch = (a: string) => accept.has(a);
  const builder = new GenerationBuilder({ withDeps });
  const repositories: RepoInfo[] = [];
  let parsedRepos = 0;
  const errors: string[] = [];

  for (const [id, repo] of discovery.repos.entries()) {
    const s = repo.section;
    const info: RepoInfo = {
      id,
      alias: s.alias,
      name: s.name ?? s.alias,
      url: sanitizeUrl(s.baseurl ?? ""),
      priority: s.priority,
      enabled: s.enabled,
      type: repo.type,
      status: repo.status,
      packageCount: 0,
      ...(repo.message ? { message: repo.message } : {}),
      ...(repo.repomd?.revision ? { revision: repo.repomd.revision } : {}),
    };
    repositories.push(info);
    if (!s.enabled || repo.status !== "ok" || !repo.primaryFile) continue;
    const t0 = performance.now();
    const before = builder.size;
    try {
      await scanPrimary(repo.primaryFile, (pkg) => builder.add(id, s.priority, pkg), {
        acceptArch,
        signal: options.signal,
      });
      parsedRepos++;
      info.packageCount = builder.size - before;
      log.info(`${s.alias}: ${info.packageCount} packages (${Math.round(performance.now() - t0)} ms)`);
    } catch (e) {
      if (options.signal?.aborted) throw e;
      info.status = "error";
      info.message = e instanceof Error ? e.message : String(e);
      errors.push(`${s.alias}: ${info.message}`);
      log.error(`cannot index ${s.alias}: ${info.message}`);
    }
  }
  if (parsedRepos === 0) throw new Error(`no repository could be indexed: ${errors.join("; ")}`);

  options.signal?.throwIfAborted();
  const built = builder.build();
  const generation = generationId(options.daemonVersion, options.arch, withDeps, discovery.fingerprint);
  const { bytes, written } = await writeGeneration(
    options.out,
    {
      generation,
      index: { ...built.index, generation },
      shard: built.shard,
      patterns: built.patterns,
    },
    options.signal,
  );
  return {
    generation,
    repositories,
    packageCount: built.packageCount,
    nameCount: built.nameCount,
    bytes,
    written,
    withDeps,
  };
}

/**
 * Writes a product file into the current generation and points the manifest to it, keeping the
 * generation (§5.6). Returns false if there is no published generation.
 */
export async function publishProduct(out: string, product: ProductInfo | undefined): Promise<boolean> {
  const manifest = await readManifest(out);
  if (!manifest) return false;
  const file = product ? productFileName(product) : undefined;
  const current = manifest.files.product ? path.basename(manifest.files.product) : undefined;
  if (file === current) return true;
  if (product && file) await writeJsonGz(path.join(out, manifest.generation, file), product);
  const next: Manifest = { ...manifest, files: manifestFiles(manifest.generation, file) };
  await writeManifest(out, next);
  // Keep the previous product file for pages that still load the old manifest.
  await pruneProducts(
    out,
    manifest.generation,
    [file, current].filter((f): f is string => Boolean(f)),
  );
  return true;
}
