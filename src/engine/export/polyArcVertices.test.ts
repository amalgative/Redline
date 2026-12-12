import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFArray, PDFRef, type PDFDict } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * §722: a curved poly's PDF annotation writes the FLATTENED curve to
 * `/Vertices`, not its control vertices.
 *
 * ⚠⚠ **The argument is `pdfAnnots.ts`'s own docstring.** Standard subtypes are
 * used "so a viewer understands them **even if it ignores the AP**". A viewer
 * that rebuilds a `/PolyLine` from `/Vertices` therefore has to get the curve;
 * handed the control vertices it would draw the straight-chord shape — the
 * wrong picture, silently, in a file we labelled a standard annotation.
 *
 * ⚠ Our own round trip does not depend on this and loses nothing: `exportPdf`
 * embeds the whole scene as JSON (`amalgative-markups.json`) and
 * `PdfJsRenderer` reads it back, so the control vertices and their arc flags
 * come home from the payload. PDF has no per-vertex curvature to carry anyway.
 *
 * ⚠ Driven through the REAL exporter rather than a unit call, because
 * `geometryEntries` is not exported and adding an export purely to test it
 * would widen the module's surface for the convenience of one assertion.
 */

const base = {
  page: 0,
  layerId: null,
  author: "test",
  createdAt: 0,
  subject: "s",
  strokeColor: "#e53935",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 1,
  lineStyle: "solid",
} as const;

/** Three points on the circle centred (100,190) r=100 — an exact semicircle. */
const PTS = [
  { x: 0, y: 190 },
  { x: 100, y: 290 },
  { x: 200, y: 190 },
];

const poly = (id: string, type: string, arc: boolean): Markup =>
  ({
    ...base,
    id,
    type,
    points: PTS.map((p, i) => (arc && i === 1 ? { ...p, arc: true } : { ...p })),
  }) as unknown as Markup;

async function blankPage(): Promise<ArrayBuffer> {
  const src = await PDFDocument.create();
  src.addPage([600, 400]);
  const sb = await src.save();
  return sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer;
}

/** `/Vertices` counts, keyed by annotation subtype, from a real export. */
async function vertexCounts(ms: Markup[]): Promise<number[]> {
  const out = await exportAnnotatedPdf(await blankPage(), ms, { markupOutput: "annotations" });
  const doc = await PDFDocument.load(out.slice());
  const raw = doc.getPage(0).node.get(PDFName.of("Annots"));
  if (!raw) return [];
  const arr = (raw instanceof PDFRef ? doc.context.lookup(raw) : raw) as PDFArray;
  const counts: number[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const r = arr.get(i);
    const d = (r instanceof PDFRef ? doc.context.lookup(r) : r) as PDFDict;
    const v = d.get(PDFName.of("Vertices"));
    const vr = (v instanceof PDFRef ? doc.context.lookup(v) : v) as PDFArray | undefined;
    if (vr && typeof vr.size === "function") counts.push(vr.size() / 2);
  }
  return counts;
}

test("⚠⚠ a CURVED polyline writes the flattened curve to /Vertices", async () => {
  const [n] = await vertexCounts([poly("cpl", "polyline", true)]);
  assert.ok(n !== undefined, "the polyline annotation carries /Vertices");
  assert.ok(n > 10, `/Vertices holds ${n} points — that is the chord, not the curve`);
});

test("⚠⚠ a CURVED polygon writes the flattened curve too", async () => {
  const [n] = await vertexCounts([poly("cpg", "polygon", true)]);
  assert.ok(n !== undefined, "the polygon annotation carries /Vertices");
  assert.ok(n > 10, `/Vertices holds ${n} points — that is the chord, not the curve`);
});

test("⚠ a STRAIGHT poly is untouched — existing files stay byte-identical", async () => {
  // `polyChain` is the identity for a poly with no arc vertex, so this is not a
  // nicety: it is what keeps every PDF this repo has already written unchanged.
  const straight = await vertexCounts([poly("spl", "polyline", false)]);
  assert.deepEqual(straight, [3], `a straight polyline wrote ${straight[0]} vertices, expected its 3 controls`);
  const sp = await vertexCounts([poly("spg", "polygon", false)]);
  assert.deepEqual(sp, [3]);
});

test("⚠⚠ the MODEL keeps its control vertices — flattening is an export detail", async () => {
  // The distinction the whole design rests on. If exporting mutated the markup,
  // the next edit would drag a 60-point chain instead of three handles.
  const m = poly("keep", "polyline", true) as unknown as { points: { arc?: boolean }[] };
  await vertexCounts([m as unknown as Markup]);
  assert.equal(m.points.length, 3, "export must not rewrite the markup's points");
  assert.equal(m.points[1].arc, true, "…nor clear its arc flag");
});
