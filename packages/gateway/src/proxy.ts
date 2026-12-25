// The gateway's HTTP requests (SPECIFICATION.md §6a.3).

import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Config } from "./config.ts";
import { addScript, OUTDATED, UNCHANGEABLE, wantsScript } from "./html.ts";
import { log } from "./log.ts";
import { connect, connectAgama, errorCode } from "./upstream.ts";

/** Headers that belong to one connection. Node sets the ones it needs for the next one. */
const PER_CONNECTION = ["connection", "keep-alive", "proxy-connection", "te", "upgrade"];
const CREDENTIALS = ["cookie", "authorization"];

/** Name and value pairs as Node takes them: [name, value, name, value, …]. */
export function without(rawHeaders: string[], names: string[]): string[] {
  return rawHeaders.filter((_, i) => !names.includes(rawHeaders[i - (i % 2)]!.toLowerCase()));
}

const isLoopback = (address: string | undefined) => /^(::1$|(::ffff:)?127\.)/.test(address ?? "");

/**
 * Agama sends plain HTTP from another machine to HTTPS. It cannot do that behind the gateway, where
 * every connection is local. Returns the answer, or undefined if the request may go on.
 */
export function httpsRedirect(
  req: IncomingMessage,
): { status: 308 | 400; headers: Record<string, string> } | undefined {
  if (isLoopback(req.socket.remoteAddress)) return undefined;
  const host = req.headers.host;
  // An absolute URL (GET http://host/…) is a request to a proxy, which this is not.
  if (!host || !req.url!.startsWith("/")) return { status: 400, headers: {} };
  return { status: 308, headers: { Location: `https://${host}${req.url}` } };
}

/** An error of the gateway itself, in the format of Agama's API (RFC 9457). */
function problem(res: ServerResponse, status: number, detail?: string): void {
  if (res.headersSent) return void res.destroy();
  const title = http.STATUS_CODES[status]!;
  const body = JSON.stringify({ type: "about:blank", status, title, ...(detail ? { detail } : {}) });
  res.writeHead(status, { "Content-Type": "application/problem+json", "Cache-Control": "no-store" }).end(body);
}

interface Target {
  connect: () => Promise<Socket>;
  path: string;
  headers: string[];
  /** Answers when no connection is possible. */
  unreachable: (e: unknown) => void;
  /** Handles the response instead of streaming it to the client. */
  respond?: (upstream: IncomingMessage) => void;
}

/** Streams the response to the client; headers are given if some of them are changed. */
function passOn(upstream: IncomingMessage, res: ServerResponse, body?: Buffer): void {
  const headers = without(upstream.rawHeaders, [...PER_CONNECTION, "transfer-encoding", ...(body ? OUTDATED : [])]);
  if (body) headers.push("Content-Length", String(body.length));
  res.writeHead(upstream.statusCode!, upstream.statusMessage, headers);
  if (body) return void res.end(body);
  // A slow response (events) must not wait for its first data.
  res.flushHeaders();
  upstream.pipe(res);
  // Cut in the middle: cut it for the client too, so that it is not taken for complete.
  upstream.on("error", () => res.destroy());
}

/** Sends the request to the target. It is sent only once: Agama may have handled a failed one. */
async function forward(req: IncomingMessage, res: ServerResponse, target: Target): Promise<void> {
  let socket: Socket;
  try {
    socket = await target.connect();
  } catch (e) {
    target.unreachable(e);
    return;
  }
  if (res.destroyed) return void socket.destroy();

  const headers = without(target.headers, [...PER_CONNECTION, "expect"]);
  headers.push("Connection", "close");
  const hasBody = req.headers["content-length"] !== undefined || req.headers["transfer-encoding"] !== undefined;
  // Without this Node announces a chunked body for a POST without any.
  if (!hasBody && !["GET", "HEAD"].includes(req.method!)) headers.push("Content-Length", "0");
  // No agent, so there is no connection reuse: Agama could just be closing it.
  const upstream = http.request({
    createConnection: () => socket,
    method: req.method,
    path: target.path,
    headers,
    maxHeaderSize: MAX_HEADER_SIZE,
  });
  let answered = false;
  upstream.on("response", (r) => {
    answered = true;
    (target.respond ?? ((x) => passOn(x, res)))(r);
  });
  upstream.on("error", (e) => {
    // After the answer started, its own stream reports what is wrong.
    if (answered || res.destroyed) return;
    log.warn(`${req.method} request failed: ${errorCode(e)}`);
    problem(res, 502);
  });
  // The rest of a body that nobody reads would block the next request on this connection.
  upstream.on("close", () => {
    req.unpipe(upstream);
    req.resume();
  });
  res.on("close", () => upstream.destroy());
  if (hasBody) req.pipe(upstream);
  else upstream.end();
}

/** The status of GET /api/auth with the credentials of the request: 200 when logged in. */
async function loginStatus(req: IncomingMessage, res: ServerResponse, config: Config): Promise<number> {
  const { cookie, authorization } = req.headers;
  if (!cookie && !authorization) return 401;
  const socket = await connectAgama(config, () => res.destroyed);
  return new Promise((resolve, reject) => {
    http
      .request({
        createConnection: () => socket,
        path: "/api/auth",
        headers: {
          Host: "localhost",
          Connection: "close",
          ...(cookie && { Cookie: cookie }),
          ...(authorization && { Authorization: authorization }),
        },
      })
      .on("response", (r) => {
        r.resume();
        resolve(r.statusCode!);
      })
      .on("error", reject)
      .end();
  });
}

async function forwardToApi(req: IncomingMessage, res: ServerResponse, config: Config): Promise<void> {
  const status = await loginStatus(req, res, config).catch((e: unknown) => {
    log.warn(`the login check failed: ${errorCode(e)}`);
    return 502;
  });
  if (status !== 200) return problem(res, status === 401 ? 401 : 502);
  await forward(req, res, {
    connect: () => connect({ path: config.apiSocket }),
    path: req.url!.slice(config.apiPrefix.length - 1),
    headers: without(req.rawHeaders, CREDENTIALS),
    // Normal once the installation has started (§6.8), so it is not logged.
    unreachable: () => problem(res, 503, "The package data service is not running"),
  });
}

async function forwardToAgama(req: IncomingMessage, res: ServerResponse, config: Config): Promise<void> {
  const target: Target = {
    connect: () => connectAgama(config, () => res.destroyed),
    path: req.url!,
    headers: req.rawHeaders,
    unreachable: (e) => {
      if (!res.destroyed) log.warn(`Agama's web server cannot be reached: ${errorCode(e)}`);
      problem(res, 502, "Agama's web server cannot be reached");
    },
  };
  if (await wantsScript(req, config)) {
    target.headers = [...without(req.rawHeaders, UNCHANGEABLE), "Accept-Encoding", "identity"];
    target.respond = (upstream) => void addScriptTo(upstream, res, config);
  }
  await forward(req, res, target);
}

async function addScriptTo(upstream: IncomingMessage, res: ServerResponse, config: Config): Promise<void> {
  if (upstream.statusCode !== 200 || upstream.headers["content-encoding"]) return passOn(upstream, res);
  let html: Buffer;
  try {
    html = Buffer.concat(await upstream.toArray());
  } catch (e) {
    log.warn(`Agama's page was cut off: ${errorCode(e)}`);
    return problem(res, 502);
  }
  passOn(upstream, res, addScript(html, config.scriptTag) ?? html);
}

/** Large enough for everything Agama accepts in practice; Node's default is 16 KiB. */
export const MAX_HEADER_SIZE = 64 * 1024;

export const isApiRequest = (req: IncomingMessage, config: Config) => req.url!.startsWith(config.apiPrefix);

/** The request handler; `plain` for connections without TLS. */
export function requestHandler(config: Config, plain: boolean) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    // A client that is gone is no error of the gateway.
    res.on("error", () => undefined);
    const redirect = plain ? httpsRedirect(req) : undefined;
    if (redirect) return void res.writeHead(redirect.status, redirect.headers).end();
    const done = isApiRequest(req, config) ? forwardToApi(req, res, config) : forwardToAgama(req, res, config);
    done.catch((e: unknown) => {
      log.error(`cannot handle a ${req.method} request: ${errorCode(e)}`);
      problem(res, 500);
    });
  };
}
