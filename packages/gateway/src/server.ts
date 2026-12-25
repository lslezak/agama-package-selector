// The gateway's HTTP and HTTPS servers.

import http from "node:http";
import https from "node:https";
import type { Config } from "./config.ts";
import { MAX_HEADER_SIZE, requestHandler } from "./proxy.ts";
import { upgradeHandler } from "./upgrade.ts";

/** An HTTP server, or an HTTPS one if a certificate is given. */
export function createServer(config: Config, tls?: { cert: Buffer; key: Buffer }): http.Server {
  const options = {
    maxHeaderSize: MAX_HEADER_SIZE,
    // Uploads and downloads take as long as they take.
    requestTimeout: 0,
    // Finds clients that vanished without closing the connection (an open WebSocket).
    keepAlive: true,
    keepAliveInitialDelay: 60_000,
  };
  const handler = requestHandler(config, !tls);
  // The same TLS version as Agama's own server.
  const server = tls
    ? https.createServer({ ...options, ...tls, minVersion: "TLSv1.3" }, handler)
    : http.createServer(options, handler);
  const upgrade = upgradeHandler(config, !tls);
  server.on("upgrade", (req, socket, head) => void upgrade(req, socket, head));
  return server;
}
