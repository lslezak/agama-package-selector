// Agama API client: HTTP with the local root token, and the event WebSocket (SPECIFICATION.md
// §2.3, §6.2). The token is read from /run/agama/token; it is re-read after a 401 and on every
// WebSocket reconnect, and it is never logged.

import { readFile } from "node:fs/promises";
import { log } from "./log.ts";

export interface AgamaTask {
  id: number;
  name: string;
  description?: string;
  scope?: string;
}

export interface AgamaProgress {
  scope: string;
  size?: number;
  step?: string;
  index?: number;
}

export interface AgamaStatus {
  stage: string;
  tasks: AgamaTask[];
  progresses: AgamaProgress[];
}

export interface AgamaConfig {
  product?: { id?: string; mode?: string };
  software?: { packages?: string[]; onlyRequired?: boolean };
  [key: string]: unknown;
}

export interface AgamaProposal {
  software?: {
    /** KiB */
    usedSpace?: number;
    /** Pattern name → "user" | "auto" | "none" */
    patterns?: Record<string, string>;
  };
  [key: string]: unknown;
}

/** An event from /api/ws; internally tagged by "type". */
export interface AgamaEvent {
  type: string;
  scope?: string;
  stage?: string;
  task?: AgamaTask;
  progress?: AgamaProgress;
  [key: string]: unknown;
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class AgamaClient {
  readonly baseUrl: string;
  private readonly tokenFile: string;
  private token: string | undefined;

  constructor(baseUrl: string, tokenFile: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.tokenFile = tokenFile;
  }

  async readToken(): Promise<string> {
    this.token = (await readFile(this.tokenFile, "utf8")).trim();
    return this.token;
  }

  private async request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const token = this.token ?? (await this.readToken());
      const res = await fetch(`${this.baseUrl}/api${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: signal ?? AbortSignal.timeout(10_000),
      });
      if (res.status === 401 && attempt === 0) {
        // The token may have been regenerated (Agama restart).
        await this.readToken();
        continue;
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        throw new HttpError(res.status, `${method} /api${path}: ${res.status} ${res.statusText} ${detail}`.trim());
      }
      return res;
    }
  }

  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return (await (await this.request("GET", path, undefined, signal)).json()) as T;
  }

  getStatus(signal?: AbortSignal): Promise<AgamaStatus> {
    return this.get<AgamaStatus>("/status", signal);
  }

  getConfig(signal?: AbortSignal): Promise<AgamaConfig> {
    return this.get<AgamaConfig>("/config", signal);
  }

  getProposal(signal?: AbortSignal): Promise<AgamaProposal> {
    return this.get<AgamaProposal>("/proposal", signal);
  }

  /** `PATCH /api/config`: objects are merged, arrays are replaced (§2.3). */
  async patchConfig(update: AgamaConfig, signal?: AbortSignal): Promise<void> {
    await this.request("PATCH", "/config", { update }, signal);
  }

  /** `PUT /api/config`: replaces the whole config. */
  async putConfig(config: AgamaConfig, signal?: AbortSignal): Promise<void> {
    await this.request("PUT", "/config", config, signal);
  }

  get wsUrl(): string {
    return this.baseUrl.replace(/^http/, "ws") + "/api/ws";
  }
}

/** True if Agama is busy with software (the quiet period of §6.2 does not allow jobs). */
export function softwareBusy(status: AgamaStatus): boolean {
  return (
    status.progresses.some((p) => p.scope === "software") ||
    status.tasks.some((t) => t.name === "software_config" || t.scope === "software")
  );
}

export interface EventStreamHandlers {
  /** Called after every successful (re)connect. */
  onOpen: () => void;
  onEvent: (event: AgamaEvent) => void;
  onClose?: () => void;
}

/** The /api/ws connection with exponential backoff (1 s → 30 s). */
export class EventStream {
  private ws: WebSocket | undefined;
  private timer: NodeJS.Timeout | undefined;
  private backoff = 1000;
  private closed = false;
  private readonly client: AgamaClient;
  private readonly handlers: EventStreamHandlers;
  connected = false;

  constructor(client: AgamaClient, handlers: EventStreamHandlers) {
    this.client = client;
    this.handlers = handlers;
  }

  start(): void {
    void this.connect();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.ws?.close();
    this.ws = undefined;
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    let token: string;
    try {
      token = await this.client.readToken();
    } catch (e) {
      log.debug(`cannot read the token: ${String(e)}`);
      this.retry();
      return;
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.client.wsUrl, { headers: { Authorization: `Bearer ${token}` } });
    } catch (e) {
      log.debug(`WebSocket: ${String(e)}`);
      this.retry();
      return;
    }
    this.ws = ws;
    ws.addEventListener("open", () => {
      this.connected = true;
      this.backoff = 1000;
      log.debug("WebSocket connected");
      this.handlers.onOpen();
    });
    ws.addEventListener("message", (msg) => {
      if (typeof msg.data !== "string") return;
      let event: AgamaEvent;
      try {
        event = JSON.parse(msg.data) as AgamaEvent;
      } catch {
        return;
      }
      if (event && typeof event.type === "string") this.handlers.onEvent(event);
    });
    ws.addEventListener("close", () => {
      if (this.ws !== ws) return;
      const was = this.connected;
      this.connected = false;
      this.ws = undefined;
      if (was) log.debug("WebSocket closed");
      this.handlers.onClose?.();
      this.retry();
    });
    // An "error" is always followed by "close".
    ws.addEventListener("error", () => undefined);
  }

  private retry(): void {
    if (this.closed) return;
    clearTimeout(this.timer);
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, 30_000);
    this.timer = setTimeout(() => void this.connect(), delay);
  }
}
