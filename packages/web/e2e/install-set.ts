// M4 exit check (§15): the installation set is shown ≤ 1 s after Agama finishes the proposal in
// exact mode (inst.solver_testcase=1), ≤ 3 s with the zypper estimate. Runs on the VM as root: it
// listens to Agama's events itself (token from /run/agama/token) and changes the selection
// through the API, then measures from TaskFinished{software_config} to the new summary on the page.

import { readFileSync } from "node:fs";
import { DATA_URL, type DaemonStatus } from "@aps/shared";
import { check, launch, login, logout, openPage, rowNames, search } from "./browser.ts";

const ROUNDS = Number(process.env["ROUNDS"] ?? 4);
const SELECTIONS = [["mc"], ["mc", "htop"], ["htop"], ["vim", "tmux"], ["emacs-nox"]];

const token = readFileSync("/run/agama/token", "utf8").trim();
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
const api = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(`http://localhost/api/${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as unknown) : null };
};

/** Resolves with the time of the next TaskFinished{software_config}. */
function nextProposalEnd(): { done: Promise<number>; close: () => void } {
  const ws = new WebSocket("ws://localhost/api/ws", { headers: { Authorization: `Bearer ${token}` } } as never);
  let close = () => ws.close();
  const done = new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no TaskFinished{software_config} within 60 s")), 60_000);
    close = () => {
      clearTimeout(timer);
      ws.close();
    };
    ws.onmessage = (m) => {
      const e = JSON.parse(String(m.data)) as { type: string; task?: { name: string } };
      if (e.type === "TaskFinished" && e.task?.name === "software_config") {
        clearTimeout(timer);
        resolve(Date.now());
        ws.close();
      }
    };
  });
  return { done, close };
}

const browser = await launch();
const { page, log } = await openPage(browser);
const original = (await api("config")).body;
try {
  await logout(page);
  await login(page);
  const status = (await page.evaluate(
    (url) => fetch(url, { cache: "no-store" }).then((r) => r.json()),
    `${DATA_URL}status.json`,
  )) as DaemonStatus;
  const exact = status.estimateSource === "agama-testcase";
  const budget = exact ? 1000 : 3000;
  console.log(`mode: ${status.estimateSource} (budget ${budget} ms)`);
  const summary = () => page.evaluate(() => document.querySelector(".aps-install-set-link")?.textContent ?? null);
  // The text alone does not tell two sets of the same size apart.
  const shownSet = () =>
    page.evaluate(() => document.querySelector<HTMLElement>(".aps-install-set")?.dataset["estimate"] ?? null);
  await page.waitForFunction(() => document.querySelector(".aps-install-set-link"), { timeout: 30_000 });
  check(true, `the summary shows "${await summary()}"`);

  const latencies: number[] = [];
  // Every round changes the selection: start with one that differs from the current config.
  const current = JSON.stringify((original as { software?: { packages?: string[] } }).software?.packages ?? []);
  const first = SELECTIONS.findIndex((p) => JSON.stringify(p) !== current);
  for (let i = first; i < first + ROUNDS; i++) {
    const packages = SELECTIONS[i % SELECTIONS.length]!;
    const before = await shownSet();
    const listener = nextProposalEnd();
    await new Promise((r) => setTimeout(r, 200)); // the WebSocket connects
    const patched = await api("config", "PATCH", { update: { software: { packages } } });
    if (patched.status !== 200) throw new Error(`PATCH: ${patched.status}`);
    const finished = await listener.done;
    await page.waitForFunction(
      (b) => (document.querySelector<HTMLElement>(".aps-install-set")?.dataset["estimate"] ?? b) !== b,
      {
        timeout: 30_000,
        polling: 20,
      },
      before,
    );
    const shown = Date.now();
    latencies.push(shown - finished);
    console.log(`  [${packages.join(", ")}] ${await summary()}: ${shown - finished} ms after TaskFinished`);
  }
  const max = Math.max(...latencies);
  check(max <= budget, `shown at most ${max} ms after the proposal (budget ${budget} ms)`);

  // The set in the table: a dependency of the last selection has the icon of automatic packages.
  await page.goto(page.url().replace(/#.*$/, "") + "#status=selected,auto");
  await page.reload();
  await page.waitForSelector(".aps-table tbody tr.aps-row", { timeout: 30_000 });
  await search(page, "");
  const count = await page.$eval(".aps-count", (e) => e.textContent ?? "");
  const set = /[\d,]+(?= packages)/.exec((await summary()) ?? "")?.[0];
  check(count.startsWith(`Showing ${set} of`), `the selected and automatic packages are the set (${count})`);
  await search(page, "glibc");
  const glibc = await page
    .$eval('tr.aps-row[data-name="glibc"]', (r) => r.querySelector("input")?.title ?? "")
    .catch(() => "");
  check(
    glibc === "Installed automatically",
    `glibc is marked as installed automatically (${(await rowNames(page)).length} rows)`,
  );

  check(log.errors.length === 0, `no console errors${log.errors.length ? `:\n${log.errors.join("\n")}` : ""}`);
} finally {
  console.log("restored the config:", (await api("config", "PUT", original)).status);
  await browser.close();
}
