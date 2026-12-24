// Translations, build side (§12a, §14): extraction, the template, PO parsing, plural
// expressions, and the catalogs of the page (Vite) and the card (modules next to its script).

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";
import { Translator } from "@aps/shared";
import { compileCatalog, extractMessages, parsePo, pluralFunction, poCatalogPlugin, potText } from "../lib/i18n.mjs";
// @ts-expect-error: plain JavaScript build script
import { generate, POT_FILE } from "../i18n.mjs";
// @ts-expect-error: plain JavaScript build script
import { cardCatalogs, cardCatalogsPlugin } from "../../packages/ui-extension/catalogs-plugin.mjs";

const repo = path.resolve(import.meta.dirname, "../..");
const DE = readFileSync(path.join(import.meta.dirname, "fixtures/de.po"), "utf8");
const tmp = mkdtempSync(path.join(tmpdir(), "aps-i18n-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function source(name: string, text: string): string {
  const file = path.join(tmp, name);
  writeFileSync(file, text);
  return file;
}

describe("the template", () => {
  it("is up to date (run npm run i18n)", () => {
    const { pot, problems } = generate();
    expect(problems).toEqual([]);
    expect(readFileSync(POT_FILE, "utf8")).toBe(pot);
  });
});

describe("the translations", () => {
  const files = readdirSync(path.join(repo, "po")).filter((f) => f.endsWith(".po"));
  // "%1$s" and "%s" take the same kind of argument; a positional one may move.
  const placeholders = (s: string) => (s.match(/%(\d+\$)?[sd]/g) ?? []).map((p) => p.replace(/\d+\$/, "")).sort();

  it("exist for the languages of Agama's menu", () => {
    // sources/agama/web/src/languages.json, without English; fi came after 2026-12-07.
    const agama = "ca de es fi fr id it ja ka pt_BR ru sv uk zh_CN zh_TW".split(" ");
    expect(files.map((f) => path.basename(f, ".po")).sort()).toEqual(agama);
  });

  it.each(files)("%s has the right plural forms and placeholders", (file) => {
    const { headers, entries } = parsePo(readFileSync(path.join(repo, "po", file), "utf8"));
    const { nplurals } = pluralFunction(headers["plural-forms"]);
    expect(headers["language"]).toBe(path.basename(file, ".po"));
    for (const [msgid, { plural, msgstr }] of entries) {
      expect(msgstr, msgid).toHaveLength(plural === undefined ? 1 : nplurals);
      for (const s of msgstr) expect(placeholders(s), msgid).toEqual(placeholders(msgid));
    }
  });
});

describe("extractMessages", () => {
  it("finds _(), n_() and N_() with translator comments, and file references", () => {
    const a = source(
      "a.tsx",
      `function f(n: number) {
        // TRANSLATORS: the page title
        const t = _("Title");
        return [t, n_("%d file", "%d files", n), <b>{_("Bold")}</b>];
      }
      const LABEL = N_("Later");
      function g() { return _("Title") + _(LABEL); }`,
    );
    const { messages, moduleLevel, problems } = extractMessages([a], tmp);
    expect([...messages.keys()].sort()).toEqual(["%d file", "Bold", "Later", "Title"]);
    expect(messages.get("%d file")).toMatchObject({ plural: "%d files", refs: ["a.tsx"] });
    expect(messages.get("Title")!.comments).toEqual(["TRANSLATORS: the page title"]);
    expect(moduleLevel).toEqual([]);
    expect(problems).toEqual([]);
    const pot = potText(messages);
    expect(pot).toContain('#. TRANSLATORS: the page title\n#: a.tsx\nmsgid "Title"');
    expect(pot).toContain('#, c-format\nmsgid "%d file"\nmsgid_plural "%d files"\nmsgstr[0] ""\nmsgstr[1] ""');
  });

  it("reports texts translated at module level and calls it cannot read", () => {
    const b = source(
      "b.ts",
      `const A = _("Too early");
       export const OPTIONS = [{ label: _("Also too early") }];
       class C { field = _("Per instance"); static s = _("Static"); }
       function f(x: string) { return [_(x), n_(x, "y", 1), _("x", "y")]; }`,
    );
    const { moduleLevel, problems } = extractMessages([b], tmp);
    expect(moduleLevel).toEqual(['b.ts:1: _("Too early")', 'b.ts:2: _("Also too early")', 'b.ts:3: _("Static")']);
    expect(problems).toEqual(["b.ts:4: n_() needs string literals", "b.ts:4: _() takes 1 argument(s)"]);
  });
});

describe("parsePo", () => {
  it("reads translations, plurals, multi-line strings and escapes, and skips the rest", () => {
    const { headers, entries } = parsePo(DE);
    expect(headers["plural-forms"]).toBe("nplurals=2; plural=(n != 1);");
    expect(entries.get("Back to installer")!.msgstr).toEqual(["Zurück zum Installer"]);
    expect(entries.get("No additional packages")!.msgstr).toEqual(["Keine zusätzlichen Pakete"]);
    expect(entries.get("%s package selected")).toEqual({
      plural: "%s packages selected",
      msgstr: ["%s Paket ausgewählt", "%s Pakete ausgewählt"],
    });
    expect(entries.get('Quotes "and"\nnew lines')!.msgstr).toEqual(["Anführungszeichen „und“\nZeilen"]);
    // Fuzzy, untranslated and obsolete entries stay English.
    expect(entries.has("Name")).toBe(false);
    expect(entries.has("Size")).toBe(false);
    expect(entries.has("Old message")).toBe(false);
  });
});

describe("pluralFunction", () => {
  const index = (header: string) => {
    const fn = new Function(`return ${pluralFunction(header).source}`)() as (n: number) => number;
    return [0, 1, 2, 5, 11, 21, 22, 101].map(fn);
  };

  it("compiles gettext plural expressions", () => {
    expect(index("nplurals=2; plural=(n != 1);")).toEqual([1, 0, 1, 1, 1, 1, 1, 1]);
    expect(index("nplurals=2; plural=(n > 1);")).toEqual([0, 0, 1, 1, 1, 1, 1, 1]);
    expect(index("nplurals=1; plural=0;")).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(
      index("nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2);"),
    ).toEqual([2, 0, 1, 2, 2, 0, 1, 0]);
    expect(pluralFunction(undefined).nplurals).toBe(2);
  });

  it("rejects anything but the C operators gettext allows, and invalid indexes", () => {
    expect(() => pluralFunction("nplurals=2; plural=alert(1);")).toThrow(/unsupported/);
    expect(() => pluralFunction("nplurals=2; plural=n;")).toThrow(/gives 2 for 2/);
  });
});

describe("catalogs", () => {
  it("compile into the runtime's format", () => {
    const t = new Translator();
    t.use(compileCatalog(DE, "de"), "de-DE");
    expect(t._("Package selection")).toBe("Paketauswahl");
    expect(t.format(t._("Showing %s of %s packages"), t.number(4999), t.number(5000))).toBe(
      "4.999 von 5.000 Paketen werden angezeigt",
    );
    expect(t.format(t.n_("%s package selected", "%s packages selected", 2), 2)).toBe("2 Pakete ausgewählt");
    expect(t._("Name")).toBe("Name");
  });

  it("are Vite modules for the page", async () => {
    const plugin = poCatalogPlugin();
    expect(plugin.transform("x", "/a/b.ts")).toBeUndefined();
    const out = plugin.transform(DE, "/repo/po/de.po?import");
    const url = `data:text/javascript,${encodeURIComponent(out!.code)}`;
    const catalog = (await import(/* @vite-ignore */ url)).default;
    expect(catalog.language).toBe("de");
    expect(catalog.messages["Back to installer"]).toEqual(["Zurück zum Installer"]);
    expect(catalog.plural(1)).toBe(0);
  });

  it("are modules next to the extension script, with its own strings only", async () => {
    const poDir = path.join(tmp, "po");
    rmSync(poDir, { recursive: true, force: true });
    const { mkdirSync } = await import("node:fs");
    mkdirSync(poDir);
    writeFileSync(path.join(poDir, "de.po"), DE);
    const catalogs = cardCatalogs(poDir);
    expect([...catalogs.keys()]).toEqual(["de"]);
    const { file, source } = catalogs.get("de")!;
    // The content hash in the name keeps browsers from using an old catalog after an update.
    expect(file).toMatch(/^de-[0-9a-f]{8}\.js$/);
    const catalog = (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`)).default;
    expect(catalog.messages["Additional %s package selected"]).toEqual([
      "%s zusätzliches Paket ausgewählt",
      "%s zusätzliche Pakete ausgewählt",
    ]);
    expect(catalog.messages["In total about %s package will be installed."]).toHaveLength(2);
    // Strings of the page are left out.
    expect(catalog.messages["Back to installer"]).toBeUndefined();

    // The script itself only carries the name → file map.
    const r = await build({
      entryPoints: [path.join(repo, "packages/ui-extension/src/catalogs.ts")],
      bundle: true,
      write: false,
      format: "esm",
      plugins: [cardCatalogsPlugin(catalogs)],
      logLevel: "silent",
    });
    const url = `data:text/javascript,${encodeURIComponent(r.outputFiles[0]!.text)}`;
    expect((await import(/* @vite-ignore */ url)).CATALOG_FILES).toEqual({ de: file });
  });
});
