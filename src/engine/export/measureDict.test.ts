import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFString } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { buildMeasureDict, measureKey, ratioText, MEASURED_TYPES, quantityNeedsScale, wantsMeasureDict } from "./measureDict.ts";
import { readAnnotDicts } from "../import/annotDicts.ts";
import type { ScaleCalibration, DocCalibration } from "../measure/calibration.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **`spec_interop.md` §8 Gate 2 — the `/Measure` writer.**
 *
 * ⚠⚠ **This is a FIX, not an enhancement.** `pdfAnnots.ts` was already writing
 * `/IT /LineDimension`, `/PolyLineDimension` and `/PolygonDimension` with **no
 * `/Measure` beside them** — verified below against the fixture. §5.1 names that
 * exact state as the one `XFDF_CONFORMANCE.md` refuses to enter, because a
 * reader that honours the intent with no scale displays a value computed in
 * default units: a confidently wrong number on a takeoff.
 *
 * ⚠ The structure is matched against **Revu's own dictionary** (fixture object
 * 135), which is the bar §5.1 sets — measured, not inferred from the standard.
 */

/** 1 in = 1 ft — Revu's own value in the fixture, 1/72 foot per point. */
const FOOT_QUARTER: ScaleCalibration = {
  scaleX: 1 / 72,
  scaleY: 1 / 72,
  isAnisotropic: false,
  unit: "foot",
  fractionalPrecision: 4,
};

const METRIC: ScaleCalibration = {
  scaleX: 0.01,
  scaleY: 0.01,
  isAnisotropic: false,
  unit: "meter",
};

const docCal = (c: ScaleCalibration): DocCalibration => ({ regions: [], default: c, pages: {} });

const stub = (type: string, over: Record<string, unknown> = {}): Markup =>
  ({
    id: `m-${type}`, page: 0, layerId: null, type,
    x: 40, y: 40, width: 200, height: 100,
    x1: 40, y1: 40, x2: 240, y2: 40,
    points: [{ x: 40, y: 40 }, { x: 240, y: 40 }, { x: 240, y: 140 }],
    strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "t", createdAt: 0, subject: type, ...over,
  }) as unknown as Markup;

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Every annotation dict on page 0 of `bytes`. */
async function annotsOf(bytes: Uint8Array): Promise<PDFDict[]> {
  const doc = await PDFDocument.load(bytes);
  const arr = doc.getPages()[0].node.lookup(PDFName.of("Annots"), PDFArray);
  if (!arr) return [];
  const out: PDFDict[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const d = arr.lookup(i, PDFDict);
    if (d) out.push(d);
  }
  return out;
}

const num = (d: PDFDict | undefined, k: string): number | undefined => {
  const v = d?.lookup(PDFName.of(k));
  return v instanceof PDFNumber ? v.asNumber() : undefined;
};
const nameOf = (d: PDFDict | undefined, k: string): string | undefined => {
  const v = d?.lookup(PDFName.of(k));
  return v instanceof PDFName ? v.asString().replace(/^\//, "") : undefined;
};
const strOf = (d: PDFDict | undefined, k: string): string | undefined => {
  const v = d?.lookup(PDFName.of(k));
  return v instanceof PDFString ? v.decodeText() : undefined;
};
/** The first `/X` NumberFormat of an annotation's `/Measure`. */
function xFormat(a: PDFDict): PDFDict | undefined {
  const m = a.lookup(PDFName.of("Measure"));
  if (!(m instanceof PDFDict)) return undefined;
  const x = m.lookup(PDFName.of("X"));
  return x instanceof PDFArray ? (x.lookup(0, PDFDict) ?? undefined) : undefined;
}

/* ── the shape, against Revu's own ────────────────────────────────────────── */

test("⚠ /X's /C is scaleX with NO conversion — the importer's inverse", async () => {
  // `annotDicts.readMeasureScale` states that /C is "real-world units per
  // default-user-space unit … the same quantity as ScaleCalibration.scaleX, so
  // no conversion is needed". If the writer disagrees, a round trip silently
  // rescales every quantity on the sheet.
  const out = await exportAnnotatedPdf(await blank(), [stub("length")], {
    calibration: docCal(FOOT_QUARTER), markupOutput: "annotations",
  });
  const x = xFormat((await annotsOf(out))[0]);
  assert.ok(x, "a length markup carries no /Measure");
  assert.equal(num(x, "C"), 1 / 72);
  assert.equal(strOf(x, "U"), "'");
});

test("⚠⚠ /F and /D are the FRACTION pair when the sheet is fractional", async () => {
  // ISO 32000-1 Table 96: under /F /F, /D is a fraction DENOMINATOR; under
  // /F /D it is a decimal precision. The importer records being bitten by
  // exactly this — rendering 4'-4 15/16" for a sheet that says 4'-5".
  const out = await exportAnnotatedPdf(await blank(), [stub("length")], {
    calibration: docCal(FOOT_QUARTER), markupOutput: "annotations",
  });
  const x = xFormat((await annotsOf(out))[0]);
  assert.equal(nameOf(x, "F"), "F", "a fractional sheet must use /F /F");
  assert.equal(num(x, "D"), 4, "quarter-inch denominator, as the calibration says");

  // ⚠ A sheet with NO fractional precision OMITS `/F` rather than spelling out
  // `/F /D`. Corrected 2026-07-31 by `measureRevuDiff.test.ts`: Revu's own
  // decimal formats carry no `/F` at all, and ISO 32000-1 makes `/D` the
  // default — so omission matches Revu byte for byte where `/F /D` would not.
  // This assertion said `"D"` and was describing our writer, not Revu's.
  const dec = await exportAnnotatedPdf(await blank(), [stub("length")], {
    calibration: docCal(METRIC), markupOutput: "annotations",
  });
  const xd = xFormat((await annotsOf(dec))[0]);
  assert.equal(nameOf(xd, "F"), undefined, "a decimal sheet omits /F, as Revu does");
  assert.equal(num(xd, "D"), 100, "and keeps its decimal precision");
});

test("⚠ feet get the TWO-element /D — that is how `4'-5\"` is produced", async () => {
  const out = await exportAnnotatedPdf(await blank(), [stub("length")], {
    calibration: docCal(FOOT_QUARTER), markupOutput: "annotations",
  });
  const m = (await annotsOf(out))[0].lookup(PDFName.of("Measure"));
  assert.ok(m instanceof PDFDict);
  const d = (m as PDFDict).lookup(PDFName.of("D"));
  assert.ok(d instanceof PDFArray);
  assert.equal((d as PDFArray).size(), 2, "feet+inches is a two-element format");
  const feet = (d as PDFArray).lookup(0, PDFDict);
  const inches = (d as PDFArray).lookup(1, PDFDict);
  assert.equal(strOf(feet, "U"), "'");
  assert.equal(strOf(feet, "SS"), "-", "the separator Revu uses between feet and inches");
  assert.equal(strOf(inches, "U"), '"');
  assert.equal(num(inches, "C"), 12, "twelve inches to the foot");

  // A metric sheet gets ONE, as Revu does.
  const met = await exportAnnotatedPdf(await blank(), [stub("length")], {
    calibration: docCal(METRIC), markupOutput: "annotations",
  });
  const mm = (await annotsOf(met))[0].lookup(PDFName.of("Measure")) as PDFDict;
  assert.equal((mm.lookup(PDFName.of("D")) as PDFArray).size(), 1);
});

/* ── sharing, which §5.1 requires explicitly ──────────────────────────────── */

test("⚠⚠ ONE /Measure object is SHARED by every measurement at the same scale", async () => {
  // §5.1: "21 annotations on one sheet should reference one object, as Revu
  // does (the fixture's `135 0 R` is referenced, not inlined)."
  const ms = [stub("length", { id: "a" }), stub("area", { id: "b" }), stub("polylength", { id: "c" })];
  const out = await exportAnnotatedPdf(await blank(), ms, {
    calibration: docCal(FOOT_QUARTER), markupOutput: "annotations",
  });
  const doc = await PDFDocument.load(out);
  const arr = doc.getPages()[0].node.lookup(PDFName.of("Annots"), PDFArray)!;
  const refs = new Set<string>();
  for (let i = 0; i < arr.size(); i++) {
    const a = arr.lookup(i, PDFDict)!;
    // ⚠ Compare the RAW entry, not the looked-up dict: `lookup` resolves the
    // reference, so comparing resolved objects cannot tell one shared object
    // from three identical copies — which is the whole assertion.
    const raw = a.get(PDFName.of("Measure"));
    if (raw) refs.add(String(raw));
  }
  assert.equal(refs.size, 1, `three measurements at one scale wrote ${refs.size} dictionaries`);
});

test("⚠ two DIFFERENT scales get two dictionaries — sharing must not over-share", async () => {
  // The inverse mistake: one cache entry for everything would put the sheet's
  // scale on a viewport detail drawn at another.
  const a = buildMeasureDict(await PDFDocument.create(), FOOT_QUARTER);
  assert.ok(a);
  assert.notEqual(measureKey(FOOT_QUARTER), measureKey(METRIC));
  assert.notEqual(measureKey(FOOT_QUARTER), measureKey({ ...FOOT_QUARTER, fractionalPrecision: 8 }));
});

/* ── what does NOT get one ────────────────────────────────────────────────── */

test("⚠⚠ an UNCALIBRATED document gets NO /Measure — not a fabricated one", async () => {
  // A dictionary asserting a scale nobody set is worse than none: it is the
  // same "confident wrong number" failure, sourced from us instead of a default.
  const out = await exportAnnotatedPdf(await blank(), [stub("length")], { markupOutput: "annotations" });
  const a = (await annotsOf(out))[0];
  assert.equal(a.lookup(PDFName.of("Measure")), undefined);
  /**
   * ⚠⚠ **AND THE INTENT GOES WITH IT.** This assertion used to read
   * `assert.equal(nameOf(a, "IT"), "LineDimension")` and said in its comment
   * that it was pinning "precisely the pre-existing defect this writer closes".
   * It was: §5.1 calls an intent with no scale behind it *worse than neither* —
   * *"the reader recognises a dimension and confidently displays a value
   * computed in default units, i.e. a wrong number on a takeoff"* — so writing
   * `/IT /LineDimension` here was the very state the `/Measure` writer exists to
   * leave. Withholding the dictionary and keeping the claim closed nothing.
   *
   * So the pairing is now asserted in BOTH directions: no `/Measure` means no
   * `/IT`, and the intent survives only under our private key.
   */
  assert.equal(nameOf(a, "IT"), undefined, "an intent with no scale behind it is §5.1's wrong number");
  assert.equal(nameOf(a, "AmedIntent"), "LineDimension", "our own round trip still recovers the measurement");
});

test("⚠⚠ a CALIBRATED length keeps the STANDARD /IT — the retirement is not a blanket drop", async () => {
  // The other direction of the pairing. Retiring `/IT` whenever it is not backed
  // is only correct if a backed one is still written: a rule that dropped the
  // intent everywhere would pass the uncalibrated test above and cost Revu the
  // tool identity on every real, calibrated takeoff.
  const out = await exportAnnotatedPdf(await blank(), [stub("length")], {
    calibration: docCal(FOOT_QUARTER), markupOutput: "annotations",
  });
  const a = (await annotsOf(out))[0];
  assert.ok(a.lookup(PDFName.of("Measure")), "a calibrated length carries /Measure");
  assert.equal(nameOf(a, "IT"), "LineDimension", "and therefore keeps the standard intent");
  assert.equal(nameOf(a, "AmedIntent"), undefined, "with nothing left under the private key");
});

test("⚠⚠ a COUNT is EXEMPT — it needs no scale, so its /IT is never unbacked", async () => {
  // §5.1 is about a value that cannot be computed without a scale. A count has
  // no such dependency — "3 doors" is three doors at any scale — so
  // /IT /PolygonCount asserts nothing it cannot back. Revu writes it on counts
  // in uncalibrated files too. An over-broad retirement that swept counts up
  // with the dimensions is what `revuAnnotDiff` caught on the first attempt.
  const out = await exportAnnotatedPdf(await blank(), [stub("count")], { markupOutput: "annotations" });
  const a = (await annotsOf(out))[0];
  assert.equal(a.lookup(PDFName.of("Measure")), undefined, "no calibration, so no dictionary");
  assert.equal(nameOf(a, "IT"), "PolygonCount", "a count keeps its standard intent uncalibrated");
  assert.equal(nameOf(a, "AmedIntent"), undefined);
});

test("⚠ a NON-measurement markup gets no /Measure even on a calibrated sheet", async () => {
  const out = await exportAnnotatedPdf(await blank(), [stub("rectangle"), stub("polygon")], {
    calibration: docCal(FOOT_QUARTER), markupOutput: "annotations",
  });
  for (const a of await annotsOf(out)) {
    assert.equal(a.lookup(PDFName.of("Measure")), undefined, "a plain shape is not a measurement");
  }
  assert.ok(!MEASURED_TYPES.has("polygon"), "a plain polygon is not a measured type");
  assert.ok(MEASURED_TYPES.has("area"), "an area is");
});

/* ── the round trip §8 asks for ───────────────────────────────────────────── */

test("⚠⚠ re-importing our own file recovers the SAME scale and precision", async () => {
  // §8 Gate 2: "re-importing our own file reproduces the same displayed string".
  // The scale and the fraction denominator are what the string is computed from,
  // so they are what is pinned — through the real importer, not a re-read of our
  // own writer.
  const out = await exportAnnotatedPdf(await blank(), [stub("length")], {
    calibration: docCal(FOOT_QUARTER), markupOutput: "annotations",
  });
  const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const scales = [...dicts.values()].map((d) => d.scale).filter(Boolean);
  assert.ok(scales.length >= 1, "the importer found no /Measure on our own output");
  assert.equal(scales[0]!.perPoint, 1 / 72, "the scale did not survive our own round trip");
  assert.equal(scales[0]!.unit, "'");
  assert.equal(scales[0]!.fractionalPrecision, 4, "the authored precision did not survive");
});

test("⚠ /R states the ratio in words, and matches the scale it ships with", () => {
  assert.equal(ratioText(FOOT_QUARTER), "1 in = 1 foot");
  assert.equal(ratioText({ ...FOOT_QUARTER, scaleX: 5 / 72 }), "1 in = 5 foot");
  assert.equal(ratioText(METRIC), "1 in = 0.72 meter");
});

/* ── the claim that this is a FIX ─────────────────────────────────────────── */

test("⚠⚠ the fixture proves the defect was REAL: Revu's dimensions carry /Measure, ours did not", { skip: NO_BB }, async () => {
  // §5.1's corollary asks for confirmation before treating this as a fix rather
  // than a gap. Revu's own file is the evidence: it writes /Measure on every
  // measurement. Our pre-fix output wrote /IT with none — asserted above by the
  // uncalibrated case, which still writes /IT and no /Measure.
  const src = new Uint8Array(readFileSync(BB_TEST));
  const ab = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const withMeasure = [...dicts.values()].filter((d) => d.scale).length;
  // ⚠ MEASURED, not taken from §3's census. That census lists "/Measure 21",
  // which is a KEY-FREQUENCY count over the raw bytes (31 by direct count), not
  // a count of annotations. The file defines **12** `/Type /Measure`
  // dictionaries and our importer resolves a scale on **10** annotations.
  // ⚠ So Revu does NOT put every measurement on one shared object either — the
  // "`135 0 R` is referenced, not inlined" note in §5.1 is true of that object
  // but is not the whole picture. Sharing per distinct SCALE, which is what
  // `MeasureDicts` does, is the defensible reading.
  assert.equal(withMeasure, 10, "Revu's own measurements carry /Measure — that is what makes ours a fix");
  const text = Buffer.from(src).toString("latin1");
  assert.equal(text.split("/Type/Measure").length - 1 + (text.split("/Type /Measure").length - 1), 12);
});

/* ── the interpreted measurements: diameter, radius, angle ────────────────── */

/**
 * ⚠⚠ A **Diameter** and a **Radius** are measurements drawn as ORDINARY shapes —
 * an `ellipse` or a `polygon` carrying `measureAs` — so neither the `/Measure`
 * writer nor the §5.1 retirement reached them while both were gated on
 * `MEASURED_TYPES.has(m.type)`. The consequence was worse than the case §5.1
 * closed first: they asserted `/IT /CircleDimension` / `/PolygonRadius` with no
 * scale behind it at **every** calibration, not just an uncalibrated one.
 *
 * ⚠ An **angle** is genuinely different, and `measurement.ts` says so where it
 * computes one: *"It is a ratio of lengths, so it needs no calibration — an
 * angle is the same at any scale."* So it keeps its `/IT` uncalibrated, exactly
 * as a count does, and gets no `/Measure` at all.
 */
const interp = (type: string, measureAs: string): Markup =>
  stub(type, {
    measureAs,
    cx: 200, cy: 300, rx: 60, ry: 60, angle: 0,
    points: [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }],
  });

test("⚠⚠ a DIAMETER and a RADIUS get /Measure when calibrated — they need a scale", async () => {
  for (const [type, mode, want] of [["ellipse", "diameter", "CircleDimension"], ["polygon", "radius", "PolygonRadius"]] as const) {
    const out = await exportAnnotatedPdf(await blank(), [interp(type, mode)], {
      calibration: docCal(FOOT_QUARTER), markupOutput: "annotations",
    });
    const a = (await annotsOf(out))[0];
    assert.ok(a.lookup(PDFName.of("Measure")), `a calibrated ${mode} carries no /Measure`);
    assert.equal(nameOf(a, "IT"), want, `and keeps its standard intent`);
    assert.equal(nameOf(a, "AmedIntent"), undefined);
  }
});

test("⚠⚠ and UNCALIBRATED they retire the intent, like every other dimension", async () => {
  for (const [type, mode, want] of [["ellipse", "diameter", "CircleDimension"], ["polygon", "radius", "PolygonRadius"]] as const) {
    const out = await exportAnnotatedPdf(await blank(), [interp(type, mode)], { markupOutput: "annotations" });
    const a = (await annotsOf(out))[0];
    assert.equal(a.lookup(PDFName.of("Measure")), undefined);
    assert.equal(nameOf(a, "IT"), undefined, `an uncalibrated ${mode} still claims a dimension`);
    assert.equal(nameOf(a, "AmedIntent"), want, "and the measurement is not simply dropped");
  }
});

test("⚠⚠ an ANGLE is EXEMPT — a ratio of lengths needs no scale", async () => {
  for (const cal of [undefined, docCal(FOOT_QUARTER)]) {
    const out = await exportAnnotatedPdf(await blank(), [interp("polyline", "angle")], {
      markupOutput: "annotations", ...(cal ? { calibration: cal } : {}),
    });
    const a = (await annotsOf(out))[0];
    assert.equal(nameOf(a, "IT"), "PolyLineAngle", `an angle lost its intent (${cal ? "calibrated" : "uncalibrated"})`);
    assert.equal(nameOf(a, "AmedIntent"), undefined);
    assert.equal(a.lookup(PDFName.of("Measure")), undefined, "an angle needs no /Measure at any calibration");
  }
});

test("⚠ the two exemptions are stated ONCE, and both directions are checked", () => {
  // ⚠ A stale exemption covering nothing is a hole nobody is watching, so the
  // predicate is asserted directly rather than only through its callers.
  assert.equal(quantityNeedsScale({ type: "count" }), false, "a count needs no scale");
  assert.equal(quantityNeedsScale({ type: "polyline", measureAs: "angle" }), false, "nor an angle");
  for (const t of ["length", "lengthdim", "polylength", "area"])
    assert.equal(quantityNeedsScale({ type: t }), true, `${t} does`);
  assert.equal(quantityNeedsScale({ type: "ellipse", measureAs: "diameter" }), true, "a diameter does");
  assert.equal(quantityNeedsScale({ type: "polygon", measureAs: "radius" }), true, "a radius does");
  assert.equal(quantityNeedsScale({ type: "polygon" }), false, "a plain polygon is not a measurement at all");
  // ⚠ And the wider gate: a count is OUTSIDE the pairing, not inside it with a
  // dictionary it does not need.
  assert.equal(wantsMeasureDict({ type: "count" }), true, "Revu writes /Measure on a count");
  assert.equal(wantsMeasureDict({ type: "polyline", measureAs: "angle" }), false);
  assert.equal(wantsMeasureDict({ type: "rectangle" }), false);
});

test("⚠⚠ a cloud-styled AREA keeps its MEASUREMENT intent, not the cloud's", async () => {
  /**
   * ⚠⚠ **An annotation has ONE `/IT`, and the takeoff must win.** A cloud-styled
   * area carries `/PolygonDimension` from `geometryEntries` and would also match
   * the `/IT /PolygonCloud` writer; recording the border style instead would
   * trade a QUANTITY for a decoration — Revu would show a cloud where the
   * estimator drew an area, and the sheet would lose that number.
   *
   * ⚠ This exists because breaking the `!dict.IT` guard deliberately broke
   * NOTHING: the precedence was reasoned about in a comment and asserted
   * nowhere. The cloud and arrow intents each have a test that fails when they
   * are removed; this is the one that fails when they are applied too eagerly.
   */
  const out = await exportAnnotatedPdf(await blank(), [stub("area", { lineStyle: "cloud" })], {
    calibration: docCal(FOOT_QUARTER), markupOutput: "annotations",
  });
  const a = (await annotsOf(out))[0];
  assert.equal(nameOf(a, "IT"), "PolygonDimension",
    "the cloud style took the /IT — the area is no longer a measurement to Revu");
  // ⚠ And the cloud itself still survives, on the key that actually carries it.
  assert.ok(a.lookup(PDFName.of("BE")), "the border effect was lost along the way");
});

test("⚠ a cloud-styled POLYGON — no measurement — does get the cloud intent", async () => {
  // The other side of the precedence: with no takeoff identity to protect, the
  // cloud intent is what Revu needs to recognise its own tool.
  const out = await exportAnnotatedPdf(await blank(), [stub("polygon", { lineStyle: "cloud" })], {
    markupOutput: "annotations",
  });
  const a = (await annotsOf(out))[0];
  assert.equal(nameOf(a, "IT"), "PolygonCloud");
});
