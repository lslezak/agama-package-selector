import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadProduct, productFileName, productFromYaml } from "../src/product.ts";
import { PathWatcher } from "../src/watch.ts";
import { sleep, tempDir, waitFor } from "./helpers.ts";

const TUMBLEWEED = `id: Tumbleweed
name: openSUSE Tumbleweed
software:
  mandatory_patterns:
    - enhanced_base
  optional_patterns: []
  user_patterns:
    - name: gnome
      desktop: true
  mandatory_packages:
    - NetworkManager
    - openSUSE-repos-Tumbleweed
  optional_packages: [ os-prober ]
  base_product: openSUSE
`;

const SLES = `id: SLES
version: "16.2"
software:
  mandatory_patterns: []
  mandatory_packages:
    - NetworkManager
  optional_packages: []
  base_product: SLES
modes:
  - id: standard
    software:
      mandatory_patterns:
        - enhanced_base
      mandatory_packages:
        - SLES-release
  - id: immutable
    software:
      mandatory_patterns:
        - immutable_base
      mandatory_packages:
        - SLES_immutable-release
      base_product: SLES_immutable
`;

describe("product", () => {
  it("reads a product without modes", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, "tumbleweed.yaml"), TUMBLEWEED);
    await writeFile(path.join(dir, "broken.yaml"), "id: [");
    expect(await loadProduct(dir, "Tumbleweed")).toEqual({
      id: "Tumbleweed",
      baseProduct: "openSUSE",
      mandatoryPackages: ["NetworkManager", "openSUSE-repos-Tumbleweed"],
      optionalPackages: ["os-prober"],
      mandatoryPatterns: ["enhanced_base"],
      optionalPatterns: [],
      kernel: "kernel-default",
    });
    expect(await loadProduct(dir, "Missing")).toBeUndefined();
  });

  it("merges the selected mode (default: the first one) like Agama", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, "sles.yaml"), SLES);
    expect(await loadProduct(dir, "SLES")).toMatchObject({
      mode: "standard",
      baseProduct: "SLES",
      mandatoryPackages: ["SLES-release", "NetworkManager"],
      mandatoryPatterns: ["enhanced_base"],
    });
    expect(await loadProduct(dir, "SLES", "immutable")).toMatchObject({
      mode: "immutable",
      baseProduct: "SLES_immutable",
      mandatoryPackages: ["SLES_immutable-release", "NetworkManager"],
      mandatoryPatterns: ["immutable_base"],
    });
  });

  it("names the file by content", () => {
    const a = productFromYaml({ id: "A", software: { mandatory_packages: ["x"] } })!;
    const b = productFromYaml({ id: "A", software: { mandatory_packages: ["y"] } })!;
    expect(productFileName(a)).toMatch(/^product-[0-9a-f]{12}\.json$/);
    expect(productFileName(a)).not.toBe(productFileName(b));
    expect(productFileName(a)).toBe(productFileName({ ...a }));
  });
});

describe("PathWatcher", () => {
  async function setup() {
    const dir = await tempDir();
    const root = path.join(dir, "zypp");
    const raw = path.join(root, "var/cache/zypp/raw");
    const events: string[] = [];
    const w = new PathWatcher(raw, dir, (r) => events.push(r));
    return { dir, root, raw, events, w };
  }

  it("sees a libzypp-style directory swap inside the watched directory", async () => {
    const { raw, events, w } = await setup();
    await mkdir(path.join(raw, "oss/repodata"), { recursive: true });
    await w.start();
    expect(w.armed).toBe(true);
    events.length = 0;
    // TmpDir::makeSibling + exchange(): new dir next to the old one, then renames.
    await mkdir(path.join(raw, ".oss.tmpX/repodata"), { recursive: true });
    await writeFile(path.join(raw, ".oss.tmpX/repodata/repomd.xml"), "<repomd/>");
    await rename(path.join(raw, "oss"), path.join(raw, ".oss.old"));
    await rename(path.join(raw, ".oss.tmpX"), path.join(raw, "oss"));
    await rm(path.join(raw, ".oss.old"), { recursive: true });
    await waitFor(() => events.some((e) => e.startsWith("fs:")), 2000, "fs event");
    w.close();
  });

  it("re-arms after the whole root is deleted and re-created", async () => {
    const { root, raw, events, w } = await setup();
    await mkdir(raw, { recursive: true });
    await w.start();
    expect(w.armed).toBe(true);
    await rm(root, { recursive: true });
    await waitFor(() => !w.armed, 2000, "fall back to the ancestor");
    events.length = 0;
    // mkdir -p creates the directories one by one.
    await mkdir(raw, { recursive: true });
    await waitFor(() => w.armed, 3000, "re-armed");
    expect(events).toContain("rearm");
    events.length = 0;
    await writeFile(path.join(raw, "x"), "");
    await waitFor(() => events.some((e) => e.startsWith("fs:")), 2000, "event after re-arm");
    w.close();
  });

  it("waits for a target that does not exist yet; check() re-arms a replaced directory", async () => {
    const { raw, w } = await setup();
    await w.start();
    expect(w.armed).toBe(false);
    await mkdir(raw, { recursive: true });
    await waitFor(() => w.armed, 3000, "armed");
    // Replace the directory behind the watcher's back, then let the safety poll notice.
    w.close();
    const w2 = new PathWatcher(raw, path.dirname(raw), () => undefined);
    await w2.start();
    await rename(raw, `${raw}.gone`);
    await mkdir(raw);
    await sleep(100);
    await w2.check();
    expect(w2.armed).toBe(true);
    w2.close();
  });
});
