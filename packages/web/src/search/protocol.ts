// Messages between the page and the search worker (§8.4).

import type { SearchData, SearchQuery } from "./engine.ts";

export type ToWorker =
  | { type: "init"; generation: string; data: SearchData; state: Uint8Array }
  | { type: "state"; state: Uint8Array }
  | { type: "query"; seq: number; query: SearchQuery };

export type FromWorker =
  | { type: "ready"; generation: string }
  | { type: "result"; seq: number; generation: string; rows: Uint32Array; total: number; ms: number }
  | { type: "error"; seq?: number; message: string };
