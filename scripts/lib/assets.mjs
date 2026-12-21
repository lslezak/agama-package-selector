// The release assets that are generated rather than built (SPECIFICATION.md §7.1, §7.4): the
// tarball, bootstrap.sh and the profile snippets.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { zstdCompressSync } from "node:zlib";
import { systemdRunCommand, UNIT_NAME } from "./unit.mjs";

const DEPLOY = new URL("../../deploy/", import.meta.url);

export const REPO_URL = "https://github.com/lslezak/agama-package-selector";
/**
 * GitHub Pages: the files of the latest release under short names, for typing at the boot
 * prompt (§7.4): `aps.rpm` and `profile.json`.
 */
export const PAGES_URL = "https://lslezak.github.io/agama-package-selector/";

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

/** The landing page of the GitHub Pages site (§7.4). */
export function renderPagesIndex(version) {
  return fillTemplate("pages-index.html.in", {
    VERSION: version,
    PAGES_URL,
    RELEASE_URL: `${REPO_URL}/releases/tag/v${version}`,
  });
}
