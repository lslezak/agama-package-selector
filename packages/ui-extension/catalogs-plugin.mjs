// The card's translations (§12a): each <poDir>/*.po file's entries for the card's own strings
// become a small ES module, ui-extension/<name>-<hash>.js next to the script, which the card
// imports only for a non-English UI. The script itself only carries the name → file map (the
// esbuild plugin below replaces src/catalogs.ts with it), so its size does not grow with the
// number of languages.

import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { catalogSource, extractMessages } from "../../scripts/lib/i18n.mjs";

const here = import.meta.dirname;
const root = path.resolve(here, "../..");

/** The card's catalogs: catalog name → { file, source } (the module text). */
export function cardCatalogs(poDir) {
  const sources = globSync("src/**/*.{ts,tsx}", { cwd: here }).map((f) => path.join(here, f));
  const own = new Set(extractMessages(sources, root).messages.keys());
  const catalogs = new Map();
  for (const f of globSync("*.po", { cwd: poDir }).sort()) {
    const name = path.basename(f, ".po");
    const source = `export default ${catalogSource(readFileSync(path.join(poDir, f), "utf8"), name, own)};\n`;
    const hash = createHash("sha256").update(source).digest("hex").slice(0, 8);
    catalogs.set(name, { file: `${name}-${hash}.js`, source });
  }
  return catalogs;
}

/** esbuild plugin: src/catalogs.ts becomes the name → file map of `catalogs`. */
export function cardCatalogsPlugin(catalogs) {
  return {
    name: "aps-card-catalogs",
    setup(b) {
      b.onLoad({ filter: /[\\/]src[\\/]catalogs\.ts$/ }, () => {
        const files = Object.fromEntries([...catalogs].map(([name, c]) => [name, c.file]));
        return { contents: `export const CATALOG_FILES = ${JSON.stringify(files)};`, loader: "js" };
      });
    },
  };
}
