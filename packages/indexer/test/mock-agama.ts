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
