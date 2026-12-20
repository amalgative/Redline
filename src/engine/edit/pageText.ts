import fontkit from "@pdf-lib/fontkit";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream, type PDFPage } from "pdf-lib";
import { operations, tokenize, type Operation, type Token } from "../redaction/contentTokens";
import { metricsForFont, type FontMetrics } from "../redaction/fontMetrics";
import { IDENTITY, multiply, walk, type Matrix, type ShowOp } from "../redaction/textWalker";
import { mapRect, normalizeQuarter, userToCanonical, type PdfBox } from "../export/pageTransform";
import { simpleEncoding } from "../pdfa/pdfaEncodings";
import { codesOf, parseToUnicode, type ToUnicodeMap } from "./toUnicode";

/**
 * `spec.md` §45.1 — Edit page text IN PLACE, in the drawing's own font (path 1 of the
 * owner's GO, 2026-09-17: `docs/SPIKE_EDIT_TEXT.md`).
 *
 * Two operations: list a page's text RUNS (each string a text operator draws, with
 * its text and where it sits), and REPLACE one run's text so that nothing after it
 * moves.
 *
 * ⚠⚠ The rule under both: **text that cannot be established is not text.** A code
 * this module cannot map to a character makes the whole run `text: null` — never a
 * string with the character left out. The census that preceded this dropped `/`,
 * `%` and `#` from runs it reported as decoded (measured on the FHES bid set), and an
 * editor built on that would turn `1/2"` into `12"`.
 * ⚠⚠ And a replacement is REFUSED, naming each character, when the run's font has no
 * glyph for it. Path 2 — retype in another font — is a separate, later feature.
 */

/** Which run: the page, the stream it lives in, the operation, and which string of it. */
export interface TextRunRef {
  page: number;
  /** `null` for the page's own content; otherwise the form XObject's reference, as a string. */
  form: string | null;
  op: number;
  str: number;
}

export interface CanonicalRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PageTextRun {
  ref: TextRunRef;
  /** The text, or null when any code in it cannot be read — never a partial string. */
  text: string | null;
  /** Where the run's glyphs sit, in CANONICAL page space (y-up, CropBox-relative). */
  box: CanonicalRect;
  /** The font's own name (BaseFont, subset tag removed) — what a person recognises. */
  fontName: string;
  /** Font size × the stream's scale, in points — for sizing an editor over the run. */
  size: number;
  /** Pages that draw this run: 1 for page content; a shared form can draw it on many. */
  pages: number;
}

export type ReplaceTextResult =
  | { ok: true; before: string; after: string }
  | { ok: false; reason: string; missing?: string[] };

/* ── fonts: decode and encode through the file's own evidence ─────────────── */

export interface FontCodec {
  metrics: FontMetrics;
  decode(codes: number[]): string | null;
  /** Codes for `text`, or the characters with none. */
  encode(text: string): { ok: true; codes: number[] } | { ok: false; missing: string[] };
  codeBytes: 1 | 2;
}

function toUnicodeOf(doc: PDFDocument, font: PDFDict): ToUnicodeMap | null {
  const s = doc.context.lookup(font.get(PDFName.of("ToUnicode")));
  if (!(s instanceof PDFRawStream)) return null;
  try {
    return parseToUnicode(new TextDecoder("latin1").decode(decodePDFRawStream(s).decode()));
  } catch {
    return null;
  }
}

/** The embedded program's own "has a glyph for this character", or null when there is none to ask. */
function programGlyphs(doc: PDFDocument, font: PDFDict): ((ch: string) => boolean) | null {
  const fd = font.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
  const file = fd && ["FontFile2", "FontFile3", "FontFile"].map((k) => fd.get(PDFName.of(k))).find(Boolean);
  if (!file) return null;
  const s = doc.context.lookup(file);
  if (!(s instanceof PDFRawStream)) return null;
  try {
    const f = fontkit.create(decodePDFRawStream(s).decode());
    return (ch) => f.hasGlyphForCodePoint(ch.codePointAt(0)!);
  } catch {
    return null;
  }
}

function codecFor(doc: PDFDocument, font: PDFDict): FontCodec | string {
  const m = metricsForFont(doc.context, font);
  if (!m.ok) return m.reason;
  const metrics = m.metrics;
  const map = toUnicodeOf(doc, font);
  if (map) {
    // ⚠ A mapping to an EMPTY string is treated as no mapping: it is how a character
    // silently vanishes from a "decoded" run.
    const one = (c: number) => {
      const t = map.toText.get(c);
      return t ? t : null;
    };
    return {
      metrics,
      codeBytes: map.codeBytes === 1 ? 1 : 2,
      decode: (codes) => {
        let out = "";
        for (const c of codes) {
          const t = one(c);
          if (t === null) return null;
          out += t;
        }
        return out;
      },
      encode: (text) => {
        const codes: number[] = [];
        const missing = new Set<string>();
        for (const ch of text) {
          const c = map.toCode.get(ch);
          if (c === undefined) missing.add(ch);
          else codes.push(c);
        }
        return missing.size ? { ok: false, missing: [...missing] } : { ok: true, codes };
      },
    };
  }
  if (!metrics.singleByte) return "a multi-byte font with no /ToUnicode — its codes cannot be read";
  const enc = simpleEncoding(doc.context, font);
  if (typeof enc === "string") return `a font with ${enc}`;
  const byChar = new Map<string, number>();
  for (const [code, ch] of enc.map) if (!byChar.has(ch)) byChar.set(ch, code);
  // An EMBEDDED program answers for its own glyphs; a non-embedded font is drawn by
  // the viewer from its standard set, so every character the encoding names exists.
  const fd = font.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
  const embedded = !!fd && ["FontFile", "FontFile2", "FontFile3"].some((k) => fd.has(PDFName.of(k)));
  const hasGlyph = embedded ? programGlyphs(doc, font) : () => true;
  if (!hasGlyph) return "an embedded font whose program cannot be read";
  return {
    metrics,
    codeBytes: 1,
    decode: (codes) => {
      let out = "";
      for (const c of codes) {
        const t = enc.map.get(c);
        if (!t) return null;
        out += t;
      }
      return out;
    },
    encode: (text) => {
      const codes: number[] = [];
      const missing = new Set<string>();
      for (const ch of text) {
        const c = byChar.get(ch);
        if (c === undefined || !hasGlyph(ch)) missing.add(ch);
        else codes.push(c);
      }
      return missing.size ? { ok: false, missing: [...missing] } : { ok: true, codes };
    },
  };
}

/* ── streams ───────────────────────────────────────────────────────────── */

function pageContent(doc: PDFDocument, page: PDFPage): Uint8Array {
  const parts: Uint8Array[] = [];
  const add = (o: unknown) => {
    const v = doc.context.lookup(o as PDFRef);
    if (v instanceof PDFRawStream) parts.push(decodePDFRawStream(v).decode());
    else if (v instanceof PDFArray) for (let i = 0; i < v.size(); i++) add(v.get(i));
  };
  add(page.node.get(PDFName.of("Contents")));
  // ⚠ A newline between parts: an array of streams is ONE content stream, and two
  // tokens meeting at a boundary must not fuse into one.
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

const boxOf = (page: PDFPage): PdfBox => {
  const cb = page.getCropBox();
  return { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
};

const numOf = (t: Token | undefined) => (t && t.kind === "number" ? (t.value as number) : 0);

/** The CTM in force at each operation index — for placing forms drawn by `Do`. */
function ctmAt(ops: readonly Operation[]): Matrix[] {
  const out: Matrix[] = [];
  let ctm: Matrix = IDENTITY;
  const stack: Matrix[] = [];
  for (const o of ops) {
    out.push(ctm);
    if (o.op === "q") stack.push(ctm);
    else if (o.op === "Q") ctm = stack.pop() ?? IDENTITY;
    else if (o.op === "cm") {
      const a = o.operands;
      ctm = multiply([numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3]), numOf(a[4]), numOf(a[5])], ctm);
    }
  }
  return out;
}

export const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** The string operands of a text operation, in order. */
export const stringsOf = (o: Operation) => o.operands.filter((t) => t.kind === "string" || t.kind === "hex");

/** How many pages draw each form, counting nested use. */
function formUse(doc: PDFDocument): Map<string, Set<number>> {
  const use = new Map<string, Set<number>>();
  const visit = (resources: PDFDict | undefined, page: number, seen: Set<string>) => {
    const xo = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    for (const [, v] of xo?.entries() ?? []) {
      if (!(v instanceof PDFRef)) continue;
      const k = v.toString();
      if (seen.has(k)) continue;
      const s = doc.context.lookup(v);
      if (!(s instanceof PDFRawStream) || s.dict.get(PDFName.of("Subtype"))?.toString() !== "/Form") continue;
      (use.get(k) ?? use.set(k, new Set()).get(k)!).add(page);
      visit(s.dict.lookupMaybe(PDFName.of("Resources"), PDFDict), page, new Set([...seen, k]));
    }
  };
  doc.getPages().forEach((p, i) => visit(p.node.Resources(), i, new Set()));
  return use;
}

/* ── listing ───────────────────────────────────────────────────────────── */

/** `/ABCDEF+ArialMT` → `ArialMT`; the resource name when there is no BaseFont. */
export function baseFontOf(fonts: PDFDict | undefined, resource: string): string {
  const base = fonts?.lookupMaybe(PDFName.of(resource), PDFDict)?.get(PDFName.of("BaseFont"))?.toString();
  return base ? base.slice(1).replace(/^[A-Z]{6}\+/, "") : resource;
}

/** One content stream of a page — its own, or a form it draws — walked and ready to read. */
export interface PageStream {
  /** `null` for the page's own content; otherwise the form XObject's reference, as a string. */
  form: string | null;
  bytes: Uint8Array;
  ops: Operation[];
  resources: PDFDict | undefined;
  fonts: PDFDict | undefined;
  /** Stream ROOT space → page user space (the identity for the page's own content). */
  toPage: Matrix;
  shows: ShowOp[];
  /** The codec for a font RESOURCE name in this stream, or why it cannot be read. */
  codecOf(name: string): FontCodec | string;
  /** The font resource name in force at each operation index (the LAST `Tf` before it). */
  fontAt: Map<number, string>;
  /** Pages that draw this stream: 1 for page content; a shared form can be drawn on many. */
  pages: number;
}

/**
 * Every content stream a page draws — the page's own, then each form, placed.
 *
 * ⚠ The ONE reader: `pageTextRuns` (§45.1) and `edit/paragraph.ts` (§45.2) both list a page
 * through this, so a line and a run can never disagree about where text is.
 */
export function pageStreams(
  doc: PDFDocument,
  pageIndex: number,
): { ok: true; streams: PageStream[]; toCanonical: ReturnType<typeof userToCanonical> } | { ok: false; reason: string } {
  const page = doc.getPage(pageIndex);
  const toCanonical = userToCanonical(boxOf(page), normalizeQuarter(page.getRotation().angle));
  const shared = formUse(doc);
  const streams: PageStream[] = [];
  const queue: { form: string | null; bytes: Uint8Array; resources: PDFDict | undefined; toPage: Matrix }[] = [
    { form: null, bytes: pageContent(doc, page), resources: page.node.Resources(), toPage: IDENTITY },
  ];
  const seenForms = new Set<string>();
  while (queue.length) {
    const s = queue.shift()!;
    const ops = operations(tokenize(s.bytes));
    const fonts = s.resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const codecs = new Map<string, FontCodec | string>();
    const codecOf = (name: string) => {
      if (!codecs.has(name)) {
        const f = fonts?.lookupMaybe(PDFName.of(name), PDFDict);
        codecs.set(name, f ? codecFor(doc, f) : `no font named /${name} in this stream's resources`);
      }
      return codecs.get(name)!;
    };
    const walked = walk(
      ops,
      (name) => {
        const c = codecOf(name);
        return typeof c === "string" ? { ok: false, reason: c } : { ok: true, metrics: c.metrics };
      },
      // ⚠⚠ NOT the walker's default: a single string whose bytes do not divide into
      // whole codes refuses its own BT…ET block here, and the rest of the sheet still
      // lists. Redaction keeps the page-wide refusal — it cannot know what it missed.
      { unsplittable: "mark-object" },
    );
    if (!walked.ok) return { ok: false, reason: walked.reason };
    // The font NAME in force at each text operation, for the codec (the walker keeps metrics only).
    const fontAt = new Map<number, string>();
    let current = "";
    ops.forEach((o, i) => {
      if (o.op === "Tf") current = o.operands.find((t) => t.kind === "name")?.value as string;
      fontAt.set(i, current);
    });
    streams.push({
      form: s.form,
      bytes: s.bytes,
      ops,
      resources: s.resources,
      fonts,
      toPage: s.toPage,
      shows: walked.shows,
      codecOf,
      fontAt,
      pages: s.form ? (shared.get(s.form)?.size ?? 1) : 1,
    });
    // Forms drawn by this stream, placed by the CTM at their `Do` and their own /Matrix.
    const ctms = ctmAt(ops);
    const xobjects = s.resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    ops.forEach((o, i) => {
      if (o.op !== "Do") return;
      const name = o.operands.find((t) => t.kind === "name")?.value as string | undefined;
      const ref = name ? xobjects?.get(PDFName.of(name)) : undefined;
      if (!(ref instanceof PDFRef) || seenForms.has(`${s.form}>${ref}`)) return;
      const form = doc.context.lookup(ref);
      if (!(form instanceof PDFRawStream) || form.dict.get(PDFName.of("Subtype"))?.toString() !== "/Form") return;
      seenForms.add(`${s.form}>${ref}`);
      const mArr = form.dict.lookupMaybe(PDFName.of("Matrix"), PDFArray);
      const fm: Matrix = mArr && mArr.size() === 6 ? (mArr.asArray().map((x) => Number((x as { asNumber?: () => number }).asNumber?.() ?? 0)) as unknown as Matrix) : IDENTITY;
      queue.push({
        form: ref.toString(),
        bytes: decodePDFRawStream(form).decode(),
        resources: form.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? s.resources,
        toPage: multiply(multiply(fm, ctms[i]), s.toPage),
      });
    });
  }
  return { ok: true, streams, toCanonical };
}

export function pageTextRuns(doc: PDFDocument, pageIndex: number): { ok: true; runs: PageTextRun[] } | { ok: false; reason: string } {
  const listed = pageStreams(doc, pageIndex);
  if (!listed.ok) return listed;
  const { toCanonical } = listed;
  const runs: PageTextRun[] = [];
  for (const s of listed.streams) {
    for (const show of s.shows) {
      const op = s.ops[show.index];
      const codec = s.codecOf(s.fontAt.get(show.index) ?? "");
      if (typeof codec === "string") continue;
      let g = 0;
      stringsOf(op).forEach((tok, str) => {
        const codes = codesOf([...(tok.value as Uint8Array)], codec.codeBytes);
        const glyphs = show.glyphs.slice(g, g + codes.length);
        g += codes.length;
        if (!glyphs.length) return;
        const user = glyphs.reduce(
          (r, gl) => {
            for (const [x, y] of [apply(s.toPage, gl.x0, gl.y0), apply(s.toPage, gl.x1, gl.y1), apply(s.toPage, gl.x0, gl.y1), apply(s.toPage, gl.x1, gl.y0)]) {
              r.minX = Math.min(r.minX, x);
              r.minY = Math.min(r.minY, y);
              r.maxX = Math.max(r.maxX, x);
              r.maxY = Math.max(r.maxY, y);
            }
            return r;
          },
          { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
        );
        const scale = Math.hypot(s.toPage[0], s.toPage[1]);
        runs.push({
          ref: { page: pageIndex, form: s.form, op: show.index, str },
          // ⚠ An unmeasurable block reads as unreadable text, exactly like an unmapped
          // code: §45.1 offers no run it cannot account for character by character.
          text: show.unmeasurable ? null : codec.decode(codes),
          box: mapRect(toCanonical, user),
          fontName: baseFontOf(s.fonts, s.fontAt.get(show.index) ?? ""),
          size: show.size * scale,
          pages: s.pages,
        });
      });
    }
  }
  return { ok: true, runs };
}

/* ── replacing ─────────────────────────────────────────────────────────── */

export const hex = (codes: number[], bytes: 1 | 2) =>
  "<" + codes.map((c) => c.toString(16).padStart(bytes * 2, "0")).join("") + ">";

/** Everything both replacement paths need about the run, found once. */
interface Located {
  page: PDFPage;
  bytes: Uint8Array;
  resources: PDFDict | undefined;
  fonts: PDFDict | undefined;
  formStream: PDFRawStream | null;
  formRef: PDFRef | null;
  op: Operation;
  target: Token;
  fontName: string;
  codec: FontCodec;
  show: ShowOp;
  before: string;
  /** Pen advance of the ORIGINAL string, in text space before Tz. */
  oldAdvance: number;
}

function locate(doc: PDFDocument, ref: TextRunRef): Located | { ok: false; reason: string } {
  const page = doc.getPage(ref.page);
  let bytes: Uint8Array;
  let resources: PDFDict | undefined;
  let formStream: PDFRawStream | null = null;
  let formRef: PDFRef | null = null;
  if (ref.form === null) {
    bytes = pageContent(doc, page);
    resources = page.node.Resources();
  } else {
    const [num, gen] = ref.form.split(" ").map(Number);
    formRef = PDFRef.of(num, gen);
    const f = doc.context.lookup(formRef);
    if (!(f instanceof PDFRawStream)) return { ok: false, reason: "the text's form XObject is gone" };
    formStream = f;
    bytes = decodePDFRawStream(f).decode();
    resources = f.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? page.node.Resources();
    const users = formUse(doc).get(ref.form)?.size ?? 1;
    // ⚠ v1 refuses rather than change every sheet at once without saying so.
    if (users > 1) return { ok: false, reason: `this text is part of a block drawn on ${users} pages, and editing it here would change all of them` };
  }
  const ops = operations(tokenize(bytes));
  const op = ops[ref.op];
  const target = op && stringsOf(op)[ref.str];
  if (!op || !target) return { ok: false, reason: "the text has changed since it was selected" };
  const fonts = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
  let fontName = "";
  for (let i = 0; i <= ref.op; i++) if (ops[i].op === "Tf") fontName = ops[i].operands.find((t) => t.kind === "name")?.value as string;
  const fontDict = fonts?.lookupMaybe(PDFName.of(fontName), PDFDict);
  if (!fontDict) return { ok: false, reason: "the text's font cannot be found" };
  const codec = codecFor(doc, fontDict);
  if (typeof codec === "string") return { ok: false, reason: `the text's font cannot be edited: ${codec}` };
  const walked = walk(
    ops,
    (name) => {
      const f = fonts?.lookupMaybe(PDFName.of(name), PDFDict);
      return f ? metricsForFont(doc.context, f) : { ok: false, reason: `no font /${name}` };
    },
    // ⚠ One unsplittable string refuses its own BLOCK, not the sheet (§45.1.2).
    { unsplittable: "mark-object" },
  );
  if (!walked.ok) return { ok: false, reason: walked.reason };
  const show = walked.shows.find((s) => s.index === ref.op);
  if (!show) return { ok: false, reason: "the text's operation could not be measured" };
  if (show.size === 0) return { ok: false, reason: "the text is drawn at size 0" };
  // ⚠⚠ An unmeasurable block: the pen stopped advancing at a string whose bytes do not
  // divide, so neither this run's glyphs nor the compensation for what follows can be
  // trusted. `pageTextRuns` already lists these as unreadable; this catches a stale ref.
  if (show.unmeasurable) return { ok: false, reason: show.unmeasurable };
  const oldCodes = codesOf([...(target.value as Uint8Array)], codec.codeBytes);
  const before = codec.decode(oldCodes);
  if (before === null) return { ok: false, reason: "the existing text cannot be read, so it cannot be replaced safely" };
  let g = 0;
  for (let i = 0; i < ref.str; i++) g += codesOf([...(stringsOf(op)[i].value as Uint8Array)], codec.codeBytes).length;
  const oldAdvance = show.glyphs.slice(g, g + oldCodes.length).reduce((a, gl) => a + gl.advance, 0);
  return { page, bytes, resources, fonts, formStream, formRef, op, target, fontName, codec, show, before, oldAdvance };
}

/**
 * Rewrite the run's string as `replacement` — TJ-array CONTENT (strings, numbers, and
 * for path 2 the operators between arrays) — and store the stream back.
 */
function rewrite(doc: PDFDocument, at: Located, replacement: string, splitsArray: boolean): void {
  const { bytes, op, target } = at;
  const encoder = new TextEncoder();
  const out: number[] = [];
  let cursor = 0;
  const copyTo = (end: number) => {
    for (let i = cursor; i < end; i++) out.push(bytes[i]);
    cursor = end;
  };
  const opTok = op.tokens.find((t) => t.kind === "op")!;
  if (op.op === "TJ" && !splitsArray) {
    copyTo(target.start);
    out.push(...encoder.encode(replacement));
    cursor = target.end;
  } else if (op.op === "TJ") {
    // ⚠ Path 2 changes FONT mid-array, which only an operator can do: the array is
    // closed before the run and reopened after it — `[a (b)] TJ … [(c)] TJ`.
    copyTo(target.start);
    out.push(...encoder.encode(`] TJ ${replacement} [`));
    cursor = target.end;
  } else {
    // Tj / ' / " become an equivalent TJ, which can carry the adjustment. `'` and `"`
    // first do what they did: `"` sets Tw and Tc, and both move to the next line.
    const firstOperand = op.tokens.find((t) => t.kind !== "space" && t.kind !== "comment")!;
    copyTo(firstOperand.start);
    const lead = op.op === '"' ? `${numOf(op.operands[0])} Tw ${numOf(op.operands[1])} Tc T* ` : op.op === "'" ? "T* " : "";
    out.push(...encoder.encode(splitsArray ? `${lead}${replacement}` : `${lead}[${replacement}] TJ`));
    cursor = opTok.end;
  }
  copyTo(bytes.length);
  storeStream(doc, at.page, at.formRef, new Uint8Array(out));
}

/**
 * Store an edited content stream back: into the form when `form` names one, else as the
 * page's content. ⚠ Refuses (returns false) when the form is gone — never a silent no-op.
 */
export function storeStream(doc: PDFDocument, page: PDFPage, form: PDFRef | null, stream: Uint8Array): boolean {
  if (form) {
    const old = doc.context.lookup(form);
    if (!(old instanceof PDFRawStream)) return false;
    const next = doc.context.flateStream(stream);
    for (const [k, v] of old.dict.entries()) {
      const key = k.asString();
      if (key !== "/Length" && key !== "/Filter" && key !== "/DecodeParms") next.dict.set(k, v);
    }
    doc.context.assign(form, next);
  } else {
    // ⚠ Written back as ONE stream, even when the page had several: the edit was made
    // against their concatenation, and splitting it back could cut an operation.
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(stream)));
  }
  return true;
}

/** Optional font size / color override for in-place PDF text edits (valid inside BT..ET). */
export interface TextRunStyleOverride {
  fontSize?: number;
  colorHex?: string;
}

function hexToPdfRgbOp(hex: string | undefined): string | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  const r = (parseInt(clean.slice(0, 2), 16) / 255).toFixed(3).replace(/\.?0+$/, "") || "0";
  const g = (parseInt(clean.slice(2, 4), 16) / 255).toFixed(3).replace(/\.?0+$/, "") || "0";
  const b = (parseInt(clean.slice(4, 6), 16) / 255).toFixed(3).replace(/\.?0+$/, "") || "0";
  return `${r} ${g} ${b} rg`;
}

/** A TJ number n moves the pen by −n/1000 × size: this one puts it back where it was. */
const adjustFor = (newAdvance: number, oldAdvance: number, size: number) => Math.round(((newAdvance - oldAdvance) * 1000 * 1000) / size) / 1000;

/** Path 1 — the new text in the run's OWN font, or a refusal naming what it lacks. */
export function replaceTextRun(doc: PDFDocument, ref: TextRunRef, text: string, style?: TextRunStyleOverride): ReplaceTextResult {
  const at = locate(doc, ref);
  if ("ok" in at) return at;
  const enc = at.codec.encode(text);
  if (!enc.ok) return { ok: false, reason: "the font has no glyph for some characters", missing: enc.missing };
  const { show, codec } = at;
  const wantSize =
    style?.fontSize !== undefined && Number.isFinite(style.fontSize)
      ? Math.max(4, Math.min(144, style.fontSize))
      : show.size;
  const sizeChanged = Math.abs(wantSize - show.size) > 0.05;
  const rgbOp = hexToPdfRgbOp(style?.colorHex);
  const newAdvance = enc.codes.reduce(
    (a, c) => a + (codec.metrics.widthOf(c) / 1000) * wantSize + show.charSpacing + (c === 32 && codec.codeBytes === 1 ? show.wordSpacing : 0),
    0,
  );
  const adjust = adjustFor(newAdvance, at.oldAdvance, wantSize);
  const runBody = adjust === 0 ? hex(enc.codes, codec.codeBytes) : `${hex(enc.codes, codec.codeBytes)} ${adjust}`;
  if (sizeChanged || rgbOp) {
    const pre = `${rgbOp ? `${rgbOp} ` : ""}${sizeChanged ? `/${at.fontName} ${Math.round(wantSize * 100) / 100} Tf ` : ""}`;
    const post = `${sizeChanged ? ` /${at.fontName} ${Math.round(show.size * 100) / 100} Tf` : ""}${rgbOp ? " 0 0 0 rg" : ""}`;
    rewrite(doc, at, `${pre}[${runBody}] TJ${post}`, true);
  } else {
    rewrite(doc, at, runBody, false);
  }
  return { ok: true, before: at.before, after: text };
}

/**
 * Path 2 — the new text in ANOTHER font, embedded (subset), at the run's exact place,
 * with the run's own font restored after it so everything that follows is untouched.
 *
 * ⚠ `program` must already be a single embeddable face (`prepareFace`); refusing a
 * restricted licence is the caller's, as it is for every other embed.
 * ⚠ The pen still ends where the original ended: the replacement's advance in the NEW
 * font, character spacing included, is compensated exactly as in path 1.
 */
export async function replaceTextRunInFont(
  doc: PDFDocument,
  ref: TextRunRef,
  text: string,
  program: Uint8Array,
  style?: TextRunStyleOverride,
): Promise<ReplaceTextResult> {
  const at = locate(doc, ref);
  if ("ok" in at) return at;
  doc.registerFontkit(fontkit);
  let font;
  try {
    font = await doc.embedFont(program, { subset: true });
  } catch (e) {
    return { ok: false, reason: `the chosen font could not be embedded: ${e instanceof Error ? e.message : String(e)}` };
  }
  const has = faceHasEveryGlyph(font, text);
  if (has.length) return { ok: false, reason: "the chosen font has no glyph for some characters", missing: has };
  // A resource name no font in this stream's resources uses.
  // ⚠ No resources dictionary at all means nowhere to name the new font: refused, not
  // written as a Tf that points at nothing.
  if (!at.resources) return { ok: false, reason: "the text's stream has no resources to add a font to" };
  const fontsDict = at.fonts ?? (() => {
    const d = doc.context.obj({});
    at.resources!.set(PDFName.of("Font"), d);
    return d;
  })();
  let n = 1;
  while (fontsDict.has(PDFName.of(`EdT${n}`))) n++;
  const name = `EdT${n}`;
  fontsDict.set(PDFName.of(name), font.ref);
  const encoded = font.encodeText(text).toString(); // "<…>", two bytes a glyph
  const glyphs = (encoded.length - 2) / 4;
  const origSize = at.show.size;
  const size =
    style?.fontSize !== undefined && Number.isFinite(style.fontSize)
      ? Math.max(4, Math.min(144, style.fontSize))
      : origSize;
  const rgbOp = hexToPdfRgbOp(style?.colorHex);
  const newAdvance = font.widthOfTextAtSize(text, size) + at.show.charSpacing * glyphs;
  const adjust = adjustFor(newAdvance, at.oldAdvance, size);
  const piece = `${rgbOp ? `${rgbOp} ` : ""}/${name} ${Math.round(size * 100) / 100} Tf [${encoded}${adjust === 0 ? "" : ` ${adjust}`}] TJ /${at.fontName} ${Math.round(origSize * 100) / 100} Tf${rgbOp ? " 0 0 0 rg" : ""}`;
  rewrite(doc, at, piece, true);
  return { ok: true, before: at.before, after: text };
}

/** Characters a pdf-lib custom font has no glyph for. */
export function faceHasEveryGlyph(font: object, text: string): string[] {
  const fk = (font as unknown as { embedder?: { font?: { hasGlyphForCodePoint?: (cp: number) => boolean } } }).embedder?.font;
  if (typeof fk?.hasGlyphForCodePoint !== "function") return [];
  return [...new Set([...text].filter((ch) => !/\s/.test(ch) && !fk.hasGlyphForCodePoint!(ch.codePointAt(0)!)))];
}
