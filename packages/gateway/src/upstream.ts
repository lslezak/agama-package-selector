// Connections to Agama and to the daemon (SPECIFICATION.md §6a.3).

import net from "node:net";
import type { Config } from "./config.ts";

const RETRY_DELAY_MS = 100;

export const errorCode = (e: unknown) => (e as NodeJS.ErrnoException).code ?? "unknown error";

export function connect(target: net.NetConnectOpts): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(target);
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
  });
}

/**
 * A new connection to Agama. A refused connection is tried again for a while, because Agama may be
 * (re)starting: nothing was sent yet, so that is safe for every request. `gone` ends the attempts
 * when the client does not wait any more.
 */
export async function connectAgama(config: Config, gone: () => boolean): Promise<net.Socket> {
  const end = Date.now() + config.retryMs;
  for (;;) {
    try {
      return await connect({ ...config.agama, noDelay: true, allowHalfOpen: true });
    } catch (e) {
      if (errorCode(e) !== "ECONNREFUSED" || Date.now() >= end || gone()) throw e;
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }
}
