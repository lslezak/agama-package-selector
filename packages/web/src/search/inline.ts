// The search worker's logic run in the page itself: used when a Web Worker cannot be created
// (and in the jsdom component tests). Same protocol, answered asynchronously.

import { SearchEngine } from "./engine.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";

export class InlineWorker {
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null = null;
  private engine?: SearchEngine;
  private generation = "";
  private terminated = false;

  postMessage(m: ToWorker): void {
    queueMicrotask(() => {
      if (this.terminated) return;
      let reply: FromWorker | undefined;
      if (m.type === "init") {
        this.engine = new SearchEngine(m.data, m.state);
        this.generation = m.generation;
        reply = { type: "ready", generation: m.generation };
      } else if (m.type === "state") {
        this.engine?.setState(m.state);
      } else if (this.engine) {
        const t0 = performance.now();
        const { rows, total } = this.engine.query(m.query);
        reply = { type: "result", seq: m.seq, generation: this.generation, rows, total, ms: performance.now() - t0 };
      }
      if (reply) this.onmessage?.({ data: reply } as MessageEvent<FromWorker>);
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}
