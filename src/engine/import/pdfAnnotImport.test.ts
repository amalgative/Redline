import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, degrees } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { readAnnotDicts } from "./annotDicts.ts";
import { markupsFromAnnots, type RawAnnot } from "./pdfAnnotImport.ts";
import type { Markup } from "../scene/markup.ts";
import type { PdfBox, Quarter } from "../export/pageTransform.ts";

/**
 * The Bluebeam round trip: markups we write as PDF annotations must come back as
 * the same markups when the file is reopened — that is what makes a sheet edited
 * in Revu or Acrobat editable here rather than a picture.
 *
 * The oracle is the file itself: export through the real path, read the
 * annotations with pdf.js (an independent implementation), and import. Nothing
 * in the assertions comes from the importer's own arithmetic.
 *
 * These cases import using **pdf.js alone**, which is what isolates the mapping
 * itself. pdf.js exposes neither `/NM` nor `/Subj`, so identity and Subject are
 * absent here and matching is by type + shape. The app pairs this with
 * `readAnnotDicts` to recover both — see `annotDicts.test.ts`.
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
  { ...base, id: "r1", type: "rectangle", x: 100, y: 200, width: 120, height: 60 },
  { ...base, id: "e1", type: "ellipse", cx: 300, cy: 400, rx: 40, ry: 25, angle: 0 },
  { ...base, id: "l1", type: "line", x1: 20, y1: 30, x2: 160, y2: 130 },
  { ...base, id: "a1", type: "arrow", x1: 40, y1: 50, x2: 180, y2: 150, arrowHead: "arrow" },
  { ...base, id: "pl1", type: "polyline", points: [{ x: 10, y: 20 }, { x: 60, y: 90 }, { x: 120, y: 40 }] },
  { ...base, id: "pg1", type: "polygon", points: [{ x: 200, y: 100 }, { x: 260, y: 100 }, { x: 230, y: 160 }] },
  { ...base, id: "pn1", type: "pen", points: [{ x: 5, y: 5 }, { x: 30, y: 45 }, { x: 70, y: 15 }] },
  { ...base, id: "n1", type: "note", x: 400, y: 500, width: 22, height: 22, content: "check this" },
] as Markup[];

async function sourcePdf(crop: PdfBox | null, rotate: Quarter = 0): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(MEDIA);
  if (crop) page.setCropBox(crop.x0, crop.y0, crop.x1 - crop.x0, crop.y1 - crop.y0);
  if (rotate) page.setRotation(degrees(rotate));
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Read a PDF's annotations + page geometry exactly as the app does. */
async function readBack(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const annots = (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
  const v = page.view as [number, number, number, number];
  const geometry = {
    box: { x0: v[0], y0: v[1], x1: v[2], y1: v[3] } as PdfBox,
    rotate: ((page.rotate ?? 0) % 360) as Quarter,
  };
  await doc.loadingTask.destroy();
  return { annots, geometry };
}

const roundTrip = async (markups: Markup[], crop: PdfBox | null = null, rotate: Quarter = 0) => {
  const out = await exportAnnotatedPdf(await sourcePdf(crop, rotate), markups);
  const { annots, geometry } = await readBack(out);
  return markupsFromAnnots(annots, 0, { geometry, newId: () => "minted" });
};

const near = (a: number, b: number, what: string, tol = 0.75) =>
  assert.ok(Math.abs(a - b) < tol, `${what}: ${a} vs ${b}`);

test("markups survive export → reopen as editable markups", async () => {
  const { markups, skipped } = await roundTrip(SAMPLES);
  assert.deepEqual(skipped, [], "every sample type mapped back");
  assert.equal(markups.length, SAMPLES.length);

  // Matched by type, since /NM can't be read back (see the header note).
  for (const src of SAMPLES) {
    const got = markups.find((m) => m.type === src.type);
    assert.ok(got, `${src.type} came back as an editable markup`);
    assert.equal(got.author, "dev", `${src.type} kept its author`);
    assert.equal(got.strokeColor, "#ff3b30", `${src.type} kept its colour`);
    assert.equal(got.strokeWidth, 2, `${src.type} kept its width`);
  }
});

test("pdf.js alone loses identity and Subject — the dictionary pass is required", async () => {
  // This suite deliberately imports WITHOUT the dictionary reader, to pin down
  // what pdf.js can and cannot give on its own: it surfaces neither /NM nor
  // /Subj. That is why the app pairs this with `readAnnotDicts` (see
  // annotDicts.test.ts, which asserts both DO survive once it's used) — and why
  // any other caller of `markupsFromAnnots` must supply `name`/`subject` itself
  // or silently lose them.
  const { markups } = await roundTrip(SAMPLES);
  for (const m of markups) assert.equal(m.subject, "", "Subject absent without the dict pass");
});

test("imported markups get fresh ids — /NM is not readable via pdf.js", async () => {
  const { markups } = await roundTrip(SAMPLES);
  const original = new Set(SAMPLES.map((m) => m.id));
  for (const m of markups) {
    assert.ok(!original.has(m.id), "not the original id, and not a PDF object ref");
    assert.ok(!/^\d+R$/.test(m.id), `id must not be a PDF object reference, got ${m.id}`);
  }
});

test("geometry comes back where it started", async () => {
  const { markups } = await roundTrip(SAMPLES);
  const by = new Map(markups.map((m) => [m.type, m]));

  const r = by.get("rectangle") as Extract<Markup, { type: "rectangle" }>;
  near(r.x, 100, "rect x"); near(r.y, 200, "rect y");
  near(r.width, 120, "rect w"); near(r.height, 60, "rect h");

  const e = by.get("ellipse") as Extract<Markup, { type: "ellipse" }>;
  near(e.cx, 300, "ellipse cx"); near(e.rx, 40, "ellipse rx");

  const l = by.get("line") as Extract<Markup, { type: "line" }>;
  near(l.x1, 20, "line x1"); near(l.y2, 130, "line y2");

  const a = by.get("arrow") as Extract<Markup, { type: "arrow" }>;
  near(a.x2, 180, "arrow head x");

  const pl = by.get("polyline") as Extract<Markup, { type: "polyline" }>;
  assert.equal(pl.points.length, 3);
  near(pl.points[1].x, 60, "polyline vertex x");

  const pg = by.get("polygon") as Extract<Markup, { type: "polygon" }>;
  assert.equal(pg.points.length, 3);

  const pn = by.get("pen") as Extract<Markup, { type: "pen" }>;
  assert.ok(pn.points.length >= 3, "ink strokes come back as a pen path");
});

test("a cropped page round-trips without drift — the CropBox bug, in reverse", async () => {
  const { markups } = await roundTrip(SAMPLES, CROP);
  const r = markups.find((m) => m.type === "rectangle") as Extract<Markup, { type: "rectangle" }>;
  assert.ok(r, "found on a cropped page");
  // Without userToCanonical on import these would come back offset by (72,100).
  near(r.x, 100, "cropped rect x"); near(r.y, 200, "cropped rect y");
});

test("a rotated page round-trips without drift", async () => {
  const { markups } = await roundTrip(SAMPLES, null, 90);
  const r = markups.find((m) => m.type === "rectangle") as Extract<Markup, { type: "rectangle" }>;
  assert.ok(r);
  near(r.x, 100, "rotated rect x"); near(r.y, 200, "rotated rect y");
});

test("types with no faithful mapping are reported, not silently dropped", async () => {
  // ⚠ This used `count`, on the premise that it "exports as a /Stamp — there is
  // no standard type to read it back as". That stopped being true on
  // 2026-07-31: `spec_interop.md` §A4 measured Revu writing a Count Measurement
  // as /Polygon, so a count now round-trips and is no longer skipped. `symbol`
  // is the replacement — it genuinely has no standard subtype.
  const withStamp = [...SAMPLES, { ...base, id: "s1", type: "symbol", symbolId: "north-arrow", x: 10, y: 10, width: 20, height: 20 }] as Markup[];
  const { markups, skipped } = await roundTrip(withStamp);
  assert.equal(markups.length, SAMPLES.length, "the mappable ones still import");
  assert.deepEqual(skipped, [{ subtype: "Stamp", count: 1 }], "the stamp is reported");
});

test("⚠ a COUNT now round-trips — §A4's fix, stated as behaviour not just a subtype", async () => {
  // The other half of the §A4 change: a count leaves as /Polygon + /IT
  // /PolygonCount and comes back a count, at the same point. Before the fix it
  // left as a /Stamp and came back as nothing.
  //
  // ⚠⚠ Read with `readAnnotDicts`, NOT through `roundTrip`. That helper uses
  // pdf.js alone, and **pdf.js does not expose `/IT`** — the same reason this
  // file's header says `/NM` cannot be read back. Through it a count returns as
  // an anonymous `polygon`, which looks exactly like the fix having failed. The
  // app enriches every annotation from the dictionaries before importing, so
  // this test does the same; `revuSymmetry.test.ts` exercises the identical path
  // against the real Revu fixture.
  const withCount = [...SAMPLES, { ...base, id: "c1", type: "count", x: 10, y: 10, width: 20, height: 20 }] as Markup[];
  const out = await exportAnnotatedPdf(await sourcePdf(null, 0), withCount);
  const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const raw = (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
  const v = page.view as [number, number, number, number];
  const enriched = raw.map((a) => {
    const d = (a as { id?: string }).id ? dicts.get((a as { id: string }).id) : undefined;
    return d ? { ...a, intent: d.intent, countStyle: d.countStyle } : a;
  }) as RawAnnot[];
  await doc.loadingTask.destroy();
  const { markups, skipped } = markupsFromAnnots(enriched, 0, {
    geometry: { box: { x0: v[0], y0: v[1], x1: v[2], y1: v[3] } as PdfBox, rotate: 0 },
    newId: () => "minted",
  });
  const counts = markups.filter((m) => m.type === "count");
  assert.equal(counts.length, 1, "the count did not survive the round trip");
  assert.deepEqual(skipped, [], "nothing was skipped — the count is modelled now");
  const c = counts[0] as Extract<Markup, { type: "count" }>;
  near(c.x, 10, "count x"); near(c.y, 10, "count y");
});

test("an annotation with no /NM gets an id minted", () => {
  const annots: RawAnnot[] = [{ subtype: "Square", rect: [10, 10, 60, 60], color: [0, 0, 255], borderStyle: { width: 3 } }];
  const { markups } = markupsFromAnnots(annots, 2, { newId: () => "minted", geometry: null });
  assert.equal(markups.length, 1);
  assert.equal(markups[0].id, "minted");
  assert.equal(markups[0].page, 2, "lands on the page it was read from");
  assert.equal(markups[0].strokeColor, "#0000ff");
  assert.equal(markups[0].strokeWidth, 3);
});

test("form fields are not markups", () => {
  const annots: RawAnnot[] = [
    { subtype: "Widget", fieldType: "Tx", rect: [0, 0, 10, 10] },
    { subtype: "Square", rect: [0, 0, 10, 10] },
  ];
  const { markups, skipped } = markupsFromAnnots(annots, 0, { newId: () => "x", geometry: null });
  assert.equal(markups.length, 1, "only the square");
  assert.deepEqual(skipped, [], "the form field isn't reported as a failure — it's not ours");
});

test("locked and hidden flags come back", async () => {
  const m = [{ ...SAMPLES[0], id: "f1", locked: true, hidden: true }] as Markup[];
  const { markups } = await roundTrip(m);
  assert.equal(markups[0].locked, true);
  assert.equal(markups[0].hidden, true);
});

// ── Highlights ───────────────────────────────────────────────────────────────

/**
 * A `/Highlight` covering wrapped text carries one QUAD PER LINE, and its
 * `/Rect` is their union. Importing the rect would paint over the gaps between
 * lines and the blank space at the ends of short lines — so each quad becomes
 * its own highlight box.
 */
function highlightAnnot(quads: number[], color: number[] = [255, 255, 0]): RawAnnot {
  return {
    subtype: "Highlight",
    rect: [100, 700, 300, 760],
    color,
    quadPoints: quads,
    titleObj: { str: "R. Reviewer" },
    name: "hl-1",
  };
}

test("a single-line highlight imports as one box on the quad, not the rect", () => {
  // Quad is 100..200 wide; the rect deliberately runs to 300.
  const q = [100, 740, 200, 740, 100, 720, 200, 720];
  const { markups } = markupsFromAnnots([highlightAnnot(q)], 0, { newId: () => "x", geometry: null });
  assert.equal(markups.length, 1);
  const h = markups[0] as Extract<Markup, { type: "highlight" }>;
  assert.equal(h.type, "highlight");
  near(h.x, 100, "x from the quad");
  near(h.width, 100, "width from the quad, NOT the 200-wide rect");
  near(h.y, 720, "y");
  near(h.height, 20, "height");
  assert.equal(h.fillColor, "#ffff00", "the /C is the wash colour");
  assert.equal(h.noStroke, true, "a highlighter has no outline");
});

test("a wrapped highlight becomes one box PER LINE", () => {
  const q = [
    100, 740, 200, 740, 100, 720, 200, 720, // line 1, narrow
    100, 720, 300, 720, 100, 700, 300, 700, // line 2, full width
  ];
  const { markups } = markupsFromAnnots([highlightAnnot(q)], 0, { newId: () => "x", geometry: null });
  assert.equal(markups.length, 2, "two lines, two boxes");
  const widths = markups.map((m) => Math.round((m as Extract<Markup, { type: "highlight" }>).width));
  assert.deepEqual(widths, [100, 200], "each box matches its own line, not the union");
});

test("only the first line keeps the annotation's identity", () => {
  const q = [100, 740, 200, 740, 100, 720, 200, 720, 100, 720, 300, 720, 100, 700, 300, 700];
  const { markups } = markupsFromAnnots([highlightAnnot(q)], 0, { newId: () => "x", geometry: null });
  // Sharing one /NM across several markups would collide on re-save.
  assert.equal(markups[0].id, "hl-1");
  assert.equal(markups[1].id, "hl-1#2");
  assert.notEqual(markups[0].id, markups[1].id);
});

test("a highlight with no quads still imports, falling back to its rect", () => {
  const { markups } = markupsFromAnnots(
    [{ ...highlightAnnot([]), quadPoints: null }],
    0,
    { newId: () => "x", geometry: null },
  );
  assert.equal(markups.length, 1);
  const h = markups[0] as Extract<Markup, { type: "highlight" }>;
  near(h.width, 200, "falls back to the rect's width");
});
