// The "Packages" card on Agama's overview page (§8.9, "Anchors" and "Behaviour" 1–2).
//
// The card is a deep copy of the Software card, so it gets the same markup, classes, theme and
// branding. It is a foreign sibling inside a React-managed grid: the extension only ever changes
// its own node, never one owned by React.

import { _, N_ } from "./i18n.ts";
import { ICONS, VIEW_BOX, type IconName } from "./icons.ts";
import type { CardView } from "./view.ts";

export const CARD_ID = "aps-packages-summary";
export const PAGE_URL = "/packages/";
/** Translated when rendered: the language can change while the card is shown (§12a). */
export const TITLE = N_("Packages");

/** Agama's internal class names (checked in CI against the Agama sources, §14). */
export const ANCHORS = {
  grid: "installation-settings-summary",
  card: "agm-summary",
  body: "agm-summary__body",
  softwareHref: "#/software",
} as const;

const SKELETON = ".pf-v6-c-skeleton";
const WARNING_CLASS = "pf-v6-u-text-color-status-warning";
const BOLD_CLASS = "pf-v6-u-font-weight-bold";
const DEFAULT_LINE_CLASS = "pf-v6-u-text-color-subtle text-balance";
const SVG_NS = "http://www.w3.org/2000/svg";

/** The Software card, if the overview grid is shown. */
export function softwareCard(doc: Document): HTMLElement | null {
  const grid = doc.querySelector(`.${ANCHORS.grid}`);
  const link = grid?.querySelector(`.${ANCHORS.card} h3 a[href="${ANCHORS.softwareHref}"]`);
  const card = link?.closest<HTMLElement>(`.${ANCHORS.card}`);
  return card && card.parentElement === grid ? card : null;
}

/** Parts of the card that render() fills, found once when the card is built. */
interface Parts {
  title: Element;
  icon: SVGSVGElement;
  value: HTMLElement;
  column: HTMLElement;
  /** An empty description element to copy for each line. */
  line: HTMLElement;
}

const parts = new WeakMap<HTMLElement, Parts>();

export interface Ensured {
  card: HTMLElement;
  /** True when the card was (re-)created now: its content has to be rendered. */
  inserted: boolean;
}

/**
 * Makes sure the card is in the overview grid, right after the Software card. Cheap when nothing
 * has to be done; it runs on every DOM mutation. Returns undefined when there is no grid, the
 * Software card is still loading, or an anchor is missing.
 */
export function ensureCard(doc: Document): Ensured | undefined {
  const existing = doc.getElementById(CARD_ID);
  const software = softwareCard(doc);
  if (existing && parts.has(existing)) {
    // React re-created the Software card elsewhere in the same grid: follow it.
    if (software && existing.parentElement === software.parentElement && existing.previousElementSibling !== software)
      software.after(existing);
    return { card: existing, inserted: false };
  }
  existing?.remove();
  if (!software || software.querySelector(SKELETON)) return undefined;
  const card = build(doc, software);
  if (!card) return undefined;
  software.after(card);
  return { card, inserted: true };
}

function build(doc: Document, software: HTMLElement): HTMLElement | undefined {
  const card = software.cloneNode(true) as HTMLElement;
  const oldIcon = card.querySelector(":scope > svg");
  const link = card.querySelector<HTMLAnchorElement>("h3 a");
  const body = card.querySelector<HTMLElement>(`:scope > .${ANCHORS.body}`);
  const column = body?.firstElementChild as HTMLElement | null | undefined;
  if (!oldIcon || !link || !body || !column) return undefined;

  card.id = CARD_ID;
  for (const e of [card, ...card.querySelectorAll("[data-ouia-component-id]")])
    e.removeAttribute("data-ouia-component-id");

  const icon = doc.createElementNS(SVG_NS, "svg");
  for (const name of ["xmlns", "width", "height", "viewBox", "aria-hidden"]) {
    const v = oldIcon.getAttribute(name);
    if (v !== null) icon.setAttribute(name, v);
  }
  icon.setAttribute("viewBox", VIEW_BOX);
  icon.setAttribute("aria-hidden", "true");
  // The size class (agm-icon-md), without the warning colour of a Software card with issues.
  const size = [...oldIcon.classList].filter((c) => c.startsWith("agm-icon"));
  icon.setAttribute("class", (size.length ? size : ["agm-icon-md"]).join(" "));
  icon.appendChild(doc.createElementNS(SVG_NS, "path"));
  oldIcon.replaceWith(icon);

  link.setAttribute("href", PAGE_URL);
  const label = link.querySelector(".pf-v6-c-button__text") ?? link;
  label.textContent = _(TITLE);

  // The value box and a description line copied without their content (Agama's Summary).
  const valueBox = column.firstElementChild?.cloneNode(false) as HTMLElement | undefined;
  const lineTemplate = column.querySelector("small")?.cloneNode(false) as HTMLElement | undefined;
  column.replaceChildren();
  const box = valueBox ?? doc.createElement("div");
  const value = doc.createElement("span");
  box.appendChild(value);
  column.appendChild(box);
  const line = lineTemplate ?? doc.createElement("small");
  if (!lineTemplate) line.className = DEFAULT_LINE_CLASS;
  line.classList.remove(BOLD_CLASS);

  parts.set(card, { title: label, icon, value, column, line });
  return card;
}

function setIcon(icon: SVGSVGElement, name: IconName, warning: boolean): void {
  icon.setAttribute("data-icon-name", name);
  icon.firstElementChild!.setAttribute("d", ICONS[name]);
  icon.classList.toggle(WARNING_CLASS, warning);
}

export function renderCard(card: HTMLElement, view: CardView): void {
  const p = parts.get(card);
  if (!p) return;
  setIcon(p.icon, view.warning ? "warning" : "package_2", view.warning);
  const title = _(TITLE);
  if (p.title.textContent !== title) p.title.textContent = title;
  if (p.value.textContent !== view.value) p.value.textContent = view.value;
  p.value.className = view.warning ? BOLD_CLASS : "";
  // Rebuild the lines only when they changed: every DOM change wakes the MutationObserver.
  const current = [...p.column.children].slice(1) as HTMLElement[];
  const same =
    current.length === view.lines.length &&
    current.every(
      (e, i) => e.textContent === view.lines[i]!.text && e.classList.contains(BOLD_CLASS) === !!view.lines[i]!.bold,
    );
  if (same) return;
  for (const e of current) e.remove();
  for (const l of view.lines) {
    const e = p.line.cloneNode(false) as HTMLElement;
    e.classList.toggle(BOLD_CLASS, !!l.bold);
    e.textContent = l.text;
    p.column.appendChild(e);
  }
}
