// Translation helpers (§8.9, decision D7): English only in v1. Every user-visible string goes
// through _() / n_(), so that catalogs following document.documentElement.lang can be added later.

const plural = new Intl.PluralRules("en");
const number = new Intl.NumberFormat("en");

export const _ = (text: string): string => text;

export const n_ = (singular: string, pluralText: string, n: number): string =>
  plural.select(n) === "one" ? singular : pluralText;

/** Replaces each %s with the next argument; numbers are formatted ("1,234"). */
export function format(text: string, ...args: (string | number)[]): string {
  let i = 0;
  return text.replace(/%s/g, () => {
    const a = args[i++];
    return typeof a === "number" ? number.format(a) : (a ?? "");
  });
}
