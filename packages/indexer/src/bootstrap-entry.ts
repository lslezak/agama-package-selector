// Removes the bootstrap pre-script from Agama's config (SPECIFICATION.md §6.7, decision D6), so
// that exported profiles stay clean. Only the entry with the given name is touched.

import type { AgamaClient, AgamaConfig } from "./agama-client.ts";
import { log } from "./log.ts";

export const BOOTSTRAP_ATTEMPTS = 3;

type Scripts = Record<string, unknown> & { pre?: unknown };

const isEntry = (name: string) => (e: unknown) =>
  typeof e === "object" && e !== null && (e as { name?: unknown }).name === name;

/** True if `scripts.pre` of the config has an entry with that name. */
export function hasEntry(config: AgamaConfig, name: string): boolean {
  const pre = (config["scripts"] as Scripts | undefined)?.pre;
  return Array.isArray(pre) && pre.some(isEntry(name));
}

/**
 * How to remove the entry: a PATCH with the remaining pre-scripts, or, when `pre` would become
 * empty, a PUT of the whole config without `pre` (and without `scripts` if nothing is left):
 * a PATCH cannot delete a key (§6.7).
 */
export function removalRequest(
  config: AgamaConfig,
  name: string,
): { method: "PATCH"; update: AgamaConfig } | { method: "PUT"; config: AgamaConfig } | undefined {
  if (!hasEntry(config, name)) return undefined;
  const scripts = config["scripts"] as Scripts;
  const remaining = (scripts.pre as unknown[]).filter((e) => !isEntry(name)(e));
  if (remaining.length) return { method: "PATCH", update: { scripts: { pre: remaining } } };
  const { pre: _removed, ...rest } = scripts;
  const { scripts: _scripts, ...next } = config;
  const groups = Object.entries(rest).filter(([, v]) => !(Array.isArray(v) && v.length === 0));
  return { method: "PUT", config: groups.length ? { ...next, scripts: Object.fromEntries(groups) } : next };
}

export type RemovalResult = "absent" | "removed" | "failed";

/**
 * GET, remove, and GET again to verify. Something else may change the config in between (a
 * profile load, the UI); then the entry may still be there, and the removal is retried.
 */
export async function removeBootstrapEntry(
  client: AgamaClient,
  name: string,
  signal?: AbortSignal,
): Promise<RemovalResult> {
  for (let attempt = 1; attempt <= BOOTSTRAP_ATTEMPTS; attempt++) {
    const config = await client.getConfig(signal);
    const request = removalRequest(config, name);
    if (!request) return attempt === 1 ? "absent" : "removed";
    if (request.method === "PATCH") await client.patchConfig(request.update, signal);
    else await client.putConfig(request.config, signal);
    if (!hasEntry(await client.getConfig(signal), name)) return "removed";
    log.warn(`the bootstrap entry "${name}" is still in the config (attempt ${attempt}); retrying`);
  }
  return "failed";
}
