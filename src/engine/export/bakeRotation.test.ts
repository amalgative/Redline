import { test } from "node:test";
import assert from "node:assert/strict";
import { pathCoords, opNames } from "../testing/pdfOps.ts";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * Rotation and `noStroke` must reach the baked page.
 *
 * ⚠⚠ Five cases dropped `P()` — the rotation every other case applies — so a
 * rotated line, multi-length, area or dimension baked axis-aligned. **Reachable,
 * not theoretical:** `setMarkupRotation` writes `rotation` onto ANY markup with
 * no type gating, and `markupRotation` reads it back the same way. And
 * `polygon` ignored `noStroke` while `rectangle` and `ellipse` honoured it, so
 * `ROADMAP.md`'s "fill-only (noStroke)" claim was true for two types and false
 * for a third.
 *
 * ⚠⚠ **These compare PATH COORDINATES, never the file bytes.** The export
 * embeds the markup JSON as an attachment, so changing any field moves the
 * bytes whether or not the draw path read it — that is probe bug #1 in
 * `tools/bake-audit/README.md`, and a mutant caught it being repeated in
 * `arrowHead.test.ts`. Comparing bytes here would pass against a bake that
 * ignores rotation entirely.
 *
 * ⚠ `count` is deliberately absent: its bounds centre IS its point, so rotating
 * a disc about itself is the identity. The sweep lists it only because the
 * CANVAS emits transform ops for a no-op.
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
  id: "m", page: 0, layerId: null,
  strokeColor: "#000000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null as string | null, fillOpacity: 1, lineStyle: "solid",
  author: "t", createdAt: 0, subject: "t",
};

/** Every coordinate the page's paths are built from, plus the op names. */
async function baked(extra: Record<string, unknown>): Promise<{ xs: number[]; names: string[]; paths: number[][] }> {
  const m = { ...BASE, ...extra } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "content" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const list = await page.getOperatorList();
  const xs: number[] = [];
  /* ⚠⚠ pdf.js 6 no longer emits `stroke`/`fill` as their OWN operators — the
     paint op is folded into `constructPath`'s first argument. Counting
     `fnArray` names directly finds ZERO strokes for a stroked triangle, which
     reads as "noStroke is broken" when nothing is broken. `opNames` unfolds it
     on both versions. */
  const names: string[] = opNames(pdfjs as never, list as never);
  // ⚠ Kept per-PATH as well as flattened. A single flat array cannot isolate one
  // shape from another: the cutout-rotation mutant below survived a flat
  // comparison because the BOUNDARY still moved, which is enough to make the
  // whole array differ while the void stays put.
  const paths: number[][] = [];
  for (let i = 0; i < list.fnArray.length; i++) {
    const n = OP[list.fnArray[i]] ?? String(list.fnArray[i]);
    if (n !== "constructPath") continue;
    /* ⚠ pdf.js 6 changed the argument layout: coordinates are nested per
       subpath and interleaved with opcodes, so flattening every array here
       swept up opcodes as if they were coordinates. `pathCoords` returns the
       coordinates only, on both shapes. */
    const one: number[] = pathCoords(list as never, i).map((v) => +v.toFixed(3));
    paths.push(one);
    xs.push(...one);
  }
  await doc.loadingTask.destroy();
  return { xs, names, paths };
}

const SHAPES: Record<string, Record<string, unknown>> = {
  line: { type: "line", x1: 50, y1: 50, x2: 200, y2: 160 },
  length: { type: "length", x1: 50, y1: 50, x2: 200, y2: 160 },
  polylength: { type: "polylength", points: [{ x: 50, y: 50 }, { x: 120, y: 130 }, { x: 200, y: 60 }], closed: false },
  area: { type: "area", points: [{ x: 50, y: 50 }, { x: 190, y: 60 }, { x: 150, y: 190 }] },
  lengthdim: { type: "lengthdim", x1: 50, y1: 50, x2: 200, y2: 160, offset: 24 },
};

for (const [name, geo] of Object.entries(SHAPES)) {
  test(`⚠ a rotated ${name} does not bake axis-aligned`, async () => {
    const flat = await baked(geo);
    const spun = await baked({ ...geo, rotation: 0.5 });
    assert.ok(flat.xs.length > 0, "no path coordinates captured — this test is vacuous");
    assert.deepEqual(spun.names, flat.names, "the operator SHAPE should be unchanged — only coordinates move");
    assert.notDeepEqual(spun.xs, flat.xs, `${name} baked identically rotated and not: P() is not applied`);
  });
}

test("⚠ an AREA's cutouts rotate with its boundary", async () => {
  // A void that stayed put while the boundary turned would print a hole the
  // measured value does not have — the same failure the `validCutouts` filter
  // exists to prevent, from the other direction.
  const geo = {
    type: "area",
    points: [{ x: 40, y: 40 }, { x: 240, y: 40 }, { x: 240, y: 240 }, { x: 40, y: 240 }],
    cutouts: [[{ x: 90, y: 90 }, { x: 150, y: 90 }, { x: 150, y: 150 }, { x: 90, y: 150 }]],
  };
  const flat = await baked(geo);
  const spun = await baked({ ...geo, rotation: 0.5 });
  /**
   * ⚠⚠ **9, not 8, since 2026-09-04: the area bakes a FILL as well.** One
   * `drawSvgPath` carrying the shaded interior and a subpath per void, emitted
   * BEFORE the boundary edges — so the old `slice(4)` would have quietly taken
   * the last boundary edge plus three of the four cutout edges and still
   * passed, comparing the wrong four paths.
   *
   * ▶ Counted from the END instead. The void's edges are last whatever is added
   * ahead of them, so this cannot silently re-aim again.
   */
  assert.equal(
    flat.paths.length,
    9,
    `expected 1 fill + 4 boundary + 4 cutout paths, got ${flat.paths.length}`,
  );
  const void0 = flat.paths.slice(-4);
  const void1 = spun.paths.slice(-4);
  assert.ok(void0.every((p) => p.length > 0), "the cutout paths carry no coordinates — this test is vacuous");
  assert.notDeepEqual(void1, void0, "the cutout did not rotate with the boundary");
});

test("⚠⚠ a polygon honours noStroke — rectangle and ellipse always did", async () => {
  // ⚠ This test existed, was DELETED when the fix was reverted, and is back
  // because the fix is now safe. The one-liner here was never wrong; what was
  // wrong was that `noStroke` meant two things, so honouring it made a Revu
  // polygon bake as nothing and ship without an `/AP`.
  // `pdfAnnotImport.ts` now requires an `/IC` before inferring fill-only, and
  // `import/revuRoundTrip.test.ts` — the real-file gate that caught the first
  // attempt — passes. See `docs/INVISIBLE_MARKUPS.md`.
  const geo = { type: "polygon", points: [{ x: 50, y: 50 }, { x: 160, y: 60 }, { x: 120, y: 160 }], fillColor: "#00ff00" };
  const stroked = await baked(geo);
  const fillOnly = await baked({ ...geo, noStroke: true });
  const strokes = (o: { names: string[] }) => o.names.filter((n) => n === "stroke").length;
  assert.ok(strokes(stroked) >= 3, `a stroked triangle emitted ${strokes(stroked)} strokes`);
  assert.equal(strokes(fillOnly), 0, "noStroke still drew the outline");
  assert.ok(fillOnly.names.includes("fill"), "noStroke dropped the fill as well as the outline");
});

test("⚠ noStroke on a polygon with NO fill leaves nothing — and that is now unreachable from IMPORT", async () => {
  // The model can still express it and the bake still honours it. What changed
  // is that the IMPORTER no longer manufactures this state from a Revu `/BS /W
  // 0`, which is what made it destructive.
  const out = await baked({ type: "polygon", points: [{ x: 50, y: 50 }, { x: 160, y: 60 }, { x: 120, y: 160 }], noStroke: true });
  assert.equal(out.names.filter((n) => n === "stroke" || n === "fill").length, 0);
});
