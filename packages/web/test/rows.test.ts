import { describe, expect, it } from "vitest";
import { buildRowModel, buildRowState, RowState } from "../src/model/rows.ts";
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
      kde: { package: "patterns-kde", requires: ["a", "missing"], recommends: ["b"] },
      base: { package: "patterns-base", requires: ["b"], recommends: [] },
    });
    expect([...m.patternRows.get("kde")!]).toEqual([0, 1]);
    expect(m.patternsOfRow.get(1)).toEqual(["kde", "base"]);
    expect(m.patternsOfRow.has(2)).toBe(false);
  });
});

describe("buildRowState", () => {
  it("sets state bits and lists unknown names", () => {
    const { manifest, index } = makeGeneration([{ name: "a" }, { name: "b" }, { name: "c" }]);
    const m = buildRowModel(manifest, index, { kde: { package: "p", requires: ["c"], recommends: [] } });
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
    expect(state[0]).toBe(RowState.SelectedByUser | RowState.ProductOptional);
    expect(state[1]).toBe(RowState.ProductMandatory);
    expect(state[2]).toBe(RowState.InSelectedPattern);
    expect(unavailable).toEqual(["nope"]);
  });
});
