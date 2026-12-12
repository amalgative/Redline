import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyH,
  isNearlyIdentity,
  orderCorners,
  solveHomography,
  suggestSize,
  warpQuad,
  type Point,
  type Quad,
} from "./perspective.ts";
import type { Bitmap } from "../ocr/deskew.ts";

/**
 * §H5 Phase 1 — perspective correction.
 *
 * ## ⚠⚠⚠ THE THING THIS FILE TRIES HARDEST NOT TO BE
 *
 * A test that warps an image with this module's homography and checks the result
 * against an expectation computed with **the same homography** proves that the
 * code agrees with itself. `CLAUDE.md`: *every defect in this project was found
 * by a DIFFERENT INSTRUMENT DISAGREEING.*
 *
 * ▶ So the expectations here come from somewhere else:
 *
 * - **Algebra.** A homography's DEFINITION is that it carries each source corner
 *   onto its destination corner; asserting that is checking the solve against
 *   what a homography is, not against how this one is computed.
 * - **A projective map takes lines to lines.** Three collinear points must stay
 *   collinear. That property is independent of any implementation.
 * - **Array slicing.** An axis-aligned quad is a CROP, and a crop can be computed
 *   with two nested loops and no linear algebra at all. Likewise a quad wound
 *   from a different corner is a ROTATION. **Those two are the strongest tests
 *   here**, because the answer is arrived at by a method with nothing in common
 *   with the code under test.
 *
 * ⚠ And a control on the comparison itself: it is shown to FAIL against a
 * deliberately wrong crop, because a pixel comparison that cannot fail passes
 * every implementation including a broken one.
 */

/* ── fixtures ─────────────────────────────────────────────────────────────── */

/** A bitmap whose every pixel is a function of its own position, so a
 *  misplacement of ONE pixel is visible. ⚠ A flat colour would survive any warp. */
function ramp(w: number, h: number): Bitmap {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      data[o] = (x * 17) % 256;
      data[o + 1] = (y * 29) % 256;
      data[o + 2] = (x * 7 + y * 13) % 256;
      data[o + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

const px = (b: Bitmap, x: number, y: number): [number, number, number, number] => {
  const o = (y * b.width + x) * 4;
  return [b.data[o]!, b.data[o + 1]!, b.data[o + 2]!, b.data[o + 3]!];
};

const rectQuad = (x0: number, y0: number, x1: number, y1: number): Quad => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

/* ── the solve, checked against what a homography IS ──────────────────────── */

/**
 * ⚠⚠⚠ **THE DEFINING PROPERTY, and it is not a restatement of the code.** A
 * homography from `src` to `dst` is exactly the map carrying each source corner
 * onto its destination corner. Checking that is checking the solve against the
 * definition; the elimination could be replaced wholesale and this would still
 * be the right assertion.
 */
test("⚠⚠⚠ the solved homography carries every source corner onto its destination", () => {
  const src = rectQuad(0, 0, 99, 99);
  /* A genuinely projective destination — no two edges parallel, so this is not
     secretly an affine map. */
  const dst: Quad = [
    { x: 11, y: 7 },
    { x: 180, y: 41 },
    { x: 143, y: 205 },
    { x: 30, y: 160 },
  ];
  const h = solveHomography(src, dst);
  assert.ok(h, "a convex quad must solve");
  for (let i = 0; i < 4; i++) {
    const got = applyH(h!, src[i]!);
    assert.ok(got, `corner ${i} landed on the horizon`);
    assert.ok(near(got!.x, dst[i]!.x, 1e-6), `corner ${i} x: ${got!.x} vs ${dst[i]!.x}`);
    assert.ok(near(got!.y, dst[i]!.y, 1e-6), `corner ${i} y: ${got!.y} vs ${dst[i]!.y}`);
  }

  /* ⚠ The control: the assertion CAN fail. A map that did not move the corners
     would satisfy nothing above, and this proves the comparison is live. */
  const wrong = applyH(h!, { x: 50, y: 50 });
  assert.ok(wrong && !near(wrong.x, 50, 1) && !near(wrong.y, 50, 1), "the map is not the identity");
});

/**
 * ⚠⚠ **A PROJECTIVE MAP TAKES LINES TO LINES.** Independent of any solve: if
 * three source points are collinear, their images are. This catches a whole
 * class of "nearly right" matrices that satisfy the four corners and bend
 * everything between them.
 */
test("⚠⚠ three collinear points stay collinear through the map", () => {
  const h = solveHomography(rectQuad(0, 0, 99, 99), [
    { x: 11, y: 7 },
    { x: 180, y: 41 },
    { x: 143, y: 205 },
    { x: 30, y: 160 },
  ]);
  assert.ok(h);
  /* A line through the source that is neither an edge nor a diagonal. */
  const on = [10, 40, 70].map((t) => applyH(h!, { x: t, y: 0.37 * t + 12 })!);
  assert.ok(on.every(Boolean));
  const [a, b, c] = on as [Point, Point, Point];
  const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  /* ⚠ Scaled by the segment length: an absolute epsilon on a cross product of
     coordinates in the hundreds means nothing. */
  const scale = Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - a.x, c.y - a.y);
  assert.ok(Math.abs(cross) / scale < 1e-9, `bowed: |cross|/scale = ${Math.abs(cross) / scale}`);
});

/**
 * ⚠⚠⚠ **THE PIVOTING CASE, AND IT IS THE DEFAULT INPUT — NOT AN EDGE CASE.**
 * An axis-aligned quad starts with `x = 0`, which puts a zero in the first pivot
 * position. Naive Gaussian elimination divides by it and every coefficient
 * becomes `NaN`, which then propagates silently through `warpQuad` into a fully
 * transparent image. `ScanDialog` seeds its handles at the frame's own corners,
 * so this is what the user's untouched starting state produces.
 */
test("⚠⚠⚠ an AXIS-ALIGNED quad solves — the first pivot is zero and must be swapped", () => {
  const h = solveHomography(rectQuad(0, 0, 10, 10), rectQuad(0, 0, 20, 20));
  assert.ok(h, "an axis-aligned quad must not be singular");
  assert.ok(h!.every(Number.isFinite), `NaN in the solve: ${JSON.stringify(h)}`);
  /* Independently known: a pure 2× scale about the origin is a diagonal. */
  assert.ok(near(h![0], 2), `h11 = ${h![0]}, expected 2`);
  assert.ok(near(h![4], 2), `h22 = ${h![4]}, expected 2`);
  for (const i of [1, 2, 3, 5, 6, 7]) assert.ok(near(h![i]!, 0), `h[${i}] = ${h![i]}, expected 0`);
});

test("⚠ src === dst gives the identity", () => {
  const q = rectQuad(0, 0, 40, 25);
  const h = solveHomography(q, q);
  assert.ok(h);
  assert.deepEqual(
    h!.map((v) => Math.round(v * 1e6) / 1e6),
    [1, 0, 0, 0, 1, 0, 0, 0, 1],
  );
});

/**
 * ⚠⚠ **A DEGENERATE QUAD IS REFUSED, NOT APPROXIMATED.** A least-squares "best
 * effort" here is a page of garbage handed back as a scan, and nothing
 * downstream could tell it from a badly taken photograph.
 */
test("⚠⚠ a degenerate quad is refused rather than approximated", () => {
  const dst = rectQuad(0, 0, 10, 10);
  const collinear: Quad = [
    { x: 0, y: 0 },
    { x: 5, y: 5 },
    { x: 10, y: 10 },
    { x: 3, y: 9 },
  ];
  assert.equal(solveHomography(collinear, dst), null, "three collinear corners are singular");

  const repeated: Quad = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  assert.equal(solveHomography(repeated, dst), null, "a repeated corner is singular");

  const flat: Quad = [
    { x: 0, y: 5 },
    { x: 10, y: 5 },
    { x: 10, y: 5 },
    { x: 0, y: 5 },
  ];
  assert.equal(solveHomography(flat, dst), null, "a zero-area quad is singular");
});

/* ── the warp, checked against ARRAY SLICING ──────────────────────────────── */

/**
 * ⚠⚠⚠ **THE STRONGEST TEST HERE: A CROP COMPUTED WITHOUT ANY LINEAR ALGEBRA.**
 * An axis-aligned quad is a crop, and the expectation is two nested loops over
 * the source array — a method with nothing in common with the code under test.
 * The corners land on integer coordinates, so bilinear sampling returns the
 * source pixel exactly and the comparison is EQUALITY, not a tolerance.
 */
test("⚠⚠⚠ an axis-aligned quad is a CROP, byte for byte", () => {
  const src = ramp(24, 16);
  const [x0, y0, x1, y1] = [5, 3, 14, 11];
  const out = warpQuad(src, rectQuad(x0, y0, x1, y1), { width: x1 - x0 + 1, height: y1 - y0 + 1 });
  assert.ok(out);
  assert.equal(out!.width, 10);
  assert.equal(out!.height, 9);

  for (let v = 0; v < out!.height; v++) {
    for (let u = 0; u < out!.width; u++) {
      assert.deepEqual(px(out!, u, v), px(src, x0 + u, y0 + v), `pixel (${u},${v})`);
    }
  }

  /* ⚠⚠ THE CONTROL: this comparison must be able to FAIL. Offset by one and it
     does — without this, a warp that returned the wrong crop would pass, and so
     would one that returned a flat colour if the source were flat. */
  let differs = false;
  for (let v = 0; v < out!.height && !differs; v++) {
    for (let u = 0; u < out!.width; u++) {
      const a = px(out!, u, v);
      const b = px(src, x0 + u + 1, y0 + v);
      if (a.some((c, i) => c !== b[i])) {
        differs = true;
        break;
      }
    }
  }
  assert.ok(differs, "the pixel comparison cannot tell a correct crop from a shifted one");
});

/**
 * ⚠⚠ **A QUAD WOUND FROM A DIFFERENT CORNER IS A ROTATION**, and the
 * expectation is again a loop over the source — no homography involved. This is
 * what proves the CORNER ORDER is load-bearing rather than decorative.
 */
test("⚠⚠ the same four corners in a rotated order give a rotated image", () => {
  const src = ramp(12, 8);
  const [x0, y0, x1, y1] = [2, 1, 9, 6];
  /* Starting the winding at the top-RIGHT corner rotates the crop a quarter
     turn, so the output's dimensions swap. */
  const rotated: Quad = [
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
    { x: x0, y: y0 },
  ];
  const w = y1 - y0 + 1;
  const h = x1 - x0 + 1;
  const out = warpQuad(src, rotated, { width: w, height: h });
  assert.ok(out);
  for (let v = 0; v < h; v++) {
    for (let u = 0; u < w; u++) {
      assert.deepEqual(px(out!, u, v), px(src, x1 - v, y0 + u), `pixel (${u},${v})`);
    }
  }
});

/**
 * ⚠ Pixels that map outside the source are opaque WHITE, matching
 * `deskew.ts:rotateBilinear`: this is a scanned page, and a transparent corner
 * composited over a dark UI reads as content.
 */
test("⚠ a quad reaching past the frame fills with opaque white, not transparency", () => {
  const src = ramp(8, 8);
  const out = warpQuad(src, rectQuad(-10, -10, 3, 3), { width: 14, height: 14 });
  assert.ok(out);
  assert.deepEqual(px(out!, 0, 0), [255, 255, 255, 255], "outside the source");
  assert.notDeepEqual(px(out!, 13, 13), [255, 255, 255, 255], "…and inside it is real content");
});

/**
 * ⚠⚠⚠ **THIS TEST FOUND A REAL DEFECT, AND THE DEFECT IS THE INTERESTING PART.**
 *
 * `warpQuad` solves OUTPUT → SOURCE, so the user's quad is the DESTINATION — and
 * a degenerate destination leaves the 8×8 system perfectly well-conditioned. The
 * coefficients come almost entirely from the source; `dst` enters only through
 * two terms and the right-hand column. So the pivot test stayed silent, the
 * solve succeeded, and the map collapsed the whole image onto a line: **a page
 * of garbage, returned as a success.**
 *
 * ▶ And it is not a rare input. Three handles dragged into a line is something a
 * user can do with a mouse in two seconds. `solveHomography` now refuses on the
 * SHAPE of both quads rather than on the conditioning of the system.
 */
test("⚠⚠⚠ a degenerate quad warps to null — the singularity test alone did NOT catch this", () => {
  const src = ramp(8, 8);
  const collinear: Quad = [
    { x: 0, y: 0 },
    { x: 4, y: 4 },
    { x: 8, y: 8 },
    { x: 1, y: 7 },
  ];
  assert.equal(warpQuad(src, collinear), null, "three collinear corners");

  /* ⚠ The same shape as a DESTINATION, which is the direction warpQuad uses and
     the one the pivot test cannot see. */
  assert.equal(solveHomography(rectQuad(0, 0, 9, 9), collinear), null, "…and as a destination directly");
  /* ⚠ The control: a non-degenerate quad of the same rough size DOES warp, so
     the refusal is about the shape and not about everything. */
  assert.ok(warpQuad(src, rectQuad(0, 0, 7, 7)), "a real quad still works");
});

/* ── corner ordering ──────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **What is guaranteed is the WINDING, not which corner is "top left".**
 * Consecutive corners must be ADJACENT, never diagonal — a bow-tie ordering is
 * what turns a correction into a folded mess.
 */
test("⚠⚠ four scrambled points come back in TL, TR, BR, BL order", () => {
  const tl = { x: 10, y: 12 };
  const tr = { x: 90, y: 20 };
  const br = { x: 84, y: 70 };
  const bl = { x: 16, y: 64 };
  for (const scrambled of [
    [tl, tr, br, bl],
    [br, bl, tl, tr],
    [tr, tl, bl, br],
    [bl, br, tr, tl],
  ]) {
    const q = orderCorners(scrambled);
    assert.ok(q, "four distinct corners must order");
    assert.deepEqual(q, [tl, tr, br, bl], `from ${JSON.stringify(scrambled)}`);
  }
});

/**
 * ⚠⚠⚠ **THE WINDING IS A PROPERTY OF THE SORT, NOT OF A CORRECTION AFTERWARDS —
 * and this test exists because a mutation proved the correction was dead code.**
 *
 * `orderCorners` carried a branch that reversed the cycle when it came out
 * counter-clockwise, with a comment calling that *"the normal path"*. It never
 * ran: sorting by `atan2` ascending in a y-DOWN system is already clockwise on
 * screen. ▶ Swept here rather than asserted once, because a single quad cannot
 * tell "always true" from "true for this one".
 */
test("⚠⚠⚠ the winding is ALWAYS clockwise-on-screen, over every rotation", () => {
  const area2 = (q: Quad) => {
    let s = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i]!;
      const b = q[(i + 1) % 4]!;
      s += a.x * b.y - b.x * a.y;
    }
    return s;
  };
  let checked = 0;
  /* Every 5° of rotation, and every one of the four input rotations. */
  for (let deg = 0; deg < 360; deg += 5) {
    const r = (deg * Math.PI) / 180;
    const pts = [0, 1, 2, 3].map((k) => {
      const a = r + (k * Math.PI) / 2 + 0.3;
      return { x: 200 + 70 * Math.cos(a), y: 200 + 55 * Math.sin(a) };
    });
    for (let shift = 0; shift < 4; shift++) {
      const q = orderCorners([...pts.slice(shift), ...pts.slice(0, shift)]);
      assert.ok(q, `deg ${deg} shift ${shift} failed to order`);
      assert.ok(area2(q!) > 0, `deg ${deg} shift ${shift} came out counter-clockwise`);
      /* ⚠ And consecutive corners are ADJACENT, never diagonal — the bow-tie
         that turns a correction into a folded mess. The two diagonals of a
         convex quad must cross; two adjacent edges must not. */
      assert.ok(solveHomography(q!, rectQuad(0, 0, 99, 79)), `deg ${deg} shift ${shift} is not solvable`);
      checked++;
    }
  }
  assert.equal(checked, 288, "the sweep ran over the range it claims");
});

/**
 * ⚠⚠ **THE HORIZON, AND THIS TEST EXISTS BECAUSE ITS GUARD WAS UNEXERCISED.**
 * Removing `applyH`'s `w ≈ 0` check passed all 15 tests: inside `warpQuad` an
 * infinite coordinate is absorbed by the bounds check and painted white, so the
 * guard is only observable through `applyH` directly. A projective map DOES have
 * a horizon — the line every source point on which maps to infinity — and a
 * caller mapping a point there must get a refusal, not `Infinity` dressed as a
 * coordinate.
 */
test("⚠⚠ a point on the map's HORIZON is refused, not returned as Infinity", () => {
  const h = solveHomography(rectQuad(0, 0, 99, 99), [
    { x: 11, y: 7 },
    { x: 180, y: 41 },
    { x: 143, y: 205 },
    { x: 30, y: 160 },
  ])!;
  assert.ok(h);
  assert.notEqual(h[6], 0, "this map must actually be projective, or there is no horizon to find");
  /* w = h6·x + h7·y + 1 = 0 at y = 0 gives x = -1/h6. */
  const onHorizon = { x: -1 / h[6], y: 0 };
  assert.equal(applyH(h, onHorizon), null, "a point on the horizon has no image");

  /* ⚠ The control: a point just off the horizon DOES map, so the refusal is
     about that line and not about a whole region. */
  const nearby = applyH(h, { x: -1 / h[6] + 1, y: 0 });
  assert.ok(nearby && Number.isFinite(nearby.x) && Number.isFinite(nearby.y));
});

test("⚠ orderCorners refuses anything that is not four points", () => {
  const p = { x: 0, y: 0 };
  assert.equal(orderCorners([p, p, p]), null);
  assert.equal(orderCorners([p, p, p, p, p]), null);
  assert.equal(orderCorners([]), null);
});

/**
 * ⚠ An ordered quad must be usable — the point of ordering is that the warp then
 * works. A bow-tie winding solves to a matrix that folds the image over itself,
 * so this is the assertion that connects the two functions.
 */
test("⚠ an ordered quad is one the solve accepts, whatever order it arrived in", () => {
  const pts = [
    { x: 84, y: 70 },
    { x: 10, y: 12 },
    { x: 16, y: 64 },
    { x: 90, y: 20 },
  ];
  const q = orderCorners(pts)!;
  const h = solveHomography(q, rectQuad(0, 0, 79, 59));
  assert.ok(h, "an ordered convex quad must solve");
});

/* ── output size ──────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **NOT the frame's aspect ratio.** A sheet photographed from one side is a
 * trapezoid whose parallel edges differ in length. Taking the SHORTER of each
 * pair would throw away the resolution the near edge was captured at; taking the
 * frame's own shape would squash the drawing back into the distortion just
 * removed.
 */
test("⚠⚠ the output size comes from the quad's LONGER opposite edges", () => {
  /* A trapezoid: the top edge is 100 wide, the bottom 60. */
  const trapezoid: Quad = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 80, y: 50 },
    { x: 20, y: 50 },
  ];
  const size = suggestSize(trapezoid);
  assert.equal(size.width, 100, "the longer of the two horizontal edges");
  assert.equal(size.height, Math.round(Math.hypot(20, 50)), "the longer of the two verticals");
});

/**
 * ⚠⚠ **`suggestSize` and `warpQuad` DISAGREE at the very bottom of the range,
 * and that is the honest arrangement.** A sub-pixel quad has a real size — 1×1 —
 * and `suggestSize` reports it. It cannot be RECTIFIED: `warpQuad`'s output
 * rectangle is built from `width - 1`, so a 1-pixel dimension collapses two of
 * its own corners together. ▶ Refusing beats returning one interpolated pixel
 * and calling it a scan.
 */
test("⚠⚠ a sub-pixel quad has a size of 1×1 and is REFUSED for warping", () => {
  assert.deepEqual(suggestSize(rectQuad(0, 0, 0.2, 0.2)), { width: 1, height: 1 });
  assert.equal(warpQuad(ramp(4, 4), rectQuad(0, 0, 0.2, 0.2)), null, "1×1 cannot be rectified");
  assert.equal(warpQuad(ramp(4, 4), rectQuad(0, 0, 3, 3), { width: 1, height: 8 }), null, "one dimension is enough");
  /* ⚠ The control: 2×2 is the smallest that DOES work, so the bound is exact
     rather than "some small number is refused". */
  assert.ok(warpQuad(ramp(4, 4), rectQuad(0, 0, 3, 3), { width: 2, height: 2 }), "2×2 is warpable");
});

/**
 * ⚠ An untouched correction is an identity warp that still resamples every
 * pixel — interpolating each one between its neighbours, for nothing. The
 * dialog's handles start at the frame's corners, so this is the common case and
 * the caller is given a way to skip it.
 */
test("⚠ a quad at the frame's own corners is reported as nearly identity", () => {
  const size = { width: 100, height: 60 };
  assert.equal(isNearlyIdentity(rectQuad(0, 0, 99, 59), size), true);
  assert.equal(isNearlyIdentity(rectQuad(0, 0, 99, 59), size, 0), true, "exactly, at zero tolerance");
  assert.equal(isNearlyIdentity(rectQuad(2, 0, 99, 59), size), false, "one corner dragged two pixels");
  /* ⚠ The control: the tolerance is doing something. */
  assert.equal(isNearlyIdentity(rectQuad(2, 0, 99, 59), size, 3), true);
});
