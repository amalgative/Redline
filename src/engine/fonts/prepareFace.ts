import { embeddingOf, extractFace, faceOffsets, postScriptName } from "./sfnt.ts";

/**
 * `spec.md` §62.3 — from a font FILE to the bytes export embeds, or the reason it
 * may not.
 */

/** Why a markup's text left in a StandardFont instead of its own font. */
export type FontFallbackReason =
  /** OS/2 fsType forbids embedding — the licence, not a failure. */
  | "restricted"
  /** This computer has no face for that family (§62.4, files from others). */
  | "not-installed"
  /** The file could not be read, parsed, or embedded. */
  | "unreadable"
  /** The markup's font lacks some characters; they were drawn in `from` (§62.3). */
  | "borrowed"
  /** The markup's font lacks some characters and no fallback family has them. */
  | "no-glyph";

/** One font file, and which face of it. */
export interface FaceFile {
  bytes: Uint8Array;
  /** The face's index in a collection, when the source knows it (the desktop list). */
  index?: number;
  /** Otherwise the face is found by name — the web preview's Local Font Access API
   *  gives the name and the file, never the index. */
  postScriptName?: string;
}

export interface PreparedFace {
  /** A standalone font: one face, never a collection. */
  bytes: Uint8Array;
  /** False when fsType forbids subsetting — the face goes in whole. */
  subset: boolean;
}

/** Answers "which face draws this family at this weight and slant", or null when
 *  the computer has none (§62.4). */
export type FaceLookup = (family: string, bold: boolean, italic: boolean) => Promise<FaceFile | null>;

/** A text markup that did not leave in its own font, for the export's note. */
export interface FontFallback {
  family: string;
  bold: boolean;
  italic: boolean;
  reason: FontFallbackReason;
  /** `borrowed` / `no-glyph`: the characters concerned, each once. */
  chars?: string;
  /** `borrowed`: the family they were drawn in. */
  from?: string;
}

/** What `exportAnnotatedPdf` needs to embed the computer's fonts. */
export interface ExportFonts {
  lookup: FaceLookup;
  /** Called once per family/style that fell back, per embedding pass. */
  onFallback?: (f: FontFallback) => void;
  /**
   * §62.3 — families to borrow a character from when a markup's own font lacks it,
   * in order of preference, installed ones only. Absent: nothing is borrowed.
   */
  fallbackFamilies?: readonly string[];
}

export function prepareFace(file: FaceFile): PreparedFace | { fallback: "restricted" | "unreadable" } {
  const offsets = faceOffsets(file.bytes);
  if (offsets.length === 0) return { fallback: "unreadable" };
  let index = file.index ?? 0;
  if (file.index === undefined && file.postScriptName !== undefined && offsets.length > 1) {
    const found = offsets.findIndex((at) => postScriptName(file.bytes, at) === file.postScriptName);
    // ⚠ A name that matches no face is UNREADABLE, never "face 0": in a collection,
    // face 0 is some other weight of the family, and embedding it would export text
    // in a style the user did not pick.
    if (found < 0) return { fallback: "unreadable" };
    index = found;
  }
  const face = extractFace(file.bytes, index);
  if (!face) return { fallback: "unreadable" };
  const permission = embeddingOf(face, 0);
  if (!permission) return { fallback: "unreadable" };
  if (!permission.embeddable) return { fallback: "restricted" };
  return { bytes: face, subset: !permission.noSubset };
}
