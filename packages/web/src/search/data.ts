// Builds the columns the search worker needs from the row model (§8.4).

import type { RowModel } from "../model/rows.ts";
import type { SearchData } from "./engine.ts";

export function buildSearchData(model: RowModel): SearchData {
  const { index, rowCount, rowBest } = model;
  const names = new Array<string>(rowCount);
  const summaries = new Array<string>(rowCount);
  const flags = new Uint16Array(rowCount);
  const installSize = new Float64Array(rowCount);
  for (let r = 0; r < rowCount; r++) {
    const v = rowBest[r]!;
    names[r] = index.name[v]!;
    summaries[r] = index.summary[v]!;
    flags[r] = index.flags[v]!;
    installSize[r] = index.installSize[v]!;
  }
  const patternRows: Record<string, Uint32Array> = {};
  for (const [name, rows] of model.patternRows) {
    const own = model.rowOfName.get(model.patterns[name]!.package);
    patternRows[name] = own === undefined || rows.includes(own) ? rows : Uint32Array.of(own, ...rows);
  }
  return {
    names,
    summaries,
    flags,
    installSize,
    rowFirst: model.rowFirst,
    rowVariantCount: model.rowVariantCount,
    variantRepo: Uint16Array.from(index.repo),
    patternRows,
  };
}
