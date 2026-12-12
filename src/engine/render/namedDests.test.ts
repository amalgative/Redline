import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFArray, PDFNumber, PDFString, PDFDict, PDFNull } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { readNamedDestinations, type DestDocument } from "./namedDests.ts";
import { readDestinations } from "../documents/nameTree.ts";

/**
 * The PDF's own **Named Destinations** as read-only Places (§1719).
 *
 * "If a PDF is created outside of app and has Named Destinations, app will show
 * them as Places here" — so the whole feature is a READ of data the file already
 * carries. These fixtures are synthesized because nothing in `fixtures/` defines
 * `/Dests`, and the interesting cases (a non-origin CropBox, the fit modes that
 * carry no point) can't be produced by authoring in Revu anyway.
 */

interface DestSpec {
  name: string;
  page: number;
  /** The destination array after the page ref, e.g. `["XYZ", 100, 700, 0]`. */
  dest: (string | number | null)[];
}

/** A PDF with a `/Names /Dests` name tree — the form a real authoring tool writes. */
async function pdfWithDests(
  dests: DestSpec[],
  opts: { pages?: number; crop?: { x0: number; y0: number; x1: number; y1: number }; rotate?: number } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pages = [];
  for (let i = 0; i < (opts.pages ?? 2); i++) {
    const p = doc.addPage([612, 792]);
    if (opts.crop) p.setCropBox(opts.crop.x0, opts.crop.y0, opts.crop.x1 - opts.crop.x0, opts.crop.y1 - opts.crop.y0);
    if (opts.rotate) p.node.set(PDFName.of("Rotate"), PDFNumber.of(opts.rotate));
    pages.push(p);
  }

  // /Names << /Dests << /Names [ (name) [ pageRef /Mode args… ] … ] >> >>
  const names = PDFArray.withContext(doc.context);
  for (const d of dests) {
    names.push(PDFString.of(d.name));
    const arr = PDFArray.withContext(doc.context);
    arr.push(pages[d.page].ref);
    for (const v of d.dest) {
      if (v === null) arr.push(PDFNull);
      else if (typeof v === "string") arr.push(PDFName.of(v));
      else arr.push(PDFNumber.of(v));
    }
    names.push(arr);
  }
  const destsDict = PDFDict.withContext(doc.context);
  destsDict.set(PDFName.of("Names"), names);
  const namesDict = PDFDict.withContext(doc.context);
  namesDict.set(PDFName.of("Dests"), destsDict);
  doc.catalog.set(PDFName.of("Names"), namesDict);

  return doc.save();
}

/**
 * Drive the real pdf.js (legacy build — no worker) exactly as the renderer does.
 *
 * ## ⚠⚠ `getDestinations` IS OURS NOW, the other two are still pdf.js's
 *
 * pdf.js 6 enumerates NO name tree — measured on four different document forms,
 * including the two-level `/Kids` + `/Limits` tree Acrobat writes and the
 * pre-1.2 catalog `/Dests` dictionary. All five returned `[]` where 4.10.38
 * returned every name. `getPageIndex` and `getPage` are unaffected, so only the
 * enumeration is replaced.
 *
 * ⚠ This composition IS the product's: `PdfJsRenderer.getNamedDestinations`
 * builds the same three-method adapter. If it drifted from this, the test would
 * be exercising a shape nothing ships.
 */
async function read(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const adapted = {
    getDestinations: async () => await readDestinations(bytes),
    getPageIndex: (ref: { num: number; gen: number }) => doc.getPageIndex(ref),
    getPage: (n: number) => doc.getPage(n),
  };
  const out = await readNamedDestinations(adapted as unknown as DestDocument);
  await doc.loadingTask.destroy();
  return out;
}

test("a PDF with no /Dests contributes no Places — null, not an empty list", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  assert.equal(await read(await doc.save()), null);
});

test("named destinations resolve to a page index and a canonical point", async () => {
  const got = await read(
    await pdfWithDests([
      { name: "Detail A", page: 0, dest: ["XYZ", 100, 700, 0] },
      { name: "Detail B", page: 1, dest: ["XYZ", 250, 400, 0] },
    ]),
  );
  assert.ok(got);
  assert.equal(got.length, 2);
  // ⚠ Canonical space is Y-UP, like PDF user space — it is the CropBox origin
  // that moves, not the axis (`canonicalToUser` is the identity for an origin
  // box with no rotation). So an uncropped page passes its coordinates straight
  // through, and the mapping only earns its keep on the cropped/rotated cases
  // below. Asserting a flip here would be asserting a bug.
  assert.deepEqual(got[0], { name: "Detail A", page: 0, x: 100, y: 700 });
  assert.deepEqual(got[1], { name: "Detail B", page: 1, x: 250, y: 400 });
});

test("results are ordered by page then name, not by the name tree's own order", async () => {
  const got = await read(
    await pdfWithDests([
      { name: "Zulu", page: 1, dest: ["XYZ", 10, 700, 0] },
      { name: "Alpha", page: 1, dest: ["XYZ", 20, 700, 0] },
      { name: "Mike", page: 0, dest: ["XYZ", 30, 700, 0] },
    ]),
  );
  assert.deepEqual(got!.map((d) => `${d.page}:${d.name}`), ["0:Mike", "1:Alpha", "1:Zulu"]);
});

test("the fit modes that name no point anchor at the page's top-left", async () => {
  const got = await read(
    await pdfWithDests([
      { name: "whole page", page: 0, dest: ["Fit"] },
      { name: "whole bbox", page: 0, dest: ["FitB"] },
      { name: "width at y", page: 0, dest: ["FitH", 700] },
      { name: "height at x", page: 0, dest: ["FitV", 120] },
      { name: "rect", page: 0, dest: ["FitR", 100, 200, 300, 700] },
    ]),
  );
  const by = new Map(got!.map((d) => [d.name, d]));
  // /Fit and /FitB carry no coordinates at all → the page's top-left, which in
  // this Y-up space is (0, height).
  assert.deepEqual({ x: by.get("whole page")!.x, y: by.get("whole page")!.y }, { x: 0, y: 792 });
  assert.deepEqual({ x: by.get("whole bbox")!.x, y: by.get("whole bbox")!.y }, { x: 0, y: 792 });
  // /FitH names a TOP only, /FitV a LEFT only — the missing axis falls back.
  assert.deepEqual({ x: by.get("width at y")!.x, y: by.get("width at y")!.y }, { x: 0, y: 700 });
  assert.deepEqual({ x: by.get("height at x")!.x, y: by.get("height at x")!.y }, { x: 120, y: 792 });
  // /FitR is [left bottom right top] — the anchor is its TOP-left (700), not its
  // bottom (200). Reading dest[3] here would silently land every one of them at
  // the wrong end of the rectangle.
  assert.deepEqual({ x: by.get("rect")!.x, y: by.get("rect")!.y }, { x: 100, y: 700 });
});

test("an /XYZ with null coordinates ('keep current') falls back to the top-left", async () => {
  const got = await read(await pdfWithDests([{ name: "keep", page: 0, dest: ["XYZ", null, null, null] }]));
  assert.deepEqual({ x: got![0].x, y: got![0].y }, { x: 0, y: 792 });
});

/**
 * ⚠ The case this repo has been bitten by twice — once in export, once in
 * snap-to-content. A destination is in PDF USER space; a Place is compared
 * against markups in CANONICAL space, which is anchored at the CropBox. Skip the
 * mapping and every Place on a cropped sheet jumps by exactly the crop origin.
 */
test("a non-origin CropBox shifts the point into canonical space", async () => {
  const crop = { x0: 50, y0: 80, x1: 500, y1: 700 };
  const got = await read(
    await pdfWithDests([{ name: "on a cropped sheet", page: 0, dest: ["XYZ", 150, 600, 0] }], { crop }),
  );
  // Canonical is anchored at the CropBox ORIGIN: x 150-50 = 100, y 600-80 = 520.
  // Unmapped it would read (150, 600) — off by exactly the crop origin, which is
  // the defect this guards.
  assert.deepEqual({ x: got![0].x, y: got![0].y }, { x: 100, y: 520 });
});

test("an intrinsic /Rotate is applied too — the same mapping, not a special case", async () => {
  const got = await read(await pdfWithDests([{ name: "turned", page: 0, dest: ["XYZ", 100, 700, 0] }], { rotate: 90 }));
  const d = got![0];
  // A 90° page is 792 wide × 612 tall in canonical space; the point must land
  // inside it rather than off the sheet, which is what an unmapped value does.
  assert.ok(d.x >= 0 && d.x <= 792, `x ${d.x} within the rotated width`);
  assert.ok(d.y >= 0 && d.y <= 612, `y ${d.y} within the rotated height`);
  // 90°: (x, y) → (uy, 612 - ux) = (700, 512). Unmapped it would stay (100, 700).
  assert.deepEqual({ x: d.x, y: d.y }, { x: 700, y: 512 });
});

test("a destination pointing at a page that isn't there is skipped, not thrown", async () => {
  const bytes = await pdfWithDests([{ name: "good", page: 0, dest: ["XYZ", 10, 700, 0] }]);
  // Rewrite the good one's page ref to a dangling object number.
  const doc = await PDFDocument.load(bytes);
  const names = doc.catalog
    .lookup(PDFName.of("Names"), PDFDict)
    .lookup(PDFName.of("Dests"), PDFDict)
    .lookup(PDFName.of("Names"), PDFArray);
  const arr = names.lookup(1, PDFArray);
  const broken = PDFArray.withContext(doc.context);
  broken.push(PDFNumber.of(9999));
  broken.push(PDFName.of("XYZ"));
  broken.push(PDFNumber.of(10));
  broken.push(PDFNumber.of(700));
  names.set(1, broken);
  void arr;
  const got = await read(await doc.save());
  assert.equal(got, null, "the whole read survives one unresolvable destination");
});
