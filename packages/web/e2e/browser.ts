// Shared helpers for the browser checks (§14). They run on the Agama VM against its own Firefox
// (WebDriver BiDi through puppeteer-core), because Playwright cannot drive a stock Firefox build.
//
//   npm run e2e -w packages/web -- --host 192.168.1.117       (build, copy, run on the VM)

import puppeteer, { type Browser, type Page } from "puppeteer-core";

export const BASE = process.env.AGAMA_URL ?? "https://localhost";
export const PASSWORD = process.env.AGAMA_PASSWORD ?? "agama";

export async function launch(): Promise<Browser> {
  return puppeteer.launch({
    browser: "firefox",
    executablePath: process.env.FIREFOX ?? "/usr/bin/firefox",
    headless: true,
    acceptInsecureCerts: true,
  });
}

export interface PageLog {
  errors: string[];
}

export async function openPage(browser: Browser): Promise<{ page: Page; log: PageLog }> {
  const page = await browser.newPage();
  const log: PageLog = { errors: [] };
  // Downloads cancelled by our own navigation (NS_BINDING_ABORTED) are not errors of the page.
  const benign = (text: string) => text.includes("status=2152398850");
  page.on("console", (m) => {
    if ((m.type() === "error" || m.type() === "warn") && !benign(m.text())) log.errors.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => {
    const text = e instanceof Error ? e.message : String(e);
    if (!benign(text)) log.errors.push(`pageerror: ${text}`);
  });
  await page.setViewport({ width: 1400, height: 900 });
  return { page, log };
}

/** Logs out (if needed) by clearing the cookie: the agamaToken cookie is HttpOnly. */
export async function logout(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => fetch("/api/auth", { method: "DELETE" }).catch(() => undefined));
}

export async function login(page: Page): Promise<void> {
  await page.goto(`${BASE}/packages/`);
  await page.waitForSelector("#password, .aps-table-scroll", { timeout: 20_000 });
  if (await page.$("#password")) {
    await page.type("#password", PASSWORD);
    await page.click("button[type=submit]");
  }
  await page.waitForSelector(".aps-table tbody tr.aps-row", { timeout: 30_000 });
  // The notice of a new session covers the page.
  if (await page.$(".aps-notice")) {
    await page.click(".aps-notice .pf-v6-c-button.pf-m-primary");
    await page.waitForFunction(() => !document.querySelector(".aps-notice"), { timeout: 5000 });
  }
}

export async function search(page: Page, text: string): Promise<void> {
  const input = 'input[aria-label="Search packages"]';
  await page.click(input, { count: 3 });
  await page.keyboard.press("Backspace");
  if (text) await page.type(input, text);
  // Wait until the shown result belongs to this query.
  await page.waitForFunction(
    (t) => {
      const c = document.querySelector<HTMLElement>(".aps-count");
      return c?.dataset.query === t && c.dataset.busy === "false";
    },
    { timeout: 10_000 },
    text,
  );
}

export const rowNames = (page: Page) =>
  page.$$eval(".aps-table tbody tr.aps-row", (rows) => rows.map((r) => r.getAttribute("data-name")));

export const countText = (page: Page) => page.$eval(".aps-count", (e) => e.textContent ?? "");

export function check(ok: unknown, message: string): void {
  if (!ok) throw new Error(`check failed: ${message}`);
  console.log(`ok - ${message}`);
}
