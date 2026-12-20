// M2 benchmark gate (§8.4, §9): search latency p95 ≤ 50 ms in Firefox on the VM, measured as the
// round trip page → worker → page ("aps-search" performance measures), over typical and
// worst-case queries.

import { launch, login, openPage, search } from "./browser.ts";

const QUERIES = [
  "htop",
  "vim",
  "lib",
  "python3",
  "kernel-default",
  "process viewer",
  "a",
  "e",
  "zzzz",
  "*-devel",
  "name:gtk",
  "server",
  "office",
  "firefox",
  "lang",
];
const ROUNDS = Number(process.env.ROUNDS ?? 4);
const LIMIT_MS = 50;

const browser = await launch();
try {
  const { page } = await openPage(browser);
  await login(page);

  // Page load (§9): first contentful paint and "index loaded, table interactive", measured from
  // the navigation start of a reload (the browser cache holds the app, not the data: status and
  // manifest are fetched with no-store, generation files are cacheable).
  const loads: { fcp: number; table: number }[] = [];
  for (let i = 0; i < 3; i++) {
    await page.reload();
    const table = await page
      .waitForFunction(() => document.querySelector(".aps-table tbody tr.aps-row") && performance.now(), {
        timeout: 30_000,
        polling: 10,
      })
      .then((h) => h.jsonValue() as Promise<number>);
    const fcp = await page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1);
    loads.push({ fcp: Math.round(fcp), table: Math.round(table) });
  }
  console.log(JSON.stringify({ load: loads }));

  const t0 = Date.now();
  await page.evaluate(() => performance.clearMeasures("aps-search"));
  for (let round = 0; round < ROUNDS; round++) {
    for (const q of QUERIES) await search(page, q);
  }
  const ms = await page.evaluate(() => performance.getEntriesByName("aps-search").map((e) => e.duration));
  ms.sort((a, b) => a - b);
  const pct = (p: number) => ms[Math.min(ms.length - 1, Math.floor(ms.length * p))]!;
  const result = {
    queries: ms.length,
    p50: +pct(0.5).toFixed(1),
    p95: +pct(0.95).toFixed(1),
    max: +ms.at(-1)!.toFixed(1),
    wallSeconds: Math.round((Date.now() - t0) / 1000),
  };
  console.log(JSON.stringify(result));
  if (result.p95 > LIMIT_MS) {
    console.error(`FAIL: p95 ${result.p95} ms > ${LIMIT_MS} ms`);
    process.exitCode = 1;
  } else console.log(`ok - search p95 ${result.p95} ms ≤ ${LIMIT_MS} ms`);
} finally {
  await browser.close();
}
