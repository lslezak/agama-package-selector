// M5a exit check on the VM (§14, §15): the "Packages" card on Agama's overview page appears after
// the login, sits after the Software card, survives navigation, follows config changes (with the
// installation set and unknown names), links to the package selector, and the extension logs no
// console errors. M6: the "Individual packages" section on the Software page (§8.9 item 10). The
// original config is restored at the end.

import type { Page } from "puppeteer-core";
import { BASE, check, launch, logout, openPage, PASSWORD } from "./browser.ts";

const CARD = "#aps-packages-summary";
const SECTION = "#aps-software-packages";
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

interface SectionTexts {
  count: string;
  names: string[];
  notes: string[];
  empty: string | null;
  button: string | null;
  footer: boolean;
}

/** Waits until the Software page section satisfies `ok`. */
async function waitSection(page: Page, what: string, ok: (t: SectionTexts) => boolean): Promise<void> {
  const t0 = Date.now();
  let last: SectionTexts | null = null;
  while (Date.now() - t0 < 15_000) {
    last = await page.evaluate((sel): SectionTexts | null => {
      const s = document.querySelector(sel);
      if (!s) return null;
      const footer = s.querySelector<HTMLElement>(".pf-v6-c-card__footer");
      return {
        count: s.querySelector(".aps-count")?.textContent ?? "",
        names: [...s.querySelectorAll(".pf-v6-c-card__body li")].map((e) => e.textContent ?? ""),
        notes: [...s.querySelectorAll(".pf-v6-c-card__body p")].map((e) => e.textContent ?? ""),
        empty: s.querySelector(".pf-v6-c-empty-state__title-text")?.textContent ?? null,
        button: s.querySelector(".pf-v6-c-empty-state a.pf-m-primary")?.getAttribute("href") ?? null,
        footer: !!footer && !footer.hidden && footer.querySelector("a")?.getAttribute("href") === "/packages/",
      };
    }, SECTION);
    if (last && ok(last)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`section: ${what} not shown within 15 s (shows ${JSON.stringify(last)})`);
}

/** Waits until Agama has had no task or progress for a second (its own refetches included). */
async function agamaIdle(page: Page): Promise<void> {
  const t0 = Date.now();
  let idleSince = Date.now();
  while (Date.now() - t0 < 60_000) {
    const { body } = await api<{ tasks?: unknown[]; progresses?: unknown[] }>(page, "status");
    if (body.tasks?.length || body.progresses?.length) idleSince = Date.now();
    else if (Date.now() - idleSince >= 1000) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Agama did not become idle within 60 s");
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

  // The Software page: the "Individual packages" section after "Additional patterns" (§8.9 item 10).
  await page.waitForSelector(SECTION, { timeout: 15_000 });
  const placed = await page.$eval(SECTION, (s) => ({
    previous: s.previousElementSibling?.querySelector('a[href="#/software/patterns/select"]') !== null,
    grid: s.parentElement?.classList.contains("pf-v6-l-grid"),
    title: s.querySelector("h2 .aps-title")?.textContent,
  }));
  check(
    placed.previous && placed.grid === true && placed.title === "Individual packages",
    "the Software page section follows Additional patterns in the grid",
  );
  await waitSection(
    page,
    "the selection with the unknown name",
    (t) => t.count === "2 selected" && t.names.join() === `htop,${UNKNOWN}` && t.notes.includes("1 package not found"),
  );
  check(true, "the section lists the selection and the unknown name");
  await api(page, "config", "PATCH", { update: { software: { packages: [] } } });
  await waitSection(page, "the empty state", (t) => t.empty === "None selected" && t.button === "/packages/");
  check(true, "an empty selection shows the empty state with a link to the package selector");
  const many = ["htop", "vim", "mc", "emacs", "nano", "joe", "tmux", "screen", "git", "curl", "wget", "zsh"];
  await api(page, "config", "PATCH", { update: { software: { packages: many } } });
  await waitSection(
    page,
    "12 packages",
    (t) => t.count === "12 selected" && t.names.length === 10 && t.notes.includes("and 2 more") && t.footer,
  );
  check(true, 'twelve names show ten of them, "and 2 more" and the Change packages link');

  await api(page, "config", "PATCH", { update: { software: { packages: ["htop"] } } });
  await page.goto(`${BASE}/#/`);
  await page.waitForSelector(".installation-settings-summary", { timeout: 15_000 });
  await waitCard(page, "the selection after navigation", (t) => t[0] === "1 package selected" && t[1] === "htop");
  check((await page.$$(CARD)).length === 1, "the card is back after navigation, once, with the change made meanwhile");

  // The link opens the package selector. Leaving while Agama still fetches after the last change
  // makes Agama log its aborted requests ("Request /api/proposal failed"), so wait for it first.
  await agamaIdle(page);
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
