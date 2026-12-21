// Translation helpers of the page (§8.5, §12a). The strings go through _() / n_() / format();
// N_() marks a string that is translated later. The UI language is Agama's (GET /api/system →
// l10n.locale); the catalogs are compiled from po/*.po and loaded on demand, one chunk each.

import { languageTag, pickCatalog, Translator, type Catalog } from "@aps/shared";

export { N_ } from "@aps/shared";

const translator = new Translator();

export const { _, n_, format, number } = translator;

type Loader = () => Promise<{ default: Catalog }>;

/** Catalog name → loader; the build compiles each po/<name>.po into its own chunk. */
let loaders = new Map<string, Loader>(
  Object.entries(import.meta.glob<{ default: Catalog }>("../../../po/*.po")).map(([file, load]) => [
    file.slice(file.lastIndexOf("/") + 1, -".po".length),
    load,
  ]),
);

/** For tests: replaces the available catalogs. */
export function setCatalogLoaders(map: Record<string, Catalog>): void {
  loaders = new Map(Object.entries(map).map(([name, c]) => [name, () => Promise.resolve({ default: c })]));
}

/**
 * Switches to the catalog for an Agama locale ("de_DE.UTF-8"); English when there is none or it
 * cannot be loaded. Returns a key that changes whenever the shown language does.
 */
export async function setLocale(locale: string): Promise<string> {
  const name = pickCatalog(locale, loaders.keys());
  let catalog: Catalog | undefined;
  if (name) {
    try {
      catalog = (await loaders.get(name)!()).default;
    } catch (e) {
      console.warn(`cannot load the translations for ${locale}:`, e);
    }
  }
  const tag = languageTag(locale);
  translator.use(catalog, catalog ? tag : "en-US");
  if (typeof document !== "undefined") document.documentElement.lang = translator.language;
  return `${catalog?.language ?? "en"}:${translator.language}`;
}

/** The BCP 47 tag of the current UI language. */
export const uiLanguage = (): string => translator.language;
