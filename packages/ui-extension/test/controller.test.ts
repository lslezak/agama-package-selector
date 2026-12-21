// @vitest-environment jsdom
// The card's data and updates against a mocked Agama (§8.9 "Behaviour" 3–7, §14).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonStatus, InstallEstimate } from "@aps/shared";
import { CARD_ID } from "../src/card.ts";
import { Controller, POLL_FAST_MS, REFRESH_DEBOUNCE_MS, type Guard } from "../src/controller.ts";
import { setCatalogs, setLocale } from "../src/i18n.ts";
import { MAX_BACKOFF_MS, MIN_BACKOFF_MS } from "../src/ws.ts";
import { SECTION_ID } from "../src/software.tsx";
import { showOverview, showSoftwarePage } from "./fixture.ts";

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(e: object) {
    this.onmessage?.({ data: JSON.stringify(e) });
  }
  close() {
    this.closed = true;
  }
  /** The server closes the connection. */
  drop() {
    this.closed = true;
    this.onclose?.();
  }
  static get open() {
    return FakeSocket.all.filter((s) => !s.closed);
  }
}

/** A mock Agama plus the daemon's data directory. */
class Server {
  loggedIn = true;
  stage = "configuring";
  locale = "en_US.UTF-8";
  packages: string[] = [];
  issues: { scope: string; class: string }[] = [];
  status: Partial<DaemonStatus> | undefined = { state: "ready" };
  estimates = new Map<string, Partial<InstallEstimate>>();
  requests: string[] = [];
  down = false;

  fetch = async (input: string | URL): Promise<Response> => {
    const url = String(input);
    this.requests.push(url);
    if (this.down) throw new TypeError("NetworkError");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    // Like Agama: 200 with an empty body, or 401 with a problem document.
    if (url === "/api/auth") return this.loggedIn ? new Response("", { status: 200 }) : json({}, 401);
    if (!this.loggedIn) return json({}, 401);
    if (url === "/api/status") return json({ stage: this.stage, tasks: [], progresses: [] });
    if (url === "/api/system") return json({ l10n: { locale: this.locale }, software: {} });
    if (url === "/api/config") return json({ software: { packages: this.packages } });
    if (url === "/api/issues") return json(this.issues);
    if (url === "/packages/data/status.json") return this.status ? json(this.status) : json({}, 404);
    const m = /^\/packages\/data\/estimate-(.+)\.json$/.exec(url);
    const e = m && this.estimates.get(m[1]!);
    return e ? json(e) : json({}, 404);
  };

  count(url: string) {
    return this.requests.filter((r) => r === url).length;
  }
}

let server: Server;
let controller: Controller;
let observer: MutationObserver;
let errors: unknown[];

const guard: Guard =
  (fn) =>
  (...args) => {
    try {
      const r = fn(...args);
      if (r instanceof Promise) r.catch((e: unknown) => errors.push(e));
    } catch (e) {
      errors.push(e);
    }
  };

const card = () => document.getElementById(CARD_ID);
const texts = () =>
  [card()!.querySelector(".pf-v6-c-content")!, ...card()!.querySelectorAll("small")].map((e) => e.textContent);
/** Lets the fetches settle and runs due timers. */
const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};

function start() {
  controller = new Controller(document, guard);
  observer = new MutationObserver(() => controller.onMutation());
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

beforeEach(() => {
  vi.useFakeTimers();
  server = new Server();
  errors = [];
  FakeSocket.all = [];
  vi.stubGlobal("fetch", server.fetch);
  vi.stubGlobal("WebSocket", FakeSocket);
  document.body.innerHTML = "<div id=root></div>";
});

afterEach(() => {
  setCatalogs(undefined);
  void setLocale("en_US");
  observer.disconnect();
  controller.disable();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(errors).toEqual([]);
});

describe("Controller", () => {
  it("does nothing before the overview is shown", async () => {
    start();
    await settle(60_000);
    expect(server.requests).toEqual([]);
    expect(FakeSocket.all).toHaveLength(0);
  });

  it("shows the selection and the installation set, then opens the WebSocket", async () => {
    server.packages = ["htop", "vim"];
    server.status = { state: "ready", estimateId: "e1", estimateState: "ok", estimateSource: "agama-testcase" };
    server.estimates.set("e1", { source: "agama-testcase", result: "ok", packages: new Array(877).fill({}) });
    start();
    showOverview();
    await settle();
    expect(texts()).toEqual(["2 packages selected", "htop, vim", "877 packages will be installed"]);
    expect(server.requests[0]).toBe("/api/auth");
    expect(FakeSocket.open).toHaveLength(1);
    expect(FakeSocket.all[0]!.url).toBe("ws://localhost:3000/api/ws");
  });

  it("does not open the WebSocket without a login", async () => {
    server.loggedIn = false;
    start();
    showOverview();
    await settle(10_000);
    expect(texts()).toEqual(["…"]);
    expect(FakeSocket.all).toHaveLength(0);
    // After the login Agama shows the overview again: the card is inserted and starts.
    server.loggedIn = true;
    showOverview();
    await settle();
    expect(texts()).toEqual(["No additional packages", "Select individual packages"]);
    expect(FakeSocket.open).toHaveLength(1);
  });

  it("updates after software events, debounced, and picks up the new installation set", async () => {
    server.status = { state: "ready", estimateId: "e1", estimateState: "ok", estimateSource: "zypper-dry-run" };
    server.estimates.set("e1", { source: "zypper-dry-run", result: "ok", packages: new Array(800).fill({}) });
    start();
    showOverview();
    await settle();
    expect(texts()).toEqual([
      "No additional packages",
      "Select individual packages",
      "About 800 packages will be installed",
    ]);

    const configs = server.count("/api/config");
    server.packages = ["htop"];
    const ws = FakeSocket.open[0]!;
    ws.send({ type: "ConfigChanged", scope: "software" });
    ws.send({ type: "IssuesChanged", scope: "software" });
    ws.send({ type: "ProposalChanged", scope: "software" });
    ws.send({ type: "ConfigChanged", scope: "network" });
    await settle(REFRESH_DEBOUNCE_MS);
    expect(server.count("/api/config")).toBe(configs + 1);
    expect(texts()).toEqual(["1 package selected", "htop", "About 800 packages will be installed"]);

    // The daemon publishes the new set a little later; the card polls status.json meanwhile.
    server.status = { state: "ready", estimateId: "e2", estimateState: "ok", estimateSource: "zypper-dry-run" };
    server.estimates.set("e2", { source: "zypper-dry-run", result: "ok", packages: new Array(801).fill({}) });
    await settle(POLL_FAST_MS);
    expect(texts()[2]).toBe("About 801 packages will be installed");
    expect(server.count("/packages/data/estimate-e1.json")).toBe(1);
  });

  it("shows names Agama cannot find with the warning icon", async () => {
    server.packages = ["htop", "nope"];
    server.issues = [
      { scope: "software", class: "selectResolvable" },
      { scope: "storage", class: "selectResolvable" },
      { scope: "software", class: "conflict" },
    ];
    start();
    showOverview();
    await settle();
    expect(texts()).toEqual(["2 packages selected", "htop, nope", "1 package not found"]);
    expect(card()!.querySelector("svg")!.getAttribute("data-icon-name")).toBe("warning");
  });

  it("reports a daemon that is not running", async () => {
    server.status = undefined;
    start();
    showOverview();
    await settle();
    expect(texts()).toContain("Package data service is not running");
  });

  it("goes inert outside configuring: no data files, no WebSocket", async () => {
    server.packages = ["htop"];
    server.status = { state: "ready", estimateId: "e1", estimateState: "ok" };
    server.estimates.set("e1", { source: "agama-testcase", result: "ok", packages: [{}] as never });
    start();
    showOverview();
    await settle();
    expect(texts()).toHaveLength(3);
    server.stage = "installing";
    server.status = undefined;
    FakeSocket.open[0]!.send({ type: "StageChanged", stage: "installing" });
    await settle();
    expect(texts()).toEqual(["1 package selected", "htop"]);
    expect(FakeSocket.open).toHaveLength(0);
    const before = server.requests.length;
    await settle(120_000);
    expect(server.requests.length).toBe(before);
    // Navigation re-inserts the card: it still reads the config, but no data file.
    showOverview();
    await settle();
    expect(server.requests.slice(before).filter((r) => r.startsWith("/packages/"))).toEqual([]);
  });

  it("reconnects with a backoff and stops after a logout", async () => {
    start();
    showOverview();
    await settle();
    FakeSocket.open[0]!.drop();
    await settle(MIN_BACKOFF_MS - 1);
    expect(FakeSocket.all).toHaveLength(1);
    await settle(1);
    expect(FakeSocket.open).toHaveLength(1);
    // Agama restarts: a failed reconnect doubles the delay up to the maximum.
    FakeSocket.open[0]!.drop();
    server.down = true;
    await settle(MIN_BACKOFF_MS + 2 * MIN_BACKOFF_MS + 4 * MIN_BACKOFF_MS + MAX_BACKOFF_MS);
    expect(FakeSocket.all).toHaveLength(2);
    server.down = false;
    await settle(MAX_BACKOFF_MS);
    expect(FakeSocket.open).toHaveLength(1);
    // Logged out: no more reconnects until the card is inserted again.
    server.loggedIn = false;
    FakeSocket.open[0]!.drop();
    await settle(10 * MAX_BACKOFF_MS);
    expect(FakeSocket.all).toHaveLength(3);
  });

  it("disconnects while the page is hidden", async () => {
    start();
    showOverview();
    await settle();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeSocket.open).toHaveLength(0);
    const before = server.requests.length;
    await settle(120_000);
    expect(server.requests.length).toBe(before);
    visibility.mockReturnValue("visible");
    server.packages = ["vim"];
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(FakeSocket.open).toHaveLength(1);
    expect(texts()[0]).toBe("1 package selected");
  });

  it("brings the card up to date when the overview is shown again", async () => {
    start();
    showOverview();
    await settle();
    server.packages = ["mc"];
    document.body.innerHTML = "<div id=root><p>Software page</p></div>";
    await settle();
    showOverview();
    await settle();
    expect(texts()).toEqual(["1 package selected", "mc"]);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("follows Agama's UI language", async () => {
    setCatalogs({
      de: {
        language: "de",
        plural: (n) => +(n != 1),
        messages: {
          Packages: ["Pakete"],
          "%s package selected": ["%s Paket ausgewählt", "%s Pakete ausgewählt"],
          "%s package will be installed": ["%s Paket wird installiert", "%s Pakete werden installiert"],
        },
      },
    });
    server.locale = "de_DE.UTF-8";
    server.packages = ["htop", "vim"];
    server.status = { state: "ready", estimateId: "e1", estimateState: "ok" };
    server.estimates.set("e1", { source: "agama-testcase", result: "ok", packages: new Array(1234).fill({}) });
    start();
    showOverview();
    await settle();
    expect(card()!.querySelector("h3")!.textContent!.trim()).toBe("Pakete");
    expect(texts()).toEqual(["2 Pakete ausgewählt", "htop, vim", "1.234 Pakete werden installiert"]);
    expect(server.count("/api/system")).toBe(1);

    // The user switches Agama to English.
    server.locale = "en_US.UTF-8";
    FakeSocket.open[0]!.send({ type: "SystemChanged", scope: "l10n" });
    await settle();
    expect(card()!.querySelector("h3")!.textContent!.trim()).toBe("Packages");
    expect(texts()).toEqual(["2 packages selected", "htop, vim", "1,234 packages will be installed"]);
    // Other system changes do not fetch the large /api/system again.
    FakeSocket.open[0]!.send({ type: "SystemChanged", scope: "software" });
    await settle(1000);
    expect(server.count("/api/system")).toBe(2);
  });

  it("shows the selection on the Software page and follows changes", async () => {
    server.packages = ["htop"];
    start();
    showSoftwarePage();
    await settle();
    const items = () => [...document.querySelectorAll(`#${SECTION_ID} li`)].map((l) => l.textContent);
    expect(items()).toEqual(["htop"]);
    expect(FakeSocket.open).toHaveLength(1);
    server.packages = ["htop", "vim"];
    FakeSocket.open[0]!.send({ type: "ConfigChanged", scope: "software" });
    await settle(REFRESH_DEBOUNCE_MS);
    expect(items()).toEqual(["htop", "vim"]);
    // From the Software page to the overview: the card shows the same selection.
    showOverview();
    await settle();
    expect(texts().slice(0, 2)).toEqual(["2 packages selected", "htop, vim"]);
  });
});
