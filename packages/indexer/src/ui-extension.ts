// The UI extension loader (SPECIFICATION.md §6.6): one script tag in Agama's index.html, the only
// change to an Agama file. The precompressed index.html.gz, which ServeDir prefers, is rewritten
// with it. Both files are replaced atomically (temporary file + rename).

import { randomBytes } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip, constants } from "node:zlib";

export const MARKER = "<!-- agama-package-selector -->";
/** Relative to index.html, which Agama serves at "/". */
export const SCRIPT_PATH = "packages/ui-extension.js";
export const TAG = `${MARKER}<script defer src="${SCRIPT_PATH}"></script>`;

/** The tag as written above, or by an older version (any script after the marker). */
const TAG_RE = new RegExp(`${escape(MARKER)}\\s*(<script\\b[^>]*>\\s*</script>)?`, "g");

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export type PatchResult =
  /** The tag was added (or the .gz copy was brought up to date). */
  | "patched"
  /** Both files already have the tag. */
  | "unchanged"
  /** No index.html: Agama's web UI is not installed (yet). */
  | "no-index"
  /** ui-extension.js is not installed next to the page; a tag would only cause a 404. */
  | "no-script"
  /** index.html has no </head>. */
  | "no-head";

export type RemoveResult = "removed" | "unchanged" | "no-index";

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function exists(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

async function readGzText(file: string): Promise<string | undefined> {
  try {
    return (await gunzipAsync(await readFile(file))).toString("utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    // A broken .gz is regenerated.
    return "";
  }
}

/** Writes through a temporary file in the same directory, keeping the mode of the old file. */
async function replaceFile(file: string, data: string | Buffer): Promise<void> {
  const mode = (await stat(file).catch(() => undefined))?.mode ?? 0o644;
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.aps-${randomBytes(4).toString("hex")}`);
  try {
    await writeFile(tmp, data, { mode: mode & 0o777 });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** The .gz copy is only maintained when Agama ships one (it always does, §2.1). */
async function syncGz(webUi: string, html: string): Promise<boolean> {
  const gzFile = path.join(webUi, "index.html.gz");
  const current = await readGzText(gzFile);
  if (current === undefined || current === html) return false;
  await replaceFile(gzFile, await gzipAsync(html, { level: constants.Z_BEST_COMPRESSION }));
  return true;
}

/** Adds the script tag right before </head>; idempotent (§6.6). */
export async function patchIndexHtml(webUi: string): Promise<PatchResult> {
  const file = path.join(webUi, "index.html");
  const html = await readText(file);
  if (html === undefined) return "no-index";
  if (html.includes(MARKER)) return (await syncGz(webUi, html)) ? "patched" : "unchanged";
  if (!(await exists(path.join(webUi, SCRIPT_PATH)))) return "no-script";
  const head = html.indexOf("</head>");
  if (head < 0) return "no-head";
  const patched = html.slice(0, head) + TAG + html.slice(head);
  await replaceFile(file, patched);
  await syncGz(webUi, patched);
  return "patched";
}

/** Removes the tag again (--remove-ui-extension). */
export async function removeIndexHtmlPatch(webUi: string): Promise<RemoveResult> {
  const file = path.join(webUi, "index.html");
  const html = await readText(file);
  if (html === undefined) return "no-index";
  const clean = html.replace(TAG_RE, "");
  let changed = false;
  if (clean !== html) {
    await replaceFile(file, clean);
    changed = true;
  }
  return (await syncGz(webUi, clean)) || changed ? "removed" : "unchanged";
}
