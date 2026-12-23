#!/usr/bin/env node
// Release build (SPECIFICATION.md §7.4): builds the release assets into dist/release/.
//
//   npm run release -- [--base-url <url>] [--version <x.y.z>] [--no-rpm] [--skip-checks]
//
// --base-url   where bootstrap.sh will find the tarball and the profile snippet bootstrap.sh
//              (default: this version's GitHub release download URL)
// --version    must match package.json (the release workflow passes the tag)
// --no-rpm     skip the RPM (see deploy/build-rpm-container.sh for machines without rpmbuild)
// --skip-checks  skip lint and the unit tests (local builds only)
//
// This only builds; "npm run new-release <x.y.z>" makes a release (scripts/new-release.mjs).
//
// GitHub release builds (no --base-url, with the RPM) also get dist/pages/: the GitHub Pages site
// with the RPM and the profile snippet under short names (§7.4).

import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  makeTarball,
  renderBootstrap,
  renderInlineSnippet,
  renderPagesIndex,
  renderProfileSnippet,
  renderUnit,
  sha256,
} from "./lib/assets.mjs";
import { noticesText } from "./lib/notices.mjs";
import { pagesUrl, projectUrl } from "./lib/project-url.mjs";
import { UNIT_NAME } from "./lib/unit.mjs";

const root = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name) => args.includes(name);
const fail = (msg) => {
  console.error(`release: ${msg}`);
  process.exit(1);
};

const readJson = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const version = readJson("package.json").version;
if (opt("--version") && opt("--version") !== version)
  fail(`--version ${opt("--version")} does not match package.json (${version})`);
for (const ws of ["shared", "indexer", "web", "ui-extension"]) {
  const v = readJson(`packages/${ws}/package.json`).version;
  if (v !== version) fail(`packages/${ws}/package.json has version ${v}, package.json has ${version}`);
}
// The repository this is built from: a fork's release files point to the fork.
const repoUrl = projectUrl();
let baseUrl = opt("--base-url") ?? `${repoUrl}/releases/download/v${version}/`;
if (!baseUrl.endsWith("/")) baseUrl += "/";

const run = (cmd, argv, opts = {}) => {
  console.log(`$ ${cmd} ${argv.join(" ")}`);
  const r = spawnSync(cmd, argv, { cwd: root, stdio: "inherit", ...opts });
  if (r.status !== 0) fail(`${cmd} failed with status ${r.status}`);
};

// 1. Checks and build.
if (!flag("--skip-checks")) {
  run("npm", ["run", "lint"]);
  run("npm", ["test"]);
}
run("npm", ["run", "build"]);

// 2. The staging tree: the files as they are installed on the live system.
const out = path.join(root, "dist/release");
const staging = path.join(root, "dist/release-staging");
rmSync(out, { recursive: true, force: true });
rmSync(staging, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const page = path.join(staging, "usr/share/agama/web_ui/packages");
const lib = path.join(staging, "usr/lib/agama-package-selector");
cpSync(path.join(root, "packages/web/dist"), page, { recursive: true });
// The summary-page card (§8.9), loaded by the tag the daemon adds to Agama's index.html (§6.6).
cpSync(path.join(root, "packages/ui-extension/dist/ui-extension.js"), path.join(page, "ui-extension.js"));
// Its translations (§12a), imported on demand from /packages/ui-extension/.
cpSync(path.join(root, "packages/ui-extension/dist/ui-extension"), path.join(page, "ui-extension"), {
  recursive: true,
});
rmSync(path.join(page, "data"), { recursive: true, force: true });
symlinkSync("/run/agama-package-selector/data", path.join(page, "data"));
mkdirSync(lib, { recursive: true });
cpSync(path.join(root, "packages/indexer/dist/indexer.mjs"), path.join(lib, "indexer.mjs"));
chmodSync(path.join(lib, "indexer.mjs"), 0o755);
// The second one is the DUD RPM's unit that turns on Agama's solver testcase before Agama starts
// (§6.4, §7.2).
for (const unit of [`${UNIT_NAME}.service`, `${UNIT_NAME}-testcase.service`])
  writeFileSync(path.join(lib, unit), renderUnit(unit, repoUrl));
cpSync(path.join(root, "deploy/solver-testcase.sh"), path.join(lib, "solver-testcase.sh"));
chmodSync(path.join(lib, "solver-testcase.sh"), 0o755);
cpSync(path.join(root, "LICENSE"), path.join(lib, "LICENSE"));
writeFileSync(
  path.join(lib, "THIRD-PARTY-NOTICES.txt"),
  noticesText(["web", "indexer", "ui-extension"].map((ws) => path.join(root, "packages", ws))),
);

// Reproducible archives: the commit time, numeric root ownership, sorted names.
const epoch =
  process.env.SOURCE_DATE_EPOCH ??
  (() => {
    try {
      return execFileSync("git", ["log", "-1", "--format=%ct"], { cwd: root, encoding: "utf8" }).trim();
    } catch {
      return String(Math.floor(Date.now() / 1000));
    }
  })();

// 3. The tarball (for bootstrap.sh and manual installs).
const tarball = makeTarball(staging, epoch);
writeFileSync(path.join(out, "agama-package-selector.tar.zst"), tarball);

// 4. bootstrap.sh and the profile snippets.
const bootstrap = renderBootstrap({
  version,
  tarballUrl: `${baseUrl}agama-package-selector.tar.zst`,
  tarballSha256: sha256(tarball),
});
writeFileSync(path.join(out, "bootstrap.sh"), bootstrap, { mode: 0o755 });
writeFileSync(path.join(out, "profile-snippet.json"), renderProfileSnippet(`${baseUrl}bootstrap.sh`));
writeFileSync(path.join(out, "profile-snippet-inline.json"), renderInlineSnippet(bootstrap));

// 5. The RPM (DUD).
if (!flag("--no-rpm")) {
  const which = spawnSync("sh", ["-c", "command -v rpmbuild"]);
  if (which.status !== 0)
    fail("rpmbuild is not installed: install rpm-build, or use --no-rpm and deploy/build-rpm-container.sh");
  const topdir = path.join(root, "dist/release-rpm");
  rmSync(topdir, { recursive: true, force: true });
  run(
    "rpmbuild",
    [
      "-bb",
      "--quiet",
      "--define",
      `_topdir ${topdir}`,
      "--define",
      `_aps_version ${version}`,
      "--define",
      `_aps_staging ${staging}`,
      "--define",
      `_aps_url ${repoUrl}`,
      "--define",
      `source_date_epoch_from_changelog 0`,
      "--define",
      `use_source_date_epoch_as_buildtime 1`,
      "--define",
      `build_mtime_policy clamp_to_source_date_epoch`,
      "deploy/agama-package-selector.spec",
    ],
    { env: { ...process.env, SOURCE_DATE_EPOCH: epoch } },
  );
  const rpms = readdirSync(path.join(topdir, "RPMS/noarch")).filter((f) => f.endsWith(".rpm"));
  if (rpms.length !== 1) fail(`expected one RPM, found ${rpms.join(", ") || "none"}`);
  cpSync(path.join(topdir, "RPMS/noarch", rpms[0]), path.join(out, "agama-package-selector.rpm"));
}

// 6. Checksums.
const assets = readdirSync(out)
  .filter((f) => f !== "SHA256SUMS")
  .sort();
writeFileSync(
  path.join(out, "SHA256SUMS"),
  assets.map((f) => `${sha256(readFileSync(path.join(out, f)))}  ${f}\n`).join(""),
);
// 7. The GitHub Pages site: only for GitHub releases, whose snippet points to GitHub.
const site = pagesUrl(repoUrl);
const pages = path.join(root, "dist/pages");
rmSync(pages, { recursive: true, force: true });
const rpm = path.join(out, "agama-package-selector.rpm");
if (!opt("--base-url") && site && existsSync(rpm)) {
  mkdirSync(pages, { recursive: true });
  cpSync(rpm, path.join(pages, "aps.rpm"));
  cpSync(path.join(out, "profile-snippet.json"), path.join(pages, "profile.json"));
  writeFileSync(path.join(pages, "index.html"), renderPagesIndex(version, repoUrl));
  writeFileSync(path.join(pages, ".nojekyll"), "");
}

console.log(`\nrelease ${version} (base URL ${baseUrl}):`);
for (const f of [...assets, "SHA256SUMS"]) console.log(`  dist/release/${f}`);
if (!existsSync(rpm)) console.log("  (no RPM: --no-rpm)");
if (existsSync(pages)) console.log(`GitHub Pages site (${site}): dist/pages/{aps.rpm,profile.json,index.html}`);

// Without --base-url, bootstrap.sh fetches the tarball of this version's GitHub release and checks
// it against the SHA-256 of this build: they only match for a clean build of the release tag.
if (!opt("--base-url")) {
  const git = (...argv) => spawnSync("git", argv, { cwd: root, encoding: "utf8" });
  const tag = git("describe", "--exact-match", "--tags", "HEAD").stdout?.trim();
  const dirty = git("status", "--porcelain", "--untracked-files=no").stdout?.trim();
  if (tag !== `v${version}` || dirty)
    console.warn(
      `\nwarning: this is not a clean build of the tag v${version}, but bootstrap.sh and the profile ` +
        `snippets point to the GitHub release v${version}, whose tarball will not match this build. ` +
        `To serve this build yourself, use --base-url <url> (deploy/LOCAL-HOSTING.md).`,
    );
}
