// The translation runtime (§12a, §14): locale → catalog, plurals, placeholders, numbers.

import { describe, expect, it } from "vitest";
import { catalogCandidates, languageTag, pickCatalog, Translator, type Catalog } from "../src/i18n.ts";

const ru: Catalog = {
  language: "ru",
  // Russian: one, few, many (gettext's usual expression).
  plural: (n) =>
    +(n % 10 == 1 && n % 100 != 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 1 : 2),
  messages: {
    Packages: ["Пакеты"],
    "%s package selected": ["Выбран %s пакет", "Выбрано %s пакета", "Выбрано %s пакетов"],
    "%s of %s packages": ["%2$s пакетов, показано %1$s"],
    Empty: [""],
  },
};

describe("locales", () => {
  it("lists the catalogs to try, most specific first", () => {
    expect(catalogCandidates("pt_BR.UTF-8")).toEqual(["pt_BR", "pt"]);
    expect(catalogCandidates("de-DE")).toEqual(["de_DE", "de"]);
    expect(catalogCandidates("ja")).toEqual(["ja"]);
    expect(catalogCandidates("sr_RS@latin")).toEqual(["sr_RS", "sr"]);
    expect(catalogCandidates("")).toEqual([]);
  });

  it("gives the BCP 47 tag", () => {
    expect(languageTag("zh_TW.UTF-8")).toBe("zh-TW");
    expect(languageTag("de")).toBe("de");
    expect(languageTag("C.UTF-8")).toBe("en-US");
    expect(languageTag("")).toBe("en-US");
  });

  it("picks an available catalog", () => {
    const available = ["de", "pt_BR", "zh_CN", "zh_TW"];
    expect(pickCatalog("de_AT.UTF-8", available)).toBe("de");
    expect(pickCatalog("pt_BR.UTF-8", available)).toBe("pt_BR");
    expect(pickCatalog("pt_PT.UTF-8", available)).toBeUndefined();
    expect(pickCatalog("zh_TW.UTF-8", available)).toBe("zh_TW");
    expect(pickCatalog("en_US.UTF-8", available)).toBeUndefined();
  });
});

describe("Translator", () => {
  it("is English without a catalog", () => {
    const t = new Translator();
    expect(t._("Packages")).toBe("Packages");
    expect(t.n_("%s package selected", "%s packages selected", 1)).toBe("%s package selected");
    expect(t.n_("%s package selected", "%s packages selected", 0)).toBe("%s packages selected");
    expect(t.number(1234567)).toBe("1,234,567");
    expect(t.language).toBe("en-US");
  });

  it("translates with the catalog's plural forms and falls back to English", () => {
    const t = new Translator();
    t.use(ru, "ru-RU");
    expect(t._("Packages")).toBe("Пакеты");
    expect(t._("Missing")).toBe("Missing");
    expect(t._("Empty")).toBe("Empty");
    const selected = (n: number) => t.format(t.n_("%s package selected", "%s packages selected", n), n);
    expect([1, 2, 5, 11, 21, 22, 25].map(selected)).toEqual([
      "Выбран 1 пакет",
      "Выбрано 2 пакета",
      "Выбрано 5 пакетов",
      "Выбрано 11 пакетов",
      "Выбран 21 пакет",
      "Выбрано 22 пакета",
      "Выбрано 25 пакетов",
    ]);
    expect(t.n_("one", "other", 3)).toBe("other");
    expect(t.catalogName).toBe("ru");
  });

  it("formats numbers for the UI language", () => {
    const t = new Translator();
    t.use(ru, "de-DE");
    expect(t.number(1234567)).toBe("1.234.567");
    expect(t.number(2.56, { maximumFractionDigits: 1 })).toBe("2,6");
  });

  it("fills placeholders in order or by position", () => {
    const t = new Translator();
    t.use(ru, "ru-RU");
    expect(t.format("%s of %s", "a", "b")).toBe("a of b");
    expect(t.format(t._("%s of %s packages"), "10", "20")).toBe("20 пакетов, показано 10");
    expect(t.format("%d %% (%s)", 5, "x")).toBe("5 % (x)");
    expect(t.format("%s and %s", "only")).toBe("only and ");
    expect(t.format("%s", 1234)).toBe("1234");
  });
});
