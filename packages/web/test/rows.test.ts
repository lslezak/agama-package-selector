import { describe, expect, it } from "vitest";
import type { InstallEstimate } from "@aps/shared";
import {
  buildRowModel,
  buildRowState,
  RowState,
  summarizeInstallSet,
  selectionStatus,
  SelectionStatus,
  type StateInputs,
} from "../src/model/rows.ts";
import { makeGeneration, repo } from "./fixtures.ts";

describe("buildRowModel", () => {
  it("folds variants into one row per name and picks the best variant", () => {
    const { manifest, index } = makeGeneration(
      [
        { name: "vim", edition: "9.0-1", repo: 0 },
        { name: "vim", edition: "9.1-1", repo: 1 },
        { name: "vim", edition: "9.2-1", repo: 2 },
        { name: "htop", edition: "3.0-1", arch: "noarch" },
        { name: "htop", edition: "3.0-1", arch: "x86_64" },
        { name: "htop", edition: "3.0-1", arch: "i586" },
        { name: "zsh" },
      ],
      [repo(0, "oss"), repo(1, "update", 90), repo(2, "home", 99)],
    );
    const m = buildRowModel(manifest, index);
    expect(m.rowCount).toBe(3);
    expect(m.systemArch).toBe("x86_64");
    const best = (name: string) => {
      const v = m.rowBest[m.rowOfName.get(name)!]!;
      return `${index.edition[v]}.${index.archs[index.arch[v]!]}@${index.repo[v]}`;
    };
    // Priority 90 (update) beats a newer edition at priority 99.
    expect(best("vim")).toBe("9.1-1.x86_64@1");
    // Same edition: the system arch beats noarch and i586.
    expect(best("htop")).toBe("3.0-1.x86_64@0");
    expect(m.rowVariantCount[m.rowOfName.get("vim")!]).toBe(3);
  });

  it("picks the highest edition within the same priority", () => {
    const { manifest, index } = makeGeneration(
      [
        { name: "a", edition: "1.10-1", repo: 0 },
        { name: "a", edition: "1.9-1", repo: 1 },
      ],
      [repo(0, "oss"), repo(1, "other")],
    );
    const m = buildRowModel(manifest, index);
    expect(index.edition[m.rowBest[0]!]).toBe("1.10-1");
  });

  it("maps patterns to rows both ways", () => {
    const { manifest, index } = makeGeneration([{ name: "a" }, { name: "b" }, { name: "c" }]);
    const m = buildRowModel(manifest, index, {
      kde: { package: "patterns-kde", visible: true, requires: ["a", "missing"], recommends: ["b"] },
      base: { package: "patterns-base", visible: true, requires: ["b"], recommends: [] },
    });
    expect([...m.patternRows.get("kde")!]).toEqual([0, 1]);
    expect(m.patternsOfRow.get(1)).toEqual(["kde", "base"]);
    expect(m.patternsOfRow.has(2)).toBe(false);
  });
});

describe("buildRowState", () => {
  it("sets state bits and lists unknown names", () => {
    const { manifest, index } = makeGeneration([{ name: "a" }, { name: "b" }, { name: "c" }]);
    const m = buildRowModel(manifest, index, { kde: { package: "p", visible: true, requires: ["c"], recommends: [] } });
    const { state, unavailable } = buildRowState(m, {
      selected: ["a", "nope"],
      product: {
        id: "TW",
        mandatoryPackages: ["b"],
        optionalPackages: ["a"],
        mandatoryPatterns: [],
        optionalPatterns: [],
      },
      selectedPatterns: ["kde", "unknown"],
    });
    expect(state[0]).toBe(RowState.SelectedByUser | RowState.ProductOptional | RowState.Automatic);
    expect(state[1]).toBe(RowState.ProductMandatory | RowState.Automatic);
    expect(state[2]).toBe(RowState.InSelectedPattern | RowState.Automatic);
    expect(unavailable).toEqual(["nope"]);
  });
});

describe("installation set", () => {
  const { manifest, index } = makeGeneration(
    [
      { name: "a", installSize: 1000 },
      { name: "b", installSize: 3000, edition: "2.0-1", repo: 1 },
      { name: "b", installSize: 5000, edition: "1.0-1", repo: 0 },
    ],
    [repo(0, "oss"), repo(1, "update", 90)],
  );
  const m = buildRowModel(manifest, index, {});
  const estimate = (over: Partial<InstallEstimate>): InstallEstimate => ({
    formatVersion: 1,
    id: "e1",
    source: "agama-testcase",
    generation: "g1",
    computedAt: "now",
    durationMs: 1,
    result: "ok",
    packages: [
      { name: "a", edition: "1.0-1", arch: "x86_64", repo: "oss" },
      // Not the best variant: Agama chose the one from oss.
      { name: "b", edition: "1.0-1", arch: "x86_64", repo: "oss" },
      { name: "gone", edition: "1-1", arch: "noarch", repo: "oss" },
    ],
    patterns: [],
    products: [],
    ...over,
  });

  it("marks the rows of the set", () => {
    const { state } = buildRowState(m, { selected: [], selectedPatterns: [], installSet: ["a", "gone"] });
    expect(state[0]).toBe(RowState.WillInstall | RowState.Automatic);
    expect(state[1]).toBe(0);
  });

  it("tells the user's packages from the automatic ones", () => {
    const { None, Auto, User } = SelectionStatus;
    const product = {
      id: "TW",
      mandatoryPackages: ["b"],
      optionalPackages: [],
      mandatoryPatterns: [],
      optionalPatterns: [],
    };
    const statuses = (inputs: Partial<StateInputs>) =>
      [...buildRowState(m, { selected: [], selectedPatterns: [], ...inputs }).state].map(selectionStatus);
    expect(statuses({})).toEqual([None, None]);
    expect(statuses({ selected: ["a"], installSet: ["a", "b"] })).toEqual([User, Auto]);
    // The set decides; without one, the product and the patterns.
    expect(statuses({ product, installSet: ["a"] })).toEqual([Auto, None]);
    expect(statuses({ product })).toEqual([None, Auto]);
    // The set still contains the user's own packages: removed ones are not automatic because of it.
    const draft = { add: [], remove: ["a", "b"] };
    expect(statuses({ selected: ["a", "b"], product, draft, installSet: ["a", "b"] })).toEqual([None, Auto]);
    expect(statuses({ draft: { add: ["a"], remove: [] }, installSet: ["a"] })).toEqual([User, None]);
  });

  it("sums the sizes of the chosen variants (exact mode)", () => {
    expect(summarizeInstallSet(m, estimate({}))).toEqual({
      count: 3,
      installSize: 6000,
      downloadSize: Math.round(1000 / 3) + Math.round(5000 / 3),
      missing: 1,
    });
  });

  it("uses zypper's totals when it reported them", () => {
    const s = summarizeInstallSet(m, estimate({ source: "zypper-dry-run", installedSize: 42, downloadSize: 7 }));
    expect(s).toMatchObject({ installSize: 42, downloadSize: 7 });
  });
});
