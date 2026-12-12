/**
 * Where every glyph lands on the page — §179 brick 2b.
 *
 * A state machine over a tokenized content stream. It tracks the graphics
 * matrix stack and the text state, and emits a user-space box per glyph for
 * every text-showing operation, so the next step can ask which of them sit
 * inside a redaction rectangle.
 *
 * ⚠⚠ **INVISIBLE TEXT IS REDACTED LIKE ANY OTHER, AND THAT IS THE POINT.**
 * Text render mode 3 (`3 Tr`) draws nothing. It is exactly what a scanned page's
 * OCR layer is made of — a full, extractable transcript sitting invisibly over
 * the image — and it is the single most likely thing on a scanned drawing that
 * somebody wants gone. **A walker that skipped what it could not see would leave
 * the searchable copy of the text behind while the picture was covered.** Mode
 * is recorded and never used to filter.
 *
 * ⚠ Refusal is inherited from `fontMetrics.ts`: if any font used by a show
 * operation cannot be measured, the whole page is refused. A page half-located
 * is not a page half-redacted; it is a page that leaks in the half nobody
 * looked at.
 *
 * Reference: PDF 32000-1:2008 §9.4.4 (text-space glyph displacement) and §8.3.3
 * (matrix composition). ⚠ Cited, not quoted — it is not a file in this repo.
 */
import type { Operation, Token } from "./contentTokens.ts";
import type { FontMetrics, MetricsResult } from "./fontMetrics.ts";

/** An affine matrix `[a b c d e f]`, PDF's row-vector convention. */
export type Matrix = readonly [number, number, number, number, number, number];
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m` then `n` — i.e. apply m first. */
export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** One glyph, as an axis-aligned box in user space. */
export interface GlyphBox {
  /** The character code, for reading — never used to re-encode. */
  code: number;
  x0: number; y0: number; x1: number; y1: number;
  /**
   * The baseline's y in device space — the pen position, `Trm` applied to (0,0).
   *
   * ⚠ Optional so a hand-written test fixture need not supply it; `covers()`
   * falls back to the height rule alone when it is absent.
   */
  baseY?: number;
  /**
   * What this glyph advanced the pen by, in TEXT space, before `Tz`.
   * That is `w0·size + Tc (+ Tw)` — §9.4.4's displacement without the
   * horizontal scale, which cancels when it is converted to a `TJ` adjustment.
   *
   * ⚠⚠ **RECORDED SO A REMOVAL CAN PUT THE PEN BACK.** Deleting a glyph deletes
   * its advance, and every later glyph on the line then slides left into the
   * gap — a redaction that silently re-flows the line it cut. The remover turns
   * this into an equivalent `TJ` adjustment so the survivors do not move.
   */
  advance: number;
}

/** One text-showing operation and where its glyphs landed. */
export interface ShowOp {
  /** Index into the `operations()` array — how the remover finds it again. */
  index: number;
  op: string;
  glyphs: GlyphBox[];
  /** ⚠ Recorded, never used to filter. See the note at the top of this file. */
  renderMode: number;
  /**
   * The font size in effect. ⚠ Needed to convert an advance into a `TJ`
   * adjustment (`adj = -1000·advance / size`), which is undefined at size 0 —
   * the remover refuses rather than dividing.
   */
  size: number;
  /** ⚠ One byte per code. The remover re-encodes kept runs as hex on this basis. */
  singleByte: boolean;
  /**
   * `Tc` and `Tw` in force for this operation (after a `"` sets them). Recorded for
   * Edit Text (`edit/pageText.ts`), which must advance a REPLACEMENT string exactly as
   * the original advanced, and cannot ask the state machine afterwards.
   */
  charSpacing: number;
  wordSpacing: number;
  /**
   * The text state a WRITER needs to draw new text where this operation drew, and then put
   * the pen back exactly — recorded for Edit Paragraph (`edit/paragraph.ts`, `spec.md` §45.2):
   *
   * - `tm` — the text matrix at the first string (after `'`/`"` have moved to the next line,
   *   BEFORE any leading `TJ` number);
   * - `tmEnd` — the text matrix when the operation has finished;
   * - `tlm` — the text LINE matrix during it (a show never changes it);
   * - `ctm` — the current transformation matrix; `tm × ctm` takes text space to the stream's
   *   root space, which is where `glyphs` are measured;
   * - `hScale`, `rise`, `fontName` — `Tz` as a fraction, `Ts`, and the font's resource name.
   *
   * ⚠ Optional in the TYPE only, so a hand-written fixture need not supply them; `walk`
   * always sets all seven. ⚠ Recorded, never used to filter — the same rule as `renderMode`.
   */
  tm?: Matrix;
  tmEnd?: Matrix;
  tlm?: Matrix;
  ctm?: Matrix;
  hScale?: number;
  rise?: number;
  fontName?: string;
  /**
   * Why this operation's glyphs cannot be trusted — set ONLY under
   * `unsplittable: "mark-object"`, and then on every show in the same `BT`…`ET` block.
   * ⚠⚠ Absent means measured. A consumer that ignores this field gets the old
   * behaviour for every caller that did not ask for the option.
   */
  unmeasurable?: string;
}

export interface WalkOptions {
  /**
   * What to do with a show-string whose byte count does not divide into whole codes.
   *
   * - `"refuse"` (the default) — refuse the whole page. ⚠⚠ **REDACTION'S ANSWER, and
   *   it must stay that way:** a redaction cannot know what it failed to remove, and a
   *   page reported clean having missed a word is this product's worst failure.
   * - `"mark-object"` — measure the rest of the page, and mark every show in the
   *   enclosing `BT`…`ET` block `unmeasurable`. ⚠ The boundary is the TEXT OBJECT
   *   because the walker stops advancing the pen at the bad string, so every later
   *   show in that block is mispositioned — and `BT` resets the text and line
   *   matrices, so the error cannot reach the next block. For Edit Text (§45.1), which
   *   refuses one run rather than a whole sheet.
   */
  unsplittable?: "refuse" | "mark-object";
}

export type WalkResult = { ok: true; shows: ShowOp[] } | { ok: false; reason: string };

interface TextState {
  font?: FontMetrics;
  fontName?: string;
  size: number;
  charSpacing: number;
  wordSpacing: number;
  /** Horizontal scaling as a FRACTION — `Tz` is a percentage. */
  hScale: number;
  leading: number;
  rise: number;
  renderMode: number;
}

const freshText = (): TextState => ({ size: 0, charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0, rise: 0, renderMode: 0 });

const numOf = (t: Token | undefined): number => (t && t.kind === "number" ? (t.value as number) : 0);
const bytesOf = (t: Token | undefined): Uint8Array | undefined => (t && (t.kind === "string" || t.kind === "hex") ? (t.value as Uint8Array) : undefined);

/**
 * Walk the operations, resolving fonts through `lookupFont`.
 *
 * ⚠ `lookupFont` is a callback rather than a `PDFDict` so this module stays
 * testable without building a PDF — the state machine is where the arithmetic
 * errors live, and they are far easier to pin against constructed streams.
 */
export function walk(ops: readonly Operation[], lookupFont: (name: string) => MetricsResult, opts: WalkOptions = {}): WalkResult {
  const shows: ShowOp[] = [];
  /** Shows in the current BT…ET block, and the reason it is unmeasurable, if it is. */
  let objectShows: ShowOp[] = [];
  let objectBad: string | null = null;
  let ctm: Matrix = IDENTITY;
  const ctmStack: Matrix[] = [];
  let ts = freshText();
  const tsStack: TextState[] = [];
  /** Text matrix and text LINE matrix — `Td`/`T*` move relative to the line. */
  let tm: Matrix = IDENTITY;
  let tlm: Matrix = IDENTITY;

  const setLine = (m: Matrix) => { tm = m; tlm = m; };
  const nextLine = (tx: number, ty: number) => setLine(multiply([1, 0, 0, 1, tx, ty], tlm));

  for (const [index, o] of ops.entries()) {
    const a = o.operands;
    switch (o.op) {
      /* ⚠ `q`/`Q` save the TEXT state too. Acrobat and Revu both emit `Tf`
         inside a q/Q pair and rely on it being restored; not stacking it leaks
         a font size across the boundary and every later glyph is mis-sized. */
      case "q": ctmStack.push(ctm); tsStack.push({ ...ts }); break;
      case "Q": ctm = ctmStack.pop() ?? IDENTITY; ts = tsStack.pop() ?? freshText(); break;
      case "cm": ctm = multiply([numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3]), numOf(a[4]), numOf(a[5])], ctm); break;

      /* ⚠ A new text object: the matrices reset, so an unmeasurable block ends here. */
      case "BT": setLine(IDENTITY); objectShows = []; objectBad = null; break;
      case "ET": break;

      case "Tf": {
        const name = a[0]?.kind === "name" ? (a[0].value as string) : "";
        const r = lookupFont(name);
        if (!r.ok) return { ok: false, reason: `font /${name}: ${r.reason}` };
        ts.font = r.metrics; ts.fontName = name; ts.size = numOf(a[1]);
        break;
      }
      case "Tc": ts.charSpacing = numOf(a[0]); break;
      case "Tw": ts.wordSpacing = numOf(a[0]); break;
      case "Tz": ts.hScale = numOf(a[0]) / 100; break;
      case "TL": ts.leading = numOf(a[0]); break;
      case "Ts": ts.rise = numOf(a[0]); break;
      case "Tr": ts.renderMode = numOf(a[0]); break;

      case "Td": nextLine(numOf(a[0]), numOf(a[1])); break;
      case "TD": ts.leading = -numOf(a[1]); nextLine(numOf(a[0]), numOf(a[1])); break;
      case "Tm": setLine([numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3]), numOf(a[4]), numOf(a[5])]); break;
      case "T*": nextLine(0, -ts.leading); break;

      case "Tj": case "TJ": case "'": case '"': {
        if (o.op === "'") nextLine(0, -ts.leading);
        if (o.op === '"') {
          /* `aw ac string "` sets word and char spacing, THEN behaves as `'`. */
          ts.wordSpacing = numOf(a[0]); ts.charSpacing = numOf(a[1]);
          nextLine(0, -ts.leading);
        }
        if (!ts.font) return { ok: false, reason: `a text-showing operator (${o.op}) appeared before any Tf — the stream sets no font` };

        const glyphs: GlyphBox[] = [];
        const tmStart = tm;
        let unmeasurable: string | null = objectBad;
        /* TJ's operand is an array of strings and numbers; the others take one
           string. Both are handled by walking the operand tokens in order. */
        const items: Token[] = o.op === "TJ" ? a : a.slice(-1);
        for (const item of items) {
          if (item.kind === "number") {
            /* ⚠ A TJ adjustment moves the pen WITHOUT drawing, and it is
               SUBTRACTED. Getting the sign wrong walks the line backwards. */
            const tx = ((-(item.value as number) / 1000) * ts.size) * ts.hScale;
            tm = multiply([1, 0, 0, 1, tx, 0], tm);
            continue;
          }
          const bytes = bytesOf(item);
          if (!bytes) continue;
          /*
           * §9.4.3 / §9.7.6 — **how many BYTES make one CODE is a property of
           * the font, not of the string.** A simple font takes one; a composite
           * font's CMap says, and `/Identity-H` says two.
           *
           * ⚠⚠⚠ **THIS LOOP READ ONE CODE PER BYTE FOR EVERY FONT**, which is
           * why `fontMetrics` refused Type0 outright. Running a two-byte font
           * through it does not fail — it measures TWICE AS MANY glyphs, each
           * with the wrong width, and lays them along the line at the wrong
           * places. The page would report a clean redaction having removed a
           * different set of characters.
           */
          const stride = ts.font.singleByte ? 1 : 2;
          /* ⚠ An odd byte count cannot be split into two-byte codes. A guess here
             silently shifts every code in the string by one byte, so the default is to
             refuse the page; `unsplittable: "mark-object"` narrows that to this text
             object (see WalkOptions — the two answers are not interchangeable). */
          if (bytes.length % stride !== 0) {
            if (opts.unsplittable !== "mark-object") {
              return {
                ok: false,
                reason:
                  `font /${ts.fontName ?? "(unnamed)"}: a ${stride}-byte-code string has ${bytes.length} bytes, ` +
                  "so its codes cannot be split — this page cannot be redacted by this build",
              };
            }
            unmeasurable =
              `a string drawn in /${ts.fontName ?? "(unnamed)"} has ${bytes.length} bytes for ${stride}-byte codes, ` +
              "so this block of text cannot be measured";
            break;
          }
          for (let bi = 0; bi < bytes.length; bi += stride) {
            /* ⚠ BIG-endian, per §9.7.6.2. Reversing the bytes yields a
               plausible-looking CID that is simply the wrong glyph. */
            const code = stride === 1 ? bytes[bi] : (bytes[bi] << 8) | bytes[bi + 1];
            /* ⚠⚠ A font can resolve and still be unable to measure a PARTICULAR
               code — an absent /Encoding leaves two candidate tables that
               disagree at a handful of codes. Refuse only when such a code is
               actually SHOWN: refusing the font outright would throw away every
               page that merely mentions Helvetica. */
            const bad = ts.font.ambiguousCode?.(code);
            if (bad) return { ok: false, reason: `font /${ts.fontName ?? "(unnamed)"}: ${bad}` };
            const w0 = ts.font.widthOf(code) / 1000;
            /* §9.4.4. ⚠ Word spacing applies to byte 32 and ONLY for
               single-byte codes — in a multi-byte font it is a different
               character and adding it there walks the line wrong. */
            const wordSp = code === 32 && ts.font.singleByte ? ts.wordSpacing : 0;
            const advance = w0 * ts.size + ts.charSpacing + wordSp;
            const trm = multiply([ts.size * ts.hScale, 0, 0, ts.size, 0, ts.rise], multiply(tm, ctm));
            const [ax, ay] = apply(trm, 0, ts.font.descent);
            const [bx, by] = apply(trm, w0, ts.font.ascent);
            const [cx, cy] = apply(trm, 0, ts.font.ascent);
            const [dx, dy] = apply(trm, w0, ts.font.descent);
            /* The pen's own y. `covers()` uses it to tell "this mark is over MY
               line" from "this mark is over the line above me". */
            const [, baseY] = apply(trm, 0, 0);
            glyphs.push({
              code, advance, baseY,
              x0: Math.min(ax, bx, cx, dx), y0: Math.min(ay, by, cy, dy),
              x1: Math.max(ax, bx, cx, dx), y1: Math.max(ay, by, cy, dy),
            });
            tm = multiply([1, 0, 0, 1, advance * ts.hScale, 0], tm);
          }
        }
        const show: ShowOp = { index, op: o.op, glyphs, renderMode: ts.renderMode, size: ts.size, singleByte: ts.font.singleByte, charSpacing: ts.charSpacing, wordSpacing: ts.wordSpacing, tm: tmStart, tmEnd: tm, tlm, ctm, hScale: ts.hScale, rise: ts.rise, fontName: ts.fontName ?? "" };
        if (unmeasurable) {
          show.unmeasurable = unmeasurable;
          /* ⚠⚠ BACKWARDS TOO: the shows BEFORE this one in the same block were measured
             correctly, but a consumer cannot act on one run of a block whose later runs
             it must refuse — Edit Text's compensation keeps what FOLLOWS in place, and
             what follows is exactly what is now unmeasured. So the whole block goes. */
          if (!objectBad) for (const earlier of objectShows) earlier.unmeasurable = unmeasurable;
          objectBad = unmeasurable;
        }
        shows.push(show);
        objectShows.push(show);
        break;
      }
      default: break;
    }
  }
  return { ok: true, shows };
}

/** Do two axis-aligned boxes overlap at all? Touching edges do not count. */
export function intersects(g: GlyphBox, r: { x0: number; y0: number; x1: number; y1: number }): boolean {
  return g.x0 < r.x1 && g.x1 > r.x0 && g.y0 < r.y1 && g.y1 > r.y0;
}

/**
 * How much of a glyph's HEIGHT a mark must cover before it counts as covering
 * the glyph at all. See {@link covers}.
 */
export const MIN_VERTICAL_COVERAGE = 0.5;

/**
 * Does this mark cover this glyph — as opposed to merely grazing it?
 *
 * ## ⚠⚠ WHY `intersects()` IS THE WRONG QUESTION HERE, MEASURED
 *
 * A glyph box runs the font's whole ascent-to-descent band, which is TALLER
 * than the leading on ordinary typeset text — so consecutive lines' boxes
 * overlap, and they overlap whatever the metrics say. Measured on the owner's
 * `testing01.pdf` (11 pt HelveticaNeue, **12.0 pt line pitch**):
 *
 *   | glyph box source                  | box height | overlap with next line |
 *   |-----------------------------------|-----------|------------------------|
 *   | the clamped fallback (as shipped)  | 14.30 pt  | 2.30 pt                |
 *   | the font's declared Ascent/Descent | 12.81 pt  | 0.81 pt                |
 *
 * ⚠ **There is no metric that removes the overlap**, because the band genuinely
 * is taller than the leading — the lines are set tight. And a Select-Redact mark
 * is **13 pt** for one of those 12 pt lines, so it always reaches into the
 * neighbours. Under `intersects()` that hairline graze read as "covered", and
 * **applying a mark on one line deleted the line below it** — silently, and
 * behind a dialog that says it cannot be undone.
 *
 * ▶ So the test is coverage, not contact: a mark must cover at least
 * {@link MIN_VERTICAL_COVERAGE} of the glyph's height, **or** contain the
 * glyph's own baseline. With the numbers above the two cases are nowhere near
 * each other — the marked line scores ~100%, the neighbour 6% — so this is a
 * wide margin, not a tuned threshold.
 *
 * ⚠⚠ **THE BASELINE CLAUSE IS THE LEAK GUARD, and it is why this is not simply
 * a 50% rule.** A Rectangle Redact dragged across the BOTTOM of a line can cover
 * under half of each glyph while still sitting over the ink; requiring only the
 * height fraction would leave that text in the file under a black box, which is
 * the failure this whole module exists to prevent. Containing the baseline says
 * "the mark is on this line" no matter how little of the band it covers.
 *
 * ⚠ Horizontal stays ANY overlap, deliberately. The defect is vertical — glyphs
 * on one line are not stacked — and a glyph half under the mark's left edge is
 * genuinely half hidden, so removing it is right.
 */
export function covers(g: GlyphBox, r: { x0: number; y0: number; x1: number; y1: number }): boolean {
  if (!(g.x0 < r.x1 && g.x1 > r.x0)) return false;
  const height = g.y1 - g.y0;
  // ⚠ BEFORE the overlap test: a zero-height box sitting inside the mark has an
  // overlap of exactly 0, so checking that first would call it uncovered.
  // There is no fraction to take of a flat box; contact is all there is.
  if (!(height > 0)) return g.y0 >= r.y0 && g.y0 <= r.y1;
  const overlap = Math.min(g.y1, r.y1) - Math.max(g.y0, r.y0);
  if (overlap <= 0) return false;
  if (overlap >= height * MIN_VERTICAL_COVERAGE) return true;
  return g.baseY !== undefined && g.baseY > r.y0 && g.baseY < r.y1;
}
