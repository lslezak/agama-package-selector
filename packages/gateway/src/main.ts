// The REST API gateway (SPECIFICATION.md §6a): a reverse proxy in front of Agama's web server that adds
// the API of the package selector and its script to Agama's page.
//
//   gateway.mjs            serve on the sockets passed by systemd: first the ones for HTTP, then as many
//                          for HTTPS (agama-package-selector-gateway.socket)
//   gateway.mjs --check    test whether it can run here, without touching any port (gateway-setup.sh)
//   gateway.mjs --version

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { CONFIG } from "./config.ts";
import { log } from "./log.ts";
import { createServer } from "./server.ts";

declare const __VERSION__: string;

const MIN_NODE = 24;
/** The first file descriptor passed by systemd (sd_listen_fds). */
const FIRST_FD = 3;

/** Answers one request on a temporary unix socket, so that most of the program has run once. */
async function check(): Promise<void> {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < MIN_NODE) throw new Error(`Node.js ${MIN_NODE} or newer is needed, this is ${process.versions.node}`);
  const dir = mkdtempSync(path.join(tmpdir(), "aps-gateway-"));
  const server = createServer(CONFIG);
  try {
    const socketPath = path.join(dir, "check.sock");
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socketPath, resolve));
    const location = await new Promise((resolve, reject) => {
      http
        .get({ socketPath, path: "/check", headers: { Host: "installer" }, agent: false, timeout: 5000 }, (res) => {
          res.resume();
          resolve(res.headers.location);
        })
        .on("timeout", () => reject(new Error("no answer")))
        .on("error", reject);
    });
    // Not a loopback connection, so the right answer is the redirection to HTTPS.
    if (location !== "https://installer/check") throw new Error("wrong answer");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function serve(): Promise<void> {
  const count = Number(process.env["LISTEN_FDS"] ?? 0);
  if (process.env["LISTEN_PID"] !== String(process.pid) || count < 2 || count % 2)
    throw new Error("no sockets from systemd; start agama-package-selector-gateway.socket");
  const tls = { cert: readFileSync(CONFIG.cert), key: readFileSync(CONFIG.key) };
  for (let i = 0; i < count; i++) {
    const server = createServer(CONFIG, i < count / 2 ? undefined : tls);
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen({ fd: FIRST_FD + i }, resolve));
  }
  log.info(`agama-package-selector gateway ${__VERSION__}: ready, Agama is at port ${CONFIG.agama.port}`);
}

const [arg, ...rest] = process.argv.slice(2);
try {
  if (rest.length || (arg !== undefined && arg !== "--check" && arg !== "--version")) {
    process.stderr.write("Usage: gateway.mjs [--check | --version]\n");
    process.exitCode = 2;
  } else if (arg === "--version") process.stdout.write(`${__VERSION__}\n`);
  else if (arg === "--check") await check();
  else await serve();
} catch (e) {
  log.error((e as Error).message);
  process.exit(1);
}
