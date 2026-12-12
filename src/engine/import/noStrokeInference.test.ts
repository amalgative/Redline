import { test } from "node:test";
import assert from "node:assert/strict";
import { markupFromAnnot, type RawAnnot } from "./pdfAnnotImport.ts";

/**
 * `/BS /W 0` may only be read as "fill only" when there IS a fill.
 *
 * ⚠⚠ **`noStroke` was carrying two meanings, and the export could not tell them
 * apart.** The importer set it for ANY border width of 0, so the field meant
 * both *"the user chose fill-only"* (from our own UI, where honouring it is
 * correct) and *"Revu wrote a zero because the artwork is in the `/AP`"* (from
 * import, where honouring it draws nothing at all, because our appearance IS
 * the outline).
 *
 * That conflation is why honouring `noStroke` on a polygon — a one-line change
 * that `rectangle` and `ellipse` had always had — made
 * `import/revuRoundTrip.test.ts` fail on the real `BB_test.pdf`: the shape baked
 * as nothing, so the annotation shipped with no `/AP`. **Every synthetic test
 * passed and the real file said no.**
 *
 * ⚠ The rule is not new. `drawnByOutline`'s own comment already says *"`/BS /W
 * 0` cannot mean 'no border': there would be nothing left"* — it was simply
 * applied to clouds and measurements only, when it is just as true of any shape
 * with no `/IC`. This generalises the file's existing reasoning rather than
 * inventing a policy. `docs/INVISIBLE_MARKUPS.md` has the analysis.
 */

let n = 0;
const OPTS = { newId: () => `m${++n}`, layerId: null } as Parameters<typeof markupFromAnnot>[1];

/** A Revu-shaped square annotation, with whatever border/interior the test needs. */
function square(extra: Partial<RawAnnot>): RawAnnot {
  return {
    subtype: "Square",
    rect: [100, 100, 300, 250],
    color: new Uint8ClampedArray([255, 0, 0]),
    ...extra,
  } as unknown as RawAnnot;
}

test("⚠ the fixture is not vacuous — a plain square imports as a markup at all", () => {
  const m = markupFromAnnot(square({}), OPTS);
  assert.ok(m, "no markup came back; every assertion below would be vacuous");
  assert.equal(m.type, "rectangle");
});

test("⚠⚠ border width 0 WITH an interior colour still means fill-only", () => {
  // The case the rule must not break: a genuine fill-only shape, which is also
  // exactly what OUR OWN export writes for a user's noStroke markup (`/IC` for
  // the fill, `/BS /W 0` for the absent border).
  const m = markupFromAnnot(square({
    borderStyle: { width: 0 } as RawAnnot["borderStyle"],
    interiorColor: new Uint8ClampedArray([0, 255, 0]),
  }), OPTS);
  assert.ok(m);
  assert.equal(m.noStroke, true, "a filled shape with no border is fill-only and must stay so");
});

test("⛔⛔ …and by the route the fill ACTUALLY arrives: the dictionary pass's `rawInteriorColor`", () => {
  /*
   * ⚠⚠ The test above sets `interiorColor`, which pdf.js never does for a Square, Circle
   * or Polygon — so it proved a rule that no real file could reach. Until 2026-10-02 the
   * clause read that field alone: with the fill on `rawInteriorColor`, where the real
   * pipeline puts it, `noStroke` came back unset and the width 0, drawn as a hairline.
   * `export/calloutLeaderRoundTrip.test.ts` holds the end-to-end version of this.
   */
  const m = markupFromAnnot(square({
    borderStyle: { width: 0 } as RawAnnot["borderStyle"],
    rawInteriorColor: [0, 1, 0],
  }), OPTS);
  assert.ok(m);
  assert.equal(m.noStroke, true, "a fill that arrived through the dictionary pass is still a fill");
  assert.ok(m.strokeWidth > 0, `…and the width behind it is usable when the outline is turned back on (${m.strokeWidth})`);
  assert.equal(m.fillColor, "#00ff00", "the control: the fill itself was read from the same field");
});

test("⛔⛔ an OPEN path with an interior colour and width 0 is NOT fill-only — Revu's PolyLine", () => {
  /*
   * Revu writes `/IC` on a PolyLine with `/BS /W 0`. An open path is its stroke — our
   * renderer strokes it unconditionally and the exporter writes its width whatever
   * `noStroke` says — so `noStroke` here is a field the next save cannot write back.
   * Found by the Linux host on a real file: "polyline.noStroke: true → undefined".
   */
  for (const subtype of ["PolyLine", "Line", "Ink"]) {
    const m = markupFromAnnot({
      subtype, rect: [100, 100, 300, 250], color: new Uint8ClampedArray([255, 0, 0]),
      borderStyle: { width: 0 }, rawInteriorColor: [0, 1, 0],
      vertices: [100, 100, 300, 100, 200, 250], lineCoordinates: [100, 100, 300, 250], inkLists: [[100, 100, 300, 100, 200, 250]],
    } as unknown as RawAnnot, OPTS);
    assert.ok(m, `${subtype}: no markup came back — the assertion below would be vacuous`);
    assert.equal(m.noStroke, undefined, `${subtype} came back with noStroke set`);
  }
});

test("⚠⚠ border width 0 with NO interior colour does NOT mean fill-only", () => {
  // Honouring the zero here leaves a shape with neither an outline nor a fill —
  // nothing at all. A file does not write an annotation in order to draw
  // nothing, so the artwork is in the /AP and the zero is not about us.
  const m = markupFromAnnot(square({
    borderStyle: { width: 0 } as RawAnnot["borderStyle"],
  }), OPTS);
  assert.ok(m);
  assert.notEqual(m.noStroke, true, "an unfilled shape was read as fill-only — it would draw nothing");
});

test("a normal border width is untouched by any of this", () => {
  const m = markupFromAnnot(square({ borderStyle: { width: 3 } as RawAnnot["borderStyle"] }), OPTS);
  assert.ok(m);
  assert.notEqual(m.noStroke, true);
  assert.equal(m.strokeWidth, 3);
});

test("⚠ a CLOUD keeps its exemption — the older half of the same rule", () => {
  // `drawnByOutline` already covered this, and it must keep working: a cloud's
  // artwork IS its outline, so a zero can never be honoured on one whether or
  // not it has a fill.
  const m = markupFromAnnot(square({
    borderStyle: { width: 0 } as RawAnnot["borderStyle"],
    cloud: true,
    interiorColor: new Uint8ClampedArray([0, 255, 0]),
  }), OPTS);
  assert.ok(m);
  assert.notEqual(m.noStroke, true, "a cloud was read as fill-only — clouds vanish when that happens");
});
