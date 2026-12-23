// Screenshots of the main states for visual review (not a test). Temporarily selects packages
// through PATCH /api/config and restores the original config afterwards.

import { BASE, launch, login, openPage, search } from "./browser.ts";

const OUT = process.env.OUT ?? "/tmp";

const browser = await launch();
const { page } = await openPage(browser);
let original: unknown;
const setPackages = (packages: string[]) =>
  page.evaluate(
    (p) =>
      fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ update: { software: { packages: p } } }),
      }).then((r) => r.status),
    packages,
  );
try {
  await login(page);
  original = await page.evaluate(() => fetch("/api/config").then((r) => r.json() as Promise<unknown>));
  await page.evaluate(() => sessionStorage.removeItem("aps-draft"));
  await setPackages(["htop", "mc", "no-such-package"]);
  await page.goto(`${BASE}/packages/#q=htop&pkg=htop`);
  await page.waitForSelector(".aps-details .aps-description", { timeout: 30_000 });
  await page.waitForFunction(
    () =>
      document.body.textContent?.includes("manually selected package") &&
      !document.body.textContent.includes("0 packages selected"),
    { timeout: 20_000 },
  );
  // The installation set of this selection (the estimate names the skipped unknown package).
  await page
    .waitForFunction(
      () => {
        const set = document.querySelector(".aps-install-set");
        const text = set?.textContent ?? "";
        return !set?.querySelector(".pf-v6-c-spinner") && (text.includes("without") || text.startsWith("Will be"));
      },
      { timeout: 30_000 },
    )
    .catch(() => console.log("the installation set did not settle"));
  await page.screenshot({ path: `${OUT}/aps-1-details.png` });

  // Pending changes (§8.5): the action bar, the review modal and the quick view.
  await search(page, "vim");
  await page.click('input[aria-label="Select vim"]');
  await page.click('tr.aps-row[data-name="vim"] td:nth-child(2)');
  await search(page, "htop");
  await page.click('input[aria-label="Select htop"]');
  await page.waitForSelector(".aps-actionbar");
  await page.screenshot({ path: `${OUT}/aps-4-pending.png` });
  const clickText = (scope: string, text: string) =>
    page.$$eval(
      `${scope} button`,
      (bs, t) => (bs.find((b) => b.textContent?.trim() === t) as HTMLButtonElement).click(),
      text,
    );
  await clickText(".aps-actionbar", "Review");
  await page.waitForSelector('[role="dialog"]');
  await new Promise((r) => setTimeout(r, 500)); // the fade-in
  await page.screenshot({ path: `${OUT}/aps-5-review.png` });
  await clickText('[role="dialog"]', "Cancel");
  await clickText(".aps-summary", "3 manually selected packages");
  await page.waitForSelector('[role="dialog"]');
  await new Promise((r) => setTimeout(r, 500)); // the fade-in
  await page.screenshot({ path: `${OUT}/aps-6-selected.png` });
  await clickText('[role="dialog"]', "Done");
  await clickText(".aps-actionbar", "Discard");

  await page.goto(`${BASE}/packages/#pattern=kde`);
  await search(page, "");
  await page.screenshot({ path: `${OUT}/aps-2-pattern.png` });

  await page.evaluate(() => localStorage.setItem("agm-color-scheme", JSON.stringify("dark")));
  await page.goto(`${BASE}/packages/#status=selected`);
  // A hash change keeps the document; the theme is applied when the page loads.
  await page.reload();
  await page.waitForSelector(".aps-table tbody tr.aps-row", { timeout: 30_000 });
  await page.screenshot({ path: `${OUT}/aps-3-dark.png` });
  await page.evaluate(() => localStorage.removeItem("agm-color-scheme"));
  console.log("screenshots written to", OUT);
} finally {
  if (original) {
    const status = await page.evaluate(
      (c) =>
        fetch("/api/config", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(c),
        }).then((r) => r.status),
      original,
    );
    console.log("restored the config:", status);
  }
  await browser.close();
}
