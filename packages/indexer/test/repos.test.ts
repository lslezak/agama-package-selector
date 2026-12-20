import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compatibleArchs, rpmArch } from "../src/arch.ts";
import { discoverRepos, hasIndexableRepos, parseRepoFile, parseRepomd } from "../src/repos.ts";
import { FakeRoot, tempDir } from "./helpers.ts";

describe("parseRepoFile", () => {
  it("reads Agama's minimal .repo file with defaults", () => {
    const [r] = parseRepoFile(
      "[agama-0]\nenabled=1\nautorefresh=1\nbaseurl=https://download.opensuse.org/tumbleweed/repo/oss/\n",
    );
    expect(r).toEqual({
      alias: "agama-0",
      file: "",
      name: undefined,
      enabled: true,
      priority: 99,
      baseurl: "https://download.opensuse.org/tumbleweed/repo/oss/",
      type: undefined,
      service: undefined,
    });
  });

  it("reads several sections, comments, continuation lines and service repos", () => {
    const text = `# comment
[SLES:Basesystem]
name=Basesystem Module
enabled=0
priority=20
type=rpm-md
service=SLES
baseurl=
  https://updates.suse.com/SUSE/Products/x?token
  https://mirror.example.com/x

; other
[extra]
name = Extra repo
enabled = yes
priority=0
baseurl=dir:///srv/repo
`;
    const [a, b] = parseRepoFile(text, "f.repo");
    expect(a).toMatchObject({
      alias: "SLES:Basesystem",
      name: "Basesystem Module",
      enabled: false,
      priority: 20,
      type: "rpm-md",
      service: "SLES",
      baseurl: "https://updates.suse.com/SUSE/Products/x?token",
    });
    expect(b).toMatchObject({
      alias: "extra",
      name: "Extra repo",
      enabled: true,
      priority: 99,
      baseurl: "dir:///srv/repo",
    });
  });
});

describe("parseRepomd", () => {
  it("finds the primary and the revision", () => {
    const xml = `<repomd><revision>1797699982</revision>
  <data type="filelists"><checksum type="sha512">f</checksum><location href="repodata/f.xml.zst"/></data>
  <data type="primary">
    <checksum type="sha512">abc</checksum>
    <open-checksum type="sha512">def</open-checksum>
    <location href="repodata/abc-primary.xml.zst"/>
  </data></repomd>`;
    expect(parseRepomd(xml)).toEqual({
      revision: "1797699982",
      primaryHref: "repodata/abc-primary.xml.zst",
      primaryChecksum: "abc",
    });
  });
});

describe("discoverRepos", () => {
  it("classifies repositories and computes a fingerprint", async () => {
    const root = await FakeRoot.create(await tempDir());
    expect(hasIndexableRepos(await discoverRepos(root.root))).toBe(false);

    await root.addRepo("oss", [{ name: "a" }]);
    await root.writeRepoFile("pending"); // no metadata yet
    await writeFile(path.join(root.root, "etc/zypp/repos.d/off.repo"), "[off]\nenabled=0\nbaseurl=https://x/\n");
    await mkdir(path.join(root.rawDir, "tags"), { recursive: true });
    await writeFile(path.join(root.rawDir, "tags/content"), "");
    await root.writeRepoFile("tags");

    const d = await discoverRepos(root.root);
    const by = Object.fromEntries(d.repos.map((r) => [r.section.alias, r]));
    expect(by["oss"]).toMatchObject({ type: "rpm-md", status: "ok" });
    expect(by["oss"]!.primaryFile).toMatch(/-primary\.xml\.gz$/);
    expect(by["pending"]).toMatchObject({ type: "unknown", status: "no-metadata" });
    expect(by["off"]!.section.enabled).toBe(false);
    expect(by["tags"]).toMatchObject({ type: "susetags", status: "unsupported" });
    expect(hasIndexableRepos(d)).toBe(true);

    // Stable without changes; changes with new metadata or another priority.
    expect((await discoverRepos(root.root)).fingerprint).toBe(d.fingerprint);
    await root.writeMetadata("oss", [{ name: "a" }, { name: "b" }]);
    const d2 = await discoverRepos(root.root);
    expect(d2.fingerprint).not.toBe(d.fingerprint);
    await root.writeRepoFile("oss", "priority=10\n");
    expect((await discoverRepos(root.root)).fingerprint).not.toBe(d2.fingerprint);
  });

  it("handles a missing root", async () => {
    const dir = await tempDir();
    const d = await discoverRepos(path.join(dir, "missing"));
    expect(d.repos).toEqual([]);
    await rm(dir, { recursive: true });
  });
});

describe("arch", () => {
  it("maps Node archs and lists compatible archs", () => {
    expect(rpmArch("x64")).toBe("x86_64");
    expect(rpmArch("arm64")).toBe("aarch64");
    expect(rpmArch("s390x")).toBe("s390x");
    const x86 = compatibleArchs("x86_64");
    for (const a of ["noarch", "x86_64", "x86_64_v3", "i586", "i686"]) expect(x86.has(a)).toBe(true);
    for (const a of ["aarch64", "s390x", "ppc64le", "src"]) expect(x86.has(a)).toBe(false);
    expect([...compatibleArchs("s390x")].sort()).toEqual(["noarch", "s390", "s390x"]);
    expect([...compatibleArchs("mystery")].sort()).toEqual(["mystery", "noarch"]);
  });
});
