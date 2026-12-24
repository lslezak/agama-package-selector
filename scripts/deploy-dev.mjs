#!/usr/bin/env node
// Development deployment (SPECIFICATION.md §7.3): build everything, copy the page and the daemon
// to an Agama live system over SSH (as root), and (re)start the daemon as the §6.1 unit.
//
//   npm run deploy -- --host 192.168.1.117 [--port 2222] [--no-build]
//
// --port is the SSH port, for a VM behind a port forwarding. AGAMA_HOST and AGAMA_SSH_PORT in the
// environment do the same.
//
// Every deploy rewrites files on the live root, whose RAM is not freed until a reboot (§2.1):
// reboot the VM before memory measurements.

import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { sshTargetOrExit } from "./lib/ssh-target.mjs";
import { systemdRunCommand, UNIT_NAME } from "./lib/unit.mjs";

const { host, port, sshArgs, flags } = sshTargetOrExit(
  "npm run deploy -- --host <agama host> [--port <SSH port>] [--no-build]",
  { flags: ["no-build"] },
);
const root = path.resolve(import.meta.dirname, "..");
const run = (cmd, argv, input) => {
  const r = spawnSync(cmd, argv, {
    cwd: root,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
    input,
  });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(" ")} failed with status ${r.status}`);
};
const ssh = (script, input) => run("ssh", [...sshArgs, script], input);

if (!flags.has("no-build")) run("npm", ["run", "build"]);

const WEB_UI = "/usr/share/agama/web_ui";
const LIB = "/usr/lib/agama-package-selector";
// The page plus the summary-page card next to it (§8.9).
const page = execFileSync(
  "tar",
  [
    "czf",
    "-",
    "-C",
    path.join(root, "packages/web/dist"),
    ".",
    "-C",
    path.join(root, "packages/ui-extension/dist"),
    "ui-extension.js",
    "ui-extension",
  ],
  {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  },
);
const daemon = execFileSync("tar", ["czf", "-", "-C", "packages/indexer/dist", "indexer.mjs"], { cwd: root });

console.log(`deploying the page to ${host}:${WEB_UI}/packages`);
// Keep the data symlink; replace everything else.
ssh(
  `set -e; mkdir -p ${WEB_UI}/packages; cd ${WEB_UI}/packages; find . -mindepth 1 -maxdepth 1 ! -name data -exec rm -rf {} +; tar xzf -`,
  page,
);

console.log(`deploying the daemon to ${host}:${LIB}`);
ssh(`set -e; mkdir -p ${LIB}; tar xzf - -C ${LIB}`, daemon);

// The unit of §6.1: a transient one, unless the DUD RPM installed the static unit (§7.2).
const unitFile = `/usr/lib/systemd/system/${UNIT_NAME}.service`;
console.log(`restarting ${UNIT_NAME}`);
ssh(
  [
    `if [ -e ${unitFile} ]; then systemctl restart ${UNIT_NAME};`,
    `else systemctl stop ${UNIT_NAME} 2>/dev/null; systemctl reset-failed ${UNIT_NAME} 2>/dev/null; ${systemdRunCommand()}; fi`,
    `&& sleep 5 && journalctl -u ${UNIT_NAME} -o cat --no-pager -n 5`,
  ].join(" "),
);
// With a forwarded SSH port the HTTPS port is most likely another one, too.
console.log(port ? `done: /packages/ on the web server of ${host}` : `done: https://${host}/packages/`);
