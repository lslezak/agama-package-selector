#!/usr/bin/env node
// Reindex benchmark (SPECIFICATION.md §6.3 step 5, §9): runs the bundled daemon with --once and
// reports wall time and peak RSS (VmHWM from /proc).
//
//   node bench/reindex.mjs [--root <zypp root> | --fixture <repodata dir>] [--runs N] [-- extra daemon args]
//
// Without --root, a fake root is built from a repodata directory (default: the sources/repodata/ fixture)
// in a temporary directory. CI passes the current Tumbleweed metadata with --fixture.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const bundle = path.join(here, "../dist/indexer.mjs");

const args = process.argv.slice(2);
const sep = args.indexOf("--");
const extra = sep >= 0 ? args.slice(sep + 1) : [];
const own = sep >= 0 ? args.slice(0, sep) : args;
const opt = (name, def) => {
  const i = own.indexOf(name);
  return i >= 0 ? own[i + 1] : def;
};

const fixture = path.resolve(opt("--fixture", path.resolve(here, "../../../sources/repodata")));
const work = mkdtempSync(path.join(tmpdir(), "aps-bench-"));
let root = opt("--root");
if (!root) {
  root = path.join(work, "root");
  mkdirSync(path.join(root, "etc/zypp/repos.d"), { recursive: true });
  mkdirSync(path.join(root, "var/cache/zypp/raw/agama-0"), { recursive: true });
  writeFileSync(
    path.join(root, "etc/zypp/repos.d/agama-0.repo"),
    "[agama-0]\nenabled=1\nbaseurl=https://example.com/oss/\n",
  );
  symlinkSync(fixture, path.join(root, "var/cache/zypp/raw/agama-0/repodata"));
}
const runs = Number(opt("--runs", "3"));

function run(out) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    // The same node flags and malloc tuning as the systemd unit (§6.1).
    const nodeFlags = (process.env.NODE_FLAGS ?? "--max-semi-space-size=4 --max-old-space-size=256")
      .split(" ")
      .filter(Boolean);
    const child = spawn(process.execPath, [...nodeFlags, bundle, "--once", "--root", root, "--out", out, ...extra], {
      stdio: ["ignore", "pipe", "inherit"],
      env: { MALLOC_ARENA_MAX: "2", MALLOC_TRIM_THRESHOLD_: "131072", ...process.env },
    });
    let hwm = 0;
    const timer = setInterval(() => {
      try {
        const m = /VmHWM:\s+(\d+) kB/.exec(readFileSync(`/proc/${child.pid}/status`, "utf8"));
        if (m) hwm = Math.max(hwm, Number(m[1]) * 1024);
      } catch {
        // exited
      }
    }, 25);
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.on("error", reject);
    child.on("close", (code) => {
      clearInterval(timer);
      if (code !== 0) reject(new Error(`exit ${code}\n${stdout}`));
      else
        resolve({
          ms: Math.round(performance.now() - t0),
          peakRssMB: Math.round(hwm / 1e6),
          log: stdout.trim().split("\n").at(-1),
        });
    });
  });
}

try {
  for (let i = 0; i < runs; i++) {
    const out = path.join(work, `out-${i}`);
    const r = await run(out);
    console.log(JSON.stringify(r));
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
