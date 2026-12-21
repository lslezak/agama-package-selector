// Entry point of the package data daemon (SPECIFICATION.md §6).

import path from "node:path";
import zlib from "node:zlib";
import { Daemon } from "./daemon.ts";
import { parseArgs, UsageError, USAGE, type Options } from "./cli.ts";
import { reindex } from "./indexer.ts";
import { log, setLogOptions } from "./log.ts";
import { discoverRepos } from "./repos.ts";
import { runWorker, WORKER_FLAG } from "./worker.ts";
import { removeIndexHtmlPatch } from "./ui-extension.ts";
import { StatusWriter } from "./writer.ts";

declare const __VERSION__: string | undefined;
export const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "0.0.0-dev";

/** §6.1: Node 24 or newer with zstd in zlib. */
function runtimeProblem(): string | undefined {
  const major = Number(process.versions.node.split(".")[0]);
  if (!(major >= 24) || typeof zlib.createZstdDecompress !== "function") {
    return `Node 24 or newer is required (running ${process.versions.node})`;
  }
  return undefined;
}

async function once(opts: Options): Promise<number> {
  const status = new StatusWriter(opts.out, VERSION);
  await status.update({ state: "indexing" });
  const discovery = await discoverRepos(opts.root);
  const result = await reindex(discovery, { out: opts.out, arch: opts.arch, daemonVersion: VERSION });
  if (result.waiting) {
    await status.update({ state: "waiting-for-repos", message: `No repository with metadata under ${opts.root}` });
    log.error(`no repository with metadata under ${opts.root}`);
    return 1;
  }
  const m = result.manifest;
  await status.update({ state: "ready", generation: m.generation });
  log.info(
    `generation ${m.generation}: ${m.packageCount} packages, ${m.nameCount} names, ` +
      `${(result.bytes / 1e6).toFixed(2)} MB, ${result.durationMs} ms`,
  );
  return 0;
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === WORKER_FLAG) return runWorker();
  let opts: Options;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`${e.message}\n\n${USAGE}`);
      return 2;
    }
    throw e;
  }
  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (opts.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  setLogOptions({ debug: opts.debug });

  const problem = runtimeProblem();
  if (problem) {
    log.error(problem);
    // Exit 0, so that Restart=on-failure does not restart it (§6.1).
    await new StatusWriter(opts.out, VERSION).update({ state: "error", message: problem });
    return 0;
  }
  if (opts.removeUiExtension) {
    const file = path.join(opts.webUi, "index.html");
    const result = await removeIndexHtmlPatch(opts.webUi);
    if (result === "no-index") log.warn(`no ${file}`);
    else log.info(result === "removed" ? `removed the UI extension from ${file}` : `${file} has no UI extension`);
    return 0;
  }
  log.info(`agama-package-selector indexer ${VERSION} (arch ${opts.arch}, root ${opts.root}, out ${opts.out})`);
  if (opts.once) return once(opts);

  return new Promise<number>((resolve, reject) => {
    const daemon = new Daemon(opts, VERSION, { exit: resolve });
    const stop = (signal: string) => {
      log.info(`${signal}: stopping`);
      void daemon.stop().then(() => resolve(0));
    };
    process.once("SIGTERM", () => stop("SIGTERM"));
    process.once("SIGINT", () => stop("SIGINT"));
    daemon.run().catch(reject);
  });
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    log.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    process.exit(1);
  },
);
