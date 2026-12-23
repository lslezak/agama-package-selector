// M2 smoke test on the VM: login, data loading, virtualized table, search, filters, details.

import { check, countText, launch, login, logout, openPage, rowNames, search } from "./browser.ts";

const browser = await launch();
try {
  const { page, log } = await openPage(browser);
  await logout(page);
  await login(page);
  check(true, "logged in and the table is shown");

  const total = await countText(page);
  check(/of 5\d,\d{3} packages/.test(total), `count shows all packages (${total})`);
  const domRows = (await rowNames(page)).length;
  check(domRows > 10 && domRows < 80, `virtualized: ${domRows} DOM rows`);
  const rowCount = await page.$eval(".aps-table", (t) => t.getAttribute("aria-rowcount"));
  check(Number(rowCount) > 50_000, `aria-rowcount=${rowCount}`);

  await search(page, "htop");
  const names = await rowNames(page);
  check(names[0] === "htop", `"htop" is the first result (${names.slice(0, 3).join(", ")})`);
  check((await page.evaluate(() => location.hash)).includes("q=htop"), "the query is in location.hash");

  await page.click('tr.aps-row[data-name="htop"]');
  await page.waitForSelector(".aps-details .aps-description", { timeout: 10_000 });
  const description = await page.$eval(".aps-details .aps-description", (e) => e.textContent ?? "");
  check(description.length > 20, "details panel shows the description");
  check((await page.evaluate(() => location.hash)).includes("pkg=htop"), "the open package is in location.hash");

  // A second click hides the details, a third one shows them again.
  const shown = () =>
    page.evaluate(() => location.hash.includes("pkg=htop") && !!document.querySelector(".aps-details"));
  await page.click('tr.aps-row[data-name="htop"]');
  await page.waitForFunction(() => !document.querySelector(".aps-details"), { timeout: 5000 });
  check(!(await shown()), "a second click hides the details");
  await page.click('tr.aps-row[data-name="htop"]');
  await page.waitForSelector(".aps-details", { timeout: 5000 });
  check(await shown(), "another click shows them again");

  // Keyboard: focus the list, move down, Enter opens the next package.
  await page.focus(".aps-table-scroll");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !location.hash.includes("pkg=htop&") && !location.hash.endsWith("pkg=htop"), {
    timeout: 5000,
  });
  check(true, "arrow keys and Enter open another package");

  // Summary search, then a name-only search.
  await search(page, "interactive process viewer");
  check((await rowNames(page)).includes("htop"), "summary search finds htop");
  await search(page, "name:viewer");
  check(!(await rowNames(page)).includes("htop"), "name: restricts to names");

  // Scrolling the whole list keeps the DOM small.
  await search(page, "");
  await page.$eval(".aps-table-scroll", (e) => e.scrollTo(0, e.scrollHeight));
  await new Promise((r) => setTimeout(r, 300));
  const last = await rowNames(page);
  check(
    last.length < 80 && last.at(-1)?.startsWith("z"),
    `scrolled to the end (${last.at(-1)}), ${last.length} DOM rows`,
  );

  // The label filter: every row it shows has the label.
  await page.evaluate(() => (location.hash = "label=application"));
  await page.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll(".aps-table tbody tr.aps-row")];
      return rows.length > 10 && rows.every((r) => r.querySelector(".aps-col-labels")!.textContent!.trim() !== "");
    },
    { timeout: 10_000 },
  );
  const applications = await countText(page);
  const unlabelled = await page.$$eval(
    ".aps-table tbody tr.aps-row",
    // A row with more than two labels shows only the first ones.
    (rows) => rows.filter((r) => !/Application|more/.test(r.querySelector(".aps-col-labels")!.textContent!)).length,
  );
  check(
    /^Showing [\d,]+ of/.test(applications) && unlabelled === 0,
    `the label filter shows the applications (${applications})`,
  );
  await page.evaluate(() => (location.hash = ""));

  // Reload keeps the view state.
  await search(page, "vim");
  await page.reload();
  await page.waitForSelector(".aps-table tbody tr.aps-row", { timeout: 30_000 });
  await page.waitForFunction(
    () => document.querySelector<HTMLInputElement>('input[aria-label="Search packages"]')?.value === "vim",
  );
  check((await rowNames(page))[0] === "vim", "reload restores the search from the hash");

  await page.screenshot({ path: "/tmp/aps-smoke.png" });
  check(
    log.errors.length === 0,
    `no console errors or warnings${log.errors.length ? `:\n${log.errors.join("\n")}` : ""}`,
  );
} finally {
  await browser.close();
}
