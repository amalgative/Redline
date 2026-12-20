import fontkit from "@pdf-lib/fontkit";
import { PDFDict, PDFDocument, PDFName, PDFRef } from "pdf-lib";
import type { Operation } from "../redaction/contentTokens";
import { formatNumber, invertMatrix } from "../redaction/geometry";
import { multiply, type Matrix, type ShowOp } from "../redaction/textWalker";
import { mapRect } from "../export/pageTransform";
import { eraseContent, type EraseRegion } from "./eraseContent";
import { apply, baseFontOf, faceHasEveryGlyph, hex, pageStreams, storeStream, stringsOf, type CanonicalRect, type FontCodec, type PageStream } from "./pageText";
import { codesOf } from "./toUnicode";

/**
 * `spec.md` §45.2 — Edit Paragraph: re-wrap a paragraph of the drawing's own text into its
 * own measure, in its own font, without moving anything else on the sheet.
 *
 * ## The unit is the SHOW OPERATION, and the line is what a person picks
 *
 * `docs/SPIKE_REFLOW.md`: on the one real drawing set with text, every line of a note is ONE
 * `TJ` whose array holds a single-glyph string per character — 349,465 runs for 361,119
 * characters. So a LINE here is whole show operations on one baseline, a paragraph is lines,
 * and the writer touches each operation once. Calling §45.1's single-run replace per run
 * would re-parse the page hundreds of times per note.
 *
 * ## ⚠⚠ How it writes — and why the old operations are EMPTIED, not removed
 *
 * 1. Every show operation of the paragraph keeps its place in the stream and loses its ink:
 *    each string becomes the `TJ` number that advances the pen by exactly what the string
 *    did. The text matrix therefore ends where it always ended, and so every later `Td`,
 *    `T*` and `TJ` — which move RELATIVE to it — lands where it always landed. Removing the
 *    operation instead would shift everything positioned after it.
 * 2. The new lines are written straight after the FIRST of those operations, each with an
 *    absolute `Tm`: new line k at original line k's origin, so a paragraph that still has
 *    the same number of lines sits exactly where it sat, uneven leading included.
 * 3. `Tm` moves the text LINE matrix as well as the text matrix, so both are then put back:
 *    the line matrix by a `Tm`, and the pen's distance along it by one `TJ` number.
 *
 * ⚠ Written at the first operation because the text STATE there — font, size, spacing,
 * colour — is the paragraph's own; nothing has to be re-stated, so nothing can be re-stated
 * wrongly. That is also why a paragraph whose lines differ in any of those is refused.
 */

/** One line of page text: whole show operations sharing a baseline, read left to right. */
export interface PageTextLine {
  /** Stable for a given set of bytes: the stream and the line's first operation. */
  id: string;
  page: number;
  /** `null` for the page's own content; otherwise the form XObject's reference. */
  form: string | null;
  /** Show-operation indexes in that stream, left to right. */
  ops: number[];
  /** The line's text, or null when any of it cannot be read — never a partial string. */
  text: string | null;
  /** Where the line sits, in CANONICAL page space — for the click and the highlight. */
  box: CanonicalRect;
  /** The font's own name — what a person recognises. `null` when the line mixes fonts. */
  fontName: string | null;
  /** Size in points on the page. */
  size: number;
  /** ⚠ Text drawn at an angle within its stream: listed so a click can say so; never reflowed. */
  angled: boolean;
  /** Pages that draw this line: 1 for page content; a shared form can draw it on many. */
  pages: number;
  /**
   * Root-space geometry: left edge, right edge of the last INK (the measure — trailing spaces
   * do not widen it), right edge of EVERYTHING the line draws (trailing spaces included —
   * where the line's own extent ends), baseline, size.
   */
  x0: number;
  x1: number;
  xEnd: number;
  baseY: number;
  rsize: number;
}

interface Segment {
  stream: number;
  show: ShowOp;
  /** One entry per glyph: its text, or null when unreadable. */
  chars: (string | null)[];
  x0: number;
  x1: number;
  /** The right edge of the last glyph of all, a trailing space included. */
  xEnd: number;
  baseY: number;
  rsize: number;
  angled: boolean;
  /** Root-space advance of one text-space unit along the baseline. */
  xScale: number;
}

const lin = (m: Matrix) => ({ a: m[0], b: m[1], c: m[2], d: m[3] });

function segmentsOf(s: PageStream, stream: number): Segment[] {
  const out: Segment[] = [];
  for (const show of s.shows) {
    if (!show.glyphs.length || !show.tm || !show.ctm) continue;
    const root = multiply(show.tm, show.ctm);
    const { a, b, c, d } = lin(root);
    const big = Math.max(Math.abs(a), Math.abs(d));
    const angled = !(a > 0 && d > 0 && Math.abs(b) < 1e-3 * big && Math.abs(c) < 1e-3 * big);
    const codec = s.codecOf(show.fontName ?? "");
    const chars = show.glyphs.map((g) => (typeof codec === "string" || show.unmeasurable ? null : codec.decode([g.code])));
    // The right edge of the last INK: trailing spaces do not widen the measure.
    let last = show.glyphs.length - 1;
    while (last > 0 && chars[last] !== null && chars[last]!.trim() === "") last--;
    out.push({
      stream,
      show,
      chars,
      x0: show.glyphs[0].x0,
      x1: show.glyphs[last].x1,
      xEnd: show.glyphs[show.glyphs.length - 1].x1,
      baseY: show.glyphs[0].baseY ?? show.glyphs[0].y0,
      // ⚠ The length of the matrix's "up" vector, not `d` alone: on text turned a quarter
      // turn `d` is 0, and a line listed with size 0 reads as invisible in the UI.
      rsize: show.size * Math.hypot(c, d),
      angled,
      xScale: (show.hScale ?? 1) * a,
    });
  }
  return out;
}

/** Glyphs of a line in reading order, with the root-space pen position after each. */
function lineText(segs: readonly Segment[]): string | null {
  let out = "";
  let penEnd: number | null = null;
  let lastWasSpace = true;
  for (const seg of segs) {
    for (let i = 0; i < seg.show.glyphs.length; i++) {
      const ch = seg.chars[i];
      if (ch === null) return null;
      const g = seg.show.glyphs[i];
      const isSpace = ch.trim() === "";
      // ⚠ A gap with no space character still reads as a space (§45.2.1): a CAD exporter
      // may position words with `TJ` numbers and never draw the space.
      if (penEnd !== null && !isSpace && !lastWasSpace && g.x0 - penEnd > 0.25 * seg.rsize) out += " ";
      out += ch;
      penEnd = g.x0 + g.advance * seg.xScale;
      lastWasSpace = isSpace;
    }
  }
  return out;
}

interface Built {
  line: PageTextLine;
  segs: Segment[];
}

function buildLines(doc: PDFDocument, pageIndex: number): { ok: true; streams: PageStream[]; built: Built[] } | { ok: false; reason: string } {
  const listed = pageStreams(doc, pageIndex);
  if (!listed.ok) return listed;
  const built: Built[] = [];
  listed.streams.forEach((s, si) => {
    const groups: Segment[][] = [];
    const segs = segmentsOf(s, si).sort((p, q) => q.baseY - p.baseY || p.x0 - q.x0);
    for (const seg of segs) {
      // ⚠ An angled show is never joined to anything: its box is not a baseline.
      const home = seg.angled
        ? undefined
        : groups.find((g) => {
            const l = g[g.length - 1];
            return (
              !l.angled &&
              Math.abs(l.baseY - seg.baseY) < 0.25 * seg.rsize &&
              Math.abs(l.rsize - seg.rsize) < 0.1 * seg.rsize &&
              seg.x0 - l.x1 < 1.5 * seg.rsize &&
              seg.x0 - l.x1 > -0.5 * seg.rsize
            );
          });
      if (home) home.push(seg);
      else groups.push([seg]);
    }
    for (const g of groups) {
      const user = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const seg of g) {
        for (const gl of seg.show.glyphs) {
          for (const [x, y] of [apply(s.toPage, gl.x0, gl.y0), apply(s.toPage, gl.x1, gl.y1), apply(s.toPage, gl.x0, gl.y1), apply(s.toPage, gl.x1, gl.y0)]) {
            user.minX = Math.min(user.minX, x);
            user.minY = Math.min(user.minY, y);
            user.maxX = Math.max(user.maxX, x);
            user.maxY = Math.max(user.maxY, y);
          }
        }
      }
      const fonts = new Set(g.map((seg) => seg.show.fontName ?? ""));
      const ops = g.map((seg) => seg.show.index);
      built.push({
        segs: g,
        line: {
          id: `${s.form ?? "page"}#${Math.min(...ops)}`,
          page: pageIndex,
          form: s.form,
          ops,
          text: lineText(g),
          box: mapRect(listed.toCanonical, user),
          fontName: fonts.size === 1 ? baseFontOf(s.fonts, [...fonts][0]) : null,
          size: g[0].rsize * Math.hypot(s.toPage[0], s.toPage[1]),
          angled: g[0].angled,
          pages: s.pages,
          x0: g[0].x0,
          x1: Math.max(...g.map((seg) => seg.x1)),
          xEnd: Math.max(...g.map((seg) => seg.xEnd)),
          baseY: g[0].baseY,
          rsize: g[0].rsize,
        },
      });
    }
  });
  return { ok: true, streams: listed.streams, built };
}

/** Every line of text a page draws, its own content and its forms'. */
export function pageTextLines(doc: PDFDocument, pageIndex: number): { ok: true; lines: PageTextLine[] } | { ok: false; reason: string } {
  const b = buildLines(doc, pageIndex);
  return b.ok ? { ok: true, lines: b.built.map((x) => x.line) } : b;
}

/**
 * The paragraph the app PROPOSES around a line — ids, top to bottom (§45.2.1).
 *
 * The lines above and below with the same font and size, a common left edge (within one
 * size), stepping 0.9–2.0 sizes from their neighbour.
 * ⚠ **A hanging first line joins**: one whose left edge is up to four sizes LEFT of the
 * body's — a note's number drawn in the same line. It also ENDS the walk upward: nothing
 * above a hanging line is part of the paragraph it starts.
 * ⚠ A proposal, never a verdict: two un-numbered paragraphs set solid read as one, and the
 * person's Shift-click is how that is corrected.
 */
export function proposeParagraph(lines: readonly PageTextLine[], id: string): string[] {
  const hit = lines.find((l) => l.id === id);
  if (!hit || hit.angled) return hit ? [hit.id] : [];
  const pool = lines
    .filter((l) => l.form === hit.form && !l.angled && l.fontName === hit.fontName && Math.abs(l.rsize - hit.rsize) < 0.1 * hit.rsize)
    .sort((p, q) => q.baseY - p.baseY);
  const size = hit.rsize;
  const steps = (upper: PageTextLine, lower: PageTextLine) => {
    const gap = upper.baseY - lower.baseY;
    return gap > 0.9 * size && gap < 2.0 * size;
  };
  /** The nearest line below `l` that steps from it, among those passing `fits`. */
  const below = (l: PageTextLine, fits: (c: PageTextLine) => boolean) =>
    pool.filter((c) => steps(l, c) && fits(c)).sort((p, q) => q.baseY - p.baseY)[0];
  const above = (l: PageTextLine, fits: (c: PageTextLine) => boolean) =>
    pool.filter((c) => steps(c, l) && fits(c)).sort((p, q) => p.baseY - q.baseY)[0];
  const aligned = (x: number) => (c: PageTextLine) => Math.abs(c.x0 - x) < size;

  const out = [hit];
  let bodyX = hit.x0;
  // Down. The clicked line may itself be the hanging one: then the body starts to its right.
  let next = below(hit, aligned(bodyX));
  if (!next) {
    next = below(hit, (c) => c.x0 - hit.x0 >= size && c.x0 - hit.x0 <= 4 * size);
    if (next) bodyX = next.x0;
  }
  while (next) {
    out.push(next);
    next = below(next, aligned(bodyX));
  }
  // Up — unless the clicked line was the hanging first line, which has nothing above it.
  if (bodyX === hit.x0) {
    let cur = hit;
    for (;;) {
      const same = above(cur, aligned(bodyX));
      if (same) {
        out.unshift(same);
        cur = same;
        continue;
      }
      const hanging = above(cur, (c) => bodyX - c.x0 >= size && bodyX - c.x0 <= 4 * size);
      if (hanging) out.unshift(hanging);
      break;
    }
  }
  return out.map((l) => l.id);
}

/** The lines as ONE flowing text: each trimmed, joined by a single space. Null if any is unreadable. */
export function paragraphText(lines: readonly PageTextLine[]): string | null {
  const parts: string[] = [];
  for (const l of [...lines].sort((p, q) => q.baseY - p.baseY)) {
    if (l.text === null) return null;
    parts.push(l.text.trim());
  }
  return parts.join(" ");
}

/* ── planning ──────────────────────────────────────────────────────────── */

export type ReflowRefusal = {
  ok: false;
  reason: string;
  /** Characters the paragraph's font has no glyph for. */
  missing?: string[];
  /** How many lines more than there is empty space for (§45.2.1's overflow rule). */
  overBy?: number;
};

interface AltFont {
  name: string;
  font: {
    ref: PDFRef;
    encodeText(s: string): { toString(): string };
    widthOfTextAtSize(s: string, size: number): number;
  };
  fontsDict: PDFDict;
}

interface Plan {
  ok: true;
  stream: PageStream;
  page: number;
  codec: FontCodec;
  /** Paragraph show operations, in stream order. */
  shows: ShowOp[];
  anchor: ShowOp;
  before: string;
  after: string;
  /** Pre-formatted PDF hex literal and root-space origin for each wrapped line. */
  lines: { hex: string; x: number; y: number }[];
  linesBefore: number;
  /** The linear part every new line is drawn with (root space). */
  L: { a: number; b: number; c: number; d: number };
  /** Alternate embedded font metadata when writing path-2 fallback text. */
  alt?: AltFont;
  /** Optional overridden font size (in user-space units matching anchor.size). */
  overrideSize?: number;
  /** Optional PDF fill color operator (`r g b rg`) when overriding paragraph text color. */
  overrideRgbOp?: string;
  /**
   * Canonical rectangles where NEW ink goes beyond the paragraph's old ink: each extra line
   * whole, and the part of a kept line that now reaches further right than it did. Empty
   * when the new text stays inside what the old text covered.
   */
  claims: EraseRegion[];
}

/**
 * Are two font RESOURCE names the same font?
 *
 * ⚠⚠ The NAME is not the font. pdf-lib names a resource per `drawText` call, so four lines of
 * one paragraph arrive as `/Helvetica-9750469207`, `/Helvetica-7572533686`, … — the first real
 * file the probe opened was refused as "more than one font" for it. Two names are one font
 * when they point at the same object, or at two non-embedded fonts that say the same thing
 * (a viewer draws both from the same standard face). Two EMBEDDED fonts under different
 * objects are different subsets, and are not.
 */
function sameFont(stream: PageStream, a: string, b: string): boolean {
  if (a === b) return true;
  const fonts = stream.fonts;
  if (!fonts) return false;
  const [ra, rb] = [fonts.get(PDFName.of(a)), fonts.get(PDFName.of(b))];
  if (ra && rb && ra.toString() === rb.toString() && ra instanceof PDFRef) return true;
  const [da, db] = [fonts.lookupMaybe(PDFName.of(a), PDFDict), fonts.lookupMaybe(PDFName.of(b), PDFDict)];
  if (!da || !db) return false;
  const key = (d: PDFDict, k: string) => d.get(PDFName.of(k))?.toString() ?? "";
  const plain = (d: PDFDict) => !d.has(PDFName.of("FontDescriptor")) && !d.has(PDFName.of("DescendantFonts")) && !d.has(PDFName.of("ToUnicode")) && !d.has(PDFName.of("Widths"));
  return plain(da) && plain(db) && ["Subtype", "BaseFont", "Encoding"].every((k) => key(da, k) === key(db, k));
}

const FILL_OPS = new Set(["g", "rg", "k", "sc", "scn", "cs", "gs"]);

/** The fill-colour state in force at each operation index, as a comparable signature. */
function fillAt(ops: readonly Operation[], bytes: Uint8Array): string[] {
  const dec = new TextDecoder("latin1");
  const out: string[] = [];
  let cur = "";
  const stack: string[] = [];
  for (const o of ops) {
    if (o.op === "q") stack.push(cur);
    else if (o.op === "Q") cur = stack.pop() ?? "";
    else if (FILL_OPS.has(o.op)) {
      const first = o.tokens.find((t) => t.kind !== "space" && t.kind !== "comment") ?? o.tokens[0];
      const text = dec.decode(bytes.subarray(first.start, o.tokens[o.tokens.length - 1].end)).replace(/\s+/g, " ").trim();
      // `cs`/`gs` join the colour's signature rather than replace it.
      cur = o.op === "cs" || o.op === "gs" ? `${cur}|${text}` : `${cur.split("|").filter((p) => / (cs|gs)$/.test(p)).join("|")}|${text}`;
    }
    out.push(cur);
  }
  return out;
}

const close = (p: number, q: number, tol: number) => Math.abs(p - q) <= tol * Math.max(1e-9, Math.abs(p), Math.abs(q));

function rgbOpForHex(hex: string | undefined): string | undefined {
  if (!hex) return undefined;
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return undefined;
  const r = (parseInt(clean.slice(0, 2), 16) / 255).toFixed(3).replace(/\.?0+$/, "") || "0";
  const g = (parseInt(clean.slice(2, 4), 16) / 255).toFixed(3).replace(/\.?0+$/, "") || "0";
  const b = (parseInt(clean.slice(4, 6), 16) / 255).toFixed(3).replace(/\.?0+$/, "") || "0";
  return `${r} ${g} ${b} rg`;
}

function plan(
  doc: PDFDocument,
  pageIndex: number,
  lineIds: readonly string[],
  text: string,
  embedAlt?: AltFont["font"],
  style?: { fontSize?: number; colorHex?: string },
): Plan | ReflowRefusal {
  const b = buildLines(doc, pageIndex);
  if (!b.ok) return { ok: false, reason: b.reason };
  const chosen = lineIds.map((id) => b.built.find((x) => x.line.id === id));
  if (!chosen.length || chosen.some((c) => !c)) return { ok: false, reason: "the page changed after the paragraph was picked" };
  const picked = (chosen as Built[]).sort((p, q) => q.line.baseY - p.line.baseY);
  const lines = picked.map((p) => p.line);
  if (new Set(lines.map((l) => l.form)).size > 1) return { ok: false, reason: "its lines are drawn in more than one block of the page" };
  if (lines.some((l) => l.pages > 1)) {
    return { ok: false, reason: `it is part of a block drawn on ${Math.max(...lines.map((l) => l.pages))} pages, and editing it here would change all of them` };
  }
  if (lines.some((l) => l.angled)) return { ok: false, reason: "its text is drawn at an angle" };
  const before = paragraphText(lines);
  if (before === null) return { ok: false, reason: "some of its characters can't be read from the file, so it can't be edited safely" };

  const segs = picked.flatMap((p) => p.segs);
  const stream = b.streams[segs[0].stream];
  const shows = segs.map((s) => s.show).sort((p, q) => p.index - q.index);
  const anchor = shows[0];
  if (shows.some((s) => !sameFont(stream, s.fontName ?? "", anchor.fontName ?? ""))) return { ok: false, reason: "it is drawn in more than one font" };
  const codec = stream.codecOf(anchor.fontName ?? "");
  if (typeof codec === "string") return { ok: false, reason: `its font cannot be edited: ${codec}` };
  if (anchor.size === 0) return { ok: false, reason: "it is drawn at size 0" };

  const rootOf = (s: ShowOp) => multiply(s.tm!, s.ctm!);
  const L = lin(rootOf(anchor));
  const rsize = anchor.size * L.d;
  for (const s of shows) {
    const m = lin(rootOf(s));
    // ⚠ Size is compared as DRAWN: FHES writes `12.5771 Tf` under one matrix and
    // `12.5653 Tf` under another for lines that are the same size on the paper.
    if (!close(s.size * m.d, rsize, 0.01) || !close(s.size * m.a * (s.hScale ?? 1), anchor.size * L.a * (anchor.hScale ?? 1), 0.01)) {
      return { ok: false, reason: "it is drawn in more than one size" };
    }
    if (s.charSpacing !== anchor.charSpacing || s.wordSpacing !== anchor.wordSpacing || (s.rise ?? 0) !== (anchor.rise ?? 0) || s.renderMode !== anchor.renderMode) {
      return { ok: false, reason: "its lines are spaced or drawn differently from one another" };
    }
  }
  const fills = fillAt(stream.ops, stream.bytes);
  if (shows.some((s) => fills[s.index] !== fills[anchor.index])) return { ok: false, reason: "it changes colour part-way through" };

  let alt: AltFont | undefined;
  if (embedAlt) {
    const missing = faceHasEveryGlyph(embedAlt, text);
    if (missing.length) return { ok: false, reason: "the chosen font has no glyph for some characters", missing };
    if (!stream.resources) return { ok: false, reason: "the text's stream has no resources to add a font to" };
    const fontsDict =
      stream.fonts ??
      (() => {
        const d = doc.context.obj({});
        stream.resources!.set(PDFName.of("Font"), d);
        return d;
      })();
    let n = 1;
    while (fontsDict.has(PDFName.of(`EdP${n}`))) n++;
    alt = { name: `EdP${n}`, font: embedAlt, fontsDict };
  } else {
    const enc = codec.encode(text.replace(/\n/g, ""));
    if (!enc.ok) return { ok: false, reason: "the font has no glyph for some characters", missing: enc.missing };
  }

  /* Geometry, in the stream's root space. */
  const hScale = anchor.hScale ?? 1;
  const effSize =
    style?.fontSize !== undefined && Number.isFinite(style.fontSize) && L.d > 0
      ? Math.max(4, Math.min(144, style.fontSize)) / L.d
      : anchor.size;
  const overrideSize = Math.abs(effSize - anchor.size) > 0.05 ? effSize : undefined;
  const overrideRgbOp = rgbOpForHex(style?.colorHex);
  const effRsize = effSize * L.d;
  const widthOf = (codes: readonly number[]) =>
    codes.reduce((w, c) => w + ((codec.metrics.widthOf(c) / 1000) * effSize + anchor.charSpacing + (c === 32 && codec.codeBytes === 1 ? anchor.wordSpacing : 0)) * hScale * L.a, 0);
  const altWordWidth = (word: string) =>
    alt ? (alt.font.widthOfTextAtSize(word, effSize) + anchor.charSpacing * [...word].length) * hScale * L.a : 0;
  const origins = lines.map((l) => ({ x: l.x0, y: l.baseY }));
  const right = Math.max(...lines.map((l) => l.x1));
  const n = origins.length;
  const step = n >= 2 ? { x: 0, y: origins[n - 1].y - origins[n - 2].y } : { x: 0, y: -1.2 * effRsize };
  const originOf = (k: number) => (k < n ? origins[k] : { x: origins[n - 1].x, y: origins[n - 1].y + step.y * (k - n + 1) });

  /* Wrap: words break at spaces; a typed line break is kept (§45.2.1). */
  const space = alt ? null : codec.encode(" ");
  const spaceW = alt
    ? (alt.font.widthOfTextAtSize(" ", effSize) + anchor.charSpacing + anchor.wordSpacing) * hScale * L.a
    : space!.ok
      ? widthOf(space!.codes)
      : 0;
  const out: { hex: string; width: number; x: number; y: number }[] = [];
  for (const para of text.split("\n")) {
    let curCodes: number[] = [];
    let curWords: string[] = [];
    let curW = 0;
    const flush = () => {
      const o = originOf(out.length);
      if (alt) {
        const lineText = curWords.join(" ");
        const lineHex = lineText.length ? alt.font.encodeText(lineText).toString() : "";
        out.push({ hex: lineHex, width: curW, x: o.x, y: o.y });
        curWords = [];
      } else {
        out.push({ hex: curCodes.length ? hex(curCodes, codec.codeBytes) : "", width: curW, x: o.x, y: o.y });
        curCodes = [];
      }
      curW = 0;
    };
    for (const word of para.split(" ")) {
      let wCodes: number[] = [];
      let ww = 0;
      if (alt) {
        ww = altWordWidth(word);
      } else {
        const w = codec.encode(word);
        if (!w.ok) return { ok: false, reason: "the font has no glyph for some characters", missing: w.missing };
        wCodes = w.codes;
        ww = widthOf(wCodes);
      }
      // ⚠ ONE place decides whether a word fits, asked again after each wrap — the measure is
      // per line (a hanging first line is wider than the body's).
      for (;;) {
        const room = right - originOf(out.length).x + 0.01 * rsize;
        const empty = alt ? !curWords.length : !curCodes.length;
        if (empty) {
          if (ww > room) return { ok: false, reason: `“${word}” is wider than the paragraph` };
          if (alt) curWords = word.length ? [word] : [];
          else curCodes = [...wCodes];
          curW = ww;
          break;
        }
        if (curW + spaceW + ww <= room) {
          if (alt) curWords.push(word);
          else curCodes.push(...(space!.ok ? space!.codes : []), ...wCodes);
          curW += spaceW + ww;
          break;
        }
        flush();
      }
    }
    flush();
  }
  if (!alt && !space!.ok && /\S \S/.test(text)) return { ok: false, reason: "the font has no glyph for some characters", missing: [" "] };

  /*
   * Where new ink goes beyond old ink — for the empty-space check (§45.2.1). ⚠ Not only the
   * EXTRA lines: a kept line that re-wraps longer can run over something drawn beside the
   * paragraph on that baseline, and "nothing overprints the drawing" covers that too.
   */
  const listed = pageStreams(doc, pageIndex);
  if (!listed.ok) return { ok: false, reason: listed.reason };
  const claims: EraseRegion[] = [];
  out.forEach((ln, k) => {
    if (!ln.hex) return;
    const end = ln.x + ln.width;
    // ⚠⚠ From where the old line ENDS, trailing spaces included — not from its last ink. On
    // FHES every line ends with a space character, and a claim starting at the last ink found
    // exactly one glyph in it: the paragraph's own invisible space. Every edit was refused as
    // "running over something drawn beside the paragraph", including ones that shortened it.
    const from = k < n ? lines[k].xEnd + 0.05 * rsize : ln.x;
    if (end <= from + 0.05 * rsize) return;
    const lo = ln.y - 0.25 * rsize;
    const hi = ln.y + 0.75 * rsize;
    const pts = [apply(stream.toPage, from, lo), apply(stream.toPage, end, lo), apply(stream.toPage, from, hi), apply(stream.toPage, end, hi)];
    const user = {
      minX: Math.min(...pts.map((q) => q[0])),
      minY: Math.min(...pts.map((q) => q[1])),
      maxX: Math.max(...pts.map((q) => q[0])),
      maxY: Math.max(...pts.map((q) => q[1])),
    };
    claims.push({ page: pageIndex, ...mapRect(listed.toCanonical, user) });
  });
  return {
    ok: true,
    stream,
    page: pageIndex,
    codec,
    shows,
    anchor,
    before,
    after: text,
    lines: out,
    linesBefore: n,
    L,
    ...(alt ? { alt } : {}),
    ...(overrideSize !== undefined ? { overrideSize } : {}),
    ...(overrideRgbOp ? { overrideRgbOp } : {}),
    claims,
  };
}

/* ── writing ───────────────────────────────────────────────────────────── */

const num = (v: number) => {
  const s = formatNumber(v);
  if (s === null) throw new Error("a coordinate outside what a PDF can hold");
  return s;
};
/** Six places for a matrix: `formatNumber`'s four would move a line by a visible amount at 8× CTM. */
const num6 = (v: number) => {
  if (!Number.isFinite(v) || Math.abs(v) > 1e9) throw new Error("a coordinate outside what a PDF can hold");
  const s = (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
};

/** The paragraph's stream, rewritten: its operations emptied in place, the new lines written. */
function rewritten(p: Plan): Uint8Array {
  const { stream, codec, anchor } = p;
  const edits: { start: number; end: number; text: string }[] = [];
  const stride = codec.codeBytes;

  for (const show of p.shows) {
    const op = stream.ops[show.index];
    let g = 0;
    /** The `TJ` number that moves the pen by what this string moved it. */
    const numberFor = (count: number) => {
      const adv = show.glyphs.slice(g, g + count).reduce((a, gl) => a + gl.advance, 0);
      g += count;
      return num((-adv * 1000) / show.size);
    };
    const strings = stringsOf(op);
    if (op.op === "TJ") {
      for (const tok of strings) edits.push({ start: tok.start, end: tok.end, text: ` ${numberFor(codesOf([...(tok.value as Uint8Array)], stride).length)} ` });
    } else {
      const tok = strings[strings.length - 1];
      const n = numberFor(codesOf([...(tok.value as Uint8Array)], stride).length);
      const first = op.tokens.find((t) => t.kind !== "space" && t.kind !== "comment")!;
      const opTok = op.tokens.find((t) => t.kind === "op")!;
      const a = op.operands;
      const v = (i: number) => num(a[i]?.kind === "number" ? (a[i].value as number) : 0);
      // `'` and `"` first do what they did: `"` sets Tw and Tc, and both move to the next line.
      const lead = op.op === '"' ? `${v(0)} Tw ${v(1)} Tc T* ` : op.op === "'" ? "T* " : "";
      edits.push({ start: first.start, end: opTok.end, text: `${lead}[${n}] TJ` });
    }
  }

  /* The new lines, straight after the anchor, then the matrices put back. */
  const inv = invertMatrix(anchor.ctm!);
  if (!inv) throw new Error("the text is drawn through a matrix that cannot be inverted");
  const rise = anchor.rise ?? 0;
  let insert = "\n";
  const drawSize = p.overrideSize ?? anchor.size;
  if (p.overrideRgbOp) insert += `${p.overrideRgbOp}\n`;
  if (p.alt) insert += `/${p.alt.name} ${num(drawSize)} Tf\n`;
  else if (p.overrideSize !== undefined) insert += `/${anchor.fontName ?? "Helvetica"} ${num(drawSize)} Tf\n`;
  for (const line of p.lines) {
    if (!line.hex) continue;
    // Text-space (0, rise) must land on the line's origin: the origin is where the PEN is.
    const root: Matrix = [p.L.a, p.L.b, p.L.c, p.L.d, line.x - p.L.c * rise, line.y - p.L.d * rise];
    const tm = multiply(root, inv);
    insert += `${tm.map(num6).join(" ")} Tm ${line.hex} Tj\n`;
  }
  const tlm = anchor.tlm!;
  const end = anchor.tmEnd!;
  // `Tm` set both matrices; restore original font/size/color, line matrix, then pen along it.
  if (p.alt || p.overrideSize !== undefined) insert += `/${anchor.fontName ?? "Helvetica"} ${num(anchor.size)} Tf\n`;
  if (p.overrideRgbOp) insert += `0 0 0 rg\n`;
  const dx = Math.abs(tlm[0]) >= Math.abs(tlm[1]) ? (end[4] - tlm[4]) / tlm[0] : (end[5] - tlm[5]) / tlm[1];
  insert += `${tlm.map(num6).join(" ")} Tm`;
  const back = (-dx * 1000) / (anchor.size * (anchor.hScale ?? 1));
  if (Math.abs(back) > 1e-6) insert += ` [${num(back)}] TJ`;
  insert += "\n";
  const anchorOp = stream.ops[anchor.index];
  const anchorEnd = anchorOp.tokens.find((t) => t.kind === "op")!.end;
  edits.push({ start: anchorEnd, end: anchorEnd, text: insert });

  // Apply from the end, so earlier offsets stay true. ⚠ An insert AT the anchor's end must
  // land AFTER the anchor's own rewrite, which ends there — hence the tie-break.
  edits.sort((x, y) => y.start - x.start || y.end - x.end);
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  let cursor = stream.bytes.length;
  for (const e of edits) {
    parts.unshift(stream.bytes.subarray(e.end, cursor));
    parts.unshift(enc.encode(e.text));
    cursor = e.start;
  }
  parts.unshift(stream.bytes.subarray(0, cursor));
  const total = parts.reduce((a, x) => a + x.length, 0);
  const outBytes = new Uint8Array(total);
  let at = 0;
  for (const x of parts) {
    outBytes.set(x, at);
    at += x.length;
  }
  return outBytes;
}

function store(doc: PDFDocument, p: Plan, bytes: Uint8Array): void {
  let form: PDFRef | null = null;
  if (p.stream.form !== null) {
    const [n, gen] = p.stream.form.split(" ").map(Number);
    form = PDFRef.of(n, gen);
  }
  if (!storeStream(doc, doc.getPage(p.page), form, bytes)) throw new Error("the text's form XObject is gone");
}

export type ReflowResult = { ok: true; before: string; after: string; linesBefore: number; linesAfter: number } | ReflowRefusal;

/** What a replacement WOULD do — line counts, and whether it puts ink anywhere new — writing nothing. */
export function measureReflow(
  doc: PDFDocument,
  pageIndex: number,
  lineIds: readonly string[],
  text: string,
): { ok: true; linesBefore: number; linesAfter: number; claims: EraseRegion[] } | ReflowRefusal {
  const p = plan(doc, pageIndex, lineIds, text);
  return p.ok ? { ok: true, linesBefore: p.linesBefore, linesAfter: p.lines.length, claims: p.claims } : p;
}

/**
 * Re-wrap the paragraph as `text`. ⚠ Does NOT check what the new ink lands on — that needs
 * the document's bytes ({@link reflowParagraphBytes}); this is the write alone.
 */
export function reflowParagraph(doc: PDFDocument, pageIndex: number, lineIds: readonly string[], text: string): ReflowResult {
  const p = plan(doc, pageIndex, lineIds, text);
  if (!p.ok) return p;
  try {
    store(doc, p, rewritten(p));
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true, before: p.before, after: p.after, linesBefore: p.linesBefore, linesAfter: p.lines.length };
}

/**
 * Are these rectangles of the page EMPTY? — decided by Erase Content's own reader: empty when
 * erasing them would remove nothing (§45.2.1).
 *
 * ⚠⚠ One reader for "what is here", not two. Erase already descends into forms, clips
 * strokes, and counts what it dropped; a second, simpler notion of "occupied" written for
 * this would disagree with it on exactly the sheets that matter.
 * ⚠ A page that reader cannot rewrite is NOT empty: unknown is not free.
 * ⚠ A FILL counts, whatever its colour — a paper-white backing rectangle under a notes block
 * is "something drawn there" to this check. Conservative, and said in the refusal.
 */
export async function regionsAreEmpty(source: Uint8Array, regions: readonly EraseRegion[]): Promise<boolean> {
  if (!regions.length) return true;
  const r = await eraseContent(source, regions);
  for (const page of new Set(regions.map((x) => x.page))) {
    const got = r.pages.find((p) => p.page === page);
    if (!got || !got.applied || !got.counts) return false;
    const c = got.counts;
    if (c.glyphsRemoved || c.segmentsClipped || c.subpathsDropped || c.imagesDropped) return false;
  }
  return true;
}

/**
 * The whole operation on bytes: plan; refuse when the new text would put ink over anything
 * the sheet already draws (owner, 2026-10-03: more lines only into EMPTY space — and the same
 * for a kept line that now reaches further); write; save.
 *
 * ⚠ The check asks only about where new ink goes BEYOND the old — the claims start past each
 * line's old right edge, or below the last line — so the paragraph's own ink is not in them,
 * and something a note already sat on (a hatch, a leader crossing it) does not refuse an edit
 * that stays inside what was there.
 * ⚠⚠ It reads the ORIGINAL bytes, which is sound only because of where a claim STARTS (see
 * `plan`). An earlier version first wrote a copy with the paragraph emptied; a mutation
 * skipping the copy changed no test, and it was removed as dead weight — and then the first
 * real note (FHES) was refused over its own trailing space, which that copy would have
 * hidden. Both readings were half right: the copy was unnecessary, and the claims were wrong.
 * The fixture now ends its lines with spaces, as the real file does.
 */
export async function reflowParagraphBytes(
  source: Uint8Array,
  pageIndex: number,
  lineIds: readonly string[],
  text: string,
  style?: { fontSize?: number; colorHex?: string },
): Promise<({ ok: true; bytes: Uint8Array } & Omit<Extract<ReflowResult, { ok: true }>, "ok">) | ReflowRefusal> {
  return reflowBytes(source, pageIndex, lineIds, text, undefined, style);
}

/**
 * Re-wrap the paragraph using an embedded fallback font (`program`) when its original font lacks glyphs.
 * Keeps the original graphics/font state intact for surrounding text and enforces the same empty-space check.
 */
export async function reflowParagraphBytesInFont(
  source: Uint8Array,
  pageIndex: number,
  lineIds: readonly string[],
  text: string,
  program: Uint8Array,
  style?: { fontSize?: number; colorHex?: string },
): Promise<({ ok: true; bytes: Uint8Array } & Omit<Extract<ReflowResult, { ok: true }>, "ok">) | ReflowRefusal> {
  return reflowBytes(source, pageIndex, lineIds, text, program, style);
}

async function reflowBytes(
  source: Uint8Array,
  pageIndex: number,
  lineIds: readonly string[],
  text: string,
  program?: Uint8Array,
  style?: { fontSize?: number; colorHex?: string },
): Promise<({ ok: true; bytes: Uint8Array } & Omit<Extract<ReflowResult, { ok: true }>, "ok">) | ReflowRefusal> {
  const doc = await PDFDocument.load(source.slice(), { updateMetadata: false, ignoreEncryption: true });
  let embedAlt: AltFont["font"] | undefined;
  if (program) {
    doc.registerFontkit(fontkit);
    try {
      embedAlt = (await doc.embedFont(program, { subset: true })) as unknown as AltFont["font"];
    } catch (e) {
      return { ok: false, reason: `the chosen font could not be embedded: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  const p = plan(doc, pageIndex, lineIds, text, embedAlt, style);
  if (!p.ok) return p;
  try {
    if (!(await regionsAreEmpty(source, p.claims))) {
      const over = p.lines.length - p.linesBefore;
      return over > 0
        ? { ok: false, reason: `it needs ${over} more line${over === 1 ? "" : "s"} than it has, and the space it would run into is not empty`, overBy: over }
        : { ok: false, reason: "a line would run over something drawn beside the paragraph" };
    }
    if (p.alt || p.overrideSize !== undefined || p.overrideRgbOp) {
      if (p.alt) p.alt.fontsDict.set(PDFName.of(p.alt.name), p.alt.font.ref);
      store(doc, p, rewritten(p));
      return { ok: true, before: p.before, after: p.after, linesBefore: p.linesBefore, linesAfter: p.lines.length, bytes: await doc.save() };
    }
    const r = reflowParagraph(doc, pageIndex, lineIds, text);
    if (!r.ok) return r;
    return { ...r, bytes: await doc.save() };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
