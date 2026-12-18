import {
  PDFArray,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
  type PDFDocument,
} from "pdf-lib";
import type { Matrix } from "./textWalker.ts";
import type { Rect } from "./removeText.ts";

export interface DecodedRasterImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export type RasterDecoder = (bytes: Uint8Array, mime: string) => Promise<DecodedRasterImage | null>;

export interface MaskedImageOutput {
  stream: PDFStream;
  channels: 1 | 3;
  width: number;
  height: number;
}

/** Exact page-space area covered by the unit square under affine CTM `[a, b, c, d, e, f]`. */
export function placedQuadArea(ctm: Matrix): number {
  return Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]);
}

function intVal(R: (v: unknown) => unknown, raw: unknown): number | null {
  const v = R(raw);
  if (v instanceof PDFNumber) {
    const n = v.asNumber();
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  const n = Number(String(v));
  return Number.isInteger(n) && n > 0 ? n : null;
}

function colorChannels(R: (v: unknown) => unknown, raw: unknown): 1 | 3 | null {
  const cs = R(raw);
  if (cs instanceof PDFName) {
    const s = cs.asString();
    if (s === "/DeviceRGB") return 3;
    if (s === "/DeviceGray") return 1;
    return null;
  }
  if (cs instanceof PDFArray && cs.size() === 1) {
    const first = R(cs.get(0));
    if (first instanceof PDFName) {
      const s = first.asString();
      if (s === "/DeviceRGB") return 3;
      if (s === "/DeviceGray") return 1;
    }
  }
  return null;
}

function filterName(R: (v: unknown) => unknown, raw: unknown): string | null | "unsupported" {
  const f = R(raw);
  if (f === undefined) return null;
  if (f instanceof PDFName) return f.asString();
  if (f instanceof PDFArray) {
    if (f.size() === 0) return null;
    if (f.size() === 1) {
      const first = R(f.get(0));
      return first instanceof PDFName ? first.asString() : "unsupported";
    }
  }
  return "unsupported";
}

/**
 * Blank (zero out) pixels inside an image XObject that fall under any page-space
 * redaction rectangle, and re-encode as a clean `/FlateDecode` image stream.
 *
 * Returns `null` when the image carries `/SMask`, `/Mask`, `/ImageMask`, custom `/Decode`,
 * an unsupported filter/colorspace, a degenerate CTM, or no intersecting pixels, so the
 * caller falls back safely to whole-image removal.
 */
export function maskImageStreamPixels(
  ctx: PDFDocument["context"],
  R: (v: unknown) => unknown,
  stream: PDFRawStream,
  ctm: Matrix,
  rects: readonly Rect[],
  decoded?: DecodedRasterImage,
): MaskedImageOutput | null {
  const d = stream.dict;
  if (
    d.get(PDFName.of("SMask")) !== undefined ||
    d.get(PDFName.of("Mask")) !== undefined ||
    d.get(PDFName.of("ImageMask")) !== undefined ||
    d.get(PDFName.of("Decode")) !== undefined
  ) {
    return null;
  }

  const width = intVal(R, d.get(PDFName.of("Width")));
  const height = intVal(R, d.get(PDFName.of("Height")));
  if (!width || !height) return null;

  const channels = colorChannels(R, d.get(PDFName.of("ColorSpace")));
  if (!channels) return null;

  const filter = filterName(R, d.get(PDFName.of("Filter")));
  if (filter === "unsupported") return null;

  const bpcRaw = d.get(PDFName.of("BitsPerComponent"));
  const bpc = bpcRaw !== undefined ? intVal(R, bpcRaw) : filter === "/DCTDecode" && decoded ? 8 : null;
  if (bpc !== 8) return null;

  const [a, b, c, dd, e, f] = ctm;
  const det = a * dd - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;

  let pixels: Uint8Array;
  if (filter === "/DCTDecode") {
    if (!decoded || decoded.width !== width || decoded.height !== height || decoded.rgba.length !== width * height * 4) {
      return null;
    }
    const count = width * height;
    pixels = new Uint8Array(count * channels);
    const rgba = decoded.rgba;
    if (channels === 3) {
      for (let i = 0; i < count; i++) {
        pixels[i * 3] = rgba[i * 4]!;
        pixels[i * 3 + 1] = rgba[i * 4 + 1]!;
        pixels[i * 3 + 2] = rgba[i * 4 + 2]!;
      }
    } else {
      for (let i = 0; i < count; i++) {
        pixels[i] = Math.round(0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!);
      }
    }
  } else if (filter === null || filter === "/FlateDecode") {
    let raw: Uint8Array;
    try {
      raw = decodePDFRawStream(stream).decode();
    } catch {
      return null;
    }
    if (raw.length !== width * height * channels) return null;
    pixels = new Uint8Array(raw);
  } else {
    return null;
  }

  let anyMasked = false;
  for (const r of rects) {
    const corners: [number, number][] = [
      [r.x0, r.y0],
      [r.x1, r.y0],
      [r.x1, r.y1],
      [r.x0, r.y1],
    ];
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const [px, py] of corners) {
      const dx = px - e;
      const dy = py - f;
      const u = (dd * dx - c * dy) / det;
      const v = (-b * dx + a * dy) / det;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const u0 = Math.max(0, minU);
    const u1 = Math.min(1, maxU);
    const v0 = Math.max(0, minV);
    const v1 = Math.min(1, maxV);
    if (u1 <= u0 || v1 <= v0) continue;

    const colMin = Math.max(0, Math.floor(u0 * width));
    const colMax = Math.min(width - 1, Math.ceil(u1 * width) - 1);
    /* PDF image rows run top-to-bottom (v=1 -> row 0, v=0 -> row height-1). */
    const rowMin = Math.max(0, Math.floor((1 - v1) * height));
    const rowMax = Math.min(height - 1, Math.ceil((1 - v0) * height) - 1);
    if (colMax < colMin || rowMax < rowMin) continue;

    for (let row = rowMin; row <= rowMax; row++) {
      const rowBase = row * width * channels;
      pixels.fill(0, rowBase + colMin * channels, rowBase + (colMax + 1) * channels);
    }
    anyMasked = true;
  }

  if (!anyMasked) return null;

  const outStream = ctx.flateStream(pixels, {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Image"),
    Width: width,
    Height: height,
    ColorSpace: PDFName.of(channels === 3 ? "DeviceRGB" : "DeviceGray"),
    BitsPerComponent: 8,
  });

  return { stream: outStream, channels, width, height };
}

/** Resolve whether `stream` uses `/DCTDecode` so callers can pre-decode raster bytes asynchronously. */
export function isJpegImageStream(R: (v: unknown) => unknown, stream: PDFRawStream): boolean {
  return filterName(R, stream.dict.get(PDFName.of("Filter"))) === "/DCTDecode";
}

/** Find unique name in a page's XObject resource dictionary and attach `stream` ref. */
export function cloneImageInto(
  ctx: PDFDocument["context"],
  into: unknown,
  stream: PDFStream,
): { name: string; ref: PDFRef; into: NonNullable<PDFRawStream["dict"]> } | null {
  if (!(into instanceof PDFName) && into && typeof (into as { keys?: unknown; set?: unknown }).set === "function") {
    const dict = into as NonNullable<PDFRawStream["dict"]>;
    const taken = new Set([...dict.keys()].map((k) => k.asString()));
    let n = 0;
    let fresh = `AmedImg${n}`;
    while (taken.has(`/${fresh}`)) fresh = `AmedImg${++n}`;
    const ref = ctx.register(stream);
    dict.set(PDFName.of(fresh), ref);
    return { name: fresh, ref, into: dict };
  }
  return null;
}
