// WebSockets (SPECIFICATION.md §6a.3): the request goes to Agama unchanged, then the bytes are copied
// in both directions. The gateway does not look at the messages.

import http, { type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { Config } from "./config.ts";
import { log } from "./log.ts";
import { httpsRedirect } from "./proxy.ts";
import { connectAgama, errorCode } from "./upstream.ts";

function answer(client: Duplex, status: number, headers: Record<string, string> = {}): void {
  const lines = Object.entries({ ...headers, "Content-Length": "0", Connection: "close" }).map(
    ([k, v]) => `${k}: ${v}\r\n`,
  );
  client.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\n${lines.join("")}\r\n`, "latin1");
}

/** The handler of "upgrade" events; `plain` for connections without TLS. */
export function upgradeHandler(config: Config, plain: boolean) {
  return async (req: IncomingMessage, client: Duplex, head: Buffer): Promise<void> => {
    client.on("error", () => client.destroy());
    const redirect = plain ? httpsRedirect(req) : undefined;
    if (redirect) return answer(client, redirect.status, redirect.headers);
    let agama;
    try {
      agama = await connectAgama(config, () => client.destroyed);
    } catch (e) {
      if (!client.destroyed) log.warn(`Agama's web server cannot be reached for a WebSocket: ${errorCode(e)}`);
      return answer(client, 502);
    }
    const upstream = agama;
    upstream.on("error", () => client.destroy());
    if (client.destroyed) return void upstream.destroy();
    // Not after a normal end: the last bytes may still be on their way.
    client.on("close", () => upstream.writableEnded || upstream.destroy());
    upstream.on("close", () => client.writableEnded || client.destroy());

    const { rawHeaders } = req;
    let text = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (let i = 0; i < rawHeaders.length; i += 2) text += `${rawHeaders[i]}: ${rawHeaders[i + 1]}\r\n`;
    // Node reads headers as Latin-1, so this gives the same bytes.
    upstream.write(`${text}\r\n`, "latin1");
    upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  };
}
