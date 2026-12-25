// Extra repository (§8.7, §14): adding one through PATCH /api/config makes the daemon publish a new
// generation, and the open page swaps it in, keeps the search and says "Package list updated".
// Packages that only the new repository has can be found and filtered by it. The original config
// is restored at the end (and the repository disappears again).

import type { Page } from "puppeteer-core";
import { DATA_URL, type Manifest, type PackageIndex } from "@aps/shared";
import { BASE, check, countText, launch, login, logout, openPage, rowNames, search } from "./browser.ts";

const URL = "https://download.opensuse.org/repositories/devel:/tools/openSUSE_Tumbleweed/";
const FINGERPRINT = "CB3E D75A C0E1 FE7B 52F5 58E2 0FD0 7641 6330 7D5D";
const TIMEOUT = 240_000;

const api = (page: Page, path: string, method = "GET", body?: unknown) =>
  page.evaluate(
    async (path, method, body) => {
      const r = await fetch(`/api/${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      return { status: r.status, body: text ? (JSON.parse(text) as unknown) : null };
    },
    path,
    method,
    body,
  );

const manifest = (page: Page) =>
  page.evaluate(
    (url) => fetch(url, { cache: "no-store" }).then((r) => r.json() as Promise<Manifest>),
    `${DATA_URL}manifest.json`,
  );

const toasts = (page: Page) =>
  page
    .$$eval(".pf-v6-c-alert-group .pf-v6-c-alert__title", (ts) =>
      ts.filter((t) => t.textContent?.includes("Package list updated")),
    )
    .then((ts) => ts.length);

/** Waits for a generation that satisfies `ok`; fails early on an Agama question (GPG key). */
async function waitForGeneration(page: Page, ok: (m: Manifest) => boolean): Promise<Manifest> {
  const t0 = Date.now();
  for (;;) {
    const m = await manifest(page).catch(() => undefined);
    if (m && ok(m)) return m;
    const questions = (await api(page, "questions")).body as unknown[] | null;
    if (Array.isArray(questions) && questions.length) throw new Error(`Agama asks: ${JSON.stringify(questions)}`);
    if (Date.now() - t0 > TIMEOUT) throw new Error("no new generation in time");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const browser = await launch();
const { page, log } = await openPage(browser);
let original: unknown;
try {
  await logout(page);
  await login(page);
  original = (await api(page, "config")).body;
  await page.goto(`${BASE}/packages/#q=git`);
  await page.waitForSelector(".aps-table tbody tr.aps-row", { timeout: 30_000 });
  const before = await manifest(page);
  const toastsBefore = await toasts(page);
  console.log(`generation ${before.generation}: ${before.repositories.length} repos, ${before.nameCount} names`);

  const t0 = Date.now();
  const patched = await api(page, "config", "PATCH", {
    update: { software: { extraRepositories: [{ alias: "aps-e2e-tools", url: URL, gpgFingerprints: [FINGERPRINT] }] } },
  });
  check(patched.status === 200, "added the extra repository");
  const added = await waitForGeneration(page, (m) => m.repositories.some((r) => r.url.startsWith(URL.slice(0, -1))));
  const repo = added.repositories.find((r) => r.url.startsWith(URL.slice(0, -1)))!;
  check(
    repo.packageCount > 0,
    `generation ${added.generation} after ${Date.now() - t0} ms: ${repo.alias} with ${repo.packageCount} packages`,
  );

  await page.waitForFunction(
    (n) =>
      [...document.querySelectorAll(".pf-v6-c-alert-group .pf-v6-c-alert__title")].filter((t) =>
        t.textContent?.includes("Package list updated"),
      ).length > n,
    { timeout: 30_000 },
    toastsBefore,
  );
  check(true, `the page says "Package list updated" (${Date.now() - t0} ms)`);
  check(
    (await page.$eval('input[aria-label="Search packages"]', (e) => (e as HTMLInputElement).value)) === "git",
    "the search is kept",
  );

  // A name that only the new repository provides.
  const index = await page.evaluate(
    (url) => fetch(url).then((r) => r.json() as Promise<PackageIndex>),
    DATA_URL + added.files.index,
  );
  const other = new Set<string>();
  const only = new Set<string>();
  for (let v = 0; v < index.count; v++) (index.repo[v] === repo.id ? only : other).add(index.name[v]!);
  const unique = [...only].filter((n) => !other.has(n) && !n.includes("debug")).sort();
  check(unique.length > 0, `${unique.length} names only in ${repo.alias} (e.g. ${unique.slice(0, 3).join(", ")})`);
  const name = unique[0]!;
  await search(page, `"${name}"`);
  check((await rowNames(page)).includes(name), `"${name}" is found`);

  // The repository filter.
  await page.goto(`${BASE}/packages/#repo=${encodeURIComponent(repo.alias)}`);
  await page.reload();
  await page.waitForSelector(".aps-table tbody tr.aps-row", { timeout: 30_000 });
  await search(page, "");
  const count = await countText(page);
  const shown = Number(/^Showing ([\d,]+) of/.exec(count)?.[1]?.replace(/,/g, ""));
  check(shown > 0 && shown <= repo.packageCount, `the repository filter shows ${count}`);

  // Removing it again (restore) publishes a generation without it.
  const restored = await api(page, "config", "PUT", original);
  check(restored.status === 200, "restored the original config");
  original = undefined;
  const after = await waitForGeneration(page, (m) => !m.repositories.some((r) => r.url.startsWith(URL.slice(0, -1))));
  check(true, `generation ${after.generation} without the repository, ${after.nameCount} names`);

  check(log.errors.length === 0, `no console errors${log.errors.length ? `:\n${log.errors.join("\n")}` : ""}`);
} finally {
  if (original) console.log("restored the config:", (await api(page, "config", "PUT", original)).status);
  await browser.close();
}
