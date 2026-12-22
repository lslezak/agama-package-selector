// THIRD-PARTY-NOTICES.txt (SPECIFICATION.md §13): the licenses of the third-party code bundled
// into the page and the daemon. It lists the runtime dependency closure of the bundled
// workspaces, which covers everything the bundlers can include (a package that is only partly
// bundled is still listed whole).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");

/** Files without a license file of their own: fonts of PatternFly and our copies of icons. */
const EXTRA = [
  {
    name: "Red Hat Display, Red Hat Text, Red Hat Mono fonts (bundled with @patternfly/patternfly)",
    license: "OFL-1.1",
    text:
      "SIL Open Font License, Version 1.1: https://openfontlicense.org/open-font-license-official-text/\n" +
      "Copyright 2021 The Red Hat Project Authors (https://github.com/RedHatOfficial/RedHatFont)",
  },
  {
    name: "Package status icons (packages/web/src/icons), from libyui-qt-pkg",
    license: "LGPL-2.1-only OR LGPL-3.0-only",
    text:
      "Copied from https://github.com/libyui/libyui (libyui-qt-pkg/src/icons).\n" +
      "GNU Lesser General Public License, version 2.1: https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html\n" +
      "or version 3: https://www.gnu.org/licenses/lgpl-3.0.html\n" +
      "Copyright (C) 2018 Stasiek Michalski <hellcp@opensuse.org>\n" +
      "The headers of the files name the Creative Commons Attribution-ShareAlike 4.0 International license:\n" +
      "https://creativecommons.org/licenses/by-sa/4.0/legalcode\n" +
      "The *-dark.svg files are modified versions with other colors (2026-12-22).",
  },
];

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** node_modules lookup the way Node resolves it: from `fromDir` up to the repository root. */
function packageDir(name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return candidate;
    if (dir === root || dir === path.dirname(dir)) return undefined;
  }
}

function licenseText(dir) {
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
  return file ? readFileSync(path.join(dir, file), "utf8").trim() : undefined;
}

/** Collects the runtime dependencies of the given workspace directories (not the workspaces). */
export function collectPackages(workspaceDirs) {
  const found = new Map();
  const visit = (name, fromDir) => {
    const dir = packageDir(name, fromDir);
    if (!dir) throw new Error(`cannot find the package ${name} (from ${fromDir})`);
    const pkg = readJson(path.join(dir, "package.json"));
    const key = `${pkg.name}@${pkg.version}`;
    if (found.has(key)) return;
    found.set(key, { name: pkg.name, version: pkg.version, license: pkg.license ?? "UNKNOWN", dir });
    for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, dir);
  };
  for (const ws of workspaceDirs) {
    const pkg = readJson(path.join(ws, "package.json"));
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (dep.startsWith("@aps/")) continue;
      visit(dep, ws);
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function noticesText(workspaceDirs) {
  const packages = collectPackages(workspaceDirs);
  const parts = [
    "Agama package selector: third-party software",
    "",
    "The page and the daemon bundle the following third-party software. Each entry gives the",
    "package, its version and its license, followed by the license text it ships with.",
  ];
  for (const p of packages) {
    parts.push("", "=".repeat(78), `${p.name} ${p.version} (${p.license})`, "=".repeat(78), "");
    parts.push(licenseText(p.dir) ?? `License: ${p.license} (the package ships no license file)`);
  }
  for (const e of EXTRA) parts.push("", "=".repeat(78), `${e.name} (${e.license})`, "=".repeat(78), "", e.text);
  return parts.join("\n") + "\n";
}
