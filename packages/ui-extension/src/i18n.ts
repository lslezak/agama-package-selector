// Translation helpers of the UI extension (§8.9, §12a): the same runtime as the page. The language is
// Agama's UI language (GET /api/system → l10n.locale); the catalog for it is a small module next
// to the script, imported on demand, so English needs no request at all.

import { languageTag, pickCatalog, Translator, type Catalog } from "@aps/shared";
import { CATALOG_FILES } from "./catalogs.ts";

export { N_ } from "@aps/shared";

/** Where the build puts the catalog modules (web_ui/packages/ui-extension/). */
export const CATALOG_DIR = "/packages/ui-extension/";

const translator = new Translator();

export const { _, n_, format, number } = translator;

type Loader = (name: string) => Promise<Catalog>;

const importCatalog: Loader = async (name) =>
  ((await import(/* @vite-ignore */ CATALOG_DIR + CATALOG_FILES[name]!)) as { default: Catalog }).default;

let available = (): string[] => Object.keys(CATALOG_FILES);
let load: Loader = importCatalog;
let request = 0;

/**
 * For tests: replaces the available catalogs (undefined: the built-in ones). A pending promise
 * is a slow load, undefined a load that fails.
 */
export function setCatalogs(catalogs: Record<string, Catalog | Promise<Catalog> | undefined> | undefined): void {
  available = catalogs ? () => Object.keys(catalogs) : () => Object.keys(CATALOG_FILES);
  load = catalogs
    ? async (name) => (await catalogs[name]) ?? Promise.reject(new Error(`no catalog ${name}`))
    : importCatalog;
}

/**
 * Switches to the catalog for an Agama locale ("de_DE.UTF-8"); English when there is none. When
 * the catalog cannot be loaded, the current language stays (like a failed request, §8.9). Of
 * overlapping calls, the last one wins.
 */
export async function setLocale(locale: string): Promise<void> {
  const id = ++request;
  const name = pickCatalog(locale, available());
  let catalog: Catalog | undefined;
  if (name) {
    try {
      catalog = await load(name);
    } catch {
      return;
    }
  }
  if (id === request) translator.use(catalog, catalog ? languageTag(locale) : "en-US");
}

/** The current catalog's name ("de"), or undefined for English. */
export const catalogName = (): string | undefined => translator.catalogName;
