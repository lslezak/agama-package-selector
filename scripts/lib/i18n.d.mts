// Types of scripts/lib/i18n.mjs for the TypeScript configs that use it.

export interface ExtractedMessage {
  msgid: string;
  plural?: string;
  refs: string[];
  comments: string[];
}

export const DOMAIN: string;
export function extractMessages(
  files: string[],
  root: string,
): { messages: Map<string, ExtractedMessage>; moduleLevel: string[]; problems: string[] };
export function potText(messages: Map<string, ExtractedMessage>): string;
export function parsePo(text: string): {
  headers: Record<string, string>;
  entries: Map<string, { plural?: string; msgstr: string[] }>;
};
export function pluralFunction(header: string | undefined): { nplurals: number; source: string };
export function catalogSource(poText: string, language: string, only?: Set<string>): string;
export function compileCatalog(
  poText: string,
  language: string,
  only?: Set<string>,
): { language: string; plural: (n: number) => number; messages: Record<string, string[]> };
export function poCatalogPlugin(): {
  name: string;
  enforce: "pre";
  transform(code: string, id: string): { code: string; map: null } | undefined;
};
