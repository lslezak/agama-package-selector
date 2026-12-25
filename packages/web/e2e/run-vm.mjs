#!/usr/bin/env node
// Runs the browser checks on an Agama VM (§14): bundles e2e/*.ts with puppeteer-core, copies them
// over SSH (as root) and runs them there against the VM's own Firefox and https://localhost.
//
//   npm run e2e -- --host 192.168.1.117 [smoke] [select-apply] [search-bench] [install-set] [ui-extension]
//                                       [gateway] [extra-repo] [screenshots]
//   npm run e2e -- --host 192.168.1.117 gateway-failure   (cuts the connections of all users)
//   npm run e2e -- --host 192.168.1.117 install-release   (DESTRUCTIVE: starts a real installation)
//
// Add --port 2222 when the SSH server is on another port, e.g. behind a port forwarding.
// Deploy the page and the daemon first (npm run deploy). Environment: AGAMA_HOST, AGAMA_SSH_PORT,
// AGAMA_PASSWORD (default "agama"), ROUNDS for search-bench and install-set. install-set measures
// exact mode when the VM was booted with inst.solver_testcase=1 (budget 1 s), the zypper estimate
// otherwise (3 s).

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { sshTargetOrExit } from "../../../scripts/lib/ssh-target.mjs";

const { sshArgs: ssh, positionals: tests } = sshTargetOrExit(
  "npm run e2e -- --host <agama host> [--port <SSH port>] [test…]",
  { allowPositionals: true },
);
const dir = import.meta.dirname;
const out = path.join(dir, "../e2e-dist");
const entries = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "browser.ts");
const run = (cmd, argv, opts = {}) => {
  const r = spawnSync(cmd, argv, { stdio: "inherit", ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

run("npx", [
  "esbuild",
  ...entries.map((f) => path.join(dir, f)),
  "--bundle",
  "--platform=node",
  "--format=esm",
  "--target=node24",
  `--outdir=${out}`,
  "--out-extension:.js=.mjs",
  "--log-level=warning",
  '--banner:js=import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
]);
const remote = "/run/aps-e2e";
const tar = spawnSync("tar", ["czf", "-", "-C", out, "."], { maxBuffer: 64 * 1024 * 1024 });
run("ssh", [...ssh, `rm -rf ${remote}; mkdir -p ${remote}; tar xzf - -C ${remote}`], {
  input: tar.stdout,
  stdio: ["pipe", "inherit", "inherit"],
});
const env = `AGAMA_PASSWORD=${JSON.stringify(process.env.AGAMA_PASSWORD ?? "agama")} ROUNDS=${process.env.ROUNDS ?? 4} BROKEN_S=${process.env.BROKEN_S ?? 60}`;
let failed = false;
for (const t of tests.length
  ? tests
  : ["smoke", "select-apply", "search-bench", "install-set", "ui-extension", "gateway"]) {
  console.log(`== ${t}`);
  const r = spawnSync("ssh", [...ssh, `cd ${remote} && ${env} node ${t}.mjs`], { stdio: "inherit" });
  failed ||= r.status !== 0;
}
spawnSync("ssh", [...ssh, `rm -rf ${remote}`], { stdio: "inherit" });
process.exit(failed ? 1 : 0);
