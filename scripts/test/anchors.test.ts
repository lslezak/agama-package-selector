// The anchor check (§14) against the Agama sources in sources/agama/, when they are present.

import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error: plain JavaScript module without types
import { ANCHORS, missingAnchors, SERVER_SOURCES } from "../check-agama-anchors.mjs";

const AGAMA = path.resolve(import.meta.dirname, "../../sources/agama");

describe.runIf(existsSync(path.join(AGAMA, "web/src")))("Agama anchors", () => {
  it("are all present in sources/agama/", () => {
    expect(missingAnchors(AGAMA)).toEqual([]);
  });

  it("reports a changed class name", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "aps-anchors-"));
    try {
      for (const [file] of ANCHORS as [string][])
        cpSync(path.join(AGAMA, file), path.join(dir, file), { recursive: true });
      writeFileSync(path.join(dir, "web/src/components/core/Summary.tsx"), "<div className='agm-card'>");
      const missing: string[] = missingAnchors(dir);
      expect(missing.length).toBeGreaterThan(0);
      expect(missing.join("\n")).toContain('no className="agm-summary__body"');
      expect(missing.every((m) => m.startsWith("web/src/components/core/Summary.tsx"))).toBe(true);

      // The web server: another use of the client's address, and routes for extensions.
      writeFileSync(path.join(dir, SERVER_SOURCES, "new.rs"), 'if addr.is_loopback() {}\n.route("/extensions", x)\n');
      const more: string[] = missingAnchors(dir).slice(missing.length);
      expect(more).toHaveLength(2);
      expect(more[0]).toContain("in 2 places instead of one");
      expect(more[1]).toContain("new.rs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
