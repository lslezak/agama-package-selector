// Ties the packages summary and the Software page section to their data (§8.9, "Behaviour"
// 3–7): inserts them on DOM changes, loads the selection, the issues and the installation set,
// follows Agama's events and the daemon's status.json, and goes inert outside `configuring`.

import * as api from "./api.ts";
import { ensureSoftwareSection, renderSoftwareSection, SECTION_ID } from "./software.tsx";
import { setLocale } from "./i18n.ts";
import { ensureSummary, renderSummary, SUMMARY_ID } from "./summary.tsx";
import { softwareView, summaryView, type PackagesState } from "./view.ts";
import { Events, type AgamaEvent } from "./ws.ts";

/** Events are coalesced: Agama sends several per change (§2.3). */
export const REFRESH_DEBOUNCE_MS = 300;
/** status.json polling: right after a software change, while the daemon works, otherwise. */
export const POLL_FAST_MS = 1000;
export const POLL_BUSY_MS = 2000;
export const POLL_IDLE_MS = 30_000;
/** How long after a software event a new installation set is expected (§9: ≤ 3 s with zypper). */
export const FAST_POLL_WINDOW_MS = 15_000;

/** Retry of the login check when Agama could not be reached. */
export const START_RETRY_MS = 5000;

const SOFTWARE_EVENTS = new Set(["ConfigChanged", "ProposalChanged", "IssuesChanged"]);

/** Wraps every callback: on an unexpected error the extension logs once and switches itself off. */
export type Guard = <A extends unknown[]>(fn: (...args: A) => unknown) => (...args: A) => void;

export class Controller {
  readonly state: PackagesState = { notFound: 0 };
  private readonly doc: Document;
  private readonly guard: Guard;
  private readonly events: Events;
  /** The login was checked and the events are followed. */
  private active = false;
  private starting = false;
  /** Outside `configuring`: no data files, no events (§6.8). */
  private inert = false;
  private disabled = false;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private refreshing: Promise<void> | undefined;
  private refreshAgain = false;
  private fastUntil = 0;
  private daemonBusy = false;
  private estimate: { id: string; value: PackagesState["install"] } | undefined;

  constructor(doc: Document, guard: Guard) {
    this.doc = doc;
    this.guard = guard;
    this.events = new Events({
      onEvent: guard((e: AgamaEvent) => this.onEvent(e)),
      // Events may have been missed meanwhile, a language change among them.
      onReconnect: guard(() => this.reloadLanguage()),
      onLoggedOut: guard(() => this.deactivate()),
    });
    doc.addEventListener(
      "visibilitychange",
      guard(() => this.onVisibility()),
    );
  }

  /** Called for every DOM mutation batch, so it has to be cheap. */
  onMutation(): void {
    if (this.disabled) return;
    const summary = ensureSummary(this.doc);
    if (summary?.inserted) renderSummary(summary.summary, summaryView(this.state));
    const section = ensureSoftwareSection(this.doc);
    if (section?.inserted) renderSoftwareSection(section.section, softwareView(this.state));
    if (!summary?.inserted && !section?.inserted) return;
    // The overview or the Software page was (re-)entered: start, or bring it up to date.
    if (!this.active) this.guard(() => this.start())();
    else this.scheduleRefresh(0);
  }

  /** The packages summary or the Software page section is shown. */
  private shown(): boolean {
    return !!(this.doc.getElementById(SUMMARY_ID) ?? this.doc.getElementById(SECTION_ID));
  }

  disable(): void {
    this.disabled = true;
    this.deactivate();
  }

  private async start(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      // The overview is only shown after the login, but check before opening the WebSocket.
      const ok = await api.loggedIn();
      if (this.disabled) return;
      if (ok === undefined) {
        // Agama is not reachable right now: try again while the summary is shown.
        setTimeout(
          this.guard(() => this.shown() && !this.active && this.start()),
          START_RETRY_MS,
        );
        return;
      }
      if (!ok) return;
      this.active = true;
      await this.loadLanguage();
      await this.refresh();
      if (!this.inert && this.visible()) this.events.open();
    } finally {
      this.starting = false;
    }
  }

  /** Back to waiting for the next time the summary or the section is inserted (logout, disabled). */
  private deactivate(): void {
    this.active = false;
    this.events.close();
    clearTimeout(this.refreshTimer);
    clearTimeout(this.pollTimer);
    this.refreshTimer = this.pollTimer = undefined;
  }

  private visible(): boolean {
    return this.doc.visibilityState !== "hidden";
  }

  private onVisibility(): void {
    if (!this.active || this.inert) return;
    if (!this.visible()) {
      this.events.close();
      clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    } else {
      this.events.open();
      this.guard(() => this.reloadLanguage())();
    }
  }

  /** Agama's UI language (§12a); /api/system is large, so only at the start and on changes. */
  private async loadLanguage(): Promise<void> {
    const locale = await api.uiLocale();
    if (locale !== undefined) await setLocale(locale);
  }

  private async reloadLanguage(): Promise<void> {
    await this.loadLanguage();
    this.render();
    this.scheduleRefresh(0);
  }

  private onEvent(e: AgamaEvent): void {
    if (e.type === "StageChanged") this.scheduleRefresh(0);
    else if (e.type === "SystemChanged" && e.scope === "l10n") this.guard(() => this.reloadLanguage())();
    else if (e.scope === "software" && e.type && SOFTWARE_EVENTS.has(e.type)) {
      // The daemon publishes a new installation set shortly after the proposal (§6.4).
      this.fastUntil = Date.now() + FAST_POLL_WINDOW_MS;
      this.scheduleRefresh(REFRESH_DEBOUNCE_MS);
    }
  }

  private scheduleRefresh(delay: number): void {
    if (!this.active) return;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(
      this.guard(() => {
        this.refreshTimer = undefined;
        return this.refresh();
      }),
      delay,
    );
  }

  /** Loads everything the summary and the section show; serialised, a request during a refresh runs once more. */
  private refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.refreshAgain = false;
        await this.load();
      } while (this.refreshAgain && this.active);
    })().finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  private async load(): Promise<void> {
    const [stage, selected, notFound] = await Promise.all([api.stage(), api.selectedPackages(), api.notFoundCount()]);
    if (stage !== undefined) this.state.stage = stage;
    if (selected !== undefined) this.state.selected = selected;
    if (notFound !== undefined) this.state.notFound = notFound;
    if (this.state.stage !== undefined && this.state.stage !== "configuring") {
      // The installation started: the data is gone (§6.8); show the selection only.
      this.inert = true;
      this.events.close();
      clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    } else {
      this.inert = false;
      await this.loadDaemon();
      this.schedulePoll();
    }
    this.render();
  }

  /** status.json and, when it names a new one, the installation set. */
  private async loadDaemon(): Promise<void> {
    const status = await api.daemonStatus();
    if (status === undefined) return;
    if (status === "missing") {
      this.state.daemon = "missing";
      this.daemonBusy = false;
      return;
    }
    this.state.daemon = "running";
    this.daemonBusy =
      status.state === "starting" ||
      status.state === "indexing" ||
      status.state === "estimating" ||
      status.state === "waiting-for-repos" ||
      status.estimateState === "pending";
    const id = status.estimateId;
    if (!id || status.estimateState === "disabled" || status.estimateState === "failed") {
      this.estimate = undefined;
      this.state.install = undefined;
      return;
    }
    if (this.estimate?.id !== id) {
      const value = await api.installSet(id);
      // Keep the previous size while a file cannot be read; it is retried on the next poll.
      if (value === undefined) return;
      this.estimate = { id, value };
    }
    this.state.install = this.estimate.value;
  }

  private schedulePoll(): void {
    clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
    if (!this.active || this.inert || !this.visible() || !this.doc.getElementById(SUMMARY_ID)) return;
    const delay = Date.now() < this.fastUntil ? POLL_FAST_MS : this.daemonBusy ? POLL_BUSY_MS : POLL_IDLE_MS;
    this.pollTimer = setTimeout(
      this.guard(async () => {
        this.pollTimer = undefined;
        if (this.refreshing || this.refreshTimer || this.inert) return;
        await this.loadDaemon();
        this.render();
        this.schedulePoll();
      }),
      delay,
    );
  }

  private render(): void {
    const summary = this.doc.getElementById(SUMMARY_ID);
    if (summary) renderSummary(summary, summaryView(this.state));
    const section = this.doc.getElementById(SECTION_ID);
    if (section) renderSoftwareSection(section, softwareView(this.state));
  }
}
