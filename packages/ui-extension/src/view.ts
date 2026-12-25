// What the extension shows (§8.9, "Content"): pure functions of the collected state.

import { _, format, n_, number } from "./i18n.ts";

export interface PackagesState {
  /** `software.packages` of the config; undefined until it is loaded. */
  selected?: string[];
  /** Software issues of class `selectResolvable`: names Agama cannot find. */
  notFound: number;
  /** Agama's stage; the data files are only read in `configuring` (§6.8). */
  stage?: string;
  /** `status.json` was found ("running") or could not be loaded ("missing"). */
  daemon?: "running" | "missing";
  /** Size of the current installation set (§5.7). */
  install?: { count: number; exact: boolean };
}

export interface SummaryLine {
  text: string;
  bold?: boolean;
}

/**
 * The packages summary in the overview's Software card: plain lines, the number of selected
 * packages first. The package selector is reached from the Software page section.
 */
export interface SummaryView {
  lines: SummaryLine[];
}

export function summaryView(s: PackagesState): SummaryView {
  if (!s.selected) return { lines: [] };
  const n = s.selected.length;
  const lines: SummaryLine[] = [];
  // The installation set: only while configuring, from the daemon (§6.4).
  const install = s.stage === "configuring" && s.daemon !== "missing" ? s.install : undefined;
  const selected =
    n > 0 ? format(n_("Additional %s package selected", "Additional %s packages selected", n), number(n)) : "";
  if (install) {
    const c = install.count;
    if (selected) {
      // TRANSLATORS: the end of "Additional 3 packages selected, in total 873 packages will be installed."
      const exact = n_("in total %s package will be installed.", "in total %s packages will be installed.", c);
      // TRANSLATORS: the end of "Additional 3 packages selected, in total about 873 packages will be installed."
      const about = n_(
        "in total about %s package will be installed.",
        "in total about %s packages will be installed.",
        c,
      );
      const total = install.exact ? exact : about;
      // TRANSLATORS: joins "Additional 3 packages selected" and "in total 873 packages will be installed." into one sentence
      lines.push({ text: format(_("%s, %s"), selected, format(total, number(c))) });
    } else {
      const total = install.exact
        ? n_("In total %s package will be installed.", "In total %s packages will be installed.", c)
        : n_("In total about %s package will be installed.", "In total about %s packages will be installed.", c);
      lines.push({ text: format(total, number(c)) });
    }
  } else if (selected) {
    lines.push({ text: selected });
  }
  if (s.notFound > 0) {
    lines.push({
      text: format(n_("%s package not found", "%s packages not found", s.notFound), number(s.notFound)),
      bold: true,
    });
  }
  if (s.stage === "configuring" && s.daemon === "missing")
    lines.push({ text: _("Package data service is not running") });
  return { lines };
}

/** Names listed in the Software page section; the rest is "…and n more". */
export const SECTION_NAMES = 10;

export interface SoftwareView {
  /** "3 selected", next to the title; empty without a selection. */
  count: string;
  names: string[];
  /** "…and 5 more" */
  more: string;
  /** "1 package not found" */
  notFound: string;
}

/** The "Additional packages" section on the Software page (§8.9 item 10). */
export function softwareView(s: PackagesState): SoftwareView {
  const selected = s.selected ?? [];
  const n = selected.length;
  const rest = n - SECTION_NAMES;
  return {
    count: n ? format(n_("%s selected", "%s selected", n), number(n)) : "",
    names: selected.slice(0, SECTION_NAMES),
    more: rest > 0 ? format(n_("…and %s more", "…and %s more", rest), number(rest)) : "",
    notFound: s.notFound
      ? format(n_("%s package not found", "%s packages not found", s.notFound), number(s.notFound))
      : "",
  };
}
