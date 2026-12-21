// Bundles the summary-page card into one self-contained classic script (SPECIFICATION.md §8.9):
// an IIFE without globals, at most 10 KB gzipped.
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const MAX_GZIP_BYTES = 10 * 1024;
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const outfile = new URL("./dist/ui-extension.js", import.meta.url).pathname;

await build({
  entryPoints: [new URL("./src/main.ts", import.meta.url).pathname],
  outfile,
  bundle: true,
  platform: "browser",
  format: "iife",
  // Agama's own UI needs a current browser too.
  target: ["firefox115", "chrome109", "safari16"],
  minify: true,
  banner: {
    js:
      `/* agama-package-selector ui-extension ${version} | GPL-2.0-only | ` +
      "icons: Material Symbols, Apache-2.0, https://github.com/google/material-design-icons */",
  },
  logLevel: "warning",
});

const size = gzipSync(readFileSync(outfile), { level: 9 }).length;
if (size > MAX_GZIP_BYTES) {
  console.error(`ui-extension.js is ${size} bytes gzipped, more than ${MAX_GZIP_BYTES}`);
  process.exit(1);
}
