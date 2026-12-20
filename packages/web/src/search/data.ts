// Builds the columns the search worker needs from the row model (§8.4).

import type { RowModel } from "../model/rows.ts";
import type { SearchData } from "./engine.ts";

export function buildSearchData(model: RowModel): SearchData {
  const { index, rowCount, rowBest } = model;
  const names = new Array<string>(rowCount);
  const summaries = new Array<string>(rowCount);
  const flags = new Uint8Array(rowCount);
  const installSize = new Float64Array(rowCount);
  const bestRepo = new Uint16Array(rowCount);
  for (let r = 0; r < rowCount; r++) {
    const v = rowBest[r]!;
    names[r] = index.name[v]!;
    summaries[r] = index.summary[v]!;
    flags[r] = index.flags[v]!;
    installSize[r] = index.installSize[v]!;
    bestRepo[r] = index.repo[v]!;
  }
  const maxRepo = Math.max(0, ...model.repos.map((r) => r.id));
  const repoRank = new Uint16Array(maxRepo + 1);
  [...model.repos].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id).forEach((r, i) => (repoRank[r.id] = i));
  const patternRows: Record<string, Uint32Array> = {};
  for (const [name, rows] of model.patternRows) patternRows[name] = rows;
  return {
    names,
    summaries,
    flags,
    installSize,
    bestRepo,
    rowFirst: model.rowFirst,
    rowVariantCount: model.rowVariantCount,
    variantRepo: Uint16Array.from(index.repo),
    variantArch: Uint8Array.from(index.arch),
    repoRank,
    patternRows,
  };
}
