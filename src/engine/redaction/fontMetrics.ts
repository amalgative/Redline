/**
 * Glyph widths for a font in a page's resources — §179 brick 2a.
 *
 * ⚠⚠ **THE DEFAULT ANSWER IS REFUSAL, AND THAT IS THE WHOLE DESIGN.** To decide
 * which glyphs sit inside a redaction rectangle you must know how wide each one
 * is. If the widths cannot be resolved, the honest outcome is *"this page cannot
 * be redacted by this build"* — not a guess. A guessed width puts glyph
 * boundaries in the wrong place, and the failure is silent and one-directional:
 * the user is told the content is gone and it is still there. **Every unhandled
 * font construct below returns `ok: false` with a reason a human can act on.**
 *
 * ⚠ Over-covering is safe; under-covering is a disclosure. Where a choice is
 * genuinely arbitrary this file takes the generous one and says so.
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream, type PDFContext } from "pdf-lib";
import { Encodings, Font as StandardFont, FontNames } from "@pdf-lib/standard-fonts";

/** Widths are in glyph space: 1/1000 of the text size. */
/**
 * ⚠⚠ **CODES WHERE StandardEncoding AND WinAnsiEncoding NAME DIFFERENT GLYPHS,
 * MEASURED — not recalled.** Over 32..126 there are exactly two, and in a
 * proportional face they have different WIDTHS, so the difference is not
 * cosmetic:
 *
 *   | code | Standard     | WinAnsi      | Helvetica | Times-Roman |
 *   |------|--------------|--------------|-----------|-------------|
 *   | 39   | quoteright   | quotesingle  | 222 / 191 | 333 / 180   |
 *   | 96   | quoteleft    | grave        | 222 / 333 | 333 / 333   |
 *
 * ⚠ Courier is monospaced and agrees at 600, which is exactly why a check that
 * only tried Courier would report the whole problem away.
 *
 * ⚠⚠ **HOW THIS WAS ESTABLISHED, because a hard-coded table asserted in prose is
 * the thing this repo keeps getting burnt by.** `@pdf-lib/standard-fonts` has no
 * StandardEncoding at all — it ships Symbol, ZapfDingbats and WinAnsi only — so
 * the comparison was made against **pdfjs-dist's** tables, a second and
 * independently-maintained package. The two packages' WinAnsi tables were diffed
 * against each other first, to prove the extraction was sound before trusting
 * what it said: **7 disagreements, every one of them at code ≥ 127.** Over
 * 32..126 the two packages agree completely. `fontMetrics.encodings.test.ts`
 * re-runs both diffs so an upgrade to either package cannot quietly move this.
 */
export const STANDARD_VS_WINANSI = new Set([39, 96]);

export interface FontMetrics {
  /** Width of one character code, in glyph space. */
  widthOf(code: number): number;

  /**
   * ⚠⚠ Non-undefined ⇒ **REFUSE THE PAGE.** Returns why this particular code
   * cannot be measured even though the font as a whole could be resolved. Only
   * an ASSUMED encoding populates this; a declared `/WinAnsiEncoding` or an
   * explicit `/Widths` array leaves it undefined for every code.
   */
  ambiguousCode?(code: number): string | undefined;
  /** Top of the glyph box as a fraction of text size. Generous by design. */
  ascent: number;
  /** Bottom, as a NEGATIVE fraction of text size. Generous by design. */
  descent: number;
  /** True when each code is one byte. ⚠ Word spacing applies to byte 32 only then. */
  singleByte: boolean;
}

export type MetricsResult = { ok: true; metrics: FontMetrics } | { ok: false; reason: string };

/**
 * ⚠ Deliberately generous, and only used when the font declares no `FontBBox`.
 * A box that is too tall over-detects, which over-redacts; too short
 * under-detects, which leaks. Ascent 1.0 and descent -0.3 of the text size
 * comfortably contain Latin text at any of the standard faces.
 */
const FALLBACK_ASCENT = 1.0;
const FALLBACK_DESCENT = -0.3;

const STANDARD_14 = new Set<string>(Object.values(FontNames) as string[]);

/* ⚠ The two standard-14 faces whose BUILT-IN encoding is not StandardEncoding.
   Their own tables share almost nothing with WinAnsi, so an absent /Encoding
   there cannot be assumed away — it still refuses. */
const SYMBOLIC_14 = new Set<string>(["Symbol", "ZapfDingbats"]);

function asName(ctx: PDFContext, dict: PDFDict, key: string): PDFName | undefined {
  const v = ctx.lookup(dict.get(PDFName.of(key)));
  return v instanceof PDFName ? v : undefined;
}

/**
 * §9.6.6.1 — `/Differences` is a flat array mixing NUMBERS and NAMES: a number
 * sets the current code, and each name that follows assigns to it and then
 * increments. ⚠ It is NOT a list of pairs, and reading it as pairs silently
 * mis-assigns every glyph after the first run — the kind of error that shifts
 * widths a little rather than failing, so nothing would look broken.
 */
function readDifferences(ctx: PDFContext, enc: PDFDict): Map<number, string> {
  const out = new Map<number, string>();
  const arr = ctx.lookup(enc.get(PDFName.of("Differences")));
  if (!(arr instanceof PDFArray)) return out;
  let code = -1;
  for (const raw of arr.asArray()) {
    const v = ctx.lookup(raw);
    if (v instanceof PDFNumber) { code = v.asNumber(); continue; }
    /* ⚠ A name before any number has no code to attach to — skip it rather than
       guessing 0, which would claim a glyph for a code the file never mentioned. */
    if (v instanceof PDFName && code >= 0) out.set(code++, v.asString().replace(/^\//, ""));
  }
  return out;
}

/**
 * WinAnsi character code → glyph name.
 *
 * ⚠ Built by INVERTING the encoding's public `encodeUnicodeCodePoint`, because
 * its own `unicodeMappings` table is private. The alternative was transcribing
 * 218 code-point/glyph pairs into this file, which is a second copy of a table
 * that already exists and would drift from it silently. Computed once.
 */
let WIN_ANSI: Map<number, string> | undefined;
function winAnsiCodeToGlyph(): Map<number, string> {
  if (WIN_ANSI) return WIN_ANSI;
  const m = new Map<number, string>();
  for (const cp of Encodings.WinAnsi.supportedCodePoints) {
    const { code, name } = Encodings.WinAnsi.encodeUnicodeCodePoint(cp);
    /* ⚠ First writer wins: several code points can encode to one code, and the
       glyph NAME is what carries the width, so any of them gives the same
       answer. Asserted in the tests rather than assumed. */
    if (!m.has(code)) m.set(code, name);
  }
  return (WIN_ANSI = m);
}

/** `/ABCDEF+Helvetica-Bold` → `Helvetica-Bold`; a subset tag is six caps + `+`. */
function stripSubsetTag(base: string): string {
  return /^[A-Z]{6}\+/.test(base) ? base.slice(7) : base;
}

function num(ctx: PDFContext, d: PDFDict, key: string): number | undefined {
  const v = ctx.lookup(d.get(PDFName.of(key)));
  return v instanceof PDFNumber ? v.asNumber() : undefined;
}

/** `FontBBox` is in glyph space; convert to fractions of text size. */
function bboxFractions(ctx: PDFContext, descriptor: PDFDict | undefined): { ascent: number; descent: number } {
  if (!descriptor) return { ascent: FALLBACK_ASCENT, descent: FALLBACK_DESCENT };
  const asc = num(ctx, descriptor, "Ascent");
  const desc = num(ctx, descriptor, "Descent");
  /* ⚠ Both must be present and sane, or fall back to the generous pair. A
     descriptor with Ascent 0 is not a zero-height font, it is a broken one. */
  if (asc === undefined || desc === undefined || asc <= 0) return { ascent: FALLBACK_ASCENT, descent: FALLBACK_DESCENT };
  return { ascent: asc / 1000, descent: desc / 1000 };
}

/**
 * §9.7.4.3 — a CIDFont's `/W` array, expanded to a CID → width map.
 *
 * ⚠⚠ **TWO GRAMMARS IN ONE FLAT ARRAY, AND THEY ARE TOLD APART BY THE TYPE OF
 * THE SECOND ITEM.** `c [w1 w2 …]` gives consecutive widths from `c`;
 * `c1 c2 w` gives ONE width to every CID from `c1` to `c2`. Reading the second
 * form as the first would take `c2` for a width and silently mis-measure a
 * whole range.
 *
 * ⚠⚠⚠ **THE RANGE FORM HAS NO REAL-DOCUMENT COVERAGE HERE.** Measured over all
 * 12 Type0 fonts in `fixtures/`: **every** `/W` run is the `c [w…]` list form
 * and **not one** is `c1 c2 w`. It is implemented from §9.7.4.3 and tested
 * synthetically. Written down so it is not later mistaken for something a
 * fixture proved.
 *
 * Returns null when the array is malformed — the caller then refuses rather than
 * measuring some glyphs and guessing the rest.
 */
function readCidWidths(ctx: PDFContext, arr: PDFArray): Map<number, number> | null {
  const out = new Map<number, number>();
  const items = arr.asArray().map((v) => ctx.lookup(v));
  let i = 0;
  while (i < items.length) {
    const first = items[i];
    if (!(first instanceof PDFNumber)) return null;
    const start = first.asNumber();
    const second = items[i + 1];
    if (second instanceof PDFArray) {
      const ws = second.asArray().map((v) => ctx.lookup(v));
      for (let k = 0; k < ws.length; k++) {
        const w = ws[k];
        if (!(w instanceof PDFNumber)) return null;
        out.set(start + k, w.asNumber());
      }
      i += 2;
      continue;
    }
    const third = items[i + 2];
    if (second instanceof PDFNumber && third instanceof PDFNumber) {
      const end = second.asNumber();
      /* ⚠ A descending or absurd range is malformed; refuse rather than loop. */
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 65_535) return null;
      for (let c = start; c <= end; c++) out.set(c, third.asNumber());
      i += 3;
      continue;
    }
    return null;
  }
  return out;
}

/** What an embedded CMap says about code width and code → CID. */
interface CMapShape {
  /** Bytes per code. ⚠ Only 1 is supported here; see `cidMetrics`. */
  codeBytes: number;
  /** CID for a code, or undefined when the CMap does not name it. */
  cidOf(code: number): number | undefined;
}

/**
 * §9.7.5.3 — parse an embedded CMap stream far enough to measure widths.
 *
 * ⚠⚠⚠ **THE NAME IS NOT THE ANSWER — THE CONTENT IS.** The five one-byte Type0
 * fonts in `fixtures/` all point at one CMap called `/OneByteIdentityH`, and a
 * build that trusted that name would be right by luck. What makes it safe is
 * what the stream actually says:
 *
 *     1 begincodespacerange  <00> <FF>   endcodespacerange
 *     1 begincidrange        <00> <FF> 0 endcidrange
 *
 * — one byte per code, CID = code. A CMap with the same name and a different
 * `cidrange` would shift every width by a constant, which is the failure mode
 * that looks like nothing being wrong.
 *
 * ⚠ Anything this parser does not fully understand returns null and the font
 * refuses. `usecmap` in particular is NOT followed: the widths would then come
 * from a table we never read.
 */
function parseCMap(text: string): CMapShape | null {
  if (/\busecmap\b/.test(text)) return null;

  const csBlock = text.match(/begincodespacerange([\s\S]*?)endcodespacerange/);
  if (!csBlock) return null;
  const csHex = [...csBlock[1].matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => m[1]);
  if (csHex.length < 2 || csHex.length % 2 !== 0) return null;
  /* ⚠ Every range must agree on the code width, or one string would need two
     different decodings and no single answer is right. */
  const widths = new Set(csHex.map((h) => h.length / 2));
  if (widths.size !== 1) return null;
  const codeBytes = [...widths][0];
  if (!Number.isInteger(codeBytes) || codeBytes < 1) return null;

  const map = new Map<number, number>();
  let sawAny = false;
  for (const m of text.matchAll(/begincidrange([\s\S]*?)endcidrange/g)) {
    for (const r of m[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\d+)/g)) {
      const lo = parseInt(r[1], 16), hi = parseInt(r[2], 16), cid = Number(r[3]);
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo || hi - lo > 65_535) return null;
      for (let c = lo; c <= hi; c++) map.set(c, cid + (c - lo));
      sawAny = true;
    }
  }
  for (const m of text.matchAll(/begincidchar([\s\S]*?)endcidchar/g)) {
    for (const r of m[1].matchAll(/<([0-9A-Fa-f]+)>\s*(\d+)/g)) {
      map.set(parseInt(r[1], 16), Number(r[2]));
      sawAny = true;
    }
  }
  /* ⚠ A CMap that names no CID at all tells us nothing; refuse rather than
     silently treating every code as CID 0. */
  if (!sawAny) return null;
  return { codeBytes, cidOf: (code) => map.get(code) };
}

/**
 * §9.7 — a Type0 (composite) font.
 *
 * ⚠⚠⚠ **THIS BUILD READS THE ONE-BYTE CASE ONLY, AND THE REFUSAL FOR THE REST
 * NOW SAYS WHICH.** The sentence that stood here — *"its widths are a `/W` array
 * over MULTI-BYTE codes"* — was **false for five of the twelve Type0 fonts in
 * this repo**: they carry an embedded CMap whose codespace is `<00> <FF>`, one
 * byte wide. One refusal covering two different situations is the same mistake
 * `/Encoding` cost this build in 2026-09-01, one section later in the spec.
 *
 * ⚠⚠ **WHY THE TWO-BYTE CASE IS NOT MERELY MORE OF THE SAME.** `textWalker`
 * takes ONE CODE PER BYTE and `removeText` re-encodes one byte per code. A
 * two-byte font needs both of those changed, and a half-change would measure
 * glyph boxes at the wrong places while reporting a clean redaction. It is a
 * separate piece of work and it refuses until then.
 *
 * ⚠ `/Identity-H` is a NAME, not a stream: CID = code with two-byte codes. It is
 * recognised precisely so its refusal can say that, rather than reporting it as
 * an encoding nobody has heard of.
 */
function cidMetrics(ctx: PDFContext, font: PDFDict): MetricsResult {
  const encObj = ctx.lookup(font.get(PDFName.of("Encoding")));

  let shape: CMapShape | null = null;
  if (encObj instanceof PDFName) {
    const n = encObj.asString().replace(/^\//, "");
    /*
     * §9.7.4.2 — **`/Identity-H` is two-byte, big-endian, and CID = code.** No
     * CMap to parse: the name IS the mapping, and it is the one predefined CMap
     * whose behaviour is fully specified without a resource file.
     * ⚠ `/Identity-V` is the same mapping in VERTICAL writing mode, and vertical
     * layout is a different advance model (§9.7.4.3's `/W2`, `/DW2`). The codes
     * would be read correctly and every glyph box placed along the wrong axis,
     * so it refuses.
     */
    if (n === "Identity-H") {
      shape = { codeBytes: 2, cidOf: (code) => code };
    } else if (n === "Identity-V") {
      return {
        ok: false,
        reason:
          "Type0 font with /Identity-V — vertical writing mode advances glyphs down the page using /W2 and /DW2, " +
          "which this build does not read; its glyph boxes would be placed along the wrong axis",
      };
    } else {
      return { ok: false, reason: `Type0 font with predefined CMap /${n} — this build reads only an embedded CMap or /Identity-H` };
    }
  }
  else if (encObj instanceof PDFRawStream) {
    let text: string;
    try {
      text = new TextDecoder("latin1").decode(decodePDFRawStream(encObj).decode());
    } catch {
      return { ok: false, reason: "Type0 font whose embedded CMap stream cannot be decoded" };
    }
    shape = parseCMap(text);
    if (!shape) return { ok: false, reason: "Type0 font whose embedded CMap this build cannot read in full" };
  } else {
    return { ok: false, reason: "Type0 font with no readable /Encoding" };
  }

  /*
   * ⚠⚠ **ONE AND TWO BYTES ARE READ; ANYTHING ELSE REFUSES.** `textWalker` and
   * `removeText` share a stride of 1 or 2 and nothing else. A CMap declaring
   * three- or four-byte codes would be split at the wrong boundaries — every
   * code after the first wrong, with the page reporting success.
   */
  if (shape.codeBytes !== 1 && shape.codeBytes !== 2) {
    return {
      ok: false,
      reason:
        `Type0 font whose CMap uses ${shape.codeBytes}-byte codes — this build reads one- and two-byte codes only, ` +
        "so its glyph boxes cannot be placed",
    };
  }

  const dfArr = ctx.lookup(font.get(PDFName.of("DescendantFonts")));
  const descendant = dfArr instanceof PDFArray ? ctx.lookup(dfArr.get(0)) : undefined;
  if (!(descendant instanceof PDFDict)) return { ok: false, reason: "Type0 font with no descendant CIDFont" };

  const descriptorObj = ctx.lookup(descendant.get(PDFName.of("FontDescriptor")));
  const descriptor = descriptorObj instanceof PDFDict ? descriptorObj : undefined;
  const { ascent, descent } = bboxFractions(ctx, descriptor);

  /* §9.7.4.3 — `/DW` defaults to 1000 when absent, NOT to zero and not to the
     descriptor's /MissingWidth. ⚠ Measured: 6 of this repo's 12 Type0 fonts
     omit `/DW` entirely, so this default is the live path, not a corner. */
  const dw = num(ctx, descendant, "DW") ?? 1000;

  const wArr = ctx.lookup(descendant.get(PDFName.of("W")));
  let widths = new Map<number, number>();
  if (wArr instanceof PDFArray) {
    const parsed = readCidWidths(ctx, wArr);
    if (!parsed) return { ok: false, reason: "Type0 font whose /W array this build cannot read" };
    widths = parsed;
  }

  return {
    ok: true,
    metrics: {
      /*
       * ⚠⚠ **The WALKER'S STRIDE COMES FROM HERE**, so this is not a label — it
       * is the instruction that decides how the string is split. Taken from the
       * CMap's own codespace, or from `/Identity-H`'s definition, never from a
       * font's name.
       * ⚠ §9.4.4: word spacing applies to byte 32 only for single-byte codes,
       * and `textWalker` keys that off this same flag.
       */
      singleByte: shape.codeBytes === 1,
      ascent, descent,
      widthOf: (code) => {
        const cid = shape.cidOf(code);
        /* ⚠ A code the CMap does not name has no CID and therefore no width.
           `/DW` is the spec's answer for a CID with no `/W` entry; using it here
           too keeps the advance non-zero, and a zero advance stacks every
           following glyph on one spot — under-detection, the unsafe direction. */
        if (cid === undefined) return dw;
        return widths.get(cid) ?? dw;
      },
    },
  };
}

/**
 * Resolve metrics for one font resource.
 *
 * ⚠⚠ **Type0 / CID and Type3 are REFUSED on purpose, not overlooked.** A Type0
 * font's widths live in a `/W` array with its own run-length grammar, its codes
 * are multi-byte through a CMap, and word spacing does not apply the same way; a
 * Type3 font's glyphs are content streams under an arbitrary `/FontMatrix`.
 * Each is a genuine piece of work, and half-doing either produces exactly the
 * silent under-redaction this module exists to prevent.
 */
export function metricsForFont(ctx: PDFContext, font: PDFDict): MetricsResult {
  const subtypeObj = ctx.lookup(font.get(PDFName.of("Subtype")));
  const subtype = subtypeObj instanceof PDFName ? subtypeObj.asString().replace(/^\//, "") : "";

  if (subtype === "Type0") return cidMetrics(ctx, font);
  if (subtype === "Type3") return { ok: false, reason: "Type3 font — its glyphs are content streams under a custom /FontMatrix and are not read by this build" };
  if (subtype !== "Type1" && subtype !== "TrueType" && subtype !== "MMType1") {
    return { ok: false, reason: `font Subtype ${subtype || "(absent)"} is not one this build reads` };
  }

  const descriptorObj = ctx.lookup(font.get(PDFName.of("FontDescriptor")));
  const descriptor = descriptorObj instanceof PDFDict ? descriptorObj : undefined;
  const { ascent, descent } = bboxFractions(ctx, descriptor);
  const missingWidth = (descriptor && num(ctx, descriptor, "MissingWidth")) ?? 0;

  // ── the embedded case: an explicit /Widths array ────────────────────────────
  const widthsObj = ctx.lookup(font.get(PDFName.of("Widths")));
  const firstChar = num(ctx, font, "FirstChar");
  if (widthsObj instanceof PDFArray && firstChar !== undefined) {
    const widths = widthsObj.asArray().map((w) => { const v = ctx.lookup(w); return v instanceof PDFNumber ? v.asNumber() : undefined; });
    if (widths.some((w) => w === undefined)) return { ok: false, reason: "/Widths contains a non-numeric entry" };
    return {
      ok: true,
      metrics: {
        singleByte: true,
        ascent, descent,
        widthOf: (code) => {
          const w = widths[code - firstChar];
          /* ⚠ Out of range is NOT zero. A zero advance stacks every following
             glyph on one spot, so a whole line collapses to a point and stops
             intersecting the rectangle — under-detection, the unsafe direction.
             /MissingWidth is the spec's answer; where it is 0 too, fall back to
             a generous half-em. */
          return typeof w === "number" ? w : missingWidth || 500;
        },
      },
    };
  }

  // ── the standard-14 case: no /Widths, metrics are built in ─────────────────
  const baseObj = ctx.lookup(font.get(PDFName.of("BaseFont")));
  const baseFontName = baseObj instanceof PDFName ? stripSubsetTag(baseObj.asString().replace(/^\//, "")) : "";
  if (!STANDARD_14.has(baseFontName)) {
    return { ok: false, reason: `font ${baseFontName || "(no BaseFont)"} declares no /Widths and is not one of the standard 14` };
  }

  /* ⚠⚠⚠ **THE `/Encoding` ENTRY IS THREE DIFFERENT THINGS AND THIS BUILD USED TO REFUSE ALL
     THREE WITH ONE SENTENCE.** §9.6.6: it may be absent, a NAME, or a
     DICTIONARY carrying `/BaseEncoding` and `/Differences`. Lumping them cost
     this build its first real form XObject — Acrobat's `/Helv`, whose
     `/Differences` array is not exotic at all but the single commonest encoding
     construction in existence, and whose entries `39 /quotesingle 96 /grave`
     are literally *rebuilding WinAnsi on top of the built-in encoding*. The
     file was stating exactly what every code meant and we were declining to
     read it. */
  const encObj = ctx.lookup(font.get(PDFName.of("Encoding")));
  const encDict = encObj instanceof PDFDict ? encObj : undefined;
  const encNameObj = encObj instanceof PDFName ? encObj : encDict ? asName(ctx, encDict, "BaseEncoding") : undefined;
  const encName = encNameObj ? encNameObj.asString().replace(/^\//, "") : "";

  /* A `/Differences` entry is authoritative for the codes it names, whatever the
     base encoding is — so it is read first and can rescue an otherwise
     unreadable base. */
  const diffs = encDict ? readDifferences(ctx, encDict) : new Map<number, string>();

  /* ⚠ With no base named, the font uses its BUILT-IN encoding, which for the
     twelve non-symbolic standard-14 faces is StandardEncoding — a table
     agreeing with WinAnsi across 32..126 apart from STANDARD_VS_WINANSI.
     ⚠ Symbol and ZapfDingbats are excluded: their built-in encodings share
     almost nothing with WinAnsi, so assuming one there would be a guess. */
  const base: "winansi" | "assumed" | "unreadable" =
    encName === "WinAnsiEncoding" ? "winansi" : encName === "" && !SYMBOLIC_14.has(baseFontName) ? "assumed" : "unreadable";

  /* ⚠ Refuse up front only when NOTHING is readable. A `/Differences` array over
     an unreadable base still measures every code it names, and the walker
     refuses per-code for the rest — so a page whose text happens to lie entirely
     inside the named codes is redacted rather than thrown away. */
  if (base === "unreadable" && diffs.size === 0) {
    return { ok: false, reason: `encoding ${encName || "(absent)"} is not read by this build — only /WinAnsiEncoding, a /Differences array, or a standard-14 font's built-in encoding` };
  }

  const std = StandardFont.load(baseFontName as Parameters<typeof StandardFont.load>[0]);
  const mappings = winAnsiCodeToGlyph();
  return {
    ok: true,
    metrics: {
      singleByte: true,
      ascent: Math.max((std.Ascender ?? 0) / 1000, FALLBACK_ASCENT),
      descent: Math.min((std.Descender ?? 0) / 1000, FALLBACK_DESCENT),
      widthOf: (code) => {
        /* ⚠ /Differences wins over the base encoding for the codes it names —
           that is the whole point of the array. */
        const name = diffs.get(code) ?? mappings.get(code);
        const w = name ? std.getWidthOfGlyph(name) : undefined;
        /* ⚠ Same reasoning as above: an unknown code must not advance by zero. */
        return typeof w === "number" && w > 0 ? w : 500;
      },
      /* ⚠⚠ A font can resolve and still be unmeasurable at a PARTICULAR code.
         ⚠ Neither rounding direction is safe where the candidate tables differ:
         a short advance drags every later glyph LEFT and a long one pushes them
         RIGHT, and either can walk a run out of a rectangle it truly intersects.
         So refuse — but per-code, evaluated by the walker, so that a page is
         only lost if it actually SHOWS one of them. */
      ...(base === "winansi"
        ? {}
        : {
            ambiguousCode: (code: number) => {
              if (diffs.has(code)) return undefined;
              if (base === "unreadable") {
                return `character code ${code} is not named by the font's /Differences array, and its base encoding ${encName || "(absent)"} is not read by this build`;
              }
              if (STANDARD_VS_WINANSI.has(code)) {
                return `character code ${code} is a different glyph under StandardEncoding than under WinAnsiEncoding (and a different width), and this font neither declares an encoding nor names the code in a /Differences array`;
              }
              return code > 126
                ? `character code ${code} is above the range where StandardEncoding and WinAnsiEncoding agree, and this font neither declares an encoding nor names the code in a /Differences array`
                : undefined;
            },
          }),
    },
  };
}
