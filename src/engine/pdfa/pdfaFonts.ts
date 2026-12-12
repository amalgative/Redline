import fontkit from "@pdf-lib/fontkit";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFPage, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { parseToUnicode } from "../edit/toUnicode";
import { simpleEncoding, standardGlyphName, type SimpleEncoding } from "./pdfaEncodings";
import { fontUsage } from "./pdfaUsage";
import { prepareFace, type FaceFile } from "../fonts/prepareFace";

/**
 * `spec.md` §58.1.1 — every font the file uses, embedded. The owner's rule
 * (2026-09-17): from THIS computer when the same font is installed; otherwise ASK,
 * per font, whether to use a named lookalike; never substitute without the answer.
 *
 * What it can embed (widened 2026-09-17, owner's pick):
 *   - simple fonts (Type1 / TrueType) with WinAnsi, MacRoman, a built-in
 *     StandardEncoding, or a /Differences encoding whose drawn glyph names it can
 *     read — from a TrueType (glyf) OR an OpenType-CFF program;
 *   - a non-embedded CID (Type0, CIDFontType2, Identity) font, from the SAME font
 *     installed, verified glyph by glyph against the file's /ToUnicode.
 * ⚠⚠ Everything else is REFUSED by name. A guessed code → glyph mapping produces a
 * file that validates while drawing the wrong letters — the one outcome worse than a
 * refusal.
 */

/** A font name as a PDF writes it, taken apart. */
export interface ParsedFontName {
  /** The name without a subset tag (`ABCDEF+`). */
  postScriptName: string;
  family: string;
  bold: boolean;
  italic: boolean;
}

/** The base-14 names, whose families are not spelled in the name itself. */
const BASE14_FAMILY: Record<string, string> = { Helvetica: "Helvetica", Times: "Times", Courier: "Courier" };

/**
 * `Arial-BoldItalicMT`, `TimesNewRomanPS-BoldMT`, `Helvetica-Oblique`, `Arial,Bold`,
 * `ABCDEF+Calibri-Light` → family and style.
 * ⚠ A heuristic over naming CONVENTIONS, used only to find an installed face and to
 * word a question; the PostScript name is tried first and needs no heuristic.
 */
export function parseFontName(baseFont: string): ParsedFontName {
  const postScriptName = baseFont.replace(/^\/?/, "").replace(/^[A-Z]{6}\+/, "");
  const [rawFamily, rawStyle = ""] = postScriptName.split(/[-,]/, 2);
  const style = rawStyle.toLowerCase();
  const bold = /bold|black|heavy|semibold|demi/.test(style);
  const italic = /italic|oblique/.test(style);
  let family = rawFamily.replace(/(PSMT|PS|MT)$/, "");
  if (family === "Times" || /^Times(-Roman)?$/.test(postScriptName)) family = "Times";
  family = BASE14_FAMILY[family] ?? family.replace(/([a-z])([A-Z])/g, "$1 $2");
  return { postScriptName, family, bold, italic };
}

/** Metric-compatible families, in preference order — §58.1.1's lookalike table. */
export const LOOKALIKES: Record<string, string[]> = {
  helvetica: ["Arial", "Liberation Sans", "Arimo", "Helvetica Neue"],
  arial: ["Liberation Sans", "Arimo", "Helvetica"],
  times: ["Times New Roman", "Liberation Serif", "Tinos"],
  "times new roman": ["Liberation Serif", "Tinos", "Times"],
  courier: ["Courier New", "Liberation Mono", "Cousine"],
  "courier new": ["Liberation Mono", "Cousine", "Courier"],
  calibri: ["Carlito"],
  cambria: ["Caladea"],
};

/** What the converter needs from the computer's fonts. */
export interface PdfaFontSource {
  /** The installed face that IS this font — by PostScript name, else family and style. */
  exact(name: ParsedFontName): Promise<FaceFile | null>;
  /** Installed families that could stand in for it, from `LOOKALIKES`. */
  lookalikes(name: ParsedFontName): string[];
  /** A named family's face at this style. */
  face(family: string, bold: boolean, italic: boolean): Promise<FaceFile | null>;
}

export interface FontUse {
  /** The font's name as the file writes it (subset tag removed). */
  name: string;
  /** 1-based pages that draw with it. */
  pages: number[];
}

export type FontOutcome =
  | { kind: "embedded"; name: string; from: "installed" | "lookalike"; family?: string; bytes: number }
  | { kind: "already"; name: string };

export type FontProblem =
  | { kind: "needs-lookalike"; use: FontUse; lookalikes: string[] }
  | { kind: "no-lookalike"; use: FontUse }
  | { kind: "declined"; use: FontUse }
  | { kind: "restricted"; use: FontUse; family: string }
  | { kind: "unsupported"; use: FontUse; why: string };

const FILE_KEYS = ["FontFile", "FontFile2", "FontFile3"].map((k) => PDFName.of(k));

/** Every font dictionary a page draws with, including inside form XObjects. */
function fontsOfPage(doc: PDFDocument, page: PDFPage): PDFRef[] {
  const out = new Set<PDFRef>();
  const seen = new Set<PDFDict>();
  const walk = (resources: PDFDict | undefined) => {
    if (!resources || seen.has(resources)) return;
    seen.add(resources);
    const fonts = resources.lookupMaybe(PDFName.of("Font"), PDFDict);
    for (const [, v] of fonts?.entries() ?? []) if (v instanceof PDFRef) out.add(v);
    const xobjects = resources.lookupMaybe(PDFName.of("XObject"), PDFDict);
    for (const [, v] of xobjects?.entries() ?? []) {
      const x = doc.context.lookup(v);
      const dict = (x as { dict?: PDFDict })?.dict;
      if (dict?.get(PDFName.of("Subtype"))?.toString() === "/Form") walk(dict.lookupMaybe(PDFName.of("Resources"), PDFDict));
    }
  };
  walk(page.node.Resources());
  // Annotation appearances draw too.
  const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  for (let i = 0; i < (annots?.size() ?? 0); i++) {
    const a = annots!.lookupMaybe(i, PDFDict);
    const ap = a?.lookupMaybe(PDFName.of("AP"), PDFDict);
    for (const [, v] of ap?.entries() ?? []) {
      const s = doc.context.lookup(v);
      const dict = (s as { dict?: PDFDict })?.dict;
      if (dict) walk(dict.lookupMaybe(PDFName.of("Resources"), PDFDict));
      else if (s instanceof PDFDict) for (const [, sv] of s.entries()) walk((doc.context.lookup(sv) as { dict?: PDFDict })?.dict?.lookupMaybe(PDFName.of("Resources"), PDFDict));
    }
  }
  return [...out];
}

/** A program already embedded in this document, shared by every dictionary that uses the face. */
interface EmbeddedProgram {
  descriptor: PDFRef;
  psName: string;
  bytes: number;
}

type FontkitFont = ReturnType<typeof fontkit.create>;

const isCff = (fk: FontkitFont) => !!(fk as unknown as { cff?: unknown }).cff;

/** One descriptor + font file per face, shared (sample.pdf grew 8 KB → 823 KB without it). */
function programFor(
  doc: PDFDocument,
  fk: FontkitFont,
  program: Uint8Array,
  italicFlag: boolean,
  fallbackName: string,
  shared: Map<string, EmbeddedProgram>,
  key: string,
): EmbeddedProgram {
  const reused = shared.get(key);
  if (reused) return { ...reused, bytes: 0 };
  const scale = 1000 / fk.unitsPerEm;
  const cff = isCff(fk);
  // ⚠ A CFF-flavoured OpenType program goes in as FontFile3 /OpenType; a glyf one as FontFile2.
  const file = cff
    ? doc.context.flateStream(program, { Subtype: "OpenType" })
    : doc.context.flateStream(program, { Length1: program.length });
  const fileRef = doc.context.register(file);
  const psName = (fk.postscriptName ?? fallbackName).replace(/[^\x21-\x7e]/g, "");
  const advance0 = fk.getGlyph(0).advanceWidth;
  const monospaced = [0x41, 0x69, 0x57].every((cp) => fk.hasGlyphForCodePoint(cp) && fk.glyphForCodePoint(cp).advanceWidth === advance0);
  const descriptor = doc.context.obj({
    Type: "FontDescriptor",
    FontName: PDFName.of(psName),
    Flags: (monospaced ? 1 : 0) | 32 | (italicFlag ? 64 : 0), // FixedPitch | Nonsymbolic | Italic
    FontBBox: [fk.bbox.minX, fk.bbox.minY, fk.bbox.maxX, fk.bbox.maxY].map((v) => Math.round(v * scale)),
    ItalicAngle: fk.italicAngle,
    Ascent: Math.round(fk.ascent * scale),
    Descent: Math.round(fk.descent * scale),
    CapHeight: Math.round((fk.capHeight || fk.ascent) * scale),
    StemV: 80,
    [cff ? "FontFile3" : "FontFile2"]: fileRef,
  });
  const entry = { descriptor: doc.context.register(descriptor), psName, bytes: program.length };
  shared.set(key, entry);
  return entry;
}

/**
 * Put a program into a SIMPLE font dictionary: every drawn code resolved to a
 * character through the font's own encoding, the widths taken from the program
 * (ISO 19005 6.2.11.5 compares them — mutation: +50 to every width fails veraPDF),
 * and an encoding PDF/A accepts for a non-symbolic TrueType font (6.2.11.6).
 * Returns the bytes added, or why this program cannot draw what the page draws.
 */
function embedIntoSimpleFont(
  doc: PDFDocument,
  font: PDFDict,
  program: Uint8Array,
  italicFlag: boolean,
  shared: Map<string, EmbeddedProgram>,
  key: string,
  encoding: SimpleEncoding,
  used: ReadonlySet<number>,
): number | string {
  const fk = fontkit.create(program);
  const lacking = [...used].map((c) => encoding.map.get(c)).filter((ch): ch is string => !!ch && !/\s/.test(ch) && !fk.hasGlyphForCodePoint(ch.codePointAt(0)!));
  if (lacking.length) return `the font used for it has no glyph for ${[...new Set(lacking)].join(" ")}`;
  const scale = 1000 / fk.unitsPerEm;
  const widths: number[] = [];
  for (let code = 0; code <= 255; code++) {
    const ch = encoding.map.get(code);
    const cp = ch?.codePointAt(0);
    const glyph = cp !== undefined && fk.hasGlyphForCodePoint(cp) ? fk.glyphForCodePoint(cp) : fk.getGlyph(0);
    widths.push(Math.round(glyph.advanceWidth * scale));
  }
  const p = programFor(doc, fk, program, italicFlag, font.get(PDFName.of("BaseFont"))?.toString().slice(1) ?? "Font", shared, key);
  font.set(PDFName.of("Subtype"), PDFName.of("TrueType"));
  font.set(PDFName.of("BaseFont"), PDFName.of(p.psName));
  font.set(PDFName.of("FirstChar"), PDFNumber.of(0));
  font.set(PDFName.of("LastChar"), PDFNumber.of(255));
  font.set(PDFName.of("Widths"), doc.context.obj(widths));
  font.set(PDFName.of("FontDescriptor"), p.descriptor);
  if (encoding.declare === "WinAnsiEncoding" || encoding.declare === "MacRomanEncoding") {
    font.set(PDFName.of("Encoding"), PDFName.of(encoding.declare));
  } else if (encoding.declare === "standard-as-differences") {
    // ⚠ A built-in StandardEncoding is restated as WinAnsi plus the two codes where
    // they differ (39 quoteright, 96 quoteleft — `fontMetrics.ts` measured both), so
    // an apostrophe stays the glyph the original drew.
    font.set(PDFName.of("Encoding"), doc.context.obj({ Type: "Encoding", BaseEncoding: "WinAnsiEncoding", Differences: [39, PDFName.of("quoteright"), 96, PDFName.of("quoteleft")] }));
  }
  else {
    // /Differences: restated with each code's STANDARD glyph name — the same characters,
    // under names a PDF/A reader resolves (`standardGlyphName`). A code whose character
    // has no standard name keeps its original name.
    const diffs: (number | PDFName)[] = [];
    // ⚠ /BaseEncoding may only be WinAnsi, MacRoman or MacExpert. A dictionary that
    // named none (so StandardEncoding) is restated over WinAnsi with the two codes where
    // they differ added first — a later /Differences entry for either still wins.
    const overStandard = (encoding.base ?? "StandardEncoding") === "StandardEncoding";
    if (overStandard) diffs.push(39, PDFName.of("quoteright"), 96, PDFName.of("quoteleft"));
    for (const code of encoding.differenceCodes) {
      const ch = encoding.map.get(code);
      const name = (ch && standardGlyphName(ch)) ?? encoding.unknownNames.get(code);
      if (name) diffs.push(code, PDFName.of(name));
    }
    font.set(PDFName.of("Encoding"), doc.context.obj({ Type: "Encoding", BaseEncoding: overStandard ? "WinAnsiEncoding" : encoding.base, Differences: diffs }));
  }
  return p.bytes;
}

/**
 * Put the SAME font back into a non-embedded CID (Type0) font — never a lookalike.
 *
 * ⚠⚠ A CID font's codes are GLYPH NUMBERS of the program its producer had. Another
 * font — or another VERSION of the same one — numbers its glyphs differently, and
 * would draw other letters with no error anywhere. So the installed program is
 * accepted only if, for EVERY code the file draws, the glyph at that number is the
 * character the file's own /ToUnicode says it is. One disagreement refuses the font.
 */
function embedIntoCidFont(
  doc: PDFDocument,
  font: PDFDict,
  program: Uint8Array,
  shared: Map<string, EmbeddedProgram>,
  key: string,
  used: ReadonlySet<number>,
): number | string {
  const desc = font.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray)?.lookupMaybe(0, PDFDict);
  if (!desc) return "a CID font with no descendant font";
  if (desc.get(PDFName.of("Subtype"))?.toString() !== "/CIDFontType2") return "a CFF-based CID font that is not embedded";
  const map = desc.get(PDFName.of("CIDToGIDMap"));
  if (map && map.toString() !== "/Identity") return "a CID font with a custom glyph map";
  const tuStream = doc.context.lookup(font.get(PDFName.of("ToUnicode")));
  if (!(tuStream instanceof PDFRawStream)) return "a CID font with no /ToUnicode, so the installed font cannot be checked against it";
  const tu = parseToUnicode(new TextDecoder("latin1").decode(decodePDFRawStream(tuStream).decode()));
  const fk = fontkit.create(program);
  if (isCff(fk)) return "a CID font whose installed program is CFF-based";
  const wrong: string[] = [];
  for (const cid of used) {
    const expected = tu.toText.get(cid);
    if (!expected || !expected.trim()) continue;
    // ⚠ Asked character → glyph, not glyph → characters: pdf-lib's fontkit leaves a
    // glyph's `codePoints` EMPTY unless it was reached through its character (measured
    // 2026-09-17 — the first version refused the same font as "a different version").
    // ⚠ A producer that drew an ALTERNATE glyph for a character (small caps, a
    // ligature) is refused too. That errs toward refusing, never toward wrong letters.
    const cp = expected.codePointAt(0)!;
    const glyph = fk.hasGlyphForCodePoint(cp) ? fk.glyphForCodePoint(cp) : null;
    if (!glyph || glyph.id !== cid) {
      wrong.push(`glyph ${cid} should be “${expected}”`);
      if (wrong.length >= 3) break;
    }
  }
  if (wrong.length) return `the installed font is a different version from the one the drawing was made with (${wrong.join("; ")})`;
  const scale = 1000 / fk.unitsPerEm;
  const p = programFor(doc, fk, program, false, font.get(PDFName.of("BaseFont"))?.toString().slice(1) ?? "Font", shared, key);
  const w: (number | number[])[] = [];
  for (const cid of [...used].sort((a, b) => a - b)) w.push(cid, [Math.round(fk.getGlyph(Math.min(cid, fk.numGlyphs - 1)).advanceWidth * scale)]);
  desc.set(PDFName.of("FontDescriptor"), p.descriptor);
  desc.set(PDFName.of("CIDToGIDMap"), PDFName.of("Identity"));
  desc.set(PDFName.of("W"), doc.context.obj(w.map((x) => (Array.isArray(x) ? doc.context.obj(x) : x))));
  desc.set(PDFName.of("BaseFont"), PDFName.of(p.psName));
  font.set(PDFName.of("BaseFont"), PDFName.of(p.psName));
  return p.bytes;
}

/**
 * §58.1.1 — embed every font the pages use.
 *
 * Returns what was embedded, and what STOPS the conversion. ⚠ Nothing is written for
 * a font with a problem, and the caller must not save while any problem remains:
 * `needs-lookalike` is a question for the user, answered through `approved`
 * (the font's name → the family they chose, or `null` for "no").
 */
export async function embedFonts(
  doc: PDFDocument,
  source: PdfaFontSource,
  approved: Readonly<Record<string, string | null>>,
): Promise<{ done: FontOutcome[]; problems: FontProblem[] }> {
  const uses = new Map<PDFRef, { name: string; pages: Set<number> }>();
  doc.getPages().forEach((page, i) => {
    for (const ref of fontsOfPage(doc, page)) {
      const font = doc.context.lookupMaybe(ref, PDFDict);
      const name = parseFontName(font?.get(PDFName.of("BaseFont"))?.toString() ?? "/Unnamed").postScriptName;
      const u = uses.get(ref) ?? { name, pages: new Set<number>() };
      u.pages.add(i + 1);
      uses.set(ref, u);
    }
  });

  const done: FontOutcome[] = [];
  const problems: FontProblem[] = [];
  const shared = new Map<string, EmbeddedProgram>();
  const usage = fontUsage(doc);

  for (const [ref, u] of uses) {
    const font = doc.context.lookupMaybe(ref, PDFDict)!;
    const use: FontUse = { name: u.name, pages: [...u.pages].sort((a, b) => a - b) };
    const fd = font.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
    const sub = font.get(PDFName.of("Subtype"))?.toString();
    if (sub === "/Type3") continue; // glyphs are content streams, nothing to embed
    if (fd && FILE_KEYS.some((k) => fd.has(k))) {
      done.push({ kind: "already", name: u.name });
      continue;
    }
    const used = usage.get(ref);
    const parsed = parseFontName(u.name);

    if (sub === "/Type0") {
      const desc = font.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray)?.lookupMaybe(0, PDFDict);
      const dfd = desc?.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
      if (dfd && FILE_KEYS.some((k) => dfd.has(k))) {
        done.push({ kind: "already", name: u.name });
        continue;
      }
      if (!used || used.codeWidth === null) {
        problems.push({ kind: "unsupported", use, why: `${u.name} is a CID font with an encoding this version cannot read` });
        continue;
      }
      // ⚠ Exact only — see `embedIntoCidFont`: no lookalike can stand in for a CID font.
      const file = await source.exact(parsed);
      if (!file) {
        problems.push({ kind: "unsupported", use, why: `${u.name} is not installed on this computer, and a similar font cannot stand in for this kind of font` });
        continue;
      }
      const prepared = prepareFace(file);
      if ("fallback" in prepared) {
        problems.push(prepared.fallback === "restricted" ? { kind: "restricted", use, family: parsed.family } : { kind: "unsupported", use, why: `the installed file for ${u.name} could not be read` });
        continue;
      }
      const r = embedIntoCidFont(doc, font, prepared.bytes, shared, `cid|${u.name}`, used.codes);
      if (typeof r === "string") problems.push({ kind: "unsupported", use, why: `${u.name}: ${r}` });
      else done.push({ kind: "embedded", name: u.name, from: "installed", bytes: r });
      continue;
    }

    if (sub !== "/Type1" && sub !== "/TrueType" && sub !== "/MMType1") {
      problems.push({ kind: "unsupported", use, why: `${u.name} is a ${sub ?? "untyped"} font, which this version cannot embed` });
      continue;
    }
    const encoding = simpleEncoding(doc.context, font);
    if (typeof encoding === "string") {
      problems.push({ kind: "unsupported", use, why: `${u.name} uses ${encoding}, which this version cannot read` });
      continue;
    }
    // ⚠ Refused only for codes the pages DRAW — a code nothing draws cannot draw wrong.
    const unmapped = [...(used?.codes ?? [])].filter((c) => !encoding.map.has(c));
    if (unmapped.length) {
      const names = unmapped.slice(0, 4).map((c) => (encoding.unknownNames.has(c) ? `/${encoding.unknownNames.get(c)}` : `code ${c}`));
      problems.push({ kind: "unsupported", use, why: `${u.name} draws characters this version cannot identify (${names.join(", ")})` });
      continue;
    }
    let file = await source.exact(parsed);
    let from: "installed" | "lookalike" = "installed";
    let family: string | undefined;
    if (!file) {
      const answer = approved[u.name];
      const options = source.lookalikes(parsed);
      if (answer === undefined) {
        problems.push(options.length ? { kind: "needs-lookalike", use, lookalikes: options } : { kind: "no-lookalike", use });
        continue;
      }
      if (answer === null) {
        problems.push({ kind: "declined", use });
        continue;
      }
      file = await source.face(answer, parsed.bold, parsed.italic);
      from = "lookalike";
      family = answer;
      if (!file) {
        problems.push({ kind: "no-lookalike", use });
        continue;
      }
    }
    const prepared = prepareFace(file);
    if ("fallback" in prepared) {
      problems.push(
        prepared.fallback === "restricted"
          ? { kind: "restricted", use, family: family ?? parsed.family }
          : { kind: "unsupported", use, why: `the installed file for ${u.name} could not be read` },
      );
      continue;
    }
    const r = embedIntoSimpleFont(doc, font, prepared.bytes, parsed.italic, shared, `${family ?? ""}|${u.name}`, encoding, used?.codes ?? new Set());
    if (typeof r === "string") problems.push({ kind: "unsupported", use, why: `${u.name}: ${r}` });
    else done.push({ kind: "embedded", name: u.name, from, ...(family ? { family } : {}), bytes: r });
  }
  return { done, problems };
}
