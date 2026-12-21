// M5a exit check on the VM (§14, §15): the "Packages" card on Agama's overview page appears after
// the login, sits after the Software card, survives navigation, follows config changes (with the
// installation set and unknown names), links to the package selector, and the extension logs no
// console errors. The original config is restored at the end.

import type { Page } from "puppeteer-core";
import { BASE, check, launch, logout, openPage, PASSWORD } from "./browser.ts";

const CARD = "#aps-packages-summary";
const UNKNOWN = "aps-e2e-no-such-package";

const api = <T>(page: Page, path: string, method = "GET", body?: unknown) =>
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
  ) as Promise<{ status: number; body: T }>;

/** The card's value and description lines, or null without a card. */
const cardTexts = (page: Page) =>
  page.evaluate((sel) => {
    const card = document.querySelector(sel);
    if (!card) return null;
    const value = card.querySelector(".agm-summary__body .pf-v6-c-content")?.textContent ?? "";
    return [value, ...[...card.querySelectorAll(".agm-summary__body small")].map((e) => e.textContent ?? "")];
  }, CARD);

/** Waits until the card's texts satisfy `ok`; returns the time it took. */
async function waitCard(page: Page, what: string, ok: (texts: string[]) => boolean, timeout = 15_000): Promise<number> {
  const t0 = Date.now();
  let last: string[] | null = null;
  while (Date.now() - t0 < timeout) {
    last = await cardTexts(page);
    if (last && ok(last)) return Date.now() - t0;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`card: ${what} not shown within ${timeout} ms (shows ${JSON.stringify(last)})`);
}

const installLine = (texts: string[]) => texts.find((t) => / will be installed$/.test(t));

/** Waits until the daemon publishes an installation set containing `name`; returns its card line. */
async function publishedSet(page: Page, name: string): Promise<{ line: string }> {
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    const line = await page.evaluate(async (name) => {
      const status = (await (await fetch("/packages/data/status.json", { cache: "no-store" })).json()) as {
        estimateId?: string;
      };
      if (!status.estimateId) return null;
      const set = (await (await fetch(`/packages/data/estimate-${status.estimateId}.json`)).json()) as {
        source: string;
        packages: { name: string }[];
      };
      if (!set.packages.some((p) => p.name === name)) return null;
      const n = set.packages.length.toLocaleString("en");
      return set.source === "agama-testcase"
        ? `${n} packages will be installed`
        : `About ${n} packages will be installed`;
    }, name);
    if (line) return { line };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no installation set with ${name} published within 30 s`);
}

const browser = await launch();
const { page, log } = await openPage(browser);
let original: unknown;
try {
  await logout(page);
  await page.goto(`${BASE}/`);
  await page.waitForSelector("#password", { timeout: 30_000 });
  check((await page.$(CARD)) === null, "no card on the login page");
  await page.type("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForSelector(".installation-settings-summary", { timeout: 30_000 });
  const t0 = Date.now();
  await page.waitForSelector(CARD, { timeout: 30_000 });
  check(true, `the card appears ${Date.now() - t0} ms after the overview grid`);

  original = (await api(page, "config")).body;
  console.log("original config:", JSON.stringify(original));

  const layout = await page.$eval(CARD, (card) => ({
    title: card.querySelector("h3")?.textContent,
    href: card.querySelector("h3 a")?.getAttribute("href"),
    previous: card.previousElementSibling?.querySelector("h3 a")?.getAttribute("href"),
    className: card.className,
    icon: card.querySelector("svg")?.getAttribute("data-icon-name"),
    cards: card.parentElement?.querySelectorAll(".agm-summary").length,
    ids: card.querySelectorAll("[data-ouia-component-id]").length,
  }));
  check(layout.title === "Packages" && layout.href === "/packages/", "title links to /packages/");
  check(layout.previous === "#/software", "the card follows the Software card");
  check(layout.className === "agm-summary" && layout.ids === 0, "Agama's card markup without OUIA ids");

  // A selection made elsewhere (the package selector or a profile) shows up through the events.
  await api(page, "config", "PATCH", { update: { software: { packages: ["htop", "vim", "mc"] } } });
  const t1 = await waitCard(page, "3 packages", (t) => t[0] === "3 packages selected" && t[1] === "htop, vim, mc");
  check(true, `the selection is shown ${t1} ms after the PATCH`);
  const set1 = await publishedSet(page, "htop");
  const t2 = await waitCard(page, "the installation set", (t) => installLine(t) === set1.line, 20_000);
  check(true, `installation set ${t1 + t2} ms after the PATCH: "${set1.line}"`);

  // The card shows a new set at most about a second (its fast status.json poll) after the daemon
  // publishes it.
  await api(page, "config", "PATCH", { update: { software: { packages: ["htop", "vim", "mc", "emacs"] } } });
  const set2 = await publishedSet(page, "emacs");
  const t3 = await waitCard(page, "the new installation set", (t) => installLine(t) === set2.line, 5000);
  check(t3 <= 2000, `the card shows the new set ${t3} ms after the daemon published it: "${set2.line}"`);
  // An unknown name: Agama's selectResolvable issue, shown like Agama's own warnings.
  await api(page, "config", "PATCH", { update: { software: { packages: ["htop", UNKNOWN] } } });
  await waitCard(page, "the unknown name", (t) => t.includes("1 package not found"));
  const icon = await page.$eval(`${CARD} svg`, (s) => [s.getAttribute("data-icon-name"), s.getAttribute("class")]);
  check(
    icon[0] === "warning" && icon[1]?.includes("pf-v6-u-text-color-status-warning"),
    "an unknown name shows the warning icon",
  );

  // Navigation: React re-creates the overview, the card is inserted again.
  await page.click('.installation-settings-summary a[href="#/software"]');
  await page.waitForFunction(() => location.hash.startsWith("#/software"), { timeout: 10_000 });
  await page.waitForFunction((sel) => !document.querySelector(sel), { timeout: 10_000 }, CARD);
  await api(page, "config", "PATCH", { update: { software: { packages: ["htop"] } } });
  await page.goto(`${BASE}/#/`);
  await page.waitForSelector(".installation-settings-summary", { timeout: 15_000 });
  await waitCard(page, "the selection after navigation", (t) => t[0] === "1 package selected" && t[1] === "htop");
  check((await page.$$(CARD)).length === 1, "the card is back after navigation, once, with the change made meanwhile");

  // The link opens the package selector.
  await Promise.all([page.waitForNavigation({ timeout: 30_000 }), page.click(`${CARD} h3 a`)]);
  check(new URL(page.url()).pathname === "/packages/", "the card links to the package selector");
  await page.waitForSelector(".aps-table tbody tr.aps-row", { timeout: 30_000 });

  check(log.errors.length === 0, `no console errors${log.errors.length ? `:\n${log.errors.join("\n")}` : ""}`);
} finally {
  if (original) {
    // PUT replaces the whole config, so no empty software section stays behind.
    const r = await api(page, "config", "PUT", original);
    console.log("restored the config:", r.status);
  }
  await browser.close();
}
