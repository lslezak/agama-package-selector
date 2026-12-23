import { describe, expect, it } from "vitest";
import { PackageFlag, shardOf, type DetailShard, type PackageDetail } from "@aps/shared";
import { detach, flagsOf, GenerationBuilder } from "../src/generation.ts";
import { parsePackage, type RawPackage } from "../src/primary-scanner.ts";
import { packageXml, type FakePackage } from "./helpers.ts";

const raw = (p: FakePackage): RawPackage => parsePackage(packageXml(p))!;

describe("GenerationBuilder", () => {
  it("sorts by name, repo priority, then edition (newest first)", () => {
    const b = new GenerationBuilder();
    b.add(0, 99, raw({ name: "b", ver: "1.0" }));
    b.add(0, 99, raw({ name: "a", ver: "1.0" }));
    b.add(1, 50, raw({ name: "a", ver: "0.9" }));
    b.add(0, 99, raw({ name: "a", ver: "1.10" }));
    b.add(0, 99, raw({ name: "a", ver: "1.9", epoch: "1" }));
    const { index, nameCount, packageCount } = b.build();
    expect(index.name).toEqual(["a", "a", "a", "a", "b"]);
    expect(index.edition).toEqual(["0.9-1.1", "1:1.9-1.1", "1.10-1.1", "1.0-1.1", "1.0-1.1"]);
    expect(index.repo).toEqual([1, 0, 0, 0, 0]);
    expect(nameCount).toBe(2);
    expect(packageCount).toBe(5);
    expect(index.count).toBe(5);
  });

  it("interns archs and licenses", () => {
    const b = new GenerationBuilder();
    b.add(0, 99, raw({ name: "a", arch: "noarch", license: "MIT" }));
    b.add(0, 99, raw({ name: "b", arch: "x86_64", license: "GPL-2.0-only" }));
    b.add(0, 99, raw({ name: "c", arch: "noarch", license: "MIT" }));
    const { index } = b.build();
    expect(index.archs).toEqual(["noarch", "x86_64"]);
    expect(index.arch).toEqual([0, 1, 0]);
    expect(index.licenses).toEqual(["MIT", "GPL-2.0-only"]);
    expect(index.license).toEqual([0, 1, 0]);
  });

  it("puts details into the right shards, in index order", () => {
    const b = new GenerationBuilder();
    const names = Array.from({ length: 300 }, (_, i) => `pkg-${i}`);
    for (const n of names) b.add(0, 99, raw({ name: n, description: `about ${n}`, requires: ["dep"] }));
    b.add(1, 99, raw({ name: "pkg-7", ver: "2.0", description: "newer" }));
    const built = b.build();
    let seen = 0;
    for (let i = 0; i < 256; i++) {
      const shard = JSON.parse(built.shard(i).toString("utf8")) as DetailShard;
      for (const [name, details] of Object.entries(shard)) {
        expect(shardOf(name)).toBe(i);
        seen += details.length;
      }
    }
    expect(seen).toBe(301);
    const s7 = JSON.parse(built.shard(shardOf("pkg-7")).toString()) as DetailShard;
    expect(s7["pkg-7"]!.map((d: PackageDetail) => d.edition)).toEqual(["2.0-1.1", "1.0-1.1"]);
    expect(s7["pkg-7"]![1]).toMatchObject({ description: "about pkg-7", requires: ["dep"], repo: 0, arch: "x86_64" });
  });

  it("caps and deduplicates dependency lists; omits them without deps", () => {
    const many = Array.from({ length: 300 }, (_, i) => `cap${i}`);
    const p = raw({ name: "big", requires: [...many, "cap0"], provides: many });
    const b1 = new GenerationBuilder();
    b1.add(0, 99, p);
    const d1 = (JSON.parse(b1.build().shard(shardOf("big")).toString()) as DetailShard)["big"]![0]!;
    expect(d1.requires).toHaveLength(200);
    expect(d1.provides).toHaveLength(50);
    const b2 = new GenerationBuilder({ withDeps: false });
    b2.add(0, 99, p);
    const d2 = (JSON.parse(b2.build().shard(shardOf("big")).toString()) as DetailShard)["big"]![0]!;
    expect(d2.requires).toBeUndefined();
    expect(d2.provides).toBeUndefined();
  });

  it("builds the pattern map from the best pattern package", () => {
    const b = new GenerationBuilder();
    b.add(0, 99, raw({ name: "vim" }));
    b.add(0, 99, raw({ name: "htop" }));
    b.add(
      0,
      99,
      raw({
        name: "patterns-base-console",
        provides: [["pattern()", "console"]],
        requires: ["vim", "pattern() = base", "libc.so.6()(64bit)"],
        recommends: ["htop", "missing-package"],
      }),
    );
    b.add(
      1,
      120,
      raw({ name: "patterns-base-console", ver: "9", provides: [["pattern()", "console"]], requires: ["htop"] }),
    );
    const { patterns, index } = b.build();
    expect(patterns).toEqual({
      console: { package: "patterns-base-console", visible: false, requires: ["vim"], recommends: ["htop"] },
    });
    expect(index.flags[index.name.indexOf("patterns-base-console")]! & PackageFlag.Pattern).toBeTruthy();
  });

  it("names the patterns and products of the packages that provide them", () => {
    const b = new GenerationBuilder();
    b.add(0, 99, raw({ name: "patterns-lxqt-lxqt", provides: [["pattern()", "lxqt"]] }));
    // Another package with the same pattern: patterns.json has only the first one.
    b.add(0, 99, raw({ name: "patterns-lxqt-wayland", provides: [["pattern()", "lxqt"]] }));
    b.add(0, 99, raw({ name: "openSUSE-release", provides: [["product(openSUSE)", "20261206"]] }));
    b.add(0, 99, raw({ name: "vim" }));
    const { index } = b.build();
    expect(index.patternNames).toEqual({ "patterns-lxqt-lxqt": "lxqt", "patterns-lxqt-wayland": "lxqt" });
    expect(index.productNames).toEqual({ "openSUSE-release": "openSUSE" });
  });

  it("marks visible patterns like libzypp", () => {
    const b = new GenerationBuilder();
    const add = (name: string, visible?: string | [string, string]) =>
      b.add(0, 99, raw({ name: `patterns-${name}`, provides: [["pattern()", name], ...(visible ? [visible] : [])] }));
    add("kde", "pattern-visible()");
    add("internal");
    add("conditional", ["pattern-visible()", "yast2%2Dbasis"]);
    add("missing", ["pattern-visible()", "nope"]);
    b.add(0, 99, raw({ name: "yast2-basis" }));
    const { patterns } = b.build();
    expect(Object.fromEntries(Object.entries(patterns).map(([n, p]) => [n, p.visible]))).toEqual({
      kde: true,
      internal: false,
      conditional: true,
      missing: false,
    });
  });
});

describe("flagsOf", () => {
  it.each([
    ["foo-debuginfo", PackageFlag.Debug],
    ["foo-debugsource", PackageFlag.Debug],
    ["libfoo-devel", PackageFlag.Devel],
    ["libfoo-devel-static", PackageFlag.Devel],
    ["foo-lang", 0],
    ["foo-doc", PackageFlag.Documentation],
    ["foo-docs", PackageFlag.Documentation],
    ["foo-doc-html", PackageFlag.Documentation],
    ["foo-doc-pdf", PackageFlag.Documentation],
    ["foo-doc-de", 0],
    ["foo-64bit", PackageFlag.Multilib],
    ["libfoo1-32bit", PackageFlag.Multilib],
    ["foo", 0],
  ])("%s", (name, flag) => {
    expect(flagsOf(raw({ name, provides: [] }))).toBe(flag);
  });

  it.each<[string, Partial<FakePackage>, number]>([
    ["a driver", { supplements: ["modalias(pci:v00009005d*sv*sd*bc*sc*i*)"] }, PackageFlag.Hardware],
    ["a rich dependency", { supplements: ["(kernel and modalias(dmi:*svnFoo*))"] }, PackageFlag.Hardware],
    ["enhances", { enhances: ["modalias(usb:*ic0Bisc00d*dc*dsc*dp*ic*isc*ip*)"] }, PackageFlag.Hardware],
    ["provides", { provides: ["modalias(usb:v1235p8002*)"] }, PackageFlag.Hardware],
    ["firmware", { provides: ["firmware(regulatory.db)"] }, PackageFlag.Hardware],
    ["an arch-specific firmware provide", { provides: ["gnome-firmware(x86-64)"] }, 0],
    ["requires", { requires: ["modalias(usb:v1235p8002*)"] }, 0],
    ["translations", { provides: ["locale(foo:de)"] }, PackageFlag.Localization],
    ["an arch-specific provide", { provides: ["gcc-locale(x86-64)"] }, 0],
    ["an application", { provides: ["application()", "application(foo.desktop)"] }, PackageFlag.Application],
    ["a similar name", { provides: ["foo-application()"] }, 0],
    ["a product", { provides: [["product(openSUSE)", "20261206"]] }, PackageFlag.Product],
  ])("%s", (_what, pkg, flag) => {
    expect(flagsOf(raw({ name: "foo", provides: [], ...pkg }))).toBe(flag);
  });

  it("does not mark patterns as development or multilib packages", () => {
    for (const name of ["patterns-devel-base-devel_basis", "patterns-foo-devel", "patterns-base-32bit"])
      expect(flagsOf(raw({ name, provides: ["pattern()"] }))).toBe(PackageFlag.Pattern);
  });
});

describe("detach", () => {
  it("returns an equal string", () => {
    const big = "x".repeat(1000) + "needle-with-a-long-name" + "y".repeat(1000);
    const s = big.slice(1000, 1023);
    expect(detach(s)).toBe("needle-with-a-long-name");
    expect(detach("short")).toBe("short");
  });
});
