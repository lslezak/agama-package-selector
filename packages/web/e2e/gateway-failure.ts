// A failing gateway on the VM (§6a.6, §14): kill -9 during requests, and a gateway that fails at every start
// and is then repaired. The sockets must stay open and every waiting request must be answered. Open
// WebSockets are cut, so do not run it while somebody uses the installer. Only on request.
//
// Environment: BROKEN_S, how long the gateway stays broken (default 60 s).

import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { networkInterfaces } from "node:os";
import { check } from "./browser.ts";

const UNIT = "agama-package-selector-gateway";
const PROGRAM = "/usr/lib/agama-package-selector/gateway.mjs";
const BACKUP = `${PROGRAM}.e2e-backup`;
const BROKEN_MS = Number(process.env.BROKEN_S ?? 60) * 1000;
/** §9: how long a crash may delay a local request. */
const BUDGET_MS = 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const systemctl = (...args: string[]) => execFileSync("systemctl", args, { encoding: "utf8" }).trim();
const property = (unit: string, name: string) => systemctl("show", unit, "-p", name, "--value");
const kill = () => systemctl("kill", "-s", "KILL", `${UNIT}.service`);
const anonymousMiB = () => {
  const status = readFileSync(`/proc/${property(`${UNIT}.service`, "MainPID")}/status`, "utf8");
  return Math.round(Number(/^RssAnon:\s+(\d+)/m.exec(status)![1]) / 1024);
};

/** The status and the time of a request on a new connection. */
function request(url: string): Promise<{ status: number | string; ms: number }> {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const done = (status: number | string) => resolve({ status, ms: performance.now() - t0 });
    const answer = (res: http.IncomingMessage) => res.resume().on("end", () => done(res.statusCode!));
    const req = url.startsWith("https:")
      ? https.get(url, { agent: false, rejectUnauthorized: false }, answer)
      : http.get(url, { agent: false }, answer);
    req.on("error", (e: NodeJS.ErrnoException) => done(e.code ?? e.message));
  });
}

// 1. Crashes. A connection that the gateway had already accepted is cut: that is expected (§6a.6), but
// no new connection may fail.
const results: { status: number | string; ms: number }[] = [];
let crashes = 0;
let running = true;
const load = (async () => {
  while (running) {
    results.push(await request("http://localhost/api/ping"));
    await sleep(20);
  }
})();
for (; crashes < 5; crashes++) {
  await sleep(1500);
  kill();
}
await sleep(1500);
running = false;
await load;
const failed = results.filter((r) => r.status !== 200);
const refused = failed.filter((r) => r.status === "ECONNREFUSED");
const slowest = Math.max(...results.map((r) => r.ms));
check(refused.length === 0, `${crashes} crashes: no connection of ${results.length} was refused`);
check(failed.length <= crashes, `${failed.length} requests in progress were cut`);
check(slowest <= BUDGET_MS, `the slowest request took ${Math.round(slowest)} ms`);

// 2. A gateway that fails at every start.
const address = Object.values(networkInterfaces())
  .flat()
  .find((a) => a && !a.internal && a.family === "IPv4")?.address;
copyFileSync(PROGRAM, BACKUP);
try {
  writeFileSync(PROGRAM, "process.exit(1);\n");
  const restarts = Number(property(`${UNIT}.service`, "NRestarts"));
  kill();
  await sleep(2000);
  const waiting = [
    request("http://localhost/api/ping"),
    request("https://127.0.0.1/api/ping"),
    ...(address ? [request(`https://${address}/api/ping`)] : []),
  ];
  // The CLI has its own time limits, which are longer than this test.
  const cli = new Promise<number | null>((resolve) =>
    spawn("agama", ["config", "show"], { stdio: "ignore", env: { ...process.env, HOME: "/root" } }).on("exit", resolve),
  );
  const end = Date.now() + BROKEN_MS;
  while (Date.now() < end) {
    await sleep(1000);
    if (property(`${UNIT}.socket`, "ActiveState") !== "active") throw new Error("systemd closed the sockets");
  }
  const count = Number(property(`${UNIT}.service`, "NRestarts")) - restarts;
  check(count > 3, `the socket stays active for ${BROKEN_MS / 1000} s with ${count} failed starts`);
  copyFileSync(BACKUP, PROGRAM);
  const t0 = Date.now();
  const answers = await Promise.all(waiting);
  const took = Date.now() - t0;
  check(
    answers.every((r) => r.status === 200),
    `${answers.length} waiting requests were answered ${took} ms after the repair (${answers.map((r) => r.status).join(", ")})`,
  );
  check(took <= 2 * BUDGET_MS, "which is within 2 s");
  check((await cli) === 0, "the waiting agama CLI succeeded");
} finally {
  renameSync(BACKUP, PROGRAM);
}

// 3. No memory growth.
const before = anonymousMiB();
for (let i = 0; i < 2000; i++) await request("http://localhost/");
const after = anonymousMiB();
check(after <= 40, `memory (RssAnon): ${before} MiB, ${after} MiB after 2000 requests`);
