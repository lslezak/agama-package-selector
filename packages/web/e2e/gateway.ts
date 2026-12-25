// The gateway on the VM (§6a, §14): the data needs a login, plain HTTP from the network goes to HTTPS,
// Agama's page has our script although its file is unchanged, and the added time is small (§9).
// Needs no browser and changes nothing.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { networkInterfaces } from "node:os";
import { DATA_URL } from "@aps/shared";
import { check } from "./browser.ts";

const AGAMA = "http://127.0.0.1:9180";
const TAG = '<!-- agama-package-selector --><script defer src="packages/ui-extension.js"></script></head>';
/** §9: added time per request, p95. */
const BUDGET_MS = 2;
const ROUNDS = 400;

const auth = { Authorization: `Bearer ${readFileSync("/run/agama/token", "utf8").trim()}` };

function get(url: string, headers: http.OutgoingHttpHeaders = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const answer = (res: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    };
    // Agama's certificate is self-signed.
    const req = url.startsWith("https:")
      ? https.get(url, { headers, agent: false, rejectUnauthorized: false }, answer)
      : http.get(url, { headers, agent: false }, answer);
    req.on("error", reject);
  });
}

const remote = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && !a.internal && !a.address.startsWith("fe80:"))
  .map((a) => (a!.family === "IPv6" ? `[${a!.address}]` : a!.address));
const addresses = ["localhost", "127.0.0.1", "[::1]", ...remote];

for (const host of addresses) {
  const url = `https://${host}${DATA_URL}status.json`;
  check((await get(url)).status === 401, `${host}: no data without a login`);
  check((await get(url, { Authorization: "Bearer x" })).status === 401, `${host}: no data with a wrong token`);
  check((await get(url, auth)).status === 200, `${host}: data with the token`);
}
for (const host of remote) {
  const r = await get(`http://${host}/login?x=1`);
  check(
    r.status === 308 && r.headers.location === `https://${host}/login?x=1`,
    `http://${host} is redirected to ${r.headers.location}`,
  );
}
check((await get("http://localhost/api/ping")).status === 200, "plain HTTP works on the live system");
check((await get("http://localhost/packages/data/status.json", auth)).status === 404, "there is no static data");

const page = (await get("https://localhost/", { "Accept-Encoding": "gzip" })).body.toString();
check(page.split(TAG).length === 2, "Agama's page has the script tag");
check(!(await get(`${AGAMA}/`)).body.toString().includes(TAG), "Agama itself serves the page without it");
if (existsSync("/usr/bin/rpm")) {
  // Without the time of change: package managers and backups may restore the same content.
  const { stdout } = spawnSync("rpm", ["-V", "--nomtime", "agama-web-ui"], { encoding: "utf8" });
  check(stdout === "", `rpm -V agama-web-ui reports no changed file${stdout && `:\n${stdout}`}`);
}

/** Time of one GET /api/status after the other, in ms; both ways alternate, so that they see the same load. */
const times: Record<string, number[]> = { direct: [], gateway: [] };
for (let i = 0; i < ROUNDS; i++) {
  for (const [name, base] of [
    ["direct", AGAMA],
    ["gateway", "http://127.0.0.1"],
  ] as const) {
    const t0 = performance.now();
    await get(`${base}/api/status`, auth);
    times[name]!.push(performance.now() - t0);
  }
}
const p = (name: string, q: number) => times[name]!.sort((a, b) => a - b)[Math.floor(ROUNDS * q)]!;
const added = p("gateway", 0.95) - p("direct", 0.95);
check(
  added <= BUDGET_MS,
  `GET /api/status p50/p95: ${p("direct", 0.5).toFixed(2)}/${p("direct", 0.95).toFixed(2)} ms directly, ` +
    `${p("gateway", 0.5).toFixed(2)}/${p("gateway", 0.95).toFixed(2)} ms through the gateway`,
);
