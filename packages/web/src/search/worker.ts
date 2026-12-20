// Search worker entry point (§8.4).

import { SearchEngine } from "./engine.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";

let engine: SearchEngine | undefined;
let generation = "";

const post = (m: FromWorker, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: FromWorker, t: Transferable[]): void }).postMessage(m, transfer);

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      engine = new SearchEngine(m.data, m.state);
      generation = m.generation;
      post({ type: "ready", generation });
    } else if (m.type === "state") {
      engine?.setState(m.state);
    } else if (engine) {
      const t0 = performance.now();
      const { rows, total } = engine.query(m.query);
      post({ type: "result", seq: m.seq, generation, rows, total, ms: performance.now() - t0 }, [rows.buffer]);
    }
  } catch (err) {
    post({ type: "error", seq: m.type === "query" ? m.seq : undefined, message: String(err) });
  }
};
