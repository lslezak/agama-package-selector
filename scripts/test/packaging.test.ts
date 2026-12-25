// Release assets (SPECIFICATION.md §7.1, §7.4, §13): the systemd-run command derived from the
// unit file, bootstrap.sh run against a temporary root with stubbed system commands, the profile
// snippets and the third-party notices.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error: plain JavaScript build scripts
import {
  makeTarball,
  renderBootstrap,
  renderInlineSnippet,
  renderPagesIndex,
  renderProfileSnippet,
  renderUnit,
  sha256,
} from "../lib/assets.mjs";
// @ts-expect-error: plain JavaScript build scripts
import { noticesText } from "../lib/notices.mjs";
// @ts-expect-error: plain JavaScript build scripts
import { serviceSettings, systemdRunCommand } from "../lib/unit.mjs";

const repo = path.resolve(import.meta.dirname, "../..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(path.join(tmpdir(), "aps-packaging-"));
  dirs.push(d);
  return d;
};

describe("systemd unit (§6.1)", () => {
  it("starts the same service settings as a transient unit", () => {
    const settings = new Map(serviceSettings() as [string, string][]);
    expect(settings.get("RuntimeDirectory")).toBe("agama-package-selector");
    expect(settings.get("MemoryMax")).toBe("1G");
    const cmd: string = systemdRunCommand(["--remove-bootstrap-entry=agama-package-selector"]);
    expect(cmd).toMatch(/^systemd-run --unit=agama-package-selector --collect -p Type=exec /);
    for (const [key, value] of settings) {
      if (key === "ExecStart") continue;
      expect(cmd).toContain(value.includes(" ") ? `-p '${key}=${value}'` : `-p ${key}=${value}`);
    }
    expect(cmd).toContain(
      " /usr/bin/node --max-semi-space-size=4 --max-old-space-size=256 /usr/lib/agama-package-selector/indexer.mjs " +
        "--remove-bootstrap-entry=agama-package-selector",
    );
  });
});

describe("boot options unit of the DUD RPM (§6.4, §7.2)", () => {
  const script = path.join(repo, "deploy/boot-options.sh");
  const run = (content?: string) => {
    const conf = path.join(tempDir(), "agama.conf");
    if (content !== undefined) writeFileSync(conf, content);
    const r = spawnSync("sh", [script, conf], { encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, conf: existsSync(conf) ? readFileSync(conf, "utf8") : undefined };
  };
  const added = "inst.solver_testcase=1\n";

  it("appends its option to the boot options, and nothing about the remote access", () => {
    const r = run("live.password=agama\ninst.dud=https://example.org/aps.rpm\n");
    expect(r.status).toBe(0);
    expect(r.conf).toBe(`live.password=agama\ninst.dud=https://example.org/aps.rpm\n${added}`);
    expect(run("").conf).toBe(added);
    // A last line without a newline stays an option of its own.
    expect(run("live.password=agama").conf).toBe(`live.password=agama\n${added}`);
    for (const given of ["inst.remote=1\n", "inst.remote=0\n"]) expect(run(given).conf).toBe(`${given}${added}`);
  });

  it("keeps the solver testcase given at boot, also =0, and runs only once", () => {
    for (const given of ["inst.solver_testcase=0\n", "INST.SOLVER_TESTCASE=1\n", "a=1 inst.solver_testcase b=2\n"]) {
      const r = run(given);
      expect(r.conf).toBe(given);
      expect(r.stdout).toContain("inst.solver_testcase is given at boot");
    }
    const conf = path.join(tempDir(), "agama.conf");
    writeFileSync(conf, "live.password=agama\n");
    spawnSync("sh", [script, conf]);
    spawnSync("sh", [script, conf]);
    expect(readFileSync(conf, "utf8")).toBe(`live.password=agama\n${added}`);
  });

  it("does not create the file, and always exits with 0", () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(r.conf).toBeUndefined();
    // Not a lookalike: this is another option.
    const other = "inst.solver_testcase_x=0\n";
    expect(run(other).conf).toBe(`${other}${added}`);
  });

  it("runs before Agama, from the multi-user target, and sets up the gateway", () => {
    const unit = readFileSync(path.join(repo, "deploy/agama-package-selector-boot-options.service"), "utf8");
    expect(unit).toMatch(/^Before=agama\.service agama-web-server\.service$/m);
    expect(unit).toMatch(/^Type=oneshot$/m);
    expect(unit.match(/^ExecStart=.*$/gm)).toEqual([
      "ExecStart=/bin/sh /usr/lib/agama-package-selector/boot-options.sh",
      "ExecStart=-/bin/sh /usr/lib/agama-package-selector/gateway-setup.sh --boot",
    ]);
    expect(unit).toMatch(/^WantedBy=multi-user\.target$/m);
    const spec = readFileSync(path.join(repo, "deploy/agama-package-selector.spec"), "utf8");
    expect(spec).toContain(
      "/usr/lib/systemd/system/multi-user.target.wants/agama-package-selector-boot-options.service",
    );
    // Only gateway-setup.sh starts the gateway.
    expect(spec).toContain("\n/usr/lib/systemd/system/agama-package-selector-gateway.service\n");
    expect(spec).not.toContain("multi-user.target.wants/agama-package-selector-gateway.service");
  });
});

/** The ExecStart= of agama-web-server.service (Agama 26). */
const AGAMA_EXEC =
  `ExecStart=/usr/bin/bash -c "conf=/run/agama/cmdline.d/agama.conf; cors=$$(sed -n 's/^inst[.]cors=//p' $$conf ` +
  `2>/dev/null | tail -n 1); if grep -q '\\\\binst.remote=0\\\\b' $$conf; then addr='--address ::1:80,127.0.0.1:80 ` +
  `--address ::1:443,127.0.0.1:443'; else addr='--address :::80,0.0.0.0:80 --address :::443,0.0.0.0:443'; fi; exec ` +
  `/usr/bin/agama-web-server serve $$addr $\${cors:+--enable-cors \\"$$cors\\"}"`;
const agamaUnit = (exec: string) =>
  `[Unit]\nDescription=Agama Web Server\n\n[Service]\nType=notify\n${exec}\nUser=root\n`;

/** Commands that only log how they were called; `bin` goes first in $PATH. */
function stubs(dir: string) {
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const log = path.join(dir, "calls.log");
  return {
    bin,
    stub: (name: string, body = "exit 0") =>
      writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`, { mode: 0o755 }),
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
  };
}

describe("gateway-setup.sh (§6a.2)", () => {
  const NAME = "agama-package-selector-gateway";

  function sandbox(
    options: {
      conf?: string;
      agama?: string;
      check?: string;
      tcp?: string;
      ipv6?: boolean;
      rpm?: boolean;
      failing?: string;
    } = {},
  ) {
    const dir = tempDir();
    const root = path.join(dir, "root");
    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    };
    write(
      "usr/lib/agama-package-selector/gateway.mjs",
      options.check ?? "process.exit(process.argv[2] === '--check' ? 0 : 9);",
    );
    write(`usr/lib/agama-package-selector/${NAME}.service`, "[Service]\n");
    if (options.rpm) write(`usr/lib/systemd/system/${NAME}.service`, "[Service]\n");
    write("usr/lib/systemd/system/agama-web-server.service", options.agama ?? agamaUnit(AGAMA_EXEC));
    write("run/agama/cmdline.d/agama.conf", options.conf ?? "live.password=agama\n");
    write("proc/net/tcp", `  sl  local_address rem_address   st tx_queue\n${options.tcp ?? ""}`);
    if (options.ipv6 !== false) write("proc/net/if_inet6", `${"0".repeat(31)}1 01 80 10 80       lo\n`);
    mkdirSync(path.join(root, "run/systemd/system"), { recursive: true });
    const { bin, stub, calls } = stubs(dir);
    for (const name of ["systemctl", "systemd-run"])
      stub(name, `case "$*" in ${options.failing ?? "-"}) exit 1;; esac`);
    const run = (mode: string) =>
      spawnSync("sh", [path.join(repo, "deploy/gateway-setup.sh"), mode], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}`, APS_SETUP_ROOT: root },
      });
    const units = path.join(root, "run/systemd/system");
    const read = (file: string) => readFileSync(path.join(units, file), "utf8");
    /** The files the script wrote. */
    const written = () =>
      (readdirSync(units, { recursive: true, withFileTypes: true }) as Dirent[])
        .filter((e) => e.isFile())
        .map((e) => e.name)
        .sort();
    return { run, calls, read, written };
  }
  const DROPIN = "agama-web-server.service.d/50-agama-package-selector.conf";
  const listen = (text: string) => text.match(/^ListenStream=.*$/gm);

  it("moves Agama's web server and gives its ports to the gateway", () => {
    const t = sandbox({ rpm: true });
    const r = t.run("--boot");
    expect(r).toMatchObject({ status: 0, stderr: "" });
    expect(t.written()).toEqual(["50-agama-package-selector.conf", `${NAME}.socket`]);
    expect(listen(t.read(`${NAME}.socket`))).toEqual(["ListenStream=80", "ListenStream=443"]);
    expect(t.read(`${NAME}.socket`)).toMatch(/^TriggerLimitIntervalSec=0$/m);
    const dropin = t.read(DROPIN);
    expect(dropin).toMatch(/^Wants=agama-package-selector-gateway\.socket agama-package-selector-gateway\.service$/m);
    expect(dropin).toMatch(/^After=agama-package-selector-gateway\.socket$/m);
    // The rest of the line is as installed, with all its quotes and backslashes.
    const exec = AGAMA_EXEC.replace(/addr='[^']*'/g, "addr='--address 127.0.0.1:9180'");
    expect(dropin.endsWith(`[Service]\nExecStart=\n${exec}\n`)).toBe(true);
    expect(dropin).not.toMatch(/:(80|443)\b/);
    // Agama's start is already planned: the gateway has to be started, without waiting.
    expect(t.calls()).toEqual(["systemctl daemon-reload", `systemctl start --no-block ${NAME}.socket ${NAME}.service`]);
  });

  it("listens only on the loopback interface with inst.remote=0, first for HTTP", () => {
    const both = sandbox({ conf: "a=1\ninst.remote=0\n" });
    expect(both.run("--boot").stdout).toContain("remote access is turned off");
    expect(listen(both.read(`${NAME}.socket`))).toEqual([
      "ListenStream=127.0.0.1:80",
      "ListenStream=[::1]:80",
      "ListenStream=127.0.0.1:443",
      "ListenStream=[::1]:443",
    ]);
    const v4 = sandbox({ conf: "inst.remote=0\n", ipv6: false });
    v4.run("--boot");
    expect(listen(v4.read(`${NAME}.socket`))).toEqual(["ListenStream=127.0.0.1:80", "ListenStream=127.0.0.1:443"]);
    const remote = sandbox({ conf: "inst.remote=1\n" });
    remote.run("--boot");
    expect(listen(remote.read(`${NAME}.socket`))).toEqual(["ListenStream=80", "ListenStream=443"]);
  });

  it("restarts Agama's web server from a unit of its own, and runs only once", () => {
    const t = sandbox();
    expect(t.run("--restart").status).toBe(0);
    // Not installed by the RPM: the service unit is copied.
    expect(t.written()).toEqual(["50-agama-package-selector.conf", `${NAME}.service`, `${NAME}.socket`]);
    const calls = t.calls();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatch(
      /^systemd-run --quiet --collect --unit=agama-package-selector-switch \/bin\/sh -c systemctl restart agama-web-server\.service; pkill /,
    );
    const again = t.run("--restart");
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("already set up");
    expect(t.calls()).toHaveLength(2);
  });

  it("changes nothing when a check fails", () => {
    const listening = "   0: 0100007F:23DC 00000000:0000 0A 00000000:00000000\n";
    const cases: [Parameters<typeof sandbox>[0], string][] = [
      [{ check: "process.exit(1)" }, "gateway.mjs does not work here"],
      [{ check: "syntax error" }, "gateway.mjs does not work here"],
      [{ tcp: listening }, "another program uses the port 9180"],
      [{ agama: "[Service]\n" }, "no single ExecStart="],
      [{ agama: agamaUnit(`ExecStart=/bin/a\n${AGAMA_EXEC}`) }, "no single ExecStart="],
      [{ agama: agamaUnit("ExecStart=/usr/bin/agama-web-server serve") }, "no addresses found"],
      [{ agama: agamaUnit(`${AGAMA_EXEC} \\\n --more`) }, "more than one line"],
      [{ agama: agamaUnit(`${AGAMA_EXEC} --address :::443`) }, "cannot replace all addresses"],
    ];
    for (const [options, reason] of cases) {
      const t = sandbox(options);
      const r = t.run("--boot");
      expect([reason, r.status]).toEqual([reason, 1]);
      expect(r.stdout).toContain(reason);
      expect(t.written()).toEqual([]);
      expect(t.calls()).toEqual([]);
    }
    // A connection from that port is not a listener, nor is one to it.
    const used = "   0: 0100007F:23DC 0100007F:0050 01 0\n   1: 0100007F:0050 0100007F:23DC 0A 0\n";
    expect(sandbox({ tcp: used }).run("--boot").status).toBe(0);
  });

  it("removes its files when systemd refuses", () => {
    for (const [failing, reason] of [
      ["daemon-reload", "daemon-reload failed"],
      ["*--unit=*", "cannot restart"],
    ] as const) {
      const t = sandbox({ failing });
      const r = t.run("--restart");
      expect(r.status).toBe(1);
      expect(r.stdout).toContain(reason);
      expect(t.written()).toEqual([]);
    }
  });

  it("needs to know whether Agama is running", () => {
    const t = sandbox();
    expect(t.run("").status).toBe(2);
    expect(t.calls()).toEqual([]);
  });

  const installed = path.join(repo, "sources/agama/rust/share/agama-web-server.service");
  it.runIf(existsSync(installed))("works with the unit in sources/agama/", () => {
    const unit = readFileSync(installed, "utf8");
    expect(unit).toContain(AGAMA_EXEC);
    expect(sandbox({ agama: unit }).run("--boot").status).toBe(0);
  });
});

describe("gateway unit (§6a.1)", () => {
  it("is restarted without a limit, and has few rights", () => {
    const unit = readFileSync(path.join(repo, "deploy/agama-package-selector-gateway.service"), "utf8");
    for (const line of [
      "StartLimitIntervalSec=0",
      "Requires=agama-package-selector-gateway.socket",
      "Restart=always",
      "RestartSec=300ms",
      "OOMScoreAdjust=-500",
      "CapabilityBoundingSet=",
      "NoNewPrivileges=yes",
      "ProtectSystem=strict",
      "InaccessiblePaths=-/run/agama",
    ])
      expect(unit.split("\n")).toContain(line);
    expect(unit).not.toMatch(/^(Nice|MemoryMax|WantedBy)=/m);
  });
});

describe("bootstrap.sh (§7.1)", () => {
  /** A staging tree, its tarball, stubbed commands and a root to install into. */
  function sandbox(
    options: { checksum?: string; active?: boolean; curlFails?: boolean; dudUnit?: boolean; badGateway?: boolean } = {},
  ) {
    const dir = tempDir();
    const staging = path.join(dir, "staging");
    const page = path.join(staging, "usr/share/agama/web_ui/packages");
    mkdirSync(page, { recursive: true });
    writeFileSync(path.join(page, "index.html"), "<html></html>\n");
    const lib = path.join(staging, "usr/lib/agama-package-selector");
    mkdirSync(lib, { recursive: true });
    writeFileSync(path.join(lib, "indexer.mjs"), "// daemon\n");
    writeFileSync(path.join(lib, "gateway.mjs"), `process.exit(${options.badGateway ? 1 : 0});\n`);
    writeFileSync(path.join(lib, "agama-package-selector-gateway.service"), "[Service]\n");
    for (const f of ["boot-options.sh", "gateway-setup.sh"]) cpSync(path.join(repo, "deploy", f), path.join(lib, f));
    const tarball = makeTarball(staging, 0);
    writeFileSync(path.join(dir, "fixture.tar.zst"), tarball);

    const root = path.join(dir, "root");
    mkdirSync(path.join(root, "usr/share/agama/web_ui/packages"), { recursive: true });
    writeFileSync(path.join(root, "usr/share/agama/web_ui/packages/old.js"), "old\n");
    mkdirSync(path.join(root, "usr/lib/systemd/system"), { recursive: true });
    writeFileSync(path.join(root, "usr/lib/systemd/system/agama-web-server.service"), agamaUnit(AGAMA_EXEC));
    const conf = path.join(root, "run/agama/cmdline.d/agama.conf");
    mkdirSync(path.dirname(conf), { recursive: true });
    writeFileSync(conf, "live.password=agama\n");
    if (options.dudUnit) {
      writeFileSync(path.join(root, "usr/lib/systemd/system/agama-package-selector.service"), "");
    }

    const { bin, stub, calls } = stubs(dir);
    stub("systemctl", `[ "$1" = is-active ] && exit ${options.active ? 0 : 3}\nexit 0`);
    stub(
      "curl",
      options.curlFails
        ? `echo "curl: (22) The requested URL returned error: 404" >&2; exit 22`
        : `while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done; cp '${dir}/fixture.tar.zst' "$out"`,
    );
    stub("systemd-run", "exit 0");
    stub("hostname", "echo 10.0.0.5 fd00::1");

    const script = renderBootstrap({
      version: "9.9.9",
      tarballUrl: "https://example.org/v9.9.9/agama-package-selector.tar.zst",
      tarballSha256: options.checksum ?? sha256(tarball),
    });
    writeFileSync(path.join(dir, "bootstrap.sh"), script);
    mkdirSync(path.join(dir, "tmp"));
    const run = () =>
      spawnSync("sh", [path.join(dir, "bootstrap.sh")], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env["PATH"]}`,
          APS_BOOTSTRAP_ROOT: root,
          APS_SETUP_ROOT: root,
          APS_BOOTSTRAP_WAIT: "0",
          TMPDIR: path.join(dir, "tmp"),
        },
      });
    const dropin = path.join(root, "run/systemd/system/agama-web-server.service.d/50-agama-package-selector.conf");
    return { root, run, calls, tmp: path.join(dir, "tmp"), conf: () => readFileSync(conf, "utf8"), dropin };
  }

  it("installs the verified tarball, starts the daemon with the removal flag and restarts Agama's web server", () => {
    const s = sandbox();
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      "agama-package-selector 9.9.9 is available at https://10.0.0.5/packages/ after the restart",
    );
    expect(r.stdout).toContain("load the profile again");
    const page = path.join(s.root, "usr/share/agama/web_ui/packages");
    expect(readFileSync(path.join(page, "index.html"), "utf8")).toBe("<html></html>\n");
    expect(existsSync(path.join(page, "old.js"))).toBe(false);
    expect(existsSync(path.join(s.root, "usr/lib/agama-package-selector/indexer.mjs"))).toBe(true);
    const [run, restart] = s.calls().filter((c) => c.startsWith("systemd-run "));
    expect(run).toContain("--unit=agama-package-selector ");
    expect(restart).toContain("--unit=agama-package-selector-switch ");
    // Both before the restart, because Agama and systemd read them then.
    expect(s.conf()).toBe("live.password=agama\ninst.solver_testcase=1\n");
    expect(existsSync(s.dropin)).toBe(true);
    expect(run).toMatch(/--remove-bootstrap-entry=agama-package-selector$/);
    const curl = s.calls().find((c) => c.startsWith("curl "));
    expect(curl).toMatch(
      /^curl --fail .*--max-time 60 -o \S+ https:\/\/example\.org\/v9\.9\.9\/agama-package-selector\.tar\.zst$/,
    );
    expect(spawnSync("ls", [s.tmp], { encoding: "utf8" }).stdout).toBe("");
  });

  it("does not restart Agama when the gateway does not work, and still exits with 0", () => {
    const s = sandbox({ badGateway: true });
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("the package selector is not available");
    expect(r.stdout).not.toContain("https://10.0.0.5");
    expect(existsSync(s.dropin)).toBe(false);
    expect(s.calls().some((c) => c.includes("switch"))).toBe(false);
  });

  it("refuses a tarball with another checksum, and still exits with 0", () => {
    const s = sandbox({ checksum: "0".repeat(64) });
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("does not match");
    expect(r.stdout).toContain("the installation failed");
    // Agama would not run it again otherwise.
    expect(r.stdout).toContain("rm /run/agama/scripts/pre/agama-package-selector.stdout");
    expect(existsSync(path.join(s.root, "usr/share/agama/web_ui/packages/old.js"))).toBe(true);
    expect(s.calls().some((c) => c.startsWith("systemd-run"))).toBe(false);
  });

  it("exits with 0 when the download fails", () => {
    const s = sandbox({ curlFails: true });
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("the installation failed");
    expect(s.calls().some((c) => c.startsWith("systemd-run"))).toBe(false);
  });

  it("does nothing when the daemon is running, and starts a DUD-installed one", () => {
    const running = sandbox({ active: true });
    expect(running.run().stdout).toContain("already running");
    expect(running.calls()).toEqual(["systemctl is-active --quiet agama-package-selector"]);

    const dud = sandbox({ dudUnit: true });
    expect(dud.run().stdout).toContain("installed from the DUD");
    expect(dud.calls()).toContain("systemctl start agama-package-selector");
    expect(dud.calls().some((c) => c.startsWith("curl"))).toBe(false);
  });
});

describe("profile snippets and notices", () => {
  it("points the pre-script entry to bootstrap.sh, or embeds it", () => {
    expect(JSON.parse(renderProfileSnippet("http://lan:8080/bootstrap.sh"))).toEqual({
      scripts: { pre: [{ name: "agama-package-selector", url: "http://lan:8080/bootstrap.sh" }] },
    });
    const script = "#!/bin/sh\necho hi\n";
    expect(JSON.parse(renderInlineSnippet(script))).toEqual({
      scripts: { pre: [{ name: "agama-package-selector", content: script }] },
    });
  });

  it("shows the short GitHub Pages URLs of the repository on the landing page", () => {
    const html: string = renderPagesIndex("1.2.3", "https://github.com/Me/fork");
    expect(html).toContain("Agama package selector 1.2.3");
    expect(html).toContain("<pre>inst.dud=https://me.github.io/fork/aps.rpm</pre>");
    expect(html).toContain("agama config load https://me.github.io/fork/profile.json");
    expect(html).toContain('href="https://github.com/Me/fork"');
    expect(html).toContain('href="https://github.com/Me/fork/releases/tag/v1.2.3"');
    expect(html).not.toMatch(/@[A-Z_]+@/);
  });

  it("writes the address of the repository into the unit files", () => {
    for (const name of ["", "-boot-options", "-gateway"].map((s) => `agama-package-selector${s}.service`)) {
      const unit: string = renderUnit(name, "https://github.com/me/fork");
      expect(unit).toMatch(/^Documentation=https:\/\/github\.com\/me\/fork$/m);
      expect(unit).not.toMatch(/@[A-Z_]+@/);
    }
  });

  it("lists the bundled third-party packages with their license texts", () => {
    const text: string = noticesText(["web", "indexer", "ui-extension"].map((ws) => path.join(repo, "packages", ws)));
    expect(text).toMatch(/^react 18\.\d+\.\d+ \(MIT\)$/m);
    expect(text).toMatch(/^yaml \d+\.\d+\.\d+ \(ISC\)$/m);
    expect(text).toContain("@patternfly/react-core");
    expect(text).toContain("OFL-1.1");
    expect(text).not.toContain("@aps/");
    expect(text).not.toContain("vitest");
  });
});
