// RPM version comparison, a port of libsolv's solv_vercmp_rpm() and pool_evrcmp_str()
// (libsolv/src/evr.c, EVRCMP_COMPARE mode), which is what libzypp uses.

const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const isAlpha = (c: number) => (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a);
const TILDE = 0x7e;
const CARET = 0x5e;
const ZERO = 0x30;

/** Compares two version (or release) strings. Returns -1, 0 or 1. */
export function vercmp(a: string, b: string): number {
  let i = 0;
  let j = 0;
  const qa = a.length;
  const qb = b.length;
  // charCodeAt past the end returns NaN, which fails every comparison below, like the
  // NUL terminator in the C code.
  for (;;) {
    while (i < qa) {
      const c = a.charCodeAt(i);
      if (isDigit(c) || isAlpha(c) || c === TILDE || c === CARET) break;
      i++;
    }
    while (j < qb) {
      const c = b.charCodeAt(j);
      if (isDigit(c) || isAlpha(c) || c === TILDE || c === CARET) break;
      j++;
    }
    if (i < qa && a.charCodeAt(i) === TILDE) {
      if (j < qb && b.charCodeAt(j) === TILDE) {
        i++;
        j++;
        continue;
      }
      return -1;
    }
    if (j < qb && b.charCodeAt(j) === TILDE) return 1;
    if (i < qa && a.charCodeAt(i) === CARET) {
      if (j < qb && b.charCodeAt(j) === CARET) {
        i++;
        j++;
        continue;
      }
      return j < qb ? -1 : 1;
    }
    if (j < qb && b.charCodeAt(j) === CARET) return i < qa ? 1 : -1;
    if (i >= qa || j >= qb) break;

    let ei: number;
    let ej: number;
    if (isDigit(a.charCodeAt(i)) || isDigit(b.charCodeAt(j))) {
      while (a.charCodeAt(i) === ZERO && isDigit(a.charCodeAt(i + 1))) i++;
      while (b.charCodeAt(j) === ZERO && isDigit(b.charCodeAt(j + 1))) j++;
      for (ei = i; isDigit(a.charCodeAt(ei)); ) ei++;
      for (ej = j; isDigit(b.charCodeAt(ej)); ) ej++;
      let r = ei - i - (ej - j);
      if (!r) r = strncmp(a, i, b, j, ei - i);
      if (r) return r > 0 ? 1 : -1;
    } else {
      for (ei = i; isAlpha(a.charCodeAt(ei)); ) ei++;
      for (ej = j; isAlpha(b.charCodeAt(ej)); ) ej++;
      let r = ei - i - (ej - j);
      if (r > 0) return strncmp(a, i, b, j, ej - j) >= 0 ? 1 : -1;
      if (r < 0) return strncmp(a, i, b, j, ei - i) <= 0 ? -1 : 1;
      r = strncmp(a, i, b, j, ei - i);
      if (r) return r > 0 ? 1 : -1;
    }
    i = ei;
    j = ej;
  }
  return i < qa ? 1 : j < qb ? -1 : 0;
}

function strncmp(a: string, i: number, b: string, j: number, n: number): number {
  for (let k = 0; k < n; k++) {
    const d = a.charCodeAt(i + k) - b.charCodeAt(j + k);
    if (d) return d;
  }
  return 0;
}

/**
 * Compares two editions "[epoch:]version[-release]". A missing epoch equals 0; an edition
 * without a release sorts before the same version with a release.
 */
export function evrcmp(a: string, b: string): number {
  if (a === b) return 0;
  const ea = splitEpoch(a);
  const eb = splitEpoch(b);
  if (ea.epoch !== undefined && eb.epoch !== undefined) {
    const r = vercmp(ea.epoch, eb.epoch);
    if (r) return r;
  } else if (ea.epoch !== undefined) {
    if (!/^0*$/.test(ea.epoch)) return 1;
  } else if (eb.epoch !== undefined) {
    if (!/^0*$/.test(eb.epoch)) return -1;
  }
  const ra = ea.rest.lastIndexOf("-");
  const rb = eb.rest.lastIndexOf("-");
  const va = ra >= 0 ? ea.rest.slice(0, ra) : ea.rest;
  const vb = rb >= 0 ? eb.rest.slice(0, rb) : eb.rest;
  const r = vercmp(va, vb);
  if (r) return r;
  if (ra < 0 && rb >= 0) return -1;
  if (ra >= 0 && rb < 0) return 1;
  if (ra >= 0 && rb >= 0) return vercmp(ea.rest.slice(ra + 1), eb.rest.slice(rb + 1));
  return 0;
}

function splitEpoch(evr: string): { epoch?: string; rest: string } {
  let k = 0;
  while (isDigit(evr.charCodeAt(k))) k++;
  if (k > 0 && evr.charCodeAt(k) === 0x3a /* : */) {
    return { epoch: evr.slice(0, k), rest: evr.slice(k + 1) };
  }
  return { rest: evr };
}
