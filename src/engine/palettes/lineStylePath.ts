import { normalizeStyle, type CustomLineStyle } from "./lineStyleSets";
import { lengthDimPoints, markupCenter, markupRotation, polyChain, rotatePoint, type Markup, type PolyMarkup } from "../scene/markup";

/**
 * **§725's application clause — a custom LINE STYLE drawn along a markup's outline.**
 *
 * > *"After a new line style is created, it will appear in the Style lists in the linestyles
 * > menu."*
 *
 * A style is up to eight elements (`lineStyleSets.ts`): stroked runs at a perpendicular
 * offset, each with its own dash and width; a string repeated along the run; a small polyline
 * repeated along the run. This module turns ONE style and ONE path into what both renderers
 * draw — `lineStylePreview`'s rule, *"one projection, so a preview cannot disagree with a
 * renderer"*, carried from the panel's straight run to a real outline.
 *
 * ## ⚠⚠ The decisions, each stated where it is made
 *
 * - **A SNAPSHOT on the markup** (`customLine`), the owner's decision that a style is copied into each markup
 *   (2026-10-02), read only through {@link customLineOf}, which re-validates it.
 * - **It scales with the markup's Line Width.** Every length in a style (offsets, widths,
 *   dashes, text size, intervals, symbol coordinates) is as designed at a line width of 1 pt
 *   and multiplied by the markup's width — so the Line Width control keeps doing something.
 * - **All or nothing.** A style that would place more than {@link MAX_STYLE_MARKS} marks on
 *   one outline returns null, and the markup draws its ORDINARY stroke instead — never a run
 *   whose symbols stop half way along.
 * - Page space, y up. A mark's `angle` is the direction of travel, counter-clockwise from +x.
 */

export interface Pt {
  x: number;
  y: number;
}

/** One stroked run: the outline offset to one side, with its own dash and width. */
export interface StyledStroke {
  points: Pt[];
  closed: boolean;
  /** On/off lengths, already scaled. Empty = solid. */
  dash: number[];
  width: number;
}

/** One repeated mark, placed and turned to the outline. */
export type StyledMark =
  | { kind: "text"; x: number; y: number; angle: number; text: string; size: number }
  | { kind: "vector"; points: Pt[]; closed: boolean };

export interface StyledLine {
  strokes: StyledStroke[];
  marks: StyledMark[];
}

/** The most marks one outline may carry before the custom style is not drawn at all. */
export const MAX_STYLE_MARKS = 4000;

/** A markup's custom line style, validated, or null. ⚠ Its ONE reader. */
export function customLineOf(m: { customLine?: unknown }): CustomLineStyle | null {
  if (m.customLine === undefined) return null;
  return normalizeStyle(m.customLine);
}

/** The outline offset by `d` to the LEFT of travel, with mitred corners (limit 4·|d|). */
export function offsetPolyline(path: readonly Pt[], closed: boolean, d: number): Pt[] {
  const n = path.length;
  if (n < 2 || d === 0) return path.map((p) => ({ x: p.x, y: p.y }));
  const normalOf = (a: Pt, b: Pt): Pt | null => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = Math.hypot(dx, dy);
    return L > 1e-9 ? { x: -dy / L, y: dx / L } : null;
  };
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? path[i - 1] : closed ? path[n - 1] : null;
    const next = i < n - 1 ? path[i + 1] : closed ? path[0] : null;
    const nIn = prev ? normalOf(prev, path[i]) : null;
    const nOut = next ? normalOf(path[i], next) : null;
    let nx: number;
    let ny: number;
    let scale = 1;
    if (nIn && nOut) {
      nx = nIn.x + nOut.x;
      ny = nIn.y + nOut.y;
      const L = Math.hypot(nx, ny);
      if (L < 1e-9) {
        // A 180° turn: no mitre exists; the incoming normal is the honest choice.
        nx = nIn.x;
        ny = nIn.y;
      } else {
        nx /= L;
        ny /= L;
        const cos = nx * nIn.x + ny * nIn.y;
        // ⚠ Mitre limit: a sharp corner's mitre runs off to infinity; capped at 4×.
        scale = Math.min(4, 1 / Math.max(cos, 0.25));
      }
    } else {
      const only = nIn ?? nOut;
      if (!only) {
        out.push({ x: path[i].x, y: path[i].y });
        continue;
      }
      nx = only.x;
      ny = only.y;
    }
    out.push({ x: path[i].x + nx * d * scale, y: path[i].y + ny * d * scale });
  }
  return out;
}

/**
 * What `style` draws along `path`, at `scale` (the markup's line width), or null when the
 * style places too many marks to draw honestly — see the module note.
 */
export function styledLine(style: CustomLineStyle, path: readonly Pt[], closed: boolean, scale: number): StyledLine | null {
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  if (path.length < 2) return { strokes: [], marks: [] };

  /* The run, as segments with cumulative length — closed outlines include the closing edge. */
  const pts = closed ? [...path, path[0]] : [...path];
  const segs: { a: Pt; b: Pt; len: number; start: number }[] = [];
  let total = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    if (len <= 1e-9) continue;
    segs.push({ a: pts[i], b: pts[i + 1], len, start: total });
    total += len;
  }
  if (!segs.length) return { strokes: [], marks: [] };

  /** Position and direction `at` points along the run. */
  const along = (at: number): { p: Pt; ux: number; uy: number } => {
    let s = segs[segs.length - 1];
    for (const c of segs) {
      if (at <= c.start + c.len) {
        s = c;
        break;
      }
    }
    const t = Math.min(1, Math.max(0, (at - s.start) / s.len));
    const ux = (s.b.x - s.a.x) / s.len;
    const uy = (s.b.y - s.a.y) / s.len;
    return { p: { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t }, ux, uy };
  };

  const strokes: StyledStroke[] = [];
  const marks: StyledMark[] = [];
  for (const e of style.elements) {
    if (e.kind === "line") {
      strokes.push({ points: offsetPolyline(path, closed, e.offset * k), closed, dash: e.dash.map((v) => v * k), width: e.width * k });
      continue;
    }
    const interval = e.interval * k;
    if (!(interval > 0)) continue;
    // ⚠ Counted BEFORE placing: a tiny interval on a long outline is a hung tab, not a style.
    if (marks.length + Math.ceil(total / interval) > MAX_STYLE_MARKS) return null;
    for (let at = interval / 2; at < total; at += interval) {
      const { p, ux, uy } = along(at);
      const nx = -uy;
      const ny = ux;
      const ox = p.x + nx * e.offset * k;
      const oy = p.y + ny * e.offset * k;
      if (e.kind === "text") {
        marks.push({ kind: "text", x: ox, y: oy, angle: Math.atan2(uy, ux), text: e.text, size: e.size * k });
      } else {
        // The symbol's local frame: x along the run, y across it (left of travel).
        marks.push({
          kind: "vector",
          closed: e.closed,
          points: e.points.map(([lx, ly]) => ({ x: ox + (ux * lx - uy * ly) * k, y: oy + (uy * lx + ux * ly) * k })),
        });
      }
    }
  }
  return { strokes, marks };
}

/**
 * The markup types a custom line style is drawn on: pure geometry, arrows, and linear/area
 * measurements (`line`, `polyline`, `polygon`, `rectangle`, `ellipse`, `arrow`, `length`,
 * `polylength`, `area`, `lengthdim`).
 */
export const LINE_STYLABLE: ReadonlySet<string> = new Set([
  "line",
  "polyline",
  "polygon",
  "rectangle",
  "ellipse",
  "arrow",
  "length",
  "polylength",
  "area",
  "lengthdim",
]);
/** The pure geometric types drawn via the top-level short-circuit in the renderers. */
export const DIRECT_LINE_STYLABLE: ReadonlySet<string> = new Set([
  "line",
  "polyline",
  "polygon",
  "rectangle",
  "ellipse",
]);
/** Of the stylable types, the ones with an inside fill: drawn first with their outline OFF, then styled. */
export const STYLABLE_CLOSED: ReadonlySet<string> = new Set(["polygon", "rectangle", "ellipse", "area"]);

/** Map UI tool aliases (`multilength`, `perimeter`, `dimension`, `measure`) to markup types. */
export function normalizeLineStylableType(type: string): string {
  if (type === "multilength" || type === "perimeter") return "polylength";
  if (type === "dimension") return "lengthdim";
  if (type === "measure") return "length";
  return type;
}

/** Shorten the last segment's tip by `dist` along its incoming direction (for arrowheads). */
export function shortenTip(pts: readonly Pt[], dist: number): Pt[] {
  const out = pts.map((p) => ({ x: p.x, y: p.y }));
  if (out.length < 2 || !(dist > 0)) return out;
  const tip = out[out.length - 1];
  const prev = out[out.length - 2];
  const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
  out[out.length - 1] = { x: tip.x - Math.cos(ang) * dist, y: tip.y - Math.sin(ang) * dist };
  return out;
}

/**
 * The outline a markup DRAWS, in page space (y up), with its display rotation applied — or
 * null for a type a custom style is not drawn on.
 * ⚠ The drawn chain (`polyChain`), not the control vertices: after §722 an arc vertex is a
 * curve, and a style walking the raw points would cut its corners.
 */
export function markupOutline(m: Markup): { points: Pt[]; closed: boolean } | null {
  let pts: Pt[];
  let closed: boolean;
  switch (m.type) {
    case "line":
    case "length":
      pts = [{ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 }];
      closed = false;
      break;
    case "arrow":
      pts = [{ x: m.x1, y: m.y1 }, ...(m.waypoints ?? []), { x: m.x2, y: m.y2 }];
      closed = false;
      break;
    case "polyline":
    case "polygon":
      pts = polyChain(m as PolyMarkup).map((p) => ({ x: p.x, y: p.y }));
      closed = m.type === "polygon";
      break;
    case "polylength":
      pts = m.points.map((p) => ({ x: p.x, y: p.y }));
      closed = !!m.closed && pts.length > 2;
      break;
    case "area":
      pts = m.points.map((p) => ({ x: p.x, y: p.y }));
      closed = true;
      break;
    case "lengthdim": {
      const g = lengthDimPoints(m);
      pts = [g.ap, g.bp];
      closed = false;
      break;
    }
    case "rectangle":
      pts = [{ x: m.x, y: m.y }, { x: m.x + m.width, y: m.y }, { x: m.x + m.width, y: m.y + m.height }, { x: m.x, y: m.y + m.height }];
      closed = true;
      break;
    case "ellipse": {
      // ⚠ 96 samples: the chord error on a 300 pt ellipse is under 0.05 pt, below any line width.
      const N = 96;
      pts = [];
      for (let i = 0; i < N; i++) {
        const t = (i / N) * Math.PI * 2;
        pts.push({ x: m.cx + Math.abs(m.rx) * Math.cos(t), y: m.cy + Math.abs(m.ry) * Math.sin(t) });
      }
      closed = true;
      break;
    }
    default:
      return null;
  }
  // The renderers rotate about `markupCenter` — the ellipse by its own `angle` — so the
  // outline does the same, once, here.
  const rot = markupRotation(m);
  if (rot) {
    const c = m.type === "ellipse" ? { x: m.cx, y: m.cy } : markupCenter(m);
    pts = pts.map((p) => rotatePoint(p, c, rot));
  }
  return { points: pts, closed };
}

/**
 * Everything a renderer needs to draw `m` with its custom style, or null when it draws as it
 * always did (no style, a style that fails validation, a type the style is not drawn on, or a
 * style past the mark cap).
 */
export function styledOutline(m: Markup): StyledLine | null {
  if (!LINE_STYLABLE.has(m.type)) return null;
  const style = customLineOf(m as { customLine?: unknown });
  if (!style) return null;
  const outline = markupOutline(m);
  if (!outline) return null;
  return styledLine(style, outline.points, outline.closed, m.strokeWidth > 0 ? m.strokeWidth : 1);
}

/**
 * How far a markup's custom style reaches from its outline, in points — for anything that
 * sizes a box around the markup (an annotation appearance's `/BBox` above all).
 * ⚠⚠ Measured 2026-10-02: a LINE markup's appearance box is its segment plus a stroke-width
 * pad, so rails 3 pt out and ties 4 pt out were CLIPPED in the default save while the screen
 * and a flattened export drew them. ⚠ Generous on text (its width is estimated, not measured):
 * a box too big costs nothing visible; a box too small cuts the drawing.
 */
export function styleReach(m: { customLine?: unknown; strokeWidth: number; type: string }): number {
  if (!LINE_STYLABLE.has(m.type)) return 0;
  const st = customLineOf(m);
  if (!st) return 0;
  const k = m.strokeWidth > 0 ? m.strokeWidth : 1;
  let r = 0;
  for (const e of st.elements) {
    if (e.kind === "line") r = Math.max(r, Math.abs(e.offset) + e.width / 2);
    else if (e.kind === "text") r = Math.max(r, Math.abs(e.offset) + e.size, (e.size * 0.6 * e.text.length) / 2);
    else for (const [x, y] of e.points) r = Math.max(r, Math.abs(e.offset + y), Math.abs(x));
  }
  return r * k;
}
