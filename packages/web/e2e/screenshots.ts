// Screenshots of the main states for visual review (not a test). Temporarily selects packages
// through PATCH /api/config and restores the original list afterwards.

import { BASE, launch, login, openPage, search } from "./browser.ts";

const OUT = process.env.OUT ?? "/tmp";

const browser = await launch();
const { page } = await openPage(browser);
let original: string[] | undefined;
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
  original = await page.evaluate(() =>
    fetch("/api/config")
      .then((r) => r.json())
      .then((c: { software?: { packages?: string[] } }) => c.software?.packages ?? []),
  );
  await setPackages(["htop", "mc", "no-such-package"]);
  await page.goto(`${BASE}/packages/#q=htop&pkg=htop`);
  await page.waitForSelector(".aps-details .aps-description", { timeout: 30_000 });
  await page.waitForFunction(
    () =>
      document.body.textContent?.includes("selected by you") &&
      !document.body.textContent.includes("0 packages selected"),
    { timeout: 20_000 },
  );
  await page.screenshot({ path: `${OUT}/aps-1-details.png` });

  await page.goto(`${BASE}/packages/#pattern=kde&hide=`);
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
  if (original) console.log("restore", await setPackages(original));
  await browser.close();
}
