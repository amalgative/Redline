import { test } from "node:test";
import assert from "node:assert/strict";
import { MIN_DESKEW_DEG, applyScanFilter, describeScan, runCameraScan } from "./pipeline.ts";
import { MAX_SKEW_DEG } from "../ocr/deskew.ts";
import type { Quad } from "./perspective.ts";
import type { Bitmap } from "../ocr/deskew.ts";

/**
 * §H5 Phase 1 — the capture pipeline.
 *
 * ⚠⚠ **The assertions here are about the REPORT as much as the pixels**, because
 * a step that silently skipped and a step that silently failed produce the same
 * image. `ScanReport` is the only thing that can tell them apart, and a dialog
 * built on the image alone would show a user an uncorrected photograph with no
 * hint that their four corners were unusable.
 */

/** A page-like bitmap: light, with dark ruled lines at a known angle. */
function ruled(w: number, h: number, deg: number): Bitmap {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  const rad = (deg * Math.PI) / 180;
  for (let i = 0; i < w * h; i++) data[i * 4 + 3] = 255;
  /* Draw horizontal-ish rules every 8 px, rotated by `deg`. */
  for (let x = 0; x < w; x++) {
    for (let k = -h; k < h * 2; k += 8) {
      const y = Math.round(k + Math.tan(rad) * x);
      if (y < 0 || y >= h) continue;
      const o = (y * w + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = 0;
    }
  }
  return { data, width: w, height: h };
}

const flat = (w: number, h: number): Bitmap => {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i++) data[i * 4 + 3] = 255;
  return { data, width: w, height: h };
};

const rectQuad = (x0: number, y0: number, x1: number, y1: number): Quad => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

/* ── perspective ──────────────────────────────────────────────────────────── */

test("⚠ a moved quad is rectified, and the report carries the new size", () => {
  const frame = ruled(80, 60, 0);
  const quad: Quad = [
    { x: 6, y: 4 },
    { x: 70, y: 10 },
    { x: 66, y: 52 },
    { x: 10, y: 48 },
  ];
  const { image, report } = runCameraScan(frame, quad, { perspective: true });
  assert.ok(report.perspective?.applied, "it rectified");
  assert.equal(image.width, report.perspective!.width);
  assert.equal(image.height, report.perspective!.height);
  assert.notEqual(image.width, frame.width, "…to the quad's own size, not the frame's");
});

/**
 * ⚠⚠ **THE UNTOUCHED CASE IS THE COMMON ONE.** The dialog seeds its handles at
 * the frame's own corners, so a user who does not drag anything gets a full
 * projective resample that interpolates every pixel to reproduce the frame it
 * started from — softer, slower, identical in intent.
 */
test("⚠⚠ handles at the frame's corners are SKIPPED, and the report says why", () => {
  const frame = ruled(64, 48, 0);
  const { image, report } = runCameraScan(frame, rectQuad(0, 0, 63, 47), { perspective: true });
  assert.equal(report.perspective?.applied, false);
  assert.match(report.perspective!.reason!, /nothing to correct/);
  assert.equal(image, frame, "the very same bitmap — not a copy of it");
});

/**
 * ⚠⚠⚠ **A DEGENERATE QUAD DEGRADES, IT DOES NOT FAIL THE RUN.** Three handles
 * dragged into a line takes two seconds with a mouse. The right answer is the
 * user's photograph, uncorrected, plus a sentence telling them what to fix —
 * not an error dialog that loses the capture.
 */
test("⚠⚠⚠ a degenerate quad passes the photograph through and NAMES the problem", () => {
  const frame = ruled(64, 48, 0);
  const collinear: Quad = [
    { x: 0, y: 0 },
    { x: 10, y: 10 },
    { x: 20, y: 20 },
    { x: 4, y: 30 },
  ];
  const { image, report } = runCameraScan(frame, collinear, { perspective: true });
  assert.equal(report.perspective?.applied, false);
  assert.match(report.perspective!.reason!, /in a line/);
  assert.equal(image, frame, "the capture survives");
  /* ⚠ The control: a real quad on the same frame DOES apply, so the refusal is
     about those corners and not about everything. */
  assert.equal(runCameraScan(frame, rectQuad(4, 4, 50, 40), { perspective: true }).report.perspective?.applied, true);
});

test("⚠ no quad means no perspective section at all — absent is not 'skipped'", () => {
  const { report } = runCameraScan(ruled(32, 32, 0), null, { perspective: true });
  assert.equal(report.perspective, null);
});

/* ── deskew ───────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **A rotation below the measurement's own resolution is not worth a
 * resample.** `deskew.ts` measures in 0.1° steps, so anything under that is
 * noise — and rotating by it costs every pixel an interpolation for no visible
 * change.
 */
test("⚠⚠ a page with no skew is not rotated, and the report says 'already straight'", () => {
  const { image, report } = runCameraScan(flat(64, 64), null, { deskew: true });
  assert.equal(report.deskew?.applied, false);
  assert.ok(Math.abs(report.deskew!.degrees) < MIN_DESKEW_DEG, `measured ${report.deskew!.degrees}°`);
  assert.match(report.deskew!.reason!, /already straight/);
  assert.equal(image.width, 64, "and it is the same image");
});

/**
 * ⚠ The control on the one above: a page that IS skewed gets rotated. Without
 * this, a deskew that never fired would satisfy the "already straight" test on
 * every input.
 */
test("⚠ a genuinely skewed page IS straightened", () => {
  const { report } = runCameraScan(ruled(120, 120, 5), null, { deskew: true });
  assert.equal(report.deskew?.applied, true, `measured ${report.deskew?.degrees}°`);
  assert.ok(Math.abs(report.deskew!.degrees - 5) < 0.5, `measured ${report.deskew!.degrees}°, expected ~5`);
});

/**
 * ⚠⚠⚠ **A READING AT THE ±15° LIMIT IS THE RANGE'S EDGE, NOT A MEASUREMENT.**
 * §H4a's search is bounded, so 15° means *"at least 15, possibly far more"*.
 * Rotating a genuinely-17° page by 15 leaves it crooked and reports success.
 *
 * ⚠⚠ A `> MAX_SKEW_DEG` test stood in the pipeline and was DEAD CODE — a bounded
 * search cannot exceed its own bound. `>=` is the reachable form, and this is
 * the input that reaches it: measured, a true 16° saturates at exactly 15.
 */
test("⚠⚠⚠ a SATURATED skew reading is refused, not applied", () => {
  const { image, report } = runCameraScan(ruled(120, 120, 16), null, { deskew: true });
  assert.equal(report.deskew?.degrees, MAX_SKEW_DEG, "a true 16° saturates at the limit");
  assert.equal(report.deskew?.applied, false, "nothing was rotated");
  assert.match(report.deskew!.reason!, /may be larger/, "…and it says the real angle is unknown");
  assert.equal(image.width, 120);
});

/**
 * ## ⛔⛔ THE BLIND SPOT, RECORDED SO IT CANNOT BE FORGOTTEN
 *
 * **Beyond about 18° the measurement does not saturate — it returns a small,
 * confident, WRONG number.** A page tilted 25° measures −0.2°, and this pipeline
 * calls it "already straight". There is no value-based test that can catch it,
 * so none is pretended; this test PINS the behaviour instead, so that a future
 * change to §H4a's range shows up here as a failure rather than as a silent
 * improvement nobody noticed.
 *
 * ▶ What actually protects the user is the PERSPECTIVE step: corners dragged
 * onto the sheet produce an upright image whatever the phone was doing, leaving
 * deskew a residual correction inside the range where it is accurate. **Deskew
 * is a refinement here, never the primary straightener.**
 */
test("⛔⛔ PINNED: past ~18° the skew measurement is wrong with no warning", () => {
  const badly = runCameraScan(ruled(120, 120, 25), null, { deskew: true });
  const measured = badly.report.deskew!.degrees;
  assert.ok(
    Math.abs(measured) < 5,
    `a 25° page measured ${measured}° — if this now reports something near 25, §H4a's range grew ` +
      `and this pipeline's header table and its perspective-first argument both need re-reading`,
  );
  /* ⚠ And the consequence, stated: it is NOT flagged. */
  assert.notEqual(badly.report.deskew!.applied && Math.abs(measured) > 15, true);

  /* ⚠ The control that the fixture really is skewed — otherwise this test would
     pass against a blank image and prove nothing at all. */
  const gentle = runCameraScan(ruled(120, 120, 5), null, { deskew: true });
  assert.ok(Math.abs(gentle.report.deskew!.degrees - 5) < 0.5, "the same fixture generator measures 5° correctly");
});

test("⚠ deskew is OFF unless asked for", () => {
  const { report } = runCameraScan(ruled(64, 64, 3), null, {});
  assert.equal(report.deskew, null);
});

/* ── despeckle ────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **OFF BY DEFAULT, and that is a product decision rather than a
 * conservative default.** `removeSpeckles` erases small dark components. On a
 * scan those are sensor grain; on a photographed drawing they are dimension
 * ticks, hatch dots and decimal points — and on a capture already below 150 DPI
 * a decimal point IS a single dark pixel.
 */
test("⚠⚠ despeckle does not run unless it is asked for", () => {
  const { report } = runCameraScan(ruled(48, 48, 0), null, { deskew: true });
  assert.equal(report.despeckle, null, "not requested, not run, not reported");

  const asked = runCameraScan(ruled(48, 48, 0), null, { despeckle: true });
  assert.equal(asked.report.despeckle?.applied, true);
  assert.equal(typeof asked.report.despeckle!.removed, "number");
});

/* ── the order, which is geometric ────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **RECTIFY BEFORE MEASURING SKEW, ALWAYS.** Deskew measures a dominant
 * line angle; on a frame that still carries perspective there IS no single
 * dominant angle — the top and bottom of the sheet converge — so measuring first
 * gives a confident answer to the wrong question.
 *
 * ▶ Asserted through the report: the size deskew ran against is the RECTIFIED
 * size, which is only true if it ran second.
 */
test("⚠⚠⚠ deskew runs on the RECTIFIED pixels, not on the raw frame", () => {
  const frame = ruled(100, 80, 0);
  const quad: Quad = [
    { x: 5, y: 3 },
    { x: 88, y: 9 },
    { x: 84, y: 70 },
    { x: 9, y: 66 },
  ];
  const { image, report } = runCameraScan(frame, quad, { perspective: true, deskew: true });
  assert.ok(report.perspective?.applied);
  assert.ok(report.deskew, "deskew ran");
  /* The output is the rectified size (possibly rotated, which `rotateBilinear`
     keeps at the same dimensions) — never the raw frame's. */
  assert.equal(image.width, report.perspective!.width);
  assert.equal(image.height, report.perspective!.height);
  assert.notEqual(image.width, frame.width);
});

/* ── the summary ──────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **A SKIPPED STEP MUST APPEAR IN THE SUMMARY.** A line listing only what
 * happened makes a REFUSED perspective correction and an UNREQUESTED one look
 * identical — and the first is something the user fixes by moving a handle.
 */
test("⚠⚠ the summary names what was skipped, not only what ran", () => {
  const frame = ruled(64, 48, 0);
  const collinear: Quad = [
    { x: 0, y: 0 },
    { x: 10, y: 10 },
    { x: 20, y: 20 },
    { x: 4, y: 30 },
  ];
  const refused = describeScan(runCameraScan(frame, collinear, { perspective: true }).report);
  assert.match(refused, /Not rectified/, refused);
  assert.match(refused, /in a line/, "…and says what to do about it");

  const applied = describeScan(runCameraScan(frame, rectQuad(4, 4, 50, 40), { perspective: true }).report);
  assert.match(applied, /Rectified to \d+×\d+/, applied);

  /* ⚠ The control: the two must not describe identically — otherwise the
     matcher above is reading a sentence that never changes. */
  assert.notEqual(refused, applied);

  assert.equal(describeScan({ perspective: null, deskew: null, despeckle: null }), "Captured as photographed.");
});

test("applyScanFilter and runCameraScan filter modes", () => {
  // Gray shaded paper with bright red markup stroke
  const w = 16;
  const h = 16;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const isRed = i >= 16 && i < 32;
    data[i * 4] = isRed ? 220 : 185;
    data[i * 4 + 1] = isRed ? 30 : 185;
    data[i * 4 + 2] = isRed ? 30 : 185;
    data[i * 4 + 3] = 255;
  }
  const bmp: Bitmap = { width: w, height: h, data };

  // Original default is a zero-cost pass-through
  assert.equal(applyScanFilter(bmp, "original", 0, 0), bmp);

  const gray = applyScanFilter(bmp, "grayscale");
  assert.equal(gray.data[0], gray.data[1]);
  assert.equal(gray.data[1], gray.data[2]);

  const bw = applyScanFilter(bmp, "bw");
  for (let i = 0; i < w * h; i++) {
    const v = bw.data[i * 4]!;
    assert.ok(v === 0 || v === 255);
  }

  const enh = runCameraScan(bmp, null, { filter: "enhance", brightness: 10, contrast: 10 });
  assert.equal(enh.report.filter?.mode, "enhance");
  assert.equal(enh.report.filter?.applied, true);
  assert.match(describeScan(enh.report), /Filter: enhance/);
  // Red channel remains dominant on the markup row
  assert.ok(enh.image.data[16 * 4]! > enh.image.data[16 * 4 + 1]! + 80);
});
