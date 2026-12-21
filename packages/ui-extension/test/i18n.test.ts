// The card's language switch (§12a): catalogs on demand, a failed load, overlapping calls.

import { afterEach, describe, expect, it } from "vitest";
import type { Catalog } from "@aps/shared";
import { _, catalogName, setCatalogs, setLocale } from "../src/i18n.ts";

const catalog = (language: string, packages: string): Catalog => ({
  language,
  plural: (n) => +(n != 1),
  messages: { Packages: [packages] },
});

afterEach(async () => {
  setCatalogs(undefined);
  await setLocale("en_US");
});

describe("card language", () => {
  it("loads the catalog of the locale, English without one", async () => {
    setCatalogs({ de: catalog("de", "Pakete"), pt_BR: catalog("pt_BR", "Pacotes") });
    await setLocale("pt_BR.UTF-8");
    expect([catalogName(), _("Packages")]).toEqual(["pt_BR", "Pacotes"]);
    await setLocale("de_AT.UTF-8");
    expect([catalogName(), _("Packages")]).toEqual(["de", "Pakete"]);
    await setLocale("ja_JP.UTF-8");
    expect([catalogName(), _("Packages")]).toEqual([undefined, "Packages"]);
  });

  it("keeps the current language when a catalog cannot be loaded", async () => {
    setCatalogs({ de: catalog("de", "Pakete"), fr: undefined });
    await setLocale("de_DE.UTF-8");
    await setLocale("fr_FR.UTF-8");
    expect([catalogName(), _("Packages")]).toEqual(["de", "Pakete"]);
  });

  it("applies the last of overlapping calls", async () => {
    let release!: (c: Catalog) => void;
    setCatalogs({ de: new Promise<Catalog>((r) => (release = r)), fr: catalog("fr", "Paquets") });
    // A slow German load that finishes after the French one.
    const first = setLocale("de_DE.UTF-8");
    await setLocale("fr_FR.UTF-8");
    release(catalog("de", "Pakete"));
    await first;
    expect([catalogName(), _("Packages")]).toEqual(["fr", "Paquets"]);
  });
});
