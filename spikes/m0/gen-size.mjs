#!/usr/bin/env node
// M0 spike: build one data generation in the formats of SPECIFICATION.md §5.3-§5.5
// from rpm-md primary files, write it gzipped (level 9) and report the sizes.
//
// Usage: node gen-size.mjs <out-dir> <alias>=<primary.xml[.zst|.gz]> [...]
//   --no-deps   omit requires/recommends/supplements/provides from the details (§5 fallback)
//   --level=N   gzip level (default 9)
//   --archs=a,b keep only these archs (e.g. noarch,x86_64,i586,i686)
//
// This is throw-away spike code: whole-buffer parsing, no streaming (the real indexer streams).

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const args = process.argv.slice(2);
const noDeps = args.includes("--no-deps");
const level = Number(args.find((a) => a.startsWith("--level="))?.slice(8) ?? 9);
const [outDir, ...inputs] = args.filter((a) => !a.startsWith("--"));
if (!outDir || inputs.length === 0) {
  console.error("usage: gen-size.mjs <out-dir> <alias>=<primary> [...] [--no-deps]");
  process.exit(2);
}

const t0 = performance.now();
let peakRss = 0;
const sampleRss = () => (peakRss = Math.max(peakRss, process.memoryUsage.rss()));
const rssTimer = setInterval(sampleRss, 20);

// Yields the text of each <package type="rpm"> element. The decompressed buffer is sliced per
// package because a large primary (Leap 16.0: > 512 MB) exceeds V8's maximum string length.
function* packageBlocks(file) {
  let buf = fs.readFileSync(file);
  if (file.endsWith(".zst")) buf = zlib.zstdDecompressSync(buf, { maxOutputLength: 2 ** 32 - 1 });
  else if (file.endsWith(".gz")) buf = zlib.gunzipSync(buf, { maxOutputLength: 2 ** 32 - 1 });
  sampleRss();
  const open = Buffer.from('<package type="rpm">');
  const close = Buffer.from("</package>");
  for (let i = buf.indexOf(open); i >= 0; ) {
    const end = buf.indexOf(close, i);
    yield buf.toString("utf8", i + open.length, end);
    i = buf.indexOf(open, end);
  }
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s) =>
  s.indexOf("&") < 0
    ? s
    : s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (m, e) =>
        e[0] === "#"
          ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
          : (ENT[e] ?? m),
      );

const tag = (b, t) => {
  const m = b.match(new RegExp(`<${t}(?: [^>]*)?>([\\s\\S]*?)</${t}>`));
  return m ? decode(m[1]) : undefined;
};
const attr = (b, t, a) => {
  const m = b.match(new RegExp(`<${t}\\b[^>]*\\b${a}="([^"]*)"`));
  return m ? decode(m[1]) : undefined;
};
function entries(b, section) {
  const m = b.match(new RegExp(`<rpm:${section}>([\\s\\S]*?)</rpm:${section}>`));
  if (!m) return [];
  const out = [];
  for (const e of m[1].matchAll(/<rpm:entry ([^>]*)\/>/g)) {
    const name = decode(e[1].match(/name="([^"]*)"/)[1]);
    const ver = e[1].match(/ver="([^"]*)"/);
    out.push({ name, ver: ver ? decode(ver[1]) : undefined });
  }
  return out;
}

const pkgs = [];
const repos = [];
const archCount = {};
const archArg = args.find((a) => a.startsWith("--archs="));
const archFilter = archArg ? new Set(archArg.slice(8).split(",")) : undefined;
for (const [id, input] of inputs.entries()) {
  const [alias, file] = input.split("=");
  repos.push({ id, alias, file });
  let count = 0;
  for (const b of packageBlocks(file)) {
    const arch = tag(b, "arch");
    archCount[arch] = (archCount[arch] ?? 0) + 1;
    if (arch === "src" || arch === "nosrc") continue;
    if (archFilter && !archFilter.has(arch)) continue;
    const epoch = attr(b, "version", "epoch");
    const edition =
      (epoch && epoch !== "0" ? `${epoch}:` : "") +
      `${attr(b, "version", "ver")}-${attr(b, "version", "rel")}`;
    pkgs.push({
      name: tag(b, "name"),
      arch,
      edition,
      repo: id,
      summary: tag(b, "summary") ?? "",
      description: tag(b, "description") ?? "",
      url: tag(b, "url") || undefined,
      downloadSize: Number(attr(b, "size", "package") ?? 0),
      installSize: Number(attr(b, "size", "installed") ?? 0),
      buildTime: Number(attr(b, "time", "build") ?? 0) || undefined,
      license: tag(b, "rpm:license") ?? "",
      sourceRpm: tag(b, "rpm:sourcerpm") || undefined,
      provides: entries(b, "provides"),
      requires: entries(b, "requires"),
      recommends: entries(b, "recommends"),
      supplements: entries(b, "supplements"),
    });
    count++;
  }
  repos[id].packageCount = count;
}
const tParsed = performance.now();

// sort: name (byte order), repo priority (all 99 here, so repo id), edition descending (string; spike only)
const byteCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
pkgs.sort((a, b) => byteCmp(a.name, b.name) || a.repo - b.repo || byteCmp(b.edition, a.edition));

const intern = () => {
  const list = [];
  const map = new Map();
  return { list, id: (s) => (map.has(s) ? map.get(s) : (map.set(s, list.length), list.push(s) - 1)) };
};
const archs = intern();
const licenses = intern();

const flagsOf = (p) =>
  (p.provides.some((e) => e.name === "pattern()") ? 1 : 0) |
  (/-debug(info|source)$/.test(p.name) ? 2 : 0) |
  (/-devel(-|$)/.test(p.name) ? 4 : 0) |
  (/-(lang|doc)$/.test(p.name) ? 8 : 0) |
  (/-(32|64)bit$/.test(p.name) ? 16 : 0);

const index = {
  formatVersion: 1,
  generation: "spike",
  count: pkgs.length,
  archs: archs.list,
  licenses: licenses.list,
  name: [], edition: [], arch: [], repo: [], summary: [],
  installSize: [], downloadSize: [], license: [], flags: [],
};
for (const p of pkgs) {
  index.name.push(p.name);
  index.edition.push(p.edition);
  index.arch.push(archs.id(p.arch));
  index.repo.push(p.repo);
  index.summary.push(p.summary);
  index.installSize.push(p.installSize);
  index.downloadSize.push(p.downloadSize);
  index.license.push(licenses.id(p.license));
  index.flags.push(flagsOf(p));
}

const fnv1a32 = (s) => {
  let h = 0x811c9dc5;
  for (const byte of Buffer.from(s, "utf8")) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h;
};
const capNames = (list, cap, isProvides) => {
  const out = [];
  const seen = new Set();
  for (const { name } of list) {
    if (name.startsWith("/") || name.startsWith("rpmlib(")) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= cap) break;
  }
  return out.length ? out : undefined;
};
const shards = Array.from({ length: 256 }, () => ({}));
for (const p of pkgs) {
  const d = {
    edition: p.edition, arch: p.arch, repo: p.repo,
    description: p.description, url: p.url, sourceRpm: p.sourceRpm, buildTime: p.buildTime,
  };
  if (!noDeps) {
    d.requires = capNames(p.requires, 200);
    d.recommends = capNames(p.recommends, 200);
    d.supplements = capNames(p.supplements, 200);
    d.provides = capNames(p.provides, 50, true);
  }
  ((shards[fnv1a32(p.name) % 256][p.name] ??= [])).push(d);
}

// patterns (§5.5): requires/recommends resolved to package names present in the index
const names = new Set(pkgs.map((p) => p.name));
const patterns = {};
for (const p of pkgs) {
  const pat = p.provides.find((e) => e.name === "pattern()" && e.ver);
  if (!pat) continue;
  const resolve = (l) => [...new Set(l.map((e) => e.name).filter((n) => names.has(n)))];
  patterns[pat.ver] ??= { package: p.name, requires: resolve(p.requires), recommends: resolve(p.recommends) };
}
const tBuilt = performance.now();

// write gzipped only
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, "details"), { recursive: true });
const stats = { files: 0, plain: 0, gz: 0, pages: 0 };
const per = {};
function write(rel, obj, group) {
  const json = Buffer.from(JSON.stringify(obj));
  const gz = zlib.gzipSync(json, { level });
  fs.writeFileSync(path.join(outDir, rel + ".gz"), gz);
  stats.files++;
  stats.plain += json.length;
  stats.gz += gz.length;
  stats.pages += Math.ceil(gz.length / 4096); // tmpfs allocates whole pages
  per[group] ??= { files: 0, plain: 0, gz: 0, maxGz: 0 };
  Object.assign(per[group], {
    files: per[group].files + 1,
    plain: per[group].plain + json.length,
    gz: per[group].gz + gz.length,
    maxGz: Math.max(per[group].maxGz, gz.length),
  });
}
write("index.json", index, "index");
for (let i = 0; i < 256; i++) write(`details/${i.toString(16).padStart(2, "0")}.json`, shards[i], "details");
write("patterns.json", patterns, "patterns");
const tWritten = performance.now();
clearInterval(rssTimer);
sampleRss();

const MB = (n) => (n / 1e6).toFixed(2) + " MB";
const KB = (n) => (n / 1e3).toFixed(0) + " KB";
console.log(JSON.stringify({ repos: repos.map(({ alias, packageCount }) => ({ alias, packageCount })), variants: pkgs.length, names: names.size, patterns: Object.keys(patterns).length, noDeps, archCount }));
for (const [g, s] of Object.entries(per))
  console.log(`${g.padEnd(8)} files=${String(s.files).padStart(3)} plain=${MB(s.plain).padStart(10)} gz=${MB(s.gz).padStart(9)} avgGz=${KB(s.gz / s.files).padStart(7)} maxGz=${KB(s.maxGz).padStart(7)}`);
console.log(`total    files=${stats.files} plain=${MB(stats.plain)} gz=${MB(stats.gz)} tmpfs(4 KiB pages)=${MB(stats.pages * 4096)}`);
console.log(`time parse=${((tParsed - t0) / 1000).toFixed(2)}s build=${((tBuilt - tParsed) / 1000).toFixed(2)}s write(gzip -${level})=${((tWritten - tBuilt) / 1000).toFixed(2)}s peakRSS=${MB(peakRss)}`);
