import { describe, expect, it } from "vitest";
import { fnv1a32, shardOf } from "../src/fnv1a.ts";
import { shardName } from "../src/data.ts";
import { sanitizeUrl } from "../src/url.ts";

describe("fnv1a32", () => {
  // Reference values of the 32-bit FNV-1a function.
  it.each([
    ["", 0x811c9dc5],
    ["a", 0xe40c292c],
    ["foobar", 0xbf9cf968],
  ])("%j", (input, expected) => {
    expect(fnv1a32(input)).toBe(expected);
  });

  it("hashes the UTF-8 bytes of non-ASCII names", () => {
    let h = 0x811c9dc5;
    for (const byte of Buffer.from("aé€", "utf8")) h = Math.imul(h ^ byte, 0x01000193);
    expect(fnv1a32("aé€")).toBe(h >>> 0);
  });

  it("maps names to shards 0..255 with two-digit names", () => {
    expect(shardOf("htop")).toBe(fnv1a32("htop") % 256);
    expect(shardName(0)).toBe("00");
    expect(shardName(255)).toBe("ff");
  });
});

describe("sanitizeUrl", () => {
  it.each([
    ["https://download.opensuse.org/tumbleweed/repo/oss/", "https://download.opensuse.org/tumbleweed/repo/oss/"],
    [
      "https://updates.suse.com/SUSE/Products/SLE-Product-SLES/16.1/x86_64/product?abcdefTOKEN",
      "https://updates.suse.com/SUSE/Products/SLE-Product-SLES/16.1/x86_64/product",
    ],
    [
      "https://scc.suse.com/access/services/1234?credentials=SLES_16.1_x86_64",
      "https://scc.suse.com/access/services/1234",
    ],
    ["https://user:secret@rmt.example.com/repo/SUSE/x#frag", "https://rmt.example.com/repo/SUSE/x"],
    ["https://user@example.com:8443/repo", "https://example.com:8443/repo"],
    ["https://example.com/repo/$basearch/${releasever}/", "https://example.com/repo/$basearch/${releasever}/"],
    ["cd:/?devices=/dev/sr0", "cd:/"],
    ["dir:///srv/repo", "dir:///srv/repo"],
    ["  https://example.com/a  ", "https://example.com/a"],
    ["https://example.com/path@with-at", "https://example.com/path@with-at"],
  ])("%s", (input, expected) => {
    expect(sanitizeUrl(input)).toBe(expected);
  });
});
