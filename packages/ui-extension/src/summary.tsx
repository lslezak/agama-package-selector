// The packages summary inside the Software card of Agama's overview page (§8.9, "Anchors" and
// "Behaviour" 1–3).
//
// It is a block of its own at the end of the card's body, after the column with Agama's value and
// description. React only manages that column there, so it never inserts nodes around the block;
// the extension only ever changes its own node. It is plain text: the number of selected
// packages, unknown names and the installation set. The package selector is linked from the
// Software page section (software.tsx).

import { renderInto } from "./render.ts";
import type { SummaryView } from "./view.ts";

export const SUMMARY_ID = "aps-packages-summary";

/** Agama's internal class names (checked in CI against the Agama sources, §14). */
export const ANCHORS = {
  grid: "installation-settings-summary",
  card: "agm-summary",
  body: "agm-summary__body",
  softwareHref: "#/software",
} as const;

/** Agama's description line (Summary's `small`). */
const LINE_CLASS = "pf-v6-u-text-color-subtle text-balance";

/** The Software card, if the overview grid is shown. */
export function softwareCard(doc: Document): HTMLElement | null {
  const grid = doc.querySelector(`.${ANCHORS.grid}`);
  const link = grid?.querySelector(`.${ANCHORS.card} h3 a[href="${ANCHORS.softwareHref}"]`);
  const card = link?.closest<HTMLElement>(`.${ANCHORS.card}`);
  return card && card.parentElement === grid ? card : null;
}

export interface EnsuredSummary {
  summary: HTMLElement;
  /** True when the block was (re-)created now: its content has to be rendered. */
  inserted: boolean;
}

/**
 * Makes sure the block ends the Software card's body. Cheap when nothing has to be done; it runs
 * on every DOM mutation. Returns undefined when there is no overview grid or an anchor is missing.
 */
export function ensureSummary(doc: Document): EnsuredSummary | undefined {
  const body = softwareCard(doc)?.querySelector<HTMLElement>(`:scope > .${ANCHORS.body}`);
  if (!body) return undefined;
  const existing = doc.getElementById(SUMMARY_ID);
  if (existing?.parentElement === body) {
    if (body.lastElementChild !== existing) body.append(existing);
    return { summary: existing, inserted: false };
  }
  existing?.remove();
  const summary = doc.createElement("div");
  summary.id = SUMMARY_ID;
  // A column like Agama's own (Flex column, gapSm), one gap below it.
  summary.className = "pf-v6-l-flex pf-m-column pf-m-gap-sm pf-v6-u-mt-sm";
  body.append(summary);
  return { summary, inserted: true };
}

export function renderSummary(summary: HTMLElement, view: SummaryView): void {
  renderInto(summary, <PackagesSummary view={view} />);
}

function PackagesSummary({ view }: { view: SummaryView }) {
  return view.lines.map((line, i) => (
    <small key={i} className={line.bold ? `${LINE_CLASS} pf-v6-u-font-weight-bold` : LINE_CLASS}>
      {line.text}
    </small>
  ));
}
