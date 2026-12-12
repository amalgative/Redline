/**
 * **`Feature_list.md` §725 — the custom LINE STYLE editor, and its sets.**
 *
 * > *"Line styles determine the appearance of the lines used in many line or
 * > shape markups. a line style editor allowing you to create your own line
 * > styles. Line styles are collected in sets for easy organization and can
 * > contain **multiple lines, text and vector content**. After a new line style
 * > is created, it will appear in the Style lists in the linesytles menu."*
 *
 * ## ⚠⚠⚠ THE THREE ELEMENT KINDS ARE THE SENTENCE'S THREE NOUNS, NOT A GUESS
 *
 * *"multiple lines, text and vector content"* is a list of three, and
 * {@link LineStyleElement} is a union of exactly three. That is deliberate: a
 * model with one kind (a dash array) would satisfy the ROADMAP's one-liner and
 * NOT the clause, which is the Flag failure this panel's commit message records
 * — a feature marked complete from a pointer while the spec asked for twice as
 * much.
 *
 * - `line`   — a stroked run with its own dash pattern, width and perpendicular
 *              OFFSET. Several of them at different offsets is what makes a
 *              railroad, a double line or a centre line one *style*.
 * - `text`   — a string repeated along the run at an interval. The drafting
 *              convention (`——GAS——GAS——`).
 * - `vector` — a polyline in the run's own local frame, repeated at an interval:
 *              a tick, a chevron, a box.
 *
 * ## ✅ THE LAST SENTENCE IS BUILT — 2026-10-02
 *
 * *"it will appear in the Style lists in the linestyles menu"*: a markup carries
 * `customLine`, a SNAPSHOT of the style (the owner's decision that a style is copied into each markup),
 * drawn by `lineStylePath.ts` — one walk for the canvas and the PDF writer. On
 * lines, polylines, polygons, rectangles and ellipses; measurements and arrows
 * keep the built-in styles.
 *
 * ⚠⚠ Why it waited, kept because the reason still governs how it was built. `MarkupStyle.lineStyle`
 * is a closed union of eight names (`scene/markup.ts`), and the one escape hatch
 * that already reaches both renderers is `dashArray` — a single dash array. A
 * custom style *reduced* to that array would drop every `text` and `vector`
 * element and every line past the first, and would then draw, on a real drawing,
 * something the author never composed. That is `precisionInput.ts`'s rule
 * exactly — *"a mis-parse is silent and it draws"* — reached from the other end:
 * a mis-APPLY is silent and it draws. A style nobody can apply yet is a feature
 * that is missing; a style that applies as a third of itself is a drawing that
 * is wrong. Wiring it is a change to both renderers and the exporter, with its
 * own gate.
 *
 * ## ⚠ PURE — NO STORE, NO REACT
 *
 * Every function takes the set list and returns a new one; the settings store is
 * the panel's business. Same discipline as `palettes.ts`, and the reason the
 * rules below are unit-testable and mutation-provable at all.
 */

import { MAX_SET_NAME, cleanSetName, deleteSet, finiteIn, newSetId, renameSet, updateSet, type NamedSet } from "./setRules";

/* ── caps ──────────────────────────────────────────────────────────────────
   ⚠ Every one of these REFUSES rather than truncating what is already saved,
   for `palettes.ts`'s stated reason: evicting something somebody authored is a
   loss they would not see. The schema slices a hand-edited file to the same
   numbers — read from HERE, never a second literal. */

export const MAX_STYLES_PER_SET = 64;
export const MAX_STYLE_ELEMENTS = 8;
export const MAX_DASH_ITEMS = 16;
export const MAX_VECTOR_POINTS = 32;
export const MAX_ELEMENT_TEXT = 16;

/** A stroked run. `dash` empty = continuous. `offset` is perpendicular, in points. */
export interface LineElement {
  kind: "line";
  id: string;
  /** Alternating on/off lengths in points. ⚠ Empty means SOLID, not "no line". */
  dash: number[];
  width: number;
  offset: number;
}

/** A string repeated along the run. */
export interface TextElement {
  kind: "text";
  id: string;
  text: string;
  size: number;
  /** Distance between repetitions, in points. ⚠ Must be > 0 — see {@link normalizeElement}. */
  interval: number;
  offset: number;
}

/** A polyline in the run's local frame (x along the run, y across it), repeated. */
export interface VectorElement {
  kind: "vector";
  id: string;
  points: [number, number][];
  interval: number;
  offset: number;
  closed: boolean;
}

export type LineStyleElement = LineElement | TextElement | VectorElement;

export interface CustomLineStyle {
  id: string;
  name: string;
  elements: LineStyleElement[];
}

export interface LineStyleSet extends NamedSet {
  id: string;
  name: string;
  styles: CustomLineStyle[];
}

/* ── validation ────────────────────────────────────────────────────────────── */

/**
 * The one door every element goes through — the editor's, and the load path's.
 *
 * ## ⚠⚠ IT RETURNS `null` RATHER THAN REPAIRING, AND THAT IS THE RULE
 *
 * A repaired element is one that draws something other than what the file said,
 * with nothing on screen to say so. Refusing is visible: the load path drops it
 * and the panel's count moves. The only thing "repaired" here is a name and a
 * clamp into a range the renderer can actually draw, both of which are visible
 * in the editor the moment it is opened.
 *
 * ⚠ A `dash` whose entries are all zero is REFUSED, not emptied to mean solid:
 * an empty dash and an all-zero dash look the same in a file and mean opposite
 * things, and guessing which was meant is guessing.
 */
export function normalizeElement(raw: unknown): LineStyleElement | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" && o.id.length ? o.id : null;
  if (!id) return null;
  const offset = finiteIn(o.offset, -144, 144);
  if (offset === null) return null;

  if (o.kind === "line") {
    const width = finiteIn(o.width, 0.1, 72);
    if (width === null) return null;
    if (!Array.isArray(o.dash) || o.dash.length > MAX_DASH_ITEMS) return null;
    const dash: number[] = [];
    for (const d of o.dash) {
      const n = finiteIn(d, 0, 1000);
      if (n === null) return null;
      dash.push(n);
    }
    // ⚠ Not `dash.length === 0`: empty is legitimately "solid". A NON-empty
    // pattern that never advances is a renderer that loops forever.
    if (dash.length > 0 && dash.reduce((a, b) => a + b, 0) <= 0) return null;
    return { kind: "line", id, dash, width, offset };
  }

  if (o.kind === "text") {
    const text = typeof o.text === "string" ? o.text.slice(0, MAX_ELEMENT_TEXT) : "";
    if (!text.trim().length) return null;
    const size = finiteIn(o.size, 1, 144);
    const interval = finiteIn(o.interval, 0.5, 1000);
    if (size === null || interval === null) return null;
    return { kind: "text", id, text, size, interval, offset };
  }

  if (o.kind === "vector") {
    if (!Array.isArray(o.points) || o.points.length < 2 || o.points.length > MAX_VECTOR_POINTS) return null;
    const points: [number, number][] = [];
    for (const p of o.points) {
      if (!Array.isArray(p) || p.length !== 2) return null;
      const x = finiteIn(p[0], -1000, 1000);
      const y = finiteIn(p[1], -1000, 1000);
      if (x === null || y === null) return null;
      points.push([x, y]);
    }
    const interval = finiteIn(o.interval, 0.5, 1000);
    if (interval === null) return null;
    return { kind: "vector", id, points, interval, offset, closed: o.closed === true };
  }

  return null;
}

/**
 * A whole style, or `null`.
 *
 * ## ⚠⚠⚠ ALL-OR-NOTHING, AND THAT IS DELIBERATELY UNLIKE A PALETTE'S `colors`
 *
 * `settings/schema.ts` FILTERS a palette's colours so one hand-edited typo costs
 * a colour and not the set — the entries there are independent and a missing
 * swatch is a visible gap. **A style's elements are not independent.** §725's
 * whole point is that a style is *"multiple lines, text and vector content"*
 * composed into one mark: drop the second line of a double line and what is left
 * is a single line — *a different style that still looks like a style*, which
 * nobody reads as damage. So a style with one unreadable element is dropped
 * entire, and its absence from the list is the thing a user can notice.
 *
 * ⚠ `hatchSets.ts`'s `normalizePattern` takes the same decision for the same
 * reason, one clause over. The two are stated separately on purpose: they are
 * one rule about composed visuals, and a reader arriving at either should not
 * have to find the other to know why it is not `colors`'s rule.
 */
export function normalizeStyle(raw: unknown): CustomLineStyle | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" && o.id.length ? o.id : null;
  if (!id) return null;
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!name.length) return null;
  if (!Array.isArray(o.elements) || o.elements.length < 1 || o.elements.length > MAX_STYLE_ELEMENTS) return null;
  const elements: LineStyleElement[] = [];
  for (const e of o.elements) {
    const n = normalizeElement(e);
    if (n === null) return null;
    elements.push(n);
  }
  return { id, name: name.slice(0, MAX_SET_NAME), elements };
}

/* ── constructors ──────────────────────────────────────────────────────────── */

const elementId = (style: CustomLineStyle, kind: string): string =>
  newSetId(style.elements, `${style.id}-${kind}`);

/** A new element of `kind`, with values that DRAW. ⚠ A default of zero anywhere
 *  here is an element the preview renders as nothing, which reads as a broken
 *  Add button rather than as an element awaiting numbers. */
export function newElement(style: CustomLineStyle, kind: LineStyleElement["kind"]): LineStyleElement {
  const id = elementId(style, kind);
  if (kind === "line") return { kind: "line", id, dash: [6, 4], width: 1, offset: 0 };
  if (kind === "text") return { kind: "text", id, text: "GAS", size: 6, interval: 36, offset: 0 };
  return {
    kind: "vector",
    id,
    // A chevron: two strokes, in the run's local frame.
    points: [
      [-3, -3],
      [0, 0],
      [-3, 3],
    ],
    interval: 24,
    offset: 0,
    closed: false,
  };
}

/* ── set-level verbs ───────────────────────────────────────────────────────── */

export function createLineStyleSet(list: readonly LineStyleSet[], name: string): LineStyleSet[] {
  return [...list, { id: newSetId(list, "ls"), name: cleanSetName(name, "Line styles"), styles: [] }];
}

export const renameLineStyleSet = (list: readonly LineStyleSet[], id: string, name: string): LineStyleSet[] =>
  renameSet(list, id, name);

export const deleteLineStyleSet = (list: readonly LineStyleSet[], id: string): LineStyleSet[] =>
  deleteSet(list, id);

/* ── style-level verbs ─────────────────────────────────────────────────────── */

/**
 * Add a style to a set.
 *
 * ⚠ It starts with ONE line element rather than empty, unlike a new colour
 * palette. The reasons differ and both are in the code: a palette's next act is
 * *choose a colour*, and a phantom swatch is a value to notice and delete; a
 * style with no elements is not a style at all — it draws nothing, and the
 * preview beside it would be a blank box the user has to guess at.
 */
export function addLineStyle(list: readonly LineStyleSet[], setId: string, name: string): LineStyleSet[] {
  return updateSet(list, setId, (s) => {
    if (s.styles.length >= MAX_STYLES_PER_SET) return s;
    const id = newSetId(s.styles, `${s.id}-st`);
    const seed: CustomLineStyle = { id, name: cleanSetName(name, "Style"), elements: [] };
    return { ...s, styles: [...s.styles, { ...seed, elements: [newElement(seed, "line")] }] };
  });
}

const mapStyle = (
  list: readonly LineStyleSet[],
  setId: string,
  styleId: string,
  fn: (st: CustomLineStyle) => CustomLineStyle,
): LineStyleSet[] =>
  updateSet(list, setId, (s) => ({ ...s, styles: s.styles.map((st) => (st.id === styleId ? fn(st) : st)) }));

export const renameLineStyle = (list: readonly LineStyleSet[], setId: string, styleId: string, name: string): LineStyleSet[] =>
  mapStyle(list, setId, styleId, (st) => ({ ...st, name: cleanSetName(name, st.name) }));

export const deleteLineStyle = (list: readonly LineStyleSet[], setId: string, styleId: string): LineStyleSet[] =>
  updateSet(list, setId, (s) => ({ ...s, styles: s.styles.filter((st) => st.id !== styleId) }));

/** Append an element. ⚠ Refuses past {@link MAX_STYLE_ELEMENTS} rather than
 *  dropping the oldest — same rule as the palette cap. */
export function addElement(
  list: readonly LineStyleSet[],
  setId: string,
  styleId: string,
  kind: LineStyleElement["kind"],
): LineStyleSet[] {
  return mapStyle(list, setId, styleId, (st) =>
    st.elements.length >= MAX_STYLE_ELEMENTS ? st : { ...st, elements: [...st.elements, newElement(st, kind)] },
  );
}

/**
 * Remove one element BY ID.
 *
 * ⚠ By id and not by index, for `removePaletteColor`'s reason one level down:
 * the list is rebuilt on every render and an index captured in a closure can
 * name a different element. Elements carry ids precisely so that two identical
 * lines at different offsets are still two distinguishable things.
 */
export const removeElement = (list: readonly LineStyleSet[], setId: string, styleId: string, elementId: string): LineStyleSet[] =>
  mapStyle(list, setId, styleId, (st) => ({ ...st, elements: st.elements.filter((e) => e.id !== elementId) }));

/**
 * Replace one element with an edited copy.
 *
 * ⚠⚠ **A patch that does not {@link normalizeElement} is REFUSED — the element
 * is left exactly as it was.** The editor's number fields are text, and text is
 * where `NaN` comes from; an unvalidated write is how a style ends up storing a
 * width of `NaN` that every later reader has to defend against.
 */
export function editElement(
  list: readonly LineStyleSet[],
  setId: string,
  styleId: string,
  elementId: string,
  patch: Partial<Record<string, unknown>>,
): LineStyleSet[] {
  return mapStyle(list, setId, styleId, (st) => ({
    ...st,
    elements: st.elements.map((e) => {
      if (e.id !== elementId) return e;
      const next = normalizeElement({ ...e, ...patch, id: e.id, kind: e.kind });
      return next ?? e;
    }),
  }));
}

/* ── the preview projection ────────────────────────────────────────────────── */

/** One stroked run in the preview. */
export interface PreviewStroke {
  dash: number[];
  width: number;
  offset: number;
}
/** One repeated mark in the preview, placed at `at` points along the run. */
export interface PreviewMark {
  at: number;
  offset: number;
  text?: string;
  size?: number;
  points?: [number, number][];
  closed?: boolean;
}

/**
 * What this style DRAWS over a run of `length` points.
 *
 * ## ⚠⚠ ONE PROJECTION, SO A PREVIEW CANNOT DISAGREE WITH A RENDERER
 *
 * `scene/hatch.ts` states the rule this follows — *"one geometry, two
 * renderers"* — and records the drift happening anyway, in the same commit as
 * the warning. The panel's SVG reads THIS; when §725's application clause is
 * built, the canvas and the exporter read this too. A preview that placed its
 * own marks would be a second table of the same numbers, in the one surface
 * whose whole job is to show what the style looks like.
 *
 * ⚠ `marks` is capped. A style with `interval: 0.5` over a long run is tens of
 * thousands of glyphs, which is a hung tab, not a preview. The cap is a count
 * and the caller can see it was reached by comparing against `length/interval`.
 */
export function lineStylePreview(style: CustomLineStyle, length: number, maxMarks = 256): { strokes: PreviewStroke[]; marks: PreviewMark[] } {
  const strokes: PreviewStroke[] = [];
  const marks: PreviewMark[] = [];
  const len = Number.isFinite(length) && length > 0 ? length : 0;
  for (const e of style.elements) {
    if (e.kind === "line") {
      strokes.push({ dash: [...e.dash], width: e.width, offset: e.offset });
      continue;
    }
    // ⚠ `interval` is guaranteed > 0 by `normalizeElement`; the guard is here
    // anyway because this function is exported and a caller may hand it a
    // hand-built style that never went through the editor.
    if (!(e.interval > 0)) continue;
    for (let at = e.interval / 2; at < len && marks.length < maxMarks; at += e.interval) {
      marks.push(
        e.kind === "text"
          ? { at, offset: e.offset, text: e.text, size: e.size }
          : { at, offset: e.offset, points: e.points.map(([x, y]) => [x, y] as [number, number]), closed: e.closed },
      );
    }
  }
  return { strokes, marks };
}

/** Every style in every set, flattened — what a future Style list would offer. */
export const allCustomLineStyles = (sets: readonly LineStyleSet[]): CustomLineStyle[] =>
  sets.flatMap((s) => s.styles);
