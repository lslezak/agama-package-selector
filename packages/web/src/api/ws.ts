// Agama WebSocket events (§2.3) with reconnect and backoff (§8.8).

export interface AgamaEvent {
  type: string;
  scope?: string;
  stage?: string;
  task?: { name?: string; scope?: string };
  [key: string]: unknown;
}

export type ConnectionState = "connecting" | "open" | "closed";

const MIN_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

/** Scope of an event: `scope`, or the scope of its task or progress. */
export function eventScope(e: AgamaEvent): string | undefined {
  if (typeof e.scope === "string") return e.scope;
  if (e.task?.scope) return e.task.scope;
  const progress = e.progress as { scope?: string } | undefined;
  return progress?.scope;
}

export class EventSocket {
  private ws?: WebSocket | undefined;
  private listeners = new Set<(e: AgamaEvent) => void>();
  private stateListeners = new Set<(s: ConnectionState, reconnected: boolean) => void>();
  private backoff = MIN_BACKOFF_MS;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private everOpened = false;
  state: ConnectionState = "connecting";
  private readonly url: string;

  constructor(url = EventSocket.defaultUrl()) {
    this.url = url;
  }

  static defaultUrl(): string {
    return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`;
  }

  start(): void {
    this.closed = false;
    this.connect();
  }

  private setState(s: ConnectionState, reconnected = false) {
    this.state = s;
    for (const l of this.stateListeners) l(s, reconnected);
  }

  private connect() {
    if (this.closed) return;
    this.setState("connecting");
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = MIN_BACKOFF_MS;
      const reconnected = this.everOpened;
      this.everOpened = true;
      this.setState("open", reconnected);
    };
    ws.onmessage = (m) => {
      let e: AgamaEvent;
      try {
        e = JSON.parse(String(m.data)) as AgamaEvent;
      } catch {
        return;
      }
      for (const l of this.listeners) l(e);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      if (this.closed) return;
      this.setState("closed");
      this.timer = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    };
  }

  onEvent(l: (e: AgamaEvent) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** `reconnected` is true for an open after a lost connection: refetch everything (§8.8). */
  onState(l: (s: ConnectionState, reconnected: boolean) => void): () => void {
    this.stateListeners.add(l);
    return () => this.stateListeners.delete(l);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.ws?.close();
    this.ws = undefined;
  }
}
