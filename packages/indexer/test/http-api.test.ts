// The REST API on its unix socket (SPECIFICATION.md §6.9).

import { existsSync, statSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { startHttpApi } from "../src/http-api.ts";
import { tempDir } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const GENERATION = "0123456789abcdef";

async function setup() {
  const dir = await tempDir();
  const data = path.join(dir, "run/data");
  const socket = path.join(dir, "run/api.sock");
  await mkdir(path.join(data, GENERATION, "details"), { recursive: true });
  for (const f of ["status", "manifest", "estimate-ab12", `${GENERATION}/index`, `${GENERATION}/details/07`])
    await writeFile(path.join(data, `${f}.json.gz`), gzipSync(JSON.stringify({ file: f })));
  // Not data of the API.
  await writeFile(path.join(dir, "run/secret.json.gz"), gzipSync("{}"));
  await writeFile(path.join(data, "plain.json"), "{}");
  const api = await startHttpApi(socket, data);
  cleanups.push(async () => {
    await api.close();
    await rm(dir, { recursive: true, force: true });
  });
  const request = (url: string, method = "GET") =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      http
        .request({ socketPath: socket, path: url, method, agent: false }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
        })
        .on("error", reject)
        .end();
    });
  return { dir, data, socket, api, request };
}

describe("REST API", () => {
  it("serves the data files, compressed as they are", async () => {
    const t = await setup();
    for (const f of ["status", "manifest", "estimate-ab12", `${GENERATION}/index`, `${GENERATION}/details/07`]) {
      const r = await t.request(`/data/${f}.json`);
      expect(r.status).toBe(200);
      expect(r.headers).toMatchObject({
        "content-type": "application/json",
        "content-encoding": "gzip",
        "content-length": String(r.body.length),
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      });
      expect(JSON.parse(gunzipSync(r.body).toString())).toEqual({ file: f });
    }
    expect((await t.request("/data/status.json?t=1")).status).toBe(200);
    const head = await t.request("/data/status.json", "HEAD");
    expect(head).toMatchObject({ status: 200, body: Buffer.alloc(0) });
    expect(Number(head.headers["content-length"])).toBeGreaterThan(0);
  });

  it("finds nothing outside of the data directory", async () => {
    const t = await setup();
    for (const url of [
      "/",
      "/data",
      "/data/",
      "/data/plain.json",
      "/data/missing.json",
      "/data/status.json.gz",
      "/data/../secret.json",
      "/data/%2e%2e/secret.json",
      "/data//status.json",
      `/data/${GENERATION}/../status.json`,
      `/data/${GENERATION}`,
      "/secret.json",
      "/data/status.json/",
      "/data/status.json%00",
    ]) {
      const r = await t.request(url);
      expect([url, r.status]).toEqual([url, 404]);
      expect(r.headers["content-type"]).toBe("application/problem+json");
      expect(JSON.parse(r.body.toString())).toMatchObject({ status: 404, title: "Not Found" });
    }
  });

  it("is read-only", async () => {
    const t = await setup();
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const r = await t.request("/data/status.json", method);
      expect(r.status).toBe(405);
      expect(r.headers.allow).toBe("GET, HEAD");
    }
  });

  it("is only for root, replaces a stale socket and removes its own", async () => {
    const t = await setup();
    expect(statSync(t.socket).mode & 0o777).toBe(0o600);
    // As after a crash: the file is there, nobody listens.
    const stale = path.join(t.dir, "stale.sock");
    await writeFile(stale, "");
    const second = await startHttpApi(stale, t.data);
    await second.close();
    expect(existsSync(stale)).toBe(false);
  });
});
