// Row model: one row per package name, variants folded in (SPECIFICATION.md §8.3).
//
// Built once per generation. Per-row state that changes (selection, product, patterns) lives in
// a separate Uint8Array (`RowState`), so that a state change never rebuilds the model.

import type { Draft } from "./draft.ts";
import {
  evrcmp,
  type InstallEstimate,
  type Manifest,
  type PackageIndex,
  type PatternMap,
  type ProductInfo,
  type RepoInfo,
} from "@aps/shared";

export interface RowModel {
  generation: string;
  index: PackageIndex;
  repos: RepoInfo[];
  /** RepoInfo by id. */
  repoById: Map<number, RepoInfo>;
  /** The most common architecture other than noarch: the system architecture (§6.3 filter). */
  systemArch: string;
  rowCount: number;
  /** First variant of each row in the index. Variants of a row are consecutive. */
  rowFirst: Uint32Array;
  rowVariantCount: Uint16Array;
  /** The variant shown for the row (§8.3). */
  rowBest: Uint32Array;
  /** Row of a package name. */
  rowOfName: Map<string, number>;
  /** Pattern name → rows the pattern requires or recommends (§5.5). */
  patternRows: Map<string, Uint32Array>;
  /** Row → names of the patterns that require or recommend it. */
  patternsOfRow: Map<number, string[]>;
  patterns: PatternMap;
}

/** Bits of the per-row state (§8.3). */
export const RowState = {
  /** In config.software.packages (applied). */
  SelectedByUser: 1 << 0,
  ProductMandatory: 1 << 1,
  ProductOptional: 1 << 2,
  InSelectedPattern: 1 << 3,
  /** Draft: to be added to software.packages. */
  PendingAdd: 1 << 4,
  /** Draft: to be removed from software.packages. */
  PendingRemove: 1 << 5,
  /** In the installation set (exact or estimated, see InstallEstimate.source). */
  WillInstall: 1 << 6,
  /** Installed without being selected by the user, see buildRowState(). */
  Automatic: 1 << 7,
} as const;

/** Selected by the user once the draft is applied. */
export const isEffectivelySelected = (s: number) =>
  (s & RowState.PendingAdd) !== 0 || ((s & RowState.SelectedByUser) !== 0 && (s & RowState.PendingRemove) === 0);

/** What the icon of a row shows; also the order of the selection column. */
export const SelectionStatus = { None: 0, Auto: 1, User: 2 } as const;

export function selectionStatus(s: number): (typeof SelectionStatus)[keyof typeof SelectionStatus] {
  if (isEffectivelySelected(s)) return SelectionStatus.User;
  return s & RowState.Automatic ? SelectionStatus.Auto : SelectionStatus.None;
}

/** The draft bits: pending changes that are not applied yet. */
export const PENDING = RowState.PendingAdd | RowState.PendingRemove;

/**
 * Order of the "Labels" column: rows with the same labels are together, and the label shown first
 * counts most; 0 without labels. Must match the labels of rowLabels() in PackageTable.tsx.
 */
export function labelRank(s: number): number {
  let rank = 0;
  if (s & RowState.PendingAdd) rank = 32;
  else if (s & RowState.PendingRemove) rank = 16;
  else if (s & RowState.SelectedByUser) rank = 8;
  if (s & (RowState.ProductMandatory | RowState.ProductOptional)) rank |= 4;
  if (s & RowState.InSelectedPattern) rank |= 2;
  if (s & RowState.WillInstall && !(s & (RowState.SelectedByUser | RowState.PendingAdd))) rank |= 1;
  return rank;
}

function mostCommonArch(index: PackageIndex): string {
  const counts = new Uint32Array(index.archs.length);
  for (const a of index.arch) counts[a]!++;
  let best = -1;
  for (let a = 0; a < counts.length; a++) {
    if (index.archs[a] === "noarch") continue;
    if (best < 0 || counts[a]! > counts[best]!) best = a;
  }
  return best >= 0 ? index.archs[best]! : "noarch";
}

export function buildRowModel(manifest: Manifest, index: PackageIndex, patterns: PatternMap = {}): RowModel {
  const n = index.count;
  const repoById = new Map(manifest.repositories.map((r) => [r.id, r]));
  const priority = (repo: number) => repoById.get(repo)?.priority ?? 99;
  const systemArch = mostCommonArch(index);
  const archRank = index.archs.map((a) => (a === systemArch ? 0 : a === "noarch" ? 1 : 2));

  // Rows: the index is sorted by name, so the variants of one name are consecutive.
  const first = new Uint32Array(n);
  const count = new Uint16Array(n);
  let rows = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0 && index.name[i] === index.name[i - 1]) {
      count[rows - 1]!++;
    } else {
      first[rows] = i;
      count[rows] = 1;
      rows++;
    }
  }
  const rowFirst = first.slice(0, rows);
  const rowVariantCount = count.slice(0, rows);

  // Best variant: lowest priority number, then highest edition, then system arch over noarch.
  const rowBest = new Uint32Array(rows);
  const rowOfName = new Map<string, number>();
  for (let r = 0; r < rows; r++) {
    const f = rowFirst[r]!;
    let best = f;
    for (let v = f + 1; v < f + rowVariantCount[r]!; v++) {
      const cmp =
        priority(index.repo[v]!) - priority(index.repo[best]!) ||
        evrcmp(index.edition[best]!, index.edition[v]!) ||
        archRank[index.arch[v]!]! - archRank[index.arch[best]!]!;
      if (cmp < 0) best = v;
    }
    rowBest[r] = best;
    rowOfName.set(index.name[f]!, r);
  }

  const patternRows = new Map<string, Uint32Array>();
  const patternsOfRow = new Map<number, string[]>();
  for (const [pattern, p] of Object.entries(patterns)) {
    const set = new Set<number>();
    for (const name of [...p.requires, ...p.recommends]) {
      const r = rowOfName.get(name);
      if (r !== undefined) set.add(r);
    }
    const list = Uint32Array.from(set).sort();
    patternRows.set(pattern, list);
    for (const r of list) {
      const names = patternsOfRow.get(r);
      if (names) names.push(pattern);
      else patternsOfRow.set(r, [pattern]);
    }
  }

  return {
    generation: index.generation,
    index,
    repos: manifest.repositories,
    repoById,
    systemArch,
    rowCount: rows,
    rowFirst,
    rowVariantCount,
    rowBest,
    rowOfName,
    patternRows,
    patternsOfRow,
    patterns,
  };
}

export interface StateInputs {
  /** `config.software.packages` */
  selected: readonly string[];
  product?: ProductInfo | undefined;
  /** Patterns in state "user" or "auto" in `proposal.software.patterns`. */
  selectedPatterns: readonly string[];
  /** Pending changes (§8.6). */
  draft?: Draft | undefined;
  /** Package names of the installation set (§5.7). */
  installSet?: readonly string[] | undefined;
}

/** Computes the per-row state bits (§8.3). Names that are not in the index are returned apart. */
export function buildRowState(model: RowModel, inputs: StateInputs): { state: Uint8Array; unavailable: string[] } {
  const state = new Uint8Array(model.rowCount);
  const unavailable: string[] = [];
  const mark = (names: readonly string[], bit: number, missing?: string[]) => {
    for (const name of names) {
      const r = model.rowOfName.get(name);
      if (r !== undefined) state[r]! |= bit;
      else missing?.push(name);
    }
  };
  mark(inputs.selected, RowState.SelectedByUser, unavailable);
  mark(inputs.draft?.add ?? [], RowState.PendingAdd);
  mark(inputs.draft?.remove ?? [], RowState.PendingRemove);
  mark(inputs.product?.mandatoryPackages ?? [], RowState.ProductMandatory);
  mark(inputs.product?.optionalPackages ?? [], RowState.ProductOptional);
  mark(inputs.installSet ?? [], RowState.WillInstall);
  for (const pattern of inputs.selectedPatterns) {
    const rows = model.patternRows.get(pattern);
    if (rows) for (const r of rows) state[r]! |= RowState.InSelectedPattern;
  }
  // The installation set tells what is installed. It also contains the user's own packages, so for
  // those (when they are about to be removed), and without a set, the product and the patterns count.
  const requested = RowState.ProductMandatory | RowState.ProductOptional | RowState.InSelectedPattern;
  for (let r = 0; r < state.length; r++) {
    const s = state[r]!;
    const bits = inputs.installSet && !(s & RowState.SelectedByUser) ? RowState.WillInstall : requested;
    if (s & bits) state[r] = s | RowState.Automatic;
  }
  return { state, unavailable };
}

export interface InstallSetSummary {
  count: number;
  /** Bytes, summed from the index (exact mode) or taken from zypper. */
  installSize: number;
  downloadSize: number;
  /** Packages of the set that are not in the shown index (another generation). */
  missing: number;
}

/**
 * Sizes of an installation set (§6.4.0 step 3): each package is matched to the variant with the
 * same edition, arch and repository; if there is none (another generation), to the row's best
 * variant. zypper's own totals are used when it reported them.
 */
export function summarizeInstallSet(model: RowModel, estimate: InstallEstimate): InstallSetSummary {
  const { index } = model;
  const aliasOf = new Map([...model.repoById].map(([id, r]) => [id, r.alias]));
  let installSize = 0;
  let downloadSize = 0;
  let missing = 0;
  for (const p of estimate.packages) {
    const row = model.rowOfName.get(p.name);
    if (row === undefined) {
      missing++;
      continue;
    }
    let variant = model.rowBest[row]!;
    const first = model.rowFirst[row]!;
    for (let v = first; v < first + model.rowVariantCount[row]!; v++) {
      if (
        index.edition[v] === p.edition &&
        index.archs[index.arch[v]!] === p.arch &&
        aliasOf.get(index.repo[v]!) === p.repo
      ) {
        variant = v;
        break;
      }
    }
    installSize += index.installSize[variant]!;
    downloadSize += index.downloadSize[variant]!;
  }
  return {
    count: estimate.packages.length,
    installSize: estimate.installedSize ?? installSize,
    downloadSize: estimate.downloadSize ?? downloadSize,
    missing,
  };
}
