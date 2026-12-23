// M3 exit check on the VM (§14, §15): select and deselect packages in the page, apply them to Agama
// and verify the config; unknown names, an external change (rebase) and a reload with a pending
// draft. The original config is restored at the end.

import type { Page } from "puppeteer-core";
import { check, launch, login, logout, openPage, search } from "./browser.ts";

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

const configuredPackages = async (page: Page) =>
  (await api<{ software?: { packages?: string[] } }>(page, "config")).body.software?.packages ?? [];

/** Clicks the button with exactly this text inside `scope`. */
async function clickButton(page: Page, scope: string, text: string): Promise<void> {
  const ok = await page.$$eval(
    `${scope} button`,
    (buttons, text) => {
      const b = buttons.find((x) => x.textContent?.trim() === text) as HTMLButtonElement | undefined;
      if (!b || b.disabled) return false;
      b.click();
      return true;
    },
    text,
  );
  if (!ok) throw new Error(`no enabled button "${text}" in ${scope}`);
}

const rowLabels = (page: Page, name: string) =>
  page.$eval(`tr.aps-row[data-name="${name}"]`, (r) =>
    [...r.querySelectorAll(".pf-v6-c-label")].map((l) => l.textContent),
  );

/** Selected according to the icon, with no change pending. */
const isApplied = async (page: Page, name: string) =>
  (await page.$eval(`input[aria-label="Select ${name}"]`, (e) => (e as HTMLInputElement).title)) ===
    "Manually selected" && !(await rowLabels(page, name)).includes("Pending add");

const actionBarText = (page: Page) =>
  page.evaluate(() => document.querySelector(".aps-actionbar-text")?.textContent ?? null);

/**
 * Counts the "Selection applied" toasts as they appear (`window.apsApplied`). The page closes a
 * toast after 4 s, so the first one may be gone when the second appears (it was, in exact mode,
 * where each proposal takes about 2 s longer).
 */
async function trackApplied(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { apsApplied?: number };
    w.apsApplied = 0;
    new MutationObserver((records) => {
      for (const r of records)
        for (const node of r.addedNodes)
          if (node instanceof Element)
            for (const t of [node, ...node.querySelectorAll(".pf-v6-c-alert__title")])
              if (
                t.matches(".pf-v6-c-alert-group .pf-v6-c-alert__title") &&
                t.textContent?.includes("Selection applied")
              )
                w.apsApplied! += 1;
    }).observe(document.body, { childList: true, subtree: true });
  });
}

/** Waits for the n-th "Selection applied" toast since trackApplied; returns the time it took. */
async function waitApplied(page: Page, n: number): Promise<number> {
  const t0 = Date.now();
  await page.waitForFunction(
    (n) =>
      ((window as unknown as { apsApplied?: number }).apsApplied ?? 0) >= n ||
      document.querySelector(".aps-actionbar .pf-m-danger"),
    { timeout: 90_000 },
    n,
  );
  const error = await page.evaluate(() => document.querySelector(".aps-actionbar .pf-m-danger")?.textContent);
  if (error) throw new Error(`apply failed: ${error}`);
  return Date.now() - t0;
}

const browser = await launch();
const { page, log } = await openPage(browser);
let original: unknown;
try {
  await logout(page);
  await login(page);
  original = (await api(page, "config")).body;
  console.log("original config:", JSON.stringify(original));

  // A known start: only an unknown name is selected.
  check(
    (await api(page, "config", "PATCH", { update: { software: { packages: [UNKNOWN] } } })).status === 200,
    "set the start config",
  );
  await page.evaluate(() => sessionStorage.removeItem("aps-draft"));
  await page.reload();
  await page.waitForSelector(".aps-table tbody tr.aps-row", { timeout: 30_000 });
  await page.waitForFunction(
    (n) => document.body.textContent?.includes(`is not available: ${n}`),
    { timeout: 15_000 },
    UNKNOWN,
  );
  check(true, "the unknown selected name is reported");
  await trackApplied(page);

  // Select htop with the checkbox and apply.
  await search(page, "htop");
  await page.click('input[aria-label="Select htop"]');
  check((await rowLabels(page, "htop")).includes("Pending add"), "htop is pending");
  check((await actionBarText(page))?.includes("1 change (+1 −0)"), "the action bar counts the change");
  await clickButton(page, ".aps-actionbar", "Apply");
  const t1 = await waitApplied(page, 1);
  check(true, `applied in ${t1} ms`);
  const afterAdd = await configuredPackages(page);
  check(JSON.stringify(afterAdd) === JSON.stringify([UNKNOWN, "htop"]), `config has htop (${afterAdd.join(", ")})`);
  await page.waitForFunction(() => !document.querySelector(".aps-actionbar"), { timeout: 10_000 });
  check(await isApplied(page, "htop"), "htop is marked as selected");

  // Deselect htop, remove the unknown name in the quick view, apply both.
  await page.click('input[aria-label="Select htop"]');
  check((await rowLabels(page, "htop")).includes("Pending remove"), "htop is pending removal");
  await clickButton(page, ".aps-top .pf-v6-c-alert", "Manage my selection");
  await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
  const unknownRow = await page.$$eval(
    '[role="dialog"] tbody tr',
    (rows, n) => rows.findIndex((r) => r.textContent?.includes(n) && r.textContent.includes("Not found")),
    UNKNOWN,
  );
  check(unknownRow >= 0, "the quick view marks the unknown name as not found");
  await page.$$eval(
    '[role="dialog"] tbody tr',
    (rows, n) =>
      [...rows.find((r) => r.textContent?.includes(n))!.querySelectorAll("button")]
        .find((b) => b.textContent === "Remove")!
        .click(),
    UNKNOWN,
  );
  await clickButton(page, '[role="dialog"]', "Done");
  check((await actionBarText(page))?.includes("2 changes (+0 −2)"), "two removals are pending");
  await clickButton(page, ".aps-actionbar", "Apply");
  const t2 = await waitApplied(page, 2);
  const afterRemove = await configuredPackages(page);
  check(afterRemove.length === 0, `both removed in ${t2} ms (config: [${afterRemove.join(", ")}])`);
  await page.waitForFunction(() => !document.body.textContent?.includes("is not available:"), { timeout: 10_000 });
  check(true, "the unavailable warning is gone");

  // Rebase: a pending addition that someone else applies is dropped.
  await page.click('input[aria-label="Select htop"]');
  check((await actionBarText(page)) !== null, "htop is pending again");
  await api(page, "config", "PATCH", { update: { software: { packages: ["htop"] } } });
  await page.waitForFunction(() => !document.querySelector(".aps-actionbar"), { timeout: 15_000 });
  check(await isApplied(page, "htop"), "an external change rebases the draft");

  // A pending change survives a reload; Discard drops it.
  await search(page, "mc");
  await page.click('input[aria-label="Select mc"]');
  await page.reload();
  await page.waitForSelector(".aps-actionbar", { timeout: 30_000 });
  check((await actionBarText(page))?.includes("1 change (+1 −0)"), "the draft survives a reload");
  await clickButton(page, ".aps-actionbar", "Discard");
  await page.waitForFunction(() => !document.querySelector(".aps-actionbar"), { timeout: 5000 });
  check(JSON.stringify(await configuredPackages(page)) === '["htop"]', "Discard does not touch the config");

  check(log.errors.length === 0, `no console errors${log.errors.length ? `:\n${log.errors.join("\n")}` : ""}`);
} finally {
  if (original) {
    // PUT replaces the whole config, so no empty software section stays behind.
    const r = await api(page, "config", "PUT", original);
    console.log("restored the config:", r.status);
  }
  await browser.close();
}
