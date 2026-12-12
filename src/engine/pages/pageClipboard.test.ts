import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildClip,
  clipSources,
  pasteEntries,
  pasteMarkups,
  rehomeClip,
  type PageClip,
} from "./pageClipboard.ts";
import { SELF_SOURCE, type PageEntry } from "../../state/pageModelStore.ts";
import { groupSiblingIds, type Markup } from "../scene/markup.ts";
import type { ScaleCalibration } from "../measure/calibration.ts";

/**
 * The page clipboard — Cut / Copy / Paste Pages (§1875-1881).
 *
 * These pin the two things that are invisible when they go wrong: a pasted page
 * that points at the WRONG SOURCE (it renders a real sheet, just not the one
 * that was copied) and a pasted group that joins the group it was copied FROM
 * (selection reaches across pages). Neither throws, and both look like a
 * feature that works.
 */

const entry = (i: number, over: Partial<PageEntry> = {}): PageEntry => ({
  id: `p-${i}`,
  source: SELF_SOURCE,
  sourceIndex: i,
  rotate: 0,
  ...over,
});

const markup = (id: string, page: number, over: Partial<Markup> = {}): Markup =>
  ({
    id, page, layerId: null, type: "rectangle",
    x: 10, y: 20, width: 30, height: 40,
    strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
    author: "dev", createdAt: 0, subject: "Review note",
    ...over,
  }) as Markup;

const SCALE: ScaleCalibration = { pxPerUnit: 4, unit: "ft", precision: 2 } as unknown as ScaleCalibration;

/* ── what a copy actually takes ──────────────────────────────────────────── */

test("a copied page carries its markups and its own scale, not just the slot", () => {
  const model = [entry(0), entry(1), entry(2)];
  const clip = buildClip("doc", [1], model, [markup("a", 0), markup("b", 1), markup("c", 1)], { 1: SCALE });

  assert.equal(clip.pages.length, 1);
  assert.deepEqual(clip.pages[0].markups.map((m) => m.id), ["b", "c"], "only page 1's ink");
  assert.equal(clip.pages[0].calibration, SCALE, "the per-page scale rides along");
  assert.equal(clip.pages[0].entry.sourceIndex, 1);
});

test("⚠ the clipped entry has NO id — a paste mints one", () => {
  // A pasted page that reused the id would be a second reference to the SAME
  // sheet: `applyModel` remaps markups by page id, so the two would share ink
  // and deleting one would take the other's markups with it.
  const clip = buildClip("doc", [0], [entry(0)], [], {});
  assert.equal("id" in clip.pages[0].entry, false);
});

test("⚠ pages are clipped in DOCUMENT order and deduplicated, not in click order", () => {
  // A selection arrives in the order the user clicked. Pasting 5,3,4 that way
  // would reorder the sheets relative to how they sit in the set, which is not
  // what "copy these three pages" means.
  const model = [entry(0), entry(1), entry(2), entry(3), entry(4), entry(5)];
  const clip = buildClip("doc", [5, 3, 4, 3], model, [], {});
  assert.deepEqual(clip.pages.map((p) => p.entry.sourceIndex), [3, 4, 5]);
});

test("⚠ an index the model has no page for is dropped, not clipped as a hole", () => {
  const clip = buildClip("doc", [0, 99], [entry(0)], [], {});
  assert.equal(clip.pages.length, 1);
});

test("rotation, crop and label ride with the sheet", () => {
  const model = [entry(0, { rotate: 90, label: "A-101", crop: { x0: 1, y0: 2, x1: 3, y1: 4 } })];
  const clip = buildClip("doc", [0], model, [], {});
  assert.equal(clip.pages[0].entry.rotate, 90);
  assert.equal(clip.pages[0].entry.label, "A-101");
  assert.deepEqual(clip.pages[0].entry.crop, { x0: 1, y0: 2, x1: 3, y1: 4 });
});

/* ── the group re-map ────────────────────────────────────────────────────── */

test("⚠⚠ a pasted GROUP does not join the group it was copied from", () => {
  // `groupSiblingIds` matches on groupId alone and never on page, so two sheets
  // carrying the same group id are ONE group: clicking the pasted stamp would
  // select markups on the page it came from, and dragging it would move them.
  const originals = [markup("a", 0, { groupId: "g1" }), markup("b", 0, { groupId: "g1" })];
  const pasted = pasteMarkups(originals, 4);

  const all = [...originals, ...pasted];
  assert.equal(pasted[0].groupId !== "g1", true, "the pasted group has its own id");
  assert.deepEqual(
    groupSiblingIds(all, pasted[0].id).sort(),
    pasted.map((m) => m.id).sort(),
    "the pasted group's siblings are only the pasted markups",
  );
  assert.deepEqual(
    groupSiblingIds(all, "a").sort(),
    ["a", "b"],
    "and the original group is untouched",
  );
});

test("⚠ ONE fresh group id per source group — a group of three stays one group", () => {
  // The opposite failure, and just as quiet: re-iding per MARKUP would turn a
  // group of three into three groups of one, and nothing would report it.
  const src = [
    markup("a", 0, { groupId: "g1" }),
    markup("b", 0, { groupId: "g1" }),
    markup("c", 0, { groupId: "g2" }),
    markup("d", 0),
  ];
  const out = pasteMarkups(src, 2);
  assert.equal(out[0].groupId, out[1].groupId, "a and b are still one group");
  assert.notEqual(out[2].groupId, out[0].groupId, "c's group is a different one");
  assert.equal(out[3].groupId, undefined, "an ungrouped markup gains no group");
  assert.equal(new Set(out.map((m) => m.groupId)).size, 3, "two groups + undefined");
});

test("pasted markups get fresh ids and the destination page", () => {
  const out = pasteMarkups([markup("a", 0), markup("b", 0)], 7);
  assert.deepEqual(out.map((m) => m.page), [7, 7]);
  assert.equal(out.some((m) => m.id === "a" || m.id === "b"), false, "no id is reused");
  assert.equal(new Set(out.map((m) => m.id)).size, 2, "and they differ from each other");
});

/* ── re-homing, the cross-document trap ──────────────────────────────────── */

const clipOf = (pages: PageClip["pages"]): PageClip => ({ docId: "A", pages, op: "copy" });

test("⚠⚠ rehoming rewrites `self`, which otherwise means the PASTING document", () => {
  // The whole cross-document defect in one assertion. `self` resolves against
  // whoever is asking, so page 4 of drawing A pasted into drawing B renders B's
  // OWN page 4 — under A's label, with A's markups, and with no error anywhere.
  const clip = clipOf([{ entry: { source: SELF_SOURCE, sourceIndex: 4, rotate: 0 }, markups: [], calibration: null, origin: null }]);
  const homed = rehomeClip(clip, () => "adopted-A");
  assert.equal(homed.pages[0].entry.source, "adopted-A");
  assert.equal(homed.pages[0].entry.sourceIndex, 4, "the page within that source is unchanged");
});

test("⚠ an aux source is re-homed too — its id is private to the document it was in", () => {
  const clip = clipOf([
    { entry: { source: SELF_SOURCE, sourceIndex: 0, rotate: 0 }, markups: [], calibration: null, origin: null },
    { entry: { source: "aux-7", sourceIndex: 2, rotate: 0 }, markups: [], calibration: null, origin: null },
  ]);
  const homed = rehomeClip(clip, (s) => `new:${s}`);
  assert.deepEqual(homed.pages.map((p) => p.entry.source), [`new:${SELF_SOURCE}`, "new:aux-7"]);
});

test("⚠ a BLANK page is synthesized, so it is not re-homed", () => {
  // It references no source at all; rewriting its `source` would point a page
  // that draws white paper at a document, which is meaningless but survivable —
  // until something reads `source` to decide whether it can be resolved.
  const clip = clipOf([
    { entry: { source: SELF_SOURCE, sourceIndex: -1, rotate: 0, blank: { width: 612, height: 792 } }, markups: [], calibration: null, origin: null },
  ]);
  const homed = rehomeClip(clip, () => "adopted");
  assert.equal(homed.pages[0].entry.source, SELF_SOURCE);
  assert.deepEqual(homed.pages[0].entry.blank, { width: 612, height: 792 });
});

test("clipSources lists each source once and ignores blanks", () => {
  const clip = clipOf([
    { entry: { source: SELF_SOURCE, sourceIndex: 0, rotate: 0 }, markups: [], calibration: null, origin: null },
    { entry: { source: SELF_SOURCE, sourceIndex: 1, rotate: 0 }, markups: [], calibration: null, origin: null },
    { entry: { source: "aux-7", sourceIndex: 2, rotate: 0 }, markups: [], calibration: null, origin: null },
    { entry: { source: SELF_SOURCE, sourceIndex: -1, rotate: 0, blank: { width: 1, height: 1 } }, markups: [], calibration: null, origin: null },
  ]);
  assert.deepEqual(clipSources(clip).sort(), ["aux-7", SELF_SOURCE].sort());
});

test("pasteEntries mints a fresh id per page and keeps the rest", () => {
  const clip = clipOf([
    { entry: { source: "s", sourceIndex: 3, rotate: 180, label: "A-9" }, markups: [], calibration: null, origin: null },
    { entry: { source: "s", sourceIndex: 4, rotate: 0 }, markups: [], calibration: null, origin: null },
  ]);
  let n = 0;
  const out = pasteEntries(clip, () => `fresh-${n++}`);
  assert.deepEqual(out.map((e) => e.id), ["fresh-0", "fresh-1"]);
  assert.equal(out[0].rotate, 180);
  assert.equal(out[0].label, "A-9");
  assert.equal(out[1].sourceIndex, 4);
});
