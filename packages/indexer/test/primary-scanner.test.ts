import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  decodeXml,
  PackageSplitter,
  parsePackage,
  scanPrimary,
  TruncatedPrimaryError,
  type RawPackage,
} from "../src/primary-scanner.ts";
import { packageXml, primaryXml, tempDir, type FakePackage } from "./helpers.ts";

const FIXTURE = path.resolve(import.meta.dirname, "../../../sources/repodata");
const fixtureFile = (suffix: string) => {
  // The fixture is not in git (§14); the tests that need it are skipped without it.
  const f = existsSync(FIXTURE) ? readdirSync(FIXTURE).find((n) => n.endsWith(suffix)) : undefined;
  return f ? path.join(FIXTURE, f) : undefined;
};

function split(text: string, chunkSize: number): RawPackage[] {
  const out: RawPackage[] = [];
  const splitter = new PackageSplitter((el) => {
    const p = parsePackage(el);
    if (p) out.push(p);
  });
  for (let i = 0; i < text.length; i += chunkSize) splitter.push(text.slice(i, i + chunkSize));
  expect(splitter.end()).toBe(false);
  return out;
}

describe("decodeXml", () => {
  it.each([
    ["plain", "plain"],
    ["a &amp; b", "a & b"],
    ["&lt;tag&gt; &quot;q&quot; &apos;a&apos;", `<tag> "q" 'a'`],
    ["&#65;&#x42;&#x1F600;", "AB😀"],
    ["&unknown; &#xZZ;", "&unknown; &#xZZ;"],
    ["&amp;lt;", "&lt;"],
  ])("%j", (input, expected) => {
    expect(decodeXml(input)).toBe(expected);
  });
});

describe("parsePackage", () => {
  const full: FakePackage = {
    name: "foo",
    epoch: "2",
    ver: "1.2.3",
    rel: "4.5",
    summary: "Foo & bar <tool>",
    description: "Line 1\nLine 2 – “quoted”",
    url: "https://example.com/?a=1&b=2",
    license: "GPL-2.0-or-later AND MIT",
    provides: [["foo", "1.2.3"], "/usr/bin/foo", "rpmlib(PayloadIsZstd)", "libfoo.so.1()(64bit)"],
    requires: ["/bin/sh", "rpmlib(CompressedFileNames)", "libc.so.6()(64bit)", "bar >= 1"],
    recommends: ["baz"],
    supplements: ["packageand(a:b)"],
  };

  it("extracts all fields and filters capabilities", () => {
    const p = parsePackage(packageXml(full).trim())!;
    expect(p).toMatchObject({
      name: "foo",
      arch: "x86_64",
      edition: "2:1.2.3-4.5",
      summary: "Foo & bar <tool>",
      description: "Line 1\nLine 2 – “quoted”",
      url: "https://example.com/?a=1&b=2",
      license: "GPL-2.0-or-later AND MIT",
      downloadSize: 1000,
      installSize: 4000,
      buildTime: 1690000000,
      sourceRpm: "foo-1.0-1.1.src.rpm",
      provides: ["foo", "libfoo.so.1()(64bit)"],
      requires: ["libc.so.6()(64bit)", "bar >= 1"],
      recommends: ["baz"],
      supplements: ["packageand(a:b)"],
    });
    expect(p.patternName).toBeUndefined();
  });

  it("omits epoch 0 and an empty url", () => {
    const p = parsePackage(packageXml({ name: "x", ver: "1", rel: "2" }))!;
    expect(p.edition).toBe("1-2");
    expect(p.url).toBeUndefined();
  });

  it("detects pattern packages", () => {
    const p = parsePackage(
      packageXml({ name: "patterns-kde-kde", provides: [["pattern()", "kde"], "patterns-kde-kde"] }),
    )!;
    expect(p.patternName).toBe("kde");
    expect(p.provides).toContain("pattern()");
    const name = (attrs: string) =>
      parsePackage(packageXml({ name: "p", provides: ["pattern()"] }).replace('"pattern()"', `"pattern()" ${attrs}`))!
        .patternName;
    expect(name('flags="EQ" epoch="0" ver="base%2d32bit"')).toBe("base-32bit");
    expect(name('flags="EQ" epoch="0" ver="minimal_base" rel="conflicts"')).toBe("minimal_base-conflicts");
    expect(name("")).toBeUndefined();
  });

  it("detects the product of a release package", () => {
    const product = (...provides: (string | [string, string])[]) =>
      parsePackage(packageXml({ name: "r", provides }))!.productName;
    expect(product(["product()", "openSUSE"], ["product(openSUSE)", "20261206"])).toBe("openSUSE");
    expect(product("product_flavor()", ["product_flavor(openSUSE)", "20261206"], "product-builder")).toBeUndefined();
  });

  it("skips source packages and filtered archs", () => {
    expect(parsePackage(packageXml({ name: "a", arch: "src" }))).toBeUndefined();
    expect(parsePackage(packageXml({ name: "a", arch: "nosrc" }))).toBeUndefined();
    const accept = { acceptArch: (a: string) => a === "noarch" || a === "x86_64" };
    expect(parsePackage(packageXml({ name: "a", arch: "aarch64" }), accept)).toBeUndefined();
    expect(parsePackage(packageXml({ name: "a", arch: "noarch" }), accept)?.arch).toBe("noarch");
  });

  it("ignores conflicts/obsoletes/suggests", () => {
    const el = packageXml({ name: "a" }).replace(
      "<file>",
      '<rpm:conflicts>\n<rpm:entry name="c"/>\n</rpm:conflicts>\n<rpm:obsoletes><rpm:entry name="o"/></rpm:obsoletes>\n<file>',
    );
    const p = parsePackage(el)!;
    expect([...p.provides, ...p.requires, ...p.recommends, ...p.supplements]).not.toContain("c");
    expect([...p.provides, ...p.requires]).not.toContain("o");
  });
});

describe("PackageSplitter", () => {
  const list: FakePackage[] = [
    { name: "a", description: "x".repeat(300) },
    { name: "b-élan", summary: "ünïcödé 😀" },
    { name: "c", type: "patch" },
    { name: "d", arch: "noarch" },
  ];
  const text = primaryXml(list);

  it.each([1, 2, 7, 9, 10, 64, 1000, text.length])("chunk size %i", (size) => {
    const out = split(text, size);
    expect(out.map((p) => p.name)).toEqual(["a", "b-élan", "d"]);
    expect(out[1]!.summary).toBe("ünïcödé 😀");
  });

  it("reports truncated input", () => {
    const splitter = new PackageSplitter(() => undefined);
    splitter.push(text.slice(0, text.length - 40));
    expect(splitter.end()).toBe(true);
  });
});

describe("scanPrimary", () => {
  const list = Array.from({ length: 50 }, (_, i) => ({ name: `p${i}`, arch: i % 2 ? "noarch" : "x86_64" }));

  it.each(["xml", "xml.gz", "xml.zst"])("reads .%s", async (ext) => {
    const dir = await tempDir();
    const file = path.join(dir, `primary.${ext}`);
    const xml = Buffer.from(primaryXml(list));
    await writeFile(
      file,
      ext.endsWith("gz") ? zlib.gzipSync(xml) : ext.endsWith("zst") ? zlib.zstdCompressSync(xml) : xml,
    );
    const names: string[] = [];
    expect(await scanPrimary(file, (p) => names.push(p.name))).toBe(50);
    expect(names).toHaveLength(50);
  });

  it("reads .xml.xz when xz is installed", async (ctx) => {
    try {
      execFileSync("xz", ["--version"], { stdio: "ignore" });
    } catch {
      ctx.skip();
    }
    const dir = await tempDir();
    const file = path.join(dir, "primary.xml");
    await writeFile(file, primaryXml(list));
    execFileSync("xz", [file]);
    let n = 0;
    await scanPrimary(`${file}.xz`, () => n++);
    expect(n).toBe(50);
  });

  it("fails on truncated metadata", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "primary.xml");
    await writeFile(file, primaryXml(list).slice(0, -200));
    await expect(scanPrimary(file, () => undefined)).rejects.toBeInstanceOf(TruncatedPrimaryError);
  });

  it("can be aborted", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "primary.xml");
    await writeFile(file, primaryXml(list));
    const abort = new AbortController();
    abort.abort();
    await expect(scanPrimary(file, () => undefined, { signal: abort.signal })).rejects.toThrow();
  });

  const zst = fixtureFile("-primary.xml.zst");
  it.runIf(zst)("parses the full Tumbleweed fixture (52,722 packages)", async () => {
    let n = 0;
    let patterns = 0;
    let withSummary = 0;
    const elements = await scanPrimary(zst!, (p) => {
      n++;
      if (p.patternName) patterns++;
      if (p.summary) withSummary++;
    });
    expect(elements).toBe(52722);
    expect(n).toBe(52722);
    expect(withSummary).toBe(52722);
    expect(patterns).toBeGreaterThan(200);
  });
});
