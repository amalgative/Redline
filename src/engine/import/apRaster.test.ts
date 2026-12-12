import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { appearanceAsPdf } from "./apRaster.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * Extracting an annotation's appearance as its own PDF.
 *
 * The oracle is pdf.js: it must be able to OPEN what we produce, report the page
 * size we claimed, and find drawing operators on it. A structurally valid but
 * empty page would pass a "does it parse" check and produce a blank stamp, so
 * the operator count is the assertion that matters.
 */

const FILE = BB_TEST;

const bytes = (): Uint8Array => new Uint8Array(readFileSync(FILE));
const arrayBuf = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** Every annotation `/NM` of the given subtype, straight from the dictionaries. */
async function namesOfSubtype(subtype: string): Promise<string[]> {
  const doc = await PDFDocument.load(arrayBuf(bytes()), { throwOnInvalidObject: false });
  const out: string[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i);
      if (!(a instanceof PDFDict)) continue;
      if (String(a.lookup(PDFName.of("Subtype"))) !== `/${subtype}`) continue;
      const nm = a.lookup(PDFName.of("NM"));
      if (nm instanceof PDFString) out.push(nm.decodeText());
    }
  }
  return out;
}

test("the fixture has Stamps to extract", { skip: NO_BB }, async () => {
  const stamps = await namesOfSubtype("Stamp");
  assert.ok(stamps.length > 0, "otherwise the rest of this file proves nothing");
});

test("a Stamp's appearance becomes a one-page PDF the size of its BBox", { skip: NO_BB }, async () => {
  const [nm] = await namesOfSubtype("Stamp");
  const ap = await appearanceAsPdf(arrayBuf(bytes()), nm);
  assert.ok(ap, "extracted");
  assert.ok(ap.width > 1 && ap.height > 1, `sane size, got ${ap.width}x${ap.height}`);

  const doc = await pdfjs.getDocument({ data: ap.bytes.slice() }).promise;
  assert.equal(doc.numPages, 1, "exactly one page");
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  assert.ok(Math.abs(vp.width - ap.width) < 0.6, `page width matches (${vp.width} vs ${ap.width})`);
  assert.ok(Math.abs(vp.height - ap.height) < 0.6, `page height matches`);
  await doc.loadingTask.destroy();
});

test("the extracted page actually DRAWS something", { skip: NO_BB }, async () => {
  // The failure this guards: a structurally valid PDF whose page is blank,
  // because the form's resources didn't come across with it. That produces an
  // empty stamp image and looks like the feature "worked".
  const [nm] = await namesOfSubtype("Stamp");
  const ap = await appearanceAsPdf(arrayBuf(bytes()), nm);
  assert.ok(ap);
  const doc = await pdfjs.getDocument({ data: ap.bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const ops = await page.getOperatorList();
  await doc.loadingTask.destroy();
  assert.ok(ops.fnArray.length > 5, `expected drawing operators, got ${ops.fnArray.length}`);
});

test("the extracted appearance carries its own text", { skip: NO_BB }, async () => {
  // The APPROVED stamp is text; if the font didn't come across, pdf.js finds no
  // text and the rendered image would be missing its most important part.
  const stamps = await namesOfSubtype("Stamp");
  let sawText = false;
  for (const nm of stamps) {
    const ap = await appearanceAsPdf(arrayBuf(bytes()), nm);
    if (!ap) continue;
    const doc = await pdfjs.getDocument({ data: ap.bytes.slice() }).promise;
    const page = await doc.getPage(1);
    const tc = await page.getTextContent();
    await doc.loadingTask.destroy();
    if (tc.items.length) sawText = true;
  }
  assert.ok(sawText, "at least one stamp's text survived the copy");
});

test("an unknown annotation name yields nothing rather than a blank page", { skip: NO_BB }, async () => {
  assert.equal(await appearanceAsPdf(arrayBuf(bytes()), "NOT-A-REAL-NM"), null);
});

test("an annotation with no appearance yields nothing", { skip: NO_BB }, async () => {
  // Popup annotations have no /AP in this file — the honest answer is null, not
  // an empty image the user has to interpret.
  const popups = await namesOfSubtype("Popup");
  if (!popups.length) return;
  const ap = await appearanceAsPdf(arrayBuf(bytes()), popups[0]);
  assert.equal(ap, null);
});
