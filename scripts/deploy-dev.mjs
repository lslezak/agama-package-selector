#!/usr/bin/env node
// Development deployment (SPECIFICATION.md §7.3): build everything, copy the page and the daemon
// to an Agama live system over SSH (as root), and (re)start the daemon as the §6.1 unit.
//
//   npm run deploy -- --host 192.168.1.117 [--no-build]
//
// Every deploy rewrites files on the live root, whose RAM is not freed until a reboot (§2.1):
// reboot the VM before memory measurements.

import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const host = opt("--host", process.env.AGAMA_HOST);
if (!host) {
  console.error("usage: npm run deploy -- --host <agama host> [--no-build]");
  process.exit(2);
}
const root = path.resolve(import.meta.dirname, "..");
const run = (cmd, argv, input) => {
  const r = spawnSync(cmd, argv, {
    cwd: root,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
    input,
  });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(" ")} failed with status ${r.status}`);
};
const ssh = (script, input) => run("ssh", ["-o", "StrictHostKeyChecking=accept-new", `root@${host}`, script], input);

if (!args.includes("--no-build")) run("npm", ["run", "build"]);

const WEB_UI = "/usr/share/agama/web_ui";
const LIB = "/usr/lib/agama-package-selector";
const page = execFileSync("tar", ["czf", "-", "-C", "packages/web/dist", "."], {
  cwd: root,
  maxBuffer: 64 * 1024 * 1024,
});
const daemon = execFileSync("tar", ["czf", "-", "-C", "packages/indexer/dist", "indexer.mjs"], { cwd: root });

console.log(`deploying the page to ${host}:${WEB_UI}/packages`);
// Keep the data symlink; replace everything else.
ssh(
  `set -e; mkdir -p ${WEB_UI}/packages; cd ${WEB_UI}/packages; find . -mindepth 1 -maxdepth 1 ! -name data -exec rm -rf {} +; tar xzf -`,
  page,
);

console.log(`deploying the daemon to ${host}:${LIB}`);
ssh(`set -e; mkdir -p ${LIB}; tar xzf - -C ${LIB}`, daemon);

// The unit of §6.1.
const unit = [
  "systemd-run --unit=agama-package-selector --collect",
  "-p Type=exec -p Restart=on-failure -p RestartSec=5",
  "-p Nice=10 -p IOSchedulingClass=idle -p MemoryMax=1G",
  "-p ProtectHome=yes -p PrivateTmp=yes",
  "-p RuntimeDirectory=agama-package-selector -p RuntimeDirectoryPreserve=restart",
  "-p 'Environment=MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072'",
  `/usr/bin/node --max-semi-space-size=4 --max-old-space-size=256 ${LIB}/indexer.mjs`,
].join(" ");
console.log("restarting agama-package-selector");
ssh(
  `systemctl stop agama-package-selector 2>/dev/null; systemctl reset-failed agama-package-selector 2>/dev/null; ${unit} && sleep 5 && journalctl -u agama-package-selector -o cat --no-pager -n 5`,
);
console.log(`done: https://${host}/packages/`);
