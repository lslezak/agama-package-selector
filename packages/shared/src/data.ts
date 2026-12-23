// Data formats published by the daemon and read by the page (SPECIFICATION.md §5).

export const FORMAT_VERSION = 1 as const;

/** Number of detail shards (§5.4). */
export const DETAIL_SHARD_COUNT = 256;

export type DaemonState = "starting" | "waiting-for-repos" | "indexing" | "estimating" | "ready" | "error";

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
  estimateSource?: EstimateSource;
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
  /** -devel, except for pattern packages */
  Devel: 1 << 2,
  // Bit 3 is not used any more.
  /** -32bit / -64bit (multilib), except for pattern packages */
  Multilib: 1 << 4,
  /** For certain hardware: "modalias(...)" in the supplements, enhances or provides, or provides "firmware(...)". */
  Hardware: 1 << 5,
  /** The package provides "locale(...)". */
  Localization: 1 << 6,
  /** The package provides "product(<name>)". */
  Product: 1 << 7,
  /** -doc, -docs, -doc-html, -doc-pdf */
  Documentation: 1 << 8,
  /** A desktop application: the package provides "application()". */
  Application: 1 << 9,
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
  /** Pattern packages: package name → pattern name, also of patterns that another package defines. */
  patternNames?: Record<string, string>;
  /** Release packages: package name → product name. */
  productNames?: Record<string, string>;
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
    /** Meant to be offered to the user ("pattern-visible()", like libzypp's userVisible()). */
    visible: boolean;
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
  /** The kernel package Agama always selects (products.d `software.kernel`, default kernel-default). */
  kernel?: string;
}

export type EstimateSource = "agama-testcase" | "zypper-dry-run";

/** One package of the installation set: the variant Agama (or zypper) chose. */
export interface EstimatePackage {
  name: string;
  /** "[epoch:]version-release" */
  edition: string;
  arch: string;
  /** Repository alias (RepoInfo.alias). */
  repo: string;
}

/**
 * `estimate-<id>.json` (§5.7): the installation set, exact (Agama's solver testcase) or estimated
 * (zypper dry-run).
 */
export interface InstallEstimate {
  formatVersion: typeof FORMAT_VERSION;
  id: string;
  source: EstimateSource;
  /** Index generation that was current when it was computed. */
  generation: string;
  computedAt: string;
  durationMs: number;
  result: "ok" | "conflict" | "failed";
  /** On a conflict: one text per problem. */
  problems?: string[];
  message?: string;
  /** zypper only: what was passed to the solver. */
  inputs?: {
    product?: string;
    patterns: string[];
    packages: string[];
    /** Names zypper did not find (not passed in the final run). */
    skippedUnknown: string[];
    /**
     * Packages `zypper inr` selects for this system's hardware, file systems and languages, as
     * passed in the final run (left out when they conflicted with the selection, §6.4.1).
     */
    systemSupplements?: string[];
    onlyRequired: boolean;
  };
  packages: EstimatePackage[];
  /** Pattern names in the transaction. */
  patterns: string[];
  /** Product names in the transaction. */
  products: string[];
}

/** File name of an installation set, relative to the data directory (without .gz). */
export function estimateFileName(id: string): string {
  return `estimate-${id}.json`;
}

/** Shard file name for a package name: two lowercase hex digits (§5.4). */
export function shardName(shard: number): string {
  return shard.toString(16).padStart(2, "0");
}
