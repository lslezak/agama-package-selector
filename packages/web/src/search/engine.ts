// Search and filtering over the row model (SPECIFICATION.md §8.4). Runs in a Web Worker; pure
// and synchronous, so it is unit-tested directly.

import { PackageFlag } from "@aps/shared";
import { isEffectivelySelected, RowState } from "../model/rows.ts";

/** Columns the worker receives once per generation (structured clone). */
export interface SearchData {
  /** Per row. */
  names: string[];
  /** Per row: summary of the best variant. */
  summaries: string[];
  /** Per row: PackageFlag bits of the best variant. */
  flags: Uint8Array;
  /** Per row: install size of the best variant, bytes. */
  installSize: Float64Array;
  /** Per row: repo id of the best variant. */
  bestRepo: Uint16Array;
  rowFirst: Uint32Array;
  rowVariantCount: Uint16Array;
  /** Per variant. */
  variantRepo: Uint16Array;
  /** Per variant. */
  variantArch: Uint8Array;
  /** Sort rank of each repo id for the "repository" sort (by name). */
  repoRank: Uint16Array;
  /** Pattern name → rows it requires or recommends. */
  patternRows: Record<string, Uint32Array>;
}

export type StatusFilter = "selected" | "pending" | "product" | "pattern" | "install" | "not-selected";
export type HideOption = "debug" | "devel" | "langdoc" | "multilib";
export type SortOrder = "relevance" | "name" | "size" | "repo";

export interface SearchQuery {
  text: string;
  /** ORed; empty = all. */
  status: StatusFilter[];
  /** A row matches if any variant is in one of them; empty = all. */
  repos: number[];
  /** A row matches if any variant has one of them (indexes into PackageIndex.archs); empty = all. */
  archs: number[];
  /** Rows required or recommended by this pattern. */
  pattern?: string | undefined;
  /** Hidden package kinds. Exact name matches are never hidden. */
  hide: HideOption[];
  sort: SortOrder;
}

export const DEFAULT_HIDE: HideOption[] = ["debug"];

export interface SearchResult {
  rows: Uint32Array;
  total: number;
}

/** Match ranks (§8.4): lower is better. */
export const Rank = { Exact: 0, Prefix: 1, Substring: 2, Summary: 3 } as const;
const RANKS = 4;

export interface Token {
  kind: "plain" | "name" | "exact" | "glob";
  text: string;
  regex?: RegExp;
}

function globToRegExp(glob: string): RegExp {
  let src = "";
  for (const ch of glob) {
    if (ch === "*") src += ".*";
    else if (ch === "?") src += ".";
    else src += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${src}$`);
}

/**
 * Splits the query into ANDed tokens: `foo` (name or summary substring), `name:foo` (name only),
 * `"foo"` (exact name), and `*`/`?` globs (whole name).
 */
export function parseQuery(text: string): Token[] {
  const tokens: Token[] = [];
  for (const m of text.toLowerCase().matchAll(/"([^"]*)"?|(\S+)/g)) {
    if (m[1] !== undefined) {
      const t = m[1].trim();
      if (t) tokens.push({ kind: "exact", text: t });
      continue;
    }
    let t = m[2]!;
    let kind: Token["kind"] = "plain";
    if (t.startsWith("name:")) {
      t = t.slice(5);
      kind = "name";
    }
    if (!t) continue;
    if (/[*?]/.test(t)) tokens.push({ kind: "glob", text: t, regex: globToRegExp(t) });
    else tokens.push({ kind, text: t });
  }
  return tokens;
}

const HIDE_BITS: Record<HideOption, number> = {
  debug: PackageFlag.Debug,
  devel: PackageFlag.Devel,
  langdoc: PackageFlag.LangDoc,
  multilib: PackageFlag.Multilib,
};

export class SearchEngine {
  private readonly data: SearchData;
  private readonly names: string[];
  private readonly summaries: string[];
  private readonly buckets: Uint32Array[];
  private state: Uint8Array;

  constructor(data: SearchData, state?: Uint8Array) {
    this.data = data;
    this.names = data.names.map((s) => s.toLowerCase());
    this.summaries = data.summaries.map((s) => s.toLowerCase());
    const n = data.names.length;
    this.buckets = Array.from({ length: RANKS }, () => new Uint32Array(n));
    this.state = state ?? new Uint8Array(n);
  }

  get rowCount(): number {
    return this.names.length;
  }

  setState(state: Uint8Array): void {
    this.state = state;
  }

  /** Rank of row `r` for the tokens, or -1 if it does not match all of them. */
  private rank(r: number, tokens: Token[]): number {
    const name = this.names[r]!;
    let best: number = Rank.Summary;
    for (const t of tokens) {
      let rank: number;
      switch (t.kind) {
        case "exact":
          if (name !== t.text) return -1;
          rank = Rank.Exact;
          break;
        case "glob":
          if (!t.regex!.test(name)) return -1;
          rank = Rank.Substring;
          break;
        default: {
          const at = name.indexOf(t.text);
          if (at === 0) rank = name.length === t.text.length ? Rank.Exact : Rank.Prefix;
          else if (at > 0) rank = Rank.Substring;
          else if (t.kind === "plain" && this.summaries[r]!.includes(t.text)) rank = Rank.Summary;
          else return -1;
        }
      }
      if (rank < best) best = rank;
    }
    return best;
  }

  query(q: SearchQuery): SearchResult {
    const d = this.data;
    const n = this.names.length;
    const tokens = parseQuery(q.text);
    let hideMask = 0;
    for (const h of q.hide) hideMask |= HIDE_BITS[h];

    // Status filters are ORed. "selected" and "not-selected" are about the effective selection
    // (applied plus the draft); the others are plain state bits.
    let statusMask = 0;
    let selected = false;
    let notSelected = false;
    for (const s of q.status) {
      if (s === "selected") selected = true;
      else if (s === "not-selected") notSelected = true;
      else if (s === "pending") statusMask |= RowState.PendingAdd | RowState.PendingRemove;
      else if (s === "product") statusMask |= RowState.ProductMandatory | RowState.ProductOptional;
      else if (s === "install") statusMask |= RowState.WillInstall;
      else statusMask |= RowState.InSelectedPattern;
    }
    const statusFilter = statusMask !== 0 || selected || notSelected;

    const repoSet = q.repos.length ? new Set(q.repos) : undefined;
    const archSet = q.archs.length ? new Set(q.archs) : undefined;
    let patternRows: Set<number> | undefined;
    if (q.pattern !== undefined) patternRows = new Set(d.patternRows[q.pattern] ?? []);

    const counts = new Uint32Array(RANKS);
    const state = this.state;
    for (let r = 0; r < n; r++) {
      if (statusFilter) {
        const s = state[r]!;
        if ((s & statusMask) === 0) {
          const effective = isEffectivelySelected(s);
          if (!((selected && effective) || (notSelected && !effective))) continue;
        }
      }
      if (patternRows && !patternRows.has(r)) continue;
      if (repoSet || archSet) {
        const f = d.rowFirst[r]!;
        const end = f + d.rowVariantCount[r]!;
        let ok = false;
        for (let v = f; v < end && !ok; v++) {
          ok = (!repoSet || repoSet.has(d.variantRepo[v]!)) && (!archSet || archSet.has(d.variantArch[v]!));
        }
        if (!ok) continue;
      }
      let rank: number = Rank.Prefix;
      if (tokens.length) {
        rank = this.rank(r, tokens);
        if (rank < 0) continue;
      }
      if (rank !== Rank.Exact && (d.flags[r]! & hideMask) !== 0) continue;
      this.buckets[rank]![counts[rank]!++] = r;
    }

    let total = 0;
    for (const c of counts) total += c;
    const rows = new Uint32Array(total);
    let at = 0;
    for (let k = 0; k < RANKS; k++) {
      rows.set(this.buckets[k]!.subarray(0, counts[k]!), at);
      at += counts[k]!;
    }
    // Rows are in name order, and each bucket keeps it: relevance needs no further sort.
    if (q.sort === "name") rows.sort();
    else if (q.sort === "size") {
      const size = d.installSize;
      rows.sort((a, b) => size[b]! - size[a]! || a - b);
    } else if (q.sort === "repo") {
      const rank = d.repoRank;
      const repo = d.bestRepo;
      rows.sort((a, b) => rank[repo[a]!]! - rank[repo[b]!]! || a - b);
    }
    return { rows, total };
  }
}
