// View state in location.hash (§8.1): query, filters, sort and the focused package.

import {
  DEFAULT_HIDE,
  SORT_COLUMNS,
  type SortColumn,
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
  hide: DEFAULT_HIDE,
  sort: "relevance",
};

const STATUS: StatusFilter[] = ["selected", "pending", "install", "product", "pattern", "not-selected"];
const HIDE: HideOption[] = ["debug", "devel", "langdoc", "multilib"];
const SORT: SortOrder[] = ["relevance", ...SORT_COLUMNS.flatMap((c) => [`${c}-asc`, `${c}-desc`] as const)];

/** Direction of the first click on a header: the largest, the selected and the labelled first. */
const FIRST_DIRECTION = { name: "asc", size: "desc", selected: "desc", labels: "desc" } as const;

/** The column and direction shown as sorted, if any. */
export function shownSort(
  sort: SortOrder,
  text: string,
): { column: SortColumn; direction: "asc" | "desc" } | undefined {
  // Without a query all packages match equally well, and the list is in name order.
  if (sort === "relevance") return text.trim() ? undefined : { column: "name", direction: "asc" };
  const [column, direction] = sort.split("-") as [SortColumn, "asc" | "desc"];
  return { column, direction };
}

/** The order after a click on a header: one direction, then the other, then the best match. */
export function nextSort(sort: SortOrder, text: string, column: SortColumn): SortOrder {
  const shown = shownSort(sort, text);
  const first = FIRST_DIRECTION[column];
  if (shown?.column !== column) return `${column}-${first}`;
  if (shown.direction === first) return `${column}-${first === "asc" ? "desc" : "asc"}`;
  return "relevance";
}

const list = (v: string | null) => (v ? v.split(",").filter(Boolean) : []);

export function parseViewState(hash: string): ViewState {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const sort = p.get("sort") as SortOrder | null;
  return {
    text: p.get("q") ?? "",
    status: list(p.get("status")).filter((s): s is StatusFilter => STATUS.includes(s as StatusFilter)),
    repos: list(p.get("repo")),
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
  if (v.pattern) p.set("pattern", v.pattern);
  if (v.hide.join(",") !== DEFAULT_HIDE.join(",")) p.set("hide", v.hide.join(","));
  if (v.sort !== "relevance") p.set("sort", v.sort);
  if (v.pkg) p.set("pkg", v.pkg);
  const s = p.toString();
  return s ? `#${s}` : "";
}

/** The worker query for a view state; repo aliases are mapped to ids. */
export function toSearchQuery(v: ViewState, repoIdOf: (alias: string) => number | undefined): SearchQuery {
  return {
    text: v.text,
    status: v.status,
    repos: v.repos.map(repoIdOf).filter((id): id is number => id !== undefined),
    pattern: v.pattern,
    hide: v.hide,
    sort: v.sort,
  };
}
