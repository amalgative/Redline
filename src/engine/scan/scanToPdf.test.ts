import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { crc32 } from "node:zlib";
import {
  ASSUMED_PAGE,
  MAX_PAGE_PT,
  describeSizing,
  encodePng,
  scanToPdf,
  sizePage,
} from "./scanToPdf.ts";
import type { Bitmap } from "../ocr/deskew.ts";

/**
 * §H5 Phase 1 — captured pixels into PDF pages.
 *
 * ## ⚠⚠⚠ TWO INSTRUMENTS, AND MEASURING WHAT EACH ONE ACTUALLY SEES
 *
 * `CLAUDE.md`: *every defect in this project was found by a DIFFERENT INSTRUMENT
 * DISAGREEING* — and its neighbour, *a control proves an instrument can SEE;
 * nothing proves it does not see too much.* Both applied here, and the second
 * one bit.
 *
 * **pdf-lib reads back every document**: `PDFDocument.load` is asked how many
 * pages there are and how big they are, rather than this file asserting that
 * `scanToPdf` returned some bytes.
 *
 * ⚠⚠⚠ **AND WHAT `embedPng` VALIDATES WAS MEASURED, BECAUSE THE FIRST DRAFT OF
 * THIS HEADER GOT IT WRONG.** It claimed pdf-lib *"parses the signature, the
 * IHDR and the chunk CRCs, so a wrong CRC … is a throw"*. Measured 2026-09-10 by
 * corrupting one byte at a time:
 *
 * | corruption | pdf-lib |
 * |---|---|
 * | signature byte | rejected — *"The input is not a PNG file!"* |
 * | `deflate-raw` IDAT (PNG's must be zlib-wrapped) | rejected |
 * | `gzip` IDAT | rejected |
 * | **a byte inside the IDAT payload** | ⛔ **ACCEPTED** |
 * | **a chunk's CRC** | ⛔ **ACCEPTED — it does not check them at all** |
 *
 * ▶ So `embedPng` is a real instrument for the two mistakes this encoder could
 * plausibly make — a broken signature and the wrong deflate framing — and it is
 * **blind to the CRC**, which is the field with the fiddly definition (it covers
 * type + data, and *not* the length). A CRC pdf-lib accepts is one a browser or
 * Preview.app would still reject.
 *
 * ▶▶ **Hence a THIRD instrument for that one field: `node:zlib.crc32`**, an
 * implementation with nothing in common with ours, pinned against the published
 * CRC-32 check value `0xCBF43926` so it cannot silently become a second copy of
 * the same mistake.
 *
 * ⚠⚠ **A CORRUPTION TEST ON THE IHDR DIMENSIONS IS DELIBERATELY ABSENT.**
 * Flipping a byte in IHDR's height field makes the decoder allocate from the
 * declared size **before** validating anything — a 4-billion-pixel buffer and a
 * V8 fatal error that kills the runner, not a throw. It is recorded here rather
 * than asserted, because a test that aborts the process is not a test. ⚠ It is
 * not a live risk for this module (every PNG it embeds it wrote itself), but it
 * is a reason never to hand `embedPng` an untrusted image.
 */

/** A bitmap whose every pixel is a function of its position. */
function ramp(w: number, h: number): Bitmap {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      data[o] = (x * 13) % 256;
      data[o + 1] = (y * 31) % 256;
      data[o + 2] = (x + y) % 256;
      data[o + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

const near = (a: number, b: number, tol = 0.51) => Math.abs(a - b) <= tol;

/* ── the PNG encoder, checked by a parser that is not ours ────────────────── */

test("⚠⚠ the PNG this writes is one pdf-lib will parse", async () => {
  const png = await encodePng(ramp(9, 7));
  assert.deepEqual(
    [...png.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    "the PNG signature",
  );

  const doc = await PDFDocument.create();
  const embedded = await doc.embedPng(png);
  assert.equal(embedded.width, 9, "pdf-lib read the width out of OUR IHDR");
  assert.equal(embedded.height, 7);
});

/**
 * ⚠⚠⚠ **THE CRC, AGAINST AN IMPLEMENTATION THAT IS NOT OURS — because pdf-lib
 * does not check it.** Measured (see the header): a flipped CRC is ACCEPTED by
 * `embedPng`, so the encoder's fiddliest field is exactly the one the other
 * instrument is blind to. The CRC covers **type + data and NOT the length**, and
 * getting that wrong produces a file every real decoder rejects and pdf-lib
 * takes happily.
 *
 * ⚠ `node:zlib.crc32` is the third instrument, and it is itself pinned against
 * the published CRC-32 check value so it cannot quietly become a second copy of
 * our own mistake.
 */
test("⚠⚠⚠ every chunk CRC agrees with node:zlib — the field pdf-lib cannot see", async () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926, "the published CRC-32 check value");

  const png = await encodePng(ramp(9, 7));
  /* Walk the chunks: signature is 8 bytes, then [len][type][data][crc]. */
  let at = 8;
  const seen: string[] = [];
  while (at < png.length) {
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const len = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const declared = view.getUint32(at + 8 + len);
    /* ⚠ type + data, NOT the length — the whole point. */
    const computed = crc32(Buffer.from(png.subarray(at + 4, at + 8 + len)));
    assert.equal(declared, computed, `${type}'s CRC`);
    seen.push(type);
    at += 12 + len;
  }
  assert.deepEqual(seen, ["IHDR", "IDAT", "IEND"], "…over every chunk there is");

  /* ⚠⚠ THE CONTROL: the comparison can FAIL. A CRC computed over the length as
     well — the exact mistake — must not match. */
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const ihdrLen = view.getUint32(8);
  const withLength = crc32(Buffer.from(png.subarray(8, 8 + 8 + ihdrLen)));
  assert.notEqual(withLength, view.getUint32(8 + 8 + ihdrLen), "including the length must give a DIFFERENT CRC");
});

/**
 * ⚠⚠ **THE CONTROL ON `embedPng`, and it is narrower than it looks.** Corrupting
 * the signature and mis-framing the IDAT are the two mistakes this encoder could
 * plausibly make, and pdf-lib catches both. It catches neither a bad CRC nor a
 * corrupted payload — see the header, and the test above for the CRC.
 */
test("⚠⚠ pdf-lib rejects a broken signature — the control that it sees anything", async () => {
  const png = await encodePng(ramp(9, 7));
  const broken = new Uint8Array(png);
  broken[1] = broken[1]! ^ 0xff;
  const doc = await PDFDocument.create();
  await assert.rejects(async () => doc.embedPng(broken), /not a PNG/);

  /* ⚠ And the same bytes UNTOUCHED are accepted, so the rejection is about the
     corruption rather than about our PNGs in general. */
  assert.ok(await (await PDFDocument.create()).embedPng(png));
});

test("⚠ an impossible bitmap is refused rather than encoded", async () => {
  await assert.rejects(() => encodePng({ data: new Uint8ClampedArray(0), width: 0, height: 0 }), /not an image/);
  await assert.rejects(
    () => encodePng({ data: new Uint8ClampedArray(4), width: 10, height: 10 }),
    /bytes for a 10×10/,
    "a short buffer is named, not read past",
  );
});

/* ── ⚠⚠⚠ the page size, which is the point of the module ──────────────────── */

/**
 * ⚠⚠⚠ **THE MEASUREMENT THAT MAKES A TAKEOFF MEAN ANYTHING.** A capture can be
 * given any page size at all and it will LOOK right — the image fills the page
 * either way. But Set Scale calibrates against page geometry, so a photograph of
 * an ARCH-D sheet on a "one pixel, one point" page is 3840 pt — **53 inches** —
 * and every measurement taken on it is wrong by 47%, invisibly.
 */
test("⚠⚠⚠ the page is the size of the REAL SHEET, not of the pixel count", () => {
  /* 3840 px across a 36″ ARCH-D sheet is 106.67 DPI (camera.ts's table). */
  const dpi = 3840 / 36;
  const s = sizePage(ramp(384, 216), dpi);
  /* 384 px at 106.67 DPI is 3.6 inches — 259.2 pt. */
  assert.ok(near(s.widthPt, (384 / dpi) * 72), `${s.widthPt}`);
  assert.equal(s.sized, "measured");

  /* ▶ And the number that matters: a FULL 3840 px capture becomes a 36-inch
     page, not a 53-inch one. */
  const full = sizePage(ramp(3840, 2160), dpi);
  assert.ok(near(full.widthPt / 72, 36, 0.01), `${full.widthPt / 72}″, expected 36`);
  assert.notEqual(Math.round(full.widthPt), 3840, "…and emphatically not one point per pixel");
});

/**
 * ⚠⚠ **AN UNMEASURED PAGE IS MARKED, NOT GUESSED AT SILENTLY.** The page looks
 * perfectly normal; what is wrong is that a scale calibrated on it rests on
 * nothing.
 */
test("⚠⚠ a page with no DPI is fitted to a default and REPORTED as assumed", () => {
  const s = sizePage(ramp(800, 400), null);
  assert.equal(s.sized, "assumed");
  assert.ok(s.widthPt <= ASSUMED_PAGE.widthPt + 0.01 && s.heightPt <= ASSUMED_PAGE.heightPt + 0.01);
  /* ⚠ Aspect preserved — a page whose shape disagreed with its image would
     letterbox somebody's drawing. */
  assert.ok(near(s.widthPt / s.heightPt, 800 / 400, 0.001), `${s.widthPt}×${s.heightPt}`);

  for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(sizePage(ramp(10, 10), bad).sized, "assumed", `dpi ${bad}`);
  }
});

/**
 * ⚠ A capture whose DPI is implausibly low would produce a page no reader is
 * required to open — a failure that arrives long afterwards, in somebody else's
 * software.
 */
test("⚠ an impossibly large page is clamped, and says so", () => {
  const s = sizePage(ramp(4000, 2000), 1); // 4000 inches across
  assert.ok(s.clamped);
  assert.ok(s.widthPt <= MAX_PAGE_PT + 0.01, `${s.widthPt}`);
  assert.ok(near(s.widthPt / s.heightPt, 2, 0.001), "…with the aspect kept");
  assert.equal(sizePage(ramp(100, 100), 300).clamped, undefined, "an ordinary page is not flagged");
});

/* ── the document, read back by pdf-lib ───────────────────────────────────── */

test("⚠⚠ a new document has one page per capture, each the measured size", async () => {
  const dpi = 200;
  const { bytes, pages } = await scanToPdf([
    { image: ramp(400, 300), dpi },
    { image: ramp(300, 400), dpi },
  ]);
  assert.equal(pages.length, 2);

  const read = await PDFDocument.load(bytes);
  assert.equal(read.getPageCount(), 2, "pdf-lib counts what we wrote");
  const p0 = read.getPage(0).getSize();
  assert.ok(near(p0.width, (400 / dpi) * 72), `${p0.width}`);
  assert.ok(near(p0.height, (300 / dpi) * 72), `${p0.height}`);
  /* ⚠ The second is PORTRAIT — orientation comes out of the pixels, not a flag. */
  const p1 = read.getPage(1).getSize();
  assert.ok(p1.height > p1.width, `${p1.width}×${p1.height}`);
});

test("⚠ writing no pages is refused — a zero-page PDF is not a document", async () => {
  await assert.rejects(() => scanToPdf([]), /no pages/);
});

/* ⚠ The insertion tests that stood here went with `insertScanPages`, deleted the
   hour it was written when wiring the dialog found `page.insertExternal` — the
   undoable path this app already had. See `scanToPdf.ts`'s note. */

/* ── what the user is told ────────────────────────────────────────────────── */

/**
 * ⚠⚠ An "assumed" page is worth a sentence **because the consequence is
 * invisible**: the page looks normal, and what is wrong is that Set Scale on it
 * would calibrate against a size nothing measured.
 */
test("⚠⚠ an assumed page size is SAID, not left to be discovered by a takeoff", () => {
  const measured = describeSizing([{ widthPt: 1, heightPt: 1, sized: "measured" }]);
  assert.match(measured, /1 page added/);
  assert.doesNotMatch(measured, /⚠/, "nothing to warn about");

  const all = describeSizing([
    { widthPt: 1, heightPt: 1, sized: "assumed" },
    { widthPt: 1, heightPt: 1, sized: "assumed" },
  ]);
  assert.match(all, /2 pages added/);
  assert.match(all, /do not calibrate a scale/, "the consequence, not just the fact");

  const some = describeSizing([
    { widthPt: 1, heightPt: 1, sized: "measured" },
    { widthPt: 1, heightPt: 1, sized: "assumed" },
  ]);
  assert.match(some, /1 of them/, "…and it says which");
  assert.notEqual(all, some, "'all' and 'some' must not describe identically");

  assert.match(describeSizing([{ widthPt: 1, heightPt: 1, sized: "measured", clamped: true }]), /scaled down/);
});
