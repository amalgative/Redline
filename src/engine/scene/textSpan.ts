/**
 * Per-run typography inside one text box — `spec.md` §"text engine" / §24.0,
 * `spec_interop.md` §5.2.
 *
 * ## ⚠⚠ WHAT THIS IS, AND WHY IT IS AN OVERLAY RATHER THAN THE TEXT ITSELF
 *
 * `spec_interop.md` §5.2 said *"our `TextSpan` model already carries runs, so
 * this is a serialiser, not a new model"* and **there was no `TextSpan`
 * anywhere in `src/`** — `export/richText.ts` records the measurement in its own
 * header. This module is that model, arriving second.
 *
 * ⚠⚠ **`content` REMAINS THE ONE PLACE THE CHARACTERS LIVE. `spans` is a STYLE
 * OVERLAY OVER IT.** It would have been shorter to make `spans` authoritative
 * and derive `content` from it, and that is the wrong shape here: twenty-odd
 * modules read `m.content` — search, spell-check, summary report, CSV/Markdown/
 * XML export, the AI providers, XFDF `<contents>` — and every one of them would
 * have become silently wrong for any markup that had spans, with no type error
 * to say so. As an overlay, **a consumer that only wants the characters needs no
 * change at all** and cannot go stale.
 *
 * ⚠⚠ **THE INVARIANT: `spansOf(box)` ALWAYS CONCATENATES TO `box.content`.**
 * `content` WINS over a disagreement. A span-unaware writer (Find & Replace,
 * the spell-check dialog) that rewrites `content` therefore changes the TEXT and
 * degrades the STYLING — runs are re-fitted in order and any leftover
 * characters take the box style. The styles may land on the wrong characters
 * after such an edit; they are never applied to characters nobody typed, and the
 * rendered string can never differ from the searched one. The other direction —
 * spans winning — would let a replaced word keep rendering as the old one.
 *
 * ## Migration: what an existing saved document does
 *
 * ⚠ **`spans` ABSENT means exactly what every document written before this field
 * existed meant: ONE RUN, the whole of `content`, at the box's own style.**
 * That is not a conversion step, a version bump or a load-time rewrite — it is
 * what {@link spansOf} returns, so nothing has to migrate and nothing can fail
 * to. A box the user never styled per-run keeps writing NO `spans` key, so an
 * old file saved by a new build is byte-identical where it always was.
 *
 * ⚠ It is also entirely INSIDE the collaboration schema's passthrough:
 * `amalgative_editor_servers/packages/protocol/src/markup.ts` validates `id` /
 * `type` / `page` / `layerId` / `StyleCore` / `MetaCore` and `.passthrough()`es
 * the rest. `spans` sits on `TextMarkup` and `CalloutMarkup`, not on
 * `MarkupStyle` — **so {@link ../scene/markup.SCHEMA_VERSION} is NOT bumped**,
 * and no servers-repo change is owed.
 */

/**
 * One run of uniformly-styled characters.
 *
 * ⚠ **Every style field is OPTIONAL and absent means "inherit the box".** A run
 * that only turns one word bold carries `{ text, bold: true }` and follows the
 * box for family, size and colour — so changing the box's font still restyles
 * the text the user never touched, which is what a box-level control must keep
 * doing.
 */
export interface TextSpan {
  /** The characters. Joined in order, these ARE the box's `content`. */
  text: string;
  fontFamily?: string;
  fontSize?: number;
  textColor?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /**
   * Strikethrough.
   *
   * ⚠ **Run-only, deliberately: there is no box-level `strike` to inherit.**
   * §"text engine" asks for strikethrough and `TextMarkup` has never had it, so
   * a whole-box strike is expressed as one span covering everything rather than
   * by widening the box style for a control that does not exist yet.
   */
  strike?: boolean;
}

/** A run's style with every fallback already applied — nothing left to inherit. */
export interface ResolvedTextStyle {
  fontFamily: string;
  fontSize: number;
  textColor: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
}

/** The text-box fields a span resolves against. Both `TextMarkup` and
 *  `CalloutMarkup` satisfy it; so does `textLayout`'s `TextLayoutBox`. */
export interface SpanBox {
  content: string;
  fontFamily?: string;
  fontSize?: number;
  textColor?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  spans?: TextSpan[];
}

/** A run of a drawn line: characters plus the style they are drawn in. */
export interface StyledRun {
  text: string;
  style: ResolvedTextStyle;
}

/** One wrapped line. `runs` is empty for a deliberately blank line. */
export interface WrappedLine {
  runs: StyledRun[];
}

const DEFAULT_FAMILY = "Helvetica";
const DEFAULT_SIZE = 12;
const DEFAULT_COLOR = "#000000";

/** Resolve one span against its box. Absent fields inherit; `strike` has no
 *  box-level source and so defaults to off. */
export function resolveSpanStyle(box: SpanBox, span?: TextSpan): ResolvedTextStyle {
  return {
    fontFamily: span?.fontFamily ?? box.fontFamily ?? DEFAULT_FAMILY,
    fontSize: span?.fontSize ?? box.fontSize ?? DEFAULT_SIZE,
    textColor: span?.textColor ?? box.textColor ?? DEFAULT_COLOR,
    bold: span?.bold ?? box.bold ?? false,
    italic: span?.italic ?? box.italic ?? false,
    underline: span?.underline ?? box.underline ?? false,
    strike: span?.strike ?? false,
  };
}

/** Two resolved styles draw identically. */
export function sameStyle(a: ResolvedTextStyle, b: ResolvedTextStyle): boolean {
  return (
    a.fontFamily === b.fontFamily &&
    a.fontSize === b.fontSize &&
    a.textColor === b.textColor &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike
  );
}

/** A span with the same styling but different characters. */
function retext(span: TextSpan, text: string): TextSpan {
  return { ...span, text };
}

/**
 * Fit a span list to `content`, which WINS.
 *
 * ⚠ Runs consume characters in order. A list that is short of `content` gains a
 * final UNSTYLED run (box style) for the remainder; a list that overruns is
 * truncated. Empty runs are dropped. This is what makes a span-unaware write to
 * `content` degrade instead of lie — see the header.
 */
export function normalizeSpans(spans: readonly TextSpan[], content: string): TextSpan[] {
  const out: TextSpan[] = [];
  let at = 0;
  for (const sp of spans) {
    if (at >= content.length) break;
    const take = Math.min(sp.text.length, content.length - at);
    if (take <= 0) continue;
    out.push(retext(sp, content.slice(at, at + take)));
    at += take;
  }
  if (at < content.length) out.push({ text: content.slice(at) });
  return out;
}

/**
 * The box's runs, guaranteed to concatenate to `box.content`.
 *
 * ⚠⚠ **THE MIGRATION LIVES HERE AND NOWHERE ELSE.** No `spans` — every document
 * saved before this field existed, and every imported foreign file — returns ONE
 * run covering the whole of `content` with no overrides, which resolves to
 * exactly the box style those documents have always drawn with.
 */
export function spansOf(box: SpanBox): TextSpan[] {
  const content = box.content ?? "";
  if (!box.spans || box.spans.length === 0) return [{ text: content }];
  return normalizeSpans(box.spans, content);
}

/** The box's runs with every style fallback applied. */
export function resolvedRunsOf(box: SpanBox): StyledRun[] {
  return spansOf(box).map((sp) => ({ text: sp.text, style: resolveSpanStyle(box, sp) }));
}

/**
 * True when the box draws in ONE style throughout — the state every text markup
 * was in before this module existed.
 *
 * ⚠ Used to keep `spans` OFF a markup nobody styled per-run: a uniform overlay
 * is indistinguishable from no overlay, and writing one would add a key to every
 * text box in every file for nothing.
 */
export function isUniform(box: SpanBox): boolean {
  const runs = resolvedRunsOf(box);
  if (runs.length <= 1) return true;
  return runs.every((r) => sameStyle(r.style, runs[0].style));
}

/**
 * Drop an overlay that says nothing the box style does not already say.
 *
 * ⚠ Returns `undefined` for a uniform box, which is what callers assign to
 * `spans` — so a markup only carries the key while it actually needs it.
 */
export function compactSpans(box: SpanBox): TextSpan[] | undefined {
  if (isUniform(box)) return undefined;
  const runs = spansOf(box);
  // Merge neighbours the box resolves identically, so an edit cannot leave a
  // text box carrying fifty runs that all draw the same.
  const out: TextSpan[] = [];
  for (const sp of runs) {
    if (!sp.text) continue;
    const prev = out[out.length - 1];
    if (prev && sameStyle(resolveSpanStyle(box, prev), resolveSpanStyle(box, sp))) {
      out[out.length - 1] = retext(prev, prev.text + sp.text);
    } else {
      out.push(sp);
    }
  }
  return out.length ? out : undefined;
}

/**
 * Apply a style patch to `[start, end)` of the box's characters.
 *
 * This is the primitive a §24.0 sidebar editor (or a selection-aware inline
 * editor) applies a Bold button with; it is deliberately here, beside the model,
 * rather than in whatever panel arrives first.
 *
 * ⚠ A field set to `undefined` in `patch` CLEARS the override on that range,
 * handing those characters back to the box style. That is how a "reset
 * formatting" reaches one word without inventing a second verb.
 */
export function applySpanStyle(
  box: SpanBox,
  start: number,
  end: number,
  patch: Partial<Omit<TextSpan, "text">>,
): TextSpan[] | undefined {
  const content = box.content ?? "";
  const a = Math.max(0, Math.min(start, content.length));
  const b = Math.max(a, Math.min(end, content.length));
  if (a === b) return box.spans;
  const out: TextSpan[] = [];
  let at = 0;
  for (const sp of spansOf(box)) {
    const s = at;
    const e = at + sp.text.length;
    at = e;
    if (e <= a || s >= b) {
      out.push(sp);
      continue;
    }
    // Head outside the range, middle inside, tail outside — any may be empty.
    if (s < a) out.push(retext(sp, sp.text.slice(0, a - s)));
    const mid = sp.text.slice(Math.max(0, a - s), Math.min(sp.text.length, b - s));
    if (mid) {
      const next = { ...sp, text: mid } as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch)) {
        // ⚠ `undefined` CLEARS rather than sets — see the doc comment. The two
        // are the same thing to a spread, which is why this is a loop.
        if (v === undefined) delete next[k];
        else next[k] = v;
      }
      out.push(next as unknown as TextSpan);
    }
    if (e > b) out.push(retext(sp, sp.text.slice(b - s)));
  }
  return compactSpans({ ...box, spans: out });
}

/**
 * Slice a resolved run list by CHARACTER range, merging neighbours that draw
 * identically.
 */
export function sliceRuns(
  runs: readonly StyledRun[],
  start: number,
  end: number,
): StyledRun[] {
  const out: StyledRun[] = [];
  let at = 0;
  for (const r of runs) {
    const s = at;
    const e = at + r.text.length;
    at = e;
    if (e <= start) continue;
    if (s >= end) break;
    const text = r.text.slice(Math.max(0, start - s), Math.min(r.text.length, end - s));
    if (!text) continue;
    const prev = out[out.length - 1];
    if (prev && sameStyle(prev.style, r.style)) prev.text += text;
    else out.push({ text, style: r.style });
  }
  return out;
}

/** The characters a run list carries. */
export function runsText(runs: readonly StyledRun[]): string {
  let s = "";
  for (const r of runs) s += r.text;
  return s;
}

/**
 * Width of a run list.
 *
 * ⚠⚠ **A SINGLE run is measured as ONE string, and that is what makes this
 * byte-identical to the old single-style path.** `measureText("ab")` is not
 * `measureText("a") + measureText("b")` — kerning and hinting live between the
 * glyphs — so summing per-run widths on text that used to be measured whole
 * would have moved every centred and right-aligned line by a fraction of a
 * point, in every existing document, for no reason the user asked for. Runs
 * only become separate measurements where they are genuinely separate DRAWS.
 */
export function measureRuns(
  runs: readonly StyledRun[],
  measure: (text: string, style: ResolvedTextStyle) => number,
): number {
  if (runs.length === 0) return 0;
  if (runs.length === 1) return measure(runs[0].text, runs[0].style);
  let w = 0;
  for (const r of runs) w += measure(r.text, r.style);
  return w;
}

/** The largest font size on a line — what its line height and baseline drop are
 *  computed from. Falls back to the box size on a blank line. */
export function lineFontSize(line: WrappedLine, fallback: number): number {
  let max = 0;
  for (const r of line.runs) max = Math.max(max, r.style.fontSize);
  return max > 0 ? max : fallback;
}

/**
 * Greedy word-wrap over styled runs.
 *
 * ⚠⚠ **THIS IS `MarkupRenderer.wrapText`'S ALGORITHM, CHARACTER FOR CHARACTER** —
 * split on `"\n"`, never break inside a word, a blank paragraph emits a blank
 * line, and the candidate measured is `line + " " + word`. It has to be: the
 * canvas, the PDF bake and the annotation `/Rect` all lay text out through it,
 * and a wrapper that disagreed with the old one by one word would re-flow every
 * text box in every saved document the first time it was drawn.
 * `textSpan.wrap.test.ts` asserts the parity against `wrapText` itself rather
 * than trusting this sentence.
 *
 * ⚠ `measure` must use the SAME font the caller will draw with, or alignment
 * lands off — the constraint `layoutTextBlock` has always carried, now per-run.
 */
export function wrapSpans(
  runs: readonly StyledRun[],
  measure: (text: string, style: ResolvedTextStyle) => number,
  maxWidth: number,
): WrappedLine[] {
  const text = runsText(runs);
  const span = (a: number, b: number) => sliceRuns(runs, a, b);
  const width = (a: number, b: number) => measureRuns(span(a, b), measure);

  const out: WrappedLine[] = [];
  let pos = 0;
  for (const para of text.split("\n")) {
    const pStart = pos;
    pos += para.length + 1; // past the "\n"; harmless on the last paragraph
    if (para === "") {
      out.push({ runs: [] });
      continue;
    }
    let lineStart = pStart;
    let lineEnd = pStart; // exclusive; == lineStart means "nothing on this line yet"
    let off = pStart;
    for (const word of para.split(" ")) {
      const wStart = off;
      const wEnd = off + word.length;
      off = wEnd + 1; // step past the separating space
      if (lineEnd > lineStart) {
        // The candidate INCLUDES the single space between them, exactly as
        // `wrapText`'s `line + " " + word` does.
        if (width(lineStart, wEnd) > maxWidth) {
          out.push({ runs: span(lineStart, lineEnd) });
          lineStart = wStart;
          lineEnd = wEnd;
        } else {
          lineEnd = wEnd;
        }
      } else {
        lineStart = wStart;
        lineEnd = wEnd;
      }
    }
    out.push({ runs: span(lineStart, lineEnd) });
  }
  return out;
}

/**
 * Read a serialised span list (XFDF's `amed:spans`) DEFENSIVELY.
 *
 * ⚠⚠ **A foreign, truncated or hand-edited attribute must degrade to "no
 * overlay" — never throw, and never invent characters.** The characters always
 * come from `<contents>`; this only ever decides how they are painted, so the
 * worst outcome of rejecting it is the box drawing in its own style, which is
 * what it did before spans existed. Unknown keys are dropped rather than carried:
 * a style we cannot draw is not a style, and `.passthrough()` discipline belongs
 * to the collaboration wire, not to a paint attribute.
 */
export function parseSpans(
  raw: string | null | undefined,
  content: string,
): TextSpan[] | undefined {
  if (!raw) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(v)) return undefined;
  const clean: TextSpan[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    if (typeof o.text !== "string") continue;
    const sp: TextSpan = { text: o.text };
    if (typeof o.fontFamily === "string" && o.fontFamily) sp.fontFamily = o.fontFamily;
    if (typeof o.fontSize === "number" && Number.isFinite(o.fontSize) && o.fontSize > 0) {
      sp.fontSize = o.fontSize;
    }
    if (typeof o.textColor === "string" && o.textColor) sp.textColor = o.textColor;
    if (typeof o.bold === "boolean") sp.bold = o.bold;
    if (typeof o.italic === "boolean") sp.italic = o.italic;
    if (typeof o.underline === "boolean") sp.underline = o.underline;
    if (typeof o.strike === "boolean") sp.strike = o.strike;
    clean.push(sp);
  }
  if (!clean.length) return undefined;
  // ⚠ `content` still wins: a span list that disagrees with the contents is
  // re-fitted to them, exactly as an in-memory one is.
  const fitted = normalizeSpans(clean, content);
  return fitted.length ? fitted : undefined;
}

/**
 * Serialise a span list for a sidecar attribute, or `""` when there is nothing
 * to say. ⚠ `attr()` drops an empty value, so a uniform box writes no key.
 *
 * ⚠⚠ **THE KEY ORDER IS FIXED, AND IT HAD TO BE — `JSON.stringify` USES
 * INSERTION ORDER.** A span authored as `{text, bold, textColor}` and the same
 * span rebuilt by {@link parseSpans}, which assigns in its own order, stringify
 * to DIFFERENT bytes describing identical styling. XFDF rule R6 requires
 * `export → import → export` to be stable, and it was not: caught by
 * `export/xfdfSpans.test.ts` on the first run, which is the only reason this is
 * a fixed order rather than a latent diff nobody would have attributed to key
 * ordering.
 */
export function serializeSpans(spans: readonly TextSpan[] | undefined): string {
  if (!spans || spans.length <= 1) return "";
  return JSON.stringify(
    spans.map((sp) => {
      const out: TextSpan = { text: sp.text };
      if (sp.fontFamily !== undefined) out.fontFamily = sp.fontFamily;
      if (sp.fontSize !== undefined) out.fontSize = sp.fontSize;
      if (sp.textColor !== undefined) out.textColor = sp.textColor;
      if (sp.bold !== undefined) out.bold = sp.bold;
      if (sp.italic !== undefined) out.italic = sp.italic;
      if (sp.underline !== undefined) out.underline = sp.underline;
      if (sp.strike !== undefined) out.strike = sp.strike;
      return out;
    }),
  );
}

/**
 * The style fields a BOX-level control also owns — the ones a run can shadow.
 *
 * ⚠ `strike` is absent on purpose: there is no box-level control for it, so no
 * box-level edit can be masked by it.
 */
export const BOX_OWNED_SPAN_FIELDS = [
  "fontFamily", "fontSize", "textColor", "bold", "italic", "underline",
] as const;

/**
 * What a box's `spans` must become when a BOX-LEVEL text control is used.
 *
 * ## ⚠⚠ The defect this closes, which spans CREATE
 *
 * A run override SHADOWS the box style — that is the whole point of it — so once
 * a §24.0 panel has set three words to Courier, pressing the box's font control
 * changes those three words not at all. The control reads as broken, and the
 * user's only recourse is to find the runs they cannot see.
 *
 * ⚠ **The fix is to CLEAR the override, not to overwrite it.** Clearing hands
 * those characters back to the box style, so the control means what it says AND
 * every other run distinction — colour, bold, size — survives untouched. Setting
 * the run's value instead would work once and then freeze that field per-run
 * forever.
 *
 * ⚠ Only the fields the patch actually names are cleared, and a patch naming
 * none of them returns the spans unchanged — so dragging a stroke width across a
 * text box does not flatten its typography.
 */
export function clearBoxOwnedOverrides(
  box: SpanBox,
  patch: Readonly<Record<string, unknown>>,
): TextSpan[] | undefined {
  if (!box.spans || box.spans.length === 0) return box.spans;
  const clear: Record<string, unknown> = {};
  let any = false;
  for (const k of BOX_OWNED_SPAN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) {
      clear[k] = undefined; // ⚠ `applySpanStyle` reads `undefined` as CLEAR.
      any = true;
    }
  }
  if (!any) return box.spans;
  return applySpanStyle(box, 0, (box.content ?? "").length, clear);
}
