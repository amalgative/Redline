/**
 * Recovering a PDF image XObject as a data URL, for `ImageMarkup.src`.
 *
 * ⚠⚠ **Why this exists.** Revu writes an Image markup as `/Square` +
 * `/IT /SquareImage` with the picture on a private `/Image` key. Without a way
 * to turn that XObject back into a data URL the intent is unusable, and a
 * photograph on a consultant's drawing imported as an empty rectangle.
 *
 * ⚠⚠ **THE FLATE PATH COPIES BYTES AND DECOMPRESSES NOTHING, and that is not a
 * shortcut — it is what the two formats have in common.** A PDF image with
 * `/Filter /FlateDecode` and `/DecodeParms /Predictor 15` is zlib-compressed
 * scanlines each preceded by a filter byte. **That is precisely a PNG `IDAT`
 * payload.** So an 8-bit RGB or Gray image of that shape becomes a PNG by
 * writing `IHDR`, the stream's bytes VERBATIM as `IDAT`, and `IEND`. Verified
 * against Revu's own output: the recovered PNG is pixel-identical to the file
 * that was placed.
 *
 * ⚠ The guards below are what make that safe. `Predictor` must be ≥ 10 (the PNG
 * family); a TIFF predictor or none means the bytes are NOT PNG-filtered and a
 * verbatim copy would render as noise. `Columns` must equal the width and
 * `Colors` the colour space, or the row stride disagrees and every scanline
 * shears.
 */

/** A decoded picture, ready for `ImageMarkup.src`. */
export interface RecoveredImage {
  dataUrl: string;
  width: number;
  height: number;
}

/** The XObject fields this needs, lifted so the decoder takes no PDF library. */
export interface PdfImageInfo {
  width: number;
  height: number;
  bitsPerComponent?: number;
  /** `DeviceRGB` / `DeviceGray` / … , without the leading slash. */
  colorSpace?: string;
  /** `FlateDecode` / `DCTDecode` / … , without the leading slash. */
  filter?: string;
  predictor?: number;
  colors?: number;
  columns?: number;
  /**
   * `/Decode [1 0]` on a soft mask — the alpha ramp runs the other way.
   *
   * ⚠ Cheap to honour and expensive to ignore: an inverted mask read as
   * identity hides exactly the pixels it should show, which does not look like
   * a bug in the mask, it looks like the wrong picture.
   */
  decodeInverted?: boolean;
  /**
   * `/Matte` is present on the soft mask — the BASE samples are pre-multiplied
   * against it. Merging them as if they were not darkens every partly-
   * transparent edge, so this refuses the merge instead.
   */
  matte?: boolean;
}

/**
 * The `/SMask` XObject beside a base image — a `DeviceGray` picture whose
 * samples ARE the alpha channel (ISO 32000-1 §8.9.5.4).
 *
 * ⚠⚠ **This used to be a boolean called `hasAlpha`, and nothing read it.** The
 * field was set at the call site from `d.lookup("SMask") !== undefined`, passed
 * in, and never mentioned again — so the handover's "an /SMask is noted and not
 * carried" was literally true of the code: the note was a parameter that no
 * branch consulted. A declared-and-ignored field is worse than an absent one,
 * because it reads as handled.
 */
export interface PdfSoftMask {
  info: PdfImageInfo;
  bytes: Uint8Array;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const base64 = (b: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/** PNG colour type for a PDF colour space, or `null` when unsupported here. */
function colourType(space: string | undefined, colors: number | undefined): 0 | 2 | null {
  if (space === "DeviceRGB" || colors === 3) return 2;
  if (space === "DeviceGray" || colors === 1) return 0;
  return null;
}

/**
 * Undo PNG scanline filtering — the reconstruction in the PNG spec, §9.2.
 *
 * ⚠⚠ **Needed only because alpha forces a DECODE.** Without a soft mask this
 * module never looks at a sample: a predictor-15 stream transfers verbatim as
 * an `IDAT` because PDF's PNG predictor IS this filtering. Interleaving an
 * alpha channel changes the row stride, so the rows have to be reconstructed,
 * merged, and filtered again — which is why the alpha path is the slow one and
 * the opaque path stayed exactly as it was.
 *
 * ⚠ An unknown filter type returns `null` rather than being treated as `None`.
 * A wrong reconstruction does not fail; it produces a smeared image that looks
 * like a damaged file.
 */
function unfilterPng(data: Uint8Array, stride: number, bpp: number, h: number): Uint8Array | null {
  if (data.length < (stride + 1) * h) return null;
  const out = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const ft = data[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const up = dst - stride;
    for (let i = 0; i < stride; i++) {
      const x = data[src + i];
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = y > 0 ? out[up + i] : 0;
      const c = y > 0 && i >= bpp ? out[up + i - bpp] : 0;
      let v: number;
      if (ft === 0) v = x;
      else if (ft === 1) v = x + a;
      else if (ft === 2) v = x + b;
      else if (ft === 3) v = x + ((a + b) >> 1);
      else if (ft === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else return null;
      out[dst + i] = v & 0xff;
    }
  }
  return out;
}

/**
 * Turn an image XObject into a data URL, or `null` when its encoding is one this
 * does not handle — in which case the caller must keep whatever it did before.
 *
 * ⚠ **Returning `null` is a supported outcome, not a failure to report.** A CMYK
 * JPEG, a 1-bit CCITT fax and an indexed palette are all legitimate PDF images
 * and none is worth a wrong picture; the markup stays whatever it was.
 */
/** zlib in and out, via the platform. No dependency, and the same in a browser. */
async function through(stream: TransformStream<Uint8Array, Uint8Array>, bytes: Uint8Array): Promise<Uint8Array> {
  const w = stream.writable.getWriter();
  void w.write(bytes);
  void w.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

/**
 * Re-frame RAW samples as a PNG `IDAT`.
 *
 * ⚠⚠ **This is the path our OWN exports take, and forgetting it made the first
 * version of this a one-way street.** pdf-lib's `embedPng` writes
 * `/FlateDecode` with **no `/DecodeParms`** — raw rows, no predictor — so the
 * verbatim re-wrap above correctly refuses it, and an image we had just written
 * came back as a rectangle. Revu's images took the fast path and ours did not.
 *
 * ⚠ Uses `CompressionStream`/`DecompressionStream`, which are platform built-ins
 * in Node 18+ and every current browser. Deliberately NOT a new dependency: this
 * ships in the app bundle, and pako is only available here transitively through
 * `pdfjs-dist`, which is not a thing to build on.
 */
async function reframeRawFlate(bytes: Uint8Array, w: number, h: number, channels: number): Promise<Uint8Array | null> {
  const raw = await through(new DecompressionStream("deflate"), bytes).catch(() => null);
  if (!raw) return null;
  const stride = w * channels;
  // ⚠ Short data means the stream is not what the dictionary claims; a partial
  // image would render as a band of correct rows above garbage.
  if (raw.length < stride * h) return null;
  const filtered = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    filtered[y * (stride + 1)] = 0; // PNG filter type 0 — None
    filtered.set(raw.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return through(new CompressionStream("deflate"), filtered).catch(() => null);
}

/**
 * A Flate stream's RAW samples — decompressed and, if it is PNG-predicted,
 * un-filtered. `null` when the shape is not one this module reads.
 */
async function rawSamples(info: PdfImageInfo, bytes: Uint8Array, channels: number): Promise<Uint8Array | null> {
  const { width: w, height: h } = info;
  if (info.filter !== "FlateDecode" || (info.bitsPerComponent ?? 8) !== 8) return null;
  const inflated = await through(new DecompressionStream("deflate"), bytes).catch(() => null);
  if (!inflated) return null;
  const stride = w * channels;
  const pred = info.predictor ?? 0;
  if (pred >= 10) {
    if (info.columns !== undefined && info.columns !== w) return null;
    return unfilterPng(inflated, stride, channels, h);
  }
  // ⚠ A TIFF predictor (2) is a different transform entirely. Refused, not guessed.
  if (pred !== 0) return null;
  return inflated.length >= stride * h ? inflated.subarray(0, stride * h) : null;
}

/**
 * The alpha channel a `/SMask` describes, one byte per pixel, or `null` when it
 * is one this cannot merge.
 *
 * ⚠⚠ **Dimensions must MATCH.** A soft mask of a different size is legal — the
 * reader scales it across the base image's area — and resampling it correctly
 * is a separate job with its own failure modes. Refused here, which leaves the
 * picture opaque rather than shifting the transparency by a fraction of a pixel
 * and calling it done.
 */
async function softMaskAlpha(smask: PdfSoftMask, w: number, h: number): Promise<Uint8Array | null> {
  const { info } = smask;
  if (info.width !== w || info.height !== h) return null;
  // ⚠ Pre-multiplied samples cannot be un-multiplied from the mask alone.
  if (info.matte) return null;
  if (info.colorSpace !== undefined && info.colorSpace !== "DeviceGray") return null;
  if (info.colors !== undefined && info.colors !== 1) return null;
  const a = await rawSamples(info, smask.bytes, 1);
  if (!a) return null;
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = info.decodeInverted ? 255 - a[i] : a[i];
  /**
   * ⚠⚠ **AN `/SMask` DOES NOT MEAN THE PICTURE IS TRANSPARENT.** Revu's own
   * Image fixture carries one whose 41 664 samples are **every one 255** —
   * pdf-lib does the same — because both write a mask whenever the source PNG
   * had an alpha channel, opaque or not. Merging it would cost a third more
   * bytes, drop the verbatim `IDAT` fast path, and change nothing anybody can
   * see.
   *
   * ⚠ This is also why "verified against Revu's fixture" would have been the
   * wrong sentence for this feature: that file proves the DECODE (its RGB comes
   * back byte-identical through `unfilterPng`) and proves nothing at all about
   * alpha, because it has none to lose.
   */
  return out.some((v) => v !== 255) ? out : null;
}

/** Interleave colour and alpha into PNG-filter-0 scanlines, then deflate. */
async function interleave(
  colour: Uint8Array,
  alpha: Uint8Array,
  w: number,
  h: number,
  channels: number,
): Promise<Uint8Array | null> {
  const outCh = channels + 1;
  const stride = w * outCh;
  const filtered = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (stride + 1);
    filtered[row] = 0; // filter type None
    for (let x = 0; x < w; x++) {
      const px = y * w + x;
      const at = row + 1 + x * outCh;
      for (let c = 0; c < channels; c++) filtered[at + c] = colour[px * channels + c];
      filtered[at + channels] = alpha[px];
    }
  }
  return through(new CompressionStream("deflate"), filtered).catch(() => null);
}

export async function recoverPdfImage(
  info: PdfImageInfo,
  bytes: Uint8Array,
  smask?: PdfSoftMask,
): Promise<RecoveredImage | null> {
  const { width: w, height: h } = info;
  if (!(w > 0 && h > 0) || !bytes.length) return null;

  /**
   * ⚠ A `/DCTDecode` stream IS a JPEG file — the bytes need no work at all.
   * ⚠ Except when the colour space is CMYK, where the JPEG carries an Adobe
   * marker and inverted samples that browsers render as a photographic negative.
   * Refused rather than shown wrong.
   */
  if (info.filter === "DCTDecode") {
    if (info.colorSpace && info.colorSpace !== "DeviceRGB" && info.colorSpace !== "DeviceGray") return null;
    /**
     * ⚠ A JPEG with a soft mask keeps the picture and loses the transparency.
     * JPEG has no alpha channel, so merging one would mean decoding the DCT —
     * a decoder this module deliberately does not have, and one it cannot
     * borrow, because the whole point of this path is that the bytes ARE the
     * file. A photograph is what a `/DCTDecode` image almost always is, and a
     * photograph's soft mask is almost always a cut-out; showing the whole
     * frame is a visible, explicable loss. Returning `null` instead would drop
     * the picture entirely to avoid a soft edge.
     */
    return { dataUrl: `data:image/jpeg;base64,${base64(bytes)}`, width: w, height: h };
  }

  if (info.filter !== "FlateDecode") return null;
  if ((info.bitsPerComponent ?? 8) !== 8) return null;
  const type = colourType(info.colorSpace, info.colors);
  if (type === null) return null;
  if (type === 2 && info.colors !== undefined && info.colors !== 3) return null;
  if (type === 0 && info.colors !== undefined && info.colors !== 1) return null;

  /**
   * Two Flate shapes, and the difference is `/DecodeParms`.
   *
   * ⚠ A PNG predictor (≥ 10) means the payload is ALREADY PNG-filtered
   * scanlines, so it transfers verbatim. Below 10 — or absent, which is what
   * pdf-lib writes — the samples are raw and must be re-framed. A TIFF
   * predictor (2) is neither and is refused: copying it would render as noise.
   */
  const predictorOk = (info.predictor ?? 0) >= 10;
  if (!predictorOk && (info.predictor ?? 0) !== 0) return null;
  if (predictorOk && info.columns !== undefined && info.columns !== w) return null;
  const channels = type === 2 ? 3 : 1;

  /**
   * The ALPHA path, and it is the only one that decodes a sample.
   *
   * ⚠⚠ **A soft mask this cannot merge leaves the picture OPAQUE, not absent.**
   * Every other refusal in this module returns `null` because the alternative
   * is a confidently wrong picture — sheared rows, a negative, noise. Losing
   * transparency is not that: it is the right picture with a square edge, and a
   * drafter can see what happened. Dropping the photograph to avoid it would
   * trade a visible loss for an invisible one.
   */
  const alpha = smask ? await softMaskAlpha(smask, w, h) : null;
  const colour = alpha ? await rawSamples(info, bytes, channels) : null;
  const merged = alpha && colour ? await interleave(colour, alpha, w, h, channels) : null;

  const idat = merged ?? (predictorOk ? bytes : await reframeRawFlate(bytes, w, h, channels));
  if (!idat) return null;

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8;
  // 2 → 6 (RGBA) and 0 → 4 (Gray + alpha) — but only when a mask really merged.
  ihdr[9] = merged ? type + 4 : type;
  // 10..12 stay 0: deflate, adaptive filtering, no interlace — the PDF's own
  // predictor 15 IS adaptive filtering, which is why the payload transfers.
  const png = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = png.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of png) { out.set(p, at); at += p.length; }
  return { dataUrl: `data:image/png;base64,${base64(out)}`, width: w, height: h };
}
