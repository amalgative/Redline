import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { measureLabelText } from "../measure/labelText.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { Units } from "../settings/schema.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * **A FLATTENED TAKEOFF CARRIES ITS NUMBERS. AN ORDINARY EXPORT DOES NOT.**
 *
 * That asymmetry is the decision this file pins, and it reads like an
 * inconsistency until you know why: a saved round-trip PDF keeps every markup
 * live in the embedded JSON, so a baked figure beside a mark the reader can
 * still recalibrate is a **second copy that goes stale**. A flatten destroys
 * that copy — the markup leaves the scene, and the ink is the only record left
 * of what was measured. Without this, flattening a takeoff produced a drawing
 * of measurement geometry with no quantities anywhere on it.
 *
 * ⚠ **The oracle for the VALUE is `measureLabelText`, the same function the
 * canvas draws from.** That is the claim worth testing: not "some number is in
 * the page" but "the number in the page is the one the author was looking at".
 * A hard-coded literal rides along in the first test so a change to the
 * formatter itself cannot pass silently.
 *
 * ⚠ **The oracle for PRESENCE is pdf.js text extraction**, deliberately not the
 * pdf-lib writer that produced the file — reading back with the library that
 * wrote it agrees with itself whatever was emitted.
 */

/** 1 pt = 0.1 ft, so a 100 pt line measures 10 feet. */
const CAL: DocCalibration = {
  regions: [],
  pages: {},
  default: { scaleX: 0.1, scaleY: 0.1, isAnisotropic: false, unit: "foot" },
};

const UNITS: Units = {
  system: "imperial",
  imperialUnit: "feet-inches",
  metricUnit: "millimeter",
  fractionalPrecision: 16,
  decimalPlaces: 2,
  showUnits: true,
};

const base = {
  page: 0, layerId: null, strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0,
};

/** A 100 pt horizontal Length — 10 ft at CAL. */
const length = (extra: Record<string, unknown> = {}): Markup =>
  ({ ...base, id: "L", type: "length", subject: "Length",
     x1: 100, y1: 150, x2: 200, y2: 150, ...extra } as unknown as Markup);

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Every glyph run in the flattened page, concatenated. */
async function bakedText(
  markups: Markup[],
  opts: { units?: Units; calibration?: DocCalibration; annotations?: boolean } = {},
): Promise<string> {
  const out = await exportAnnotatedPdf(await blank(), markups, {
    markupOutput: opts.annotations ? "annotations" : "content",
    calibration: opts.calibration ?? CAL,
    ...(opts.units ? { units: opts.units } : {}),
  });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  await doc.loadingTask.destroy();
  return (tc.items as { str: string }[]).map((i) => i.str).join("");
}

/** What the canvas would show for this markup. */
const onScreen = (m: Markup, units: Units = UNITS): string =>
  measureLabelText(m, CAL, units)!.value!;

test("⚠⚠ a FLATTENED length carries its value into the page", async () => {
  const m = length();
  const want = onScreen(m);
  // The literal, so a change in the formatter is visible here and not only in
  // whatever `measurementLabel` happens to return on the day.
  assert.equal(want, `10'-0"`, "the fixture no longer measures ten feet");
  assert.ok((await bakedText([m], { units: UNITS })).includes(want),
    `flattened page does not contain ${want}`);
});

test("⚠⚠ …and an ORDINARY EXPORT still does not — the asymmetry is the decision", async () => {
  const m = length();
  // Annotations mode: the markup stays live in the payload, so a baked figure
  // would be a second copy that goes stale on the next recalibration.
  assert.ok(!(await bakedText([m], { units: UNITS, annotations: true })).includes(`10'`),
    "the annotations path must not bake a measurement value");
  // …and the content path itself bakes nothing without units, which is what
  // keeps every existing caller unchanged.
  assert.ok(!(await bakedText([m])).includes(`10'`),
    "no units means no label — a guessed unit system prints a wrong number");
});

test("⚠ the value is the one the CANVAS computes, metric included", async () => {
  // Not "a number appears" — the same number, through the same cascade. A bake
  // with its own formatter would pass a presence check and fail this.
  const metric: Units = { ...UNITS, system: "metric", metricUnit: "meter" };
  const m = length();
  const want = onScreen(m, metric);
  assert.notEqual(want, onScreen(m), "the two unit systems must differ, or this proves nothing");
  assert.ok((await bakedText([m], { units: metric })).includes(want), `expected ${want}`);
});

test("⚠ a per-REGION scale wins, exactly as it does on screen", async () => {
  // The region → page → document cascade is why the label is resolved at the
  // markup's own anchor. A viewport detail drawn at its own scale must bake at
  // that scale, not the sheet's.
  const cal: DocCalibration = {
    ...CAL,
    regions: [{
      id: "r", page: 0, rect: { minX: 0, minY: 0, maxX: 400, maxY: 300 },
      calibration: { scaleX: 1, scaleY: 1, isAnisotropic: false, unit: "foot" },
    }] as never,
  };
  const m = length();
  const text = await bakedText([m], { units: UNITS, calibration: cal });
  assert.ok(text.includes(`100'`), `region scale ignored: ${text}`);
  assert.ok(!text.includes(`10'-0"`), "the sheet default was used instead of the region");
});

test("⚠ the label's NOTE rides with the value", async () => {
  // labelComment is part of what the author put on the sheet; dropping it bakes
  // a number with no idea what it counts.
  const text = await bakedText([length({ labelComment: "Ridge", labelCommentPos: "after" })],
    { units: UNITS });
  assert.ok(text.includes("Ridge"), `the note is missing: ${text}`);
});

test("⚠ a MANUAL dimension bakes the author's text, never the computed length", async () => {
  // §manual dimensions exist so someone can state a value the geometry does not
  // carry. Baking the measured number instead would overrule them in ink.
  const m = {
    ...base, id: "D", type: "lengthdim", subject: "Dim",
    x1: 100, y1: 150, x2: 200, y2: 150, offset: 20,
    manual: true, manualText: "VARIES",
  } as unknown as Markup;
  const text = await bakedText([m], { units: UNITS });
  assert.ok(text.includes("VARIES"), `manual text missing: ${text}`);
  assert.ok(!text.includes(`10'`), "the computed length overrode the author's own words");
});

test("⚠ a Multi-Length honours showTotalLabel and showSegmentLabels", async () => {
  const pts = [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 100 }];
  const poly = (extra: Record<string, unknown>) =>
    ({ ...base, id: "P", type: "polylength", subject: "Perimeter", points: pts, ...extra }) as unknown as Markup;

  // Total suppressed, segments off: the geometry prints and nothing else does.
  const none = await bakedText([poly({ showTotalLabel: false })], { units: UNITS });
  assert.equal(none.trim(), "", `expected no label at all, got: ${none}`);

  // Segments opt-in: each leg's own length beside the leg — 10' then 5'.
  const segs = await bakedText([poly({ showTotalLabel: false, showSegmentLabels: true })],
    { units: UNITS });
  assert.ok(segs.includes(`10'-0"`) && segs.includes(`5'-0"`), `segment labels missing: ${segs}`);
});

test("⚠ an AREA labels, and a COUNT does not", async () => {
  // A count's tally lives in the Markups List and the §141 legend, never on the
  // mark — on screen or in the file.
  const tri = [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 150 }];
  const area = { ...base, id: "A", type: "area", subject: "Area", points: tri } as unknown as Markup;
  assert.ok((await bakedText([area], { units: UNITS })).trim().length > 0, "an area must show its quantity");

  const count = { ...base, id: "C", type: "count", subject: "Doors", x: 100, y: 100 } as unknown as Markup;
  assert.equal((await bakedText([count], { units: UNITS })).trim(), "", "a count marker carries no label");
});

test("⚠⚠ `above` puts the chip ABOVE the line — canonical Y, not screen Y", async () => {
  /**
   * The one place the canvas and the bake genuinely disagree is which way Y
   * grows, and `layoutMeasureLabel`'s `yDown` is the whole of the difference.
   * Get it wrong and the label lands on the far side of the dimension line: it
   * looks like a label, it reads correctly, and it describes the wrong side of
   * the mark. Nothing that checks TEXT can see that, which is why this checks
   * the glyph's position instead.
   */
  const rows = async (pos: "above" | "below") => {
    const out = await exportAnnotatedPdf(await blank(), [length({ labelPos: pos })], {
      markupOutput: "content", calibration: CAL, units: UNITS,
    });
    const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
    const tc = await (await doc.getPage(1)).getTextContent();
    await doc.loadingTask.destroy();
    return (tc.items as { str: string; transform: number[] }[])
      .filter((i) => i.str.trim()).map((i) => i.transform[5]);
  };
  const [above] = await rows("above");
  const [below] = await rows("below");
  // The line sits at y = 150 in canonical points, where Y grows UP the page.
  assert.ok(above > 150, `"above" baked at y=${above}, which is below the line`);
  assert.ok(below < 150, `"below" baked at y=${below}, which is above the line`);
});

test("⚠ a plain (non-measurement) markup is untouched by any of this", async () => {
  // The control. Without it "no label" could pass on an export that draws no
  // text at all, and every assertion above would be measuring nothing.
  const rect = { ...base, id: "R", type: "rectangle", subject: "R",
                 x: 50, y: 50, width: 100, height: 60 } as unknown as Markup;
  assert.equal((await bakedText([rect], { units: UNITS })).trim(), "");
});
