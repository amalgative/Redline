import { Encodings } from "@pdf-lib/standard-fonts";
import { PDFArray, PDFDict, PDFName, PDFNumber, type PDFContext } from "pdf-lib";

/**
 * `spec.md` §58.1.1 — what character each CODE of a simple font draws, so an
 * installed program can be embedded with the right glyph behind every code.
 *
 * ⚠⚠ The answer for a code this file cannot establish is ABSENT. A code mapped to
 * the wrong character validates perfectly in PDF/A and draws the wrong letter, which
 * is worse than refusing — so every table here is built from a source that can be
 * checked, and every doubtful code is left out on purpose.
 */

/** Glyph name → Unicode, from pdf-lib's WinAnsi, Symbol and ZapfDingbats tables. */
const NAMED: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const enc of Object.values(Encodings)) {
    for (const cp of enc.supportedCodePoints) {
      const { name } = enc.encodeUnicodeCodePoint(cp);
      if (!m.has(name)) m.set(name, String.fromCodePoint(cp));
    }
  }
  // Latin ligatures and dotless i, which the three tables above do not carry.
  for (const [n, cp] of [["fi", 0xfb01], ["fl", 0xfb02], ["dotlessi", 0x131], ["ff", 0xfb00], ["ffi", 0xfb03], ["ffl", 0xfb04]] as const) m.set(n, String.fromCodePoint(cp));
  return m;
})();

/** Character → its standard glyph name (the first table that names it). */
const NAME_OF: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const [name, text] of NAMED) if (!m.has(text)) m.set(text, name);
  return m;
})();

/**
 * The standard glyph name for a character, or null.
 * ⚠ Why it matters: veraPDF looks a /Differences name up through the Adobe Glyph List,
 * and `uni00E9` is not in it where `eacute` is — measured 2026-09-17, a font written
 * with `uni00E9` failed 6.2.11.4.1-2, 6.2.11.5-1 and 6.2.11.6-2 for that one glyph.
 */
export function standardGlyphName(text: string): string | null {
  return NAME_OF.get(text) ?? null;
}

/** A glyph name as a character: a known name, `uniXXXX`, or `uXXXX[XX]`; else null. */
export function glyphNameToText(name: string): string | null {
  const known = NAMED.get(name);
  if (known) return known;
  const uni = /^uni([0-9A-F]{4})$/.exec(name);
  if (uni) return String.fromCodePoint(parseInt(uni[1], 16));
  const u = /^u([0-9A-F]{4,6})$/.exec(name);
  if (u) {
    const cp = parseInt(u[1], 16);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : null;
  }
  return null;
}

const WIN_ANSI: Map<number, string> = (() => {
  const m = new Map<number, string>();
  for (const cp of Encodings.WinAnsi.supportedCodePoints) m.set(Encodings.WinAnsi.encodeUnicodeCodePoint(cp).code, String.fromCodePoint(cp));
  return m;
})();

/**
 * PDF's MacRomanEncoding. ⚠ Built from the platform's `macintosh` decoder — which is
 * MODERN Mac OS Roman — minus every code where the two disagree or where PDF's table
 * (ISO 32000 Annex D) defines no Latin glyph: the math and Greek symbols Mac OS put
 * at 0xAD, 0xB0, 0xB2, 0xB3, 0xB5-0xBA, 0xBD, 0xC3, 0xC5, 0xC6, 0xD7, the euro/currency
 * swap at 0xDB, and the Apple logo at 0xF0. Those are unmapped, so a drawing that uses
 * one is refused by name instead of drawn with a guess.
 */
const MAC_ROMAN: Map<number, string> = (() => {
  const m = new Map<number, string>();
  const doubtful = new Set([0xad, 0xb0, 0xb2, 0xb3, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xbd, 0xc3, 0xc5, 0xc6, 0xd7, 0xdb, 0xf0]);
  const dec = new TextDecoder("macintosh");
  for (let c = 32; c <= 255; c++) {
    if (c === 127 || doubtful.has(c)) continue;
    m.set(c, dec.decode(new Uint8Array([c])));
  }
  return m;
})();

/**
 * StandardEncoding, as far as it can be stated safely: printable ASCII, where it
 * agrees with WinAnsi except at 39 and 96 (`fontMetrics.ts` measured both). Codes
 * 128-255 are left unmapped — StandardEncoding places them differently from every
 * table here, and a drawing that uses one is refused.
 */
const STANDARD: Map<number, string> = (() => {
  const m = new Map<number, string>();
  for (let c = 32; c <= 126; c++) m.set(c, String.fromCharCode(c));
  m.set(39, "’");
  m.set(96, "‘");
  return m;
})();

export interface SimpleEncoding {
  /** code → character, for every code this file lets us establish. */
  map: Map<number, string>;
  /** Codes named in /Differences whose glyph name is not one we can read. */
  unknownNames: Map<number, string>;
  /** The /Differences codes, in order — to restate them under standard names. */
  differenceCodes: number[];
  /** The base encoding of a /Differences dictionary. */
  base?: string;
  /** The encoding the embedded font should declare (PDF/A 6.2.11.6). */
  declare: "WinAnsiEncoding" | "MacRomanEncoding" | "differences" | "standard-as-differences";
}

/**
 * A simple font's code → character map, from its /Encoding.
 * `absent` means the font's built-in encoding, read as StandardEncoding (the base-14
 * text fonts' built-in).
 */
export function simpleEncoding(ctx: PDFContext, font: PDFDict): SimpleEncoding | string {
  const enc = ctx.lookup(font.get(PDFName.of("Encoding")));
  const named = (n: string) =>
    n === "WinAnsiEncoding" ? new Map(WIN_ANSI) : n === "MacRomanEncoding" ? new Map(MAC_ROMAN) : n === "StandardEncoding" ? new Map(STANDARD) : null;
  if (!enc) return { map: new Map(STANDARD), unknownNames: new Map(), differenceCodes: [], declare: "standard-as-differences" };
  if (enc instanceof PDFName) {
    const n = enc.asString().slice(1);
    const map = named(n);
    if (!map) return `the ${n} encoding`;
    return { map, unknownNames: new Map(), differenceCodes: [], declare: n === "StandardEncoding" ? "standard-as-differences" : (n as SimpleEncoding["declare"]) };
  }
  if (!(enc instanceof PDFDict)) return "an encoding this version cannot read";
  const baseObj = enc.lookup(PDFName.of("BaseEncoding"));
  const base = baseObj instanceof PDFName ? baseObj.asString().slice(1) : "StandardEncoding";
  const map = named(base);
  if (!map) return `a /Differences encoding over ${base}`;
  const unknownNames = new Map<number, string>();
  const differenceCodes: number[] = [];
  const diffs = enc.lookup(PDFName.of("Differences"));
  if (diffs instanceof PDFArray) {
    let code = 0;
    for (let i = 0; i < diffs.size(); i++) {
      const item = diffs.lookup(i);
      if (item instanceof PDFNumber) code = item.asNumber();
      else if (item instanceof PDFName) {
        const name = item.asString().slice(1);
        differenceCodes.push(code);
        const text = glyphNameToText(name);
        if (text) map.set(code, text);
        else {
          map.delete(code);
          unknownNames.set(code, name);
        }
        code++;
      }
    }
  }
  return { map, unknownNames, differenceCodes, base, declare: "differences" };
}

