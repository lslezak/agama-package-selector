#!/usr/bin/env node
// Makes a new release (SPECIFICATION.md §7.4, deploy/RELEASING.md): sets the version in all
// package files, commits it, tags the commit and pushes both. The pushed tag starts the Release
// workflow, which builds and publishes the assets.
//
//   npm run new-release <x.y.z>[-<prerelease>] [-- --skip-checks]
//
// --skip-checks  skip lint and the unit tests (the workflow runs them too, but only after the tag
//                has been pushed)
//
// Everything that can be checked is checked before the first change. If the commit or the tag
// fails, the repository is put back to the state before.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { projectUrl } from "./lib/project-url.mjs";

const BRANCH = "main";
const REMOTE = "origin";

const args = process.argv.slice(2);
const skipChecks = args.includes("--skip-checks");
const [version, ...rest] = args.filter((a) => a !== "--skip-checks");

const fail = (msg) => {
  console.error(`new-release: ${msg}`);
  process.exit(1);
};
/** Runs a command with its output shown; returns whether it succeeded. */
const run = (cmd, argv) => {
  console.log(`$ ${cmd} ${argv.join(" ")}`);
  return spawnSync(cmd, argv, { stdio: "inherit" }).status === 0;
};
/** Output of a git command, or undefined when it fails. */
const git = (...argv) => {
  const r = spawnSync("git", argv, { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
  return r.status === 0 ? r.stdout.trim() : undefined;
};

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.]+))?$/;

/** Whether version `a` is newer than `b`; a prerelease (1.2.0-rc1) is older than its release. */
function isNewer(a, b) {
  const [, ...x] = VERSION_RE.exec(a);
  const [, ...y] = VERSION_RE.exec(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return Number(x[i]) > Number(y[i]);
  if (!x[3] || !y[3]) return !x[3] && !!y[3];
  return x[3].localeCompare(y[3], "en", { numeric: true }) > 0;
}

// npm runs the script in the repository root.
const current = JSON.parse(readFileSync("package.json", "utf8")).version;
if (!version || rest.length) fail(`usage: npm run new-release <version>   (the current version is ${current})`);
if (!VERSION_RE.test(version)) fail(`"${version}" is not a version like 1.2.3 or 1.2.3-rc1`);
if (!isNewer(version, current)) fail(`${version} is not newer than the current version ${current}`);
const tag = `v${version}`;

const branch = git("rev-parse", "--abbrev-ref", "HEAD");
if (branch !== BRANCH) fail(`releases are made from the branch ${BRANCH}, not from ${branch}`);
const changes = git("status", "--porcelain");
if (changes !== "") fail(`commit or stash these changes first:\n${changes}`);
if (!run("git", ["fetch", "--tags", REMOTE, BRANCH])) fail(`cannot fetch from ${REMOTE}`);
if (git("tag", "--list", tag) !== "") fail(`the tag ${tag} already exists`);
if (git("rev-list", "--count", `HEAD..${REMOTE}/${BRANCH}`) !== "0")
  fail(`${REMOTE}/${BRANCH} has commits that are not here; run "git pull" first`);
const unpushed = git("log", "--oneline", `${REMOTE}/${BRANCH}..HEAD`);
if (unpushed) console.log(`these commits will be pushed with the release:\n${unpushed}`);

if (!skipChecks) {
  if (!run("npm", ["run", "lint"])) fail("lint failed; nothing was changed");
  if (!run("npm", ["test"])) fail("the tests failed; nothing was changed");
}

const before = git("rev-parse", "HEAD");
const undo = (msg) => {
  // The tree was clean, so this only drops the version change (and its commit).
  run("git", ["reset", "--quiet", "--hard", before]);
  fail(`${msg}; the repository is back at the state before`);
};
if (!run("npm", ["version", version, "--workspaces", "--include-workspace-root", "--no-git-tag-version"]))
  undo("cannot set the version");
if (!run("git", ["commit", "--quiet", "-am", `Release ${version}`])) undo("the commit failed");
if (!run("git", ["tag", "-s", tag, "-m", `Release ${version}`])) undo("the tag could not be signed");

// Both or none of them.
const push = ["push", "--atomic", REMOTE, BRANCH, tag];
if (!run("git", push))
  fail(`the push failed. The release commit and the tag are ready; to try again, run:\n  git ${push.join(" ")}`);

console.log(`\n${tag} is on its way. The Release workflow builds and publishes it:`);
console.log(`  ${projectUrl()}/actions/workflows/release.yml`);
