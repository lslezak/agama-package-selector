// The daemon's REST API on a unix socket (SPECIFICATION.md §6.9). It is read-only: it serves the files
// of §5. The gateway forwards requests to it after it has checked the login (§6a.3); nobody except
// root can open the socket.

import { mkdir, open, rm, type FileHandle } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { log } from "./log.ts";

/** What a file name can look like; everything else is not found. There is no "." except in the suffix. */
const DATA_PATH = /^\/data\/((?:[\w-]+\/)*[\w-]+\.json)$/;

const COMMON_HEADERS = { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" };

function problem(res: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  const body = JSON.stringify({ type: "about:blank", status, title: http.STATUS_CODES[status] });
  res.writeHead(status, { ...COMMON_HEADERS, "Content-Type": "application/problem+json", ...headers }).end(body);
}

async function handle(req: IncomingMessage, res: ServerResponse, dataDir: string): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") return problem(res, 405, { Allow: "GET, HEAD" });
  const name = DATA_PATH.exec(req.url!.split("?", 1)[0]!)?.[1];
  if (!name) return problem(res, 404);
  let file: FileHandle;
  try {
    // An open file stays readable when the daemon replaces or deletes it.
    file = await open(path.join(dataDir, `${name}.gz`));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return problem(res, 404);
  }
  try {
    const { size } = await file.stat();
    res.writeHead(200, {
      ...COMMON_HEADERS,
      "Content-Type": "application/json",
      // The files exist only compressed (§5).
      "Content-Encoding": "gzip",
      "Content-Length": size,
    });
    if (req.method === "HEAD") return void res.end();
    await pipeline(file.createReadStream({ autoClose: false }), res);
  } finally {
    await file.close();
  }
}

export interface HttpApi {
  close: () => Promise<void>;
}

/** Serves the files below `dataDir` on the unix socket `socketFile` (mode 0600). */
export async function startHttpApi(socketFile: string, dataDir: string): Promise<HttpApi> {
  const server = http.createServer((req, res) => {
    handle(req, res, dataDir).catch((e: unknown) => {
      // A client that is gone is no error.
      if (res.destroyed) return;
      log.error(`cannot answer ${req.method} ${req.url}: ${(e as Error).message}`);
      if (res.headersSent) res.destroy();
      else problem(res, 500);
    });
  });
  await mkdir(path.dirname(socketFile), { recursive: true });
  // Left over from a crash (RuntimeDirectoryPreserve=restart).
  await rm(socketFile, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // The socket gets its mode when it is created, so that it is never open to others.
    const umask = process.umask(0o177);
    try {
      server.listen(socketFile, resolve);
    } finally {
      process.umask(umask);
    }
  });
  return {
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
