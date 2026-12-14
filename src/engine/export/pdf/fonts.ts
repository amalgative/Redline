import { PDFDocument, StandardFonts, radians, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { type Markup, type Point } from "../../scene/markup";
import { layoutTextBlock } from "../textLayout";
import type { ResolvedTextStyle, TextSpan } from "../../scene/textSpan";
import { prepareFace, type ExportFonts, type FontFallbackReason } from "../../fonts/prepareFace";
import { isWinAnsiEncodable, winAnsiSafe } from "../winAnsi";

type FontkitArg = Parameters<PDFDocument["registerFontkit"]>[0];
let fontkitPromise: Promise<FontkitArg> | null = null;
const loadFontkit = () =>
  (fontkitPromise ??= import("@pdf-lib/fontkit").then((m) => ((m as unknown as { default?: FontkitArg }).default ?? m) as FontkitArg));

export function hexToRgb(hex: string) {
  const h = hex.replace("#", "");
  const s = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  const r = parseInt(s.slice(0, 2), 16) / 255;
  const g = parseInt(s.slice(2, 4), 16) / 255;
  const b = parseInt(s.slice(4, 6), 16) / 255;
  return rgb(Number.isNaN(r) ? 0 : r, Number.isNaN(g) ? 0 : g, Number.isNaN(b) ? 0 : b);
}

// pdf-lib and our canonical space share the same convention: origin bottom-left,
// Y-up. So markup coordinates map straight through — no flip.
/** Decode a data URL into bytes + its MIME type. */
function dataUrlToBytes(url: string): { bytes: Uint8Array; mime: string } {
  const comma = url.indexOf(",");
  const mime = /data:(.*?)[;,]/.exec(url.slice(0, comma))?.[1] ?? "image/png";
  const bin = atob(url.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, mime };
}

/** Embed each unique image markup's bitmap into `doc` (PNG/JPEG) → src map. */
export async function embedImages(doc: PDFDocument, markups: Markup[]): Promise<Map<string, PDFImage>> {
  const map = new Map<string, PDFImage>();
  for (const m of markups) {
    if (m.type !== "image" || map.has(m.src)) continue;
    try {
      const { bytes, mime } = dataUrlToBytes(m.src);
      map.set(m.src, mime.includes("png") ? await doc.embedPng(bytes) : await doc.embedJpg(bytes));
    } catch {
      // Un-embeddable (corrupt / unsupported) image — skip; the rest still bake.
    }
  }
  return map;
}

/** The text-box fields both the Text and Callout cases carry. Mirrors
 *  `MarkupRenderer`'s `TextBoxFields`, which its own shared helper takes. */
interface BakedTextBox {
  x: number; y: number; width: number; height: number;
  content: string; fontSize: number; lineHeight: number; textColor: string;
  bold: boolean; underline: boolean;
  /** ⚠ `italic` and `fontFamily` were ABSENT from this shape until 2026-07-30,
   *  which is where the bug lived: the baker could not honour what it was never
   *  handed. The canvas has read both all along (`drawTextGlyphs` builds
   *  `${italic}${bold}${px} ${fontFamily}`), so an italic Courier note drew
   *  italic Courier on screen and baked upright Helvetica. Found by the
   *  canvas-vs-bake sweep (`tools/bake-audit`) and confirmed by grep: neither
   *  name occurred anywhere in this file. */
  italic: boolean;
  fontFamily: string;
  align: "left" | "center" | "right";
  vAlign?: "top" | "middle";
  /** ⚠ Same story one field later: `spans` (per-run typography, 2026-09-19) is
   *  here for exactly the reason `italic` and `fontFamily` had to be added — a
   *  baker cannot honour what it is never handed, and the canvas reads it. */
  spans?: TextSpan[];
}

/**
 * The StandardFonts a baked text box can use, by family and style.
 *
 * ⚠ **Three families, not fourteen.** `settings.fontFamily` is a free
 * `z.string()`, so anything can arrive here; the PDF StandardFonts are the only
 * ones available without shipping and subsetting real font files, and §0.4's
 * rule about real drawings cuts the other way for once — a family we cannot
 * embed must degrade to something legible rather than fail the save.
 * {@link pickStandardFont} therefore falls back to Helvetica by design.
 */
const FONT_FAMILIES: Record<string, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  // [regular, bold, italic, boldItalic]
  courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
  helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
};

/**
 * Map a CSS-ish family name onto one of {@link FONT_FAMILIES}.
 *
 * ⚠ The canvas is handed the family verbatim in a CSS `font` string, so it
 * honours whatever the OS resolves — including a stack like
 * `"Courier New, monospace"`. Matching on a substring rather than equality is
 * what keeps the two ends agreeing about which of the three this is.
 */
export function standardFontFor(family: string, bold: boolean, italic: boolean): StandardFonts {
  const f = (family || "").toLowerCase();
  const key =
    /courier|mono/.test(f) ? "courier"
    : /times|georgia|serif/.test(f) && !/sans-serif/.test(f) ? "times"
    : "helvetica";
  return FONT_FAMILIES[key][(bold ? 1 : 0) + (italic ? 2 : 0)];
}

/** The fonts one export needs: chrome's two, plus a resolver for text boxes. */
export interface TextFonts {
  /** Helvetica — headers, the legend, count/measure chrome. */
  regular: PDFFont;
  bold: PDFFont;
  /** ⚠ Never null: `embedTextFonts` pre-embeds every combination the markups
   *  actually use, and anything unforeseen falls back to `regular` rather than
   *  throwing inside a save.
   *
   *  ⚠⚠ **The `?? regular` fallback is UNREACHABLE today and a mutant deleting
   *  it survives.** Every caller scans the same markups it then draws, so the
   *  cache always holds what `pick` asks for. It is kept because the two are
   *  separated by the whole draw path — `pdfAnnots.ts` builds its own scratch
   *  document and scans a single markup — and a throw here would sink a save
   *  rather than lose a font. Labelled rather than given a test that cannot
   *  fail. */
  pick: (family: string, bold: boolean, italic: boolean) => PDFFont;
  /**
   * `spec.md` §62.3 — a string as RUNS, each in a font that can draw it.
   *
   * ⚠⚠ **A face that lacks a character does not get to draw it as an empty box.**
   * The canvas borrows such a character from another font; the file does the same
   * (owner, 2026-09-17): each character the markup's own font lacks is drawn in the
   * first installed fallback family that has it (`ExportFonts.fallbackFamilies`).
   * Only when none does is it left to the primary font — `?` for a StandardFont,
   * which throws on anything else, and the face's own missing-glyph box for an
   * embedded one — and that is reported too.
   * Control characters are dropped in every font.
   */
  runs: (family: string, bold: boolean, italic: boolean) => (s: string) => TextRun[];
  /** The width of `s` at `size`, measured run by run — what `runs` will draw. */
  measure: (family: string, bold: boolean, italic: boolean) => (s: string, size: number) => number;
}

/** A stretch of one line drawn in one font. */
export interface TextRun {
  text: string;
  font: PDFFont;
}

/** Families that ARE a StandardFont: falling back to it changes nothing visible. */
const STANDARD_FAMILY_NAMES = new Set(["helvetica", "courier", "times", "times roman", "times-roman"]);

/** Drops what no font draws — control characters — and nothing else. */
export const dropControls = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, "");

const faceKey = (family: string, bold: boolean, italic: boolean) => `${family}\x00${bold ? 1 : 0}${italic ? 1 : 0}`;

/**
 * Does an EMBEDDED face carry a glyph for this code point.
 * ⚠ Through pdf-lib's embedder, which is not public API: `PDFFont` keeps the fontkit
 * font it parsed, and asking it is the only way to know without parsing the `cmap`
 * a second time. It THROWS if that path moves, and the throw is caught as an
 * unreadable face — never every character silently reading as missing.
 */
function faceHasGlyph(font: PDFFont): (cp: number) => boolean {
  const fk = (font as unknown as { embedder?: { font?: { hasGlyphForCodePoint?: (cp: number) => boolean } } }).embedder?.font;
  if (typeof fk?.hasGlyphForCodePoint !== "function") throw new Error("pdf-lib's embedder no longer exposes its fontkit font");
  return (cp) => fk.hasGlyphForCodePoint!(cp);
}

const isControl = (cp: number) => cp < 0x20 || (cp >= 0x7f && cp <= 0x9f);

/**
 * Embed Helvetica plus exactly the variants this document's text boxes ask for.
 *
 * ⚠ **Scanned rather than embedding all twelve**, to avoid twelve `embedFont`
 * calls on every export including the ones with no text at all.
 *
 * ⚠⚠ **A mutant that embeds all twelve up front cannot be killed by any test
 * here, and that is recorded rather than papered over.** The obvious check —
 * counting `/BaseFont` in the saved bytes — reports 0 even for a font that IS
 * drawn with, so it measures nothing; see the note at the foot of
 * `textFont.test.ts`. Whether the scan changes the OUTPUT is unmeasured. It is
 * kept for the call count, which is real, not for a file-size claim, which is
 * not established.
 */
export async function embedTextFonts(doc: PDFDocument, markups: Markup[], fonts?: ExportFonts): Promise<TextFonts> {
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const cache = new Map<StandardFonts, PDFFont>([
    [StandardFonts.Helvetica, regular],
    [StandardFonts.HelveticaBold, bold],
  ]);
  /**
   * §62.3 — the markup's OWN face, when the computer has it and its licence allows.
   * ⚠⚠ Everything that goes wrong here FALLS BACK to the StandardFont below and
   * REPORTS it; nothing throws. A font is never a reason for a save to fail, and a
   * fallback nobody is told about is the silent substitution this exists to end.
   */
  const embedded = new Map<string, { font: PDFFont; has: (cp: number) => boolean }>();
  const tried = new Set<string>();
  /* ⚠ Not reported when the family IS the StandardFont it falls back to — a
     "Helvetica" markup drawn in Helvetica looks no different, and a note on every
     save of every document using the old default is a note users learn to skip. */
  const fallBack = (family: string, b: boolean, i: boolean, reason: FontFallbackReason) => {
    if (!STANDARD_FAMILY_NAMES.has(family.trim().toLowerCase())) fonts?.onFallback?.({ family, bold: b, italic: i, reason });
  };
  const embedFace = async (family: string, b: boolean, i: boolean) => {
    try {
      const file = await fonts!.lookup(family, b, i);
      const prepared = file ? prepareFace(file) : { fallback: "not-installed" as const };
      if ("fallback" in prepared) return prepared.fallback;
      doc.registerFontkit(await loadFontkit());
      const font = await doc.embedFont(prepared.bytes, { subset: prepared.subset });
      return { font, has: faceHasGlyph(font) };
    } catch {
      return "unreadable" as const;
    }
  };
  for (const m of markups) {
    if (!("fontFamily" in m) || typeof m.fontFamily !== "string") continue;
    const b = !!m.bold;
    const i = !!m.italic;
    const key = faceKey(m.fontFamily, b, i);
    if (fonts && !tried.has(key)) {
      tried.add(key);
      const got = await embedFace(m.fontFamily, b, i);
      if (typeof got === "string") fallBack(m.fontFamily, b, i, got);
      else embedded.set(key, got);
    }
    if (embedded.has(key)) continue;
    const want = standardFontFor(m.fontFamily, b, i);
    if (!cache.has(want)) cache.set(want, await doc.embedFont(want));
  }

  const primary = (family: string, b: boolean, i: boolean) =>
    embedded.get(faceKey(family, b, i)) ?? { font: cache.get(standardFontFor(family, b, i)) ?? regular, has: isWinAnsiEncodable };

  /**
   * §62.3 — the fallback faces, embedded only for characters a markup's own font
   * lacks, in `fallbackFamilies` order, each tried at most once per document.
   */
  const borrowed: { family: string; font: PDFFont; has: (cp: number) => boolean }[] = [];
  const triedFallbacks = new Set<string>();
  const reported = new Set<string>();
  if (fonts?.fallbackFamilies?.length) {
    for (const m of markups) {
      if (!("fontFamily" in m) || typeof m.fontFamily !== "string") continue;
      const b = !!m.bold;
      const i = !!m.italic;
      const own = primary(m.fontFamily, b, i);
      const missing = new Set<number>();
      for (const ch of String((m as { content?: unknown }).content ?? "")) {
        const cp = ch.codePointAt(0)!;
        if (!isControl(cp) && !/\s/u.test(ch) && !own.has(cp)) missing.add(cp);
      }
      if (!missing.size) continue;
      const lent = new Map<string, string>();
      for (const cp of missing) {
        let donor = borrowed.find((f) => f.has(cp));
        for (const family of fonts.fallbackFamilies) {
          if (donor) break;
          if (triedFallbacks.has(family) || family.trim().toLowerCase() === m.fontFamily.trim().toLowerCase()) continue;
          triedFallbacks.add(family);
          const got = await embedFace(family, false, false);
          if (typeof got === "string") continue;
          const entry = { family, ...got };
          borrowed.push(entry);
          if (got.has(cp)) donor = entry;
        }
        const ch = String.fromCodePoint(cp);
        const k = donor?.family ?? "";
        lent.set(k, (lent.get(k) ?? "") + ch);
      }
      for (const [donor, chars] of lent) {
        const k = `${faceKey(m.fontFamily, b, i)}\x00${donor}\x00${chars}`;
        if (reported.has(k)) continue;
        reported.add(k);
        fonts.onFallback?.(
          donor
            ? { family: m.fontFamily, bold: b, italic: i, reason: "borrowed", chars, from: donor }
            : { family: m.fontFamily, bold: b, italic: i, reason: "no-glyph", chars },
        );
      }
    }
  }

  const runs = (family: string, b: boolean, i: boolean) => {
    const own = primary(family, b, i);
    const standard = !embedded.has(faceKey(family, b, i));
    return (s: string): TextRun[] => {
      const out: TextRun[] = [];
      for (const ch of s) {
        const cp = ch.codePointAt(0)!;
        if (isControl(cp)) continue;
        let font = own.font;
        let text = ch;
        if (!own.has(cp)) {
          const donor = borrowed.find((f) => f.has(cp));
          if (donor) font = donor.font;
          // ⚠ No donor: a StandardFont THROWS on the character, so it gets
          // `winAnsiSafe`'s answer ("?", or nothing for other whitespace); an
          // embedded face draws its own missing-glyph box, which was reported.
          else if (standard) text = winAnsiSafe(ch);
        }
        if (!text) continue;
        const last = out[out.length - 1];
        if (last && last.font === font) last.text += text;
        else out.push({ text, font });
      }
      return out;
    };
  };
  return {
    regular,
    bold,
    pick: (family, b, i) => primary(family, b, i).font,
    runs,
    measure: (family, b, i) => {
      const split = runs(family, b, i);
      return (s, size) => split(s).reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);
    },
  };
}

/**
 * Bake wrapped, aligned, optionally underlined glyphs inside a canonical box.
 *
 * ⚠⚠ **ONE baker for Text AND Callout, because there used to be two and both
 * were wrong.** The canvas has had a single shared `drawTextGlyphs` for both
 * cases all along; the bake kept two copies, each drawing every line at
 * `m.x + 2` from the box top and splitting only on `"\n"` — so both ignored
 * WRAPPING, `align`, `vAlign` and `underline`. Fixing the text case alone left
 * the callout copy silently wrong, which is this module's own recurring lesson:
 * *"two separate call sites in one module"* (`winAnsi.test.ts`). Mirroring the
 * canvas's structure is what stops it recurring a third time.
 *
 * ⚠ The wrapper is `MarkupRenderer`'s OWN `wrapText`, handed pdf-lib metrics —
 * it only ever calls `measureText().width`. Sharing it is what keeps the bake
 * and the canvas from drifting apart, the same reason `cloudPolyline` is shared.
 *
 * ⚠⚠ `winAnsiSafe` applies to the MEASUREMENT as well as the draw:
 * `widthOfTextAtSize` reaches the StandardFont exactly like `drawText` does, and
 * a StandardFont THROWS on an unencodable character. It cannot be hoisted to
 * sanitise `content` up front — `winAnsiSafe` drops control characters, `"\n"`
 * included, which would destroy the line breaks `wrapText` splits on.
 */
export function bakeTextBlock(
  page: PDFPage,
  m: BakedTextBox,
  fonts: TextFonts,
  /** Rotates a canonical point about the markup centre (identity when unrotated). */
  P: (p: Point) => Point,
  spin: { rotate?: ReturnType<typeof radians> },
): void {
  // ⚠ The family and the italic flag join `bold` here. Before 2026-07-30 this
  // read `m.bold ? fontBold : font` — two Helvetica variants and nothing else,
  // so `italic` and `fontFamily` had no way to reach the page.
  //
  // ⚠⚠ **PER RUN since `scene/textSpan.ts` (§24), and PER FONT WITHIN each run since
  // §62.3 — the two compose, and neither may win.** A §24 run is a STYLE span (its own
  // family, size, colour, bold/italic, underline/strike). A §62.3 run is a GLYPH-COVERAGE
  // piece (the part of a string one font can actually draw, missing glyphs borrowed from
  // an installed fallback family). So each style run is split by coverage IN ITS OWN FONT.
  // ⚠ Merged 2026-09-21 from two branches that had never met. Keeping §24's side alone
  // drops glyph borrowing for every styled box; keeping §62.3's side alone drops per-run
  // styling. BOTH look right on a plain Helvetica box, which is why this is written down.
  // ▶ Width goes through `fonts.measure` — "what `runs` will draw" — so a run's layout
  // width is the sum of the pieces drawn below, and the ink and the /Rect stay together.
  const measure = (s: string, st: ResolvedTextStyle) =>
    fonts.measure(st.fontFamily, st.bold, st.italic)(s, st.fontSize);
  // ⚠ The line placement is `textLayout.ts`'s, not this function's. `pdfAnnots`
  // sizes the annotation's /Rect and /BBox around the SAME lines, and a second
  // copy of this arithmetic is how the box and the ink drift apart — which shows
  // up as text clipped in the file that was visible on screen.
  // ⚠ `dropControls`, not `winAnsiSafe`: with §62.3 a character any installed font
  // covers is drawable, and coverage is decided per font inside `fonts.runs`. Only
  // control characters are dropped up front, in every font.
  for (const line of layoutTextBlock(m, measure, dropControls)) {
    for (const run of line.runs) {
      const st = run.style;
      const col = hexToRgb(st.textColor);
      // §62.3 — THIS style run, split by glyph coverage in THIS run's font, advancing
      // along the UNROTATED baseline so a borrowed glyph sits where the canvas put it.
      const split = fonts.runs(st.fontFamily, st.bold, st.italic);
      let dx = 0;
      for (const piece of split(run.text)) {
        const t = P({ x: run.x + dx, y: line.y });
        page.drawText(piece.text, { x: t.x, y: t.y, ...spin, size: st.fontSize, font: piece.font, color: col });
        dx += piece.font.widthOfTextAtSize(piece.text, st.fontSize);
      }
      // The canvas underlines at the run's baseline, across its drawn width; a strike
      // crosses the middle of the x-height.
      // ⚠ The canvas's thickness floor is `max(1 PX, …)` — a screen-legibility guard
      // with no canonical equivalent — so only the scale-free term carries over.
      for (const dy of [st.underline ? 0 : null, st.strike ? st.fontSize * 0.28 : null]) {
        if (dy === null) continue;
        const a = P({ x: run.x, y: line.y + dy });
        const b = P({ x: run.x + run.width, y: line.y + dy });
        page.drawLine({ start: a, end: b, thickness: st.fontSize * 0.06, color: col });
      }
    }
  }
}
