// Release assets (SPECIFICATION.md §7.1, §7.4, §13): the systemd-run command derived from the
// unit file, bootstrap.sh run against a temporary root with stubbed system commands, the profile
// snippets and the third-party notices.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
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

describe("bootstrap.sh (§7.1)", () => {
  /** A staging tree, its tarball, stubbed commands and a root to install into. */
  function sandbox(options: { checksum?: string; active?: boolean; curlFails?: boolean; dudUnit?: boolean } = {}) {
    const dir = tempDir();
    const staging = path.join(dir, "staging");
    const page = path.join(staging, "usr/share/agama/web_ui/packages");
    mkdirSync(page, { recursive: true });
    writeFileSync(path.join(page, "index.html"), "<html></html>\n");
    symlinkSync("/run/agama-package-selector/data", path.join(page, "data"));
    mkdirSync(path.join(staging, "usr/lib/agama-package-selector"), { recursive: true });
    writeFileSync(path.join(staging, "usr/lib/agama-package-selector/indexer.mjs"), "// daemon\n");
    const tarball = makeTarball(staging, 0);
    writeFileSync(path.join(dir, "fixture.tar.zst"), tarball);

    const root = path.join(dir, "root");
    mkdirSync(path.join(root, "usr/share/agama/web_ui/packages"), { recursive: true });
    writeFileSync(path.join(root, "usr/share/agama/web_ui/packages/old.js"), "old\n");
    if (options.dudUnit) {
      mkdirSync(path.join(root, "usr/lib/systemd/system"), { recursive: true });
      writeFileSync(path.join(root, "usr/lib/systemd/system/agama-package-selector.service"), "");
    }

    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    const log = path.join(dir, "calls.log");
    const stub = (name: string, body: string) =>
      writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`, { mode: 0o755 });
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
          TMPDIR: path.join(dir, "tmp"),
        },
      });
    const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
    return { root, run, calls, tmp: path.join(dir, "tmp") };
  }

  it("installs the verified tarball and starts the daemon with the removal flag", () => {
    const s = sandbox();
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("agama-package-selector 9.9.9 started: https://10.0.0.5/packages/");
    const page = path.join(s.root, "usr/share/agama/web_ui/packages");
    expect(readFileSync(path.join(page, "index.html"), "utf8")).toBe("<html></html>\n");
    expect(readlinkSync(path.join(page, "data"))).toBe("/run/agama-package-selector/data");
    expect(existsSync(path.join(page, "old.js"))).toBe(false);
    expect(existsSync(path.join(s.root, "usr/lib/agama-package-selector/indexer.mjs"))).toBe(true);
    const run = s.calls().find((c) => c.startsWith("systemd-run "));
    expect(run).toContain("--unit=agama-package-selector");
    expect(run).toMatch(/--remove-bootstrap-entry=agama-package-selector$/);
    const curl = s.calls().find((c) => c.startsWith("curl "));
    expect(curl).toMatch(
      /^curl --fail .*--max-time 60 -o \S+ https:\/\/example\.org\/v9\.9\.9\/agama-package-selector\.tar\.zst$/,
    );
    expect(spawnSync("ls", [s.tmp], { encoding: "utf8" }).stdout).toBe("");
  });

  it("refuses a tarball with another checksum, and still exits with 0", () => {
    const s = sandbox({ checksum: "0".repeat(64) });
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("does not match");
    expect(r.stdout).toContain("the installation failed");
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

  it("shows the short GitHub Pages URLs on the landing page", () => {
    const html: string = renderPagesIndex("1.2.3");
    expect(html).toContain("Agama package selector 1.2.3");
    expect(html).toContain("inst.dud=https://lslezak.github.io/agama-package-selector/aps.rpm inst.solver_testcase=1");
    expect(html).toContain("agama config load https://lslezak.github.io/agama-package-selector/profile.json");
    expect(html).toContain('href="https://github.com/lslezak/agama-package-selector/releases/tag/v1.2.3"');
    expect(html).not.toMatch(/@[A-Z_]+@/);
  });

  it("lists the bundled third-party packages with their license texts", () => {
    const text: string = noticesText(["web", "indexer", "ui-extension"].map((ws) => path.join(repo, "packages", ws)));
    expect(text).toMatch(/^react 18\.\d+\.\d+ \(MIT\)$/m);
    expect(text).toMatch(/^yaml \d+\.\d+\.\d+ \(ISC\)$/m);
    expect(text).toContain("@patternfly/react-core");
    expect(text).toContain("OFL-1.1");
    expect(text).toMatch(/^Material Symbols .* \(Apache-2\.0\)$/m);
    expect(text).not.toContain("@aps/");
    expect(text).not.toContain("vitest");
  });
});
