/**
 * Minimal pure-TypeScript multi-page TIFF decoder (uncompressed + PackBits)
 * producing RGBA bitmaps suitable for `encodePng` / `PDFDocument.embedPng`.
 */

export interface DecodedTiffPage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

const MAX_DIM = 16384;
const MAX_PIXELS = 64_000_000;

/** Sniff TIFF magic bytes (`II*\0` little-endian or `MM\0*` big-endian). */
export function isTiffBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  return le || be;
}

function readTagValues(
  view: DataView,
  bytes: Uint8Array,
  le: boolean,
  type: number,
  count: number,
  valueOffsetPos: number,
): number[] {
  const typeSize = type === 1 || type === 2 || type === 6 || type === 7 ? 1 : type === 3 || type === 8 ? 2 : type === 4 || type === 9 ? 4 : 0;
  if (typeSize === 0 || count === 0) return [];
  const totalBytes = typeSize * count;
  const dataPos = totalBytes <= 4 ? valueOffsetPos : view.getUint32(valueOffsetPos, le);
  if (dataPos + totalBytes > bytes.length) return [];
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const off = dataPos + i * typeSize;
    if (type === 1) out.push(view.getUint8(off));
    else if (type === 3) out.push(view.getUint16(off, le));
    else if (type === 4) out.push(view.getUint32(off, le));
    else if (type === 8) out.push(view.getInt16(off, le));
    else if (type === 9) out.push(view.getInt32(off, le));
    else out.push(view.getUint8(off));
  }
  return out;
}

function decodePackBits(src: Uint8Array, expectedLen: number): Uint8Array {
  const out = new Uint8Array(expectedLen);
  let si = 0;
  let di = 0;
  while (si < src.length && di < expectedLen) {
    const raw = src[si++]!;
    const n = raw > 127 ? raw - 256 : raw;
    if (n >= 0) {
      const count = n + 1;
      for (let i = 0; i < count && si < src.length && di < expectedLen; i++) {
        out[di++] = src[si++]!;
      }
    } else if (n !== -128) {
      const count = 1 - n;
      const val = src[si++] ?? 0;
      for (let i = 0; i < count && di < expectedLen; i++) {
        out[di++] = val;
      }
    }
  }
  return out;
}

/** Decode all pages of a baseline uncompressed or PackBits TIFF into RGBA bitmaps. */
export function decodeTiffPagesToRgba(bytes: Uint8Array): DecodedTiffPage[] {
  if (!isTiffBytes(bytes)) {
    throw new Error("Not a valid TIFF file (unrecognized header).");
  }
  const le = bytes[0] === 0x49;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let ifdOffset = view.getUint32(4, le);
  const visited = new Set<number>();
  const pages: DecodedTiffPage[] = [];

  while (ifdOffset !== 0 && ifdOffset + 2 <= bytes.length) {
    if (visited.has(ifdOffset)) break;
    visited.add(ifdOffset);

    const entryCount = view.getUint16(ifdOffset, le);
    const tags = new Map<number, number[]>();
    let pos = ifdOffset + 2;
    for (let i = 0; i < entryCount; i++) {
      if (pos + 12 > bytes.length) break;
      const tag = view.getUint16(pos, le);
      const type = view.getUint16(pos + 2, le);
      const count = view.getUint32(pos + 4, le);
      tags.set(tag, readTagValues(view, bytes, le, type, count, pos + 8));
      pos += 12;
    }
    const nextIfd = pos + 4 <= bytes.length ? view.getUint32(pos, le) : 0;

    const width = tags.get(256)?.[0] ?? 0;
    const height = tags.get(257)?.[0] ?? 0;
    if (width < 1 || height < 1 || width > MAX_DIM || height > MAX_DIM || width * height > MAX_PIXELS) {
      throw new Error(`Unsupported TIFF page dimensions (${width}×${height}).`);
    }

    const bitsPerSample = tags.get(258) ?? [1];
    const bps0 = bitsPerSample[0] ?? 8;
    const compression = tags.get(259)?.[0] ?? 1;
    if (compression !== 1 && compression !== 32773) {
      throw new Error(
        `Unsupported TIFF compression (${compression}). Only uncompressed (1) and PackBits (32773) TIFFs are supported natively.`,
      );
    }

    const photometric = tags.get(262)?.[0] ?? 1;
    const stripOffsets = tags.get(273) ?? [];
    const samplesPerPixel = tags.get(277)?.[0] ?? 1;
    const rowsPerStrip = tags.get(278)?.[0] ?? height;
    const stripByteCounts = tags.get(279) ?? [];
    const colorMap = tags.get(320) ?? [];

    if (stripOffsets.length === 0) {
      throw new Error("Unsupported TIFF layout (missing StripOffsets; tiled TIFFs are not supported).");
    }
    if (bps0 !== 1 && bps0 !== 8) {
      throw new Error(`Unsupported TIFF BitsPerSample (${bps0}). Only 1-bit and 8-bit samples are supported.`);
    }

    const rgba = new Uint8ClampedArray(width * height * 4);
    const bytesPerRow =
      bps0 === 1 ? Math.ceil((width * samplesPerPixel) / 8) : width * samplesPerPixel;

    let y = 0;
    for (let s = 0; s < stripOffsets.length && y < height; s++) {
      const stripRows = Math.min(rowsPerStrip, height - y);
      const expectedLen = bytesPerRow * stripRows;
      const offset = stripOffsets[s]!;
      const byteCount = stripByteCounts[s] ?? expectedLen;
      if (offset + byteCount > bytes.length) {
        throw new Error("Corrupt TIFF strip (offset exceeds file bounds).");
      }
      const rawSlice = bytes.subarray(offset, offset + byteCount);
      const strip = compression === 32773 ? decodePackBits(rawSlice, expectedLen) : rawSlice;

      for (let ry = 0; ry < stripRows; ry++) {
        const rowBase = ry * bytesPerRow;
        const py = y + ry;
        for (let x = 0; x < width; x++) {
          const outIdx = (py * width + x) * 4;
          if (bps0 === 1) {
            const byte = strip[rowBase + (x >> 3)] ?? 0;
            const bit = (byte >> (7 - (x & 7))) & 1;
            const v = photometric === 0 ? (bit ? 0 : 255) : bit ? 255 : 0;
            rgba[outIdx] = v;
            rgba[outIdx + 1] = v;
            rgba[outIdx + 2] = v;
            rgba[outIdx + 3] = 255;
          } else if (photometric === 3 && colorMap.length >= 768) {
            const idx = strip[rowBase + x] ?? 0;
            const n = Math.floor(colorMap.length / 3);
            rgba[outIdx] = (colorMap[idx] ?? 0) >> 8;
            rgba[outIdx + 1] = (colorMap[n + idx] ?? 0) >> 8;
            rgba[outIdx + 2] = (colorMap[2 * n + idx] ?? 0) >> 8;
            rgba[outIdx + 3] = 255;
          } else if (samplesPerPixel === 1) {
            const rawV = strip[rowBase + x] ?? 0;
            const v = photometric === 0 ? 255 - rawV : rawV;
            rgba[outIdx] = v;
            rgba[outIdx + 1] = v;
            rgba[outIdx + 2] = v;
            rgba[outIdx + 3] = 255;
          } else if (samplesPerPixel === 2) {
            const rawV = strip[rowBase + x * 2] ?? 0;
            const v = photometric === 0 ? 255 - rawV : rawV;
            rgba[outIdx] = v;
            rgba[outIdx + 1] = v;
            rgba[outIdx + 2] = v;
            rgba[outIdx + 3] = strip[rowBase + x * 2 + 1] ?? 255;
          } else if (samplesPerPixel === 3) {
            rgba[outIdx] = strip[rowBase + x * 3] ?? 0;
            rgba[outIdx + 1] = strip[rowBase + x * 3 + 1] ?? 0;
            rgba[outIdx + 2] = strip[rowBase + x * 3 + 2] ?? 0;
            rgba[outIdx + 3] = 255;
          } else {
            rgba[outIdx] = strip[rowBase + x * samplesPerPixel] ?? 0;
            rgba[outIdx + 1] = strip[rowBase + x * samplesPerPixel + 1] ?? 0;
            rgba[outIdx + 2] = strip[rowBase + x * samplesPerPixel + 2] ?? 0;
            rgba[outIdx + 3] = strip[rowBase + x * samplesPerPixel + 3] ?? 255;
          }
        }
      }
      y += stripRows;
    }

    pages.push({ width, height, data: rgba });
    ifdOffset = nextIfd;
  }

  if (pages.length === 0) {
    throw new Error("TIFF file contains no decodable pages.");
  }
  return pages;
}
