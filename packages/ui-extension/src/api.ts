// Same-origin requests of the UI extension (§8.9, "Data"). Agama's login cookie authenticates them.
// Network errors and unexpected answers resolve to undefined: Agama may be restarting, and the
// extension then keeps what it showed before.

import { DATA_URL, estimateFileName, type DaemonStatus, type InstallEstimate } from "@aps/shared";

interface Issue {
  scope?: string;
  class?: string;
}

/** The status and the parsed body; GET /api/auth answers 200 with an empty body. */
async function getJson<T>(url: string): Promise<{ status: number; body?: T } | undefined> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, { cache: "no-store", headers: { Accept: "application/json" } });
    text = await res.text();
  } catch {
    return undefined;
  }
  if (!res.ok || !text) return { status: res.status };
  try {
    return { status: res.status, body: JSON.parse(text) as T };
  } catch {
    return { status: res.status };
  }
}

/** True when logged in, false on 401, undefined when Agama cannot be reached. */
export async function loggedIn(): Promise<boolean | undefined> {
  const r = await getJson<unknown>("/api/auth");
  return r === undefined ? undefined : r.status === 200 ? true : r.status === 401 ? false : undefined;
}

export async function stage(): Promise<string | undefined> {
  const r = await getJson<{ stage?: unknown }>("/api/status");
  return typeof r?.body?.stage === "string" ? r.body.stage : undefined;
}

export async function selectedPackages(): Promise<string[] | undefined> {
  const r = await getJson<{ software?: { packages?: unknown } }>("/api/config");
  if (!r?.body) return undefined;
  const p = r.body.software?.packages;
  return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
}

/** The installer's locale, which is Agama's UI language ("de_DE.UTF-8", §12a). */
export async function uiLocale(): Promise<string | undefined> {
  const r = await getJson<{ l10n?: { locale?: unknown } }>("/api/system");
  const locale = r?.body?.l10n?.locale;
  return typeof locale === "string" ? locale : undefined;
}

/** Number of names Agama cannot find (§2.10: issues of class selectResolvable). */
export async function notFoundCount(): Promise<number | undefined> {
  const r = await getJson<Issue[]>("/api/issues");
  if (!Array.isArray(r?.body)) return undefined;
  return r.body.filter((i) => i.scope === "software" && i.class === "selectResolvable").length;
}

/** The daemon's status.json (§5.1); "missing" when the daemon is not running (503) or has no data (404). */
export async function daemonStatus(): Promise<DaemonStatus | "missing" | undefined> {
  const r = await getJson<DaemonStatus>(`${DATA_URL}status.json`);
  if (r?.status === 404 || r?.status === 503) return "missing";
  return r?.body && typeof r.body === "object" ? r.body : undefined;
}

/** Size of an installation set (§5.7); its files never change, so callers cache by id. */
export async function installSet(id: string): Promise<{ count: number; exact: boolean } | undefined> {
  const r = await getJson<InstallEstimate>(DATA_URL + estimateFileName(id));
  const e = r?.body;
  if (!e || !Array.isArray(e.packages) || e.result === "failed") return undefined;
  return { count: e.packages.length, exact: e.source === "agama-testcase" };
}
