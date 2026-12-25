// The built gateway as systemd starts it: with listening sockets as file descriptors (§6a.1).

import { spawn, spawnSync } from "node:child_process";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, COOKIE, onCleanup, PAGE, request, setup, TAG } from "./helpers.ts";

const BUNDLE = path.resolve(import.meta.dirname, "../dist/gateway.mjs");
const FIXTURES = path.join(import.meta.dirname, "fixtures");

afterEach(cleanup);

const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [BUNDLE, ...args], { encoding: "utf8", env: { ...process.env, ...env } });

describe("gateway.mjs", () => {
  it("--check succeeds without Agama, a certificate or sockets", () => {
    expect(run(["--check"])).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  it("needs its sockets", () => {
    const r = run([], { LISTEN_FDS: "", LISTEN_PID: "" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no sockets from systemd");
    expect(run(["--port=80"]).status).toBe(2);
  });

  it("serves HTTP on the first half of the sockets and HTTPS on the second", async () => {
    const t = await setup();
    const listeners = await Promise.all(
      [0, 1, 2, 3].map(async () => {
        const s = net.createServer();
        await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
        return s;
      }),
    );
    const ports = listeners.map((s) => (s.address() as AddressInfo).port);
    const fds = listeners.map((s) => (s as unknown as { _handle: { fd: number } })._handle.fd);
    const config = { ...t.config, cert: path.join(FIXTURES, "cert.pem"), key: path.join(FIXTURES, "key.pem") };
    const child = spawn("sh", ["-c", 'export LISTEN_PID=$$; exec "$0" "$1"', process.execPath, BUNDLE], {
      stdio: ["ignore", "pipe", "inherit", ...fds],
      env: { ...process.env, JOURNAL_STREAM: "", LISTEN_FDS: "4", APS_TEST_GATEWAY_CONFIG: JSON.stringify(config) },
    });
    const exited = new Promise((r) => child.on("exit", r));
    onCleanup(async () => {
      child.kill();
      await exited;
    });
    // From here only the child accepts connections, like with systemd's sockets.
    for (const s of listeners) s.close();
    const ready = await new Promise<string>((r) => child.stdout!.once("data", (d: Buffer) => r(d.toString())));
    expect(ready).toMatch(/^agama-package-selector gateway \d+\.\d+\.\d+: ready/);
    for (const [i, port] of ports.entries()) {
      const r = await request({ port, tls: i >= 2, path: "/", headers: { Cookie: COOKIE } });
      expect(r.body).toBe(PAGE.replace("</head>", `${TAG}</head>`));
    }
  });
});
