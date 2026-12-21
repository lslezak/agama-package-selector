// The texts of the packages summary and their plurals (§8.9, "Content"; §14).

import { describe, expect, it } from "vitest";
import { format, n_, number } from "../src/i18n.ts";
import { summaryView } from "../src/view.ts";

/** The lines, bold ones in **. */
const texts = (s: Parameters<typeof summaryView>[0]) =>
  summaryView(s).lines.map((l) => (l.bold ? `**${l.text}**` : l.text));

describe("i18n", () => {
  it("uses the English plural rules and formats numbers", () => {
    expect(n_("one", "other", 1)).toBe("one");
    expect(n_("one", "other", 0)).toBe("other");
    expect(n_("one", "other", 2)).toBe("other");
    expect(format("%s of %s", number(1234), "x")).toBe("1,234 of x");
  });
});

describe("summaryView", () => {
  it("shows nothing while loading, and nothing about an empty selection", () => {
    expect(texts({ notFound: 0 })).toEqual([]);
    expect(texts({ selected: [], notFound: 0 })).toEqual([]);
  });

  it("counts the selected packages without naming them", () => {
    expect(texts({ selected: ["htop"], notFound: 0 })).toEqual(["Additional 1 package selected"]);
    expect(texts({ selected: ["a", "b", "c", "d", "e", "f", "g"], notFound: 0 })).toEqual([
      "Additional 7 packages selected",
    ]);
    expect(texts({ selected: new Array(1234).fill("x"), notFound: 0 })).toEqual(["Additional 1,234 packages selected"]);
  });

  it("adds the installation set to the same sentence, in configuring only", () => {
    const base = { selected: ["htop", "vim", "mc"], notFound: 0, daemon: "running" as const };
    expect(texts({ ...base, stage: "configuring", install: { count: 1204, exact: false } })).toEqual([
      "Additional 3 packages selected, in total about 1,204 packages will be installed.",
    ]);
    // Agama's own result (inst.solver_testcase=1) is not "about".
    expect(texts({ ...base, stage: "configuring", install: { count: 873, exact: true } })).toEqual([
      "Additional 3 packages selected, in total 873 packages will be installed.",
    ]);
    expect(texts({ ...base, selected: ["htop"], stage: "configuring", install: { count: 1, exact: true } })).toEqual([
      "Additional 1 package selected, in total 1 package will be installed.",
    ]);
    expect(texts({ ...base, stage: "installing", install: { count: 873, exact: true } })).toEqual([
      "Additional 3 packages selected",
    ]);
  });

  it("shows only the total for an empty selection", () => {
    const base = { selected: [], notFound: 0, daemon: "running" as const, stage: "configuring" as const };
    expect(texts({ ...base, install: { count: 836, exact: false } })).toEqual([
      "In total about 836 packages will be installed.",
    ]);
    expect(texts({ ...base, install: { count: 873, exact: true } })).toEqual([
      "In total 873 packages will be installed.",
    ]);
  });

  it("reports names Agama cannot find, in bold", () => {
    expect(texts({ selected: ["htop", "nope"], notFound: 1 })).toEqual([
      "Additional 2 packages selected",
      "**1 package not found**",
    ]);
  });

  it("reports a missing daemon in configuring only", () => {
    expect(texts({ selected: [], notFound: 0, stage: "configuring", daemon: "missing" })).toEqual([
      "Package data service is not running",
    ]);
    expect(texts({ selected: [], notFound: 0, stage: "finished", daemon: "missing" })).toEqual([]);
  });
});
