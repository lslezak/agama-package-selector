// The overview grid as Agama renders it (test/fixtures/overview.html, captured on the VM).

import { readFileSync } from "node:fs";
import path from "node:path";

export const OVERVIEW_HTML = readFileSync(path.join(import.meta.dirname, "fixtures/overview.html"), "utf8");
export const SOFTWARE_HTML = readFileSync(path.join(import.meta.dirname, "fixtures/software.html"), "utf8");

/** Replaces the document body with the overview grid; returns the grid. */
export function showOverview(doc: Document = document): HTMLElement {
  history.replaceState(null, "", "/#/overview");
  doc.body.innerHTML = `<div id="root"><main>${OVERVIEW_HTML}</main></div>`;
  return doc.querySelector<HTMLElement>(".installation-settings-summary")!;
}

/** The cards' title texts, in order. */
export const titles = (doc: Document = document) =>
  [...doc.querySelectorAll(".installation-settings-summary > .agm-summary h3")].map((h) => h.textContent!.trim());

/** Replaces the document body with Agama's Software page (#/software); returns its grid. */
export function showSoftwarePage(doc: Document = document): HTMLElement {
  history.replaceState(null, "", "/#/software");
  doc.body.innerHTML = `<div id="root">${SOFTWARE_HTML}</div>`;
  return doc.querySelector<HTMLElement>("main .pf-v6-l-grid")!;
}
