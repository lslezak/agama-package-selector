// Translation helpers (§8.5, decision D7): English only in v1, but every user-visible string goes
// through _() / n_() so that gettext catalogs can be added later.

export const _ = (text: string): string => text;

export const n_ = (singular: string, plural: string, n: number): string => (n === 1 ? singular : plural);

/** Replaces %s / %d placeholders in order. */
export function format(text: string, ...args: (string | number)[]): string {
  let i = 0;
  // printf-style: %s and %d take the next argument, %% is a literal "%".
  return text.replace(/%([sd%])/g, (_m, c: string) => (c === "%" ? "%" : String(args[i++] ?? "")));
}
