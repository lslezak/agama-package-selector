// Builds one data generation in memory (SPECIFICATION.md §5.3–5.5).
//
// Memory: the scanner returns substrings of large decoded chunks. V8 keeps such "sliced"
// strings pointing to their parent, so every string kept here is copied first (detach()).
// Details are serialised to UTF-8 JSON buffers right away (off the JS heap, one byte per ASCII
// character) and a shard is assembled only when it is written.

import {
  DETAIL_SHARD_COUNT,
  FORMAT_VERSION,
  PackageFlag,
  evrcmp,
  shardOf,
  type PackageDetail,
  type PackageIndex,
  type PatternMap,
} from "@aps/shared";
import type { RawPackage } from "./primary-scanner.ts";

/** Copies a string so that it does not keep a larger parent string alive. */
export function detach(s: string): string {
  // V8 copies substrings shorter than 13 characters anyway.
  return s.length < 13 ? s : Buffer.from(s, "utf8").toString("utf8");
}

const LIST_CAP = 200;
const PROVIDES_CAP = 50;

function capped(list: string[], cap: number): string[] | undefined {
  if (list.length === 0) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of list) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= cap) break;
  }
  return out;
}

const DOCUMENTATION = /-(docs?|doc-html|doc-pdf)$/;

/** Also inside a rich dependency: "(kernel and modalias(...))". */
const MODALIAS = /(^|[ (])modalias\(/;

export function flagsOf(
  pkg: Pick<RawPackage, "name" | "patternName" | "productName" | "provides" | "supplements" | "enhances">,
): number {
  const n = pkg.name;
  let f = 0;
  const pattern = pkg.patternName !== undefined || pkg.provides.includes("pattern()");
  if (pattern) f |= PackageFlag.Pattern;
  if (n.endsWith("-debuginfo") || n.endsWith("-debugsource")) f |= PackageFlag.Debug;
  // Not for patterns, like patterns-devel-base-devel_basis-32bit: they contain no such files.
  if (!pattern && (n.endsWith("-devel") || n.includes("-devel-"))) f |= PackageFlag.Devel;
  if (DOCUMENTATION.test(n)) f |= PackageFlag.Documentation;
  if (!pattern && (n.endsWith("-32bit") || n.endsWith("-64bit"))) f |= PackageFlag.Multilib;
  if ([pkg.supplements, pkg.enhances, pkg.provides].some((list) => list.some((c) => MODALIAS.test(c))))
    f |= PackageFlag.Hardware;
  if (pkg.provides.some((c) => c.startsWith("firmware("))) f |= PackageFlag.Hardware;
  if (pkg.provides.some((c) => c.startsWith("locale("))) f |= PackageFlag.Localization;
  if (pkg.provides.includes("application()")) f |= PackageFlag.Application;
  if (pkg.productName !== undefined) f |= PackageFlag.Product;
  return f;
}

interface Variant {
  name: string;
  edition: string;
  arch: number;
  repo: number;
  priority: number;
  summary: string;
  installSize: number;
  downloadSize: number;
  license: number;
  flags: number;
  patternName?: string | undefined;
  productName?: string | undefined;
  /** UTF-8 JSON of the PackageDetail. */
  detail: Buffer;
}

interface PatternSource {
  name: string;
  variant: Variant;
  visible?: string | undefined;
  requires: string[];
  recommends: string[];
}

export interface BuiltGeneration {
  /** index.json without the generation id (filled in by the writer). */
  index: Omit<PackageIndex, "generation">;
  /** Assembles the JSON of detail shard i (0 ≤ i < DETAIL_SHARD_COUNT). */
  shard: (i: number) => Buffer;
  patterns: PatternMap;
  packageCount: number;
  nameCount: number;
  /** Packages per repository id. */
  repoCounts: Map<number, number>;
}

class Interner {
  readonly list: string[] = [];
  private readonly ids = new Map<string, number>();
  id(s: string): number {
    let id = this.ids.get(s);
    if (id === undefined) {
      id = this.list.length;
      const own = detach(s);
      this.list.push(own);
      this.ids.set(own, id);
    }
    return id;
  }
}

const byteOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const OPEN_BRACE = Buffer.from("{");
const CLOSE_BRACE = Buffer.from("}");
const CLOSE_BRACKET = Buffer.from("]");
const COMMA = Buffer.from(",");

export class GenerationBuilder {
  private readonly variants: Variant[] = [];
  private readonly patternSources: PatternSource[] = [];
  private readonly archs = new Interner();
  private readonly licenses = new Interner();
  private readonly repoCounts = new Map<number, number>();
  private readonly withDeps: boolean;

  constructor(options: { withDeps?: boolean } = {}) {
    this.withDeps = options.withDeps ?? true;
  }

  get size(): number {
    return this.variants.length;
  }

  add(repo: number, priority: number, pkg: RawPackage): void {
    const detail: PackageDetail = {
      edition: pkg.edition,
      arch: pkg.arch,
      repo,
      description: pkg.description,
      url: pkg.url,
      sourceRpm: pkg.sourceRpm,
      buildTime: pkg.buildTime,
    };
    if (this.withDeps) {
      detail.requires = capped(pkg.requires, LIST_CAP);
      detail.recommends = capped(pkg.recommends, LIST_CAP);
      detail.supplements = capped(pkg.supplements, LIST_CAP);
      detail.provides = capped(pkg.provides, PROVIDES_CAP);
    }
    const variant: Variant = {
      name: detach(pkg.name),
      edition: detach(pkg.edition),
      arch: this.archs.id(pkg.arch),
      repo,
      priority,
      summary: detach(pkg.summary),
      installSize: pkg.installSize,
      downloadSize: pkg.downloadSize,
      license: this.licenses.id(pkg.license),
      flags: flagsOf(pkg),
      patternName: pkg.patternName === undefined ? undefined : detach(pkg.patternName),
      productName: pkg.productName === undefined ? undefined : detach(pkg.productName),
      detail: Buffer.from(JSON.stringify(detail), "utf8"),
    };
    this.variants.push(variant);
    this.repoCounts.set(repo, (this.repoCounts.get(repo) ?? 0) + 1);
    if (variant.patternName !== undefined) {
      this.patternSources.push({
        name: variant.patternName,
        variant,
        visible: pkg.patternVisible === undefined ? undefined : detach(pkg.patternVisible),
        requires: pkg.requires.map(detach),
        recommends: pkg.recommends.map(detach),
      });
    }
  }

  build(): BuiltGeneration {
    const archList = this.archs.list;
    // name (byte order), repo priority (lower first), edition (newest first); arch and repo id
    // make the order deterministic.
    this.variants.sort(
      (a, b) =>
        byteOrder(a.name, b.name) ||
        a.priority - b.priority ||
        evrcmp(b.edition, a.edition) ||
        byteOrder(archList[a.arch]!, archList[b.arch]!) ||
        a.repo - b.repo,
    );

    const n = this.variants.length;
    const index: Omit<PackageIndex, "generation"> = {
      formatVersion: FORMAT_VERSION,
      count: n,
      archs: archList,
      licenses: this.licenses.list,
      name: new Array<string>(n),
      edition: new Array<string>(n),
      arch: new Array<number>(n),
      repo: new Array<number>(n),
      summary: new Array<string>(n),
      installSize: new Array<number>(n),
      downloadSize: new Array<number>(n),
      license: new Array<number>(n),
      flags: new Array<number>(n),
    };

    const patternNames: Record<string, string> = {};
    const productNames: Record<string, string> = {};

    // Per shard: [first, end) ranges of variants sharing a name, in index order.
    const shardRanges: number[][] = Array.from({ length: DETAIL_SHARD_COUNT }, () => []);
    let nameCount = 0;
    let i = 0;
    while (i < n) {
      const name = this.variants[i]!.name;
      const first = i;
      for (; i < n && this.variants[i]!.name === name; i++) {
        const v = this.variants[i]!;
        index.name[i] = v.name;
        index.edition[i] = v.edition;
        index.arch[i] = v.arch;
        index.repo[i] = v.repo;
        index.summary[i] = v.summary;
        index.installSize[i] = v.installSize;
        index.downloadSize[i] = v.downloadSize;
        index.license[i] = v.license;
        index.flags[i] = v.flags;
        // The best variant comes first.
        if (v.patternName !== undefined) patternNames[name] ??= v.patternName;
        if (v.productName !== undefined) productNames[name] ??= v.productName;
      }
      shardRanges[shardOf(name)]!.push(first, i);
      nameCount++;
    }
    index.patternNames = patternNames;
    index.productNames = productNames;
    const variants = this.variants;
    const shard = (k: number): Buffer => {
      const ranges = shardRanges[k]!;
      const parts: Buffer[] = [OPEN_BRACE];
      for (let r = 0; r < ranges.length; r += 2) {
        const from = ranges[r]!;
        const to = ranges[r + 1]!;
        if (r > 0) parts.push(COMMA);
        parts.push(Buffer.from(`${JSON.stringify(variants[from]!.name)}:[`, "utf8"));
        for (let v = from; v < to; v++) {
          if (v > from) parts.push(COMMA);
          parts.push(variants[v]!.detail);
        }
        parts.push(CLOSE_BRACKET);
      }
      parts.push(CLOSE_BRACE);
      return Buffer.concat(parts);
    };

    const names = new Set(index.name);
    const patterns: PatternMap = {};
    // The best variant of a pattern package (first in index order) defines the pattern.
    const order = new Map(this.variants.map((v, k) => [v, k]));
    const sources = [...this.patternSources].sort((a, b) => order.get(a.variant)! - order.get(b.variant)!);
    for (const p of sources) {
      if (patterns[p.name]) continue;
      const resolve = (list: string[]) => [...new Set(list.filter((cap) => names.has(cap)))];
      patterns[p.name] = {
        package: p.variant.name,
        visible: p.visible !== undefined && (p.visible === "" || names.has(p.visible)),
        requires: resolve(p.requires),
        recommends: resolve(p.recommends),
      };
    }

    return { index, shard, patterns, packageCount: n, nameCount, repoCounts: this.repoCounts };
  }
}
