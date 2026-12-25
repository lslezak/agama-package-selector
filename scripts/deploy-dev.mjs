#!/usr/bin/env node
// Development deployment (SPECIFICATION.md §7.3): build everything, copy the page, the daemon and the
// gateway to an Agama live system over SSH (as root), and (re)start the daemon as the §6.1 unit.
//
//   npm run deploy -- --host 192.168.1.117 [--port 2222] [--no-build]
//
// --port is the SSH port, for a VM behind a port forwarding. AGAMA_HOST and AGAMA_SSH_PORT in the
// environment do the same.
//
// The first deployment to a system puts the gateway in front of Agama's web server (§6a.2). This
// RESETS THE INSTALLER, like bootstrap.sh. Later ones restart only the daemon and the gateway.
//
// Every deploy rewrites files on the live root, whose RAM is not freed until a reboot (§2.1):
// reboot the VM before memory measurements.

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderUnit } from "./lib/assets.mjs";
import { projectUrl } from "./lib/project-url.mjs";
import { sshTargetOrExit } from "./lib/ssh-target.mjs";
import { GATEWAY_UNIT, PROGRAMS, systemdRunCommand, UNIT_NAME } from "./lib/unit.mjs";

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
const staging = mkdtempSync(path.join(tmpdir(), "aps-deploy-"));
let programs;
try {
  for (const file of PROGRAMS) cpSync(path.join(root, file), path.join(staging, path.basename(file)));
  writeFileSync(path.join(staging, GATEWAY_UNIT), renderUnit(GATEWAY_UNIT, projectUrl()));
  programs = execFileSync("tar", ["czf", "-", "-C", staging, "."]);
} finally {
  rmSync(staging, { recursive: true, force: true });
}

console.log(`deploying the page to ${host}:${WEB_UI}/packages`);
ssh(
  `set -e; mkdir -p ${WEB_UI}/packages; cd ${WEB_UI}/packages; find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +; tar xzf - --touch --no-same-owner`,
  page,
);

console.log(`deploying the daemon and the gateway to ${host}:${LIB}`);
ssh(`set -e; mkdir -p ${LIB}; tar xzf - --touch --no-same-owner --no-overwrite-dir -C ${LIB}`, programs);

// The unit of §6.1: a transient one, unless the DUD RPM installed the static unit (§7.2).
const unitFile = `/usr/lib/systemd/system/${UNIT_NAME}.service`;
console.log(`restarting ${UNIT_NAME}`);
ssh(
  [
    `if [ -e ${unitFile} ]; then systemctl restart ${UNIT_NAME};`,
    `else systemctl stop ${UNIT_NAME} 2>/dev/null; systemctl reset-failed ${UNIT_NAME} 2>/dev/null; ${systemdRunCommand()}; fi`,
  ].join(" "),
);

// The gateway (§6a.2). `systemctl is-active` finds the switch unit as long as it restarts Agama.
console.log("setting up the gateway");
ssh(`
  if [ -e /run/systemd/system/agama-web-server.service.d/50-agama-package-selector.conf ]; then
    [ ! -e /run/systemd/system/${GATEWAY_UNIT} ] || cp ${LIB}/${GATEWAY_UNIT} /run/systemd/system/
    systemctl daemon-reload
    systemctl restart ${GATEWAY_UNIT} || exit 1
  else
    echo "the first deployment: RESTARTING AGAMA'S WEB SERVER, which resets the installer"
    sh ${LIB}/boot-options.sh
    sh ${LIB}/gateway-setup.sh --restart || exit 1
    while systemctl is-active --quiet ${UNIT_NAME}-switch.service; do sleep 0.2; done
  fi
  for i in $(seq 100); do
    curl -skf -o /dev/null https://localhost/api/ping && ready=1 && break
    sleep 0.1
  done
  journalctl -u ${UNIT_NAME} -u ${GATEWAY_UNIT} -o cat --no-pager -n 8
  [ -n "$ready" ] || { echo "Agama does not answer through the gateway"; exit 1; }
`);
// With a forwarded SSH port the HTTPS port is most likely another one, too.
console.log(port ? `done: /packages/ on the web server of ${host}` : `done: https://${host}/packages/`);
