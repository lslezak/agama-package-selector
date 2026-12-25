// A stand-in for Agama's web server and one for the daemon, with the gateway in front of them.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";
import type { Config } from "../src/config.ts";
import { createServer } from "../src/server.ts";

const fixture = (name: string) => readFileSync(path.join(import.meta.dirname, "fixtures", name));
export const TLS = { cert: fixture("cert.pem"), key: fixture("key.pem") };

export const TAG = '<!-- test --><script defer src="packages/ui-extension.js"></script>';
export const PAGE = '<!doctype html><html><head><title>Agäma</title></head><body><div id="root"></div></body></html>';
export const COOKIE = "agamaToken=secret";

type Cleanup = () => void | Promise<void>;
const cleanups: Cleanup[] = [];
export const onCleanup = (c: Cleanup) => void cleanups.push(c);
export async function cleanup(): Promise<void> {
  for (const c of cleanups.splice(0).reverse()) await c();
}

export function listen(server: net.Server, where: net.ListenOptions): Promise<number> {
  onCleanup(() => {
    if (server instanceof http.Server || server instanceof https.Server) server.closeAllConnections();
    server.close();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(where, () => resolve((server.address() as AddressInfo).port));
  });
}

export async function freePort(): Promise<number> {
  const s = net.createServer();
  const port = await new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
  await new Promise((r) => s.close(r));
  return port;
}

export interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  rawHeaders: string[];
  body: string;
}

/** Records the requests and answers like Agama; `handle` can answer first (returns true). */
export function mockServer(
  seen: Seen[],
  handle: (req: IncomingMessage, res: ServerResponse, body: string) => boolean | void,
): http.Server {
  return http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, rawHeaders: req.rawHeaders, body });
      if (!handle(req, res, body)) res.writeHead(404).end();
    });
  });
}

export interface SetupOptions {
  /** Answers instead of the usual mock of Agama. */
  agama?: (req: IncomingMessage, res: ServerResponse, body: string) => boolean | void;
  daemon?: false | ((req: IncomingMessage, res: ServerResponse) => boolean | void);
  uiExtension?: boolean;
  startAgama?: boolean;
  retryMs?: number;
}

export async function setup(options: SetupOptions = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "aps-gateway-test-"));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));

  const agamaSeen: Seen[] = [];
  const agama = mockServer(agamaSeen, (req, res, body) => {
    if (options.agama?.(req, res, body)) return true;
    if (req.url === "/api/auth") {
      const ok = req.headers.cookie === COOKIE || req.headers.authorization === "Bearer secret";
      res.writeHead(ok ? 200 : 401).end();
      return true;
    }
    if (req.url === "/" || req.url!.startsWith("/index.html") || req.url!.startsWith("/?")) {
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Length": Buffer.byteLength(PAGE),
        "Last-Modified": "Thu, 24 Dec 2026 00:00:00 GMT",
        "Cache-Control": "no-store",
      });
      res.end(PAGE);
      return true;
    }
    if (req.url!.startsWith("/api/echo")) {
      res.writeHead(200, { "Content-Type": "text/plain", "Set-Cookie": ["a=1", "b=2"] }).end(body);
      return true;
    }
    return false;
  });
  const wss = new WebSocketServer({ noServer: true });
  const upgrades: IncomingMessage[] = [];
  agama.on("upgrade", (req, socket, head) => {
    upgrades.push(req);
    if (req.headers.cookie !== COOKIE) return void socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send("welcome");
      ws.on("message", (m, binary) => ws.send(m, { binary }));
    });
  });
  onCleanup(() => {
    for (const ws of wss.clients) ws.terminate();
  });
  const agamaPort = await freePort();
  const startAgama = () => listen(agama, { port: agamaPort, host: "127.0.0.1" });
  if (options.startAgama !== false) await startAgama();

  const daemonSeen: Seen[] = [];
  const apiSocket = path.join(dir, "api.sock");
  if (options.daemon !== false) {
    const answer = options.daemon;
    const daemon = mockServer(daemonSeen, (req, res) => {
      if (answer) return answer(req, res);
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"state":"ready"}');
      return true;
    });
    await listen(daemon, { path: apiSocket });
  }

  const scriptFile = path.join(dir, "ui-extension.js");
  if (options.uiExtension !== false) writeFileSync(scriptFile, "");
  const config: Config = {
    agama: { host: "127.0.0.1", port: agamaPort },
    apiPrefix: "/api/extensions/x/api/",
    apiSocket,
    scriptTag: TAG,
    scriptFile,
    cert: "",
    key: "",
    retryMs: options.retryMs ?? 3000,
  };
  const httpPort = await listen(createServer(config), { port: 0, host: "127.0.0.1" });
  const httpsPort = await listen(createServer(config, TLS), { port: 0, host: "127.0.0.1" });
  // Connections to a unix socket have no loopback address: they stand for another machine.
  const remoteSocket = path.join(dir, "remote.sock");
  await listen(createServer(config), { path: remoteSocket });
  return { agamaSeen, daemonSeen, upgrades, agamaPort, startAgama, httpPort, httpsPort, remoteSocket, config };
}

export interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** A request on a connection of its own, with full control over the headers. */
export function request(
  options: http.RequestOptions & { tls?: boolean },
  body?: string | Buffer | ((req: http.ClientRequest) => void),
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const { tls, ...rest } = options;
    const common = { host: rest.socketPath ? undefined : "127.0.0.1", agent: false as const, ...rest };
    const req = tls ? https.request({ ...common, ca: TLS.cert, servername: "localhost" }) : http.request(common);
    req.on("error", reject);
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("error", reject);
      res.on("end", () =>
        resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString() }),
      );
    });
    if (typeof body === "function") body(req);
    else req.end(body);
  });
}
