#!/usr/bin/env node
// Anchor check (SPECIFICATION.md §6a, §8.9, §14): the UI extension and the gateway rely on internal
// parts of Agama's web UI and web server, not on an API. This checks that they still exist in an
// Agama source checkout, to warn early about upstream changes.
//
//   node scripts/check-agama-anchors.mjs <agama checkout>
//
// Keep it in step with ANCHORS in packages/ui-extension/src/summary.tsx, SOFTWARE_ANCHORS in
// packages/ui-extension/src/software.tsx, and §6.6.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** [file, what must be in it, why] */
export const ANCHORS = [
  [
    "web/src/components/overview/InstallationSettings.tsx",
    'className="installation-settings-summary"',
    "the grid of cards",
  ],
  ["web/src/components/overview/InstallationSettings.tsx", "<SoftwareSummary />", "the Software card in the grid"],
  ["web/src/components/overview/SoftwareSummary.tsx", "to={SOFTWARE.root}", "the Software card's title link"],
  ["web/src/routes/paths.ts", 'root: "/software"', 'the Software route (href "#/software")'],
  ["web/src/router.tsx", "createHashRouter", "hash routes (#/software)"],
  ["web/src/components/core/Summary.tsx", 'className="agm-summary"', "the card element"],
  ["web/src/components/core/Summary.tsx", 'className="agm-summary__body"', "the card body the packages summary joins"],
  ["web/src/components/core/Summary.tsx", '<Title headingLevel="h3">', "the card title (h3) with the Software link"],
  ["web/src/index.html", "</head>", "where the gateway adds the script tag (§6.6)"],
  // The Software page section (§8.9 item 10); keep in step with SOFTWARE_ANCHORS in
  // packages/ui-extension/src/software.tsx.
  [
    "web/src/components/software/SoftwarePage.tsx",
    "selectionPath={PATHS.patternsSelection}",
    "the Additional patterns link",
  ],
  ["web/src/components/software/SoftwarePage.tsx", "<Grid hasGutter>", "the grid of the Software page's sections"],
  ["web/src/components/software/SoftwarePage.tsx", "<GridItem lg={6}>", "the grid items the section joins"],
  [
    "web/src/routes/paths.ts",
    'patternsSelection: "/software/patterns/select"',
    'the patterns link (href "#/software/patterns/select")',
  ],
  // The gateway (§6a) and deploy/gateway-setup.sh.
  ["rust/share/agama-web-server.service", "addr='--address ", "the addresses gateway-setup.sh replaces"],
  ["rust/share/agama-web-server.service", "'\\\\binst.remote=0\\\\b'", "the test for inst.remote=0"],
  ["rust/agama-server/src/agama-web-server.rs", "is_ssl_stream(&tcp_stream)", "HTTP and HTTPS on one port"],
  ["rust/agama-server/src/agama-web-server.rs", '"/etc/agama.d/ssl/key.pem"', "the key the gateway uses too"],
  ["rust/agama-server/src/agama-web-server.rs", '"/etc/agama.d/ssl/cert.pem"', "the certificate the gateway uses too"],
];

/** The web server's sources, for what must not be there. */
export const SERVER_SOURCES = "rust/agama-server/src";

/** Lines of the web server's sources that contain the text, as "file: line". */
function serverLines(agamaDir, text) {
  const dir = path.join(agamaDir, SERVER_SOURCES);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .filter((f) => f.endsWith(".rs"))
    .flatMap((f) =>
      readFileSync(path.join(dir, f), "utf8")
        .split("\n")
        .filter((line) => line.includes(text))
        .map((line) => `${SERVER_SOURCES}/${f}: ${line.trim()}`),
    );
}

/** Returns the anchors that are missing, as messages. */
export function missingAnchors(agamaDir) {
  const missing = [];
  for (const [file, text, why] of ANCHORS) {
    const full = path.join(agamaDir, file);
    if (!existsSync(full)) missing.push(`${file}: the file is missing (${why})`);
    else if (!readFileSync(full, "utf8").includes(text)) missing.push(`${file}: no ${text} (${why})`);
  }
  // Behind the gateway every client is local, so nothing else may depend on the client's address.
  const loopback = serverLines(agamaDir, ".is_loopback()");
  if (loopback.length !== 1)
    missing.push(
      `the client's address is used in ${loopback.length} places instead of one:\n  ${loopback.join("\n  ")}`,
    );
  // Agama's own API below this path would be hidden by the gateway, or replace it.
  for (const line of serverLines(agamaDir, "/extensions"))
    missing.push(`a route of Agama's own for extensions: ${line}`);
  return missing;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node scripts/check-agama-anchors.mjs <agama checkout>");
    process.exit(2);
  }
  const missing = missingAnchors(dir);
  for (const m of missing) console.error(`changed in Agama: ${m}`);
  if (missing.length) {
    console.error("The UI extension (web/, SPECIFICATION.md §8.9) or the gateway (rust/, §6a) needs an update.");
    process.exit(1);
  }
  console.log(`all ${ANCHORS.length} anchors found in ${dir}`);
}
