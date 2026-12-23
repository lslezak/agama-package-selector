// The release assets that are generated rather than built (SPECIFICATION.md §7.1, §7.4): the
// tarball, bootstrap.sh, the profile snippets, the installed unit files and the landing page.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { zstdCompressSync } from "node:zlib";
import { pagesUrl } from "./project-url.mjs";
import { systemdRunCommand, UNIT_NAME } from "./unit.mjs";

const DEPLOY = new URL("../../deploy/", import.meta.url);

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Paths of the staging tree that the tarball contains (extracted to / by bootstrap.sh). */
export const TARBALL_PATHS = ["usr/share/agama/web_ui/packages", "usr/lib/agama-package-selector"];

/** A reproducible .tar.zst of the staging tree: numeric root ownership, sorted, fixed mtime. */
export function makeTarball(staging, epoch) {
  const tar = execFileSync(
    "tar",
    [
      "-cf",
      "-",
      "-C",
      staging,
      "--sort=name",
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      `--mtime=@${epoch}`,
      "--format=gnu",
      ...TARBALL_PATHS,
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  );
  return zstdCompressSync(tar);
}

/** Fills the @NAME@ placeholders of a deploy/ template; every placeholder must have a value. */
export function fillTemplate(name, values) {
  return readFileSync(new URL(name, DEPLOY), "utf8").replace(/@([A-Z0-9_]+)@/g, (m, key) => {
    if (!(key in values)) throw new Error(`${name}: no value for ${m}`);
    return values[key];
  });
}

export function renderBootstrap({ version, tarballUrl, tarballSha256 }) {
  return fillTemplate("bootstrap.sh.in", {
    VERSION: version,
    TARBALL_URL: tarballUrl,
    TARBALL_SHA256: tarballSha256,
    SYSTEMD_RUN: systemdRunCommand([`--remove-bootstrap-entry=${UNIT_NAME}`]),
  });
}

export function renderProfileSnippet(bootstrapUrl) {
  return fillTemplate("profile-snippet.json.in", { BOOTSTRAP_URL: bootstrapUrl });
}

/** The air-gapped variant: the script itself instead of its URL (§7.1). */
export function renderInlineSnippet(bootstrap) {
  return JSON.stringify({ scripts: { pre: [{ name: UNIT_NAME, content: bootstrap }] } }, null, 2) + "\n";
}

/** A unit file of deploy/ as it is installed, with the address of the project. */
export function renderUnit(name, repoUrl) {
  return fillTemplate(name, { REPO_URL: repoUrl });
}

/** The landing page of the GitHub Pages site (§7.4). */
export function renderPagesIndex(version, repoUrl) {
  return fillTemplate("pages-index.html.in", {
    VERSION: version,
    REPO_URL: repoUrl,
    PAGES_URL: pagesUrl(repoUrl),
    RELEASE_URL: `${repoUrl}/releases/tag/v${version}`,
  });
}
