// Repeated in-process reindex: shows whether memory settles or grows across reindexes.
//   MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072 \
//     node --expose-gc --max-semi-space-size=4 --max-old-space-size=256 bench/repeat.ts <zypp root> [runs]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { reindex } from "../src/indexer.ts";
import { discoverRepos } from "../src/repos.ts";

const root = process.argv[2]!;
const runs = Number(process.argv[3] ?? 5);
const hwm = () => Number(/VmHWM:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8"))![1]) / 1024;
const mb = (n: number) => (n / 1048576).toFixed(0);
for (let i = 1; i <= runs; i++) {
  const out = mkdtempSync(path.join(tmpdir(), "aps-repeat-"));
  const r = await reindex(await discoverRepos(root), { out, arch: "x86_64", daemonVersion: `run${i}` });
  rmSync(out, { recursive: true });
  (globalThis as { gc?: () => void }).gc?.();
  const m = process.memoryUsage();
  console.log(
    `#${i} ${"durationMs" in r ? r.durationMs : "-"} ms  hwm ${hwm().toFixed(0)}  rss ${mb(m.rss)}  heapTotal ${mb(m.heapTotal)}  heapUsed ${mb(m.heapUsed)}  external ${mb(m.external)}  arrayBuffers ${mb(m.arrayBuffers)}`,
  );
}
