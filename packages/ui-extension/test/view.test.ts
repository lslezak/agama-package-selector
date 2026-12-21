// The card's texts and plurals (§8.9, "Content"; §14).

import { describe, expect, it } from "vitest";
import { format, n_, number } from "../src/i18n.ts";
import { cardView } from "../src/view.ts";

const texts = (s: Parameters<typeof cardView>[0]) => {
  const v = cardView(s);
  return [v.value, ...v.lines.map((l) => (l.bold ? `**${l.text}**` : l.text))];
};

describe("i18n", () => {
  it("uses the English plural rules and formats numbers", () => {
    expect(n_("one", "other", 1)).toBe("one");
    expect(n_("one", "other", 0)).toBe("other");
    expect(n_("one", "other", 2)).toBe("other");
    expect(format("%s of %s", number(1234), "x")).toBe("1,234 of x");
  });
});

describe("cardView", () => {
  it("shows a placeholder while loading", () => {
    expect(cardView({ notFound: 0 })).toEqual({ value: "…", lines: [], warning: false });
  });

  it("shows an empty selection", () => {
    expect(texts({ selected: [], notFound: 0 })).toEqual(["No additional packages", "Select individual packages"]);
  });

  it("names up to five packages", () => {
    expect(texts({ selected: ["htop"], notFound: 0 })).toEqual(["1 package selected", "htop"]);
    expect(texts({ selected: ["a", "b", "c", "d", "e"], notFound: 0 })).toEqual([
      "5 packages selected",
      "a, b, c, d, e",
    ]);
    expect(texts({ selected: ["a", "b", "c", "d", "e", "f", "g"], notFound: 0 })).toEqual([
      "7 packages selected",
      "a, b, c, d, e, …",
    ]);
  });

  it("adds the installation set in configuring only", () => {
    const base = { selected: ["htop"], notFound: 0, daemon: "running" as const };
    expect(texts({ ...base, stage: "configuring", install: { count: 873, exact: true } })[2]).toBe(
      "873 packages will be installed",
    );
    expect(texts({ ...base, stage: "configuring", install: { count: 1204, exact: false } })[2]).toBe(
      "About 1,204 packages will be installed",
    );
    expect(texts({ ...base, stage: "configuring", install: { count: 1, exact: true } })[2]).toBe(
      "1 package will be installed",
    );
    expect(texts({ ...base, stage: "installing", install: { count: 873, exact: true } })).toEqual([
      "1 package selected",
      "htop",
    ]);
  });

  it("warns about names Agama cannot find", () => {
    const v = cardView({ selected: ["htop", "nope"], notFound: 1, stage: "configuring" });
    expect(v.warning).toBe(true);
    expect(texts({ selected: ["htop", "nope"], notFound: 1 })).toEqual([
      "2 packages selected",
      "htop, nope",
      "**1 package not found**",
    ]);
  });

  it("reports a missing daemon in configuring only", () => {
    expect(texts({ selected: [], notFound: 0, stage: "configuring", daemon: "missing" })).toContain(
      "Package data service is not running",
    );
    expect(texts({ selected: [], notFound: 0, stage: "finished", daemon: "missing" })).not.toContain(
      "Package data service is not running",
    );
  });
});
