import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, degrees } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";
import type { PdfBox } from "./pageTransform.ts";

/**
 * Saved PDFs must carry markups as REAL annotations, not only drawn content —
 * that is what makes them appear in Acrobat's Comments list and be selectable
 * and editable there.
 *
 * pdf.js is the oracle: it is an independent PDF implementation reading the
 * bytes we wrote, so what it reports is what any conforming viewer (Acrobat,
 * Revu) sees.
 */

const MEDIA: [number, number] = [612, 792];
const CROP: PdfBox = { x0: 72, y0: 100, x1: 540, y1: 700 };

const base = {
  page: 0,
  layerId: null,
  author: "dev",
  createdAt: Date.UTC(2026, 6, 24, 12, 0, 0),
  subject: "Trade",
  strokeColor: "#ff3b30",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 0.2,
  lineStyle: "solid" as const,
};

const SAMPLES: Markup[] = [
  { ...base, id: "rect-1", type: "rectangle", x: 100, y: 200, width: 120, height: 60 },
  { ...base, id: "ell-1", type: "ellipse", cx: 300, cy: 400, rx: 40, ry: 25, angle: 0 },
  { ...base, id: "line-1", type: "line", x1: 20, y1: 30, x2: 160, y2: 130 },
  { ...base, id: "pen-1", type: "pen", points: [{ x: 10, y: 10 }, { x: 40, y: 60 }, { x: 80, y: 20 }] },
  { ...base, id: "note-1", type: "note", x: 250, y: 250, width: 22, height: 22, content: "check this" },
  // Not a standard annotation type — must still appear, as a Stamp with an AP.
  { ...base, id: "count-1", type: "count", x: 40, y: 40, width: 20, height: 20 },
] as Markup[];

async function sourcePdf(crop: PdfBox | null, rotate = 0): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(MEDIA);
  if (crop) page.setCropBox(crop.x0, crop.y0, crop.x1 - crop.x0, crop.y1 - crop.y0);
  if (rotate) page.setRotation(degrees(rotate));
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** The raw annotation dictionaries, read back with pdf-lib. Used for the keys
 *  pdf.js doesn't surface (/NM, /Subj) — pdf-lib compresses objects into object
 *  streams, so grepping the bytes finds nothing. */
async function readAnnotDicts(bytes: Uint8Array) {
  // pdf.js DETACHES the buffer it is handed, so every reader gets its own copy.
  const doc = await PDFDocument.load(bytes.slice());
  const arr = doc.getPage(0).node.Annots();
  const out: { nm?: string; subj?: string; title?: string }[] = [];
  for (const ref of arr?.asArray() ?? []) {
    const dict = doc.context.lookup(ref) as unknown as {
      get(k: PDFName): { decodeText?(): string } | undefined;
    };
    const str = (k: string) => {
      const v = dict.get(PDFName.of(k)) as { decodeText?(): string } | undefined;
      return v?.decodeText ? v.decodeText() : undefined;
    };
    out.push({ nm: str("NM"), subj: str("Subj"), title: str("T") });
  }
  return out;
}

/** What a conforming viewer sees: the page's annotations, via pdf.js. */
async function readAnnots(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const annots = await page.getAnnotations({ intent: "display" });
  const vp = page.getViewport({ scale: 1, rotation: page.rotate ?? 0 });
  const canonicalOf = (ux: number, uy: number) => {
    const [vx, vy] = vp.convertToViewportPoint(ux, uy);
    return { x: vx, y: vp.height - vy };
  };
  await doc.loadingTask.destroy();
  return { annots, canonicalOf };
}

test("a saved PDF carries every markup as a real annotation", async () => {
  const out = await exportAnnotatedPdf(await sourcePdf(null), SAMPLES);
  const { annots } = await readAnnots(out);
  assert.equal(annots.length, SAMPLES.length, "one annotation per markup");

  // pdf.js reports `id` as the PDF object reference, not /NM, so identity is
  // read from the dictionaries: every markup id must be an /NM. That is what
  // lets a markup that leaves and comes back be recognised rather than
  // duplicated (R4).
  const dicts = await readAnnotDicts(out);
  const names = new Set(dicts.map((d) => d.nm));
  for (const m of SAMPLES) assert.ok(names.has(m.id), `${m.type} carries /NM ${m.id}`);
});

test("standard markups get their standard subtype; the rest become stamps", async () => {
  const out = await exportAnnotatedPdf(await sourcePdf(null), SAMPLES);
  const { annots } = await readAnnots(out);
  // Written in markup order, so position identifies them.
  const subtypeOf = (id: string) => annots[SAMPLES.findIndex((m) => m.id === id)]?.subtype;
  assert.equal(subtypeOf("rect-1"), "Square");
  assert.equal(subtypeOf("ell-1"), "Circle");
  assert.equal(subtypeOf("line-1"), "Line");
  assert.equal(subtypeOf("pen-1"), "Ink");
  assert.equal(subtypeOf("note-1"), "Text");
  // ⚠ `count` is a **/Polygon**, not a Stamp — `spec_interop.md` §A4, measured
  // from Revu's own file: that is the subtype Revu writes for a Count
  // Measurement. This assertion said "Stamp" until 2026-07-31 and was encoding
  // the defect: on a /Stamp the /IT /PolygonCount we also write is INERT, so
  // the count could never be read back as a count.
  assert.equal(subtypeOf("count-1"), "Polygon");
});

test("annotation metadata is what a reviewer sees in Acrobat", async () => {
  const out = await exportAnnotatedPdf(await sourcePdf(null), SAMPLES);
  const { annots } = await readAnnots(out);
  const a = annots[0];
  assert.ok(a);
  assert.equal(a.titleObj?.str ?? a.title, "dev", "author shows as the comment's author");
  assert.deepEqual([...(a.color ?? [])], [255, 59, 48], "stroke colour survives");
  const [dict] = await readAnnotDicts(out);
  assert.equal(dict.subj, "Trade", "/Subj survives (pdf.js doesn't surface it)");
  assert.equal(dict.title, "dev", "/T survives");
  assert.equal(a.hasAppearance, true, "R2: it has an appearance stream");
  assert.equal(a.annotationFlags & 4, 4, "printable");
});

test("every annotation carries an appearance stream (R2)", async () => {
  const out = await exportAnnotatedPdf(await sourcePdf(null), SAMPLES);
  const { annots } = await readAnnots(out);
  // This is what makes a non-standard type (count) render at all, and what keeps
  // our styling exact on the standard ones instead of the viewer guessing.
  for (const [i, a] of annots.entries()) {
    assert.equal(a.hasAppearance, true, `${SAMPLES[i].type} has an /AP stream`);
  }
});

test("annotation /Rect lands where the markup is — including on a cropped page", async () => {
  const out = await exportAnnotatedPdf(await sourcePdf(CROP), SAMPLES);
  const { annots, canonicalOf } = await readAnnots(out);
  const a = annots[0];
  assert.ok(a);
  // /Rect is user space; map it back and it must bracket the markup's canonical
  // bounds (100,200)-(220,260), allowing for the appearance padding.
  const lo = canonicalOf(a.rect[0], a.rect[1]);
  const hi = canonicalOf(a.rect[2], a.rect[3]);
  const minX = Math.min(lo.x, hi.x), maxX = Math.max(lo.x, hi.x);
  const minY = Math.min(lo.y, hi.y), maxY = Math.max(lo.y, hi.y);
  assert.ok(minX <= 100 && maxX >= 220, `x bracket: ${minX}..${maxX}`);
  assert.ok(minY <= 200 && maxY >= 260, `y bracket: ${minY}..${maxY}`);
  // …and it must NOT be the raw canonical value, which is the CropBox bug.
  assert.ok(a.rect[0] > 150, `/Rect must be user space, got ${a.rect[0]}`);
});

test("the output mode is honoured, and defaults to annotations only", async () => {
  const src = await sourcePdf(null);
  const mode = (m?: string) =>
    exportAnnotatedPdf(src, SAMPLES, { markupOutput: m as never });

  const dflt = await readAnnots(await mode(undefined));
  assert.equal(dflt.annots.length, SAMPLES.length, "default writes annotations");

  const c = await readAnnots(await mode("content"));
  assert.equal(c.annots.length, 0, "content mode writes none — the pre-2026-07 behaviour");

  const b = await readAnnots(await mode("both"));
  assert.equal(b.annots.length, SAMPLES.length, "both mode still writes annotations");
});

test("the default does NOT also burn markups into the page content", async () => {
  // This is the whole point of the default: a flattened copy under every
  // annotation is what makes a markup un-deletable in Revu.
  const src = await sourcePdf(null);
  const one = [SAMPLES[0]];
  const annotsOnly = await exportAnnotatedPdf(src, one);
  const both = await exportAnnotatedPdf(src, one, { markupOutput: "both" });
  assert.ok(
    both.byteLength > annotsOnly.byteLength,
    `both should carry an extra drawn copy (annotations ${annotsOnly.byteLength}B vs both ${both.byteLength}B)`,
  );
});
