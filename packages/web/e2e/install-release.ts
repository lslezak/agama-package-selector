// Starts a REAL installation on the VM and checks that the page and the daemon let go (§6.8, §8.7,
// §14): the page shows the installation notice and says that the pending draft was discarded,
// the daemon deletes its data and stops, status.json returns 404, and the tmpfs memory is freed.
//
// DESTRUCTIVE: this installs onto the VM's disk and cannot be undone. Agama must have no pending
// issues (root password, storage). It is never part of the default run; name it explicitly:
//   npm run e2e -- --host <vm> install-release

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readlinkSync } from "node:fs";
import { DATA_URL } from "@aps/shared";
import { launch, login, openPage, search } from "./browser.ts";

const DATA = "/run/agama-package-selector";
const UNIT = "agama-package-selector";

const failures: string[] = [];
function softCheck(ok: unknown, message: string): void {
  console.log(`${ok ? "ok" : "not ok"} - ${message}`);
  if (!ok) failures.push(message);
}

const sh = (cmd: string, args: string[]) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8" }).trim();
  } catch (e) {
    return ((e as { stdout?: string }).stdout ?? "").trim();
  }
};
const sharedMiB = () => Number(sh("free", ["-m"]).split("\n")[1]!.split(/\s+/)[4]);
const unitState = () => sh("systemctl", ["is-active", UNIT]);
const runUsedKiB = () => Number(sh("df", ["-k", "--output=used", "/run"]).split("\n")[1]);
/** Open file descriptors that point to deleted files of the daemon's data. */
function heldOpen(): number {
  let n = 0;
  for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    let fds: string[];
    try {
      fds = readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
        if (target.startsWith(DATA) && target.endsWith("(deleted)")) n++;
      } catch {
        // The process or the descriptor went away.
      }
    }
  }
  return n;
}
const dataKiB = () => (existsSync(DATA) ? Number(sh("du", ["-sk", DATA]).split(/\s+/)[0]) : 0);

const browser = await launch();
const { page, log } = await openPage(browser);
try {
  await login(page);
  const api = (path: string, method = "GET", body?: unknown) =>
    page.evaluate(
      async (path, method, body) => {
        const r = await fetch(`/api/${path}`, {
          method,
          headers: { "Content-Type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: r.status, text: await r.text() };
      },
      path,
      method,
      body,
    );

  const issues = await api("issues");
  if (issues.text !== "[]") throw new Error(`Agama has pending issues, not installing: ${issues.text}`);
  softCheck(unitState() === "active", `the daemon is active before (${unitState()})`);
  const before = { shared: sharedMiB(), run: runUsedKiB(), data: dataKiB() };
  console.log(`before: shared ${before.shared} MiB, /run used ${before.run} KiB, data ${before.data} KiB`);

  // A pending change that the installation discards.
  await page.evaluate(() => sessionStorage.removeItem("aps-draft"));
  await search(page, "htop");
  await page.click('input[aria-label="Select htop"]');
  await page.waitForSelector(".aps-actionbar");

  console.log("starting the installation");
  const t0 = Date.now();
  const started = await api("action", "POST", "install");
  softCheck(started.status === 200, `POST /api/action "install" → ${started.status} ${started.text}`);

  // The daemon: data gone and unit stopped (budget 5 s).
  let goneAt: number | undefined;
  let inactiveAt: number | undefined;
  while (Date.now() - t0 < 20_000 && (goneAt === undefined || inactiveAt === undefined)) {
    if (goneAt === undefined && !existsSync(DATA)) goneAt = Date.now() - t0;
    if (inactiveAt === undefined && unitState() !== "active") inactiveAt = Date.now() - t0;
    await new Promise((r) => setTimeout(r, 100));
  }
  softCheck(goneAt !== undefined && goneAt <= 5000, `${DATA} is gone after ${goneAt ?? "> 20000"} ms`);
  softCheck(
    inactiveAt !== undefined && inactiveAt <= 5000,
    `the unit is ${unitState()} after ${inactiveAt ?? "> 20000"} ms`,
  );

  // The page: notice, with the discarded draft.
  const noticeAt = await page
    .waitForFunction(
      () => document.body.textContent?.includes("Package selection is not available during installation"),
      { timeout: 20_000 },
    )
    .then(() => Date.now() - t0)
    .catch(() => undefined);
  softCheck(noticeAt !== undefined, `the page shows the installation notice (${noticeAt} ms)`);
  const body = await page.evaluate(() => document.body.textContent ?? "");
  softCheck(
    body.includes("1 change that was not applied has been discarded."),
    "the notice says the pending change was discarded",
  );
  softCheck((await page.$$("tr.aps-row")).length === 0, "the table is gone");

  const status = await page.evaluate((url) => fetch(url).then((r) => r.status), `${DATA_URL}status.json`);
  softCheck(status === 503, `GET ${DATA_URL}status.json → ${status}`);

  // Freed memory: tmpfs pages are freed once the files are deleted and no process holds them
  // open. "shared" and the /run usage are printed for information only: the installer writes to
  // tmpfs and adds swap at the same moment, so they are no reliable gate (§2.12).
  await new Promise((r) => setTimeout(r, 1000));
  softCheck(heldOpen() === 0, "no process holds a deleted data file open");
  const after = { shared: sharedMiB(), run: runUsedKiB() };
  console.log(
    `after: shared ${after.shared} MiB (${before.shared - after.shared} MiB less), ` +
      `/run used ${Math.round((before.run - after.run) / 1024)} MiB less, data ${dataKiB()} KiB`,
  );

  // A reload keeps the notice (and no longer mentions the draft).
  await page.reload();
  await page.waitForFunction(
    () => document.body.textContent?.includes("Package selection is not available during installation"),
    { timeout: 20_000 },
  );
  softCheck(
    !(await page.evaluate(() => document.body.textContent ?? "")).includes("discarded"),
    "after a reload the notice no longer mentions discarded changes",
  );

  console.log(log.errors.length ? `console messages:\n${log.errors.join("\n")}` : "no console errors");
  console.log("Agama status:", (await api("status")).text);
} finally {
  await browser.close();
}
if (failures.length) {
  console.log(`${failures.length} check(s) failed`);
  process.exit(1);
}
