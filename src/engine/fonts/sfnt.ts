/**
 * `spec.md` §62.3 — the three things export needs to know about a font FILE before
 * it embeds a face of it: where each face starts, whether it may be embedded, and
 * the face on its own when the file is a collection.
 *
 * ⚠⚠ **ONE implementation for both sources of bytes.** The desktop app reads the
 * file (`font_file_bytes`); the web preview gets it from the Local Font Access API.
 * The embedding rule decides whether a user's text leaves in their font or in a
 * StandardFont, and two copies of it (this repo's recurring lesson) are how the two
 * builds would come to disagree about the same document.
 *
 * ⚠ Why a collection must be split: pdf-lib hands the bytes to fontkit's `create`,
 * which returns a COLLECTION for a `.ttc` — and macOS ships most of its system
 * families as `.ttc` files.
 */

const u16 = (d: Uint8Array, o: number): number | null => (o + 2 <= d.length ? (d[o] << 8) | d[o + 1] : null);
const u32 = (d: Uint8Array, o: number): number | null =>
  o + 4 <= d.length ? ((d[o] << 24) >>> 0) + (d[o + 1] << 16) + (d[o + 2] << 8) + d[o + 3] : null;
const tagAt = (d: Uint8Array, o: number) => String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]);

const SFNT_TAGS = new Set([0x00010000, 0x4f54544f, 0x74727565, 0x74746366]);

/** True when `d` begins with a raw OpenType/TrueType/collection SFNT header. */
export function isSfntBytes(d: Uint8Array): boolean {
  if (d.length < 12) return false;
  const tag = u32(d, 0);
  return tag !== null && SFNT_TAGS.has(tag);
}

/** Where each face's table directory starts: `[0]` for a single font. */
export function faceOffsets(d: Uint8Array): number[] {
  if (d.length < 12) return [];
  if (tagAt(d, 0) !== "ttcf") return [0];
  const n = u32(d, 8);
  if (n === null || n > 1024) return [];
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const o = u32(d, 12 + 4 * i);
    if (o === null) return [];
    out.push(o);
  }
  return out;
}

export interface TableRecord {
  tag: string;
  checksum: number;
  offset: number;
  length: number;
}

/** The table records of the face whose directory starts at `at`, or null if cut off. */
export function tables(d: Uint8Array, at: number): TableRecord[] | null {
  const n = u16(d, at + 4);
  if (n === null) return null;
  const out: TableRecord[] = [];
  for (let i = 0; i < n; i++) {
    const r = at + 12 + 16 * i;
    const checksum = u32(d, r + 4);
    const offset = u32(d, r + 8);
    const length = u32(d, r + 12);
    if (checksum === null || offset === null || length === null) return null;
    if (offset + length > d.length) return null;
    out.push({ tag: tagAt(d, r), checksum, offset, length });
  }
  return out;
}

export interface Embedding {
  /** May the outlines go into the PDF at all. */
  embeddable: boolean;
  /** fsType bit 8: embed the whole face, never a subset. */
  noSubset: boolean;
}

/**
 * OpenType OS/2 `fsType` — may this face be embedded in an exported PDF.
 *
 * - **Restricted License** (bit 1, with neither Preview & Print nor Editable set)
 *   and **bitmap embedding only** (bit 9) → not embeddable: §62.3 falls back WITH a
 *   note.
 * - ⚠ Bits 1/2/3 are meant to be exclusive and are set together in the wild; the
 *   LEAST restrictive wins, as the OpenType spec directs.
 * - ⚠ **No OS/2 table means installable** — that is what the spec says its absence
 *   means (older TrueType fonts have none). Refusing those would refuse fonts no
 *   licence restricted.
 * - `null` when the file cannot be read that far — never "installable" for a file
 *   that is merely cut off.
 */
export function embeddingOf(d: Uint8Array, faceAt: number): Embedding | null {
  const ts = tables(d, faceAt);
  if (!ts) return null;
  const os2 = ts.find((t) => t.tag === "OS/2");
  if (!os2 || os2.length < 10) return { embeddable: true, noSubset: false };
  const fs = u16(d, os2.offset + 8);
  if (fs === null) return null;
  const restricted = (fs & 0x000e) === 0x0002;
  const bitmapOnly = (fs & 0x0200) !== 0;
  return { embeddable: !restricted && !bitmapOnly, noSubset: (fs & 0x0100) !== 0 };
}

function readNameIds(d: Uint8Array, faceAt: number, preferredIds: readonly number[]): string | null {
  const name = tables(d, faceAt)?.find((t) => t.tag === "name");
  if (!name) return null;
  const base = name.offset;
  const count = u16(d, base + 2);
  const strings = u16(d, base + 4);
  if (count === null || strings === null) return null;
  let bestScore = -1;
  let best: string | null = null;
  for (let i = 0; i < count; i++) {
    const r = base + 6 + 12 * i;
    const platform = u16(d, r);
    const nameId = u16(d, r + 6);
    const len = u16(d, r + 8);
    const off = u16(d, r + 10);
    if (platform === null || nameId === null || len === null || off === null || len === 0) continue;
    const idRank = preferredIds.indexOf(nameId);
    if (idRank < 0) continue;
    if (platform !== 3 && platform !== 0 && platform !== 1) continue;
    const s = base + strings + off;
    if (s + len > d.length) continue;
    let decoded = "";
    if (platform === 3 || platform === 0) {
      for (let k = 0; k + 1 < len; k += 2) decoded += String.fromCharCode((d[s + k] << 8) | d[s + k + 1]);
    } else {
      decoded = String.fromCharCode(...d.subarray(s, s + len));
    }
    const clean = decoded.replace(/[\u0000-\u001f"']/g, "").replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const score = (preferredIds.length - idRank) * 10 + (platform === 3 ? 3 : platform === 0 ? 2 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = clean;
    }
  }
  return best;
}

/**
 * Extract family (nameID 16 or 1), style/subfamily (nameID 17 or 2), and
 * PostScript name (nameID 6) from one face in an SFNT file.
 */
export function fontMetaOf(
  d: Uint8Array,
  faceAt: number,
): { family: string | null; style: string | null; postScriptName: string | null } {
  return {
    family: readNameIds(d, faceAt, [16, 1]),
    style: readNameIds(d, faceAt, [17, 2]),
    postScriptName: postScriptName(d, faceAt),
  };
}

/**
 * The face's PostScript name (name ID 6) — how a web-preview face is found inside
 * a collection, since the Local Font Access API gives the name and the file but
 * not the index.
 */
export function postScriptName(d: Uint8Array, faceAt: number): string | null {
  const name = tables(d, faceAt)?.find((t) => t.tag === "name");
  if (!name) return null;
  const base = name.offset;
  const count = u16(d, base + 2);
  const strings = u16(d, base + 4);
  if (count === null || strings === null) return null;
  let mac: string | null = null;
  for (let i = 0; i < count; i++) {
    const r = base + 6 + 12 * i;
    const platform = u16(d, r);
    const nameId = u16(d, r + 6);
    const len = u16(d, r + 8);
    const off = u16(d, r + 10);
    if (platform === null || nameId === null || len === null || off === null || nameId !== 6) continue;
    const s = base + strings + off;
    if (s + len > d.length) continue;
    if (platform === 3 || platform === 0) {
      let out = "";
      for (let k = 0; k + 1 < len; k += 2) out += String.fromCharCode((d[s + k] << 8) | d[s + k + 1]);
      return out;
    }
    if (platform === 1 && mac === null) mac = String.fromCharCode(...d.subarray(s, s + len));
  }
  return mac;
}

/**
 * Face `index` as a standalone font file. A single font comes back as it is.
 *
 * ⚠ Table checksums are copied and `head.checkSumAdjustment` is not recomputed: it
 * covers the whole file, fontkit does not check it, and subsetting rewrites the
 * tables anyway.
 */
export function extractFace(d: Uint8Array, index: number): Uint8Array | null {
  const offsets = faceOffsets(d);
  if (index < 0 || index >= offsets.length) return null;
  if (tagAt(d, 0) !== "ttcf") return d;
  const at = offsets[index];
  const ts = tables(d, at);
  if (!ts) return null;
  const head = 12 + 16 * ts.length;
  const padded = ts.map((t) => (t.length + 3) & ~3);
  const out = new Uint8Array(head + padded.reduce((a, b) => a + b, 0));
  out.set(d.subarray(at, at + 12), 0);
  const view = new DataView(out.buffer);
  let dataAt = head;
  ts.forEach((t, i) => {
    const r = 12 + 16 * i;
    for (let k = 0; k < 4; k++) out[r + k] = t.tag.charCodeAt(k);
    view.setUint32(r + 4, t.checksum);
    view.setUint32(r + 8, dataAt);
    view.setUint32(r + 12, t.length);
    out.set(d.subarray(t.offset, t.offset + t.length), dataAt);
    dataAt += padded[i];
  });
  return out;
}
