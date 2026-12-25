#!/usr/bin/env node
// Translations (SPECIFICATION.md §12a): writes the gettext template po/agama-package-selector.pot
// from the marked strings of the page and the summary card.
//
//   npm run i18n              write the template (and update po/*.po with msgmerge, if installed)
//   npm run i18n -- --check   fail if the template is not up to date
//
// Translators work on po/<language>.po (for example po/de.po, po/pt_BR.po; the names follow
// Agama's UI languages). The build compiles them; untranslated and fuzzy entries stay English.

import { spawnSync } from "node:child_process";
import { existsSync, globSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DOMAIN, extractMessages, potText } from "./lib/i18n.mjs";

const root = path.resolve(import.meta.dirname, "..");
export const PO_DIR = path.join(root, "po");
export const POT_FILE = path.join(PO_DIR, `${DOMAIN}.pot`);
export const SOURCES = ["packages/web/src/**/*.{ts,tsx}", "packages/ui-extension/src/**/*.{ts,tsx}"];

export function sourceFiles() {
  return SOURCES.flatMap((g) => globSync(g, { cwd: root }))
    .filter((f) => !f.endsWith(".d.ts"))
    .sort()
    .map((f) => path.join(root, f));
}

/** The template text, or the problems that prevent writing it. */
export function generate() {
  const { messages, moduleLevel, problems } = extractMessages(sourceFiles(), root);
  for (const m of moduleLevel)
    problems.push(`${m}: translated at module level, before a catalog is loaded; use N_() and _() later`);
  return { pot: potText(messages), problems, count: messages.size };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { pot, problems, count } = generate();
  if (problems.length) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
  const current = existsSync(POT_FILE) ? readFileSync(POT_FILE, "utf8") : "";
  if (process.argv.includes("--check")) {
    if (current !== pot) {
      console.error(`${path.relative(root, POT_FILE)} is not up to date: run npm run i18n`);
      process.exit(1);
    }
    console.log(`${path.relative(root, POT_FILE)} is up to date (${count} messages)`);
    process.exit(0);
  }
  writeFileSync(POT_FILE, pot);
  console.log(`${path.relative(root, POT_FILE)}: ${count} messages`);
  const pos = readdirSync(PO_DIR).filter((f) => f.endsWith(".po"));
  if (pos.length && spawnSync("sh", ["-c", "command -v msgmerge"]).status === 0) {
    for (const f of pos) {
      const r = spawnSync(
        "msgmerge",
        ["--quiet", "--update", "--backup=none", "--width=10000", path.join(PO_DIR, f), POT_FILE],
        {
          stdio: "inherit",
        },
      );
      if (r.status !== 0) process.exit(1);
    }
    console.log(`updated ${pos.join(", ")}`);
  } else if (pos.length) console.log("msgmerge is not installed; the .po files were not updated");
}
