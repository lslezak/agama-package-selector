// Bundles the summary-page card into one self-contained classic script (SPECIFICATION.md §8.9):
// an IIFE without globals, at most 80 KB gzipped (about 65 KB, most of it React and the
// PatternFly components of the Software page section). Its translations are written next to it, to
// dist/ui-extension/<name>-<hash>.js (§12a).
import { build } from "esbuild";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { cardCatalogs, cardCatalogsPlugin } from "./catalogs-plugin.mjs";

const MAX_GZIP_BYTES = 80 * 1024;
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const outfile = new URL("./dist/ui-extension.js", import.meta.url).pathname;
const catalogs = cardCatalogs(path.resolve(import.meta.dirname, "../../po"));
await build({
  entryPoints: [new URL("./src/main.ts", import.meta.url).pathname],
  outfile,
  bundle: true,
  platform: "browser",
  format: "iife",
  // Agama's own UI needs a current browser too.
  target: ["firefox115", "chrome109", "safari16"],
  minify: true,
  // The section's React and PatternFly components (software.tsx), in their production builds.
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  // PatternFly's components import their CSS; Agama's page has loaded it already.
  loader: { ".css": "empty" },
  banner: {
    js:
      `/* agama-package-selector ui-extension ${version} | GPL-2.0-only | ` +
      "icons: Material Symbols, Apache-2.0, https://github.com/google/material-design-icons */",
  },
  plugins: [cardCatalogsPlugin(catalogs)],
  logLevel: "warning",
});

// Always created, possibly empty, so that the deployments can copy it unconditionally.
const catalogDir = path.join(path.dirname(outfile), "ui-extension");
rmSync(catalogDir, { recursive: true, force: true });
mkdirSync(catalogDir, { recursive: true });
for (const { file, source } of catalogs.values()) writeFileSync(path.join(catalogDir, file), source);

const size = gzipSync(readFileSync(outfile), { level: 9 }).length;
if (size > MAX_GZIP_BYTES) {
  console.error(`ui-extension.js is ${size} bytes gzipped, more than ${MAX_GZIP_BYTES}`);
  process.exit(1);
}
