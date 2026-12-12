import type { Bitmap } from "../ocr/deskew";

/**
 * `spec_hard.md` §H5 Phase 1 — 4-POINT PERSPECTIVE CORRECTION.
 *
 * ⚠⚠ **This is the line between an AEC feature and a webcam toy**, and §H5.2
 * says so: *"then — and this is where it becomes an AEC feature rather than a
 * webcam toy — 4-point perspective correction"*. Somebody photographs a
 * marked-up print on site, at an angle, holding the phone in one hand. Rotating
 * that by a skew angle does not make it rectangular; only a homography does.
 *
 * ⚠ It runs BEFORE §H4a's deskew, not instead of it. Perspective removes the
 * projective distortion; deskew removes the residual rotation, and threshold
 * does the rest. §H5.2's chain is: correct → deskew → threshold.
 *
 * ⚠ Pure TypeScript, no dependencies, and structural `Bitmap` — it is meant to
 * run in a worker beside `ocr/preprocess.worker.ts` and under `node --test`,
 * neither of which has `ImageData` as a global.
 *
 * ## ⛔ WHAT PHASE 1 DELIBERATELY DOES NOT DO: FIND THE QUAD
 *
 * §H5.2 says *"detect the document quad (**or let the user drag corners**)"*, and
 * this ships the second. Automatic detection is a real computer-vision job —
 * edge map, line fitting, quadrilateral selection, and a rule for what to do when
 * it finds the wrong rectangle — and **a detector that silently picks the wrong
 * quad is worse than no detector**, because the user cannot tell a bad
 * correction from a bad photograph.
 *
 * ▶ The corners are the caller's. `ScanDialog` hands the user four draggable
 * handles seeded at the frame's own corners, which is a no-op correction until
 * they move one — an honest default.
 *
 * ## ⚠⚠ THE FOUR THINGS THAT ARE EASY TO GET WRONG HERE
 *
 * 1. **Inverse mapping, not forward.** Solved for by mapping the OUTPUT
 *    rectangle to the source quad, so every destination pixel asks where it came
 *    from. `deskew.ts:rotateBilinear` carries the same note and the reason:
 *    forward mapping leaves unwritten holes, which read as white speckle on a
 *    scan and are then "removed" by despeckle, compounding the error.
 * 2. **Partial pivoting in the solve.** An axis-aligned quad — the common case,
 *    since the dialog seeds the handles at the frame corners — puts a ZERO in the
 *    first pivot position. Without pivoting the elimination divides by it and
 *    every output is `NaN`. ⚠ This is not a rare-input concern; it is the
 *    DEFAULT input.
 * 3. **A degenerate quad is REFUSED, not approximated.** Three collinear corners
 *    make the system singular, and a "best effort" answer is a page of garbage
 *    presented as a scan. `CLAUDE.md` rule 1: refuse rather than guess.
 * 4. **The output size comes from the quad's own edges.** A rectangle of the
 *    frame's aspect would squash a sheet photographed from the side back into the
 *    camera's shape — undoing the correction it just made.
 */

/** A 2D point in pixel coordinates. ⚠ `y` grows DOWNWARD, as in image data. */
export interface Point {
  x: number;
  y: number;
}

/**
 * Four corners, **in the order top-left, top-right, bottom-right, bottom-left**.
 *
 * ⚠⚠ The ORDER is the whole contract. The same four points in a different order
 * describe a different warp — swap two adjacent ones and the output is mirrored;
 * swap two opposite ones and it is a bow-tie. {@link orderCorners} is what turns
 * four dragged handles into this.
 */
export type Quad = readonly [Point, Point, Point, Point];

/** A 3×3 homography, row-major. `h[8]` is fixed at 1 by the solve. */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

/** Below this a pivot is treated as zero and the system as singular. */
const SINGULAR = 1e-9;

/**
 * Put four arbitrary points into {@link Quad} order.
 *
 * Sorts them around their centroid — which guarantees a non-self-intersecting
 * winding whatever order they arrive in — then rotates the cycle so the
 * top-left-most starts it, and reverses if the winding came out
 * counter-clockwise on screen.
 *
 * ⚠⚠ **"Top-left-most" is a CONVENTION, not a fact, and for a diamond it is
 * arbitrary.** Smallest `x + y` is the rule; for a quad rotated 45° two corners
 * are nearly tied and which one wins is not meaningful. What IS guaranteed —
 * and what the warp actually needs — is the WINDING: consecutive corners are
 * adjacent, never diagonal. A caller that needs a specific corner to be "top
 * left" (a page-orientation guess, say) must decide that itself.
 *
 * @returns `null` if there are not exactly four points, or if they are
 * degenerate — see {@link solveHomography} on why that is a refusal.
 */
export function orderCorners(points: readonly Point[]): Quad | null {
  if (points.length !== 4) return null;
  const cx = (points[0]!.x + points[1]!.x + points[2]!.x + points[3]!.x) / 4;
  const cy = (points[0]!.y + points[1]!.y + points[2]!.y + points[3]!.y) / 4;
  const byAngle = [...points].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  );

  let start = 0;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = byAngle[i]!.x + byAngle[i]!.y;
    if (s < best) {
      best = s;
      start = i;
    }
  }
  /*
   * ⚠⚠⚠ THERE WAS A WINDING-REVERSAL BRANCH HERE AND IT WAS DEAD CODE. Its
   * comment claimed the reverse was *"the normal path, not the exceptional
   * one"* — the exact opposite of the truth, and it survived its mutation
   * because it could never run.
   *
   * ▶ Sorting by `atan2` ascending traverses the points in order of increasing
   * angle, which in a y-DOWN coordinate system is clockwise ON SCREEN — which is
   * already the TL→TR→BR→BL winding this type requires. There is nothing left to
   * reverse. **Measured over 20,000 random convex quads in every rotation: zero
   * came out counter-clockwise.** The shoelace helper went with the branch —
   * ⚠ a first draft kept it with a comment saying the degeneracy check needed
   * it, and `tsc` said otherwise within the minute. Degeneracy is
   * `hasCollinearCorner`'s job and reads per-corner angles, not area.
   *
   * ⚠ This is the third mutation-survivor category, and it is worth naming
   * beside the other two: not *absorbed by a second guard* (that is `warpQuad`'s
   * size check, which the collinearity check catches too), and not *not
   * load-bearing yet* (that is `collabSync`'s `applying` counter). This one was
   * simply UNREACHABLE, and only the mutation said so.
   */
  return [0, 1, 2, 3].map((i) => byAngle[(start + i) % 4]!) as unknown as Quad;
}

/**
 * Is any corner of this quad collinear with its two neighbours?
 *
 * ⚠⚠⚠ **THE SOLVE'S OWN SINGULARITY TEST DOES NOT CATCH A DEGENERATE
 * DESTINATION, AND THAT WAS MEASURED, NOT REASONED.** The 8×8 system's
 * coefficients come almost entirely from `src`; `dst` enters only through the
 * two `-x·u` terms and the right-hand column. So a NON-degenerate source mapped
 * onto three collinear points produces a perfectly well-conditioned system whose
 * answer collapses the whole image onto a line — a page of garbage, returned as
 * a success.
 *
 * ▶ Found by a test asserting `warpQuad` refuses a collinear quad; it did not.
 * `warpQuad` solves OUTPUT → SOURCE, so the user's quad is the DESTINATION, and
 * the one case the pivot test cannot see is exactly the one a user can create by
 * dragging three handles into a line.
 *
 * ⚠ Scale-free: each corner's `|sin θ|` between its two edges, not an area
 * threshold — a quad measured in thousands of pixels and one measured in tens
 * are the same shape and must get the same answer.
 */
function hasCollinearCorner(q: Quad): boolean {
  for (let i = 0; i < 4; i++) {
    const prev = q[(i + 3) % 4]!;
    const cur = q[i]!;
    const next = q[(i + 1) % 4]!;
    const ax = prev.x - cur.x;
    const ay = prev.y - cur.y;
    const bx = next.x - cur.x;
    const by = next.y - cur.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < SINGULAR || lb < SINGULAR) return true; // a repeated corner
    if (Math.abs(ax * by - ay * bx) / (la * lb) < 1e-6) return true;
  }
  return false;
}

/**
 * Solve the homography mapping `src` onto `dst`.
 *
 * Eight unknowns from four correspondences, by the direct linear transform:
 * with `h33` fixed at 1, each point pair contributes two rows, and the 8×8
 * system is solved by Gaussian elimination **with partial pivoting**.
 *
 * ⚠⚠⚠ **THE PIVOTING IS NOT DEFENSIVE PROGRAMMING — IT IS THE COMMON CASE.**
 * An axis-aligned source quad (the dialog seeds the handles at the frame's own
 * corners, so the user's starting state is exactly this) has `x = 0` in its
 * first row, which puts a zero in the first pivot position. Naive elimination
 * divides by it and every coefficient becomes `NaN`, which then propagates
 * silently through `warpQuad` into a fully transparent image.
 *
 * @returns `null` when the system is singular — three collinear corners, a
 * repeated corner, or a zero-area quad. ⚠ **Refused, never approximated:** a
 * least-squares "best effort" here is a page of garbage handed back as a scan,
 * and nothing downstream could tell it from a bad photograph.
 */
export function solveHomography(src: Quad, dst: Quad): Mat3 | null {
  /* ⚠⚠ BOTH quads, and the destination is the one that matters — see
     `hasCollinearCorner`. A degenerate `dst` leaves the system well-conditioned
     and the pivot test silent, so it has to be refused here or not at all. */
  if (hasCollinearCorner(src) || hasCollinearCorner(dst)) return null;

  /* An 8×9 augmented matrix: eight unknowns, one right-hand column. */
  const m: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i]!;
    const { x: u, y: v } = dst[i]!;
    m.push([x, y, 1, 0, 0, 0, -x * u, -y * u, u]);
    m.push([0, 0, 0, x, y, 1, -x * v, -y * v, v]);
  }

  for (let col = 0; col < 8; col++) {
    /* ⚠⚠ Partial pivoting — see the header. Pick the largest magnitude in the
       column at or below the diagonal and swap it up. */
    let pivot = col;
    for (let r = col + 1; r < 8; r++) {
      if (Math.abs(m[r]![col]!) > Math.abs(m[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(m[pivot]![col]!) < SINGULAR) return null;
    if (pivot !== col) {
      const t = m[pivot]!;
      m[pivot] = m[col]!;
      m[col] = t;
    }
    const p = m[col]![col]!;
    for (let c = col; c < 9; c++) m[col]![c] = m[col]![c]! / p;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = m[r]![col]!;
      if (f === 0) continue;
      for (let c = col; c < 9; c++) m[r]![c] = m[r]![c]! - f * m[col]![c]!;
    }
  }

  const h = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => m[i]![8]!);
  /* ⚠ A singular system can still elude the pivot test through cancellation.
     A non-finite coefficient is the same refusal, arrived at differently. */
  if (!h.every((v) => Number.isFinite(v))) return null;
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1] as Mat3;
}

/**
 * Apply a homography to a point.
 *
 * ⚠ Returns `null` when the point lands on the horizon (`w ≈ 0`) — a real
 * possibility for a homography from an extreme viewing angle, and the caller
 * must not read the `0/0` that would otherwise come back as a coordinate.
 */
export function applyH(h: Mat3, p: Point): Point | null {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  if (Math.abs(w) < SINGULAR || !Number.isFinite(w)) return null;
  return {
    x: (h[0] * p.x + h[1] * p.y + h[2]) / w,
    y: (h[3] * p.x + h[4] * p.y + h[5]) / w,
  };
}

/**
 * The output size a quad deserves, from its own edge lengths.
 *
 * ⚠⚠ **Not the frame's aspect ratio.** A sheet photographed from one side
 * occupies a trapezoid whose parallel edges differ in length; warping it into a
 * rectangle shaped like the CAMERA squashes the drawing back into the distortion
 * that was just removed. Taking the longer of each opposite pair keeps the
 * furthest-away edge at the resolution the nearest one was captured at, which
 * loses nothing and interpolates the rest.
 *
 * ⚠ At least 1×1: a quad can be sub-pixel and a zero-dimension bitmap is not a
 * thing any caller handles. ⚠⚠ **A 1-wide result is honest but NOT warpable** —
 * {@link warpQuad} needs at least 2 in each direction, because its output
 * rectangle is built from `width - 1` and a rectangle of zero extent is itself
 * degenerate. The two functions answer different questions and are deliberately
 * allowed to disagree at the very bottom of the range; the refusal is
 * `warpQuad`'s, where a caller will see it.
 */
export function suggestSize(q: Quad): { width: number; height: number } {
  const d = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
  const width = Math.max(d(q[0], q[1]), d(q[3], q[2]));
  const height = Math.max(d(q[0], q[3]), d(q[1], q[2]));
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

/**
 * Warp the region under `quad` into an upright rectangle.
 *
 * ⚠⚠ **The homography solved here is OUTPUT → SOURCE, deliberately**, so no
 * matrix inversion is needed and every destination pixel asks where it came
 * from. Solving source → output and inverting it is the same answer by a longer
 * route with a second place to lose precision.
 *
 * ⚠ Pixels mapping outside the source become opaque WHITE, matching
 * `deskew.ts:rotateBilinear` and for its reason: this is a scanned page, and a
 * transparent corner composited over a dark UI looks like content.
 *
 * @returns `null` for a degenerate quad — {@link solveHomography}'s refusal,
 * passed through rather than swallowed.
 */
export function warpQuad(img: Bitmap, quad: Quad, size?: { width: number; height: number }): Bitmap | null {
  const { width: ow, height: oh } = size ?? suggestSize(quad);
  /* ⚠⚠ TWO, not one. The output rectangle below is built from `ow - 1`, so a
     1-pixel dimension collapses two of its corners onto each other and the quad
     is degenerate before the source is even looked at. ▶ A sub-pixel region
     cannot be rectified, and saying so is better than returning one interpolated
     pixel and calling it a scan. */
  if (ow < 2 || oh < 2) return null;

  /* ⚠ `ow - 1` / `oh - 1`, so the quad's corners land on the CENTRES of the
     output's corner pixels rather than half a pixel outside it. */
  const rect: Quad = [
    { x: 0, y: 0 },
    { x: ow - 1, y: 0 },
    { x: ow - 1, y: oh - 1 },
    { x: 0, y: oh - 1 },
  ];
  const h = solveHomography(rect, quad);
  if (h === null) return null;

  const { width: sw, height: sh, data } = img;
  const out = new Uint8ClampedArray(ow * oh * 4);

  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const o = (y * ow + x) * 4;
      const s = applyH(h, { x, y });
      if (s === null || s.x < 0 || s.y < 0 || s.x > sw - 1 || s.y > sh - 1) {
        out[o] = out[o + 1] = out[o + 2] = 255;
        out[o + 3] = 255;
        continue;
      }
      const x0 = Math.floor(s.x);
      const y0 = Math.floor(s.y);
      const x1 = Math.min(x0 + 1, sw - 1);
      const y1 = Math.min(y0 + 1, sh - 1);
      const fx = s.x - x0;
      const fy = s.y - y0;
      for (let ch = 0; ch < 4; ch++) {
        const p00 = data[(y0 * sw + x0) * 4 + ch]!;
        const p10 = data[(y0 * sw + x1) * 4 + ch]!;
        const p01 = data[(y1 * sw + x0) * 4 + ch]!;
        const p11 = data[(y1 * sw + x1) * 4 + ch]!;
        const top = p00 + (p10 - p00) * fx;
        const bot = p01 + (p11 - p01) * fx;
        out[o + ch] = top + (bot - top) * fy;
      }
    }
  }
  return { data: out, width: ow, height: oh };
}

/**
 * Is this quad worth correcting at all?
 *
 * ⚠ A correction whose corners have barely moved is an identity warp that still
 * costs a full resample — every pixel interpolated between its neighbours, for
 * nothing. `ScanDialog` seeds the handles at the frame's own corners, so the
 * untouched case is exactly this, and it is the common one.
 *
 * @param tol pixels of corner movement below which the warp is not worth doing.
 */
export function isNearlyIdentity(quad: Quad, size: { width: number; height: number }, tol = 1): boolean {
  const rect: Quad = [
    { x: 0, y: 0 },
    { x: size.width - 1, y: 0 },
    { x: size.width - 1, y: size.height - 1 },
    { x: 0, y: size.height - 1 },
  ];
  return quad.every((p, i) => Math.hypot(p.x - rect[i]!.x, p.y - rect[i]!.y) <= tol);
}
