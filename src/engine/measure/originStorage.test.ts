import test from "node:test";
import assert from "node:assert/strict";
import {
  cloneCalibration,
  remapCalibration,
  resolveOrigin,
  type CalibrationRegion,
  type DocCalibration,
  type ScaleCalibration,
} from "./calibration.ts";
import type { PageOrigin } from "./pageOrigin.ts";
import { buildClip } from "../pages/pageClipboard.ts";
import { useCalibrationStore } from "../../state/calibrationStore.ts";
import { SetOriginCommand } from "../commands/originCommands.ts";
import { parseMarkupsPayload } from "../export/exportPdf.ts";

/**
 * `spec.md` §43.1.1 — where an origin lives, and that nothing which moves or
 * copies pages leaves it behind.
 *
 * ⚠⚠ The defect this file exists for was found BEFORE it shipped, by reading:
 * the undo snapshot listed the calibration's fields by name, so a new `origins`
 * field would have been dropped by every undo of a page operation — undo a page
 * delete, and every origin in the document is gone, silently.
 */

const SCALE: ScaleCalibration = { scaleX: 0.5, scaleY: 0.5, isAnisotropic: false, unit: "foot" };
const O = (x: number, y: number, angleDeg = 0): PageOrigin => ({ point: { x, y }, angleDeg });
const REGION: CalibrationRegion = {
  id: "r1",
  page: 1,
  rect: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  calibration: { scaleX: 2, scaleY: 2, isAnisotropic: false, unit: "foot" },
};

function doc(extra: Partial<DocCalibration> = {}): DocCalibration {
  return { regions: [], default: SCALE, pages: {}, ...extra };
}

/* ── resolve ───────────────────────────────────────────────────────────── */

test("a page's origin applies on that page, and no other", () => {
  const dc = doc({ origins: { 2: O(10, 20) } });
  assert.deepEqual(resolveOrigin(dc, 2), { origin: O(10, 20), scope: "page" });
  assert.equal(resolveOrigin(dc, 3), null, "⚠ there is no set-wide origin");
});

test("⚠⚠ inside a region, ONLY the region's own origin applies — never the page's", () => {
  const withRegionOrigin = doc({ regions: [{ ...REGION, origin: O(5, 5) }], origins: { 1: O(300, 300) } });
  assert.deepEqual(resolveOrigin(withRegionOrigin, 1, { x: 50, y: 50 }), { origin: O(5, 5), scope: "region" });

  const regionWithout = doc({ regions: [REGION], origins: { 1: O(300, 300) } });
  assert.equal(
    resolveOrigin(regionWithout, 1, { x: 50, y: 50 }),
    null,
    "the page origin is measured at the PAGE's scale; inside a Viewport it would be neither",
  );
  assert.deepEqual(
    resolveOrigin(regionWithout, 1, { x: 500, y: 500 }),
    { origin: O(300, 300), scope: "page" },
    "outside the region the page origin still applies",
  );
});

test("a document saved before origins existed resolves to none, and does not throw", () => {
  assert.equal(resolveOrigin(doc(), 0), null);
  assert.equal(resolveOrigin(undefined, 0), null);
});

/* ── the copies that move with pages ───────────────────────────────────── */

test("⚠⚠ cloneCalibration keeps origins — the undo snapshot that would have dropped them", () => {
  const dc = doc({ origins: { 0: O(1, 2) }, regions: [{ ...REGION, origin: O(3, 4) }] });
  const c = cloneCalibration(dc);
  assert.deepEqual(c.origins, { 0: O(1, 2) });
  assert.deepEqual(c.regions[0].origin, O(3, 4));
  assert.notEqual(c.origins, dc.origins, "a copy, so a later change to the live doc cannot rewrite the snapshot");
});

test("⚠ cloneCalibration keeps a field it has never heard of — the next one added", () => {
  const future = { ...doc(), someFutureField: { 7: "x" } } as unknown as DocCalibration;
  assert.deepEqual((cloneCalibration(future) as unknown as { someFutureField: unknown }).someFutureField, { 7: "x" });
});

test("⚠⚠ a reorder moves each origin WITH its page", () => {
  const dc = doc({ pages: { 0: SCALE }, origins: { 0: O(1, 1), 2: O(3, 3) } });
  // swap pages 0 and 2
  const moved = remapCalibration(dc, (old) => (old === 0 ? 2 : old === 2 ? 0 : old));
  assert.deepEqual(moved.origins, { 2: O(1, 1), 0: O(3, 3) });
  assert.deepEqual(Object.keys(moved.pages), ["2"], "and the scale it is measured at moves with it");
});

test("a deleted page takes its origin with it; later pages shift down", () => {
  const dc = doc({ origins: { 0: O(1, 1), 1: O(2, 2), 2: O(3, 3) }, regions: [{ ...REGION, page: 2, origin: O(9, 9) }] });
  const afterDelete = remapCalibration(dc, (old) => (old === 1 ? null : old > 1 ? old - 1 : old));
  assert.deepEqual(afterDelete.origins, { 0: O(1, 1), 1: O(3, 3) });
  assert.equal(afterDelete.regions[0].page, 1);
  assert.deepEqual(afterDelete.regions[0].origin, O(9, 9), "a region's origin rides on the region");
});

test("remap leaves a document without origins without one", () => {
  assert.equal("origins" in remapCalibration(doc(), (p) => p), false);
});

test("⚠ a copied page carries its origin to the clipboard", () => {
  const model = [{ id: "a", sourceIndex: 0 }, { id: "b", sourceIndex: 1 }] as never;
  const clip = buildClip("doc", [1], model, [], { 1: SCALE }, "copy", { 1: O(7, 8) });
  assert.equal(clip.pages.length, 1);
  assert.deepEqual(clip.pages[0].origin, O(7, 8));
  assert.deepEqual(clip.pages[0].calibration, SCALE);
  const noOrigin = buildClip("doc", [0], model, [], {}, "copy");
  assert.equal(noOrigin.pages[0].origin, null);
});

/* ── the store and the undoable command ────────────────────────────────── */

const DOC = "origin-test-doc";

test("SetOriginCommand sets, moves and clears a page origin, and undoes each exactly", () => {
  const store = useCalibrationStore.getState();
  store.setDoc(DOC, doc());

  const set1 = new SetOriginCommand(DOC, { page: 0 }, O(10, 10));
  assert.equal(set1.label, "Set origin");
  set1.do();
  assert.deepEqual(store.resolveOrigin(DOC, 0)?.origin, O(10, 10));

  const move = new SetOriginCommand(DOC, { page: 0 }, O(20, 20, 30));
  assert.equal(move.label, "Move origin");
  move.do();
  assert.deepEqual(useCalibrationStore.getState().resolveOrigin(DOC, 0)?.origin, O(20, 20, 30));

  const clear = new SetOriginCommand(DOC, { page: 0 }, null);
  assert.equal(clear.label, "Clear origin");
  clear.do();
  assert.equal(useCalibrationStore.getState().resolveOrigin(DOC, 0), null);

  clear.undo();
  assert.deepEqual(useCalibrationStore.getState().resolveOrigin(DOC, 0)?.origin, O(20, 20, 30));
  move.undo();
  assert.deepEqual(useCalibrationStore.getState().resolveOrigin(DOC, 0)?.origin, O(10, 10));
  set1.undo();
  assert.equal(useCalibrationStore.getState().resolveOrigin(DOC, 0), null);
  useCalibrationStore.getState().clearDoc(DOC);
});

test("⚠⚠ undoing an origin does NOT undo a scale set after it", () => {
  const store = useCalibrationStore.getState();
  store.setDoc(DOC, doc());
  const cmd = new SetOriginCommand(DOC, { page: 0 }, O(1, 1));
  cmd.do();
  const later: ScaleCalibration = { scaleX: 9, scaleY: 9, isAnisotropic: false, unit: "meter" };
  useCalibrationStore.getState().setPage(DOC, 0, later);
  cmd.undo();
  assert.deepEqual(useCalibrationStore.getState().ofDoc(DOC).pages[0], later, "the command captured one origin, not the calibration");
  useCalibrationStore.getState().clearDoc(DOC);
});

test("a region's origin is set and cleared through the same command", () => {
  const store = useCalibrationStore.getState();
  store.setDoc(DOC, doc({ regions: [REGION] }));
  const cmd = new SetOriginCommand(DOC, { regionId: "r1" }, O(5, 5));
  cmd.do();
  assert.deepEqual(useCalibrationStore.getState().resolveOrigin(DOC, 1, { x: 50, y: 50 }), { origin: O(5, 5), scope: "region" });
  cmd.undo();
  assert.equal(useCalibrationStore.getState().resolveOrigin(DOC, 1, { x: 50, y: 50 }), null);
  assert.equal("origin" in useCalibrationStore.getState().ofDoc(DOC).regions[0], false, "cleared, not left as undefined");
  useCalibrationStore.getState().clearDoc(DOC);
});

/* ── save and reopen: through the payload the document actually stores ─────── */

test("⚠⚠⚠ a page origin and a region origin SURVIVE save and reopen — through the real payload reader", () => {
  const saved = JSON.parse(JSON.stringify({
    version: 2, markups: [], layers: [], activeLayerId: null,
    calibration: doc({
      pages: { 3: SCALE },
      origins: { 3: O(12.5, -7, 30) },
      regions: [{ ...REGION, origin: O(5, 6) }],
    }),
  }));
  const p = parseMarkupsPayload(saved);
  assert.ok(p, "the payload parses");
  assert.deepEqual(p!.calibration.origins, { 3: O(12.5, -7, 30) }, "the PAGE origin came back — keyed by page, angle intact");
  assert.deepEqual(p!.calibration.regions[0].origin, O(5, 6), "the REGION origin came back on its region");
  assert.deepEqual(resolveOrigin(p!.calibration, 3), { origin: O(12.5, -7, 30), scope: "page" }, "and it resolves after reopen");
});

test("a document saved before origins existed reopens with none, not an empty object that reads as data", () => {
  const p = parseMarkupsPayload({ version: 2, markups: [], layers: [], activeLayerId: null, calibration: doc() });
  assert.ok(p);
  assert.equal("origins" in p!.calibration, false);
});

/* ── a saved origin that is not one ────────────────────────────────────────── */

/**
 * ⚠⚠ Page origins were validated on read and REGION origins were cast through
 * unchecked, one line apart in the same reader. NaN is `typeof "number"` and does
 * not throw: it propagates through `toOriginCoords` into a blank readout and into
 * every coordinate typed inside that Viewport, refusing nothing.
 */
test("⚠⚠ a corrupt origin is dropped at BOTH levels — and the region keeps its SCALE", () => {
  /*
   * ⚠⚠ THESE ARE PASSED AS LIVE OBJECTS, NOT THROUGH `JSON.parse(JSON.stringify(…))`.
   * The first draft of this test round-tripped them, and `JSON.stringify` turns NaN
   * and Infinity into `null` — so both were caught by the `typeof === "number"`
   * check and the `Number.isFinite` guard beside it was NEVER REACHED. The test was
   * green and one of its two guards was unexercised. A `.amed` written by a build
   * that does not serialise through JSON, or a payload handed over in memory, is
   * exactly where a real NaN arrives.
   */
  const bad: Array<{ name: string; o: unknown }> = [
    { name: "a string x", o: { point: { x: "0", y: 0 }, angleDeg: 0 } },
    { name: "a missing angle", o: { point: { x: 1, y: 2 } } },
    { name: "no point at all", o: { angleDeg: 0 } },
    { name: "NaN x", o: { point: { x: Number.NaN, y: 2 }, angleDeg: 0 } },
    { name: "NaN angle", o: { point: { x: 1, y: 2 }, angleDeg: Number.NaN } },
    { name: "Infinity angle", o: { point: { x: 1, y: 2 }, angleDeg: Number.POSITIVE_INFINITY } },
    { name: "null", o: null },
  ];
  for (const { name, o } of bad) {
    const p = parseMarkupsPayload({
      version: 2, markups: [], layers: [], activeLayerId: null,
      calibration: { ...doc({ pages: { 0: SCALE } }), origins: { 0: o }, regions: [{ ...REGION, origin: o }] },
    });
    assert.ok(p, `${name}: the payload still parses`);
    assert.equal(p!.calibration.origins?.[0], undefined, `${name}: the PAGE origin was dropped`);
    assert.equal("origin" in p!.calibration.regions[0], false, `${name}: the REGION origin was dropped`);
    assert.deepEqual(p!.calibration.regions[0].calibration, REGION.calibration, `${name}: ⚠ the region kept its SCALE`);
    assert.equal(resolveOrigin(p!.calibration, 1, { x: 50, y: 50 }), null, `${name}: and nothing resolves`);
  }
  assert.equal(bad.length, 7, "every shape ran — an empty list is a vacuous pass");
  // ⚠ The anti-vacuity floor asserts the POPULATION, not the defect: three of these
  // reach `typeof`, three reach `Number.isFinite`, and both guards must stay live.
  assert.equal(bad.filter((b) => typeof (b.o as { angleDeg?: unknown })?.angleDeg === "number"
    && !Number.isFinite((b.o as { angleDeg: number }).angleDeg)).length, 2,
    "two cases are numbers that are not finite — the ONLY ones that reach the Number.isFinite guard via angleDeg");
});

test("a GOOD region origin still survives the same reader — the control", () => {
  const saved = JSON.parse(JSON.stringify({
    version: 2, markups: [], layers: [], activeLayerId: null,
    calibration: doc({ regions: [{ ...REGION, origin: O(5, 6, 90) }] }),
  }));
  const p = parseMarkupsPayload(saved);
  assert.deepEqual(p!.calibration.regions[0].origin, O(5, 6, 90));
});
