// Data formats published by the daemon and read by the page (SPECIFICATION.md §5).

export const FORMAT_VERSION = 1 as const;

/** Number of detail shards (§5.4). */
export const DETAIL_SHARD_COUNT = 256;

export type DaemonState =
  | "starting"
  | "waiting-for-repos"
  | "indexing"
  | "estimating"
  | "ready"
  | "error";

/** `status.json` (§5.1) */
export interface DaemonStatus {
  formatVersion: typeof FORMAT_VERSION;
  daemonVersion: string;
  state: DaemonState;
  /** Human-readable, English. */
  message?: string;
  /** Current index generation (= manifest.generation). */
  generation?: string;
  estimateId?: string;
  estimateState?: "disabled" | "pending" | "ok" | "failed" | "conflict";
  estimateSource?: "agama-testcase" | "zypper-dry-run";
  bootstrapEntryRemoved?: boolean;
  /** ISO 8601 */
  updatedAt: string;
}

export type RepoType = "rpm-md" | "susetags" | "plaindir" | "unknown";
export type RepoStatus = "ok" | "unsupported" | "no-metadata" | "error";

export interface RepoInfo {
  /** Index used in PackageIndex.repo. */
  id: number;
  alias: string;
  name: string;
  /** Sanitised: no userinfo, no query string, no fragment (§10). */
  url: string;
  /** libzypp: lower = preferred, default 99. */
  priority: number;
  enabled: boolean;
  type: RepoType;
  status: RepoStatus;
  message?: string;
  packageCount: number;
  /** repomd.xml <revision> */
  revision?: string;
}

/** `manifest.json` (§5.2) */
export interface Manifest {
  formatVersion: typeof FORMAT_VERSION;
  /** sha256 (hex, first 16 chars) of daemonVersion + every repo fingerprint. */
  generation: string;
  createdAt: string;
  /** Number of variants in the index. */
  packageCount: number;
  /** Number of distinct names. */
  nameCount: number;
  repositories: RepoInfo[];
  files: {
    /** "<generation>/index.json" */
    index: string;
    /** "<generation>/details/{shard}.json", 256 shards */
    detailShards: { pathTemplate: string; count: number };
    /** "<generation>/patterns.json" */
    patterns?: string;
    /** "<generation>/product-<hash>.json" */
    product?: string;
  };
}

/** Bits of PackageIndex.flags (§5.3). */
export const PackageFlag = {
  /** The package provides "pattern()". */
  Pattern: 1 << 0,
  /** -debuginfo / -debugsource */
  Debug: 1 << 1,
  /** -devel */
  Devel: 1 << 2,
  /** -lang / -doc */
  LangDoc: 1 << 3,
  /** -32bit / -64bit (multilib) */
  Multilib: 1 << 4,
} as const;

/** `<generation>/index.json` (§5.3): one entry per variant, column-oriented. */
export interface PackageIndex {
  formatVersion: typeof FORMAT_VERSION;
  generation: string;
  count: number;
  /** Interned, e.g. ["noarch","x86_64","i586"]. */
  archs: string[];
  /** Interned. */
  licenses: string[];
  name: string[];
  /** "[epoch:]version-release" */
  edition: string[];
  /** Index into archs. */
  arch: number[];
  /** RepoInfo.id */
  repo: number[];
  summary: string[];
  /** Bytes (<size installed>). */
  installSize: number[];
  /** Bytes (<size package>). */
  downloadSize: number[];
  /** Index into licenses. */
  license: number[];
  /** PackageFlag bits. */
  flags: number[];
}

/** One variant in a detail shard (§5.4). */
export interface PackageDetail {
  edition: string;
  arch: string;
  repo: number;
  description: string;
  url?: string;
  sourceRpm?: string;
  /** Unix seconds. */
  buildTime?: number;
  requires?: string[];
  recommends?: string[];
  supplements?: string[];
  provides?: string[];
}

/** `<generation>/details/<shard>.json`: name → one detail per variant, in index order. */
export type DetailShard = Record<string, PackageDetail[]>;

/** `<generation>/patterns.json` (§5.5) */
export type PatternMap = Record<
  string,
  {
    /** e.g. "patterns-kde-kde" */
    package: string;
    /** Package names present in the index. */
    requires: string[];
    recommends: string[];
  }
>;

/** `<generation>/product-<hash>.json` (§5.6) */
export interface ProductInfo {
  id: string;
  mode?: string;
  baseProduct?: string;
  mandatoryPackages: string[];
  optionalPackages: string[];
  mandatoryPatterns: string[];
  optionalPatterns: string[];
}

/** Shard file name for a package name: two lowercase hex digits (§5.4). */
export function shardName(shard: number): string {
  return shard.toString(16).padStart(2, "0");
}
