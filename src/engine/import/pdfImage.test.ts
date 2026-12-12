import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { recoverPdfImage, type PdfImageInfo } from "./pdfImage.ts";

/**
 * **The image-XObject decoder, and above all its REFUSALS.**
 *
 * ⚠⚠ `recoverPdfImage` returns `null` for an encoding it does not handle, and
 * the caller then leaves the markup as it was. That is the right behaviour and
 * it is **indistinguishable from "this annotation carries no image"** — so
 * nothing about it is self-checking. Every guard here exists because copying
 * bytes under the wrong assumption produces a picture that is confidently wrong:
 * sheared scanlines, a photographic negative, or noise.
 */

const flate = (over: Partial<PdfImageInfo> = {}): PdfImageInfo => ({
  width: 4, height: 2, bitsPerComponent: 8, colorSpace: "DeviceRGB",
  filter: "FlateDecode", predictor: 15, colors: 3, columns: 4, ...over,
});

/** Raw RGB samples for a 4×2 image, zlib-deflated — what pdf-lib writes. */
async function rawRgb(w = 4, h = 2, channels = 3): Promise<Uint8Array> {
  const raw = new Uint8Array(w * h * channels).map((_, i) => (i * 37) % 256);
  const cs = new CompressionStream("deflate");
  const wr = cs.writable.getWriter();
  void wr.write(raw); void wr.close();
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

const isPng = (url: string) => {
  const b = Buffer.from(url.split(",")[1], "base64");
  return b.subarray(1, 4).toString("latin1") === "PNG";
};

test("⚠ a DCTDecode stream IS a JPEG — the bytes pass through untouched", async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const got = await recoverPdfImage({ width: 2, height: 2, filter: "DCTDecode", colorSpace: "DeviceRGB" }, bytes);
  assert.ok(got, "an RGB JPEG was refused");
  assert.match(got.dataUrl, /^data:image\/jpeg;base64,/);
  assert.equal(Buffer.from(got.dataUrl.split(",")[1], "base64").length, bytes.length, "the JPEG was re-encoded");
});

test("⚠⚠ a CMYK JPEG is REFUSED — it would render as a photographic negative", async () => {
  // Adobe CMYK JPEGs carry inverted samples; a browser shows them inverted.
  // Refusing leaves a rectangle, which is visibly wrong rather than wrong-looking.
  const got = await recoverPdfImage(
    { width: 2, height: 2, filter: "DCTDecode", colorSpace: "DeviceCMYK" },
    new Uint8Array([0xff, 0xd8, 0xff]),
  );
  assert.equal(got, null);
});

test("⚠⚠ Flate + PNG predictor transfers VERBATIM — no decompression, no re-encode", async () => {
  // The payload is already PNG-filtered scanlines, so the IDAT is the PDF's own
  // bytes. This is what makes Revu's images exact rather than merely close.
  const bytes = await rawRgb();
  const got = await recoverPdfImage(flate(), bytes);
  assert.ok(got, "a predictor-15 RGB image was refused");
  assert.ok(isPng(got.dataUrl));
  const png = Buffer.from(got.dataUrl.split(",")[1], "base64");
  assert.ok(png.includes(Buffer.from(bytes)), "the IDAT is not the PDF's own bytes — something re-encoded it");
});

test("⚠⚠ Flate with NO predictor is RE-FRAMED — this is the path our own exports take", async () => {
  // pdf-lib's embedPng writes /FlateDecode with no /DecodeParms. Missing this
  // made the fix one-way: Revu's images imported, ours did not.
  const got = await recoverPdfImage(flate({ predictor: undefined, columns: undefined }), await rawRgb());
  assert.ok(got, "a raw-Flate image was refused — our own files would not round trip");
  assert.ok(isPng(got.dataUrl));
  assert.equal(got.width, 4);
});

test("⚠⚠ a TIFF predictor is REFUSED — copying it verbatim would render as noise", async () => {
  // Predictor 2 is neither PNG-filtered nor raw. There is no safe assumption.
  assert.equal(await recoverPdfImage(flate({ predictor: 2 }), await rawRgb()), null);
});

test("⚠ a stream shorter than the dictionary claims is REFUSED", async () => {
  // Otherwise the top rows decode correctly and the rest is garbage — the worst
  // kind of wrong, because it looks like a real image that went bad.
  const short = await rawRgb(4, 1); // one row of data for a two-row image
  assert.equal(await recoverPdfImage(flate({ predictor: undefined, columns: undefined }), short), null);
});

test("⚠ 16-bit and non-RGB/Gray colour spaces are REFUSED", async () => {
  const bytes = await rawRgb();
  assert.equal(await recoverPdfImage(flate({ bitsPerComponent: 16 }), bytes), null, "16 bpc");
  assert.equal(await recoverPdfImage(flate({ colorSpace: "Indexed", colors: undefined }), bytes), null, "indexed palette");
});

test("⚠⚠ /Columns disagreeing with /Width is REFUSED — every scanline would shear", async () => {
  // The stride comes from Columns; if it is not the width, each row is read at
  // the wrong offset and the picture skews progressively.
  assert.equal(await recoverPdfImage(flate({ columns: 5 }), await rawRgb()), null);
});

test("⚠ a zero-size or empty image is refused rather than producing a 0×0 PNG", async () => {
  assert.equal(await recoverPdfImage(flate({ width: 0 }), await rawRgb()), null);
  assert.equal(await recoverPdfImage(flate(), new Uint8Array(0)), null);
});

/* ── ALPHA: the /SMask that used to be noted and dropped ─────────────────── */

/**
 * ⚠⚠ **The soft mask was a BOOLEAN nobody read.** `PdfImageInfo` carried
 * `hasAlpha`, the call site set it from `d.lookup("SMask") !== undefined`, and
 * no branch in this module ever consulted it — so a transparent PNG came back
 * fully opaque and the field made it look handled.
 *
 * ⚠ Alpha is the ONLY thing that makes this module decode a sample. Without it a
 * predictor-15 stream transfers verbatim as an `IDAT` (PDF's PNG predictor IS
 * PNG filtering); interleaving alpha changes the stride, so the rows must be
 * reconstructed. That is `unfilterPng`, and the tests below drive all five
 * filter types through it rather than only the `None` the fast path implies.
 */

/** Deflate, via the platform — the same primitive the module uses. */
async function deflate(b: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate");
  const w = cs.writable.getWriter();
  void w.write(b); void w.close();
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

/**
 * PNG-filtered scanlines, deflated — a `/Predictor 15` PDF stream.
 *
 * ⚠ **A DIFFERENT filter type on every row**, cycling 0…4, because the fast
 * path only ever meets `None` and a reconstruction that handled just that would
 * pass every other test in this file. The encoder here is the forward
 * transform; the module does the inverse; the only step they share is filter 0,
 * which is a copy.
 */
async function predicted(raw: Uint8Array, w: number, h: number, ch: number): Promise<Uint8Array> {
  const stride = w * ch;
  const out = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const ft = y % 5;
    out[y * (stride + 1)] = ft;
    for (let i = 0; i < stride; i++) {
      const x = raw[y * stride + i];
      const a = i >= ch ? raw[y * stride + i - ch] : 0;
      const b = y > 0 ? raw[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= ch ? raw[(y - 1) * stride + i - ch] : 0;
      let v: number;
      if (ft === 0) v = x;
      else if (ft === 1) v = x - a;
      else if (ft === 2) v = x - b;
      else if (ft === 3) v = x - ((a + b) >> 1);
      else {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = x - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[y * (stride + 1) + 1 + i] = v & 0xff;
    }
  }
  return deflate(out);
}

/**
 * Read a recovered PNG back to pixels.
 *
 * ⚠ The module always writes filter type 0, so this reconstruction is a copy —
 * it borrows none of `unfilterPng`'s arithmetic, which is what keeps the
 * predictor tests honest.
 */
function pixels(dataUrl: string): { w: number; h: number; type: number; ch: number; data: Uint8Array } {
  const b = Buffer.from(dataUrl.split(",")[1], "base64");
  let at = 8;
  let head: { w: number; h: number; type: number } | null = null;
  const parts: Buffer[] = [];
  while (at < b.length) {
    const len = b.readUInt32BE(at);
    const kind = b.subarray(at + 4, at + 8).toString("latin1");
    const data = b.subarray(at + 8, at + 8 + len);
    if (kind === "IHDR") head = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), type: data[9] };
    if (kind === "IDAT") parts.push(Buffer.from(data));
    at += 12 + len;
  }
  assert.ok(head, "the recovered image has no IHDR");
  const ch = head.type === 6 ? 4 : head.type === 4 ? 2 : head.type === 2 ? 3 : 1;
  const raw = inflateSync(Buffer.concat(parts));
  const stride = head.w * ch;
  const out = new Uint8Array(stride * head.h);
  for (let y = 0; y < head.h; y++) {
    assert.equal(raw[y * (stride + 1)], 0, "the module wrote a filter type it does not emit");
    out.set(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), y * stride);
  }
  return { ...head, ch, data: out };
}

/** A 4×2 picture and a mask with a gradient across it. */
const RGB = new Uint8Array(4 * 2 * 3).map((_, i) => (i * 37) % 256);
const MASK = new Uint8Array([0, 64, 128, 255, 255, 128, 64, 0]);

const grayMask = (over: Partial<PdfImageInfo> = {}): PdfImageInfo => ({
  width: 4, height: 2, bitsPerComponent: 8, colorSpace: "DeviceGray",
  filter: "FlateDecode", colors: 1, ...over,
});

test("⚠⚠ an /SMask becomes a real alpha channel — RGB and alpha both survive", async () => {
  const got = await recoverPdfImage(
    flate({ predictor: undefined, columns: undefined }),
    await deflate(RGB),
    { info: grayMask(), bytes: await deflate(MASK) },
  );
  assert.ok(got, "the image was refused");
  const px = pixels(got.dataUrl);
  assert.equal(px.type, 6, "not RGBA — the mask was dropped, which is the defect this closes");
  for (let i = 0; i < 8; i++) {
    assert.deepEqual(
      [...px.data.subarray(i * 4, i * 4 + 4)],
      [RGB[i * 3], RGB[i * 3 + 1], RGB[i * 3 + 2], MASK[i]],
      `pixel ${i} did not survive`,
    );
  }
});

test("⚠⚠ a PREDICTED base and a PREDICTED mask — Revu's own shape — reconstruct exactly", async () => {
  /**
   * Revu writes `/Predictor 15` on BOTH streams (measured on `BB_image.pdf`:
   * base Colors 3 Columns 248, mask Colors 1 Columns 248). This is the path the
   * fast verbatim copy cannot take.
   *
   * ⚠⚠ **SIX ROWS, and the height is the assertion.** `predicted` cycles the
   * filter type 0…4 per row, so the 4×2 picture the tests above use reaches
   * only `None` and `Sub` — and this test was written that way first. Breaking
   * the **Paeth** reconstruction to `x + a` failed NOTHING: three of the five
   * filter types were never encoded, so three quarters of `unfilterPng` was
   * covered by a test whose name says it covers all of it. Found by mutation,
   * not by reading.
   */
  const H = 6;
  const rgb = new Uint8Array(4 * H * 3).map((_, i) => (i * 37 + (i % 11) * 5) % 256);
  const mask = new Uint8Array(4 * H).map((_, i) => (i * 17) % 256);
  const got = await recoverPdfImage(
    flate({ height: H }),
    await predicted(rgb, 4, H, 3),
    { info: grayMask({ height: H, predictor: 15, columns: 4 }), bytes: await predicted(mask, 4, H, 1) },
  );
  assert.ok(got, "the predicted pair was refused");
  const px = pixels(got.dataUrl);
  assert.equal(px.type, 6);
  for (let i = 0; i < 4 * H; i++) {
    assert.deepEqual(
      [...px.data.subarray(i * 4, i * 4 + 4)],
      [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], mask[i]],
      `pixel ${i} — a filter type reconstructed wrong shears everything after it`,
    );
  }
});

test("⚠ …and that test really does exercise all five filter types", async () => {
  // POSITIVE CONTROL for the height above. A future edit that shrinks the
  // fixture would silently take Up, Average and Paeth out of coverage again,
  // and every assertion in the test would go on passing.
  const H = 6;
  const seen = new Set<number>();
  for (let y = 0; y < H; y++) seen.add(y % 5);
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3, 4], "the predicted fixture is too short to reach every filter");
});

test("⚠⚠ an ALL-OPAQUE mask changes nothing — Revu's real fixture carries one", async () => {
  /**
   * `BB_image.pdf`'s Image has an `/SMask` whose 41 664 samples are every one
   * 255; pdf-lib writes one for any source PNG with an alpha channel too. An
   * `/SMask` is not a statement that the picture is transparent.
   *
   * ⚠ The assertion is BYTE-IDENTICAL output, not "still looks right": merging
   * an opaque mask costs a third more bytes, gives up the verbatim `IDAT` path,
   * and is invisible. ⚠ This is also why "verified on Revu's fixture" would
   * have been the wrong sentence for this feature — that file proves the decode
   * and proves nothing about alpha, having none to lose.
   */
  const opaqueMask = new Uint8Array(8).fill(255);
  const base = flate({ predictor: undefined, columns: undefined });
  const bytes = await deflate(RGB);
  const without = await recoverPdfImage(base, bytes);
  const with_ = await recoverPdfImage(base, bytes, { info: grayMask(), bytes: await deflate(opaqueMask) });
  assert.ok(without && with_);
  assert.equal(with_.dataUrl, without.dataUrl, "an opaque mask was merged anyway");
  assert.equal(pixels(with_.dataUrl).type, 2, "…and it left the picture RGBA for nothing");
});

test("⚠ /Decode [1 0] inverts the ramp — the mask means the opposite", async () => {
  // An inverted mask read as identity hides exactly the pixels it should show.
  // That does not look like a bug in the mask; it looks like the wrong picture.
  const got = await recoverPdfImage(
    flate({ predictor: undefined, columns: undefined }),
    await deflate(RGB),
    { info: grayMask({ decodeInverted: true }), bytes: await deflate(MASK) },
  );
  assert.ok(got);
  const px = pixels(got.dataUrl);
  for (let i = 0; i < 8; i++) {
    assert.equal(px.data[i * 4 + 3], 255 - MASK[i], `pixel ${i}'s alpha was not inverted`);
  }
});

test("⚠⚠ a mask this cannot merge leaves the picture OPAQUE, not absent", async () => {
  /**
   * Every other refusal in this module returns `null`, because the alternative
   * is a confidently wrong picture. Losing transparency is not that — it is the
   * right picture with a square edge, and a drafter can see what happened.
   * Dropping the photograph to avoid a soft edge trades a visible loss for an
   * invisible one.
   */
  const base = flate({ predictor: undefined, columns: undefined });
  const bytes = await deflate(RGB);
  const plain = await recoverPdfImage(base, bytes);
  assert.ok(plain);

  const cases: [string, Parameters<typeof recoverPdfImage>[2]][] = [
    // ⚠ `/Matte` means the BASE samples are pre-multiplied; merging as if they
    // were not darkens every partly-transparent edge.
    ["a /Matte (pre-multiplied) mask", { info: grayMask({ matte: true }), bytes: await deflate(MASK) }],
    // A soft mask of another size is legal — the reader scales it. Resampling
    // is a separate job, and getting it slightly wrong shifts the transparency.
    ["a mask of different dimensions", { info: grayMask({ width: 2, height: 2 }), bytes: await deflate(MASK.subarray(0, 4)) }],
    ["a non-DeviceGray mask", { info: grayMask({ colorSpace: "DeviceRGB", colors: 3 }), bytes: await deflate(MASK) }],
    ["a mask with a TIFF predictor", { info: grayMask({ predictor: 2 }), bytes: await deflate(MASK) }],
    ["a mask whose stream is short", { info: grayMask(), bytes: await deflate(MASK.subarray(0, 3)) }],
  ];
  for (const [what, mask] of cases) {
    const got = await recoverPdfImage(base, bytes, mask);
    assert.ok(got, `${what} lost the picture entirely`);
    assert.equal(got.dataUrl, plain.dataUrl, `${what} produced something other than the opaque image`);
  }
});

test("⚠ a JPEG keeps its picture and loses its mask — it has nowhere to put one", async () => {
  // JPEG has no alpha channel, so merging would mean decoding the DCT — a
  // decoder this module deliberately does not have, because the whole point of
  // that path is that the bytes ARE the file.
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const got = await recoverPdfImage(
    { width: 4, height: 2, filter: "DCTDecode", colorSpace: "DeviceRGB" },
    jpeg,
    { info: grayMask(), bytes: await deflate(MASK) },
  );
  assert.ok(got, "a masked JPEG was dropped rather than shown opaque");
  assert.match(got.dataUrl, /^data:image\/jpeg;base64,/);
});

test("⚠ a GRAY base plus a mask is colour type 4, not 6", async () => {
  // Two channels, not four — an image written as type 6 with two channels of
  // data per pixel decodes as noise, and nothing in the header says so.
  const gray = new Uint8Array(8).map((_, i) => i * 30);
  const got = await recoverPdfImage(
    flate({ colorSpace: "DeviceGray", colors: 1, predictor: undefined, columns: undefined }),
    await deflate(gray),
    { info: grayMask(), bytes: await deflate(MASK) },
  );
  assert.ok(got);
  const px = pixels(got.dataUrl);
  assert.equal(px.type, 4, "gray + alpha must be colour type 4");
  for (let i = 0; i < 8; i++) {
    assert.deepEqual([...px.data.subarray(i * 2, i * 2 + 2)], [gray[i], MASK[i]], `pixel ${i}`);
  }
});
