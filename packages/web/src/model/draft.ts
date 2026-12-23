// Selection draft (SPECIFICATION.md §8.6): pending additions to and removals from the user's
// package list (`config.software.packages`), applied explicitly in one PATCH.

import { compareNames } from "./names.ts";

export interface Draft {
  /** Names to add to software.packages; sorted, unique. */
  add: string[];
  /** Names to remove from software.packages; sorted, unique. */
  remove: string[];
}

export const EMPTY_DRAFT: Draft = { add: [], remove: [] };

const STORAGE_KEY = "aps-draft";

const sorted = (names: Iterable<string>) => [...new Set(names)].sort(compareNames);

export const isEmpty = (d: Draft) => d.add.length === 0 && d.remove.length === 0;
export const changeCount = (d: Draft) => d.add.length + d.remove.length;

/** Selected by the user once the draft is applied. */
export function isSelected(name: string, applied: ReadonlySet<string>, d: Draft): boolean {
  return d.add.includes(name) || (applied.has(name) && !d.remove.includes(name));
}

/** Flips the effective selection of `name`, undoing a pending change if there is one. */
export function toggle(d: Draft, name: string, applied: ReadonlySet<string>): Draft {
  if (d.add.includes(name)) return { ...d, add: d.add.filter((n) => n !== name) };
  if (d.remove.includes(name)) return { ...d, remove: d.remove.filter((n) => n !== name) };
  return applied.has(name) ? { ...d, remove: sorted([...d.remove, name]) } : { ...d, add: sorted([...d.add, name]) };
}

/** Drops the pending change of `name`, if any. */
export function undo(d: Draft, name: string): Draft {
  return { add: d.add.filter((n) => n !== name), remove: d.remove.filter((n) => n !== name) };
}

/**
 * Rebase on a changed config (§8.6): entries that are already satisfied (an addition that is in
 * the list, a removal that is not) are dropped silently.
 */
export function rebase(d: Draft, packages: readonly string[]): Draft {
  const applied = new Set(packages);
  const add = d.add.filter((n) => !applied.has(n));
  const remove = d.remove.filter((n) => applied.has(n));
  return add.length === d.add.length && remove.length === d.remove.length ? d : { add, remove };
}

/**
 * The new package list (§8.6 step 3): the base minus the removals, plus the missing additions
 * appended in sorted order. Entries the draft does not manage keep their place, unknown names and
 * capabilities from profiles included.
 */
export function applyDraft(base: readonly string[], d: Draft): string[] {
  const remove = new Set(d.remove);
  const next = base.filter((n) => !remove.has(n));
  const present = new Set(next);
  for (const n of sorted(d.add)) if (!present.has(n)) next.push(n);
  return next;
}

function parse(text: string | null): Draft {
  if (!text) return EMPTY_DRAFT;
  try {
    const v = JSON.parse(text) as Partial<Draft>;
    const names = (x: unknown) => (Array.isArray(x) ? sorted(x.filter((n): n is string => typeof n === "string")) : []);
    return { add: names(v.add), remove: names(v.remove) };
  } catch {
    return EMPTY_DRAFT;
  }
}

/** The draft survives a reload and a re-login in sessionStorage (§8.6, §8.8). */
export function loadDraft(storage: Storage = sessionStorage): Draft {
  return parse(storage.getItem(STORAGE_KEY));
}

export function saveDraft(d: Draft, storage: Storage = sessionStorage): void {
  if (isEmpty(d)) storage.removeItem(STORAGE_KEY);
  else storage.setItem(STORAGE_KEY, JSON.stringify(d));
}
