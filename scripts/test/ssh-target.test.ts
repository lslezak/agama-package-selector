// The --host and --port options of the deploy and e2e scripts (§7.3, §14).

import { describe, expect, it } from "vitest";
import { parseSshTarget } from "../lib/ssh-target.mjs";

const env = {};

describe("parseSshTarget", () => {
  it("leaves the port to ssh when it is not given", () => {
    const { host, port, sshArgs } = parseSshTarget(["--host", "vm"], { env });
    expect({ host, port }).toEqual({ host: "vm", port: undefined });
    expect(sshArgs).toEqual(["-o", "StrictHostKeyChecking=accept-new", "root@vm"]);
  });

  it.each([[["--host", "vm", "--port", "2222"]], [["--port=2222", "--host=vm"]]])("passes the port: %j", (args) => {
    const { port, sshArgs } = parseSshTarget(args, { env });
    expect(port).toBe(2222);
    expect(sshArgs.slice(-3)).toEqual(["-p", "2222", "root@vm"]);
  });

  it("reads the environment, the options win", () => {
    const vm = { AGAMA_HOST: "vm", AGAMA_SSH_PORT: "2222" };
    expect(parseSshTarget([], { env: vm })).toMatchObject({ host: "vm", port: 2222 });
    expect(parseSshTarget(["--host", "b", "--port", "23"], { env: vm })).toMatchObject({ host: "b", port: 23 });
  });

  it("returns the flags and the names of the tests", () => {
    expect(parseSshTarget(["--no-build", "--host", "vm"], { env, flags: ["no-build"] }).flags.has("no-build")).toBe(
      true,
    );
    const options = { env: { AGAMA_HOST: "vm" }, allowPositionals: true };
    expect(parseSshTarget(["smoke", "--port", "2222", "select-apply"], options).positionals).toEqual([
      "smoke",
      "select-apply",
    ]);
  });

  it.each([
    [[], "host is missing"],
    [["--host", "vm", "--port", "ssh"], 'invalid port "ssh"'],
    [["--host", "vm", "--port", "0"], 'invalid port "0"'],
    [["--host", "vm", "--port", "65536"], 'invalid port "65536"'],
    [["--host", "vm", "--port="], 'invalid port ""'],
    [["--host", "vm", "--port"], "--port"],
    [["--host", "vm", "--prot", "2222"], "--prot"],
  ])("refuses %j", (args, message) => {
    expect(() => parseSshTarget(args, { env })).toThrow(message);
  });
});
