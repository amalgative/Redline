import { test } from "node:test";
import assert from "node:assert/strict";
import { pathCoords } from "../testing/pdfOps.ts";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { areaCentroid, ringCentroid } from "../measure/centroid.ts";
import type { Markup, Point } from "../scene/markup.ts";

/**
 * §978 Show Centroid — **does the baked mark land ON the centroid?**
 *
 * ## Why this exists at all
 *
 * `measure/centroid.test.ts` proves the arithmetic. It says nothing about
 * whether the drawing code puts the cross there, and §978 shipped with exactly
 * that gap named in the handoff: *"the geometry is proven, the drawing is not."*
 * The app's dev build opens on a licence agreement a session may not accept, so
 * a probe could not close it — but the BAKE can be read here, with no browser.
 *
 * ⚠⚠ **The failure this guards is not "nothing is drawn".** A wrong
 * implementation still draws a perfectly good cross — at the vertex mean, at the
 * bounding-box centre, or at the outline's centroid while ignoring the voids.
 * Every one of those looks correct on a square, which is why nothing below is a
 * square.
 *
 * ## The oracle: a centroid commutes with the bake's transform
 *
 * The bake maps canonical points into PDF space through `P()` — an affine map.
 * A centroid is affine-equivariant, so **the centroid of the baked outline is
 * the baked centroid of the outline**. That means the check never has to know
 * the transform, the page height, or the rotation: it reads the outline's own
 * baked coordinates, computes their centroid, and asks whether the cross sits
 * there. An error in `P()` moves both sides equally and is invisible here —
 * which is correct, because `bakeRotation.test.ts` is what tests `P()`.
 *
 * ## Isolating the mark: bake twice and diff
 *
 * Every segment — outline, voids and cross alike — bakes as its own two-point
 * `constructPath`, so there is no marker to look for in the stream. Instead the
 * same markup is baked with the flag off and on, and the **difference is the
 * cross**. That doubles as the control: with the flag off the extra segments
 * must not be there at all.
 *
 * ⚠ Path coordinates, never file bytes — the export embeds the markup JSON as
 * an attachment, so any field change moves the bytes whether or not the draw
 * path read it (`tools/bake-audit/README.md`, probe bug #1).
 */

const OP: Record<number, string> = Object.fromEntries(
  Object.entries(pdfjs.OPS).map(([k, v]) => [v as number, k]),
);

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const BASE = {
  id: "m", page: 0, layerId: null, type: "area",
  strokeColor: "#000000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null as string | null, fillOpacity: 1, lineStyle: "solid",
  author: "t", createdAt: 0, subject: "t",
};

/** Each baked segment as `[start, end]`, in PDF space, in draw order. */
async function segments(extra: Record<string, unknown>): Promise<[Point, Point][]> {
  const out = await exportAnnotatedPdf(await blank(), [{ ...BASE, ...extra } as unknown as Markup], {
    markupOutput: "content",
  });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const list = await (await doc.getPage(1)).getOperatorList();
  const segs: [Point, Point][] = [];
  for (let i = 0; i < list.fnArray.length; i++) {
    if ((OP[list.fnArray[i]] ?? "") !== "constructPath") continue;
    /**
     * ⚠⚠ `constructPath`'s args are `[ops, coords, minMax]` — THREE arrays, and
     * flattening all of them is the trap. A single baked line arrives as
     * `[[13,13,14], [x1,y1, x1,y1, x2,y2], [minX,minY,maxX,maxY]]`: three path
     * opcodes, a start repeated, then the end, plus a bounding box. Reading
     * every number gives 13 per segment, mixes opcodes and a bbox in with the
     * geometry, and matches no coordinate shape at all — the first version of
     * this file collected zero segments and read as the feature drawing
     * nothing.
     */
    /* ⚠ pdf.js 6 nests coordinates one level deeper and interleaves them with
       per-segment opcodes; `pathCoords` returns the flat list for both shapes.
       Reading `args[1]` directly gets an array of SUBPATHS under 6 and reports
       "no coordinates" while the path draws correctly. */
    const coords = pathCoords(list as never, i);
    if (coords.length < 4) continue;
    /**
     * ⚠⚠ **A baked LINE is exactly 6 coordinates** — the comment above spells
     * the shape out: `[x1,y1, x1,y1, x2,y2]`. Anything longer is a FILLED path,
     * and from 2026-09-04 an area bakes one: its shaded interior, plus a
     * subpath per void.
     *
     * ⚠ Without this filter that fill arrives as a phantom segment running from
     * the shape's first point to its last, and the centroid computed from these
     * segments moves — measured, the mark read `(99.167, 99.167)` against a
     * centroid of `(81.578, 94.046)`. **The test would have been reporting the
     * fill as an outline edge**, which is the vacuity this file's own header
     * warns about from the other direction.
     */
    if (coords.length !== 6) continue;
    const c = coords.map((v) => +Number(v).toFixed(4));
    segs.push([{ x: c[0], y: c[1] }, { x: c[c.length - 2], y: c[c.length - 1] }]);
  }
  await doc.loadingTask.destroy();
  return segs;
}

const key = (s: [Point, Point]) => `${s[0].x},${s[0].y}→${s[1].x},${s[1].y}`;

/** The segments the centroid flag ADDED, and the ones that were there anyway. */
async function markAndOutline(geo: Record<string, unknown>) {
  const off = await segments({ ...geo, showCentroid: false });
  const on = await segments({ ...geo, showCentroid: true });
  const before = new Set(off.map(key));
  const added = on.filter((s) => !before.has(key(s)));
  return { off, on, added };
}

/** Ring vertices from consecutive baked segments — each segment's start point. */
const ringOf = (segs: [Point, Point][]) => segs.map((s) => s[0]);

const near = (a: Point, b: Point, tol: number, what: string) =>
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= tol,
    `${what}: mark at (${a.x.toFixed(3)}, ${a.y.toFixed(3)}), centroid at (${b.x.toFixed(3)}, ${b.y.toFixed(3)})`);

/** An L — the vertex mean and the true centroid are far apart here. */
const L: Point[] = [
  { x: 50, y: 50 }, { x: 190, y: 50 }, { x: 190, y: 90 },
  { x: 90, y: 90 }, { x: 90, y: 190 }, { x: 50, y: 190 },
];

test("⚠⚠ the flag draws exactly two segments, and NOTHING when it is off", async () => {
  const { off, added } = await markAndOutline({ points: L });
  assert.equal(off.length, L.length, "control: the outline alone is one segment per edge");
  assert.equal(added.length, 2, `the mark is a cross — two segments, got ${added.length}`);
});

test("⚠⚠ the mark's centre IS the outline's centroid — on an L, where the vertex mean is not", async () => {
  const { off, added } = await markAndOutline({ points: L });

  // Both arms share the mark's centre, so either midpoint locates it — and
  // asserting they AGREE is what proves the two segments really are one cross.
  const mid = (s: [Point, Point]) => ({ x: (s[0].x + s[1].x) / 2, y: (s[0].y + s[1].y) / 2 });
  near(mid(added[0]), mid(added[1]), 1e-6, "the two arms disagree about their own centre");

  const expected = ringCentroid(ringOf(off))!;
  near(mid(added[0]), expected, 1e-3, "baked mark vs baked outline's centroid");

  // ⚠ The vacuity control. If the vertex mean sat here too, this shape could not
  // tell a correct implementation from the one this feature exists to avoid.
  const ring = ringOf(off);
  const mean = {
    x: ring.reduce((s, p) => s + p.x, 0) / ring.length,
    y: ring.reduce((s, p) => s + p.y, 0) / ring.length,
  };
  assert.ok(Math.hypot(mean.x - expected.x, mean.y - expected.y) > 5,
    "this shape cannot separate the centroid from the vertex mean — pick another");
});

test("⚠⚠ a VOID moves the baked mark, and moves it to the right place", async () => {
  // A void in the lower-left of a square: the centre must shift up and right.
  const sq: Point[] = [{ x: 40, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 200 }, { x: 40, y: 200 }];
  const hole: Point[] = [{ x: 60, y: 60 }, { x: 110, y: 60 }, { x: 110, y: 110 }, { x: 60, y: 110 }];

  const plain = await markAndOutline({ points: sq });
  const holed = await markAndOutline({ points: sq, cutouts: [hole] });
  assert.equal(holed.off.length, sq.length + hole.length, "control: the void's edges bake too");

  const mid = (s: [Point, Point]) => ({ x: (s[0].x + s[1].x) / 2, y: (s[0].y + s[1].y) / 2 });
  const withHole = mid(holed.added[0]);
  const without = mid(plain.added[0]);

  // ⚠⚠ The headline: ignoring the voids is the wrong implementation that still
  // draws a plausible cross, and on a square it is the ONLY thing that separates
  // right from wrong — the outline's own centroid has not moved at all.
  assert.ok(Math.hypot(withHole.x - without.x, withHole.y - without.y) > 3,
    "the void did not move the mark — the outline's centroid is being drawn, not the shape's");

  // And it moved to the computed place: outer ring and hole ring, both read back
  // from the bake, so the transform cancels on each side.
  const outerBaked = ringOf(holed.off.slice(0, sq.length));
  const holeBaked = ringOf(holed.off.slice(sq.length));
  near(withHole, areaCentroid(outerBaked, [holeBaked])!, 1e-3, "baked mark vs baked net centroid");
});

test("⚠ a ring with no area draws no mark rather than a mark at nowhere", async () => {
  const flat: Point[] = [{ x: 50, y: 50 }, { x: 120, y: 50 }, { x: 190, y: 50 }];
  const { added } = await markAndOutline({ points: flat });
  assert.deepEqual(added, [], "a collinear ring has no centre; NaN coordinates would bake as a stray path");
});
