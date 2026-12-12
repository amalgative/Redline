import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFString } from "pdf-lib";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { markupsFromAnnots, type RawAnnot } from "./pdfAnnotImport.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_IMAGE } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_FIX = fixtureAbsent(BB_IMAGE);

/**
 * **Revu's Image markup, measured — and what we currently do with it.**
 *
 * ⚠⚠ Image was one of six tools with NO Revu-authored evidence, and the guess
 * recorded for it was WRONG. Revu does not write an image as a `/Stamp`; it
 * writes **`/Square` with `/IT /SquareImage`**, `/RD [0 0 0 0]`, `/BS /W 0`, and
 * the picture itself as an image XObject on a PRIVATE `/Image` key.
 *
 * ⚠⚠ **We import it as a `rectangle` — an INVISIBLE one.** The subtype wins, the
 * intent is ignored and the XObject is dropped, so the picture is gone; and with
 * `/BS /W 0`, no `/IC` and no intent to mark it as outline-drawn, the rectangle
 * that replaces it has no stroke either. A photograph on a consultant's drawing
 * arrives as nothing at all.
 *
 * ⚠ Pinned rather than fixed. Both directions are real work — reading the
 * XObject into our `image` markup, and writing `/Square` + `/IT /SquareImage`
 * instead of the `/Stamp` we currently emit (the same fall-through that made an
 * arc a stamp). This test states the measurement and the current loss so the
 * fix can be judged, and it FAILS the day either changes.
 */

async function importAll(path: string): Promise<Markup[]> {
  const b = new Uint8Array(readFileSync(path));
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const doc = await pdfjs.getDocument({ data: b.slice() }).promise;
  const out: Markup[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const view = page.view as number[];
    const raw = (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
    const en = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en, p - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `p${p}m${n++}`,
      layerId: null,
    });
    out.push(...markups);
  }
  await doc.loadingTask.destroy();
  return out;
}

test("⚠⚠ Revu writes an Image as /Square + /IT /SquareImage — NOT the /Stamp we assumed", { skip: NO_FIX }, async () => {
  const doc = await PDFDocument.load(readFileSync(BB_IMAGE), { throwOnInvalidObject: false });
  let found = 0;
  for (const page of doc.getPages()) {
    const arr = page.node.lookup(PDFName.of("Annots"));
    if (!(arr instanceof PDFArray)) continue;
    for (let i = 0; i < arr.size(); i++) {
      const a: unknown = arr.lookup(i);
      if (!(a instanceof PDFDict)) continue;
      const subj = a.lookup(PDFName.of("Subj"));
      if (!(subj instanceof PDFString) || subj.decodeText() !== "Image") continue;
      found++;
      assert.equal(String(a.lookup(PDFName.of("Subtype"))), "/Square", "Revu's Image is a /Square");
      assert.equal(String(a.lookup(PDFName.of("IT"))), "/SquareImage", "the intent is what says it is an image");
      /**
       * ⚠ The picture rides on a PRIVATE key, so a reader that only knows
       * `/Square` has the geometry and none of the content.
       *
       * ⚠ It is an image XObject, i.e. a **STREAM** — its keys live on `.dict`,
       * not on the object. Testing `instanceof PDFDict` finds nothing and reads
       * as "Revu wrote no image", which is the opposite of what is there.
       */
      const raw = a.lookup(PDFName.of("Image"));
      const img = raw instanceof PDFRawStream ? raw.dict : raw instanceof PDFDict ? raw : undefined;
      assert.ok(img, "no /Image XObject — the picture is not on the annotation");
      assert.equal(String(img.lookup(PDFName.of("Subtype"))), "/Image");
      assert.ok((img.lookup(PDFName.of("Width")) as unknown as { asNumber(): number }).asNumber() > 0);
    }
  }
  assert.equal(found, 1, "the fixture should carry exactly one Revu Image markup");
});

test("✅ CLOSED — it imports as an IMAGE, with the picture recovered", { skip: NO_FIX }, async () => {
  /**
   * ⚠⚠ This test used to assert the DEFECT — "it imports as a rectangle, and the
   * picture is gone" — and said to delete itself when that closed. It failed the
   * moment the import landed, which is the whole reason it was written that way.
   *
   * ⚠ The bitmap is recovered by re-wrapping the PDF's Flate stream as a PNG
   * `IDAT` **verbatim**: a `/FlateDecode` image with `/Predictor 15` at 8 bits is
   * already PNG-filtered scanlines, so nothing is decompressed or re-encoded and
   * the result is pixel-identical to what Revu placed. `pdfImage.ts` has the
   * reasoning and the guards that keep it safe.
   */
  const markups = await importAll(BB_IMAGE);
  const img = markups.filter((m) => m.subject === "Image");
  assert.equal(img.length, 1, "the scan is vacuous — no markup came back with /Subj (Image)");
  assert.equal(img[0].type, "image", "Revu's Image did not come back as an image markup");
  const src = (img[0] as { src?: string }).src ?? "";
  assert.match(src, /^data:image\/png;base64,/, "no bitmap on the recovered markup");
  // ⚠ Decoded and checked as a real PNG, not merely non-empty: a truncated or
  // mis-framed re-wrap still base64-encodes to a plausible-looking string.
  const png = Buffer.from(src.split(",")[1], "base64");
  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG", "the recovered bytes are not a PNG");
  assert.equal(png.readUInt32BE(16), 248, "the PNG's IHDR width is not Revu's /Width");
  assert.equal(png.readUInt32BE(20), 168, "the PNG's IHDR height is not Revu's /Height");
  // ⚠ IEND is length(4) + "IEND"(4) + CRC(4), so the TYPE is the second four
  // bytes from the end. Reading the last four reads the checksum.
  assert.equal(png.subarray(png.length - 8, png.length - 4).toString("latin1"), "IEND",
    "the PNG has no IEND — it is truncated");
});

test("⚠⚠ an image survives OUR OWN round trip — /Square + /IT /SquareImage, not /Stamp", async () => {
  /**
   * The other half. Our own `image` fell through `subtypeFor` to `/Stamp`, the
   * same fall-through that made an arc one — so Revu saw a stamp with a picture
   * on it, and a payload-less copy lost the markup entirely because nothing here
   * imports a `/Stamp`.
   *
   * ⚠ A 1×1 PNG is enough: what is under test is the KEYS and the recovery, not
   * the bitmap's content, and a tiny one keeps the assertion about framing.
   */
  const PNG_1x1 =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const m = {
    id: "img", page: 0, layerId: null, type: "image", subject: "Image", src: PNG_1x1,
    x: 100, y: 200, width: 120, height: 80,
    author: "t", createdAt: 0, strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
  } as unknown as Markup;

  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const blank = await doc.save();
  const out = await exportAnnotatedPdf(
    blank.buffer.slice(blank.byteOffset, blank.byteOffset + blank.byteLength) as ArrayBuffer,
    [m], { markupOutput: "annotations" },
  );

  const written = await PDFDocument.load(out);
  const a = written.getPages()[0].node.Annots()!.lookup(0, PDFDict)!;
  assert.equal(String(a.lookup(PDFName.of("Subtype"))), "/Square", "still a /Stamp — Revu cannot read it as an image");
  assert.equal(String(a.lookup(PDFName.of("IT"))), "/SquareImage");
  assert.ok(a.lookup(PDFName.of("Image")), "no /Image XObject — the intent would be unbacked");

  // ⚠ And back in through the real importer: an image, with a bitmap.
  const { writeFileSync } = await import("node:fs");
  const tmp = `${process.env.TMPDIR ?? "/tmp"}/amed-image-roundtrip-${process.pid}.pdf`;
  writeFileSync(tmp, out);
  const back = (await importAll(tmp)).filter((x) => x.type === "image");
  assert.equal(back.length, 1, "our own image did not come back as an image");
  assert.match((back[0] as { src?: string }).src ?? "", /^data:image\/png;base64,/, "the bitmap did not survive our own save");
});

/* ── ALPHA: the transparency that used to be dropped on the way back in ──── */

/** PNG chunk framing, so the fixture's pixels are stated here rather than hidden in base64. */
function png(pixels: number[][], w: number, h: number): string {
  const table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  const crc = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (kind: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = kind.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const raw = new Uint8Array((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; for (let x = 0; x < w; x++) raw.set(pixels[y * w + x], y * (w * 4 + 1) + 1 + x * 4); }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 6;
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return `data:image/png;base64,${Buffer.from(out).toString("base64")}`;
}

/** Read a PNG data URL back to RGBA pixels. ⚠ Both ends write filter 0, so this is a copy. */
function rgba(dataUrl: string): { type: number; px: number[][] } {
  const b = Buffer.from(dataUrl.split(",")[1], "base64");
  let at = 8; let head: { w: number; h: number; type: number } | null = null; const idat: Buffer[] = [];
  while (at < b.length) {
    const len = b.readUInt32BE(at); const kind = b.subarray(at + 4, at + 8).toString("latin1");
    const data = b.subarray(at + 8, at + 8 + len);
    if (kind === "IHDR") head = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), type: data[9] };
    if (kind === "IDAT") idat.push(Buffer.from(data));
    at += 12 + len;
  }
  assert.ok(head);
  const ch = head.type === 6 ? 4 : head.type === 2 ? 3 : head.type === 4 ? 2 : 1;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = head.w * ch; const px: number[][] = [];
  for (let y = 0; y < head.h; y++) {
    assert.equal(raw[y * (stride + 1)], 0, "the importer wrote a filter type it does not emit");
    for (let x = 0; x < head.w; x++) px.push([...raw.subarray(y * (stride + 1) + 1 + x * ch, y * (stride + 1) + 1 + (x + 1) * ch)]);
  }
  return { type: head.type, px };
}

test("⚠⚠ a TRANSPARENT image survives our own round trip — pixel for pixel, alpha included", async () => {
  /**
   * The half `exportAnnotatedPdf` already did and the importer threw away.
   * pdf-lib's `embedPng` splits a source PNG into RGB samples plus a `/SMask`;
   * `recoverPdfImage` read the base and ignored the mask, so a transparent
   * cut-out came back as an opaque rectangle of picture — **measured before the
   * fix: IHDR colour type 2.**
   *
   * ⚠ The oracle is the PIXELS, not the colour type. A type-6 PNG whose alpha
   * channel is stride-shifted by one byte is still type 6, still decodes, and is
   * wrong everywhere — the exact class of failure the arc hairline was, where
   * every test passed and the drawing was wrong.
   *
   * ⚠ 0-alpha, 128-alpha and 255-alpha all appear. A merge that wrote a constant
   * (or that swapped the mask for `255 - mask`) passes on any single value.
   */
  const IN = [[255, 0, 0, 255], [0, 0, 0, 0], [0, 0, 255, 128], [0, 255, 0, 255]];
  const src = png(IN, 2, 2);

  const m = {
    id: "img", page: 0, layerId: null, type: "image", subject: "Image", src,
    x: 100, y: 200, width: 120, height: 80,
    author: "t", createdAt: 0, strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
  } as unknown as Markup;

  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const blank = await doc.save();
  const out = await exportAnnotatedPdf(
    blank.buffer.slice(blank.byteOffset, blank.byteOffset + blank.byteLength) as ArrayBuffer,
    [m], { markupOutput: "annotations" },
  );

  // ⚠ The export must actually have written a mask, or the import has nothing
  // to recover and this test would pass by proving the picture is opaque twice.
  const written = await PDFDocument.load(out);
  const a = written.getPages()[0].node.Annots()!.lookup(0, PDFDict)!;
  const ref = a.get(PDFName.of("Image"));
  const xobj = ref instanceof PDFRef ? written.context.lookup(ref) : ref;
  assert.ok(xobj instanceof PDFRawStream, "no /Image XObject");
  assert.ok(xobj.dict.get(PDFName.of("SMask")), "the export wrote no /SMask — nothing to re-import");

  const { writeFileSync } = await import("node:fs");
  const tmp = `${process.env.TMPDIR ?? "/tmp"}/amed-image-alpha-${process.pid}.pdf`;
  writeFileSync(tmp, out);
  const back = (await importAll(tmp)).filter((x) => x.type === "image");
  assert.equal(back.length, 1, "the image did not come back as an image");

  const got = rgba((back[0] as { src?: string }).src ?? "");
  assert.equal(got.type, 6, "came back RGB — the /SMask was dropped, which is the defect this closes");
  assert.deepEqual(got.px, IN, "the picture came back, and the transparency did not");
});

test("⚠⚠ Revu's own Image HAS an /SMask, and every sample of it is 255", { skip: NO_FIX }, async () => {
  /**
   * The fact that would mislead the next reader. `BB_image.pdf`'s picture
   * carries a soft mask — so "does the file have an `/SMask`" is not the
   * question — and its **41 664 samples are every one opaque**. Revu writes one
   * because the source PNG had an alpha channel, not because anything in the
   * image is transparent.
   *
   * ⚠⚠ **So "verified against Revu's fixture" would be the WRONG sentence for
   * this feature.** This file proves the DECODE — its RGB comes back
   * byte-identical through `unfilterPng`, on a `/Predictor 15` base — and it
   * proves nothing whatever about alpha, having none to lose. The transparency
   * claim rests on the round-trip test above, which builds its own.
   *
   * ⚠ The assertion is that the recovered image is UNCHANGED by the alpha work:
   * still colour type 2, because merging an opaque mask costs a third more
   * bytes and gives up the verbatim `IDAT` path for a picture nobody can tell
   * apart.
   */
  const doc = await PDFDocument.load(readFileSync(BB_IMAGE));
  let masks = 0;
  let streamBytes: Uint8Array | null = null;
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      // ⚠ Annotated `unknown` rather than inferred: `context.lookup` is
      // generic over a recursive object graph, and `tsc -p tsconfig.test.json`
      // (stricter than a bare `--noEmit` here) calls the inference circular.
      const a: PDFDict | undefined = annots.lookup(i, PDFDict);
      const ref: unknown = a?.get(PDFName.of("Image"));
      if (!ref) continue;
      const xobj: unknown = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
      if (!(xobj instanceof PDFRawStream)) continue;
      const sref: unknown = xobj.dict.get(PDFName.of("SMask"));
      assert.ok(sref, "Revu's Image no longer carries an /SMask — the note below is about a file that changed");
      streamBytes = xobj.getContents();
      masks++;
    }
  }
  assert.equal(masks, 1, "the fixture's one masked Image was not found — this test is looking at nothing");

  const img = (await importAll(BB_IMAGE)).find((x) => x.type === "image");
  assert.ok(img, "Revu's Image did not import as an image");
  const url = (img as { src?: string }).src ?? "";
  const b = Buffer.from(url.split(",")[1] ?? "", "base64");
  assert.equal(b[25], 2, "an all-opaque mask was merged anyway — a third more bytes for nothing");

  /**
   * ⚠ And the payload is still Revu's OWN BYTES — the verbatim `IDAT` copy,
   * asserted directly rather than through any filtering arithmetic. This is the
   * fast path the module is built around: a `/Predictor 15` PDF stream IS a PNG
   * `IDAT`, and merging alpha is the one thing that gives it up.
   *
   * ⚠ It is also why `rgba()` cannot read this image at all: that helper assumes
   * filter type 0 on every row, and Revu's rows use `Up` among others.
   */
  const idat = (() => {
    let at = 8;
    while (at < b.length) {
      const len = b.readUInt32BE(at);
      if (b.subarray(at + 4, at + 8).toString("latin1") === "IDAT") return b.subarray(at + 8, at + 8 + len);
      at += 12 + len;
    }
    return null;
  })();
  assert.ok(idat, "the recovered PNG has no IDAT");
  assert.ok(streamBytes, "the fixture's image stream was not captured");
  assert.deepEqual(
    Buffer.from(idat),
    Buffer.from(streamBytes),
    "the picture was re-encoded — the verbatim path was given up for a mask that carries nothing",
  );
});
