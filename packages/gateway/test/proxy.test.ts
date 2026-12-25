// The gateway between a client and stand-ins of Agama and the daemon (SPECIFICATION.md §6a.3, §14).

import { randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { without } from "../src/proxy.ts";
import { cleanup, COOKIE, onCleanup, PAGE, request, setup, TAG, TLS } from "./helpers.ts";

afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
});

/** What the gateway writes to the log. */
function captureLog(): () => string {
  const lines: string[] = [];
  for (const stream of [process.stdout, process.stderr])
    vi.spyOn(stream, "write").mockImplementation((text) => lines.push(String(text)) > 0);
  return () => lines.join("");
}

describe("requests to Agama", () => {
  it("passes requests and responses on, over HTTP and HTTPS", async () => {
    const t = await setup();
    for (const [port, secure] of [
      [t.httpPort, false],
      [t.httpsPort, true],
    ] as const) {
      const r = await request(
        {
          port,
          tls: secure,
          method: "PATCH",
          path: "/api/echo?a=%2F&b=%C3%A4",
          headers: { Host: "installer:4443", Origin: "https://installer:4443", Cookie: COOKIE, "X-Api-Version": "2" },
        },
        '{"x":"ä"}',
      );
      expect(r.status).toBe(200);
      expect(r.body).toBe('{"x":"ä"}');
      expect(r.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
      const seen = t.agamaSeen.at(-1)!;
      expect(seen).toMatchObject({ method: "PATCH", url: "/api/echo?a=%2F&b=%C3%A4", body: '{"x":"ä"}' });
      // Agama compares Host and Origin (§2.6b).
      expect(seen.headers).toMatchObject({
        host: "installer:4443",
        origin: "https://installer:4443",
        cookie: COOKIE,
        "x-api-version": "2",
      });
    }
  });

  it("keeps the status, also of errors and of answers without a body", async () => {
    const t = await setup({
      agama: (req, res) => {
        const status = Number(/^\/status\/(\d+)/.exec(req.url!)?.[1]);
        if (!status) return false;
        res.writeHead(status, { "X-Test": "1" }).end();
        return true;
      },
    });
    for (const status of [204, 304, 401, 404, 422, 500]) {
      const r = await request({ port: t.httpPort, path: `/status/${status}` });
      expect(r.status).toBe(status);
      expect(r.headers["x-test"]).toBe("1");
    }
    expect((await request({ port: t.httpPort, path: "/status/200", method: "HEAD" })).status).toBe(200);
  });

  it("sends a request without a body as one, for every method", async () => {
    const t = await setup();
    for (const method of ["GET", "POST", "PUT", "DELETE"]) {
      const socket = net.connect(t.httpPort, "127.0.0.1");
      onCleanup(() => void socket.destroy());
      socket.write(`${method} /api/echo HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
      const text = Buffer.concat(await socket.toArray()).toString();
      expect(text).toMatch(/^HTTP\/1\.1 200 /);
      const { headers } = t.agamaSeen.at(-1)!;
      expect(headers["transfer-encoding"]).toBeUndefined();
      expect(headers["content-length"]).toBe(method === "GET" ? undefined : "0");
    }
  });

  it("passes a chunked body on, and large bodies in both directions", async () => {
    const t = await setup();
    const chunked = await request({ port: t.httpPort, method: "POST", path: "/api/echo" }, (req) => {
      req.write("one,");
      setTimeout(() => req.end("two"), 20);
    });
    expect(chunked.body).toBe("one,two");
    const big = randomBytes(6 * 1024 * 1024).toString("hex");
    const r = await request({ port: t.httpsPort, tls: true, method: "POST", path: "/api/echo" }, big);
    expect(r.body === big).toBe(true);
  });

  it("answers Expect: 100-continue", async () => {
    const t = await setup();
    const r = await request(
      { port: t.httpPort, method: "POST", path: "/api/echo", headers: { Expect: "100-continue", "Content-Length": 2 } },
      (req) => void req.on("continue", () => req.end("ok")),
    );
    expect(r.body).toBe("ok");
  });

  it("uses a new connection for every request, and keeps the client's", async () => {
    const t = await setup();
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    onCleanup(() => agent.destroy());
    const ports = new Set<number>();
    for (let i = 0; i < 3; i++) {
      await new Promise<void>((resolve, reject) => {
        http
          .get({ port: t.httpPort, host: "127.0.0.1", path: "/api/echo", agent }, (res) => {
            ports.add(res.socket.localPort!);
            res.resume().on("end", resolve);
          })
          .on("error", reject);
      });
    }
    expect(ports.size).toBe(1);
    expect(t.agamaSeen).toHaveLength(3);
    expect(t.agamaSeen.every((s) => s.headers.connection === "close")).toBe(true);
  });

  it("streams a response as it comes", async () => {
    let finish = () => {};
    const t = await setup({
      agama: (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.flushHeaders();
        finish = () => {
          res.write("first");
          finish = () => void res.end("last");
        };
        return true;
      },
    });
    const parts: string[] = [];
    await new Promise<void>((resolve, reject) => {
      http
        .get({ port: t.httpPort, host: "127.0.0.1", path: "/events", agent: false }, (res) => {
          // The headers are here before any data.
          finish();
          res.on("data", (c: Buffer) => {
            parts.push(c.toString());
            finish();
          });
          res.on("end", resolve);
        })
        .on("error", reject);
    });
    expect(parts).toEqual(["first", "last"]);
  });

  it("cuts a response that Agama cut", async () => {
    const t = await setup({
      agama: (_req, res) => {
        res.writeHead(200, { "Content-Length": "100" }).write("half");
        setTimeout(() => res.destroy(), 20);
        return true;
      },
    });
    await expect(request({ port: t.httpPort, path: "/x" })).rejects.toThrow(/aborted|hang up|ECONNRESET/);
  });

  it("closes the connection to Agama when the client is gone", async () => {
    let closed = () => {};
    const gone = new Promise<void>((r) => (closed = r));
    const t = await setup({
      agama: (_req, res) => {
        res.on("close", closed);
        return true;
      },
    });
    const req = http.get({ port: t.httpPort, host: "127.0.0.1", path: "/slow", agent: false });
    req.on("error", () => undefined);
    await vi.waitFor(() => expect(t.agamaSeen).toHaveLength(1));
    req.destroy();
    await gone;
  });
});

describe("Agama's web server is not reachable", () => {
  it("waits for it", async () => {
    const t = await setup({ startAgama: false });
    const answer = request({ port: t.httpPort, method: "POST", path: "/api/echo" }, "body");
    setTimeout(() => void t.startAgama(), 400);
    expect(await answer).toMatchObject({ status: 200, body: "body" });
    expect(t.agamaSeen).toHaveLength(1);
  });

  it("answers 502 after the retries", async () => {
    const log = captureLog();
    const t = await setup({ startAgama: false, retryMs: 200 });
    const r = await request({ port: t.httpPort, path: "/login?token=secret", headers: { Cookie: COOKIE } });
    expect(r.status).toBe(502);
    expect(r.headers["content-type"]).toBe("application/problem+json");
    expect(JSON.parse(r.body)).toMatchObject({ status: 502, title: "Bad Gateway" });
    expect(log()).toContain("cannot be reached: ECONNREFUSED");
    expect(log()).not.toContain("secret");
  });

  it("never repeats a request that was sent", async () => {
    const log = captureLog();
    const t = await setup({
      agama: (req) => {
        req.socket.destroy();
        return true;
      },
    });
    const r = await request({ port: t.httpPort, method: "POST", path: "/api/action" }, "{}");
    expect(r.status).toBe(502);
    expect(t.agamaSeen).toHaveLength(1);
    expect(log()).toContain("request failed");
  });
});

describe("the script tag in Agama's page (§6.6)", () => {
  const expected = PAGE.replace("</head>", `${TAG}</head>`);

  it("is added before </head>", async () => {
    const t = await setup();
    for (const path of ["/", "/index.html", "/?x=1"]) {
      const r = await request({
        port: t.httpPort,
        path,
        headers: {
          "Accept-Encoding": "gzip, br",
          "If-Modified-Since": "Fri, 25 Dec 2026 00:00:00 GMT",
          Range: "bytes=0-9",
        },
      });
      expect(r.status).toBe(200);
      expect(r.body).toBe(expected);
      expect(r.headers["content-length"]).toBe(String(Buffer.byteLength(expected)));
      expect(r.headers["last-modified"]).toBeUndefined();
      expect(r.headers["cache-control"]).toBe("no-store");
      const { headers } = t.agamaSeen.at(-1)!;
      expect(headers["accept-encoding"]).toBe("identity");
      expect(headers["if-modified-since"]).toBeUndefined();
      expect(headers["range"]).toBeUndefined();
    }
  });

  it("is not added when the UI extension is not installed", async () => {
    const t = await setup({ uiExtension: false });
    const r = await request({ port: t.httpPort, path: "/", headers: { "Accept-Encoding": "gzip" } });
    expect(r.body).toBe(PAGE);
    expect(t.agamaSeen[0]!.headers["accept-encoding"]).toBe("gzip");
  });

  it("leaves every other answer as it is", async () => {
    let answer: [number, Record<string, string>, string] = [200, {}, "no head"];
    const t = await setup({
      agama: (_req, res) => {
        res.writeHead(answer[0], answer[1]).end(answer[2]);
        return true;
      },
    });
    const get = () => request({ port: t.httpPort, path: "/" });
    expect((await get()).body).toBe("no head");
    answer = [500, {}, PAGE];
    expect(await get()).toMatchObject({ status: 500, body: PAGE });
    answer = [200, { "Content-Encoding": "gzip" }, PAGE];
    expect((await get()).body).toBe(PAGE);
    answer = [307, { Location: "/login" }, ""];
    expect(await get()).toMatchObject({ status: 307, headers: { location: "/login" } });
  });
});

describe("the daemon's API (§6.9)", () => {
  const path = "/api/extensions/x/api/data/status.json?t=1";

  it("needs a login, checked by Agama for every request", async () => {
    const t = await setup();
    for (const headers of [{}, { Cookie: "agamaToken=wrong" }, { Authorization: "Bearer wrong" }]) {
      const r = await request({ port: t.httpPort, path, headers });
      expect(r.status).toBe(401);
      expect(r.headers["content-type"]).toBe("application/problem+json");
    }
    expect(t.daemonSeen).toEqual([]);
    for (const headers of [{ Cookie: COOKIE }, { Authorization: "Bearer secret" }]) {
      const r = await request({ port: t.httpsPort, tls: true, path, headers: { ...headers, "X-Other": "1" } });
      expect(r).toMatchObject({ status: 200, body: '{"state":"ready"}' });
      const seen = t.daemonSeen.at(-1)!;
      expect(seen.url).toBe("/data/status.json?t=1");
      // The daemon does not get the credentials.
      expect(seen.headers.cookie).toBeUndefined();
      expect(seen.headers.authorization).toBeUndefined();
      expect(seen.headers["x-other"]).toBe("1");
    }
    expect(t.daemonSeen).toHaveLength(2);
    // Agama itself never sees the path.
    expect(t.agamaSeen.every((s) => s.url === "/api/auth")).toBe(true);
  });

  it("answers 503 when the daemon is not running, but only after a login", async () => {
    const t = await setup({ daemon: false });
    expect((await request({ port: t.httpPort, path })).status).toBe(401);
    const r = await request({ port: t.httpPort, path, headers: { Cookie: COOKIE } });
    expect(r.status).toBe(503);
    expect(JSON.parse(r.body)).toMatchObject({ status: 503, detail: "The package data service is not running" });
  });

  it("answers 502 when the login cannot be checked", async () => {
    const log = captureLog();
    const down = await setup({ startAgama: false, retryMs: 100 });
    expect((await request({ port: down.httpPort, path, headers: { Cookie: COOKIE } })).status).toBe(502);
    expect(down.daemonSeen).toEqual([]);
    expect(log()).toContain("the login check failed: ECONNREFUSED");
    // Any other answer than 200 and 401 is not a login either.
    for (const status of [204, 302, 500]) {
      const odd = await setup({ agama: (_req, res) => !!res.writeHead(status).end() });
      expect((await request({ port: odd.httpPort, path, headers: { Cookie: COOKIE } })).status).toBe(502);
      expect(odd.daemonSeen).toEqual([]);
    }
  });

  it("is only at its own path", async () => {
    const t = await setup();
    for (const p of ["/api/extensions/x/api", "/api/extensions/y/api/data/status.json", "/x/api/extensions/x/api/"])
      expect((await request({ port: t.httpPort, path: p, headers: { Cookie: COOKIE } })).status).toBe(404);
    expect(t.daemonSeen).toEqual([]);
  });
});

describe("plain HTTP from another machine", () => {
  it("is redirected to HTTPS, for every path", async () => {
    const t = await setup();
    for (const path of ["/", "/login?x=1", "/api/extensions/x/api/data/status.json"]) {
      const r = await request({ socketPath: t.remoteSocket, path, headers: { Host: "installer", Cookie: COOKIE } });
      expect(r.status).toBe(308);
      expect(r.headers.location).toBe(`https://installer${path}`);
    }
    const absolute = await request({ socketPath: t.remoteSocket, path: "http://other/", headers: { Host: "x" } });
    expect(absolute.status).toBe(400);
    expect(t.agamaSeen).toEqual([]);
    expect(t.daemonSeen).toEqual([]);
  });

  it("is redirected for WebSockets too", async () => {
    const t = await setup();
    const socket = net.connect(t.remoteSocket);
    onCleanup(() => void socket.destroy());
    socket.write("GET /api/ws HTTP/1.1\r\nHost: installer\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
    const text = Buffer.concat(await socket.toArray()).toString();
    expect(text).toMatch(/^HTTP\/1\.1 308 Permanent Redirect\r\nLocation: https:\/\/installer\/api\/ws\r\n/);
    expect(t.upgrades).toEqual([]);
  });
});

describe("WebSockets", () => {
  const open = (url: string, headers: Record<string, string>) => {
    const ws = new WebSocket(url, { headers, ca: TLS.cert, perMessageDeflate: false });
    onCleanup(() => ws.terminate());
    const messages: string[] = [];
    ws.on("message", (m) => messages.push((m as Buffer).toString()));
    return { ws, messages };
  };

  it("copies the messages in both directions, with unchanged headers", async () => {
    const t = await setup();
    for (const url of [`ws://127.0.0.1:${t.httpPort}/api/ws?x=1`, `wss://127.0.0.1:${t.httpsPort}/api/ws?x=1`]) {
      const { ws, messages } = open(url, { Cookie: COOKIE, Origin: "https://installer", Host: "installer" });
      const big = "x".repeat(1024 * 1024);
      ws.on("open", () => {
        ws.send("hello");
        ws.send(big);
      });
      await vi.waitFor(() => expect(messages).toHaveLength(3));
      expect(messages[0]).toBe("welcome");
      expect(messages[1]).toBe("hello");
      expect(messages[2] === big).toBe(true);
      const req = t.upgrades.at(-1)!;
      expect(req.url).toBe("/api/ws?x=1");
      expect(req.headers).toMatchObject({ host: "installer", origin: "https://installer", connection: "Upgrade" });
      const closed = new Promise<number>((r) => ws.on("close", r));
      ws.close(1000);
      expect(await closed).toBe(1000);
    }
  });

  it("passes a refused upgrade on", async () => {
    const t = await setup();
    const { ws } = open(`ws://127.0.0.1:${t.httpPort}/api/ws`, {});
    const error = await new Promise<Error>((r) => ws.on("error", r));
    expect(error.message).toContain("401");
  });

  it("closes both sides when one is cut, and answers 502 without Agama", async () => {
    const log = captureLog();
    const t = await setup({ retryMs: 100 });
    const { ws, messages } = open(`ws://127.0.0.1:${t.httpPort}/api/ws`, { Cookie: COOKIE });
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    const upstreamClosed = new Promise((r) => t.upgrades[0]!.socket.on("close", r));
    ws.terminate();
    await upstreamClosed;

    const down = await setup({ startAgama: false, retryMs: 100 });
    const refused = open(`ws://127.0.0.1:${down.httpPort}/api/ws`, { Cookie: COOKIE });
    const error = await new Promise<Error>((r) => refused.ws.on("error", r));
    expect(error.message).toContain("502");
    expect(log()).toContain("for a WebSocket: ECONNREFUSED");
  });
});

describe("details", () => {
  it("accepts only TLS 1.3 on the HTTPS port", async () => {
    const t = await setup();
    const connect = (maxVersion: tls.SecureVersion) =>
      new Promise<string>((resolve) => {
        const s = tls.connect({ port: t.httpsPort, host: "127.0.0.1", ca: TLS.cert, maxVersion });
        s.on("secureConnect", () => resolve(s.getProtocol()!));
        s.on("error", () => resolve("refused"));
        onCleanup(() => void s.destroy());
      });
    expect(await connect("TLSv1.3")).toBe("TLSv1.3");
    expect(await connect("TLSv1.2")).toBe("refused");
  });

  it("removes headers by name with all their values", () => {
    expect(without(["Cookie", "a", "Host", "cookie", "COOKIE", "b"], ["cookie"])).toEqual(["Host", "cookie"]);
  });
});
