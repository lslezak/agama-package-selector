// Installation set parsing and inputs (§6.4). The data files are real output from the VM
// (Tumbleweed, 2026-12-20); zypper-ok.xml is trimmed to a few packages.

import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { shardName, shardOf, type DetailShard, type PackageDetail } from "@aps/shared";
import {
  cmdlineValue,
  inrArgs,
  parseSolvable,
  parseSolverResult,
  parseZypperXml,
  systemSupplementPackages,
  zypperArgs,
  zypperInputs,
} from "../src/estimate.ts";
import { writeJsonGz } from "../src/writer.ts";
import { tempDir } from "./helpers.ts";

const data = (f: string) => readFile(path.join(import.meta.dirname, "data", f), "utf8");

describe("boot options", () => {
  it("follows Agama's rules", () => {
    expect(cmdlineValue("live.password=agama\ninst.solver_testcase=1\n", "inst.solver_testcase")).toBe("1");
    expect(cmdlineValue("INST.SOLVER_TESTCASE", "inst.solver_testcase")).toBe("1");
    expect(cmdlineValue("inst.solver_testcase=1 inst.solver_testcase=0", "inst.solver_testcase")).toBe("0");
    expect(cmdlineValue("inst.solver_testcase_x=1", "inst.solver_testcase")).toBeUndefined();
  });
});

describe("solver.result", () => {
  it("splits name, edition, arch and repository", () => {
    expect(parseSolvable("aaa_base-84.87+git20261216.dc344c1-1.1.x86_64@agama-0")).toEqual({
      name: "aaa_base",
      edition: "84.87+git20261216.dc344c1-1.1",
      arch: "x86_64",
      repo: "agama-0",
    });
    expect(parseSolvable("perl-Foo-Bar-2:1.0-3.4.noarch@sle:module-basesystem")).toEqual({
      name: "perl-Foo-Bar",
      edition: "2:1.0-3.4",
      arch: "noarch",
      repo: "sle:module-basesystem",
    });
    expect(parseSolvable("nonsense")).toBeUndefined();
  });

  it("parses Agama's transaction", async () => {
    const set = parseSolverResult(await data("solver.result"));
    expect(set.packages.length).toBe(877);
    expect(set.patterns).toEqual([
      "base",
      "documentation",
      "enhanced_base",
      "minimal_base",
      "selinux",
      "sw_management",
      "x86_64_v3",
    ]);
    expect(set.products).toEqual(["openSUSE"]);
    expect(set.problems).toEqual([]);
    expect(set.ignored).toBe(0);
    expect(set.packages.find((p) => p.name === "htop")).toMatchObject({ arch: "x86_64", repo: "agama-0" });
  });

  it("reports the problems of a failed solve (§2.8.5)", () => {
    const set = parseSolverResult(
      [
        "install vim-9.2-1.1.x86_64@agama-0",
        "problem 7488ef5e info package postfix-3.11.8-1.2.x86_64 conflicts with exim provided by exim-4.98.2-4.7.x86_64",
        "problem 7488ef5e solution 007f3484 deljob install pkg postfix-3.11.8-1.2.x86_64@agama-0",
        "erase foo-1-1.noarch@@System",
        "",
      ].join("\n"),
    );
    expect(set.packages.map((p) => p.name)).toEqual(["vim"]);
    expect(set.problems).toEqual([
      "package postfix-3.11.8-1.2.x86_64 conflicts with exim provided by exim-4.98.2-4.7.x86_64",
    ]);
    expect(set.ignored).toBe(1);
  });
});

describe("zypper", () => {
  it("parses the install list and the summary", async () => {
    const r = parseZypperXml(await data("zypper-ok.xml"), 0);
    expect(r.packages.map((p) => p.name)).toEqual(["aaa_base", "aaa_base-extras", "acl", "htop"]);
    expect(r.packages[0]).toEqual({
      name: "aaa_base",
      edition: "84.87+git20261216.dc344c1-1.1",
      arch: "x86_64",
      repo: "agama-0",
    });
    expect(r.patterns).toContain("enhanced_base");
    expect(r.products).toEqual(["openSUSE"]);
    expect(r.downloadSize).toBe(289821032);
    expect(r.installedSize).toBe(1060490081);
    expect(r.problems).toEqual([]);
  });

  it("parses a conflict (exit code 4)", async () => {
    const r = parseZypperXml(await data("zypper-conflict.xml"), 4);
    expect(r.packages).toEqual([]);
    expect(r.problems).toEqual([
      "the to be installed postfix-3.11.8-1.2.x86_64 conflicts with 'exim' provided by the to be installed exim-4.98.2-4.7.x86_64; conflicting requests",
    ]);
  });

  it("reports names it cannot find (exit code 104)", () => {
    const r = parseZypperXml(
      `<?xml version='1.0'?>
<stream>
<message type="info">&apos;aps-no-such&apos; not found in package names. Trying capabilities.</message>
<message type="error">No provider of &apos;aps-no-such&apos; found.</message>
</stream>`,
      104,
    );
    expect(r.notFound).toEqual(["aps-no-such"]);
    expect(r.errors).toEqual([]);
  });

  const product = {
    id: "Tumbleweed",
    baseProduct: "openSUSE",
    mandatoryPackages: ["NetworkManager"],
    optionalPackages: ["os-prober"],
    mandatoryPatterns: ["enhanced_base"],
    optionalPatterns: [],
    kernel: "kernel-default",
  };

  it("asks for what Agama asks for", () => {
    const inputs = zypperInputs(
      product,
      { packages: ["htop", "vim"], onlyRequired: true, patterns: ["selinux", "enhanced_base"] },
      ["open-vm-tools"],
    );
    // Only required packages: no system supplements, as in Agama.
    expect(inputs).toEqual({
      product: "openSUSE",
      patterns: ["enhanced_base", "selinux"],
      packages: ["NetworkManager", "htop", "kernel-default", "os-prober", "vim"],
      systemSupplements: [],
      onlyRequired: true,
    });
    expect(zypperArgs("/root", inputs, new Set(["vim"]))).toEqual([
      "--root",
      "/root",
      "--non-interactive",
      "--no-refresh",
      "-x",
      "install",
      "--dry-run",
      "--auto-agree-with-licenses",
      "--no-recommends",
      "product:openSUSE",
      "pattern:enhanced_base",
      "pattern:selinux",
      "NetworkManager",
      "htop",
      "kernel-default",
      "os-prober",
    ]);
  });

  it("adds the system supplements to the request", () => {
    const inputs = zypperInputs(product, { packages: [], onlyRequired: false, patterns: [] }, [
      "virtualbox-guest-tools",
      "fuse3",
      "fuse3",
    ]);
    expect(inputs.systemSupplements).toEqual(["fuse3", "virtualbox-guest-tools"]);
    const args = zypperArgs("/root", inputs, new Set(["fuse3"]));
    expect(args).not.toContain("--no-recommends");
    expect(args.slice(-2)).toEqual(["os-prober", "virtualbox-guest-tools"]);
    expect(inrArgs("/root")).toEqual([
      "--root",
      "/root",
      "--non-interactive",
      "--no-refresh",
      "-x",
      "inr",
      "--dry-run",
      "--no-recommends",
    ]);
  });

  it("keeps the inr candidates that the system itself supplements", async () => {
    const dir = await tempDir();
    try {
      const details = path.join(dir, "details");
      await mkdir(details);
      const variant = (supplements?: string[]): PackageDetail => ({
        edition: "1.0-1.1",
        arch: "x86_64",
        repo: 0,
        description: "",
        ...(supplements ? { supplements } : {}),
      });
      const packages: DetailShard = {
        "virtualbox-guest-tools": [variant(["modalias(pci:v000080EEd0000CAFEsv*sd*bc*sc*i*)"])],
        fuse3: [variant(["filesystem(fuse)"])],
        "ibus-chewing": [variant(), variant(["locale(ibus:zh_TW)"])],
        // Supplements of other packages: left to the install run.
        "systemd-presets-branding-Aeon": [variant(["(systemd and branding-MicroOS)"])],
        "libheif-aom": [variant(["libheif1"])],
        "(modalias-rich)": [variant(["(gtk3 and modalias(pci:*))"])],
        libgtk3: [variant()],
      };
      const shards = new Map<string, DetailShard>();
      for (const [name, variants] of Object.entries(packages)) {
        const shard = shardName(shardOf(name));
        shards.set(shard, { ...shards.get(shard), [name]: variants });
      }
      for (const [shard, content] of shards) await writeJsonGz(path.join(details, `${shard}.json`), content);
      const found = await systemSupplementPackages([...Object.keys(packages), "not-in-index"], details);
      expect(found).toEqual(["fuse3", "ibus-chewing", "virtualbox-guest-tools"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
