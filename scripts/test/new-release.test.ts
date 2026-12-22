// scripts/new-release.mjs in a throwaway repository with a local "origin".

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = path.resolve(import.meta.dirname, "../new-release.mjs");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function sandbox() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "aps-new-release-"));
  dirs.push(dir);
  const repo = path.join(dir, "repo");
  const origin = path.join(dir, "origin.git");
  // A stand-in for gpg: git only looks for SIG_CREATED and takes the signature from stdout.
  const gpg = (ok: boolean) =>
    writeFileSync(
      path.join(dir, "gpg"),
      ok
        ? `#!/bin/sh\ncat > /dev/null\nprintf '\\n[GNUPG:] SIG_CREATED \\n' >&2\nprintf -- '-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n'\n`
        : "#!/bin/sh\nexit 1\n",
      { mode: 0o755 },
    );
  gpg(true);
  // Not the developer's own git configuration.
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: path.join(dir, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  writeFileSync(
    env.GIT_CONFIG_GLOBAL,
    `[user]\nname = Test\nemail = test@example.org\nsigningkey = test\n[gpg]\nprogram = ${path.join(dir, "gpg")}\n[init]\ndefaultBranch = main\n`,
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const json = (file: string, value: unknown) =>
    writeFileSync(path.join(repo, file), JSON.stringify(value, null, 2) + "\n");

  mkdirSync(path.join(repo, "packages/a"), { recursive: true });
  json("package.json", { name: "root", version: "0.4.0", private: true, workspaces: ["packages/*"] });
  json("packages/a/package.json", { name: "a", version: "0.4.0" });
  json("package-lock.json", {
    name: "root",
    version: "0.4.0",
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": { name: "root", version: "0.4.0", workspaces: ["packages/*"] },
      "node_modules/a": { resolved: "packages/a", link: true },
      "packages/a": { version: "0.4.0" },
    },
  });
  writeFileSync(path.join(repo, ".gitignore"), "node_modules\n");
  execFileSync("git", ["init", "--quiet", "--bare", origin], { env });
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "-m", "Start");
  git("remote", "add", "origin", origin);
  git("push", "--quiet", "origin", "main");

  const release = (...args: string[]) => {
    const r = spawnSync(process.execPath, [SCRIPT, "--skip-checks", ...args], { cwd: repo, env, encoding: "utf8" });
    return { status: r.status, output: r.stdout + r.stderr };
  };
  const version = (file: string) =>
    (JSON.parse(readFileSync(path.join(repo, file), "utf8")) as { version: string }).version;
  const remoteRefs = () => git("ls-remote", "origin");
  return { repo, origin, git, gpg, release, version, remoteRefs };
}

describe("new-release", () => {
  it("sets the version everywhere, commits, tags and pushes", () => {
    const s = sandbox();
    const r = s.release("0.5.0");
    expect(r.output).toContain("v0.5.0 is on its way");
    expect(r.status).toBe(0);
    for (const f of ["package.json", "packages/a/package.json", "package-lock.json"])
      expect(s.version(f)).toBe("0.5.0");
    expect(readFileSync(path.join(s.repo, "package-lock.json"), "utf8")).not.toContain("0.4.0");
    expect(s.git("status", "--porcelain")).toBe("");
    expect(s.git("log", "-1", "--format=%s")).toBe("Release 0.5.0");
    expect(s.git("cat-file", "tag", "v0.5.0")).toContain("BEGIN PGP SIGNATURE");
    const head = s.git("rev-parse", "HEAD");
    expect(s.git("rev-parse", "v0.5.0^{commit}")).toBe(head);
    expect(s.remoteRefs()).toContain(`${head}\trefs/heads/main`);
    expect(s.remoteRefs()).toContain("refs/tags/v0.5.0");
  });

  it("refuses a wrong version or repository state without changing anything", () => {
    const s = sandbox();
    const before = [s.git("rev-parse", "HEAD"), s.remoteRefs()];
    const refused = (message: string, ...args: string[]) => {
      const r = s.release(...args);
      expect(r.output).toContain(message);
      expect(r.status).toBe(1);
    };
    refused("the current version is 0.4.0");
    refused("is not a version", "v0.5.0");
    refused("is not newer", "0.4.0");
    refused("is not newer", "0.4.0-rc1");
    refused("is not newer", "0.3.9");

    s.git("tag", "v0.5.0");
    refused("the tag v0.5.0 already exists", "0.5.0");
    s.git("tag", "-d", "v0.5.0");

    writeFileSync(path.join(s.repo, "notes.txt"), "x");
    refused("notes.txt", "0.5.0");
    rmSync(path.join(s.repo, "notes.txt"));

    s.git("checkout", "--quiet", "-b", "feature");
    refused("not from feature", "0.5.0");
    s.git("checkout", "--quiet", "main");

    expect(s.version("package.json")).toBe("0.4.0");
    expect([s.git("rev-parse", "HEAD"), s.remoteRefs()]).toEqual(before);

    // The remote is ahead.
    s.git("commit", "--quiet", "--allow-empty", "-m", "Elsewhere");
    s.git("push", "--quiet", "origin", "main");
    s.git("reset", "--quiet", "--hard", "HEAD~1");
    refused("git pull", "0.5.0");
  });

  it("undoes the version change when the tag cannot be signed", () => {
    const s = sandbox();
    s.gpg(false);
    const head = s.git("rev-parse", "HEAD");
    const r = s.release("0.5.0");
    expect(r.output).toContain("back at the state before");
    expect(r.status).toBe(1);
    expect(s.git("rev-parse", "HEAD")).toBe(head);
    expect(s.git("status", "--porcelain")).toBe("");
    expect(s.git("tag")).toBe("");
    expect(s.version("package.json")).toBe("0.4.0");
  });

  it("keeps the commit and the tag when only the push fails", () => {
    const s = sandbox();
    writeFileSync(path.join(s.origin, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const r = s.release("0.5.0-rc1");
    expect(r.output).toContain("git push --atomic origin main v0.5.0-rc1");
    expect(r.status).toBe(1);
    expect(s.git("tag")).toBe("v0.5.0-rc1");
    expect(s.remoteRefs()).not.toContain("v0.5.0-rc1");
  });
});
