// The UI extension's own connection to Agama's events (§8.9, "Updates"). It is opened only after a
// successful GET /api/auth, because a refused WebSocket logs a console error. On a close it
// backs off from 5 s to 60 s and checks the login again before reconnecting.

import { loggedIn } from "./api.ts";

export interface AgamaEvent {
  type?: string;
  scope?: string;
  stage?: string;
}

export const MIN_BACKOFF_MS = 5000;
export const MAX_BACKOFF_MS = 60_000;

export class Events {
  private ws: WebSocket | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private backoff = MIN_BACKOFF_MS;
  private readonly onEvent: (e: AgamaEvent) => void;
  /** Called after a reconnect: events may have been missed. */
  private readonly onReconnect: () => void;
  /** Called when the login is gone (401): the controller goes back to waiting. */
  private readonly onLoggedOut: () => void;
  private wanted = false;

  constructor(handlers: { onEvent: (e: AgamaEvent) => void; onReconnect: () => void; onLoggedOut: () => void }) {
    this.onEvent = handlers.onEvent;
    this.onReconnect = handlers.onReconnect;
    this.onLoggedOut = handlers.onLoggedOut;
  }

  get connected(): boolean {
    return this.ws !== undefined;
  }

  /** Opens the connection; the caller has checked the login. */
  open(): void {
    this.wanted = true;
    if (this.ws || this.timer) return;
    this.connect(false);
  }

  close(): void {
    this.wanted = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    const ws = this.ws;
    this.ws = undefined;
    ws?.close();
  }

  private connect(reconnect: boolean): void {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = MIN_BACKOFF_MS;
      if (reconnect) this.onReconnect();
    };
    ws.onmessage = (m) => {
      let e: AgamaEvent;
      try {
        e = JSON.parse(String(m.data)) as AgamaEvent;
      } catch {
        return;
      }
      if (e && typeof e === "object") this.onEvent(e);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      if (this.wanted) this.retry();
    };
  }

  private retry(): void {
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void loggedIn().then((ok) => {
        if (!this.wanted || this.ws || this.timer) return;
        if (ok === false) {
          this.wanted = false;
          this.onLoggedOut();
        } else if (ok) this.connect(true);
        else this.retry();
      });
    }, delay);
  }
}
