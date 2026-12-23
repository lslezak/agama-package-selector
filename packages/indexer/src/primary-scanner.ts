// Streaming scanner for rpm-md primary.xml (SPECIFICATION.md §6.3).
//
// The decompressed text is split into <package> elements (PackageSplitter, with carry-over
// between chunks) and each element is parsed in one pass over its tags (parsePackage, a pure
// function). The whole primary is never held in memory: Leap's primary is larger than V8's
// maximum string length (§2.8.6).

import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import type { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import zlib from "node:zlib";

export interface RawPackage {
  name: string;
  arch: string;
  /** "[epoch:]version-release" */
  edition: string;
  summary: string;
  description: string;
  url?: string;
  downloadSize: number;
  installSize: number;
  buildTime?: number;
  license: string;
  sourceRpm?: string;
  /** Capability names, without file paths and rpmlib(...), in file order, not deduplicated. */
  provides: string[];
  requires: string[];
  recommends: string[];
  supplements: string[];
  enhances: string[];
  /** Set when the package provides "pattern() = <name>". */
  patternName?: string;
  /** Set when the package provides "product(<name>)". */
  productName?: string;
  /**
   * Set when the package provides "pattern-visible()": the name of the package that must exist
   * for the pattern to be visible, or "" when it is always visible.
   */
  patternVisible?: string;
}

export interface ParseOptions {
  /** Return false to skip a package of this arch (src and nosrc are always skipped). */
  acceptArch?: (arch: string) => boolean;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g;

/** Decodes the predefined XML entities and character references. */
export function decodeXml(s: string): string {
  if (s.indexOf("&") < 0) return s;
  return s.replace(ENTITY_RE, (m, e: string) => {
    if (e.charCodeAt(0) === 0x23 /* # */) {
      const code = e.charCodeAt(1) === 0x78 /* x */ ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

/** Value of attribute `key` (given as ` name="`) inside el[from, to), decoded. */
function attr(el: string, from: number, to: number, key: string): string | undefined {
  const i = el.indexOf(key, from);
  if (i < 0 || i >= to) return undefined;
  const start = i + key.length;
  const end = el.indexOf('"', start);
  if (end < 0 || end > to) return undefined;
  return decodeXml(el.slice(start, end));
}

/** Raw (still encoded) value of attribute `key` inside el[from, to). */
function rawAttr(el: string, from: number, to: number, key: string): string | undefined {
  const i = el.indexOf(key, from);
  if (i < 0 || i >= to) return undefined;
  const start = i + key.length;
  const end = el.indexOf('"', start);
  return end < 0 || end > to ? undefined : el.slice(start, end);
}

// Dependency sections of a package.
const NONE = 0;
const PROVIDES = 1;
const REQUIRES = 2;
const RECOMMENDS = 3;
const SUPPLEMENTS = 4;
const ENHANCES = 5;
const OTHER = 6;

const SECTIONS: Record<string, number> = {
  "rpm:provides": PROVIDES,
  "rpm:requires": REQUIRES,
  "rpm:recommends": RECOMMENDS,
  "rpm:supplements": SUPPLEMENTS,
  "rpm:conflicts": OTHER,
  "rpm:obsoletes": OTHER,
  "rpm:suggests": OTHER,
  "rpm:enhances": ENHANCES,
};

/** Text content after the start tag ending at `gt`, decoded. */
function textAfter(el: string, gt: number): string {
  const end = el.indexOf("<", gt + 1);
  return decodeXml(el.slice(gt + 1, end < 0 ? el.length : end));
}

/** Decodes the %XX escapes of pattern package capabilities. */
const decodeHex = (s: string) =>
  s.replace(/%([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/**
 * The name in the version of a capability like "pattern() = <name>", in el[from, to). A name with a
 * dash is split like an edition, or its dashes are written as %2D.
 */
function nameInVersion(el: string, from: number, to: number): string {
  const ver = attr(el, from, to, ' ver="') ?? "";
  const rel = attr(el, from, to, ' rel="');
  return decodeHex(rel ? `${ver}-${rel}` : ver);
}

/**
 * Parses one `<package type="rpm">…</package>` element. Returns undefined for packages that are
 * skipped (source packages, filtered archs) and for malformed elements without a name.
 */
export function parsePackage(el: string, options: ParseOptions = {}): RawPackage | undefined {
  let name: string | undefined;
  let arch: string | undefined;
  let edition = "";
  let summary = "";
  let description = "";
  let url: string | undefined;
  let downloadSize = 0;
  let installSize = 0;
  let buildTime: number | undefined;
  let license = "";
  let sourceRpm: string | undefined;
  let patternName: string | undefined;
  let patternVisible: string | undefined;
  let productName: string | undefined;
  const provides: string[] = [];
  const requires: string[] = [];
  const recommends: string[] = [];
  const supplements: string[] = [];
  const enhances: string[] = [];
  let section = NONE;

  // The first tag is <package ...>; start after it.
  let pos = el.indexOf(">") + 1;
  for (;;) {
    const lt = el.indexOf("<", pos);
    if (lt < 0) break;
    const c1 = el.charCodeAt(lt + 1);
    if (c1 === 0x2f /* </ */) {
      // Inside a dependency section only self-closing rpm:entry tags occur, so the next end tag
      // closes the section.
      if (section !== NONE) section = NONE;
      pos = lt + 2;
      continue;
    }
    const gt = el.indexOf(">", lt);
    if (gt < 0) break;
    pos = gt + 1;
    if (c1 === 0x3f /* <? */ || c1 === 0x21 /* <! */) continue;

    // The hot path: dependency entries.
    if (section !== NONE && el.startsWith("rpm:entry ", lt + 1)) {
      if (section === OTHER) continue;
      const nameStart = el.indexOf(' name="', lt);
      if (nameStart < 0 || nameStart > gt) continue;
      const c = el.charCodeAt(nameStart + 7);
      if (c === 0x2f /* file path */) continue;
      if (c === 0x72 /* r */ && el.startsWith("rpmlib(", nameStart + 7)) continue;
      const entry = attr(el, nameStart, gt, ' name="');
      if (entry === undefined) continue;
      switch (section) {
        case PROVIDES:
          if (entry === "pattern()") patternName ??= nameInVersion(el, lt, gt) || undefined;
          else if (entry === "pattern-visible()") patternVisible ??= nameInVersion(el, lt, gt);
          else if (entry.startsWith("product(") && entry.length > 9) productName ??= entry.slice(8, -1);
          provides.push(entry);
          break;
        case REQUIRES:
          requires.push(entry);
          break;
        case RECOMMENDS:
          recommends.push(entry);
          break;
        case SUPPLEMENTS:
          supplements.push(entry);
          break;
        case ENHANCES:
          enhances.push(entry);
          break;
      }
      continue;
    }

    let e = lt + 1;
    while (e < gt) {
      const c = el.charCodeAt(e);
      if (c === 0x20 || c === 0x2f || c === 0x0a || c === 0x09 || c === 0x0d) break;
      e++;
    }
    const tag = el.slice(lt + 1, e);
    const selfClosing = el.charCodeAt(gt - 1) === 0x2f;
    const text = () => (selfClosing ? "" : textAfter(el, gt));

    switch (tag) {
      case "name":
        name = text();
        break;
      case "arch":
        arch = text();
        if (arch === "src" || arch === "nosrc") return undefined;
        if (options.acceptArch && !options.acceptArch(arch)) return undefined;
        break;
      case "version": {
        const epoch = rawAttr(el, lt, gt, ' epoch="');
        const ver = attr(el, lt, gt, ' ver="') ?? "";
        const rel = attr(el, lt, gt, ' rel="');
        edition = (epoch && epoch !== "0" ? `${epoch}:` : "") + ver + (rel ? `-${rel}` : "");
        break;
      }
      case "summary":
        summary = text();
        break;
      case "description":
        description = text();
        break;
      case "url": {
        const u = text();
        if (u) url = u;
        break;
      }
      case "time": {
        const t = Number(rawAttr(el, lt, gt, ' build="'));
        if (t > 0) buildTime = t;
        break;
      }
      case "size":
        downloadSize = Number(rawAttr(el, lt, gt, ' package="') ?? 0) || 0;
        installSize = Number(rawAttr(el, lt, gt, ' installed="') ?? 0) || 0;
        break;
      case "rpm:license":
        license = text();
        break;
      case "rpm:sourcerpm": {
        const s = text();
        if (s) sourceRpm = s;
        break;
      }
      default: {
        const s = SECTIONS[tag];
        if (s !== undefined && !selfClosing) section = s;
      }
    }
  }

  if (!name || !arch) return undefined;
  return {
    name,
    arch,
    edition,
    summary,
    description,
    url,
    downloadSize,
    installSize,
    buildTime,
    license,
    sourceRpm,
    provides,
    requires,
    recommends,
    supplements,
    enhances,
    patternName,
    patternVisible,
    productName,
  };
}

const PACKAGE_OPEN = "<package ";
const PACKAGE_CLOSE = "</package>";

/**
 * Splits a stream of text chunks into complete `<package type="rpm">` elements. Elements that
 * span chunk boundaries are carried over to the next push().
 */
export class PackageSplitter {
  private carry = "";
  private readonly onElement: (element: string) => void;

  constructor(onElement: (element: string) => void) {
    this.onElement = onElement;
  }

  push(chunk: string): void {
    const text = this.carry ? this.carry + chunk : chunk;
    let pos = 0;
    for (;;) {
      const start = text.indexOf(PACKAGE_OPEN, pos);
      if (start < 0) {
        // Keep a tail that may hold the beginning of "<package ".
        pos = Math.max(pos, text.length - PACKAGE_OPEN.length);
        break;
      }
      const end = text.indexOf(PACKAGE_CLOSE, start);
      if (end < 0) {
        pos = start;
        break;
      }
      const tagEnd = text.indexOf(">", start);
      const open = text.slice(start, tagEnd + 1);
      // Only rpm packages; createrepo writes exactly <package type="rpm">.
      if (open.includes('type="rpm"')) this.onElement(text.slice(start, end + PACKAGE_CLOSE.length));
      pos = end + PACKAGE_CLOSE.length;
    }
    this.carry = text.slice(pos);
  }

  /** Returns true if an incomplete element was left over (truncated input). */
  end(): boolean {
    const truncated = this.carry.includes(PACKAGE_OPEN);
    this.carry = "";
    return truncated;
  }
}

export class TruncatedPrimaryError extends Error {
  constructor(file: string) {
    super(`${file}: truncated metadata (incomplete <package> element at the end)`);
  }
}

function decompressor(file: string): Transform | undefined {
  // Larger output chunks mean fewer carry-over concatenations.
  const chunkSize = 256 * 1024;
  if (file.endsWith(".zst")) return zlib.createZstdDecompress({ chunkSize });
  if (file.endsWith(".gz")) return zlib.createGunzip({ chunkSize });
  return undefined;
}

/**
 * Streams a primary file (plain, .gz, .zst or .xz) and calls onPackage for every parsed package.
 * Returns the number of <package type="rpm"> elements seen (including skipped ones).
 */
export async function scanPrimary(
  file: string,
  onPackage: (pkg: RawPackage) => void,
  options: ParseOptions & { signal?: AbortSignal } = {},
): Promise<number> {
  let elements = 0;
  const splitter = new PackageSplitter((el) => {
    elements++;
    const pkg = parsePackage(el, options);
    if (pkg) onPackage(pkg);
  });
  const decoder = new StringDecoder("utf8");
  const consume = async (source: AsyncIterable<Buffer>) => {
    for await (const chunk of source) splitter.push(decoder.write(chunk));
    splitter.push(decoder.end());
  };

  const signal = options.signal;
  if (file.endsWith(".xz")) {
    const child = spawn("xz", ["-dc", file], { stdio: ["ignore", "pipe", "pipe"], signal });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    const exited = new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    await pipeline(child.stdout, consume, { signal });
    const code = await exited;
    if (code !== 0) throw new Error(`xz -dc ${file} failed (${code}): ${stderr.trim()}`);
  } else {
    const input = createReadStream(file, { highWaterMark: 1024 * 1024 });
    const d = decompressor(file);
    if (d) await pipeline(input, d, consume, { signal });
    else await pipeline(input, consume, { signal });
  }
  if (splitter.end()) throw new TruncatedPrimaryError(file);
  return elements;
}
