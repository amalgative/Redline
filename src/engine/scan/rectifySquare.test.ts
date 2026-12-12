import { test } from "node:test";
import assert from "node:assert/strict";
import { applyH, solveHomography, suggestSize, warpQuad, type Point, type Quad } from "./perspective.ts";
import { calculateSkewAngle, type Bitmap } from "../ocr/deskew.ts";

/**
 * §H5.4's gate, **the half that can be measured without paper**.
 *
 * ## ⛔⛔ THIS IS NOT §H5.4's GATE, AND MUST NOT BE RECORDED AS IT
 *
 * The gate reads: *"photograph an actual printed drawing at an angle;
 * perspective correction + deskew produce a page whose border is square within
 * 0.5°, and OCR of that page returns the sheet number."* Two halves of that are
 * beyond anything in this repo:
 *
 * - **A real camera on real paper.** Lens distortion, rolling shutter, uneven
 *   lighting, a sheet that is not perfectly flat, and a hand that moves. A
 *   drawn quadrilateral has none of those, and the ways they break a correction
 *   are exactly the ways nobody predicts.
 * - **OCR.** Tesseract runs through the sidecar, which the browser preview and
 *   `node --test` both lack — the same reason §H4's OCR gate is owner-only.
 *
 * ▶ **What IS measured here is the 0.5° claim itself**, which nothing else in
 * this repo checks: given a sheet seen as a quadrilateral, does the chain
 * produce a border that is square, and by how much. If this fails, the gate
 * would fail too and the camera is not the reason.
 *
 * ## ⚠⚠⚠ THE DISTORTION IS DRAWN, NOT WARPED — OR THIS WOULD PROVE NOTHING
 *
 * Distorting a rectangle with `warpQuad` and then rectifying it with `warpQuad`
 * is the code agreeing with itself, which is the trap `perspective.test.ts`'s
 * header is entirely about.
 *
 * ▶ So the "photograph" is **drawn directly**: four corners chosen, and the
 * sheet's border stroked as four STRAIGHT LINES between them, by stamping
 * discs along each edge. That is faithful rather than approximate — a
 * projective image of a rectangle is a quadrilateral with straight edges, which
 * is the one property of a photographed sheet the correction depends on — and
 * the drawing routine shares no line of code with the homography.
 *
 * ## ⚠⚠ AND THE MEASUREMENT IS TAKEN FROM THE PIXELS
 *
 * The output's edge angles are found by scanning for the border and fitting a
 * line by least squares, not by asking the homography where it put anything.
 * `calculateSkewAngle` — §H4a's Hough, written for OCR and sharing nothing with
 * either — is run beside it as a second opinion.
 */

const WHITE = 255;
const DARK = 20;

/** Stamp a filled disc, clipped to the image. */
function disc(img: Bitmap, cx: number, cy: number, r: number): void {
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(img.width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(img.height - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      const o = (y * img.width + x) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = DARK;
    }
  }
}

/**
 * A "photograph": a white frame with the sheet's border drawn as four straight
 * lines between `corners`.
 *
 * ⚠ Stamped along each edge in sub-pixel steps rather than by a line algorithm,
 * so the stroke is connected at every angle — a gap in the border would make the
 * edge-finder below skip a column and bias the fit.
 */
function photographOfSheet(w: number, h: number, corners: Quad, stroke = 2.5): Bitmap {
  const data = new Uint8ClampedArray(w * h * 4).fill(WHITE);
  for (let i = 0; i < w * h; i++) data[i * 4 + 3] = 255;
  const img: Bitmap = { data, width: w, height: h };
  for (let i = 0; i < 4; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % 4]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.ceil(len * 3);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      disc(img, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, stroke);
    }
  }
  return img;
}

const isDark = (img: Bitmap, x: number, y: number): boolean => img.data[(y * img.width + x) * 4]! < 128;

/**
 * The angle of the image's TOP border, in degrees, measured from the pixels.
 *
 * For each column, the topmost dark pixel — which is the top border everywhere,
 * because that border spans the full width — then a least-squares fit.
 *
 * ⚠ The outer 20% of columns are skipped: the corners are where the two strokes
 * overlap, and their extra thickness pulls the fit toward whatever the SIDE
 * borders are doing.
 */
function topEdgeAngleDeg(img: Bitmap): number | null {
  const xs: number[] = [];
  const ys: number[] = [];
  const from = Math.floor(img.width * 0.2);
  const to = Math.ceil(img.width * 0.8);
  for (let x = from; x < to; x++) {
    for (let y = 0; y < img.height; y++) {
      if (isDark(img, x, y)) {
        xs.push(x);
        ys.push(y);
        break;
      }
    }
  }
  if (xs.length < 8) return null;
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) ** 2;
  }
  if (den === 0) return null;
  return (Math.atan(num / den) * 180) / Math.PI;
}

/** The same for the LEFT border, as an angle from vertical. */
function leftEdgeAngleDeg(img: Bitmap): number | null {
  const xs: number[] = [];
  const ys: number[] = [];
  const from = Math.floor(img.height * 0.2);
  const to = Math.ceil(img.height * 0.8);
  for (let y = from; y < to; y++) {
    for (let x = 0; x < img.width; x++) {
      if (isDark(img, x, y)) {
        xs.push(x);
        ys.push(y);
        break;
      }
    }
  }
  if (ys.length < 8) return null;
  const n = ys.length;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (ys[i]! - my) * (xs[i]! - mx);
    den += (ys[i]! - my) ** 2;
  }
  if (den === 0) return null;
  return (Math.atan(num / den) * 180) / Math.PI;
}

/** §H5.4's figure. */
const SQUARE_WITHIN_DEG = 0.5;

/* ── the measurement itself is checked first ──────────────────────────────── */

/**
 * ⚠⚠ **A CONTROL ON THE INSTRUMENT, BEFORE IT IS TRUSTED.** An edge-finder that
 * returned 0 for everything would report every correction as perfect. Fed a
 * border drawn at a KNOWN angle, it must report that angle.
 */
test("⚠⚠ the edge-finder measures a known angle — a fitter that always says 0 is useless", () => {
  for (const deg of [0, 1, 3, -2.5]) {
    const rad = (deg * Math.PI) / 180;
    const w = 400;
    const h = 300;
    /* A parallelogram tilted by `deg`, so the top border really is at that angle. */
    const dy = Math.tan(rad) * w * 0.8;
    const q: Quad = [
      { x: 40, y: 60 },
      { x: 40 + w * 0.8, y: 60 + dy },
      { x: 40 + w * 0.8, y: 220 + dy },
      { x: 40, y: 220 },
    ];
    const measured = topEdgeAngleDeg(photographOfSheet(w, h, q));
    assert.ok(measured !== null, `${deg}°: nothing found`);
    assert.ok(Math.abs(measured! - deg) < 0.2, `drew ${deg}°, measured ${measured!.toFixed(2)}°`);
  }
});

/* ── ⚠⚠⚠ the claim ───────────────────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **§H5.4's 0.5°, MEASURED.** A sheet seen at a steep angle — the near edge
 * nearly twice the far edge, which is what a hand-held shot of a drawing on a
 * table looks like — rectified with its own four corners, and the output's
 * borders read off the pixels.
 */
test("⚠⚠⚠ a sheet photographed at an angle rectifies SQUARE within 0.5°", () => {
  /* A strong perspective: the top edge is 300 px, the bottom 520. */
  const corners: Quad = [
    { x: 210, y: 70 },
    { x: 510, y: 110 },
    { x: 600, y: 430 },
    { x: 80, y: 380 },
  ];
  const photo = photographOfSheet(900, 520, corners);

  /* ⚠ The control on the INPUT: it really is distorted. A test that rectified an
     already-square sheet would pass with the correction disabled. */
  const before = topEdgeAngleDeg(photo);
  assert.ok(before !== null && Math.abs(before) > 3, `the input is barely skewed (${before?.toFixed(2)}°)`);

  const out = warpQuad(photo, corners);
  assert.ok(out, "a real quad must rectify");

  const top = topEdgeAngleDeg(out!);
  const left = leftEdgeAngleDeg(out!);
  assert.ok(top !== null && left !== null, "the borders must be findable in the output");
  assert.ok(
    Math.abs(top!) <= SQUARE_WITHIN_DEG,
    `§H5.4 asks for ${SQUARE_WITHIN_DEG}°; the top border came back at ${top!.toFixed(3)}°`,
  );
  assert.ok(
    Math.abs(left!) <= SQUARE_WITHIN_DEG,
    `…and the left border at ${left!.toFixed(3)}°`,
  );

  /**
   * ⚠⚠ **A SECOND INSTRUMENT, SHARING NO CODE WITH THE FIRST.** §H4a's Hough
   * transform was written for OCR and knows nothing about borders or
   * least-squares fits. Two readings that disagree would mean the fitter is
   * measuring something other than the sheet.
   */
  const hough = calculateSkewAngle(out!);
  assert.ok(
    Math.abs(hough) <= SQUARE_WITHIN_DEG,
    `§H4a's own skew detector reads ${hough.toFixed(2)}° on the rectified page`,
  );
});

/**
 * ⚠⚠⚠ **THE CONTROL THAT MAKES THE ABOVE MEAN ANYTHING.** Rectifying with the
 * WRONG corners — the frame's own, which is what an untouched dialog would do —
 * must leave the border visibly skewed. Without this, a `warpQuad` that returned
 * its input unchanged would pass every assertion above on a sheet that happened
 * to be photographed straight.
 */
test("⚠⚠⚠ …and rectifying with the WRONG corners does NOT come back square", () => {
  const corners: Quad = [
    { x: 210, y: 70 },
    { x: 510, y: 110 },
    { x: 600, y: 430 },
    { x: 80, y: 380 },
  ];
  const photo = photographOfSheet(900, 520, corners);
  const frameCorners: Quad = [
    { x: 0, y: 0 },
    { x: 899, y: 0 },
    { x: 899, y: 519 },
    { x: 0, y: 519 },
  ];
  const out = warpQuad(photo, frameCorners, { width: 900, height: 520 });
  assert.ok(out);
  const top = topEdgeAngleDeg(out!);
  assert.ok(top !== null);
  assert.ok(
    Math.abs(top!) > SQUARE_WITHIN_DEG,
    `the uncorrected border reads ${top!.toFixed(3)}° — if this is inside 0.5° the test above proves nothing`,
  );
});

/* ── ⚠⚠⚠ what §H5.4's 0.5° COSTS THE USER ────────────────────────────────── */

/**
 * ## ⚠⚠⚠ THE 0.000° ABOVE IS GEOMETRY, NOT REALISM — AND THIS IS THE USEFUL HALF
 *
 * Everything above warps with the SAME corners the sheet was drawn at, so the
 * border lands exactly on the output's edge and the residual is exactly zero. A
 * real user drags four handles by eye. **The question that decides whether
 * §H5.4's gate is reachable at all is how much a misplaced handle costs.**
 *
 * ⚠⚠ **MEASURED ANALYTICALLY, AND THE PIXEL METHOD ABOVE CANNOT ANSWER IT.**
 * The first attempt perturbed the corners and re-measured with
 * `topEdgeAngleDeg`, which reported **8.6° at ±3 px** — implausible, since 3 px
 * across a 300 px sheet is about 0.4°. The finder was the problem, not the
 * warp: a perturbed quad crops just inside or outside the drawn border, so the
 * topmost dark pixel in a column becomes a SIDE border or nothing at all. ▶ An
 * instrument validated on one input is not validated on a neighbouring one.
 *
 * So the sensitivity is computed instead: build the homography the PERTURBED
 * corners give, map the TRUE corners through it, and read the top edge's angle.
 * ⚠ Using the homography here is legitimate where the pixel method was needed
 * above — the question is now about the map's BEHAVIOUR under input error, not
 * about whether the map is right, and that was settled by the pixel tests.
 */
test("⚠⚠⚠ the handle-placement budget is 0.33% of the sheet's width — and it SCALES", () => {
  /* A deterministic jitter, so a failure is reproducible. */
  let seed = 11;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed / 0x7fffffff) * 2 - 1;
  };
  const worstFor = (truth: Quad, err: number): number => {
    let worst = 0;
    for (let t = 0; t < 300; t++) {
      const c = truth.map((p) => ({ x: p.x + rnd() * err, y: p.y + rnd() * err })) as unknown as Quad;
      const size = suggestSize(c);
      const rect: Quad = [
        { x: 0, y: 0 },
        { x: size.width - 1, y: 0 },
        { x: size.width - 1, y: size.height - 1 },
        { x: 0, y: size.height - 1 },
      ];
      const h = solveHomography(c, rect);
      if (h === null) continue;
      const mapped = truth.map((p) => applyH(h, p));
      if (mapped.some((p) => p === null)) continue;
      const [a, b] = mapped as [Point, Point];
      worst = Math.max(worst, Math.abs((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI));
    }
    return worst;
  };

  /**
   * ⚠⚠ **THE BUDGET IS A RATIO, NOT A PIXEL COUNT**, and that is what makes it
   * actionable: it scales exactly with how much of the frame the sheet fills.
   * Measured at four sizes, the largest error still inside 0.5° is a constant
   * **0.33% of the sheet's width** — so a sheet filling a 3840 px frame allows
   * about ±12 frame pixels per handle, and one filling a quarter of it allows
   * three.
   *
   * ▶ **Both of §H5's findings therefore point the same way: FILL THE FRAME.**
   * A small sheet in a big frame is simultaneously too coarse to OCR and too
   * tight to place handles on.
   */
  const ratios: number[] = [];
  for (const k of [1, 2, 4, 8]) {
    const truth: Quad = [
      { x: 210 * k, y: 70 * k },
      { x: 510 * k, y: 110 * k },
      { x: 600 * k, y: 430 * k },
      { x: 80 * k, y: 380 * k },
    ];
    const widthPx = Math.hypot(truth[1].x - truth[0].x, truth[1].y - truth[0].y);
    let budget = 0;
    for (const e of [0.5, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48]) {
      if (worstFor(truth, e) <= SQUARE_WITHIN_DEG) budget = e;
    }
    assert.ok(budget > 0, `a ${Math.round(widthPx)} px sheet has no usable budget at all`);
    ratios.push(budget / widthPx);
  }
  /* ⚠ The claim is that the RATIO is constant — four sizes, one number. */
  const spread = Math.max(...ratios) - Math.min(...ratios);
  assert.ok(spread < 0.0005, `the budget does not scale — ratios ${ratios.map((r) => r.toFixed(4)).join(", ")}`);
  assert.ok(
    ratios[0]! > 0.002 && ratios[0]! < 0.005,
    `the budget is ${(ratios[0]! * 100).toFixed(2)}% of the sheet width — the recorded figure is 0.33%`,
  );

  /* ⚠ And the control: a LARGE error really does blow the budget, so the search
     above is finding a boundary rather than saturating. */
  const big: Quad = [
    { x: 210, y: 70 },
    { x: 510, y: 110 },
    { x: 600, y: 430 },
    { x: 80, y: 380 },
  ];
  assert.ok(worstFor(big, 20) > SQUARE_WITHIN_DEG, "a 20 px handle error must NOT be inside 0.5°");
});

/**
 * ⚠ Across a range of angles, not one. A single quad can flatter a correction
 * that is right for that shape and wrong in general.
 */
test("⚠ it holds across a sweep of viewing angles, not one lucky quad", () => {
  const worst: { skewIn: number; out: number }[] = [];
  for (const lean of [20, 45, 70, 95, 120]) {
    const corners: Quad = [
      { x: 150 + lean, y: 60 },
      { x: 620, y: 60 + lean / 2 },
      { x: 620 - lean, y: 440 },
      { x: 150, y: 440 - lean / 2 },
    ];
    const photo = photographOfSheet(800, 500, corners);
    const skewIn = topEdgeAngleDeg(photo);
    const out = warpQuad(photo, corners);
    assert.ok(out, `lean ${lean}: did not rectify`);
    const top = topEdgeAngleDeg(out!);
    assert.ok(top !== null, `lean ${lean}: no border found in the output`);
    worst.push({ skewIn: skewIn ?? 0, out: top! });
    assert.ok(
      Math.abs(top!) <= SQUARE_WITHIN_DEG,
      `lean ${lean}: in at ${skewIn?.toFixed(2)}°, out at ${top!.toFixed(3)}°`,
    );
  }
  /* ⚠ The control on the sweep: the inputs really did vary. A sweep whose
     members are all the same shape is one case run five times. */
  const spread = Math.max(...worst.map((w) => w.skewIn)) - Math.min(...worst.map((w) => w.skewIn));
  assert.ok(spread > 5, `the sweep barely varied (${spread.toFixed(1)}° of input skew across it)`);
});
