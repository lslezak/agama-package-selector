// Runs a reindex in a short-lived child process (SPECIFICATION.md §6.1).
//
// A reindex needs about 200 MB, mostly native memory (zlib, Buffers) that glibc keeps in its
// arenas after it is freed. Running it in a child process gives all of it back to the system when
// the child exits, so the daemon itself stays at the Node baseline between jobs, and the peak of
// every reindex is that of a fresh process (no fragmentation build-up across reindexes).

import { fork } from "node:child_process";
import { reindex, type ReindexOptions, type ReindexResult } from "./indexer.ts";
import { log, setLogOptions } from "./log.ts";
import type { Discovery } from "./repos.ts";

/** First argument that turns the bundle into a reindex worker; not a user-facing flag. */
export const WORKER_FLAG = "--reindex-worker";

/** After SIGTERM, how long the worker gets to clean up before SIGKILL. */
const KILL_GRACE_MS = 5000;

export interface WorkerJob {
  discovery: Discovery;
  options: Omit<ReindexOptions, "signal">;
  debug: boolean;
}

type WorkerReply = { ok: true; result: ReindexResult } | { ok: false; error: string };

/**
 * Parent side: forks `script` (this bundle) as a worker and resolves with its reindex result.
 * An abort sends SIGTERM to the worker and rejects with the abort reason once it has exited.
 */
export function reindexInChild(
  job: WorkerJob,
  signal?: AbortSignal,
  script = process.argv[1]!,
): Promise<ReindexResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    // Same script and node flags (heap limits) as the daemon; stdout/stderr go to the journal.
    const child = fork(script, [WORKER_FLAG], { execArgv: process.execArgv, stdio: "inherit" });
    let reply: WorkerReply | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("message", (m) => (reply = m as WorkerReply));
    child.once("spawn", () => child.send(job));
    child.once("error", (e) => {
      signal?.removeEventListener("abort", onAbort);
      reject(e);
    });
    child.once("exit", (code, sig) => {
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) reject(signal.reason);
      else if (reply?.ok) resolve(reply.result);
      else if (reply) reject(new Error(reply.error));
      else reject(new Error(`the reindex process ${sig ? `was killed by ${sig}` : `exited with status ${code}`}`));
    });
  });
}

/** Child side: receives one job, runs it, replies and exits. */
export function runWorker(): Promise<number> {
  return new Promise((resolve) => {
    const abort = new AbortController();
    process.once("SIGTERM", () => abort.abort(new Error("SIGTERM")));
    // The daemon went away (for example kill -9): do not keep working for nobody.
    process.once("disconnect", () => abort.abort(new Error("parent exited")));
    process.once("message", (m) => {
      const job = m as WorkerJob;
      setLogOptions({ debug: job.debug });
      reindex(job.discovery, { ...job.options, signal: abort.signal }).then(
        (result) => finish({ ok: true, result }, 0),
        (e: unknown) => {
          if (!abort.signal.aborted)
            log.debug(`reindex worker: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
          finish({ ok: false, error: e instanceof Error ? e.message : String(e) }, 1);
        },
      );
    });
    const finish = (reply: WorkerReply, code: number) => {
      if (!process.connected) return resolve(code);
      process.send!(reply, () => resolve(code));
    };
  });
}
