import { DETAIL_SHARD_COUNT } from "./data.ts";

const encoder = new TextEncoder();

/** 32-bit FNV-1a over the UTF-8 bytes of a string. */
export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) {
      h = Math.imul(h ^ c, 0x01000193);
    } else {
      // Rare in package names; hash the UTF-8 encoding of the rest of the string.
      for (const byte of encoder.encode(s.slice(i))) h = Math.imul(h ^ byte, 0x01000193);
      break;
    }
  }
  return h >>> 0;
}

/** Detail shard of a package name (§5.4). */
export function shardOf(name: string): number {
  return fnv1a32(name) % DETAIL_SHARD_COUNT;
}
