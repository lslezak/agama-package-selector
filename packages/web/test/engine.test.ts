import { describe, expect, it } from "vitest";
import { PackageFlag, type ProductInfo } from "@aps/shared";
import { buildRowModel, buildRowState } from "../src/model/rows.ts";
import { buildSearchData } from "../src/search/data.ts";
import { parseQuery, SearchEngine, type SearchQuery } from "../src/search/engine.ts";
import { makeGeneration, repo, type Pkg } from "./fixtures.ts";

const PKGS: Pkg[] = [
  { name: "htop", summary: "An interactive process viewer", installSize: 600_000 },
  { name: "htop-debuginfo", summary: "Debug information for package htop" },
  { name: "btop", summary: "Usage and stats for processor, memory, disks, network and processes" },
  { name: "atop", summary: "Monitor for system resources and process activity", installSize: 900_000, repo: 1 },
  { name: "htop-lang", summary: "Translations for htop" },
  { name: "libfoo1", summary: "Foo library" },
  { name: "libfoo-devel", summary: "Development files for foo" },
  { name: "libfoo1-32bit", summary: "Foo library", arch: "i586" },
  { name: "python3-numpy", summary: "NumPy array processing for numbers" },
  { name: "vim", summary: "Vi IMproved", repo: 1 },
  { name: "vim", summary: "Vi IMproved", repo: 0, edition: "0.9-1" },
];

function setup(pkgs = PKGS) {
  const { manifest, index } = makeGeneration(pkgs, [repo(0, "oss"), repo(1, "update", 90)]);
  const model = buildRowModel(manifest, index, {
    console: { package: "patterns-console", visible: true, requires: ["htop"], recommends: ["vim"] },
  });
  const engine = new SearchEngine(buildSearchData(model));
  const q = (query: Partial<SearchQuery>) => {
    const r = engine.query({ text: "", status: [], repos: [], labels: [], sort: "relevance", ...query });
    return [...r.rows].map((row) => model.index.name[model.rowFirst[row]!]!);
  };
  return { model, engine, q, index };
}

describe("parseQuery", () => {
  it("parses plain, name:, exact and glob tokens", () => {
    expect(parseQuery(`HTop name:lib "vim" lib*-devel`)).toMatchObject([
      { kind: "plain", text: "htop" },
      { kind: "name", text: "lib" },
      { kind: "exact", text: "vim" },
      { kind: "glob", text: "lib*-devel" },
    ]);
    expect(parseQuery("  ")).toEqual([]);
    expect(parseQuery(`"unterminated`)).toMatchObject([{ kind: "exact", text: "unterminated" }]);
  });
});

describe("SearchEngine", () => {
  it("ranks exact name, prefix, substring, then summary matches", () => {
    const { q } = setup();
    expect(q({ text: "htop" })).toEqual(["htop", "htop-debuginfo", "htop-lang"]);
    // "top": prefix none; substring atop, btop, htop…; summary none.
    expect(q({ text: "top" })).toEqual(["atop", "btop", "htop", "htop-debuginfo", "htop-lang"]);
    // "process": summary only, sorted by name.
    expect(q({ text: "process" })).toEqual(["atop", "btop", "htop", "python3-numpy"]);
  });

  it("ANDs tokens and keeps the best rank of any token", () => {
    const { q } = setup();
    expect(q({ text: "numpy processing" })).toEqual(["python3-numpy"]);
    expect(q({ text: "htop debug" })).toEqual(["htop-debuginfo"]);
    expect(q({ text: "vim process" })).toEqual([]);
  });

  it("restricts name: tokens to the name and supports exact and glob tokens", () => {
    const { q } = setup();
    expect(q({ text: "name:process" })).toEqual([]);
    expect(q({ text: `"htop"` })).toEqual(["htop"]);
    expect(q({ text: "lib*-devel" })).toEqual(["libfoo-devel"]);
    expect(q({ text: "?top" })).toEqual(["atop", "btop", "htop"]);
  });

  it("filters by the labels of the package kinds", () => {
    const { q } = setup();
    expect(q({ labels: ["debug"] })).toEqual(["htop-debuginfo"]);
    expect(q({ labels: ["development", "multilib"] })).toEqual(["libfoo-devel", "libfoo1-32bit"]);
    expect(q({ labels: ["development"], text: "htop" })).toEqual([]);
    expect(q({ labels: ["application"] })).toEqual([]);
  });

  it("filters by repository (any variant), architecture and pattern", () => {
    const { q } = setup();
    expect(q({ repos: [1] })).toEqual(["atop", "vim"]);
    expect(q({ pattern: "console" })).toEqual(["htop", "vim"]);
    expect(q({ pattern: "nope" })).toEqual([]);
  });

  it("filters by status bits", () => {
    const { model, engine, q } = setup();
    const { state } = buildRowState(model, {
      selected: ["vim"],
      product: {
        id: "TW",
        mandatoryPackages: ["btop"],
        optionalPackages: [],
        mandatoryPatterns: [],
        optionalPatterns: [],
      },
      selectedPatterns: ["console"],
      installSet: ["vim", "libfoo1"],
    });
    engine.setState(state);
    expect(q({ status: ["selected"] })).toEqual(["vim"]);
    expect(q({ status: ["auto"] })).toEqual(["libfoo1"]);
    // The whole installation set.
    expect(q({ status: ["selected", "auto"] })).toEqual(["libfoo1", "vim"]);
    expect(q({ status: ["product"] })).toEqual(["btop"]);
    expect(q({ status: ["pending"] })).toEqual([]);
    expect(q({ status: ["selected", "product"] })).toEqual(["btop", "vim"]);

    // The draft counts: atop is added and vim, which nothing else needs, is removed.
    engine.setState(
      buildRowState(model, {
        selected: ["vim"],
        selectedPatterns: [],
        installSet: ["vim", "libfoo1"],
        draft: { add: ["atop"], remove: ["vim"] },
      }).state,
    );
    expect(q({ status: ["selected"] })).toEqual(["atop"]);
    expect(q({ status: ["auto"] })).toEqual(["libfoo1"]);
    expect(q({ status: ["pending"] })).toEqual(["atop", "vim"]);
  });

  it("shows the pattern package in the pattern filter", () => {
    const { q } = setup([...PKGS, { name: "patterns-console", summary: "Console tools" }]);
    expect(q({ pattern: "console" })).toEqual(["htop", "patterns-console", "vim"]);
    expect(q({ pattern: "console", text: "vi" })).toEqual(["vim", "htop"]);
  });

  it("sorts by name and size", () => {
    const { q } = setup();
    expect(q({ text: "top", sort: "name-asc" })).toEqual(["atop", "btop", "htop", "htop-debuginfo", "htop-lang"]);
    expect(q({ text: "top", sort: "name-desc" })).toEqual(["htop-lang", "htop-debuginfo", "htop", "btop", "atop"]);
    expect(q({ text: "process", sort: "relevance" })).toEqual(["atop", "btop", "htop", "python3-numpy"]);
    expect(q({ text: "top", sort: "size-desc" }).slice(0, 2)).toEqual(["atop", "htop"]);
    expect(q({ text: "top", sort: "size-asc" }).slice(-2)).toEqual(["htop", "atop"]);
  });

  it("sorts by the labels of the package kinds after those of the selection", () => {
    const flags = {
      openSUSE: PackageFlag.Product,
      kde: PackageFlag.Pattern,
      game: PackageFlag.Application,
      firmware: PackageFlag.Hardware,
      fonts: PackageFlag.Localization,
      "foo-devel": PackageFlag.Devel,
      "foo-debuginfo": PackageFlag.Debug,
      "foo-doc": PackageFlag.Documentation,
      "foo-32bit": PackageFlag.Multilib,
    };
    const { q, engine, model } = setup([
      { name: "a" },
      { name: "htop" },
      { name: "vim" },
      ...Object.entries(flags).map(([name, f]) => ({ name, flags: f })),
    ]);
    // Selected and automatically installed packages have no label.
    const inputs = {
      selected: ["a"],
      selectedPatterns: [],
      installSet: ["a", "vim"],
      product: {
        id: "test",
        mandatoryPackages: ["vim"],
        optionalPackages: [],
        mandatoryPatterns: [],
        optionalPatterns: [],
      } satisfies ProductInfo,
    };
    engine.setState(buildRowState(model, { ...inputs, draft: { add: ["fonts"], remove: [] } }).state);
    const sorted = [
      "fonts",
      "vim",
      "openSUSE",
      "kde",
      "game",
      "firmware",
      "foo-devel",
      "foo-debuginfo",
      "foo-doc",
      "foo-32bit",
      "a",
      "htop",
    ];
    expect(q({ sort: "labels-desc" })).toEqual(sorted);
    // A pending change counts more than the kind of a package.
    engine.setState(buildRowState(model, { ...inputs, draft: { add: ["foo-32bit"], remove: [] } }).state);
    expect(q({ sort: "labels-desc", labels: ["product", "multilib"] })).toEqual(["foo-32bit", "openSUSE"]);
  });

  it("sorts by selection and labels, and pending changes do not move rows", () => {
    const { q, engine, model } = setup();
    const set = (selected: string[], add: string[] = [], installSet: string[] = []) =>
      engine.setState(
        buildRowState(model, { selected, draft: { add, remove: [] }, selectedPatterns: ["console"], installSet }).state,
      );
    set(["libfoo1", "vim"], ["python3-numpy"], ["atop", "vim"]);
    const query = { sort: "selected-desc" } as const;
    expect(q(query).slice(0, 4)).toEqual(["libfoo1", "python3-numpy", "vim", "atop"]);
    expect(q({ ...query, sort: "selected-asc" }).slice(-3)).toEqual(["libfoo1", "python3-numpy", "vim"]);
    // Pending add; pattern (twice); development. Selected and installed packages have no label.
    const labels = ["python3-numpy", "htop", "vim", "libfoo-devel"];
    expect(q({ ...query, sort: "labels-desc" }).slice(0, 4)).toEqual(labels);

    // Only the draft changes: the order stays, until the query or the applied state changes.
    set(["libfoo1", "vim"], ["btop"], ["atop", "vim"]);
    expect(q({ ...query, sort: "labels-desc" }).slice(0, 4)).toEqual(labels);
    expect(q(query).slice(0, 3)).toEqual(["btop", "libfoo1", "vim"]);
    set(["btop", "libfoo1", "vim"], ["atop"]);
    expect(q(query).slice(0, 4)).toEqual(["atop", "btop", "libfoo1", "vim"]);
    // Selected by the user, then installed automatically, then the others.
    set(["libfoo1"], [], ["libfoo1", "vim"]);
    expect(q(query).slice(0, 3)).toEqual(["libfoo1", "vim", "atop"]);
  });

  it("reports the total and returns every row for an empty query", () => {
    const { engine, model } = setup();
    const r = engine.query({ text: "", status: [], repos: [], labels: [], sort: "relevance" });
    expect(r.total).toBe(model.rowCount);
    expect(r.rows.length).toBe(model.rowCount);
  });
});
