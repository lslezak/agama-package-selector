// @vitest-environment jsdom
// The labels of the table and the details panel (§8.5).

import { describe, expect, it } from "vitest";
import { PackageFlag } from "@aps/shared";
import { KIND_COLOR } from "../src/components/kind-label.ts";
import { rowLabels } from "../src/components/PackageTable.tsx";
import { buildRowModel, PACKAGE_KINDS, RowState } from "../src/model/rows.ts";
import { makeGeneration } from "./fixtures.ts";

describe("rowLabels", () => {
  const { manifest, index } = makeGeneration([
    { name: "0ad", flags: PackageFlag.Application },
    { name: "driver", flags: PackageFlag.Hardware },
    { name: "foo-lang", flags: PackageFlag.Localization },
    { name: "foo-debuginfo" },
    { name: "foo-debugsource" },
    { name: "foo-devel" },
    { name: "foo-devel-32bit", flags: PackageFlag.Devel | PackageFlag.Multilib },
    { name: "foo-doc" },
    { name: "libfoo1-32bit" },
    { name: "openSUSE-release", flags: PackageFlag.Product },
    { name: "patterns-kde-kde", flags: PackageFlag.Pattern },
    { name: "vim" },
  ]);
  index.patternNames = { "patterns-kde-kde": "kde" };
  index.productNames = { "openSUSE-release": "openSUSE" };
  const m = buildRowModel(manifest, index, {
    kde: { package: "patterns-kde-kde", visible: true, requires: ["vim"], recommends: [] },
  });
  const labels = (name: string, state: number) =>
    rowLabels(m, m.rowOfName.get(name)!, state, new Set(["kde"])).map((l) => l.text);

  it("tells the kind of a package", () => {
    expect(labels("0ad", RowState.SelectedByUser)).toEqual(["Application"]);
    expect(labels("driver", 0)).toEqual(["Hardware"]);
    expect(labels("foo-lang", 0)).toEqual(["Localization"]);
    expect(labels("foo-debuginfo", 0)).toEqual(["Debug"]);
    expect(labels("foo-debugsource", 0)).toEqual(["Debug"]);
    expect(labels("foo-devel", 0)).toEqual(["Development"]);
    expect(labels("foo-devel-32bit", 0)).toEqual(["Development", "Multi-lib"]);
    expect(labels("foo-doc", 0)).toEqual(["Documentation"]);
    expect(labels("libfoo1-32bit", 0)).toEqual(["Multi-lib"]);
    expect(labels("openSUSE-release", 0)).toEqual(["Product: openSUSE"]);
    expect(labels("patterns-kde-kde", RowState.WillInstall)).toEqual(["Pattern: kde"]);
  });

  it("tells why a package is installed", () => {
    expect(labels("vim", 0)).toEqual([]);
    expect(labels("vim", RowState.SelectedByUser | RowState.ProductMandatory)).toEqual(["Default"]);
    expect(labels("vim", RowState.InSelectedPattern | RowState.WillInstall)).toEqual(["In pattern: kde"]);
  });

  it("uses one color per kind, and outlines the labels about the selection", () => {
    expect(new Set(Object.values(KIND_COLOR)).size).toBe(PACKAGE_KINDS.length);
    const state = RowState.PendingAdd | RowState.ProductMandatory | RowState.InSelectedPattern;
    const label = (name: string, s: number) => rowLabels(m, m.rowOfName.get(name)!, s, new Set(["kde"]));
    expect(label("vim", state).map((l) => l.variant)).toEqual(["outline", "outline", "outline"]);
    expect(label("0ad", 0)).toEqual([{ text: "Application", color: KIND_COLOR.application }]);
  });

  it("names the pattern to filter by", () => {
    const pattern = (name: string, s: number) =>
      rowLabels(m, m.rowOfName.get(name)!, s, new Set(["kde"])).map((l) => l.pattern);
    expect(pattern("vim", RowState.InSelectedPattern | RowState.ProductMandatory)).toEqual([undefined, "kde"]);
    expect(pattern("patterns-kde-kde", 0)).toEqual(["kde"]);
    expect(pattern("openSUSE-release", 0)).toEqual([undefined]);
  });

  it("leaves the selection to the icon, except for pending changes", () => {
    expect(labels("vim", RowState.SelectedByUser)).toEqual([]);
    expect(labels("vim", RowState.WillInstall | RowState.Automatic)).toEqual([]);
    expect(labels("vim", RowState.PendingAdd)).toEqual(["Pending add"]);
    expect(labels("vim", RowState.SelectedByUser | RowState.PendingRemove)).toEqual(["Pending remove"]);
  });
});
