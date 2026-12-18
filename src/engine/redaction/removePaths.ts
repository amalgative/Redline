/**
 * Removing the vector ink under a redaction mark — §179 brick 5.
 *
 * ⚠⚠ **DROPPING A PATH BECAUSE IT CROSSES A MARK IS NOT ACCEPTABLE HERE, AND
 * THAT IS A SHARPER CONSTRAINT THAN IT WAS FOR TEXT.** A sheet border, a
 * dimension line, a wall — these run the width of a drawing, and a mark
 * anywhere along one would delete the whole thing. `docs/REDACTION_APPLY.md`
 * offers "clipping or dropping"; dropping alone would produce a redaction that
 * visibly destroys the drawing it was meant to censor one corner of.
 *
 * So a stroked segment is **clipped**: the part under a mark is removed from the
 * bytes and the parts outside it are re-emitted exactly where they were. This is
 * the path analogue of splitting a partially covered `Tj`.
 *
 * ⚠⚠ **AND CLIPPING IS NOT THE SAME AS A PDF CLIPPING PATH (`W n`).** A `W n`
 * that excludes the mark would make the ink invisible while leaving every
 * coordinate in the file — the vector equivalent of drawing a black box, which
 * is exactly what this feature exists not to do. **The geometry has to leave the
 * byte stream.** Nothing here emits a clip; it rewrites the path.
 *
 * ## What is clipped, what is dropped, and why
 *
 * | case | treatment | why |
 * |---|---|---|
 * | stroked straight segments (`m` `l` `h` `re`) | **clipped exactly** | tractable, and preserves the drawing |
 * | stroked cubic Bézier curves (`c` `v` `y`) | **subdivided & clipped** | De Casteljau flattening detects bulges into marks and clips only covered spans |
 * | pure-fill axis-aligned rectangles (`re f`/`F`/`f*`) | **clipped by rect difference** | partially covered fills split into exterior `re` strips; wholly covered drop |
 * | non-rect or rotated filled subpaths meeting a mark | **dropped whole** | removing part of an arbitrary filled polygon/curve changes the filled shape |
 * | a path used as a CLIP (`W`/`W*`) | **untouched** | it paints nothing, and altering it changes what every later operation is clipped to |
 * | untouched sibling subpaths in a mixed path | **verbatim tokens** | original curve/line operators and formatting stay intact |
 * | anything not meeting a mark | **byte-identical** | rule 3 |
 *
 * ⚠ Every drop is COUNTED and returned, because over-covering is safe but not
 * free: a caller that has just deleted a title block should be able to say so.
 *
 * Reference: PDF 32000-1:2008 §8.5 (path construction and painting) and §8.4.4
 * (clipping). ⚠ Cited, not quoted — it is not a file in this repo.
 */
import { emit, type Operation, type Token } from "./contentTokens.ts";
import { multiply, IDENTITY, type Matrix } from "./textWalker.ts";
import { applyMatrix as apply, formatNumber as num, insideInterval, invertMatrix as invert, polygonContains, subtractSpan as subtract } from "./geometry.ts";
import type { Rect } from "./removeText.ts";

export type PathRemovalResult =
  | {
      ok: true;
      bytes: Uint8Array;
      /** Straight segments that lost some or all of their length to a mark. */
      segmentsClipped: number;
      /**
       * ⚠ Subpaths removed ENTIRELY because they could not be clipped — a curve
       * or a fill. Over-covering, and the caller should be able to report it.
       */
      subpathsDropped: number;
    }
  | { ok: false; reason: string };

/** Painting operators, and whether each one FILLS. §8.5.3. */
const PAINT: Record<string, { fills: boolean; paints: boolean }> = {
  S: { fills: false, paints: true },
  s: { fills: false, paints: true },
  f: { fills: true, paints: true },
  F: { fills: true, paints: true },
  "f*": { fills: true, paints: true },
  B: { fills: true, paints: true },
  "B*": { fills: true, paints: true },
  b: { fills: true, paints: true },
  "b*": { fills: true, paints: true },
  /* ⚠ `n` paints NOTHING. It exists to end a path that was only ever a clip. */
  n: { fills: false, paints: false },
};

const CONSTRUCT = new Set(["m", "l", "c", "v", "y", "re", "h"]);

type Segment =
  | { kind: "line"; from: [number, number]; to: [number, number] }
  | { kind: "cubic"; p0: [number, number]; p1: [number, number]; p2: [number, number]; p3: [number, number] };

/** One subpath, as points/segments in the space its own numbers are written in. */
interface Subpath {
  points: [number, number][];
  segments: Segment[];
  rawOps: Operation[];
  rect?: { x: number; y: number; w: number; h: number };
  closed: boolean;
  hasCurve: boolean;
}

const numOf = (t: Token | undefined): number => (t && t.kind === "number" ? (t.value as number) : 0);

/** Read the construction operations into subpaths. `null` if unreadable. */
function buildSubpaths(ops: readonly Operation[]): Subpath[] | null {
  const subs: Subpath[] = [];
  let cur: Subpath | undefined;
  let at: [number, number] = [0, 0];
  for (const o of ops) {
    const a = o.operands;
    switch (o.op) {
      case "m":
        if (a.length < 2) return null;
        at = [numOf(a[0]), numOf(a[1])];
        cur = { points: [at], segments: [], rawOps: [o], closed: false, hasCurve: false };
        subs.push(cur);
        break;
      case "l": {
        if (!cur || a.length < 2) return null;
        const to: [number, number] = [numOf(a[0]), numOf(a[1])];
        cur.segments.push({ kind: "line", from: at, to });
        cur.points.push(to);
        cur.rawOps.push(o);
        at = to;
        break;
      }
      case "c": {
        if (!cur || a.length < 6) return null;
        const p1: [number, number] = [numOf(a[0]), numOf(a[1])];
        const p2: [number, number] = [numOf(a[2]), numOf(a[3])];
        const p3: [number, number] = [numOf(a[4]), numOf(a[5])];
        cur.segments.push({ kind: "cubic", p0: at, p1, p2, p3 });
        cur.points.push(p3);
        cur.rawOps.push(o);
        cur.hasCurve = true;
        at = p3;
        break;
      }
      case "v": {
        if (!cur || a.length < 4) return null;
        const p2: [number, number] = [numOf(a[0]), numOf(a[1])];
        const p3: [number, number] = [numOf(a[2]), numOf(a[3])];
        cur.segments.push({ kind: "cubic", p0: at, p1: at, p2, p3 });
        cur.points.push(p3);
        cur.rawOps.push(o);
        cur.hasCurve = true;
        at = p3;
        break;
      }
      case "y": {
        if (!cur || a.length < 4) return null;
        const p1: [number, number] = [numOf(a[0]), numOf(a[1])];
        const p3: [number, number] = [numOf(a[2]), numOf(a[3])];
        cur.segments.push({ kind: "cubic", p0: at, p1, p2: p3, p3 });
        cur.points.push(p3);
        cur.rawOps.push(o);
        cur.hasCurve = true;
        at = p3;
        break;
      }
      case "re": {
        if (a.length < 4) return null;
        const [x, y, w, h] = [numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3])];
        const p0: [number, number] = [x, y];
        const p1: [number, number] = [x + w, y];
        const p2: [number, number] = [x + w, y + h];
        const p3: [number, number] = [x, y + h];
        subs.push({
          points: [p0, p1, p2, p3],
          segments: [
            { kind: "line", from: p0, to: p1 },
            { kind: "line", from: p1, to: p2 },
            { kind: "line", from: p2, to: p3 },
            { kind: "line", from: p3, to: p0 },
          ],
          rawOps: [o],
          rect: { x, y, w, h },
          closed: true,
          hasCurve: false,
        });
        cur = undefined;
        at = [x, y];
        break;
      }
      case "h":
        if (cur) {
          cur.closed = true;
          cur.rawOps.push(o);
          const start = cur.points[0];
          if (start && (Math.abs(at[0] - start[0]) > 1e-12 || Math.abs(at[1] - start[1]) > 1e-12)) {
            cur.segments.push({ kind: "line", from: at, to: start });
            at = start;
          }
        }
        break;
      default:
        return null;
    }
  }
  return subs;
}

const CUBIC_FLATNESS_PT = 0.5;
const CUBIC_MAX_DEPTH = 6;

/** Max perpendicular distance (or chord-relative spread) of control points in page space. */
function cubicDeviation(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
): number {
  const dx = p3[0] - p0[0];
  const dy = p3[1] - p0[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    return Math.max(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), Math.hypot(p2[0] - p0[0], p2[1] - p0[1]));
  }
  const d1 = Math.abs((p1[0] - p0[0]) * dy - (p1[1] - p0[1]) * dx) / len;
  const d2 = Math.abs((p2[0] - p0[0]) * dy - (p2[1] - p0[1]) * dx) / len;
  return Math.max(d1, d2);
}

/** Adaptive De Casteljau flattening of a page-space cubic Bézier into polyline segments. */
function flattenCubicPage(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  depth = 0,
  out: [[number, number], [number, number]][] = [],
): [[number, number], [number, number]][] {
  if (depth >= CUBIC_MAX_DEPTH || cubicDeviation(p0, p1, p2, p3) <= CUBIC_FLATNESS_PT) {
    out.push([p0, p3]);
    return out;
  }
  const m01: [number, number] = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  const m12: [number, number] = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
  const m23: [number, number] = [(p2[0] + p3[0]) / 2, (p2[1] + p3[1]) / 2];
  const q01: [number, number] = [(m01[0] + m12[0]) / 2, (m01[1] + m12[1]) / 2];
  const q12: [number, number] = [(m12[0] + m23[0]) / 2, (m12[1] + m23[1]) / 2];
  const mid: [number, number] = [(q01[0] + q12[0]) / 2, (q01[1] + q12[1]) / 2];
  flattenCubicPage(p0, m01, q01, mid, depth + 1, out);
  flattenCubicPage(mid, q12, m23, p3, depth + 1, out);
  return out;
}

/** Flatten a subpath's edges into PAGE space (expanding cubic Béziers accurately). */
function subpathPageEdges(sub: Subpath, ctm: Matrix): [[number, number], [number, number]][] {
  const edges: [[number, number], [number, number]][] = [];
  for (const seg of sub.segments) {
    if (seg.kind === "line") {
      edges.push([apply(ctm, seg.from[0], seg.from[1]), apply(ctm, seg.to[0], seg.to[1])]);
    } else {
      flattenCubicPage(
        apply(ctm, seg.p0[0], seg.p0[1]),
        apply(ctm, seg.p1[0], seg.p1[1]),
        apply(ctm, seg.p2[0], seg.p2[1]),
        apply(ctm, seg.p3[0], seg.p3[1]),
        0,
        edges,
      );
    }
  }
  return edges;
}

/**
 * Does any part of this subpath meet a mark? Tested in PAGE space.
 *
 * ⚠ `fills` changes the QUESTION, not just the treatment. A stroke puts ink
 * only on its outline, so crossing an edge is the whole test. A fill puts ink
 * over its interior, so a mark that sits wholly inside it is covering ink even
 * though it touches no edge.
 */
function meetsMark(sub: Subpath, ctm: Matrix, rects: readonly Rect[], fills: boolean): boolean {
  const edges = subpathPageEdges(sub, ctm);
  if (fills && !sub.closed && edges.length >= 2) {
    edges.push([edges[edges.length - 1]![1], edges[0]![0]]);
  }
  for (const [a, b] of edges) {
    for (const r of rects) if (insideInterval(a[0], a[1], b[0], b[1], r)) return true;
  }
  /* ⚠ A single `m` with no segment still marks a point; a subpath entirely
     inside a mark is caught by the edge test above, so this is the degenerate
     one-point case only. */
  if (edges.length === 0 && sub.points.length === 1) {
    const [x, y] = apply(ctm, sub.points[0]![0], sub.points[0]![1]);
    for (const r of rects) if (x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1) return true;
  }
  /* A mark entirely within a filled shape — see `polygonContains`. */
  if (fills && edges.length >= 3) {
    const poly = edges.map(([a]) => a);
    for (const r of rects) {
      for (const [cx, cy] of [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1], [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2]] as const) {
        if (polygonContains(poly, cx, cy)) return true;
      }
    }
  }
  return false;
}

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

function clipPageEdge(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  inv: Matrix,
  rects: readonly Rect[],
  penRef: { pen: [number, number] | null },
  out: number[],
): { ok: boolean; clipped: boolean } {
  let spans: [number, number][] = [[0, 1]];
  for (const r of rects) {
    const hit = insideInterval(ax, ay, bx, by, r);
    if (hit) spans = subtract(spans, hit[0], hit[1]);
  }
  const clipped = spans.length !== 1 || spans[0]![0] !== 0 || spans[0]![1] !== 1;
  for (const [s, e] of spans) {
    /* Interpolate in PAGE space, then bring the endpoints back down so the
       numbers written mean what they did before the CTM. */
    const p0 = apply(inv, ax + (bx - ax) * s, ay + (by - ay) * s);
    const p1 = apply(inv, ax + (bx - ax) * e, ay + (by - ay) * e);
    const n0 = [num(p0[0]), num(p0[1])];
    const n1 = [num(p1[0]), num(p1[1])];
    if (n0.includes(null) || n1.includes(null)) return { ok: false, clipped };
    /* ⚠ Only start a new subpath when the pen is not already there — an
       unnecessary `m` is harmless but this keeps the output readable and
       small, which matters when a page has thousands of segments. */
    const needMove =
      !penRef.pen ||
      Math.abs(penRef.pen[0] - p0[0]) > 1e-9 ||
      Math.abs(penRef.pen[1] - p0[1]) > 1e-9;
    if (needMove) out.push(...ascii(`${n0[0]} ${n0[1]} m\n`));
    out.push(...ascii(`${n1[0]} ${n1[1]} l\n`));
    penRef.pen = p1;
  }
  return { ok: true, clipped };
}

/**
 * Re-emit a stroked subpath (lines and/or cubic Béziers) with the parts under
 * a mark removed.
 *
 * Returns the bytes, and how many segments lost length. `null` if a coordinate
 * could not be written safely.
 */
function clipStroked(
  sub: Subpath,
  ctm: Matrix,
  inv: Matrix,
  rects: readonly Rect[],
): { bytes: number[]; clipped: number } | null {
  const out: number[] = [];
  let clipped = 0;
  const penRef: { pen: [number, number] | null } = { pen: null };

  for (const seg of sub.segments) {
    if (seg.kind === "line") {
      const [ax, ay] = apply(ctm, seg.from[0], seg.from[1]);
      const [bx, by] = apply(ctm, seg.to[0], seg.to[1]);
      const res = clipPageEdge(ax, ay, bx, by, inv, rects, penRef, out);
      if (!res.ok) return null;
      if (res.clipped) clipped++;
      continue;
    }

    const q0 = apply(ctm, seg.p0[0], seg.p0[1]);
    const q1 = apply(ctm, seg.p1[0], seg.p1[1]);
    const q2 = apply(ctm, seg.p2[0], seg.p2[1]);
    const q3 = apply(ctm, seg.p3[0], seg.p3[1]);
    const edges = flattenCubicPage(q0, q1, q2, q3);
    const hitsAny = edges.some(([ea, eb]) => rects.some((r) => insideInterval(ea[0], ea[1], eb[0], eb[1], r) !== null));

    if (!hitsAny) {
      const n0 = [num(seg.p0[0]), num(seg.p0[1])];
      const n1 = [num(seg.p1[0]), num(seg.p1[1])];
      const n2 = [num(seg.p2[0]), num(seg.p2[1])];
      const n3 = [num(seg.p3[0]), num(seg.p3[1])];
      if (n0.includes(null) || n1.includes(null) || n2.includes(null) || n3.includes(null)) return null;
      const needMove =
        !penRef.pen ||
        Math.abs(penRef.pen[0] - seg.p0[0]) > 1e-9 ||
        Math.abs(penRef.pen[1] - seg.p0[1]) > 1e-9;
      if (needMove) out.push(...ascii(`${n0[0]} ${n0[1]} m\n`));
      out.push(...ascii(`${n1[0]} ${n1[1]} ${n2[0]} ${n2[1]} ${n3[0]} ${n3[1]} c\n`));
      penRef.pen = seg.p3;
      continue;
    }

    let curveClipped = false;
    for (const [ea, eb] of edges) {
      const res = clipPageEdge(ea[0], ea[1], eb[0], eb[1], inv, rects, penRef, out);
      if (!res.ok) return null;
      if (res.clipped) curveClipped = true;
    }
    if (curveClipped) clipped++;
  }
  return { bytes: out, clipped };
}

const isAxisAligned = (m: Matrix): boolean =>
  (Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9) || (Math.abs(m[0]) < 1e-9 && Math.abs(m[3]) < 1e-9);

/** Subtract rectangle `m` from `r`, yielding up to 4 non-overlapping exterior strips. */
function subtractRectFromRect(r: Rect, m: Rect): Rect[] {
  if (r.x1 <= m.x0 || r.x0 >= m.x1 || r.y1 <= m.y0 || r.y0 >= m.y1) return [r];
  const ix0 = Math.max(r.x0, m.x0);
  const ix1 = Math.min(r.x1, m.x1);
  const iy0 = Math.max(r.y0, m.y0);
  const iy1 = Math.min(r.y1, m.y1);
  const out: Rect[] = [];
  if (ix0 > r.x0 + 1e-9) out.push({ x0: r.x0, y0: r.y0, x1: ix0, y1: r.y1 });
  if (r.x1 > ix1 + 1e-9) out.push({ x0: ix1, y0: r.y0, x1: r.x1, y1: r.y1 });
  if (iy0 > r.y0 + 1e-9 && ix1 > ix0 + 1e-9) out.push({ x0: ix0, y0: r.y0, x1: ix1, y1: iy0 });
  if (r.y1 > iy1 + 1e-9 && ix1 > ix0 + 1e-9) out.push({ x0: ix0, y0: iy1, x1: ix1, y1: r.y1 });
  return out;
}

/** Clip an axis-aligned pure-fill `re` against marks; returns exterior `re` bytes, or `[]` if wholly covered. */
function clipFilledRect(
  subRect: { x: number; y: number; w: number; h: number },
  ctm: Matrix,
  inv: Matrix,
  rects: readonly Rect[],
): { bytes: number[]; survivingCount: number } | null {
  const c0 = apply(ctm, subRect.x, subRect.y);
  const c1 = apply(ctm, subRect.x + subRect.w, subRect.y + subRect.h);
  let strips: Rect[] = [{
    x0: Math.min(c0[0], c1[0]),
    y0: Math.min(c0[1], c1[1]),
    x1: Math.max(c0[0], c1[0]),
    y1: Math.max(c0[1], c1[1]),
  }];
  for (const m of rects) {
    strips = strips.flatMap((s) => subtractRectFromRect(s, m));
  }
  const bytes: number[] = [];
  for (const s of strips) {
    const q0 = apply(inv, s.x0, s.y0);
    const q1 = apply(inv, s.x1, s.y1);
    const lx = num(Math.min(q0[0], q1[0]));
    const ly = num(Math.min(q0[1], q1[1]));
    const lw = num(Math.abs(q1[0] - q0[0]));
    const lh = num(Math.abs(q1[1] - q0[1]));
    if (lx === null || ly === null || lw === null || lh === null) return null;
    bytes.push(...ascii(`${lx} ${ly} ${lw} ${lh} re\n`));
  }
  return { bytes, survivingCount: strips.length };
}

/**
 * Remove the vector ink that sits under a mark.
 *
 * ⚠ `ops` must be the WHOLE page's operations, in order — the CTM is tracked
 * across them and a path's numbers mean nothing without it.
 */
export function removeCoveredPaths(
  source: Uint8Array,
  ops: readonly Operation[],
  rects: readonly Rect[],
): PathRemovalResult {
  const pieces: Uint8Array[] = [];
  let segmentsClipped = 0;
  let subpathsDropped = 0;

  let ctm: Matrix = IDENTITY;
  const ctmStack: Matrix[] = [];

  /** Construction operations seen since the last painting operator. */
  let pending: Operation[] = [];
  /** ⚠ `W`/`W*` makes the pending path a CLIP — it must survive untouched. */
  let isClip = false;

  const flushVerbatim = () => {
    for (const o of pending) pieces.push(emit(o.tokens, source));
    pending = [];
    isClip = false;
  };

  for (const o of ops) {
    const a = o.operands;

    if (CONSTRUCT.has(o.op)) { pending.push(o); continue; }
    if (o.op === "W" || o.op === "W*") { isClip = true; pending.push(o); continue; }

    const paint = PAINT[o.op];
    if (paint) {
      if (!pending.length) { pieces.push(emit(o.tokens, source)); continue; }

      /* Untouchable: a clip, or an operator that paints nothing. */
      if (isClip || !paint.paints) { flushVerbatim(); pieces.push(emit(o.tokens, source)); continue; }

      const construction = pending.filter((p) => CONSTRUCT.has(p.op));
      const subs = buildSubpaths(construction);
      const inv = invert(ctm);
      if (!subs || !inv) {
        return {
          ok: false,
          reason: !inv
            ? "the transformation matrix in effect is degenerate, so a path's coordinates cannot be placed on the page — this page cannot be redacted by this build"
            : `a path built with ${construction.map((c) => c.op).join(" ")} could not be read — this page cannot be redacted by this build`,
        };
      }

      const touched = subs.some((s) => meetsMark(s, ctm, rects, paint.fills));
      if (!touched) { flushVerbatim(); pieces.push(emit(o.tokens, source)); continue; }

      /* Something is under a mark. Rebuild the whole path operation. */
      const first = pending[0]!;
      const lead = first.tokens.findIndex((t) => t.kind !== "space");
      const body: number[] = [];
      const pushSep = (nextFirstByte?: number) => {
        if (!body.length) return;
        const last = body[body.length - 1]!;
        if (last === 0x0a || last === 0x0d || last === 0x20 || last === 0x09) return;
        if (nextFirstByte === 0x0a || nextFirstByte === 0x0d || nextFirstByte === 0x20 || nextFirstByte === 0x09) return;
        body.push(0x0a);
      };
      for (const sub of subs) {
        if (!meetsMark(sub, ctm, rects, paint.fills)) {
          /* Emit untouched sibling subpaths verbatim so curves/numbers stay intact. */
          for (const rawOp of sub.rawOps) {
            const toks = rawOp === first && lead > 0 ? rawOp.tokens.slice(lead) : rawOp.tokens;
            const rawBytes = emit(toks, source);
            if (!rawBytes.length) continue;
            pushSep(rawBytes[0]);
            for (const b of rawBytes) body.push(b);
          }
          continue;
        }
        if (paint.fills) {
          /* Pure-fill axis-aligned rectangles split cleanly by rectangular set difference. */
          const isPureFill = o.op === "f" || o.op === "F" || o.op === "f*";
          if (isPureFill && sub.rect && isAxisAligned(ctm)) {
            const clippedRect = clipFilledRect(sub.rect, ctm, inv, rects);
            if (!clippedRect) return { ok: false, reason: "a clipped rectangle coordinate could not be written safely — this page cannot be redacted by this build" };
            if (clippedRect.survivingCount === 0) {
              subpathsDropped++;
            } else {
              pushSep(clippedRect.bytes[0]);
              body.push(...clippedRect.bytes);
              segmentsClipped++;
            }
            continue;
          }
          subpathsDropped++;
          continue;
        }
        const clip = clipStroked(sub, ctm, inv, rects);
        if (!clip) return { ok: false, reason: "a clipped path coordinate could not be written safely — this page cannot be redacted by this build" };
        if (clip.bytes.length) {
          pushSep(clip.bytes[0]);
          body.push(...clip.bytes);
        }
        segmentsClipped += clip.clipped;
      }

      /* ⚠ Leading whitespace belongs to the operation that follows it, so the
         first pending operation's is preserved and the layout is not disturbed. */
      if (lead > 0) pieces.push(emit(first.tokens.slice(0, lead), source));

      if (body.length) {
        pushSep(0x53);
        pieces.push(Uint8Array.from(body));
        pieces.push(Uint8Array.from(ascii(`${o.op}\n`)));
      }
      /* ⚠ If EVERYTHING was dropped, no painting operator is emitted either —
         a bare `S` with no path is legal but meaningless, and leaving one would
         make the output harder to read for no gain. */
      pending = [];
      isClip = false;
      continue;
    }

    /* Not a path operation. Track the graphics state and pass it through. */
    if (pending.length) flushVerbatim();
    if (o.op === "q") ctmStack.push(ctm);
    else if (o.op === "Q") ctm = ctmStack.pop() ?? IDENTITY;
    else if (o.op === "cm") ctm = multiply([numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3]), numOf(a[4]), numOf(a[5])], ctm);
    pieces.push(emit(o.tokens, source));
  }
  flushVerbatim();

  let len = 0;
  for (const p of pieces) len += p.length;
  const bytes = new Uint8Array(len);
  let at = 0;
  for (const p of pieces) { bytes.set(p, at); at += p.length; }
  return { ok: true, bytes, segmentsClipped, subpathsDropped };
}
