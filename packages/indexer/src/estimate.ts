// The installation set (SPECIFICATION.md §6.4, §5.7): exact from Agama's solver testcase
// (inst.solver_testcase=1), otherwise estimated with a read-only zypper dry-run.
//
// Neither mode needs the package index itself: solver.result names the exact variants (the page
// sums their sizes from its index), and zypper reports both the sizes and the names it cannot
// find. The zypper mode only reads a few detail shards, for the supplements of the packages that
// `zypper inr` proposes (§6.4.1). Both run in the daemon process; the zypper output is at most
// about 1 MB.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  estimateFileName,
  shardName,
  shardOf,
  type DetailShard,
  type EstimatePackage,
  type InstallEstimate,
  type ProductInfo,
} from "@aps/shared";
import { readJsonGz, writeJsonGz } from "./writer.ts";

/** The boot option that makes Agama save a solver testcase after every proposal (§2.6a). */
export const TESTCASE_OPTION = "inst.solver_testcase";
export const ZYPPER_TIMEOUT_MS = 60_000;
/** Estimates kept in the data directory: the current one and the one before (§6.4.1 step 5). */
export const KEEP_ESTIMATES = 2;

/** Agama's rule (kernel_cmdline.rs): whitespace-separated, `key` alone means "1", last one wins. */
export function cmdlineValue(text: string, key: string): string | undefined {
  let value: string | undefined;
  for (const param of text.split(/\s+/)) {
    if (!param) continue;
    const eq = param.indexOf("=");
    const k = (eq < 0 ? param : param.slice(0, eq)).toLowerCase();
    if (k === key.toLowerCase()) value = eq < 0 ? "1" : param.slice(eq + 1);
  }
  return value;
}

export async function exactModeEnabled(cmdlineFile: string): Promise<boolean> {
  try {
    return cmdlineValue(await readFile(cmdlineFile, "utf8"), TESTCASE_OPTION) === "1";
  } catch {
    return false;
  }
}

const unescapeXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");

export interface ParsedSet {
  packages: EstimatePackage[];
  patterns: string[];
  products: string[];
  problems: string[];
}

/**
 * `<name>-<edition>.<arch>@<alias>` (§6.4.0 step 2): the alias follows the last "@", the arch the
 * last "." before it, and the edition is the last two "-" fields (with an optional epoch).
 */
export function parseSolvable(text: string): EstimatePackage | undefined {
  const at = text.lastIndexOf("@");
  if (at <= 0) return undefined;
  const repo = text.slice(at + 1);
  const nea = text.slice(0, at);
  const dot = nea.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const arch = nea.slice(dot + 1);
  const ne = nea.slice(0, dot);
  const rel = ne.lastIndexOf("-");
  const ver = rel > 0 ? ne.lastIndexOf("-", rel - 1) : -1;
  if (ver <= 0) return undefined;
  return { name: ne.slice(0, ver), edition: ne.slice(ver + 1), arch, repo };
}

/** Agama's solver.result (§2.6a, §2.8.5). Unknown line types are counted in `ignored`. */
export function parseSolverResult(text: string): ParsedSet & { ignored: number } {
  const set: ParsedSet & { ignored: number } = { packages: [], patterns: [], products: [], problems: [], ignored: 0 };
  for (const line of text.split("\n")) {
    if (!line) continue;
    if (line.startsWith("install ")) {
      const solvable = parseSolvable(line.slice(8).trim());
      if (!solvable) {
        set.ignored++;
        continue;
      }
      const colon = solvable.name.indexOf(":");
      const kind = colon > 0 ? solvable.name.slice(0, colon) : "package";
      const name = colon > 0 ? solvable.name.slice(colon + 1) : solvable.name;
      if (kind === "package") set.packages.push(solvable);
      else if (kind === "pattern") set.patterns.push(name);
      else if (kind === "product") set.products.push(name);
      else set.ignored++;
      continue;
    }
    const problem = /^problem \S+ info (.*)$/.exec(line);
    if (problem) set.problems.push(problem[1]!.trim());
    else if (!/^problem \S+ solution /.test(line)) set.ignored++;
  }
  return set;
}

export interface ZypperResult extends ParsedSet {
  exitCode: number;
  /** Names reported as "No provider of 'x' found." (exit code 104). */
  notFound: string[];
  downloadSize?: number;
  installedSize?: number;
  /** Error messages (other failures). */
  errors: string[];
}

const attrs = (tag: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w-]+)="([^"]*)"/g)) out[m[1]!] = unescapeXml(m[2]!);
  return out;
};

/** zypper -x install --dry-run output (§2.6, §2.8.3). */
export function parseZypperXml(xml: string, exitCode: number): ZypperResult {
  const result: ZypperResult = {
    exitCode,
    packages: [],
    patterns: [],
    products: [],
    problems: [],
    notFound: [],
    errors: [],
  };
  const summary = /<install-summary\s[^>]*>/.exec(xml);
  if (summary) {
    const a = attrs(summary[0]);
    if (a["download-size"]) result.downloadSize = Number(a["download-size"]);
    if (a["space-usage-installed"]) result.installedSize = Number(a["space-usage-installed"]);
  }
  const install = /<to-install>([\s\S]*?)<\/to-install>/.exec(xml)?.[1] ?? "";
  for (const m of install.matchAll(/<solvable\s[^>]*>/g)) {
    const a = attrs(m[0]);
    if (!a["name"]) continue;
    if (a["type"] === "package") {
      result.packages.push({
        name: a["name"],
        edition: a["edition"] ?? "",
        arch: a["arch"] ?? "",
        repo: a["repository"] ?? "",
      });
    } else if (a["type"] === "pattern") result.patterns.push(a["name"]);
    else if (a["type"] === "product") result.products.push(a["name"]);
  }
  for (const m of xml.matchAll(/<description>([\s\S]*?)<\/description>/g)) {
    const text = unescapeXml(m[1]!);
    if (!text.startsWith("Problem:")) continue;
    // "Problem: 1: Detailed information: \n- a\n- b\n Solution 1: …": keep the problem lines.
    const lines = text.split("\n");
    const body = lines
      .slice(1)
      .filter((l) => l.startsWith("- "))
      .map((l) => l.slice(2).trim());
    const head = lines[0]!
      .replace(/^Problem:\s*\d+:\s*/, "")
      .replace(/Detailed information:\s*$/, "")
      .trim();
    result.problems.push([head, ...body].filter(Boolean).join("; "));
  }
  for (const m of xml.matchAll(/<message type="error">([\s\S]*?)<\/message>/g)) {
    const text = unescapeXml(m[1]!);
    const missing = /^No provider of '(.+)' found\.$/.exec(text.trim());
    if (missing) result.notFound.push(missing[1]!);
    else result.errors.push(text.trim());
  }
  return result;
}

export interface AgamaSoftwareState {
  /** config.software.packages */
  packages: string[];
  /** config.software.onlyRequired */
  onlyRequired: boolean;
  /** Patterns in proposal state "user" or "auto". */
  patterns: string[];
  /** proposal.software.usedSpace (KiB). */
  usedSpaceKiB?: number;
}

export interface ZypperInputs {
  product?: string;
  patterns: string[];
  packages: string[];
  /** Packages for this system's hardware, file systems and languages (§6.4.1, `zypper inr`). */
  systemSupplements: string[];
  onlyRequired: boolean;
}

/**
 * What Agama asks its solver for (agama-software state.rs: product, patterns, packages, kernel).
 * Agama solves in "install new recommends" mode, which zypper's `install` cannot do; the packages
 * `zypper inr` selects for the system stand in for it (§6.4.1). Like Agama, they are left out
 * when only required packages are wanted.
 */
export function zypperInputs(
  product: ProductInfo | undefined,
  agama: AgamaSoftwareState,
  systemSupplements: string[] = [],
): ZypperInputs {
  const uniq = (list: string[]) => [...new Set(list)].sort();
  return {
    ...(product?.baseProduct ? { product: product.baseProduct } : {}),
    patterns: uniq([...(product?.mandatoryPatterns ?? []), ...(product?.optionalPatterns ?? []), ...agama.patterns]),
    packages: uniq([
      ...(product?.mandatoryPackages ?? []),
      ...(product?.optionalPackages ?? []),
      ...(product ? [product.kernel ?? "kernel-default"] : []),
      ...agama.packages,
    ]),
    systemSupplements: agama.onlyRequired ? [] : uniq(systemSupplements),
    onlyRequired: agama.onlyRequired,
  };
}

export function zypperArgs(root: string, inputs: ZypperInputs, skip: ReadonlySet<string>): string[] {
  return [
    "--root",
    root,
    "--non-interactive",
    "--no-refresh",
    "-x",
    "install",
    "--dry-run",
    "--auto-agree-with-licenses",
    ...(inputs.onlyRequired ? ["--no-recommends"] : []),
    ...(inputs.product && !skip.has(`product:${inputs.product}`) ? [`product:${inputs.product}`] : []),
    ...inputs.patterns.map((p) => `pattern:${p}`).filter((p) => !skip.has(p)),
    ...inputs.packages.filter((p) => !skip.has(p)),
    ...inputs.systemSupplements.filter((p) => !skip.has(p)),
  ];
}

/**
 * `zypper inr` on the empty target lists what the system's hardware, file systems and languages
 * supplement, plus their dependencies. With `--no-recommends` it looks for nothing else (§2.13).
 */
export function inrArgs(root: string): string[] {
  return ["--root", root, "--non-interactive", "--no-refresh", "-x", "inr", "--dry-run", "--no-recommends"];
}

/** A supplement on the system itself rather than on another package: `modalias(…)` and so on. */
export const SYSTEM_SUPPLEMENT = /^(modalias|filesystem|locale)\(/;

/**
 * The `inr` candidates that a system supplement selects, read from the generation's detail
 * shards. Their dependencies are left to the install run, which then picks the alternatives
 * consistently with the rest of the selection (§2.13: passing all candidates conflicts).
 */
export async function systemSupplementPackages(names: Iterable<string>, detailsDir: string): Promise<string[]> {
  const byShard = new Map<string, string[]>();
  for (const name of new Set(names)) {
    const shard = shardName(shardOf(name));
    byShard.set(shard, [...(byShard.get(shard) ?? []), name]);
  }
  const found: string[] = [];
  for (const [shard, list] of byShard) {
    const details = await readJsonGz<DetailShard>(path.join(detailsDir, `${shard}.json`));
    for (const name of list)
      if (details?.[name]?.some((v) => v.supplements?.some((s) => SYSTEM_SUPPLEMENT.test(s)))) found.push(name);
  }
  return found.sort();
}

export const estimateIdOf = (...parts: string[]) =>
  createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 16);

/** Runs zypper and collects stdout; rejects on a timeout or an abort. */
export function runZypper(
  command: string,
  args: string[],
  signal?: AbortSignal,
  timeoutMs = ZYPPER_TIMEOUT_MS,
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ZYPP_READONLY_HACK: "1", ZYPP_LOGFILE: "/dev/null", LC_ALL: "C.UTF-8" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.stderr.on("data", (c: Buffer) => (stderr = (stderr + c.toString()).slice(-2000)));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    const onAbort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", (e) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(e);
    });
    child.once("close", (code, sig) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) return reject(signal.reason);
      if (sig) return reject(new Error(`zypper was killed by ${sig}${sig === "SIGKILL" ? " (timeout)" : ""}`));
      const stdout = Buffer.concat(chunks).toString("utf8");
      if (code !== 0 && !stdout.includes("<stream>"))
        return reject(new Error(`zypper exited with ${code}: ${stderr.trim()}`));
      resolve({ code: code ?? 0, stdout });
    });
  });
}

/** The testcase's solver.result, or undefined if Agama has not written one. */
export async function readSolverResult(
  testcaseDir: string,
): Promise<{ text: string; mtimeMs: number; size: number } | undefined> {
  const file = path.join(testcaseDir, "solver.result");
  try {
    const st = await stat(file);
    const text = await readFile(file, "utf8");
    return { text, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return undefined;
  }
}

/** Writes `estimate-<id>.json.gz` and keeps only the newest KEEP_ESTIMATES files. */
export async function publishEstimate(out: string, estimate: InstallEstimate): Promise<number> {
  const bytes = await writeJsonGz(path.join(out, estimateFileName(estimate.id)), estimate);
  await pruneEstimates(out, estimate.id);
  return bytes;
}

async function pruneEstimates(out: string, current: string): Promise<void> {
  const files = (await readdir(out)).filter((f) => /^estimate-[0-9a-f]+\.json\.gz$/.test(f));
  const withTime = await Promise.all(
    files.map(async (f) => ({ f, t: (await stat(path.join(out, f)).catch(() => undefined))?.mtimeMs ?? 0 })),
  );
  withTime.sort((a, b) => b.t - a.t);
  // The current one, then the newest others.
  const keep = new Set([`${estimateFileName(current)}.gz`]);
  for (const { f } of withTime) if (keep.size < KEEP_ESTIMATES) keep.add(f);
  for (const { f } of withTime) if (!keep.has(f)) await rm(path.join(out, f), { force: true });
}
