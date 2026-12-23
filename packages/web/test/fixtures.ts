// Small synthetic generations for the page tests.

import { evrcmp, PackageFlag, type Manifest, type PackageIndex, type RepoInfo } from "@aps/shared";

export interface Pkg {
  name: string;
  edition?: string;
  arch?: string;
  repo?: number;
  summary?: string;
  installSize?: number;
  flags?: number;
}

export function repo(id: number, alias: string, priority = 99): RepoInfo {
  return {
    id,
    alias,
    name: alias,
    url: `https://example.com/${alias}/`,
    priority,
    enabled: true,
    type: "rpm-md",
    status: "ok",
    packageCount: 0,
  };
}

export function flagsFor(name: string): number {
  let f = 0;
  if (/-debug(info|source)$/.test(name)) f |= PackageFlag.Debug;
  if (/-devel$/.test(name)) f |= PackageFlag.Devel;
  if (/-(docs?|doc-html|doc-pdf)$/.test(name)) f |= PackageFlag.Documentation;
  if (/-(32|64)bit$/.test(name)) f |= PackageFlag.Multilib;
  return f;
}

/** Builds an index sorted like the daemon does (§5.3). */
export function makeGeneration(
  pkgs: Pkg[],
  repos: RepoInfo[] = [repo(0, "oss")],
  generation = "g1",
): { manifest: Manifest; index: PackageIndex } {
  const prio = (id: number) => repos.find((r) => r.id === id)?.priority ?? 99;
  const byte = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const list = pkgs
    .map((p) => ({
      edition: "1.0-1",
      arch: "x86_64",
      repo: 0,
      summary: `${p.name} summary`,
      installSize: 1000,
      flags: flagsFor(p.name),
      ...p,
    }))
    .sort(
      (a, b) =>
        byte(a.name, b.name) ||
        prio(a.repo) - prio(b.repo) ||
        evrcmp(b.edition, a.edition) ||
        byte(a.arch, b.arch) ||
        a.repo - b.repo,
    );
  const archs = [...new Set(list.map((p) => p.arch))];
  const index: PackageIndex = {
    formatVersion: 1,
    generation,
    count: list.length,
    archs,
    licenses: ["MIT"],
    name: list.map((p) => p.name),
    edition: list.map((p) => p.edition),
    arch: list.map((p) => archs.indexOf(p.arch)),
    repo: list.map((p) => p.repo),
    summary: list.map((p) => p.summary),
    installSize: list.map((p) => p.installSize),
    downloadSize: list.map((p) => Math.round(p.installSize / 3)),
    license: list.map(() => 0),
    flags: list.map((p) => p.flags),
  };
  const manifest: Manifest = {
    formatVersion: 1,
    generation,
    createdAt: "2026-12-20T00:00:00Z",
    packageCount: list.length,
    nameCount: new Set(list.map((p) => p.name)).size,
    repositories: repos,
    files: {
      index: `${generation}/index.json`,
      detailShards: { pathTemplate: `${generation}/details/{shard}.json`, count: 256 },
      patterns: `${generation}/patterns.json`,
    },
  };
  return { manifest, index };
}
