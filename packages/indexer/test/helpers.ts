// Test helpers: synthetic rpm-md metadata, a fake libzypp root and polling utilities.

import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import zlib from "node:zlib";

export interface FakePackage {
  name: string;
  arch?: string;
  epoch?: string;
  ver?: string;
  rel?: string;
  summary?: string;
  description?: string;
  url?: string;
  license?: string;
  provides?: (string | [string, string])[];
  requires?: string[];
  recommends?: string[];
  supplements?: string[];
  enhances?: string[];
  type?: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function packageXml(p: FakePackage): string {
  const entries = (tag: string, list: (string | [string, string])[] | undefined) =>
    list && list.length
      ? `      <rpm:${tag}>\n${list
          .map((e) =>
            Array.isArray(e)
              ? `        <rpm:entry name="${esc(e[0])}" flags="EQ" epoch="0" ver="${esc(e[1])}"/>`
              : `        <rpm:entry name="${esc(e)}"/>`,
          )
          .join("\n")}\n      </rpm:${tag}>\n`
      : "";
  return `<package type="${p.type ?? "rpm"}">
  <name>${esc(p.name)}</name>
  <arch>${p.arch ?? "x86_64"}</arch>
  <version epoch="${p.epoch ?? "0"}" ver="${esc(p.ver ?? "1.0")}" rel="${esc(p.rel ?? "1.1")}"/>
  <checksum type="sha256" pkgid="YES">${"0".repeat(64)}</checksum>
  <summary>${esc(p.summary ?? `${p.name} summary`)}</summary>
  <description>${esc(p.description ?? `${p.name} description`)}</description>
  <packager>https://bugs.opensuse.org</packager>
  <url>${esc(p.url ?? "")}</url>
  <time file="1700000000" build="1690000000"/>
  <size package="1000" installed="4000" archive="4100"/>
  <location href="${p.arch ?? "x86_64"}/${esc(p.name)}.rpm"/>
  <format>
    <rpm:license>${esc(p.license ?? "MIT")}</rpm:license>
    <rpm:vendor>openSUSE</rpm:vendor>
    <rpm:group>Unspecified</rpm:group>
    <rpm:buildhost>build</rpm:buildhost>
    <rpm:sourcerpm>${esc(p.name)}-1.0-1.1.src.rpm</rpm:sourcerpm>
    <rpm:header-range start="1" end="2"/>
${entries("provides", p.provides ?? [[p.name, p.ver ?? "1.0"]])}${entries("requires", p.requires)}${entries("recommends", p.recommends)}${entries("supplements", p.supplements)}${entries("enhances", p.enhances)}    <file>/usr/bin/${esc(p.name)}</file>
  </format>
</package>
`;
}

export function primaryXml(packages: FakePackage[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<metadata xmlns="http://linux.duke.edu/metadata/common" xmlns:rpm="http://linux.duke.edu/metadata/rpm" packages="${packages.length}">
${packages.map(packageXml).join("")}</metadata>
`;
}

export async function tempDir(prefix = "aps-test-"): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

/** A fake libzypp root (/run/agama/zypp layout). */
export class FakeRoot {
  readonly root: string;
  private revision = 1000;

  constructor(root: string) {
    this.root = root;
  }

  static async create(parent: string): Promise<FakeRoot> {
    const r = new FakeRoot(path.join(parent, "zypp"));
    await mkdir(path.join(r.root, "etc/zypp/repos.d"), { recursive: true });
    await mkdir(path.join(r.root, "var/cache/zypp/raw"), { recursive: true });
    return r;
  }

  get rawDir(): string {
    return path.join(this.root, "var/cache/zypp/raw");
  }

  async writeRepoFile(alias: string, extra = ""): Promise<void> {
    await writeFile(
      path.join(this.root, "etc/zypp/repos.d", `${alias}.repo`),
      `[${alias}]\nenabled=1\nautorefresh=1\nbaseurl=https://user:pw@example.com/${alias}/?token=secret\n${extra}`,
    );
  }

  /** Writes repodata like a libzypp refresh: into a sibling temp dir, then swapped in by rename. */
  async writeMetadata(alias: string, packages: FakePackage[]): Promise<void> {
    const xml = Buffer.from(primaryXml(packages));
    const gz = zlib.gzipSync(xml);
    const sum = createHash("sha256").update(gz).digest("hex");
    const tmp = path.join(this.rawDir, `.${alias}.tmp${randomBytes(3).toString("hex")}`);
    await mkdir(path.join(tmp, "repodata"), { recursive: true });
    await writeFile(path.join(tmp, "repodata", `${sum}-primary.xml.gz`), gz);
    await writeFile(
      path.join(tmp, "repodata/repomd.xml"),
      `<?xml version="1.0" encoding="UTF-8"?>
<repomd xmlns="http://linux.duke.edu/metadata/repo" xmlns:rpm="http://linux.duke.edu/metadata/rpm">
  <revision>${this.revision++}</revision>
  <data type="primary">
    <checksum type="sha256">${sum}</checksum>
    <location href="repodata/${sum}-primary.xml.gz"/>
    <size>${gz.length}</size>
  </data>
</repomd>
`,
    );
    const target = path.join(this.rawDir, alias);
    const old = `${target}.old${randomBytes(3).toString("hex")}`;
    await rename(target, old).catch(() => undefined);
    await rename(tmp, target);
    await rm(old, { recursive: true, force: true });
  }

  async addRepo(alias: string, packages: FakePackage[]): Promise<void> {
    await this.writeMetadata(alias, packages);
    await this.writeRepoFile(alias);
  }
}

export function pkgs(prefix: string, n: number, extra: Partial<FakePackage> = {}): FakePackage[] {
  return Array.from({ length: n }, (_, i) => ({ name: `${prefix}${i}`, ...extra }));
}

export async function readGz<T = unknown>(file: string): Promise<T> {
  return JSON.parse(zlib.gunzipSync(await readFile(file)).toString("utf8")) as T;
}

export async function waitFor<T>(
  fn: () => T | undefined | false | Promise<T | undefined | false>,
  timeoutMs = 10_000,
  what = "condition",
): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    let v: T | undefined | false;
    try {
      v = await fn();
    } catch {
      v = undefined;
    }
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Agama's index.html (agama-web-ui 25+1637), shortened (§6.6). */
export const AGAMA_INDEX_HTML =
  '<!doctype html><html lang="en"><head><meta charset="UTF-8"/><link rel="stylesheet" href="index.css"/>' +
  '<title>Agama</title><link rel="stylesheet" href="assets/appearance/brand.css"/></head>' +
  '<body><div id="root"></div><script type="module" src="./index.js"></script></body></html>';
