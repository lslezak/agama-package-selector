// The UI extension on the VM (§14, §15). M5a/M6: the packages summary in the Software card of
// Agama's overview page appears after the login, survives navigation, follows config changes
// (with the installation set and unknown names) as plain text without a link, and the extension
// logs no console errors. M6: the "Additional packages"
// section on the Software page (§8.9 item 10). The original config is restored at the end.

import type { Page } from "puppeteer-core";
import { DATA_URL } from "@aps/shared";
import { BASE, check, launch, logout, openPage, PASSWORD } from "./browser.ts";

const SUMMARY = "#aps-packages-summary";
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

/** The summary's lines, or null without the summary. */
const summaryTexts = (page: Page) =>
  page.evaluate((sel) => {
    const summary = document.querySelector(sel);
    if (!summary) return null;
    return [...summary.querySelectorAll("small")].map((e) => e.textContent ?? "");
  }, SUMMARY);

/** Waits until the summary's texts satisfy `ok`; returns the time it took. */
async function waitSummary(
  page: Page,
  what: string,
  ok: (texts: string[]) => boolean,
  timeout = 15_000,
): Promise<number> {
  const t0 = Date.now();
  let last: string[] | null = null;
  while (Date.now() - t0 < timeout) {
    last = await summaryTexts(page);
    if (last && ok(last)) return Date.now() - t0;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`summary: ${what} not shown within ${timeout} ms (shows ${JSON.stringify(last)})`);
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

/** The installation set part of the summary ("in total about 873 packages will be installed."). */
const installLine = (texts: string[]) => {
  const line = texts.find((t) => / will be installed\.$/.test(t));
  return line?.replace(/^(.*, )?in total /i, "in total ");
};

/** Waits until the daemon publishes an installation set containing `name`; returns its summary line. */
async function publishedSet(page: Page, name: string): Promise<{ line: string }> {
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    const line = await page.evaluate(
      async (name, data) => {
        const status = (await (await fetch(`${data}status.json`, { cache: "no-store" })).json()) as {
          estimateId?: string;
        };
        if (!status.estimateId) return null;
        const set = (await (await fetch(`${data}estimate-${status.estimateId}.json`)).json()) as {
          source: string;
          packages: { name: string }[];
        };
        if (!set.packages.some((p) => p.name === name)) return null;
        const n = set.packages.length.toLocaleString("en");
        return set.source === "agama-testcase"
          ? `in total ${n} packages will be installed.`
          : `in total about ${n} packages will be installed.`;
      },
      name,
      DATA_URL,
    );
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
  check((await page.$(SUMMARY)) === null, "no packages summary on the login page");
  await page.type("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForSelector(".installation-settings-summary", { timeout: 30_000 });
  const t0 = Date.now();
  await page.waitForSelector(SUMMARY, { timeout: 30_000 });
  check(true, `the summary appears ${Date.now() - t0} ms after the overview grid`);

  original = (await api(page, "config")).body;
  console.log("original config:", JSON.stringify(original));

  // The block is inserted at once and filled when the selection has loaded.
  await page.waitForSelector(`${SUMMARY} small`, { timeout: 15_000 });
  const layout = await page.$eval(SUMMARY, (summary) => ({
    inSoftwareCard: summary.closest(".agm-summary")?.querySelector('h3 a[href="#/software"]') !== null,
    last: summary.parentElement?.classList.contains("agm-summary__body") && !summary.nextElementSibling,
    cards: document.querySelectorAll(".installation-settings-summary > .agm-summary").length,
    links: summary.querySelectorAll("a").length,
  }));
  check(layout.inSoftwareCard && layout.last === true, "the summary ends the Software card's body");
  check(layout.cards === 6, "no card of its own (Agama's six cards)");
  check(layout.links === 0, "the summary has no link (the Software page section has one)");

  // A selection made elsewhere (the package selector or a profile) shows up through the events.
  await api(page, "config", "PATCH", { update: { software: { packages: ["htop", "vim", "mc"] } } });
  const t1 = await waitSummary(
    page,
    "3 packages",
    (t) => !!t[0]?.startsWith("Additional 3 packages selected") && !t.some((l) => l.includes("htop")),
  );
  check(true, `the selection is shown ${t1} ms after the PATCH`);
  const set1 = await publishedSet(page, "htop");
  const t2 = await waitSummary(page, "the installation set", (t) => installLine(t) === set1.line, 20_000);
  check(true, `installation set ${t1 + t2} ms after the PATCH: "${set1.line}"`);

  // The summary shows a new set at most about a second (its fast status.json poll) after the daemon
  // publishes it.
  await api(page, "config", "PATCH", { update: { software: { packages: ["htop", "vim", "mc", "emacs"] } } });
  const set2 = await publishedSet(page, "emacs");
  const t3 = await waitSummary(page, "the new installation set", (t) => installLine(t) === set2.line, 5000);
  check(t3 <= 2000, `the summary shows the new set ${t3} ms after the daemon published it: "${set2.line}"`);
  // An unknown name: Agama's selectResolvable issue, shown like Agama's own warnings.
  await api(page, "config", "PATCH", { update: { software: { packages: ["htop", UNKNOWN] } } });
  await waitSummary(page, "the unknown name", (t) => t.includes("1 package not found"));
  const bold = await page.$eval(SUMMARY, (summary) =>
    [...summary.querySelectorAll("small")]
      .find((e) => e.textContent === "1 package not found")
      ?.classList.contains("pf-v6-u-font-weight-bold"),
  );
  check(bold === true, "an unknown name is reported in bold");

  // Navigation: React re-creates the overview, the summary is inserted again.
  await page.click('.installation-settings-summary a[href="#/software"]');
  await page.waitForFunction(() => location.hash.startsWith("#/software"), { timeout: 10_000 });
  await page.waitForFunction((sel) => !document.querySelector(sel), { timeout: 10_000 }, SUMMARY);

  // The Software page: the "Additional packages" section after "Additional patterns" (§8.9 item 10).
  await page.waitForSelector(SECTION, { timeout: 15_000 });
  const placed = await page.$eval(SECTION, (s) => ({
    previous: s.previousElementSibling?.querySelector('a[href="#/software/patterns/select"]') !== null,
    grid: s.parentElement?.classList.contains("pf-v6-l-grid"),
    title: s.querySelector("h2 .aps-title")?.textContent,
  }));
  check(
    placed.previous && placed.grid === true && placed.title === "Additional packages",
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
    (t) => t.count === "12 selected" && t.names.length === 10 && t.notes.includes("…and 2 more") && t.footer,
  );
  check(true, 'twelve names show ten of them, "…and 2 more" and the Change packages link');

  await api(page, "config", "PATCH", { update: { software: { packages: ["htop"] } } });
  await page.goto(`${BASE}/#/`);
  await page.waitForSelector(".installation-settings-summary", { timeout: 15_000 });
  await waitSummary(page, "the selection after navigation", (t) => !!t[0]?.startsWith("Additional 1 package selected"));
  check(
    (await page.$$(SUMMARY)).length === 1,
    "the summary is back after navigation, once, with the change made meanwhile",
  );

  // The Software page section's link opens the package selector. Leaving while Agama still fetches
  // after the last change makes Agama log its aborted requests ("Request /api/proposal failed"),
  // so wait for it first.
  await page.goto(`${BASE}/#/software`);
  await waitSection(page, "the selection", (t) => t.names.join() === "htop" && t.footer);
  await agamaIdle(page);
  await Promise.all([page.waitForNavigation({ timeout: 30_000 }), page.click(`${SECTION} .pf-v6-c-card__footer a`)]);
  check(new URL(page.url()).pathname === "/packages/", "the section's Change packages link opens the package selector");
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
