// @vitest-environment jsdom
// Component tests of the whole page with a mocked Agama API, WebSocket and data files (§14).

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DATA_URL,
  fnv1a32,
  shardName,
  type DaemonStatus,
  type InstallEstimate,
  type PackageDetail,
  type PatternMap,
} from "@aps/shared";
import type { AgamaStatus } from "../src/api/agama.ts";
import { App, createQueryClient } from "../src/App.tsx";
import { NOTICE_KEY } from "../src/components/UnofficialNotice.tsx";
import packageAvailableDark from "../src/icons/package-available-dark.svg";
import packageAvailable from "../src/icons/package-available.svg";
import packageInstallAuto from "../src/icons/package-install-auto.svg";
import packageInstall from "../src/icons/package-install.svg";
import { setCatalogLoaders, setLocale } from "../src/i18n.ts";
import { compileCatalog } from "../../../scripts/lib/i18n.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { makeGeneration, type Pkg } from "./fixtures.ts";

const N = 5000;
const PKGS: Pkg[] = [
  ...Array.from({ length: N - 3 }, (_v, i) => ({
    name: `pkg-${String(i).padStart(5, "0")}`,
    summary: `Package number ${i}`,
  })),
  { name: "htop", summary: "An interactive process viewer", installSize: 633_856 },
  { name: "kmod-debuginfo", summary: "Debug information for package kmod" },
  { name: "vim", summary: "Vi IMproved" },
];
const gen1 = makeGeneration(PKGS);
const gen2 = makeGeneration([...PKGS, { name: "htop-ng", summary: "Next generation htop" }], undefined, "g2");
let { manifest, index } = gen1;

interface Server {
  authenticated: boolean;
  apiVersion: string | null;
  stage: string;
  tasks: AgamaStatus["tasks"];
  progresses: AgamaStatus["progresses"];
  packages: string[];
  daemon: DaemonStatus | null;
  requests: string[];
  issues: { scope: string; class: string; description: string }[];
  /** Bodies of PATCH /api/config. */
  patches: unknown[];
  /** Answer of the next PATCH /api/config (then reset to 200). */
  patchStatus: number;
  /** Installation sets by id (§5.7). */
  estimates: Record<string, InstallEstimate>;
  /** The installer's locale, Agama's UI language (§12a). */
  locale: string;
}

let server: Server;
let patterns: PatternMap = {};

function json(body: unknown, status = 200, apiVersion: string | null = null): Response {
  const headers: Record<string, string> = {
    "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
  };
  if (apiVersion) headers["x-api-version"] = apiVersion;
  return new Response(JSON.stringify(body), { status, headers });
}

function detailShard(shard: string): Record<string, PackageDetail[]> {
  const out: Record<string, PackageDetail[]> = {};
  for (let v = 0; v < index.count; v++) {
    const name = index.name[v]!;
    if (shardName(fnv1a32(name) % 256) !== shard) continue;
    (out[name] ??= []).push({
      edition: index.edition[v]!,
      arch: "x86_64",
      repo: 0,
      description: `${name} is a fine package.\nIt has a\nwrapped description.`,
      url: "https://example.com/",
    });
  }
  return out;
}

async function handle(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    "http://localhost:3000/",
  );
  const path = url.pathname;
  server.requests.push(`${init?.method ?? "GET"} ${path}`);
  if (path.startsWith("/api/") && !path.startsWith(DATA_URL)) {
    const v = server.apiVersion;
    const what = path.slice(5);
    if (what === "auth" && init?.method === "POST") {
      const ok = (JSON.parse(String(init.body)) as { password: string }).password === "agama";
      server.authenticated ||= ok;
      return ok ? json({ token: "t" }, 200, v) : json({ title: "Unauthorized" }, 401, v);
    }
    if (!server.authenticated) return json({ title: "Unauthorized" }, 401, v);
    switch (what) {
      case "auth":
        return json(null, 200, v);
      case "status":
        return json({ stage: server.stage, tasks: server.tasks, progresses: server.progresses }, 200, v);
      case "config":
        if (init?.method === "PATCH") {
          const body = JSON.parse(String(init.body)) as { update: { software: { packages: string[] } } };
          server.patches.push(body);
          if (server.patchStatus !== 200) {
            const status = server.patchStatus;
            server.patchStatus = 200;
            return json({ title: "Invalid config", detail: "the stage changed" }, status, v);
          }
          server.packages = body.update.software.packages;
          // Agama's event order after a PATCH (§2.3): config, then the software proposal.
          setTimeout(() => {
            const ws = FakeWebSocket.instances.at(-1)!;
            ws.emit({ type: "ConfigChanged", scope: "software" });
            ws.emit({ type: "ProgressChanged", progress: { scope: "software", step: "Solving", index: 1 } });
            ws.emit({ type: "ProgressFinished", scope: "software" });
            ws.emit({
              type: "TaskFinished",
              task: { id: 1, name: "software_config", scope: "software" },
              remaining: 0,
            });
            ws.emit({ type: "ProposalChanged", scope: "software" });
          }, 20);
          return json(null, 200, v);
        }
        return json({ product: { id: "Tumbleweed" }, software: { packages: server.packages } }, 200, v);
      case "issues":
        return json(server.issues, 200, v);
      case "proposal":
        return json({ software: { usedSpace: 2_726_297, patterns: {} } }, 200, v);
      case "system":
        return json(
          {
            products: [{ id: "Tumbleweed", name: "openSUSE Tumbleweed", icon: "Tumbleweed.svg" }],
            software: { patterns: [] },
            l10n: { locale: server.locale },
          },
          200,
          v,
        );
    }
    return json({ title: "Not found" }, 404, v);
  }
  const data = path.slice(DATA_URL.length);
  // Like the gateway: the login first, then 503 when the daemon is not running.
  if (!server.authenticated) return json({ title: "Unauthorized" }, 401);
  if (!server.daemon) return json({ title: "Service Unavailable" }, 503);
  if (data === "status.json") return json(server.daemon);
  if (data === "manifest.json") return json(manifest);
  if (data === manifest.files.index) return json(index);
  if (data === manifest.files.patterns) return json(patterns);
  const e = /^estimate-([0-9a-z]+)\.json$/.exec(data);
  if (e && server.estimates[e[1]!]) return json(server.estimates[e[1]!]);
  const m = /details\/([0-9a-f]{2})\.json$/.exec(data);
  if (m) return json(detailShard(m[1]!));
  return new Response("", { status: 404 });
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() {
    this.onclose?.();
  }
  emit(event: unknown) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

beforeEach(() => {
  server = {
    authenticated: true,
    apiVersion: "2",
    stage: "configuring",
    tasks: [],
    progresses: [],
    packages: ["vim", "not-there"],
    daemon: {
      formatVersion: 1,
      daemonVersion: __APP_VERSION__,
      state: "ready",
      generation: manifest.generation,
      updatedAt: "now",
    },
    requests: [],
    issues: [],
    patches: [],
    patchStatus: 200,
    estimates: {},
    locale: "en_US.UTF-8",
  };
  sessionStorage.clear();
  sessionStorage.setItem(NOTICE_KEY, "1");
  patterns = {};
  FakeWebSocket.instances = [];
  ({ manifest, index } = gen1);
  vi.stubGlobal("fetch", vi.fn(handle));
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom has no layout: give the scroll container a size, so that the virtualizer renders rows.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return {
      width: 1000,
      height: this.classList.contains("aps-table-scroll") ? 720 : 36,
      top: 0,
      left: 0,
      right: 1000,
      bottom: 720,
      x: 0,
      y: 0,
      toJSON() {},
    } as DOMRect;
  });
  for (const prop of ["offsetHeight", "clientHeight"])
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 720 });
  for (const prop of ["offsetWidth", "clientWidth"])
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 1000 });
  history.replaceState(null, "", "/");
});

afterEach(async () => {
  cleanup();
  setCatalogLoaders({});
  await setLocale("en_US.UTF-8");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const renderApp = () => render(<App client={createQueryClient()} />);
const dataRows = () => document.querySelectorAll("tr.aps-row");
const rowNames = () => [...dataRows()].map((r) => r.getAttribute("data-name"));
const waitForTable = () => waitFor(() => expect(dataRows().length).toBeGreaterThan(0), { timeout: 5000 });

describe("package page", () => {
  it("shows the login form, then the list after a successful login", async () => {
    server.authenticated = false;
    renderApp();
    const password = await screen.findByLabelText("Password");
    fireEvent.change(password, { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    await screen.findByText(/make sure that the password is correct/);
    fireEvent.change(password, { target: { value: "agama" } });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    await waitForTable();
  });

  it("goes back to the login form when a data request says that the login is gone", async () => {
    renderApp();
    await waitForTable();
    server.authenticated = false;
    // Opening the details loads a data file and nothing from Agama.
    fireEvent.click(dataRows()[0]!);
    await screen.findByLabelText("Password");
  });

  it("shows the notice about the unofficial extension once per session", async () => {
    sessionStorage.removeItem(NOTICE_KEY);
    renderApp();
    const dialog = await screen.findByRole("dialog", { name: /Unofficial Agama extension/ });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(6);
    expect(dialog.textContent).toContain("does not collect any data");
    const link = within(dialog).getByRole("link");
    expect([link.textContent, link.getAttribute("href")]).toEqual(Array(2).fill("https://github.com/me/fork"));
    // Not closed yet: a reload shows it again.
    cleanup();
    renderApp();
    const button = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect(document.activeElement).toBe(button));
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    renderApp();
    await waitForTable();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the product and the breadcrumbs in the header", async () => {
    renderApp();
    await waitForTable();
    expect(screen.getByText("openSUSE Tumbleweed")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Breadcrumbs" });
    expect([...nav.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Installation", "../"],
      ["Software", "../#/software"],
    ]);
    const current = screen.getByRole("heading", { level: 1, name: "Extension: Package selection" });
    expect(current.getAttribute("aria-current")).toBe("page");
  });

  it("sorts by clicking the table headers", async () => {
    renderApp();
    await waitForTable();
    const header = (name: string) => screen.getByRole("columnheader", { name });
    const click = (name: string) => fireEvent.click(header(name).querySelector("button")!);
    expect(header("Name").getAttribute("aria-sort")).toBe("ascending");
    click("Name");
    await waitFor(() => expect(rowNames()[0]).toBe("vim"));
    expect(location.hash).toBe("#sort=name-desc");
    expect(header("Name").getAttribute("aria-sort")).toBe("descending");
    fireEvent.change(screen.getByLabelText("Search packages"), { target: { value: "pkg-0000" } });
    await waitFor(() => expect(rowNames()[0]).toBe("pkg-00009"));

    // Newly selected packages stay in place while sorted by the selection.
    click("Selected");
    await waitFor(() => expect(rowNames()[0]).toBe("pkg-00000"));
    fireEvent.click(screen.getByLabelText("Select pkg-00005"));
    await screen.findByText("1 pending change");
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(rowNames()[0]).toBe("pkg-00000");
    click("Labels");
    await waitFor(() => expect(rowNames()[0]).toBe("pkg-00005"));

    // Enter on a header sorts instead of opening the details of the current row.
    fireEvent.keyDown(header("Size").querySelector("button")!, { key: "Enter" });
    expect(location.hash).not.toContain("pkg=");
  });

  it("offers only the visible patterns in the filter", async () => {
    patterns = {
      kde: { package: "patterns-kde", visible: true, requires: ["htop"], recommends: [] },
      internal: { package: "patterns-internal", visible: false, requires: ["vim"], recommends: [] },
    };
    renderApp();
    await waitForTable();
    fireEvent.click(screen.getByRole("button", { name: "Pattern" }));
    await waitFor(() => expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["kdekde"]));
    fireEvent.click(screen.getByRole("option"));
    await waitFor(() => expect(rowNames()).toEqual(["htop"]));
  });

  it("filters by the package labels", async () => {
    renderApp();
    await waitForTable();
    fireEvent.click(screen.getByRole("button", { name: "Label" }));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((i) => i.querySelector(".pf-v6-c-menu__item-text")!.textContent)).toEqual([
      "Product",
      "Pattern",
      "Application",
      "Hardware",
      "Localization",
      "Development",
      "Debug",
      "Documentation",
      "Multi-lib",
    ]);
    for (const item of items) expect(item.querySelector(".pf-v6-c-menu__item-description")?.textContent).toBeTruthy();
    expect(items[6]!.querySelector(".pf-v6-c-label")!.classList).toContain("pf-m-red");
    fireEvent.click(screen.getByLabelText(/^Debug/));
    await waitFor(() => expect(rowNames()).toEqual(["kmod-debuginfo"]));
    expect(location.hash).toBe("#label=debug");
    fireEvent.click(screen.getAllByRole("button", { name: "Clear all filters" })[0]!);
    await waitFor(() => expect(rowNames().length).toBeGreaterThan(1));
    expect(location.hash).toBe("");
  });

  it("prefers the dark product logo on the dark theme", async () => {
    renderApp();
    await waitForTable();
    const logo = () => document.querySelector(".aps-product-logo")?.getAttribute("src");
    expect(logo()).toBe("../assets/logos/Tumbleweed.svg");
    try {
      document.documentElement.classList.add("pf-v6-theme-dark");
      await waitFor(() => expect(logo()).toBe("../assets/logos/Tumbleweed-dark.svg"));
      // No such file: the normal logo. When that one is missing too, there is no broken image.
      fireEvent.error(document.querySelector(".aps-product-logo")!);
      expect(logo()).toBe("../assets/logos/Tumbleweed.svg");
      fireEvent.error(document.querySelector(".aps-product-logo")!);
      expect(logo()).toBeUndefined();
    } finally {
      document.documentElement.classList.remove("pf-v6-theme-dark");
    }
  });

  it("renders only a window of the rows (virtualization)", async () => {
    renderApp();
    await waitForTable();
    const table = screen.getByRole("grid", { name: "Packages" });
    expect(table.getAttribute("aria-rowcount")).toBe(String(N + 1));
    expect(dataRows().length).toBeGreaterThan(10);
    expect(dataRows().length).toBeLessThan(60);
    expect(screen.getByText("Showing 5,000 of 5,000 packages")).toBeTruthy();
    expect(dataRows()[0]!.getAttribute("aria-rowindex")).toBe("2");
  });

  it("shows the full text of a cut-off cell until the list is scrolled", async () => {
    renderApp();
    await waitForTable();
    const [cell, next] = [...document.querySelectorAll<HTMLElement>("tr.aps-row .aps-col-summary")] as [
      HTMLElement,
      HTMLElement,
    ];
    fireEvent.mouseEnter(cell);
    expect(cell.getAttribute("aria-describedby")).toBeNull();

    Object.defineProperty(cell, "scrollWidth", { value: cell.offsetWidth + 100 });
    fireEvent.mouseEnter(cell);
    expect((await screen.findByRole("tooltip")).textContent).toBe(cell.textContent);
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    fireEvent.scroll(document.querySelector(".aps-table-scroll")!);
    expect(screen.queryByRole("tooltip")).toBeNull();

    // It works again afterwards, also with the keyboard, when the browser scrolls to the focused
    // cell, and in the next row with the same text.
    fireEvent.focus(cell);
    fireEvent.scroll(document.querySelector(".aps-table-scroll")!);
    expect((await screen.findByRole("tooltip")).textContent).toBe(cell.textContent);
    next.textContent = cell.textContent;
    Object.defineProperty(next, "scrollWidth", { value: next.offsetWidth + 100 });
    fireEvent.mouseEnter(next);
    await waitFor(() => expect(next.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip").id));
    expect(cell.getAttribute("aria-describedby")).toBeNull();
  });

  it("searches, keeps the query in the hash and opens the details", async () => {
    renderApp();
    await waitForTable();
    fireEvent.change(screen.getByLabelText("Search packages"), { target: { value: "htop" } });
    await waitFor(() => expect(rowNames()).toEqual(["htop"]));
    expect(location.hash).toBe("#q=htop");
    fireEvent.click(dataRows()[0]!.querySelectorAll("td")[1]!);
    await screen.findByText("htop is a fine package. It has a wrapped description.");
    expect(location.hash).toBe("#q=htop&pkg=htop");
    expect(server.requests.some((r) => /details\/[0-9a-f]{2}\.json$/.test(r))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close details" }));
    expect(location.hash).toBe("#q=htop");
  });

  it("hides the details with a second click and switches to another package", async () => {
    renderApp();
    await waitForTable();
    const click = (pos: number) => fireEvent.click(dataRows()[pos]!.querySelectorAll("td")[1]!);
    const [first, second] = rowNames();
    const shown = () => screen.queryByRole("button", { name: "Close details" });
    click(0);
    expect(location.hash).toBe(`#pkg=${first}`);
    click(1);
    expect(location.hash).toBe(`#pkg=${second}`);
    expect(screen.getByRole("heading", { name: second! })).toBeTruthy();
    click(1);
    expect(location.hash).toBe("");
    expect(shown()).toBeNull();
    // The keyboard does the same.
    const scroller = screen.getByRole("grid", { name: "Packages" }).closest(".aps-table-scroll")!;
    fireEvent.keyDown(scroller, { key: "Enter" });
    expect(shown()).toBeTruthy();
    fireEvent.keyDown(scroller, { key: "Enter" });
    expect(shown()).toBeNull();
  });

  it("shows the selected icon, the status filter and unknown selected names", async () => {
    renderApp();
    await waitForTable();
    await screen.findByText(/1 selected package is not available: not-there/);
    fireEvent.click(screen.getByRole("button", { name: "2 packages manually selected" }));
    await waitFor(() => expect(rowNames()).toEqual(["vim"]));
    expect(location.hash).toBe("#status=selected");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(dataRows()[0] as HTMLElement).getByTitle("Manually selected")).toBeTruthy();
  });

  it("restores the view from the hash", async () => {
    history.replaceState(null, "", "/#q=debuginfo&label=debug");
    renderApp();
    await waitFor(() => expect(rowNames()).toEqual(["kmod-debuginfo"]));
    expect((screen.getByLabelText("Search packages") as HTMLInputElement).value).toBe("debuginfo");
  });

  it("explains a missing data service", async () => {
    server.daemon = null;
    renderApp();
    await screen.findByText("The package data service is not running");
  });

  it("shows the daemon's progress until the data is ready", async () => {
    server.daemon = { formatVersion: 1, daemonVersion: __APP_VERSION__, state: "indexing", updatedAt: "now" };
    renderApp();
    await screen.findByText("Reading the package lists of the repositories…");
  });

  it("shows the installation notice instead of the list outside configuring", async () => {
    server.stage = "installing";
    renderApp();
    await screen.findByText("Package selection is not available during installation");
    expect(server.requests.some((r) => r.includes("/data/"))).toBe(false);
  });

  it("drops the list when the stage changes", async () => {
    renderApp();
    await waitForTable();
    server.stage = "installing";
    act(() => FakeWebSocket.instances[0]!.emit({ type: "StageChanged", stage: "installing" }));
    await screen.findByText("Package selection is not available during installation");
    expect(dataRows().length).toBe(0);
  });

  it("swaps in a new generation, keeps the search and says so (§8.7)", async () => {
    history.replaceState(null, "", "/#q=htop");
    renderApp();
    await waitFor(() => expect(rowNames()).toEqual(["htop"]));
    ({ manifest, index } = gen2);
    server.daemon = { ...server.daemon!, generation: "g2", updatedAt: "later" };
    act(() => FakeWebSocket.instances[0]!.emit({ type: "ProposalChanged", scope: "software" }));
    await waitFor(() => expect(rowNames()).toEqual(["htop", "htop-ng"]));
    await screen.findByText("Package list updated");
    expect((screen.getByLabelText("Search packages") as HTMLInputElement).value).toBe("htop");
  });

  it("finds a generation that the daemon publishes after Agama's last event (§8.7)", async () => {
    history.replaceState(null, "", "/#q=htop");
    renderApp();
    await waitFor(() => expect(rowNames()).toEqual(["htop"]));
    // Agama is done (the last event), the daemon notices the change only later.
    act(() => FakeWebSocket.instances[0]!.emit({ type: "ProposalChanged", scope: "software" }));
    await new Promise((r) => setTimeout(r, 1500));
    ({ manifest, index } = gen2);
    server.daemon = { ...server.daemon!, generation: "g2", updatedAt: "later" };
    // Without the follow-up polling this would wait for the 30 s safety poll.
    await waitFor(() => expect(rowNames()).toEqual(["htop", "htop-ng"]), { timeout: 3000 });
  });

  it("refuses an Agama without API version 2", async () => {
    server.apiVersion = null;
    renderApp();
    await screen.findByText("Unsupported Agama version");
  });

  it("asks for a reload when the data format is unknown", async () => {
    server.daemon = { ...server.daemon!, formatVersion: 2 as 1 };
    renderApp();
    await screen.findByText("The package data service is newer than this page");
  });
});

const bar = () => screen.queryByRole("region", { name: "Pending changes" });
const overlay = () => screen.queryByText("Applying the changes…");
const searchFor = async (text: string, names: string[]) => {
  fireEvent.change(screen.getByLabelText("Search packages"), { target: { value: text } });
  await waitFor(() => expect(rowNames()).toEqual(names));
};
const packagesSent = () =>
  server.patches.map((p) => (p as { update: { software: { packages: string[] } } }).update.software.packages);

describe("selection (§8.6)", () => {
  it("selects with the checkbox and applies in one PATCH", async () => {
    renderApp();
    await waitForTable();
    await searchFor("htop", ["htop"]);
    fireEvent.click(screen.getByLabelText("Select htop"));
    expect(within(dataRows()[0] as HTMLElement).getByText("Pending add")).toBeTruthy();
    expect(within(bar()!).getByText("1 change (+1 −0)")).toBeTruthy();
    expect(screen.getByText("1 pending change")).toBeTruthy();
    expect(JSON.parse(sessionStorage.getItem("aps-draft")!)).toEqual({ add: ["htop"], remove: [] });

    expect(overlay()).toBeNull();
    fireEvent.click(within(bar()!).getByRole("button", { name: "Apply" }));
    // Over the list, not in its scroll area: it must not scroll away.
    expect(overlay()!.closest(".aps-drawer-body")).toBeTruthy();
    expect(overlay()!.closest(".aps-table-scroll")).toBeNull();
    // The bar only has the progress message; the spinner is in the overlay.
    expect(within(bar()!).getByText("Sending the selection to the installer…")).toBeTruthy();
    expect(bar()!.querySelector(".pf-v6-c-spinner")).toBeNull();
    await screen.findByText("Selection applied");
    expect(overlay()).toBeNull();
    expect(packagesSent()).toEqual([["vim", "not-there", "htop"]]);
    await waitFor(() => expect(bar()).toBeNull());
    await screen.findByText("3 packages manually selected");
    expect(within(dataRows()[0] as HTMLElement).getByTitle("Manually selected")).toBeTruthy();
    expect(within(dataRows()[0] as HTMLElement).queryByText("Pending add")).toBeNull();
    expect(sessionStorage.getItem("aps-draft")).toBeNull();
  });

  it("locks the list while the installer runs another software job", async () => {
    const task = { id: 7, name: "software_config", description: "", scope: "software" };
    const progress = { scope: "software", size: 3, steps: [], step: "Refreshing metadata", index: 2 };
    const emit = (e: unknown) => act(() => FakeWebSocket.instances.at(-1)!.emit(e));
    const job = () => document.querySelector(".aps-overlay")?.textContent;
    const button = (name: string) => within(bar()!).getByRole<HTMLButtonElement>("button", { name });
    renderApp();
    await waitForTable();
    await searchFor("htop", ["htop"]);
    fireEvent.click(screen.getByLabelText("Select htop"));
    expect(button("Apply").disabled).toBe(false);

    emit({ type: "ProgressChanged", progress: { ...progress, scope: "storage" } });
    expect(job()).toBeUndefined();
    // Queued already counts; then the steps are shown.
    server.tasks = [task];
    emit({ type: "TaskAdded", task });
    await waitFor(() => expect(job()).toBe("The installer is updating the software proposal…"));
    server.progresses = [progress];
    emit({ type: "ProgressChanged", progress });
    await waitFor(() => expect(job()).toBe("The installer is updating the software proposal: Refreshing metadata"));
    fireEvent.click(screen.getByLabelText("Select htop"));
    expect(within(bar()!).getByText("1 change (+1 −0)")).toBeTruthy();
    for (const name of ["Review", "Discard", "Apply"]) expect(button(name).disabled).toBe(true);

    server.progresses = [];
    emit({ type: "ProgressFinished", scope: "software" });
    await waitFor(() => expect(job()).toBe("The installer is updating the software proposal…"));
    server.tasks = [];
    emit({ type: "TaskFinished", task, remaining: 0 });
    await waitFor(() => expect(job()).toBeUndefined());
    expect(button("Apply").disabled).toBe(false);
  });

  it("shows a job that was running before the page was opened, and its end without an event", async () => {
    server.tasks = [{ id: 7, name: "software_config", scope: "software" }];
    renderApp();
    await waitForTable();
    expect(document.querySelector(".aps-overlay")).not.toBeNull();
    server.tasks = [];
    await waitFor(() => expect(document.querySelector(".aps-overlay")).toBeNull(), { timeout: 4000 });
  });

  it("toggles the focused row with Space and opens the details with Enter", async () => {
    renderApp();
    await waitForTable();
    await searchFor("vim", ["vim"]);
    const grid = screen.getByRole("grid", { name: "Packages" });
    const scroller = grid.closest(".aps-table-scroll") as HTMLElement;
    fireEvent.keyDown(scroller, { key: "ArrowDown" });
    fireEvent.keyDown(scroller, { key: " " });
    expect(within(dataRows()[0] as HTMLElement).getByText("Pending remove")).toBeTruthy();
    fireEvent.keyDown(scroller, { key: "Enter" });
    fireEvent.click(await screen.findByRole("button", { name: "Undo the removal" }));
    expect(bar()).toBeNull();
  });

  it("reviews the changes and undoes one of them", async () => {
    renderApp();
    await waitForTable();
    await searchFor("htop", ["htop"]);
    fireEvent.click(screen.getByLabelText("Select htop"));
    await searchFor("vim", ["vim"]);
    fireEvent.click(screen.getByLabelText("Select vim"));
    fireEvent.click(within(bar()!).getByRole("button", { name: "Review" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("1 package to add")).toBeTruthy();
    expect(within(dialog).getByText("1 package to remove")).toBeTruthy();
    const vimRow = within(dialog).getByText("vim").closest("tr")!;
    fireEvent.click(within(vimRow).getByRole("button", { name: "Undo" }));
    expect(within(dialog).queryByText("1 package to remove")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    await screen.findByText("Selection applied");
    expect(packagesSent()).toEqual([["vim", "not-there", "htop"]]);
  });

  it("removes an unknown name from the quick view", async () => {
    renderApp();
    await waitForTable();
    fireEvent.click(await screen.findByRole("button", { name: "Manage my selection" }));
    const dialog = await screen.findByRole("dialog");
    const row = within(dialog).getByText("not-there").closest("tr")!;
    expect(within(row).getByText("Not found")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    expect(within(row).getByText("Pending remove")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    fireEvent.click(within(bar()!).getByRole("button", { name: "Apply" }));
    await screen.findByText("Selection applied");
    expect(packagesSent()).toEqual([["vim"]]);
    await waitFor(() => expect(screen.queryByText(/is not available: not-there/)).toBeNull());
  });

  it("drops satisfied draft entries when the config changes elsewhere", async () => {
    renderApp();
    await waitForTable();
    await searchFor("htop", ["htop"]);
    fireEvent.click(screen.getByLabelText("Select htop"));
    expect(bar()).not.toBeNull();
    server.packages = ["vim", "htop"];
    act(() => FakeWebSocket.instances.at(-1)!.emit({ type: "ConfigChanged", scope: "software" }));
    await waitFor(() => expect(bar()).toBeNull());
    expect(within(dataRows()[0] as HTMLElement).getByTitle("Manually selected")).toBeTruthy();
    expect(within(dataRows()[0] as HTMLElement).queryByText("Pending add")).toBeNull();
    expect(server.patches).toEqual([]);
  });

  it("keeps the draft when Agama rejects it and retries", async () => {
    server.patchStatus = 422;
    renderApp();
    await waitForTable();
    await searchFor("htop", ["htop"]);
    fireEvent.click(screen.getByLabelText("Select htop"));
    fireEvent.click(within(bar()!).getByRole("button", { name: "Apply" }));
    await screen.findByText("The installer rejected the changes: Invalid config");
    expect(screen.getByText("the stage changed")).toBeTruthy();
    expect(overlay()).toBeNull();
    expect(within(bar()!).getByText("1 change (+1 −0)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Selection applied");
    expect(server.packages).toEqual(["vim", "not-there", "htop"]);
  });

  it("keeps the draft over a reload", async () => {
    renderApp();
    await waitForTable();
    await searchFor("htop", ["htop"]);
    fireEvent.click(screen.getByLabelText("Select htop"));
    cleanup();
    renderApp();
    await waitForTable();
    expect(within(bar()!).getByText("1 change (+1 −0)")).toBeTruthy();
  });

  it("says that unapplied changes were discarded when the installation started", async () => {
    sessionStorage.setItem("aps-draft", JSON.stringify({ add: ["htop", "mc"], remove: [] }));
    server.stage = "installing";
    renderApp();
    await screen.findByText("2 changes that were not applied have been discarded.");
    expect(sessionStorage.getItem("aps-draft")).toBeNull();
  });

  it("shows Agama's software issues", async () => {
    server.packages = ["vim"];
    server.issues = [
      { scope: "software", class: "selectResolvable", description: "Cannot select foo" },
      { scope: "users", class: "noAuth", description: "Define a user" },
    ];
    renderApp();
    await waitForTable();
    await screen.findByText("The installer reports 1 software issue");
    fireEvent.click(screen.getByRole("button", { name: "Show the issues" }));
    expect(screen.getByText("Cannot select foo")).toBeTruthy();
    expect(screen.queryByText("Define a user")).toBeNull();
  });
});

function installSet(id: string, over: Partial<InstallEstimate> = {}): InstallEstimate {
  return {
    formatVersion: 1,
    id,
    source: "agama-testcase",
    generation: "g1",
    computedAt: "now",
    durationMs: 1,
    result: "ok",
    packages: [
      { name: "vim", edition: "1.0-1", arch: "x86_64", repo: "oss" },
      { name: "htop", edition: "1.0-1", arch: "x86_64", repo: "oss" },
    ],
    patterns: ["base"],
    products: ["openSUSE"],
    ...over,
  };
}

describe("installation set (§8.5, M4)", () => {
  it("marks the rows, shows Agama's size only and filters by the set", async () => {
    server.estimates.e1 = installSet("e1");
    server.daemon = { ...server.daemon!, estimateId: "e1", estimateState: "ok", estimateSource: "agama-testcase" };
    renderApp();
    await waitForTable();
    const link = await screen.findByRole("button", { name: "2 packages selected in total / 2.60 GiB" });
    // The only size is proposal.software.usedSpace.
    const summary = screen.getByLabelText("Summary").textContent!;
    expect(summary).toBe("2 packages manually selected, 2 packages selected in total / 2.60 GiB");
    expect(summary.match(/[\d.]+ [KMGT]iB/g)).toEqual(["2.60 GiB"]);
    await searchFor("htop", ["htop"]);
    const checkbox = () => within(dataRows()[0] as HTMLElement).getByRole<HTMLInputElement>("checkbox");
    const icon = () => checkbox().parentElement!.querySelector("img")!.getAttribute("src");
    expect(checkbox()).toMatchObject({ checked: false, title: "Installed automatically" });
    expect(icon()).toBe(packageInstallAuto);
    fireEvent.click(dataRows()[0]!.querySelectorAll("td")[1]!);
    await screen.findByText("Will be installed as a dependency; it cannot be deselected here.");
    await searchFor("vim", ["vim"]);
    expect(checkbox()).toMatchObject({ checked: true, title: "Manually selected" });
    expect(icon()).toBe(packageInstall);
    fireEvent.click(checkbox());
    expect(checkbox()).toMatchObject({ checked: false, title: "Not selected" });
    expect(icon()).toBe(packageAvailable);
    try {
      document.documentElement.classList.add("pf-v6-theme-dark");
      await waitFor(() => expect(icon()).toBe(packageAvailableDark));
    } finally {
      document.documentElement.classList.remove("pf-v6-theme-dark");
    }
    await waitFor(() => expect(icon()).toBe(packageAvailable));
    fireEvent.click(checkbox());
    fireEvent.change(screen.getByLabelText("Search packages"), { target: { value: "" } });
    fireEvent.click(link);
    await waitFor(() => expect(rowNames()).toEqual(["htop", "vim"]));
    expect(location.hash).toContain("status=selected%2Cauto");
  });

  it("filters by a pattern with a click on its label", async () => {
    patterns = { base: { package: "patterns-base", visible: true, requires: ["htop"], recommends: [] } };
    server.estimates.e1 = installSet("e1");
    server.daemon = { ...server.daemon!, estimateId: "e1", estimateState: "ok", estimateSource: "agama-testcase" };
    renderApp();
    await waitForTable();
    await screen.findByRole("button", { name: "In pattern: base" });
    const inTable = () => screen.getByRole("button", { name: "In pattern: base" });
    // The search and the other filters are cleared.
    fireEvent.click(screen.getByRole("button", { name: /selected in total/ }));
    await waitFor(() => expect(rowNames()).toEqual(["htop", "vim"]));
    // The keyboard presses the button too, without opening the details.
    fireEvent.keyDown(inTable(), { key: "Enter" });
    expect(location.hash).toBe("#status=selected%2Cauto");
    fireEvent.click(inTable());
    await waitFor(() => expect(rowNames()).toEqual(["htop"]));
    expect(location.hash).toBe("#pattern=base");

    // The same label in the details.
    fireEvent.click(dataRows()[0]!.querySelectorAll("td")[1]!);
    act(() => {
      history.replaceState(null, "", "/#pkg=htop");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(rowNames().length).toBeGreaterThan(1));
    fireEvent.click(
      screen.getAllByRole("button", { name: "In pattern: base" }).find((b) => b.closest(".aps-details"))!,
    );
    await waitFor(() => expect(rowNames()).toEqual(["htop"]));
    expect(location.hash).toBe("#pattern=base&pkg=htop");
  });

  it("shows only the total when no package is selected manually", async () => {
    server.packages = [];
    server.estimates.e1 = installSet("e1");
    server.daemon = { ...server.daemon!, estimateId: "e1", estimateState: "ok", estimateSource: "agama-testcase" };
    renderApp();
    await waitForTable();
    await screen.findByRole("button", { name: /selected in total/ });
    expect(screen.getByLabelText("Summary").textContent).toBe("2 packages selected in total / 2.60 GiB");
  });

  it("marks an estimate and its conflicts", async () => {
    server.estimates.z1 = installSet("z1", {
      source: "zypper-dry-run",
      result: "conflict",
      problems: ["postfix conflicts with exim"],
      inputs: { patterns: [], packages: ["vim", "nope"], skippedUnknown: ["nope"], onlyRequired: false },
    });
    server.daemon = {
      ...server.daemon!,
      estimateId: "z1",
      estimateState: "conflict",
      estimateSource: "zypper-dry-run",
    };
    renderApp();
    await waitForTable();
    await screen.findByRole("button", { name: "2 packages selected in total (estimate) / 2.60 GiB" });
    expect(screen.getByText("without nope")).toBeTruthy();
    fireEvent.click(screen.getByText("Dependency conflicts (estimate)"));
    await screen.findByText("postfix conflicts with exim");
    await searchFor("htop", ["htop"]);
    expect(within(dataRows()[0] as HTMLElement).getByTitle("Installed automatically")).toBeTruthy();
  });

  it("shows Agama's used space alone without a set", async () => {
    server.estimates.f1 = installSet("f1", { source: "zypper-dry-run", result: "failed", packages: [] });
    server.daemon = { ...server.daemon!, estimateId: "f1", estimateState: "failed", estimateSource: "zypper-dry-run" };
    renderApp();
    await waitForTable();
    await screen.findByText("No installation set");
    expect(screen.getByText("Agama used space 2.60 GiB")).toBeTruthy();
  });

  it("follows a new set after a proposal", async () => {
    server.estimates.e1 = installSet("e1");
    server.daemon = { ...server.daemon!, estimateId: "e1", estimateState: "ok", estimateSource: "agama-testcase" };
    renderApp();
    await screen.findByRole("button", { name: /2 packages selected in total/ });
    server.estimates.e2 = installSet("e2", {
      packages: [...installSet("e2").packages, { name: "pkg-00001", edition: "1.0-1", arch: "x86_64", repo: "oss" }],
    });
    act(() => FakeWebSocket.instances[0]!.emit({ type: "ProposalChanged", scope: "software" }));
    await new Promise((r) => setTimeout(r, 300));
    server.daemon = { ...server.daemon!, estimateId: "e2" };
    const t0 = Date.now();
    await screen.findByRole("button", { name: /3 packages selected in total/ }, { timeout: 2000 });
    // The fast follow-up polling (250 ms) finds it well within the 1 s budget.
    expect(Date.now() - t0).toBeLessThan(900);
  });
});

describe("translations (§12a)", () => {
  const de = compileCatalog(
    readFileSync(path.resolve(import.meta.dirname, "../../../scripts/test/fixtures/de.po"), "utf8"),
    "de",
  );

  it("follows Agama's UI language and keeps the draft when it changes", async () => {
    setCatalogLoaders({ de });
    server.locale = "de_DE.UTF-8";
    renderApp();
    await waitForTable();
    expect(screen.getByText("Erweiterung: Paketauswahl")).toBeTruthy();
    expect(screen.getByText("5.000 von 5.000 Paketen werden angezeigt")).toBeTruthy();
    // Not translated in the catalog: English.
    expect(screen.getByLabelText("Search packages")).toBeTruthy();
    expect(document.documentElement.lang).toBe("de-DE");

    fireEvent.click(screen.getByLabelText("Select htop"));
    server.locale = "en_US.UTF-8";
    act(() => FakeWebSocket.instances.at(-1)!.emit({ type: "SystemChanged", scope: "l10n" }));
    await screen.findByText("Extension: Package selection");
    await waitForTable();
    expect(screen.getByText("Showing 5,000 of 5,000 packages")).toBeTruthy();
    expect(document.documentElement.lang).toBe("en-US");
    // The page was remounted; the pending change is still there.
    await screen.findByText("1 pending change");
  });

  it("stays English without a catalog for the language", async () => {
    setCatalogLoaders({ de });
    server.locale = "ja_JP.UTF-8";
    renderApp();
    await waitForTable();
    expect(screen.getByText("Extension: Package selection")).toBeTruthy();
    expect(screen.getByText("Showing 5,000 of 5,000 packages")).toBeTruthy();
  });

  it("does not remount for other system changes", async () => {
    setCatalogLoaders({ de });
    server.locale = "de_DE.UTF-8";
    renderApp();
    await waitForTable();
    const table = screen.getByRole("grid");
    act(() => FakeWebSocket.instances.at(-1)!.emit({ type: "SystemChanged", scope: "l10n" }));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.getByRole("grid")).toBe(table);
  });
});
