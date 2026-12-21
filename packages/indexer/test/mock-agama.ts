// A mock of the Agama HTTP API and event WebSocket used by the daemon (SPECIFICATION.md §2.3).

import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

export interface MockStatus {
  stage: string;
  tasks: { id: number; name: string; description: string; scope: string }[];
  progresses: { scope: string; size: number; steps: string[]; step: string; index: number }[];
}

export class MockAgama {
  token = "test-token";
  status: MockStatus = { stage: "configuring", tasks: [], progresses: [] };
  config: Record<string, unknown> = { product: { id: "Tumbleweed" } };
  proposal: Record<string, unknown> = { software: { usedSpace: 1000, patterns: { selinux: "user", kde: "none" } } };
  /** Config writes (PUT/PATCH), in order, with their bodies. */
  readonly writes: { method: string; body: unknown }[] = [];
  /** Called after each config write; a test can change the config again (a lost race). */
  afterWrite: (() => void) | undefined;
  /** Refuse WebSocket upgrades (simulates a down WebSocket). */
  refuseWs = false;
  readonly requests: string[] = [];
  readonly unauthorized: string[] = [];
  private server: http.Server | undefined;
  private wss: WebSocketServer | undefined;
  private readonly sockets = new Set<WebSocket>();
  url = "";

  async start(): Promise<string> {
    this.wss = new WebSocketServer({ noServer: true });
    this.server = http.createServer((req, res) => {
      const auth = req.headers.authorization;
      this.requests.push(`${req.method} ${req.url}`);
      if (auth !== `Bearer ${this.token}`) {
        this.unauthorized.push(`${req.method} ${req.url}`);
        res.writeHead(401).end();
        return;
      }
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
      };
      if (req.method === "GET" && req.url === "/api/status") return json(this.status);
      if (req.method === "GET" && req.url === "/api/config") return json(this.config);
      if (req.method === "GET" && req.url === "/api/proposal") return json(this.proposal);
      if ((req.method === "PUT" || req.method === "PATCH") && req.url === "/api/config") {
        let body = "";
        req.on("data", (c: Buffer) => (body += c.toString()));
        req.on("end", () => {
          const parsed = JSON.parse(body) as Record<string, unknown>;
          this.writes.push({ method: req.method!, body: parsed });
          // Agama: PATCH merges objects and replaces arrays; PUT replaces the whole config.
          this.config = req.method === "PUT" ? parsed : merge(this.config, parsed["update"] as Record<string, unknown>);
          this.afterWrite?.();
          res.writeHead(200).end();
        });
        return;
      }
      res.writeHead(404).end();
    });
    this.server.on("upgrade", (req, socket, head) => {
      if (this.refuseWs || req.url !== "/api/ws" || req.headers.authorization !== `Bearer ${this.token}`) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.sockets.add(ws);
        ws.on("close", () => this.sockets.delete(ws));
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this.url;
  }

  get connections(): number {
    return this.sockets.size;
  }

  send(event: Record<string, unknown>): void {
    const data = JSON.stringify(event);
    for (const ws of this.sockets) ws.send(data);
  }

  /** Drops all WebSocket connections (the daemon reconnects with backoff). */
  dropConnections(): void {
    for (const ws of this.sockets) ws.terminate();
    this.sockets.clear();
  }

  async close(): Promise<void> {
    this.dropConnections();
    this.wss?.close();
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }
}

function merge(base: Record<string, unknown>, update: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(update)) {
    const old = out[k];
    const isObject = (x: unknown): x is Record<string, unknown> =>
      typeof x === "object" && x !== null && !Array.isArray(x);
    out[k] = isObject(old) && isObject(v) ? merge(old, v) : v;
  }
  return out;
}
