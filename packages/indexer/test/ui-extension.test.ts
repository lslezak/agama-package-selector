// Patching Agama's index.html (SPECIFICATION.md §6.6, §14): idempotency, marker detection, the
// .gz copy, and removal.

import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { MARKER, patchIndexHtml, removeIndexHtmlPatch, TAG } from "../src/ui-extension.ts";
import { AGAMA_INDEX_HTML, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function webUi(options: { script?: boolean; gz?: boolean; html?: string } = {}) {
  const dir = await tempDir();
  dirs.push(dir);
  const html = options.html ?? AGAMA_INDEX_HTML;
  await writeFile(path.join(dir, "index.html"), html);
  if (options.gz ?? true) await writeFile(path.join(dir, "index.html.gz"), gzipSync(html));
  if (options.script ?? true) {
    await mkdir(path.join(dir, "packages"));
    await writeFile(path.join(dir, "packages/ui-extension.js"), "/* card */");
  }
  const read = () => readFile(path.join(dir, "index.html"), "utf8");
  const readGz = async () => gunzipSync(await readFile(path.join(dir, "index.html.gz"))).toString("utf8");
  return { dir, read, readGz };
}

describe("patchIndexHtml", () => {
  it("adds the tag before </head> and regenerates the .gz copy", async () => {
    const w = await webUi();
    expect(await patchIndexHtml(w.dir)).toBe("patched");
    const html = await w.read();
    expect(html).toBe(AGAMA_INDEX_HTML.replace("</head>", `${TAG}</head>`));
    expect(html).toContain('<script defer src="packages/ui-extension.js"></script></head>');
    expect(await w.readGz()).toBe(html);
  });

  it("is idempotent", async () => {
    const w = await webUi();
    await patchIndexHtml(w.dir);
    const before = await stat(path.join(w.dir, "index.html"));
    expect(await patchIndexHtml(w.dir)).toBe("unchanged");
    expect((await stat(path.join(w.dir, "index.html"))).ino).toBe(before.ino);
    expect((await w.read()).split(MARKER)).toHaveLength(2);
  });

  it("detects the marker and only brings a stale .gz copy up to date", async () => {
    const w = await webUi();
    const patched = AGAMA_INDEX_HTML.replace("</head>", `${TAG}</head>`);
    await writeFile(path.join(w.dir, "index.html"), patched);
    expect(await patchIndexHtml(w.dir)).toBe("patched");
    expect(await w.read()).toBe(patched);
    expect(await w.readGz()).toBe(patched);
    await writeFile(path.join(w.dir, "index.html.gz"), "not gzip");
    expect(await patchIndexHtml(w.dir)).toBe("patched");
    expect(await w.readGz()).toBe(patched);
  });

  it("keeps the file mode and leaves no temporary files", async () => {
    const w = await webUi();
    await chmod(path.join(w.dir, "index.html"), 0o640);
    await patchIndexHtml(w.dir);
    expect((await stat(path.join(w.dir, "index.html"))).mode & 0o777).toBe(0o640);
    expect((await readdir(w.dir)).sort()).toEqual(["index.html", "index.html.gz", "packages"]);
  });

  it("does not create a .gz copy Agama does not ship", async () => {
    const w = await webUi({ gz: false });
    expect(await patchIndexHtml(w.dir)).toBe("patched");
    await expect(stat(path.join(w.dir, "index.html.gz"))).rejects.toThrow();
  });

  it("changes nothing without the script, without </head> or without index.html", async () => {
    const noScript = await webUi({ script: false });
    expect(await patchIndexHtml(noScript.dir)).toBe("no-script");
    expect(await noScript.read()).toBe(AGAMA_INDEX_HTML);
    const noHead = await webUi({ html: "<html><body></body></html>" });
    expect(await patchIndexHtml(noHead.dir)).toBe("no-head");
    expect(await noHead.read()).toBe("<html><body></body></html>");
    expect(await patchIndexHtml(path.join(noHead.dir, "missing"))).toBe("no-index");
  });
});

describe("removeIndexHtmlPatch", () => {
  it("restores both files", async () => {
    const w = await webUi();
    await patchIndexHtml(w.dir);
    expect(await removeIndexHtmlPatch(w.dir)).toBe("removed");
    expect(await w.read()).toBe(AGAMA_INDEX_HTML);
    expect(await w.readGz()).toBe(AGAMA_INDEX_HTML);
    expect(await removeIndexHtmlPatch(w.dir)).toBe("unchanged");
  });

  it("also removes a tag with another script path", async () => {
    const w = await webUi({
      html: AGAMA_INDEX_HTML.replace("</head>", `${MARKER}<script defer src="x/old.js"></script></head>`),
    });
    expect(await removeIndexHtmlPatch(w.dir)).toBe("removed");
    expect(await w.read()).toBe(AGAMA_INDEX_HTML);
  });
});
