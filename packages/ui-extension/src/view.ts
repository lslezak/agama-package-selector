// What the card says (§8.9, "Content"): a pure function of the collected state.

import { _, format, n_, number } from "./i18n.ts";

/** Names shown in the description; the rest is "…". */
export const SHOWN_NAMES = 5;

export interface CardState {
  /** `software.packages` of the config; undefined until it is loaded. */
  selected?: string[];
  /** Software issues of class `selectResolvable`: names Agama cannot find. */
  notFound: number;
  /** Agama's stage; the data files are only read in `configuring` (§6.8). */
  stage?: string;
  /** `status.json` was found ("running") or returned 404 ("missing"). */
  daemon?: "running" | "missing";
  /** Size of the current installation set (§5.7). */
  install?: { count: number; exact: boolean };
}

export interface CardLine {
  text: string;
  bold?: boolean;
}

export interface CardView {
  value: string;
  lines: CardLine[];
  /** Agama's `hasIssues` look: the warning icon and a bold value. */
  warning: boolean;
}

export function cardView(s: CardState): CardView {
  if (!s.selected) return { value: "…", lines: [], warning: false };
  const n = s.selected.length;
  const lines: CardLine[] = [];
  let value: string;
  if (n === 0) {
    value = _("No additional packages");
    lines.push({ text: _("Select individual packages") });
  } else {
    value = format(n_("%s package selected", "%s packages selected", n), number(n));
    const names = s.selected.slice(0, SHOWN_NAMES).join(", ");
    lines.push({ text: n > SHOWN_NAMES ? `${names}, …` : names });
  }
  const warning = s.notFound > 0;
  if (warning) {
    lines.push({
      text: format(n_("%s package not found", "%s packages not found", s.notFound), number(s.notFound)),
      bold: true,
    });
  }
  if (s.stage === "configuring") {
    if (s.daemon === "missing") lines.push({ text: _("Package data service is not running") });
    else if (s.install) {
      const c = s.install.count;
      lines.push({
        text: s.install.exact
          ? format(n_("%s package will be installed", "%s packages will be installed", c), number(c))
          : format(n_("About %s package will be installed", "About %s packages will be installed", c), number(c)),
      });
    }
  }
  return { value, lines, warning };
}

/** Names listed in the Software page section; the rest is "and n more". */
export const SECTION_NAMES = 10;

export interface SoftwareView {
  /** "3 selected", next to the title; empty without a selection. */
  count: string;
  names: string[];
  /** "and 5 more" */
  more: string;
  /** "1 package not found" */
  notFound: string;
}

/** The "Individual packages" section on the Software page (§8.9 item 10). */
export function softwareView(s: CardState): SoftwareView {
  const selected = s.selected ?? [];
  const n = selected.length;
  const rest = n - SECTION_NAMES;
  return {
    count: n ? format(n_("%s selected", "%s selected", n), number(n)) : "",
    names: selected.slice(0, SECTION_NAMES),
    more: rest > 0 ? format(n_("and %s more", "and %s more", rest), number(rest)) : "",
    notFound: s.notFound
      ? format(n_("%s package not found", "%s packages not found", s.notFound), number(s.notFound))
      : "",
  };
}
