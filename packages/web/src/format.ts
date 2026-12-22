// Number and size formatting for the page, in the UI language (§12a).

import { number } from "./i18n.ts";

export const formatNumber = (n: number): string => number(n);

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"];

const inUnits = (bytes: number): [number, string] => {
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < UNITS.length - 1) {
    v /= 1024;
    u++;
  }
  return [v, UNITS[u]!];
};

/** Binary units: 619 KiB, 2.6 GiB. */
export function formatSize(bytes: number): string {
  const [v, unit] = inUnits(bytes);
  const digits = unit === "B" || v >= 100 ? 0 : 1;
  return `${number(v, { maximumFractionDigits: digits })} ${unit}`;
}

/** proposal.software.usedSpace (KiB) with two decimals, as Agama's own pages show it: 6.24 GiB. */
export function formatUsedSpace(kib: number): string {
  const [v, unit] = inUnits(kib * 1024);
  return `${number(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${unit}`;
}

export function formatDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

/** Only http(s) URLs become links (§10). */
export function safeHttpUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Display name of a repository. Agama's .repo files have no name (the name is the alias, e.g.
 * "agama-0"), so the shortened URL is more telling then.
 */
export function repoLabel(r: { alias: string; name: string; url: string }): string {
  if (r.name && r.name !== r.alias) return r.name;
  const short = r.url.replace(/^[a-z]+:\/\//, "").replace(/\/+$/, "");
  return short || r.alias;
}

/** RPM descriptions are hard-wrapped: join the lines of each paragraph. */
export function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
}
