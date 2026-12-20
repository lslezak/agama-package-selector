// Page side of the search worker: sequence numbers, stale-result dropping, timing (§8.4).

import type { SearchData, SearchQuery, SearchResult } from "./engine.ts";
import { InlineWorker } from "./inline.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";

export interface TimedResult extends SearchResult {
  generation: string;
  /** Round trip in ms, page → worker → page. */
  ms: number;
}

/** Name of the performance measure recorded for every query (read by the M2 benchmark). */
export const SEARCH_MEASURE = "aps-search";

/** The part of Worker the client uses. */
export type WorkerLike = Pick<Worker, "postMessage" | "terminate"> & {
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null;
};

export class SearchClient {
  private readonly worker: WorkerLike;
  private seq = 0;
  private pending = new Map<number, { resolve: (r: TimedResult | undefined) => void; start: number }>();
  private ready: Promise<void> = Promise.resolve();
  private resolveReady?: () => void;

  constructor(worker: WorkerLike) {
    this.worker = worker;
    worker.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(e.data);
  }

  static create(): SearchClient {
    if (typeof Worker === "undefined") return new SearchClient(new InlineWorker() as unknown as WorkerLike);
    try {
      return new SearchClient(new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }) as WorkerLike);
    } catch (e) {
      console.warn("search worker unavailable, searching in the page:", e);
      return new SearchClient(new InlineWorker() as unknown as WorkerLike);
    }
  }

  private send(m: ToWorker, transfer: Transferable[] = []) {
    this.worker.postMessage(m, { transfer });
  }

  /** Loads a generation. Queries sent before it is ready wait for it. */
  init(generation: string, data: SearchData, state: Uint8Array): Promise<void> {
    this.ready = new Promise((resolve) => (this.resolveReady = resolve));
    this.send({ type: "init", generation, data, state: state.slice() });
    return this.ready;
  }

  setState(state: Uint8Array): void {
    this.send({ type: "state", state: state.slice() });
  }

  /** Runs a query. Resolves with undefined if a newer query made this one stale. */
  async query(query: SearchQuery): Promise<TimedResult | undefined> {
    await this.ready;
    const seq = ++this.seq;
    // Older queries are stale now: resolve them as such.
    for (const [s, p] of this.pending) {
      if (s < seq) {
        p.resolve(undefined);
        this.pending.delete(s);
      }
    }
    return new Promise((resolve) => {
      this.pending.set(seq, { resolve, start: performance.now() });
      this.send({ type: "query", seq, query });
    });
  }

  private onMessage(m: FromWorker) {
    if (m.type === "ready") {
      this.resolveReady?.();
      return;
    }
    if (m.seq === undefined) {
      console.error("search worker:", m.type === "error" ? m.message : m);
      return;
    }
    const p = this.pending.get(m.seq);
    this.pending.delete(m.seq);
    if (!p) return;
    if (m.type === "error") {
      console.error("search worker:", m.message);
      p.resolve(undefined);
      return;
    }
    const ms = performance.now() - p.start;
    performance.measure(SEARCH_MEASURE, { start: p.start, duration: ms });
    p.resolve({ rows: m.rows, total: m.total, generation: m.generation, ms });
  }

  terminate(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.resolve(undefined);
    this.pending.clear();
  }
}
