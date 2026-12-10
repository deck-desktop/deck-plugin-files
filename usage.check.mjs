// node usage.check.mjs: the disk-usage report's pure logic (src/usage/), compiled from the real
// source: adding measured folders and loose files into one report, ages, kinds, the CSV, the treemap
// layout, and grouping duplicates.
import assert from "node:assert/strict";
import { build } from "esbuild";

const load = async (file) => {
  const out = await build({ entryPoints: [new URL(file, import.meta.url).pathname.replace(/^\/(\w:)/, "$1")], bundle: true, write: false, format: "esm", platform: "node" });
  return import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
};
const R = await load("./src/usage/report.ts");
const T = await load("./src/usage/treemap.ts");
const D = await load("./src/usage/dupes.ts");

const MB = 1 << 20, DAY = 86_400_000, now = Date.UTC(2026, 10, 23);

// Paths and names, on a drive and in a folder, with either separator.
assert.equal(R.joinPath("D:\\", "Games"), "D:\\Games");
assert.equal(R.joinPath("D:\\Flutter", "deck"), "D:\\Flutter\\deck");
assert.equal(R.joinPath("/home/me", "src"), "/home/me/src");
assert.equal(R.nameOf("D:\\"), "D:");
assert.equal(R.nameOf("D:\\Flutter\\deck\\"), "deck");

// Ages: the bucket edges are inclusive, and anything older lands in the last.
assert.equal(R.ageBucket(now - 10 * DAY, now), 0);
assert.equal(R.ageBucket(now - 30 * DAY, now), 0);
assert.equal(R.ageBucket(now - 31 * DAY, now), 1);
assert.equal(R.ageBucket(now - 4000 * DAY, now), 5);

// Two measured folders and the root's loose files, added into one report.
const part = (name, size, extra = {}) => ({
  tree: { name, size, files: 10, newest: now - DAY, children: [] },
  big: [{ path: `D:\\${name}\\big.bin`, size: 5 * MB, mtime: now - DAY }],
  types: [{ ext: "bin", size, count: 10 }], ages: [[size, 10], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]], skipped: 1, dirs: 3, ...extra,
});
let r = R.emptyReport("D:\\");
r = R.addFolder(r, part("Small", 100 * MB));
r = R.addFolder(r, part("Big", 900 * MB));
r = R.addFolder(r, part("Tiny", 1000));
r = R.addLooseFiles(r, [{ path: "D:\\a.zip", name: "a.zip", size: 2 * MB, mtimeMs: now - 3000 * DAY }], now);
assert.equal(r.tree.size, 1002 * MB + 1000);
assert.deepEqual(r.tree.children.map((c) => c.name), ["Big", "Small"], "largest first, and a folder under 1 MB folded into the root");
assert.equal(R.restOf(r.tree), 2 * MB + 1000, "the loose file and the folded folder");
assert.equal(r.tree.files, 31);
assert.equal(r.skipped, 3);
assert.deepEqual(r.types.map((t) => t.ext), ["bin", "zip"]);
assert.equal(r.types[0].count, 30);
assert.deepEqual(r.ages[5], [2 * MB, 1], "the old zip in the last bucket");
assert.equal(r.big.length, 4, "three measured large files and the loose one");
assert.equal(R.nodeAt(r.tree, ["Big"]).size, 900 * MB);
assert.equal(R.nodeAt(r.tree, ["Nope"]), null);

// Kinds: by extension, unknown ones as Other, summed largest first.
assert.equal(R.kindOf("mkv").name, "Video");
assert.equal(R.kindOf("weird").name, "Other");
assert.deepEqual(R.byKind([{ ext: "zip", size: 5, count: 1 }, { ext: "7z", size: 5, count: 2 }, { ext: "mp4", size: 3, count: 1 }]).map((k) => [k.name, k.size, k.count]), [["Archives", 10, 3], ["Video", 3, 1]]);

// When it last changed.
assert.equal(R.agoLabel(now - 2 * 3600_000, now), "today");
assert.equal(R.agoLabel(now - 5 * DAY, now), "5 days ago");
assert.equal(R.agoLabel(now - 65 * DAY, now), "2 months ago");
assert.equal(R.agoLabel(now - 800 * DAY, now), "2 years ago");

// The CSV: one row per listed folder, a quoted path where it needs one.
const csv = R.toCsv({ ...R.emptyReport("D:\\x"), tree: { name: "x", size: 3, files: 1, newest: 0, children: [{ name: "a,b", size: 3, files: 1, newest: 0, children: [] }] } });
assert.equal(csv, 'Path,Size (bytes),Files,Last change\r\nD:\\x,3,1,\r\n"D:\\x\\a,b",3,1,\r\n');

// The treemap: every area in proportion, nothing outside the box, nothing overlapping.
const box = { x: 0, y: 0, w: 600, h: 400 }, sizes = [500, 300, 200, 100, 50, 30, 20];
const rects = T.squarify(sizes, box);
const total = sizes.reduce((a, b) => a + b, 0);
rects.forEach((q, i) => {
  assert.ok(Math.abs(q.w * q.h - (sizes[i] / total) * 600 * 400) < 1e-6, "area in proportion");
  assert.ok(q.x >= -1e-9 && q.y >= -1e-9 && q.x + q.w <= 600 + 1e-6 && q.y + q.h <= 400 + 1e-6, "inside the box");
});
for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
  const a = rects[i], b = rects[j];
  const overlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  assert.ok(overlap < 1e-6, "no overlap");
}
assert.deepEqual(T.squarify([], box), []);
// A long tail of tiny sizes stays inside the box.
const tail = T.squarify([1e9, ...Array.from({ length: 60 }, (_, i) => 1000 - i * 10)], { x: 10, y: 20, w: 300, h: 200 });
assert.ok(tail.every((q) => q.x >= 10 && q.y >= 20 && q.x + q.w <= 310 + 1e-9 && q.y + q.h <= 220 + 1e-9 && q.w >= 0 && q.h >= 0), "nothing past the box");

// Duplicates: same size first, then same content; the newest copy first in each set.
const f = (path, size, mtime = 0) => ({ path, size, mtime });
const groups = D.sameSize([f("a", 10), f("b", 20), f("c", 10), f("d", 20), f("e", 30)]);
assert.deepEqual(groups.map((g) => g.map((x) => x.path)), [["b", "d"], ["a", "c"]], "only shared sizes, largest first");
const sets = D.sameContent([f("x", 7, 1), f("y", 7, 3), f("z", 7, 2), f("w", 7, 4)], ["h1", "h1", "h2", null]);
assert.deepEqual(sets.map((g) => g.map((x) => x.path)), [["y", "x"]], "a lone hash and an unreadable file are no set");
assert.equal(D.freeable([[f("a", 10), f("b", 10), f("c", 10)], [f("d", 5), f("e", 5)]]), 25);

// Moved to the bin from the report: the totals above it shrink without a rescan.
{
  const tree = { name: "D:", size: 100, files: 10, newest: 0, children: [
    { name: "a", size: 60, files: 6, newest: 0, children: [{ name: "deep", size: 40, files: 4, newest: 0, children: [] }] },
    { name: "b", size: 30, files: 3, newest: 0, children: [] }] };
  const rep = { ...R.emptyReport("D:\\"), tree, big: [{ path: String.raw`D:\a\deep\x.zip`, size: 20, mtime: now - DAY }, { path: String.raw`D:\b\y.bin`, size: 10, mtime: now - DAY }],
    types: [{ ext: "zip", size: 20, count: 1 }, { ext: "bin", size: 10, count: 1 }], ages: [[30, 2], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]] };
  const noDeep = R.withoutPath(rep, String.raw`D:\a\deep`, now);
  assert.equal(noDeep.tree.size, 60);
  assert.deepEqual(noDeep.tree.children.map((c) => [c.name, c.size]), [["b", 30], ["a", 20]], "a shrinks and is now smaller than b");
  assert.equal(noDeep.tree.children[1].children.length, 0, "the folder is gone from its parent");
  assert.deepEqual(noDeep.big.map((f) => f.path), [String.raw`D:\b\y.bin`], "its large files went with it");
  const noFile = R.withoutPath(rep, String.raw`D:\b\y.bin`, now);
  assert.equal(noFile.tree.size, 90);
  assert.equal(R.nodeAt(noFile.tree, ["b"]).size, 20);
  assert.deepEqual(noFile.types.map((t) => t.ext), ["zip"], "a type with nothing left goes");
  assert.deepEqual(noFile.ages[0], [20, 1]);
  assert.equal(R.withoutPath(rep, String.raw`D:\nope.txt`, now), rep, "something it does not know leaves it as it is");
}

// The duplicate search runs outside React (dupescan.ts): it finds the sets and ticks all but the
// newest, and a run stopped, then started over, while it waits on Deck writes nothing more.
{
  const gates = [];
  globalThis.window = { __deck: { bridge: { fsHash: (paths) => new Promise((ok) => gates.push(() => ok(paths.map(() => "same")))) } } };
  const S = await load("./src/usage/dupescan.ts");
  const files = [{ path: "D:\\a.bin", size: 10, mtime: 1 }, { path: "D:\\b.bin", size: 10, mtime: 2 }];
  const run = S.findDupes("D:\\", files);
  gates.shift()();
  await run;
  const d = S.dupesOf("D:\\");
  assert.equal(d.on, false);
  assert.deepEqual(d.sets.map((s) => s.map((f) => f.path)), [["D:\\b.bin", "D:\\a.bin"]], "one set, the newest first");
  assert.deepEqual([...d.ticked], ["D:\\a.bin"], "all but the newest ticked");
  S.forgetDupes("D:\\", ["D:\\a.bin"]);
  assert.equal(S.dupesOf("D:\\").sets.length, 0, "a set of one copy is no set");

  const old = S.findDupes("D:\\", files);
  S.stopDupes("D:\\");
  assert.equal(S.dupesOf("D:\\").on, false, "Stop takes effect at once");
  await S.findDupes("D:\\", []);
  gates.shift()();
  await old;
  assert.deepEqual(S.dupesOf("D:\\"), { sets: [], ticked: new Set(), phase: "whole", done: 0, total: 0, on: false }, "the stopped run's late answer is dropped");

  // A folder binned while a run goes on keeps its files out of the sets found after.
  S.clearDupes("D:\\");
  const later = S.findDupes("D:\\", [{ path: "D:\\x\\a.bin", size: 10, mtime: 1 }, ...files]);
  S.forgetDupes("D:\\", ["D:\\x"]);
  gates.shift()();
  await later;
  assert.deepEqual(S.dupesOf("D:\\").sets.map((s) => s.map((f) => f.path)), [["D:\\b.bin", "D:\\a.bin"]]);
}

console.log("usage: all checks passed");
