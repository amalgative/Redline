#!/usr/bin/env node
/**
 * Generate `fixtures/thumb.pdf` — a sheet carrying a real page `/Thumb`.
 *
 * ## ⚠⚠ WHY THIS HAS TO EXIST AT ALL
 *
 * `applyRedactions` strips a page's `/Thumb` (2026-09-11, the owner's ruling) because
 * a thumbnail is a raster of the WHOLE page and therefore a picture of whatever
 * a mark covered. **Nothing in `fixtures/` has one** — measured the same day:
 * `/Thumb` is on 0 of 160 pages there, the 86-page bid set included. So the
 * panel sentence that reports the strip could not be rendered by any document
 * this repo owns, and rule 81 would have had nothing to drive.
 *
 * ⚠⚠ **THE RASTER IS AN ASCII MARKER, AND THAT IS THE POINT.** A `/Thumb`'s
 * samples are arbitrary bytes, so this one spells `THUMBRASTER` over and over —
 * which makes it a **searchable discriminator in the saved file**. A probe can
 * then assert the bytes are present BEFORE the redaction and absent after,
 * instead of only reading what the panel claims.
 * ⚠⚠⚠ Without that, the check is the vacuous one this fix nearly shipped on: a
 * payload that was never a searchable byte string reads as "gone" both times.
 * ⚠ Hence **no filter** on the stream. A deflated thumbnail cannot discriminate
 * anything, and pdf-lib would compress it given the chance.
 *
 * ⚠ Deterministic: pinned dates and a computed raster, so re-running never
 * produces a diff. Same rule as `make-links-fixture.mjs`.
 *
 *     node --import tsx tools/make-thumb-fixture.mjs
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PDFDocument, PDFName, PDFNumber, PDFRawStream, StandardFonts } from "pdf-lib";

/** ⚠ The searchable marker in the thumbnail's samples, so a probe can find it. */
export const THUMB_MARKER = "THUMBRASTER";
/** The words on the page, so a probe knows what to cover and what to look for. */
export const BODY = "The thumbnail shows this line as pixels.";

const THUMB_W = 44;
const THUMB_H = 20;

export async function buildThumbFixture() {
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);

  page.drawText("Amalgative Redline — /Thumb fixture", { x: 54, y: 720, size: 16, font });
  page.drawText(BODY, { x: 54, y: 680, size: 12, font });
  page.drawText("A second line, so a mark over the first proves it was the mark.", {
    x: 54, y: 656, size: 10, font,
  });

  /* ⚠ `PDFRawStream` with no /Filter: the samples reach the file verbatim, which
     is what makes them a discriminator. `ctx.stream` would let pdf-lib deflate. */
  const samples = new Uint8Array(THUMB_W * THUMB_H);
  const marker = new TextEncoder().encode(THUMB_MARKER);
  for (let i = 0; i < samples.length; i++) samples[i] = marker[i % marker.length];

  const ctx = doc.context;
  const thumb = ctx.register(
    PDFRawStream.of(
      ctx.obj({
        Type: PDFName.of("XObject"),
        Subtype: PDFName.of("Image"),
        Width: PDFNumber.of(THUMB_W),
        Height: PDFNumber.of(THUMB_H),
        ColorSpace: PDFName.of("DeviceGray"),
        BitsPerComponent: PDFNumber.of(8),
      }),
      samples,
    ),
  );
  page.node.set(PDFName.of("Thumb"), thumb);

  /* ⚠ `useObjectStreams: false` — a thumbnail inside a compressed object stream
     is not a searchable byte string either, and the whole fixture turns vacuous
     without anything failing. */
  return await doc.save({ useObjectStreams: false });
}

/**
 * ⚠ `pathToFileURL`, not a template literal — this checkout's path contains a
 * space, which percent-encodes in a URL, so the main-module check would always
 * be false and the generator would silently do nothing. Same trap as
 * `make-links-fixture.mjs`, and the reason is recorded there too.
 */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = fileURLToPath(new URL("../fixtures/thumb.pdf", import.meta.url));
  const bytes = await buildThumbFixture();
  writeFileSync(out, bytes);
  const present = Buffer.from(bytes).includes(THUMB_MARKER);
  /* ⚠⚠ ASSERT THE DISCRIMINATOR IS IN THE OUTPUT. A generator that emits a
     thumbnail nobody can search for produces a fixture whose probe passes by
     vacuity — and the pass is indistinguishable from a real one. */
  if (!present) {
    console.error(`⛔ ${THUMB_MARKER} is NOT in the saved bytes — the fixture would be vacuous`);
    process.exit(1);
  }
  console.log(`wrote ${out} (${bytes.length} bytes, /Thumb ${THUMB_W}×${THUMB_H}, marker present)`);
}
