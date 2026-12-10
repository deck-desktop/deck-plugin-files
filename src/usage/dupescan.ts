// The duplicate search (the Duplicates tab), held at module level and keyed by the report's folder, as
// scan.ts holds the scan: a tab that is not in view is not mounted, and hashing a few hundred large
// files takes a while, so the run goes on and its sets are there on return.
//
// Two passes. First the start and end of every same-size file (a megabyte each, many files at once),
// which rules out nearly all of them without reading them whole; then only the files that still
// match are read in full, a set at a time, largest first, so sets appear as they are confirmed.
import { useSyncExternalStore } from "react";
import type { UsageFile } from "../../shim/bridge.js";
import { fsHash } from "../../shim/bridge.js";
import { sameContent, sameSize } from "./dupes";

/** The bytes read from each end of a file in the first pass, and how many files go to Deck at once. */
const SAMPLE = 1 << 20, SAMPLE_BATCH = 64;

export interface Dupes {
  sets: UsageFile[][];
  /** The copies ticked for the bin: every set's all but the newest as it is found, then the user's. */
  ticked: Set<string>;
  phase: "ends" | "whole";
  done: number;
  total: number;
  /** Still running. */
  on: boolean;
}

const runs = new Map<string, Dupes>();
/** Each folder's current run: a run that is no longer the one here (stopped, started again) writes nothing more. */
const owners = new Map<string, object>();
/** What was moved to the bin from the report while a run went on (files or folders), kept out of its sets. */
const binned = new Map<string, string[]>();
const isBinned = (root: string, p: string) => (binned.get(root) ?? []).some((b) => p === b || p.startsWith(b + "\\") || p.startsWith(b + "/"));
/** Sets without what was binned, and a set of one copy is no set. */
const unbinned = (root: string, sets: UsageFile[][]) => sets.map((s) => s.filter((f) => !isBinned(root, f.path))).filter((s) => s.length > 1);
const subs = new Set<() => void>();
let version = 0;
const set = (root: string, patch: Partial<Dupes>) => {
  const was = runs.get(root);
  if (!was) return;
  runs.set(root, { ...was, ...patch });
  version++;
  subs.forEach((f) => f());
};

/** Compare `files` (the report's large files) by content; replaces what was found before. */
export async function findDupes(root: string, files: UsageFile[]) {
  const me = {};
  owners.set(root, me);
  const live = () => owners.get(root) === me;
  runs.set(root, { sets: [], ticked: new Set(), phase: "ends", done: 0, total: 0, on: true });
  const groups = sameSize(files);
  const all = groups.flat();
  const sample = new Map<string, string | null>();
  set(root, { total: all.length });
  for (let i = 0; i < all.length; i += SAMPLE_BATCH) {
    const batch = all.slice(i, i + SAMPLE_BATCH);
    try { (await fsHash(batch.map((f) => f.path), SAMPLE)).forEach((h, k) => sample.set(batch[k].path, h)); }
    catch (e) { console.warn("[files] comparing the ends of files failed", e); }
    if (!live()) return;
    set(root, { done: Math.min(all.length, i + SAMPLE_BATCH) });
  }
  const candidates = groups.flatMap((g) => sameContent(g, g.map((f) => sample.get(f.path) ?? null)));
  const total = candidates.reduce((n, g) => n + g.length, 0);
  let done = 0;
  set(root, { phase: "whole", done, total });
  for (const g of candidates) {
    try {
      // A file no longer than both samples together was read whole already.
      const hashed = g[0].size <= 2 * SAMPLE ? [g] : sameContent(g, await fsHash(g.map((f) => f.path)));
      if (!live()) return;
      const found = unbinned(root, hashed);
      if (found.length) {
        const r = runs.get(root)!;
        set(root, { sets: [...r.sets, ...found], ticked: new Set([...r.ticked, ...found.flatMap((s) => s.slice(1).map((f) => f.path))]) });
      }
    } catch (e) { console.warn("[files] comparing files failed", e); }
    if (!live()) return;
    done += g.length;
    set(root, { done });
  }
  if (live()) { owners.delete(root); set(root, { on: false }); }
}

/** Stop now; the sets found so far stay. */
export function stopDupes(root: string) { owners.delete(root); set(root, { on: false }); }
export const tickDupes = (root: string, f: (t: Set<string>) => Set<string>) => { const r = runs.get(root); if (r) set(root, { ticked: f(r.ticked) }); };
/** Files or folders moved to the bin leave the sets, including any found later by a run going on now. */
export function forgetDupes(root: string, paths: string[]) {
  binned.set(root, [...(binned.get(root) ?? []), ...paths]);
  const r = runs.get(root);
  if (r) set(root, { sets: unbinned(root, r.sets), ticked: new Set([...r.ticked].filter((p) => !isBinned(root, p))) });
}
/** A rescan replaces the report the sets were found in: the run stops and its sets go. */
export function clearDupes(root: string) { owners.delete(root); binned.delete(root); if (runs.delete(root)) { version++; subs.forEach((f) => f()); } }

export const dupesOf = (root: string) => runs.get(root) ?? null;
/** The duplicate search of `root`, kept current. */
export function useDupes(root: string): Dupes | null {
  useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => version);
  return runs.get(root) ?? null;
}

/** Every run stops: the plugin is being reloaded or switched off. */
export function disposeDupes() { owners.clear(); }
