#!/usr/bin/env node
// Anchor check (SPECIFICATION.md §8.9, §14): the summary-page card and the index.html patch rely
// on internal parts of Agama's web UI, not on an API. This checks that they still exist in an
// Agama source checkout, to warn early about upstream markup changes.
//
//   node scripts/check-agama-anchors.mjs <agama checkout>
//
// Keep it in step with ANCHORS in packages/ui-extension/src/card.ts, SOFTWARE_ANCHORS in
// packages/ui-extension/src/software.tsx, and §6.6.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** [file under web/src, what must be in it, why] */
export const ANCHORS = [
  ["components/overview/InstallationSettings.tsx", 'className="installation-settings-summary"', "the grid of cards"],
  ["components/overview/InstallationSettings.tsx", "<SoftwareSummary />", "the Software card in the grid"],
  ["components/overview/SoftwareSummary.tsx", "to={SOFTWARE.root}", "the Software card's title link"],
  ["routes/paths.ts", 'root: "/software"', 'the Software route (href "#/software")'],
  ["router.tsx", "createHashRouter", "hash routes (#/software)"],
  ["components/core/Summary.tsx", 'className="agm-summary"', "the card element"],
  ["components/core/Summary.tsx", 'className="agm-summary__body"', "the card body"],
  ["components/core/Summary.tsx", '<Title headingLevel="h3">', "the card title (h3)"],
  ["components/core/Summary.tsx", "<Skeleton", "the loading skeleton the card waits for"],
  ["components/core/Summary.tsx", "textColorStatusWarning", "the warning look of a card with issues"],
  ["index.html", "</head>", "where the daemon adds the script tag (§6.6)"],
  // The Software page section (§8.9 item 10); keep in step with SOFTWARE_ANCHORS in
  // packages/ui-extension/src/software.tsx.
  ["components/software/SoftwarePage.tsx", "selectionPath={PATHS.patternsSelection}", "the Additional patterns link"],
  ["components/software/SoftwarePage.tsx", "<Grid hasGutter>", "the grid of the Software page's sections"],
  ["components/software/SoftwarePage.tsx", "<GridItem lg={6}>", "the grid items the section joins"],
  [
    "routes/paths.ts",
    'patternsSelection: "/software/patterns/select"',
    'the patterns link (href "#/software/patterns/select")',
  ],
];

/** Returns the anchors that are missing, as messages. */
export function missingAnchors(agamaDir) {
  const missing = [];
  for (const [file, text, why] of ANCHORS) {
    const full = path.join(agamaDir, "web/src", file);
    if (!existsSync(full)) missing.push(`web/src/${file}: the file is missing (${why})`);
    else if (!readFileSync(full, "utf8").includes(text)) missing.push(`web/src/${file}: no ${text} (${why})`);
  }
  return missing;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node scripts/check-agama-anchors.mjs <agama checkout>");
    process.exit(2);
  }
  const missing = missingAnchors(dir);
  for (const m of missing) console.error(`missing anchor: ${m}`);
  if (missing.length) {
    console.error("The Packages card on Agama's overview page needs an update (SPECIFICATION.md §8.9).");
    process.exit(1);
  }
  console.log(`all ${ANCHORS.length} anchors found in ${dir}`);
}
