// The script tag of the UI extension in Agama's page (SPECIFICATION.md §6.6, §6a.3).

import { access } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import type { Config } from "./config.ts";

/** True for a request of Agama's page, when the UI extension is installed. */
export async function wantsScript(req: IncomingMessage, config: Config): Promise<boolean> {
  if (req.method !== "GET" || !/^\/(index\.html)?(\?|$)/.test(req.url!)) return false;
  return access(config.scriptFile).then(
    () => true,
    () => false,
  );
}

/** Request headers that could lead to an answer that cannot be changed: compressed, 304 or 206. */
export const UNCHANGEABLE = ["accept-encoding", "if-none-match", "if-modified-since", "if-range", "range"];

/** Response headers that describe the unchanged page. */
export const OUTDATED = ["content-length", "last-modified", "etag", "accept-ranges"];

/** The page with the tag, or undefined if there is no </head>. Works on bytes, whatever the encoding is. */
export function addScript(html: Buffer, tag: string): Buffer | undefined {
  const at = html.indexOf("</head>");
  return at < 0 ? undefined : Buffer.concat([html.subarray(0, at), Buffer.from(tag), html.subarray(at)]);
}
