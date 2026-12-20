// Repository discovery and fingerprint (SPECIFICATION.md §6.2, §6.3).

import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { sanitizeUrl, type RepoInfo, type RepoType } from "@aps/shared";

export interface RepoSection {
  alias: string;
  /** The .repo file it was read from. */
  file: string;
  name?: string;
  enabled: boolean;
  priority: number;
  /** First base URL, raw (not sanitised). */
  baseurl?: string;
  type?: string;
  service?: string;
}

/**
 * Parses a libzypp .repo file (INI). Supports several sections per file, `#`/`;` comments,
 * continuation lines (indented lines append to the previous key) and repeated `baseurl` keys.
 */
export function parseRepoFile(text: string, file = ""): RepoSection[] {
  const sections: RepoSection[] = [];
  let current: Record<string, string[]> | undefined;
  let alias = "";
  let lastKey: string | undefined;
  const flush = () => {
    if (!current) return;
    const first = (k: string) => current![k]?.[0]?.trim();
    const enabledRaw = first("enabled");
    const priority = Number.parseInt(first("priority") ?? "", 10);
    sections.push({
      alias,
      file,
      name: first("name") || undefined,
      enabled: enabledRaw === undefined ? true : enabledRaw === "1" || enabledRaw.toLowerCase() === "yes",
      priority: Number.isFinite(priority) && priority > 0 ? priority : 99,
      baseurl: current["baseurl"]?.map((u) => u.trim()).find((u) => u.length > 0),
      type: first("type") || undefined,
      service: first("service") || undefined,
    });
  };
  for (const rawLine of text.split(/\r?\n/)) {
    if (/^\s*[#;]/.test(rawLine) || rawLine.trim() === "") {
      lastKey = undefined;
      continue;
    }
    const sec = /^\s*\[(.+)\]\s*$/.exec(rawLine);
    if (sec) {
      flush();
      alias = sec[1]!.trim();
      current = {};
      lastKey = undefined;
      continue;
    }
    if (!current) continue;
    if (/^\s/.test(rawLine) && lastKey) {
      // Continuation line, e.g. a second base URL.
      current[lastKey]!.push(rawLine.trim());
      continue;
    }
    const eq = rawLine.indexOf("=");
    if (eq < 0) continue;
    const key = rawLine.slice(0, eq).trim().toLowerCase();
    const value = rawLine.slice(eq + 1).trim();
    (current[key] ??= []).push(value);
    lastKey = key;
  }
  flush();
  return sections;
}

export interface RepomdInfo {
  revision?: string;
  primaryHref?: string;
  primaryChecksum?: string;
}

export function parseRepomd(xml: string): RepomdInfo {
  const revision = /<revision>([^<]*)<\/revision>/.exec(xml)?.[1];
  const data = /<data\s+type="primary"\s*>([\s\S]*?)<\/data>/.exec(xml)?.[1];
  if (!data) return { revision };
  return {
    revision,
    primaryHref: /<location\b[^>]*\bhref="([^"]*)"/.exec(data)?.[1],
    primaryChecksum: /<checksum\b[^>]*>([^<]*)<\/checksum>/.exec(data)?.[1]?.trim(),
  };
}

export interface DiscoveredRepo {
  section: RepoSection;
  type: RepoType;
  /** Absolute path of the primary file, for rpm-md repos with metadata. */
  primaryFile?: string;
  repomd?: RepomdInfo;
  /** Status before indexing: "ok" means there is something to parse. */
  status: RepoInfo["status"];
  message?: string;
  /** Fingerprint input of this repository (§6.2). */
  fingerprint: string;
}

export interface Discovery {
  repos: DiscoveredRepo[];
  /** sha256 over all repository fingerprints. */
  fingerprint: string;
}

export const reposDir = (root: string) => path.join(root, "etc/zypp/repos.d");
export const rawDir = (root: string) => path.join(root, "var/cache/zypp/raw");

async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  );
}

/** Reads all repositories and their raw metadata state under a libzypp root. */
export async function discoverRepos(root: string): Promise<Discovery> {
  let files: string[] = [];
  try {
    files = (await readdir(reposDir(root))).filter((f) => f.endsWith(".repo")).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const sections: RepoSection[] = [];
  for (const f of files) {
    const file = path.join(reposDir(root), f);
    try {
      sections.push(...parseRepoFile(await readFile(file, "utf8"), file));
    } catch (e) {
      // The file may disappear between readdir and read (Agama rewrites repos.d).
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }

  const repos: DiscoveredRepo[] = [];
  for (const section of sections) {
    const base = [
      section.alias,
      section.enabled ? 1 : 0,
      section.priority,
      section.name ?? "",
      sanitizeUrl(section.baseurl ?? ""),
    ];
    if (!section.enabled) {
      repos.push({ section, type: "unknown", status: "ok", fingerprint: JSON.stringify(base) });
      continue;
    }
    const dir = path.join(rawDir(root), section.alias);
    const repomdFile = path.join(dir, "repodata/repomd.xml");
    let st;
    try {
      st = await stat(repomdFile);
    } catch {
      st = undefined;
    }
    if (st) {
      try {
        const repomd = parseRepomd(await readFile(repomdFile, "utf8"));
        const fp = JSON.stringify([...base, st.mtimeMs, st.size, repomd.primaryChecksum ?? ""]);
        if (!repomd.primaryHref) {
          repos.push({
            section,
            type: "rpm-md",
            repomd,
            status: "error",
            message: "repomd.xml lists no primary",
            fingerprint: fp,
          });
        } else {
          const primaryFile = path.join(dir, repomd.primaryHref);
          const supported = /\.(xml|xml\.gz|xml\.zst|xml\.xz)$/.test(primaryFile);
          repos.push({
            section,
            type: "rpm-md",
            repomd,
            primaryFile,
            status: supported ? "ok" : "unsupported",
            message: supported ? undefined : `unsupported compression: ${path.basename(primaryFile)}`,
            fingerprint: fp,
          });
        }
      } catch (e) {
        repos.push({
          section,
          type: "rpm-md",
          status: "error",
          message: String(e),
          fingerprint: JSON.stringify([...base, "error"]),
        });
      }
      continue;
    }
    // No rpm-md metadata (yet).
    let type: RepoType = "unknown";
    if (await exists(path.join(dir, "content"))) type = "susetags";
    else if (section.type === "plaindir" || (section.baseurl ?? "").startsWith("dir:")) type = "plaindir";
    const status = type === "unknown" ? "no-metadata" : "unsupported";
    repos.push({ section, type, status, fingerprint: JSON.stringify([...base, type, status]) });
  }

  const hash = createHash("sha256");
  for (const r of repos) hash.update(r.fingerprint + "\n");
  return { repos, fingerprint: hash.digest("hex") };
}

/** True if at least one enabled repository has metadata to index. */
export function hasIndexableRepos(d: Discovery): boolean {
  return d.repos.some((r) => r.section.enabled && r.status === "ok" && r.primaryFile);
}
