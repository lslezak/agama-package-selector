// Translation runtime shared by the page and the summary card (SPECIFICATION.md §12a).
//
// Catalogs are compiled from gettext PO files (po/<name>.po, scripts/lib/i18n.mjs). The UI
// language is Agama's: GET /api/system → l10n.locale (for example "pt_BR.UTF-8").

export interface Catalog {
  /** Catalog name, the PO file's base name: "de", "pt_BR". */
  language: string;
  /** Index into a plural entry's translations (the PO file's Plural-Forms). */
  plural: (n: number) => number;
  /** msgid → [msgstr] or, for plurals, [msgstr[0], msgstr[1], …]. */
  messages: Record<string, string[]>;
}

/**
 * Catalog names to try for an Agama locale or a language tag, most specific first:
 * "pt_BR.UTF-8" → ["pt_BR", "pt"], "de-DE" → ["de_DE", "de"].
 */
export function catalogCandidates(locale: string): string[] {
  const [base = ""] = locale.split(/[.@]/);
  const [language, territory] = base.split(/[-_]/);
  if (!language) return [];
  const lang = language.toLowerCase();
  return territory ? [`${lang}_${territory.toUpperCase()}`, lang] : [lang];
}

/** The BCP 47 tag for Intl and <html lang>: "pt_BR.UTF-8" → "pt-BR"; "C" or "" → "en-US". */
export function languageTag(locale: string): string {
  const [base = ""] = locale.split(/[.@]/);
  const [language, territory] = base.split(/[-_]/);
  if (!language || language === "C" || language === "POSIX") return "en-US";
  return territory ? `${language.toLowerCase()}-${territory.toUpperCase()}` : language.toLowerCase();
}

/** Picks the first available catalog for a locale; undefined means English. */
export function pickCatalog(locale: string, available: Iterable<string>): string | undefined {
  const names = new Set(available);
  return catalogCandidates(locale).find((c) => names.has(c));
}

const englishPlural = (n: number) => (n === 1 ? 0 : 1);

/** printf-style placeholders: %s, %d, positional %1$s / %2$d, and %% for a literal "%". */
const PLACEHOLDER = /%(?:(\d+)\$)?([sd%])/g;

export class Translator {
  private catalog: Catalog | undefined;
  private tag = "en-US";
  private numbers = new Intl.NumberFormat("en-US");

  /** Sets the catalog (undefined: English) and the language tag used for numbers. */
  use(catalog: Catalog | undefined, tag: string): void {
    this.catalog = catalog;
    this.tag = tag;
    try {
      this.numbers = new Intl.NumberFormat(tag);
    } catch {
      this.numbers = new Intl.NumberFormat("en-US");
    }
  }

  /** The BCP 47 tag of the UI language. */
  get language(): string {
    return this.tag;
  }

  /** The loaded catalog's name, or undefined for English. */
  get catalogName(): string | undefined {
    return this.catalog?.language;
  }

  readonly _ = (text: string): string => this.catalog?.messages[text]?.[0] || text;

  readonly n_ = (singular: string, plural: string, n: number): string => {
    const forms = this.catalog?.messages[singular];
    if (forms?.length) {
      const form = forms[this.catalog!.plural(n)];
      if (form) return form;
    }
    return englishPlural(n) === 0 ? singular : plural;
  };

  /** Formats a number for the UI language: 1,234 or 1.234. */
  readonly number = (n: number, options?: Intl.NumberFormatOptions): string =>
    options ? new Intl.NumberFormat(this.tag, options).format(n) : this.numbers.format(n);

  /**
   * Replaces the placeholders with the arguments: %s and %d take the next one, %1$s the first
   * (translations may reorder them). Arguments are inserted as they are: format numbers with
   * number() first.
   */
  readonly format = (text: string, ...args: (string | number)[]): string => {
    let next = 0;
    return text.replace(PLACEHOLDER, (_m, pos: string | undefined, kind: string) => {
      if (kind === "%") return "%";
      const a = args[pos ? Number(pos) - 1 : next++];
      return a === undefined ? "" : String(a);
    });
  };
}

/** Marks a string for extraction without translating it (translate it later with _()). */
export const N_ = (text: string): string => text;
