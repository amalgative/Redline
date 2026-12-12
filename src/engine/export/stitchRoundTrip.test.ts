import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { readEmbeddedFiles } from "../documents/nameTree.ts";
import { exportAnnotatedPdf, MARKUPS_ATTACHMENT, parseMarkupsPayload } from "./exportPdf.ts";
import { EMPTY_STITCH, type DocStitch } from "../pages/stitchDoc.ts";

/**
 * Stitching must survive a save-to-PDF, not only the `.amed` sidecar.
 *
 * ⚠⚠ Defect 29 had two halves. The sidecar half was measured on `:97` and
 * fixed: `parseMarkupsPayload` never read the `stitch` key its own writer wrote,
 * so reopening a document **destroyed** its stitching. This file is the other
 * half, and it was recorded as *not measured* rather than claimed — which is
 * what this test settles.
 *
 * ⚠ **The gap here is three deep and every layer of it compiles.**
 * `MarkupsPayload.stitch` is optional (for a real reason: a file written before
 * the key existed has none), `ExportOptions` had no `stitch` to pass, and
 * `attachPayload`'s two call sites did not name it. Nothing in TypeScript
 * connects a hand-written object literal to the interface it half-fills.
 *
 * ⚠ This is a REAL round trip — export, then read the attachment back out of
 * the produced bytes with pdf.js, the way `PdfJsRenderer` does. A test that
 * called `parseMarkupsPayload` on an object the test itself built would pass
 * while the exporter dropped the field on the floor.
 */

const stitch = (): DocStitch => ({
  regions: [{ id: "r1", page: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }] }],
  matchlines: [{ id: "m1", page: 0, name: "East seam", a: { x: 100, y: 0 }, b: { x: 100, y: 80 } }],
  pairs: [],
  includeMarkups: false,
});

async function blank(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** The editable payload, read back out of exported bytes exactly as the app does. */
async function payloadOf(bytes: Uint8Array) {
  const task = pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false });
  const pdf = await task.promise;
  /* ⚠⚠ `readEmbeddedFiles`, not `pdf.getAttachments()` — pdf.js 6 enumerates NO
     name tree and returns `{}` for every document, so this read finds nothing
     and reports "no ${MARKUPS_ATTACHMENT} in the exported PDF": an EXPORT
     defect that is really an upstream READ defect. The app itself now reads the
     payload this way (`PdfJsRenderer.getEmbeddedMarkups`), so this stays the
     same instrument the product uses. */
  await pdf.loadingTask.destroy();
  const files = await readEmbeddedFiles(bytes);
  assert.ok(files, "the exported PDF could not be read for attachments at all");
  const content = files.get(MARKUPS_ATTACHMENT);
  assert.ok(content, `no ${MARKUPS_ATTACHMENT} in the exported PDF`);
  return parseMarkupsPayload(JSON.parse(new TextDecoder().decode(content)));
}

test("⚠⚠ stitching survives a save-to-PDF round trip", async () => {
  const out = await exportAnnotatedPdf(await blank(), [], { stitch: stitch() });
  const back = await payloadOf(out);

  assert.ok(back, "the payload did not parse");
  assert.equal(back.stitch?.regions.length, 1, "the region did not survive the export");
  assert.equal(back.stitch?.matchlines.length, 1, "the matchline did not survive the export");
  assert.equal(back.stitch?.matchlines[0]?.name, "East seam", "the matchline lost its §1753 name");
  // ⚠ An explicit `false` must come back false, not be overwritten by §1757's
  // default — the same discriminating case `payloadRoundTrip.test.ts` pins on
  // the sidecar side.
  assert.equal(back.stitch?.includeMarkups, false, "an explicit includeMarkups was not carried");
});

test("⚠ a document with no stitching still round-trips, as EMPTY_STITCH", async () => {
  // The absence must be an ANSWER, not a hole: `isEmptyStitch` is what the
  // reopen path consults, and `undefined` there is what made the sidecar half
  // of this defect silent for as long as it was.
  const out = await exportAnnotatedPdf(await blank(), [], {});
  const back = await payloadOf(out);
  assert.deepEqual(back?.stitch, EMPTY_STITCH);
});
