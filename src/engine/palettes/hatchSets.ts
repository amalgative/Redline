/**
 * **`Feature_list.md` §796 — the custom HATCH PATTERN editor, and its sets.**
 *
 * > *"…there will be some preloaded with several default hatch patterns that we
 * > need to make and a hatch pattern editor allowing users to create their own
 * > patterns. Additionally AutoCAD patterns (.pat files) may be imported into
 * > app. Hatch patterns are collected in sets for easy organization. After a new
 * > hatch pattern is created, it will appear in the Hatch lists in the hatch
 * > dropdowns"*
 *
 * ## ⚠⚠⚠ THE MODEL IS THE **LINE FAMILY**, BECAUSE THAT IS WHAT `.pat` IS
 *
 * A custom pattern is a list of {@link HatchFamily} — angle, origin, the offset
 * between successive repeats along a line, the spacing between parallel lines,
 * and a dash pattern. **That is the `.pat` definition line, field for field.**
 *
 * ⚠⚠ The obvious alternative was to reuse `scene/hatch.ts`'s unit-cell segment
 * table for custom patterns too, and it is **refused**: a unit cell cannot
 * express an arbitrary angle or an arbitrary line spacing, so every import would
 * have to be SNAPPED to something the cell can hold. `render/dash.ts` has the
 * measured cost of exactly that move — the importer snapped a foreign dash array
 * to the nearest of our five names and *"two distinct Revu lines"* collapsed
 * *"onto the same array of ours"*, so a drawing came back with different ink. A
 * hatch is a takeoff boundary's fill; the same collapse there is a takeoff that
 * renders as a different pattern than the file says, on a drawing somebody
 * prices from. **The family model is a superset, so import is lossless or it is
 * refused, and never approximate.**
 *
 * ## ⚠⚠ THE SIX BUILT-INS ARE **NOT** RE-EXPRESSED HERE
 *
 * `scene/hatch.ts` keeps its closed `GEOMETRY` table and stays the one source
 * for the built-in six — *"one geometry, two renderers"*. Nothing in this file
 * restates them, and the panel draws the built-in inventory through
 * `hatchGeometry` exactly as `9a728458` shipped it. Translating them into
 * families here would be a third copy of numbers that already have one home,
 * which is the drift that module's header warns about and its own commit then
 * committed anyway.
 *
 * ## ✅ §796's LAST SENTENCE IS BUILT — 2026-10-02
 *
 * *"it will appear in the Hatch lists in the hatch dropdowns"*: a markup carries
 * `customHatch`, a SNAPSHOT of the pattern (the owner's decision: copied into each markup that uses it), read only through {@link customHatchOf}. It was withheld until
 * the canvas painter and the PDF writer could read ONE walk —
 * {@link customHatchSegments} — because a pattern half-wired, on screen and not in
 * the export, is the failure `scene/hatch.ts` records: *"a hatched ellipse or
 * polygon exported patterned and rendered solid"*, with nothing catching it.
 * `render/customHatch.test.ts` asks both renderers about the same page columns.
 */

import { cleanSetName, deleteSet, finiteIn, newSetId, renameSet, updateSet, type NamedSet } from "./setRules";

/* ── caps ──────────────────────────────────────────────────────────────────── */

export const MAX_PATTERNS_PER_SET = 64;
export const MAX_FAMILIES = 32;
export const MAX_PAT_DASH = 16;
/** ⚠ A spacing nearer zero than this is a divide-by-zero dressed as a number:
 *  every parallel line lands on the same place and the generator never ends. */
export const MIN_SPACING = 1e-4;
/** The most segments one preview may emit before it stops and says it did. */
export const MAX_PREVIEW_SEGMENTS = 2000;

/**
 * One family of parallel lines.
 *
 * ⚠ Field for field, this is a `.pat` definition line:
 * `angle, x-origin, y-origin, delta-x, delta-y [, dash…]`.
 */
export interface HatchFamily {
  /** Degrees, counter-clockwise from +x. */
  angle: number;
  origin: [number, number];
  /** `[along, across]`. ⚠ `across` may not be ~0 — see {@link MIN_SPACING}. */
  delta: [number, number];
  /** Alternating pen-down / pen-up lengths. ⚠ EMPTY means a continuous line. */
  dash: number[];
}

export interface CustomHatchPattern {
  id: string;
  name: string;
  families: HatchFamily[];
}

export interface HatchPatternSet extends NamedSet {
  id: string;
  name: string;
  patterns: CustomHatchPattern[];
}

/* ── validation ────────────────────────────────────────────────────────────── */

/**
 * The one door every family goes through — the editor's, the `.pat` importer's
 * and the load path's.
 *
 * ## ⚠⚠ REFUSES; DOES NOT REPAIR
 *
 * There is no sensible repair for a spacing of zero or a dash that never
 * advances. A repaired family draws a pattern nobody authored and nothing says
 * so, which is `precisionInput.ts`'s *"a mis-parse is silent and it draws"*.
 *
 * ⚠ A dash array is refused when the sum of its magnitudes is not positive, NOT
 * when a single entry is zero: a zero entry is a legitimate `.pat` DOT.
 */
export function normalizeFamily(raw: unknown): HatchFamily | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const angle = finiteIn(o.angle, -3600, 3600);
  if (angle === null) return null;
  const org = o.origin;
  const del = o.delta;
  if (!Array.isArray(org) || org.length !== 2 || !Array.isArray(del) || del.length !== 2) return null;
  const ox = finiteIn(org[0], -1e6, 1e6);
  const oy = finiteIn(org[1], -1e6, 1e6);
  const dAlong = finiteIn(del[0], -1e6, 1e6);
  const dAcross = finiteIn(del[1], -1e6, 1e6);
  if (ox === null || oy === null || dAlong === null || dAcross === null) return null;
  if (Math.abs(dAcross) < MIN_SPACING) return null;
  if (!Array.isArray(o.dash) || o.dash.length > MAX_PAT_DASH) return null;
  const dash: number[] = [];
  for (const d of o.dash) {
    const n = finiteIn(d, -1e6, 1e6);
    if (n === null) return null;
    dash.push(n);
  }
  // ⚠ Not `length === 0`: empty is a continuous line. A NON-empty pattern whose
  // magnitudes sum to zero is a walk that never advances — an infinite loop in
  // every consumer, reached from a file somebody else wrote.
  if (dash.length > 0 && dash.reduce((a, b) => a + Math.abs(b), 0) <= 0) return null;
  return { angle, origin: [ox, oy], delta: [dAlong, dAcross], dash };
}

/**
 * A whole pattern, or `null`.
 *
 * ## ⚠⚠⚠ A PATTERN IS ALL-OR-NOTHING, AND THIS IS DELIBERATELY UNLIKE `colors`
 *
 * `settings/schema.ts` filters a palette's colours so one hand-edited typo costs
 * a colour and not the set — a missing swatch is visible and harmless. **A
 * missing FAMILY is neither.** Crosshatch is two families; drop one and it
 * renders as single diagonals, which is a *different pattern that still looks
 * like a pattern*. Nobody reads that as damage. So a pattern with any bad family
 * is refused entire, and its absence — a name gone from a list — is the thing a
 * user can actually notice.
 */
export function normalizePattern(raw: unknown): CustomHatchPattern | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" && o.id.length ? o.id : null;
  if (!id) return null;
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!name.length) return null;
  if (!Array.isArray(o.families) || o.families.length < 1 || o.families.length > MAX_FAMILIES) return null;
  const families: HatchFamily[] = [];
  for (const f of o.families) {
    const n = normalizeFamily(f);
    if (n === null) return null;
    families.push(n);
  }
  return { id, name: name.slice(0, 60), families };
}

/* ── set-level verbs ───────────────────────────────────────────────────────── */

export function createHatchSet(list: readonly HatchPatternSet[], name: string): HatchPatternSet[] {
  return [...list, { id: newSetId(list, "hs"), name: cleanSetName(name, "Hatch patterns"), patterns: [] }];
}

export const renameHatchSet = (list: readonly HatchPatternSet[], id: string, name: string): HatchPatternSet[] =>
  renameSet(list, id, name);

export const deleteHatchSet = (list: readonly HatchPatternSet[], id: string): HatchPatternSet[] =>
  deleteSet(list, id);

/* ── pattern-level verbs ───────────────────────────────────────────────────── */

/** A 45° continuous family — the simplest thing that visibly DRAWS. ⚠ A new
 *  pattern with no family is a name with a blank preview beside it. */
export const seedFamily = (): HatchFamily => ({ angle: 45, origin: [0, 0], delta: [0, 3], dash: [] });

export function addHatchPattern(list: readonly HatchPatternSet[], setId: string, name: string): HatchPatternSet[] {
  return updateSet(list, setId, (s) => {
    if (s.patterns.length >= MAX_PATTERNS_PER_SET) return s;
    const id = newSetId(s.patterns, `${s.id}-p`);
    return { ...s, patterns: [...s.patterns, { id, name: cleanSetName(name, "Pattern"), families: [seedFamily()] }] };
  });
}

/**
 * Add already-parsed patterns to a set — the `.pat` importer's landing point.
 *
 * ⚠ Ids are re-minted against the DESTINATION set, so importing the same file
 * twice does not produce two patterns that answer to one id. ⚠ It stops at
 * {@link MAX_PATTERNS_PER_SET} and the caller compares counts to see that it
 * did; silently importing 12 of 40 with nothing said is the shape this whole
 * module refuses.
 */
export function addImportedPatterns(
  list: readonly HatchPatternSet[],
  setId: string,
  incoming: readonly CustomHatchPattern[],
): HatchPatternSet[] {
  return updateSet(list, setId, (s) => {
    const patterns = [...s.patterns];
    for (const p of incoming) {
      if (patterns.length >= MAX_PATTERNS_PER_SET) break;
      patterns.push({ ...p, id: newSetId(patterns, `${s.id}-p`), families: p.families.map((f) => ({ ...f })) });
    }
    return { ...s, patterns };
  });
}

const mapPattern = (
  list: readonly HatchPatternSet[],
  setId: string,
  patternId: string,
  fn: (p: CustomHatchPattern) => CustomHatchPattern,
): HatchPatternSet[] =>
  updateSet(list, setId, (s) => ({ ...s, patterns: s.patterns.map((p) => (p.id === patternId ? fn(p) : p)) }));

export const renameHatchPattern = (list: readonly HatchPatternSet[], setId: string, patternId: string, name: string): HatchPatternSet[] =>
  mapPattern(list, setId, patternId, (p) => ({ ...p, name: cleanSetName(name, p.name) }));

export const deleteHatchPattern = (list: readonly HatchPatternSet[], setId: string, patternId: string): HatchPatternSet[] =>
  updateSet(list, setId, (s) => ({ ...s, patterns: s.patterns.filter((p) => p.id !== patternId) }));

export const addFamily = (list: readonly HatchPatternSet[], setId: string, patternId: string): HatchPatternSet[] =>
  mapPattern(list, setId, patternId, (p) =>
    p.families.length >= MAX_FAMILIES ? p : { ...p, families: [...p.families, seedFamily()] },
  );

/** ⚠ Refuses to remove the LAST family: a pattern with none draws nothing, and
 *  an empty preview is indistinguishable from a broken one. */
export const removeFamily = (list: readonly HatchPatternSet[], setId: string, patternId: string, index: number): HatchPatternSet[] =>
  mapPattern(list, setId, patternId, (p) =>
    p.families.length <= 1 ? p : { ...p, families: p.families.filter((_, i) => i !== index) },
  );

/**
 * Replace one family with an edited copy.
 *
 * ⚠⚠ A patch that does not {@link normalizeFamily} is REFUSED and the family is
 * left as it was — the editor's fields are text, and text is where `NaN` comes
 * from. ⚠ Indexed, unlike a line style's elements: a family has no identity
 * beyond its position in the pattern, and inventing one would be an id in the
 * stored file that `.pat` has no room for on the way back out.
 */
export function editFamily(
  list: readonly HatchPatternSet[],
  setId: string,
  patternId: string,
  index: number,
  patch: Partial<HatchFamily>,
): HatchPatternSet[] {
  return mapPattern(list, setId, patternId, (p) => ({
    ...p,
    families: p.families.map((f, i) => (i === index ? (normalizeFamily({ ...f, ...patch }) ?? f) : f)),
  }));
}

/* ── the preview projection ────────────────────────────────────────────────── */

export interface PatternSegments {
  lines: [number, number, number, number][];
  /** ⚠ True when {@link MAX_PREVIEW_SEGMENTS} stopped the walk. The panel says
   *  so rather than showing a clipped pattern as if it were the whole one. */
  truncated: boolean;
}

/**
 * The segments this pattern draws inside a `size × size` box.
 *
 * ## ⚠⚠ ONE PROJECTION, FOR THE SAME REASON `hatch.ts` HAS ONE GEOMETRY
 *
 * The panel's preview reads this. When §796's application clause is built, the
 * canvas painter and the PDF tiling-pattern writer read this too. `hatch.ts`
 * records what the alternative costs — *"the export was wired for all three and
 * the canvas for `rectangle` alone, so a hatched ellipse or polygon exported
 * patterned and rendered solid"*, with the warning against exactly that already
 * written in the same file.
 *
 * ⚠ y is mathematical (up), matching `hatchGeometry`'s unit cell; the caller
 * flips for the canvas. Only the mapping differs; the numbers do not.
 *
 * ⚠⚠ **Every loop here is bounded, and that is load-bearing rather than
 * defensive dressing.** These numbers come from somebody else's file. An
 * unbounded walk over a spacing of 1e-9 is a hung tab, and a hung tab is how a
 * malformed import reads as "the app is broken" instead of "that file was
 * refused".
 */
export function patternSegments(pattern: CustomHatchPattern, size: number, cap = MAX_PREVIEW_SEGMENTS): PatternSegments {
  const S = Number.isFinite(size) && size > 0 ? size : 0;
  return patternSegmentsIn(pattern, { x0: 0, y0: 0, x1: S, y1: S }, 1, cap);
}

/** An axis-aligned box in the pattern's own (y-up) space. */
export interface SegmentBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The segments this pattern draws inside `box`, at `scale` — what a hatched MARKUP needs.
 *
 * ⚠⚠ The preview ({@link patternSegments}) is this with a square at the origin and scale 1,
 * so the panel, the canvas and the PDF read ONE walk (§796's application clause, 2026-10-02).
 * ⚠ `scale` multiplies every length the pattern states — origin, along/across and dash —
 * which is what `hatchScale` means for a built-in hatch's cell.
 * ⚠ The pattern is anchored to the PAGE origin, not the box: two adjacent hatched areas
 * line up across their shared edge, and a dragged markup does not make its pattern crawl.
 */
export function patternSegmentsIn(pattern: CustomHatchPattern, box: SegmentBox, scale = 1, cap = MAX_PREVIEW_SEGMENTS): PatternSegments {
  const lines: [number, number, number, number][] = [];
  let truncated = false;
  const k = Number.isFinite(scale) && scale > 0 ? scale : 0;
  const ok = [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite) && box.x1 > box.x0 && box.y1 > box.y0;
  if (!ok || k === 0) return { lines, truncated };

  for (const raw of pattern.families) {
    const f: HatchFamily = {
      angle: raw.angle,
      origin: [raw.origin[0] * k, raw.origin[1] * k],
      delta: [raw.delta[0] * k, raw.delta[1] * k],
      dash: raw.dash.map((d) => d * k),
    };
    if (truncated) break;
    const th = (f.angle * Math.PI) / 180;
    const ux = Math.cos(th);
    const uy = Math.sin(th);
    // The family's normal. Parallel lines sit at multiples of `across` along it.
    const nx = -uy;
    const ny = ux;
    const across = f.delta[1];
    if (Math.abs(across) < MIN_SPACING) continue;

    // How far along the normal the box reaches, measured from the origin.
    let lo = Infinity;
    let hi = -Infinity;
    for (const [cx, cy] of [
      [box.x0, box.y0],
      [box.x1, box.y0],
      [box.x0, box.y1],
      [box.x1, box.y1],
    ] as const) {
      const d = (cx - f.origin[0]) * nx + (cy - f.origin[1]) * ny;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    const kA = lo / across;
    const kB = hi / across;
    const k0 = Math.floor(Math.min(kA, kB));
    const k1 = Math.ceil(Math.max(kA, kB));
    // ⚠ The line COUNT is bounded before the loop runs, not inside it: a
    // spacing of 1e-9 makes `k1 - k0` astronomical and the body would never be
    // reached often enough to notice.
    if (k1 - k0 > cap) {
      truncated = true;
      break;
    }

    const cycle = f.dash.reduce((a, b) => a + Math.abs(b), 0);

    for (let k = k0; k <= k1; k++) {
      if (lines.length >= cap) {
        truncated = true;
        break;
      }
      const bx = f.origin[0] + k * across * nx + k * f.delta[0] * ux;
      const by = f.origin[1] + k * across * ny + k * f.delta[0] * uy;
      const span = clipToBox(bx, by, ux, uy, box);
      if (!span) continue;
      const [t0, t1] = span;

      if (f.dash.length === 0 || cycle <= 0) {
        lines.push([bx + ux * t0, by + uy * t0, bx + ux * t1, by + uy * t1]);
        continue;
      }

      // Walk the dash pattern from the cycle boundary at or before `t0`, so two
      // parallel lines of the same family stay in phase with each other.
      let t = Math.floor(t0 / cycle) * cycle;
      let guard = 0;
      while (t < t1) {
        if (++guard > cap) {
          truncated = true;
          break;
        }
        for (const d of f.dash) {
          const len = Math.abs(d);
          // ⚠ A `.pat` DOT is a zero-length pen-down. Given a real length here
          // so it is visible at all; zero would emit a segment nothing draws.
          const draw = d >= 0;
          const a = t;
          const b = t + (len === 0 ? Math.min(0.2, cycle / 8) : len);
          if (draw) {
            const s0 = Math.max(a, t0);
            const s1 = Math.min(b, t1);
            if (s1 > s0) {
              if (lines.length >= cap) {
                truncated = true;
                break;
              }
              lines.push([bx + ux * s0, by + uy * s0, bx + ux * s1, by + uy * s1]);
            }
          }
          t = b;
          if (t >= t1) break;
        }
        if (truncated) break;
      }
      if (truncated) break;
    }
  }
  return { lines, truncated };
}

/**
 * Where the infinite line `p + t·u` enters and leaves `box`, or
 * `null` if it misses.
 *
 * ⚠ The slab method, with the axis-parallel case handled by testing the
 * coordinate rather than dividing by a direction component of zero — a `0/0`
 * there yields `NaN`, every comparison against it is false, and the line
 * silently disappears from the pattern instead of being drawn.
 */
function clipToBox(px: number, py: number, ux: number, uy: number, box: SegmentBox): [number, number] | null {
  let t0 = -Infinity;
  let t1 = Infinity;
  for (const [p, u, lo, hi] of [
    [px, ux, box.x0, box.x1],
    [py, uy, box.y0, box.y1],
  ] as const) {
    if (Math.abs(u) < 1e-12) {
      if (p < lo || p > hi) return null;
      continue;
    }
    const a = (lo - p) / u;
    const b = (hi - p) / u;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  return t1 > t0 ? [t0, t1] : null;
}

/**
 * The most segments ONE markup's custom hatch may draw. Past it the hatch is not drawn at
 * all, on screen or in a PDF — see {@link customHatchSegments}.
 */
export const MAX_MARKUP_HATCH_SEGMENTS = 50_000;

/**
 * A markup's custom hatch, validated, or null.
 *
 * ⚠ The ONE reader of `customHatch`: it re-runs {@link normalizePattern}, because the field
 * arrives from files, Huddles and paste. A pattern that fails is IGNORED — the markup then
 * draws its built-in `hatch`, or a flat fill — never a repaired guess.
 * ⚠ Like a built-in hatch it rides on the fill: a hollow markup has nothing to hatch.
 */
export function customHatchOf(m: { customHatch?: unknown; fillColor?: string | null }): CustomHatchPattern | null {
  if (!m.fillColor || m.customHatch === undefined) return null;
  return normalizePattern(m.customHatch);
}

/**
 * The segments a markup's custom hatch draws over `box`, or null when it draws none.
 *
 * ⚠⚠ **ALL OR NOTHING.** A walk stopped by the cap would hatch part of the shape and leave
 * the rest flat — a drawing that looks finished and is wrong. So a truncated walk returns
 * null and the markup shows its fill alone. ⚠ The same answer on screen and in the PDF,
 * because both call this.
 */
export function customHatchSegments(pattern: CustomHatchPattern, box: SegmentBox, scale = 1): [number, number, number, number][] | null {
  const r = patternSegmentsIn(pattern, box, scale, MAX_MARKUP_HATCH_SEGMENTS);
  return r.truncated ? null : r.lines;
}

/**
 * The same pattern, drawn in a space shifted by `(dx, dy)` from the page.
 *
 * ⚠⚠ For an annotation APPEARANCE, which is drawn in its own local space (origin at the
 * annotation's corner) and placed on the page by its `/Rect`. Walked there unshifted, the
 * pattern anchored to the APPEARANCE's origin — measured 2026-10-02: lines at page x 64, 84,
 * 104… in the default save, against 60, 80, 100… on screen and in a flattened export. Moving
 * each family's origin by the shift puts the lines back on the PAGE's grid.
 * ⚠ In pattern units: the walk multiplies the origin by `scale`, so the shift is divided by it.
 */
export function shiftPatternOrigin(pattern: CustomHatchPattern, dx: number, dy: number, scale = 1): CustomHatchPattern {
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return { ...pattern, families: pattern.families.map((f) => ({ ...f, origin: [f.origin[0] + dx / k, f.origin[1] + dy / k] as [number, number] })) };
}

/** The smallest line spacing a pattern has, in its own units — for a renderer to skip mush. */
export const finestSpacing = (pattern: CustomHatchPattern): number =>
  Math.min(...pattern.families.map((f) => Math.abs(f.delta[1])));

/** Every pattern in every set, flattened — what the Hatch list offers. */
export const allCustomHatchPatterns = (sets: readonly HatchPatternSet[]): CustomHatchPattern[] =>
  sets.flatMap((s) => s.patterns);
