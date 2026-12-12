import fontkit from "@pdf-lib/fontkit";
import { Encodings } from "@pdf-lib/standard-fonts";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from "pdf-lib";
import { operations, tokenize, type Token } from "../redaction/contentTokens";
import { simpleEncoding } from "../pdfa/pdfaEncodings";
import { codesOf, parseToUnicode, partialCodeBytes, type ToUnicodeMap } from "./toUnicode";

/**
 * SPIKE (Edit page text, 0.8.0 B) — how much of a real document's text could be
 * edited IN PLACE, measured rather than assumed.
 *
 * `docs/NEXT_THREE.md` §3 stopped content editing on two measured facts: a subset
 * font has no glyph for a character the page never drew, and much of a CAD sheet's
 * text lives inside form XObjects. This census answers, per document, the questions
 * a go/no-go needs:
 *   - how many text runs there are, and how many are inside form XObjects;
 *   - how many can be DECODED to real text (ToUnicode, or a standard encoding);
 *   - how many could take a changed SHEET NUMBER (every digit 0-9 has a glyph in
 *     that run's font) and how many any ALPHANUMERIC change (A-Z a-z 0-9).
 *
 * ⚠ "Has a glyph" is decided per font from what the FILE can prove: an unembedded
 * simple font draws any WinAnsi character (the viewer supplies it); an embedded
 * program's own cmap says what it holds; a ToUnicode map lists what the producer
 * mapped. A character none of those shows is counted ABSENT — the census never
 * credits an edit the file cannot draw.
 */

export interface FontCensus {
  name: string;
  subtype: string;
  embedded: boolean;
  subset: boolean;
  toUnicode: boolean;
  /** How the characters were established: the reasons the edit sets below are what they are. */
  glyphSource: "viewer-supplied" | "program-cmap" | "tounicode" | "none";
  runs: number;
  chars: number;
  undecodableRuns: number;
  digitsEditable: boolean;
  alnumEditable: boolean;
  /** Up to 40 characters the font can draw, for a reader to sanity-check. */
  sample: string;
}

export interface DocumentCensus {
  pages: number;
  runs: number;
  runsInForms: number;
  chars: number;
  undecodableRuns: number;
  /** Runs containing a digit whose font has all ten digits. */
  runsWithDigits: number;
  digitEditableRuns: number;
  /** Runs whose font has A-Z, a-z and 0-9. */
  alnumEditableRuns: number;
  fonts: FontCensus[];
  /** Decoded text per page, in stream order (for the pdf.js cross-check). */
  textByPage: string[];
}

const DIGITS = "0123456789";
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

const WIN_ANSI: Map<number, string> = (() => {
  const m = new Map<number, string>();
  for (const cp of Encodings.WinAnsi.supportedCodePoints) m.set(Encodings.WinAnsi.encodeUnicodeCodePoint(cp).code, String.fromCodePoint(cp));
  return m;
})();

/**
 * ⚠⚠ What a SIMPLE font's codes mean, from §58.1's tables rather than this file's own
 * — `pdfaEncodings.simpleEncoding` reads MacRoman, an absent /Encoding as the built-in
 * StandardEncoding, and a /Differences dictionary under Adobe Glyph List names.
 *
 * ⚠⚠⚠ **MEASURED, 2026-09-17: this is Block B.** The census used to accept only the
 * two encodings it could name inline (`WinAnsiEncoding`, `StandardEncoding`-as-WinAnsi)
 * and returned `null` for anything else, which on the FHES bid set was 8 runs of
 * non-embedded Helvetica — **64 characters, the whole of the shortfall left after Block
 * A** (`docs/FHES_BLOCK_A.md`). The tables already existed and Edit Text already used
 * them (`edit/pageText.ts`'s `codecFor`); only the census did not.
 * ▶ The copies rule: one answer to "what does this code mean", read from the module
 * that owns it.
 * ⚠ `WIN_ANSI` is still needed below — it answers a different question, which characters
 * a viewer-supplied font can DRAW.
 */
function simpleMap(doc: PDFDocument, font: PDFDict): Map<number, string> | null {
  const enc = simpleEncoding(doc.context, font);
  return typeof enc === "string" ? null : enc.map;
}

interface FontModel {
  census: FontCensus;
  decode: (bytes: Uint8Array) => string | null;
  can: Set<string>;
}

function streamText(doc: PDFDocument, ref: unknown): string | null {
  const s = doc.context.lookup(ref as PDFRef);
  if (!(s instanceof PDFRawStream)) return null;
  try {
    return new TextDecoder("latin1").decode(decodePDFRawStream(s).decode());
  } catch {
    return null;
  }
}

function programChars(doc: PDFDocument, descriptor: PDFDict | undefined): Set<string> | null {
  const key = ["FontFile2", "FontFile3"].map((k) => descriptor?.get(PDFName.of(k))).find(Boolean);
  if (!key) return null;
  const s = doc.context.lookup(key);
  if (!(s instanceof PDFRawStream)) return null;
  try {
    const f = fontkit.create(decodePDFRawStream(s).decode());
    const set = new Set<string>();
    for (const cp of f.characterSet ?? []) set.add(String.fromCodePoint(cp));
    return set.size ? set : null;
  } catch {
    return null;
  }
}

function modelFont(doc: PDFDocument, font: PDFDict, name: string): FontModel {
  const subtype = font.get(PDFName.of("Subtype"))?.toString().slice(1) ?? "?";
  const base = font.get(PDFName.of("BaseFont"))?.toString().slice(1) ?? name;
  const descendant = subtype === "Type0" ? font.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray)?.lookupMaybe(0, PDFDict) : undefined;
  const descriptor = (descendant ?? font).lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
  const embedded = !!descriptor && ["FontFile", "FontFile2", "FontFile3"].some((k) => descriptor.has(PDFName.of(k)));
  const tu = font.get(PDFName.of("ToUnicode"));
  const tuText = tu ? streamText(doc, tu) : null;
  const map: ToUnicodeMap | null = tuText ? parseToUnicode(tuText) : null;
  const enc = font.lookup(PDFName.of("Encoding"));
  // ⚠ Every simple font gets §58.1's reader; only a Type0 font is excluded here (its
  // codes are a CMap's business, and without /ToUnicode this census refuses them).
  const simple = subtype !== "Type0" ? simpleMap(doc, font) : null;
  const simpleWinAnsi = subtype !== "Type0" && (!enc || enc.toString() === "/WinAnsiEncoding" || enc.toString() === "/StandardEncoding");

  const decode = (bytes: Uint8Array): string | null => {
    if (map) {
      // ⚠ A string ending mid-character is undecodable, NOT decodable-and-short: the
      // byte is gone before this loop starts. (docs/FHES_BLOCK_A.md §1(B).)
      if (partialCodeBytes(bytes, map.codeBytes) !== 0) return null;
      let out = "";
      for (const c of codesOf([...bytes], map.codeBytes)) {
        const t = map.toText.get(c);
        if (t === undefined) return null;
        out += t;
      }
      return out;
    }
    if (simple) {
      // ⚠ A code the encoding cannot establish makes the run NULL, as everywhere else in
      // §45.1 — never the text with a character missing. (Before this the WinAnsi branch
      // silently dropped such a byte; `textCensus.test.ts` pins the shape.)
      let out = "";
      for (const b of bytes) {
        const ch = simple.get(b);
        if (ch === undefined) return null;
        out += ch;
      }
      return out;
    }
    return null;
  };

  // What this font can DRAW, from the strongest evidence the file carries.
  let can = new Set<string>();
  let glyphSource: FontCensus["glyphSource"] = "none";
  if (!embedded && simpleWinAnsi) {
    can = new Set(WIN_ANSI.values());
    glyphSource = "viewer-supplied";
  } else {
    const prog = embedded ? programChars(doc, descriptor) : null;
    // ⚠ A program cmap is only trusted when codes can be written for it: a simple
    // WinAnsi font maps char → code directly; a font with ToUnicode maps through it.
    if (prog && (simpleWinAnsi || !map)) {
      can = simpleWinAnsi ? new Set([...prog].filter((ch) => [...WIN_ANSI.values()].includes(ch))) : prog;
      glyphSource = "program-cmap";
    } else if (map) {
      can = new Set(map.toCode.keys());
      glyphSource = "tounicode";
    }
  }
  const has = (chars: string) => [...chars].every((ch) => can.has(ch));
  return {
    decode,
    can,
    census: {
      name: base,
      subtype,
      embedded,
      subset: /^[A-Z]{6}\+/.test(base),
      toUnicode: !!map,
      glyphSource,
      runs: 0,
      chars: 0,
      undecodableRuns: 0,
      digitsEditable: has(DIGITS),
      alnumEditable: has(ALNUM),
      sample: [...can].filter((c) => c.trim()).slice(0, 40).join(""),
    },
  };
}

/** Concatenated, decoded content of a page or form. */
function contentBytes(doc: PDFDocument, contents: unknown): Uint8Array {
  const parts: Uint8Array[] = [];
  const add = (o: unknown) => {
    const s = doc.context.lookup(o as PDFRef);
    if (s instanceof PDFRawStream) parts.push(decodePDFRawStream(s).decode());
    else if (s instanceof PDFArray) for (let i = 0; i < s.size(); i++) add(s.get(i));
  };
  add(contents);
  const n = parts.reduce((a, p) => a + p.length + 1, 0);
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
    out[at++] = 0x0a;
  }
  return out;
}

export async function censusOf(bytes: Uint8Array): Promise<DocumentCensus> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const fonts = new Map<PDFDict, FontModel>();
  const result: DocumentCensus = {
    pages: doc.getPageCount(),
    runs: 0,
    runsInForms: 0,
    chars: 0,
    undecodableRuns: 0,
    runsWithDigits: 0,
    digitEditableRuns: 0,
    alnumEditableRuns: 0,
    fonts: [],
    textByPage: [],
  };

  const walk = (data: Uint8Array, resources: PDFDict | undefined, inForm: boolean, seenForms: Set<PDFStream>, page: string[]) => {
    const fontDict = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const xobjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    let current: FontModel | null = null;
    const show = (t: Token) => {
      const raw = t.value;
      if (!(raw instanceof Uint8Array)) return;
      result.runs++;
      if (inForm) result.runsInForms++;
      if (!current) {
        result.undecodableRuns++;
        return;
      }
      current.census.runs++;
      const text = current.decode(raw);
      if (text === null) {
        result.undecodableRuns++;
        current.census.undecodableRuns++;
        return;
      }
      page.push(text);
      result.chars += text.length;
      current.census.chars += text.length;
      if (/\d/.test(text)) {
        result.runsWithDigits++;
        if (current.census.digitsEditable) result.digitEditableRuns++;
      }
      if (current.census.alnumEditable) result.alnumEditableRuns++;
    };
    for (const op of operations(tokenize(data))) {
      switch (op.op) {
        case "Tf": {
          const nameTok = op.operands.find((o) => o.kind === "name");
          const ref = nameTok && fontDict?.get(PDFName.of(String(nameTok.value)));
          const dict = ref ? doc.context.lookupMaybe(ref, PDFDict) : undefined;
          if (dict) {
            if (!fonts.has(dict)) fonts.set(dict, modelFont(doc, dict, String(nameTok!.value)));
            current = fonts.get(dict)!;
          } else current = null;
          break;
        }
        case "Tj":
        case "'":
        case '"':
          op.operands.filter((o) => o.kind === "string" || o.kind === "hex").forEach(show);
          break;
        case "TJ":
          op.operands.filter((o) => o.kind === "string" || o.kind === "hex").forEach(show);
          break;
        case "Do": {
          const nameTok = op.operands.find((o) => o.kind === "name");
          const ref = nameTok && xobjects?.get(PDFName.of(String(nameTok.value)));
          const form = ref && doc.context.lookup(ref);
          if (form instanceof PDFRawStream && form.dict.get(PDFName.of("Subtype"))?.toString() === "/Form" && !seenForms.has(form)) {
            seenForms.add(form);
            const own = form.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? resources;
            walk(decodePDFRawStream(form).decode(), own, true, seenForms, page);
            seenForms.delete(form);
          }
          break;
        }
      }
    }
  };

  for (const p of doc.getPages()) {
    const page: string[] = [];
    walk(contentBytes(doc, p.node.get(PDFName.of("Contents"))), p.node.Resources(), false, new Set(), page);
    result.textByPage.push(page.join(""));
  }
  result.fonts = [...fonts.values()].map((f) => f.census);
  return result;
}
