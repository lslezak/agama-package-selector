// View state in location.hash (§8.1): query, filters, sort and the focused package.

import {
  DEFAULT_HIDE,
  type HideOption,
  type SearchQuery,
  type SortOrder,
  type StatusFilter,
} from "../search/engine.ts";

export interface ViewState {
  text: string;
  status: StatusFilter[];
  /** Repository aliases (stable across generations, unlike ids). */
  repos: string[];
  archs: string[];
  pattern?: string | undefined;
  hide: HideOption[];
  sort: SortOrder;
  /** Package shown in the details panel. */
  pkg?: string | undefined;
}

export const DEFAULT_VIEW: ViewState = {
  text: "",
  status: [],
  repos: [],
  archs: [],
  hide: DEFAULT_HIDE,
  sort: "relevance",
};

const STATUS: StatusFilter[] = ["selected", "pending", "install", "product", "pattern", "not-selected"];
const HIDE: HideOption[] = ["debug", "devel", "langdoc", "multilib"];
const SORT: SortOrder[] = ["relevance", "name", "size", "repo"];

const list = (v: string | null) => (v ? v.split(",").filter(Boolean) : []);

export function parseViewState(hash: string): ViewState {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const sort = p.get("sort") as SortOrder | null;
  return {
    text: p.get("q") ?? "",
    status: list(p.get("status")).filter((s): s is StatusFilter => STATUS.includes(s as StatusFilter)),
    repos: list(p.get("repo")),
    archs: list(p.get("arch")),
    pattern: p.get("pattern") ?? undefined,
    hide: p.has("hide")
      ? list(p.get("hide")).filter((h): h is HideOption => HIDE.includes(h as HideOption))
      : DEFAULT_HIDE,
    sort: sort && SORT.includes(sort) ? sort : "relevance",
    pkg: p.get("pkg") ?? undefined,
  };
}

export function serializeViewState(v: ViewState): string {
  const p = new URLSearchParams();
  if (v.text) p.set("q", v.text);
  if (v.status.length) p.set("status", v.status.join(","));
  if (v.repos.length) p.set("repo", v.repos.join(","));
  if (v.archs.length) p.set("arch", v.archs.join(","));
  if (v.pattern) p.set("pattern", v.pattern);
  if (v.hide.join(",") !== DEFAULT_HIDE.join(",")) p.set("hide", v.hide.join(","));
  if (v.sort !== "relevance") p.set("sort", v.sort);
  if (v.pkg) p.set("pkg", v.pkg);
  const s = p.toString();
  return s ? `#${s}` : "";
}

/** The worker query for a view state; repo aliases and arch names are mapped to ids. */
export function toSearchQuery(
  v: ViewState,
  repoIdOf: (alias: string) => number | undefined,
  archIdOf: (arch: string) => number,
): SearchQuery {
  return {
    text: v.text,
    status: v.status,
    repos: v.repos.map(repoIdOf).filter((id): id is number => id !== undefined),
    archs: v.archs.map(archIdOf).filter((id) => id >= 0),
    pattern: v.pattern,
    hide: v.hide,
    sort: v.sort,
  };
}
