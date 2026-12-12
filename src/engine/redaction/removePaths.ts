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
 * | a subpath containing a curve (`c` `v` `y`) that meets a mark | **dropped whole** | subdividing a bézier against a rectangle is a separate piece of work; dropping over-covers, which is rule 2's safe direction |
 * | a FILLED subpath that meets a mark | **dropped whole** | removing part of a fill's boundary changes the shape it fills — a clipped fill is not a smaller fill, it is a different one |
 * | a path used as a CLIP (`W`/`W*`) | **untouched** | it paints nothing, and altering it changes what every later operation is clipped to |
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

/** One subpath, as points in the space its own numbers are written in. */
interface Subpath {
  points: [number, number][];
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
        cur = { points: [at], closed: false, hasCurve: false };
        subs.push(cur);
        break;
      case "l":
        if (!cur || a.length < 2) return null;
        at = [numOf(a[0]), numOf(a[1])];
        cur.points.push(at);
        break;
      case "c": case "v": case "y": {
        if (!cur) return null;
        /* ⚠ The control points are NOT recorded as geometry — a bézier does not
           pass through them. Only the endpoint is a point on the curve, and the
           subpath is marked so it is dropped rather than clipped. */
        const n = a.length;
        if (n < 2) return null;
        at = [numOf(a[n - 2]), numOf(a[n - 1])];
        cur.points.push(at);
        cur.hasCurve = true;
        break;
      }
      case "re": {
        if (a.length < 4) return null;
        const [x, y, w, h] = [numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3])];
        subs.push({ points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true, hasCurve: false });
        cur = undefined;
        at = [x, y];
        break;
      }
      case "h":
        if (cur) cur.closed = true;
        break;
      default:
        return null;
    }
  }
  return subs;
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
  const pts = sub.points.map(([x, y]) => apply(ctm, x, y));
  const edges = sub.closed && pts.length > 1 ? [...pts, pts[0]!] : pts;
  for (let i = 0; i + 1 < edges.length; i++) {
    for (const r of rects) if (insideInterval(edges[i]![0], edges[i]![1], edges[i + 1]![0], edges[i + 1]![1], r)) return true;
  }
  /* ⚠ A single `m` with no segment still marks a point; a subpath entirely
     inside a mark is caught by the edge test above, so this is the degenerate
     one-point case only. */
  if (edges.length === 1) {
    const [x, y] = edges[0]!;
    for (const r of rects) if (x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1) return true;
  }
  /* A mark entirely within a filled shape — see `polygonContains`. */
  if (fills && pts.length >= 3) {
    for (const r of rects) {
      for (const [cx, cy] of [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1], [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2]] as const) {
        if (polygonContains(pts, cx, cy)) return true;
      }
    }
  }
  return false;
}

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/**
 * Re-emit a stroked subpath with the parts under a mark removed.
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
  const local = sub.closed && sub.points.length > 1 ? [...sub.points, sub.points[0]!] : sub.points;
  const out: number[] = [];
  let clipped = 0;
  let penAt: [number, number] | null = null;

  for (let i = 0; i + 1 < local.length; i++) {
    const A = local[i]!;
    const B = local[i + 1]!;
    const [ax, ay] = apply(ctm, A[0], A[1]);
    const [bx, by] = apply(ctm, B[0], B[1]);

    let spans: [number, number][] = [[0, 1]];
    for (const r of rects) {
      const hit = insideInterval(ax, ay, bx, by, r);
      if (hit) spans = subtract(spans, hit[0], hit[1]);
    }
    if (spans.length !== 1 || spans[0]![0] !== 0 || spans[0]![1] !== 1) clipped++;

    for (const [s, e] of spans) {
      /* Interpolate in PAGE space, then bring the endpoints back down so the
         numbers written mean what they did before the CTM. */
      const p0 = apply(inv, ax + (bx - ax) * s, ay + (by - ay) * s);
      const p1 = apply(inv, ax + (bx - ax) * e, ay + (by - ay) * e);
      const n0 = [num(p0[0]), num(p0[1])];
      const n1 = [num(p1[0]), num(p1[1])];
      if (n0.includes(null) || n1.includes(null)) return null;
      /* ⚠ Only start a new subpath when the pen is not already there — an
         unnecessary `m` is harmless but this keeps the output readable and
         small, which matters when a page has thousands of segments. */
      const needMove = !penAt || Math.abs(penAt[0] - p0[0]) > 1e-9 || Math.abs(penAt[1] - p0[1]) > 1e-9;
      if (needMove) out.push(...ascii(`${n0[0]} ${n0[1]} m\n`));
      out.push(...ascii(`${n1[0]} ${n1[1]} l\n`));
      penAt = p1;
    }
  }
  return { bytes: out, clipped };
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
      const body: number[] = [];
      for (const sub of subs) {
        if (!meetsMark(sub, ctm, rects, paint.fills)) {
          /* ⚠ Re-emitted from its own numbers rather than its bytes: the
             operation is being rebuilt, and interleaving original slices with
             generated ones would depend on subpath order in the source. */
          const local = sub.closed && sub.points.length > 1 ? [...sub.points, sub.points[0]!] : sub.points;
          for (const [i, pt] of local.entries()) {
            const x = num(pt[0]);
            const y = num(pt[1]);
            if (x === null || y === null) return { ok: false, reason: "a path coordinate could not be written safely — this page cannot be redacted by this build" };
            body.push(...ascii(`${x} ${y} ${i === 0 ? "m" : "l"}\n`));
          }
          continue;
        }
        /* ⚠ A curve or a fill cannot be clipped here — drop it whole and count
           it. Over-covering, per rule 2, and never silently. */
        if (sub.hasCurve || paint.fills) { subpathsDropped++; continue; }
        const clip = clipStroked(sub, ctm, inv, rects);
        if (!clip) return { ok: false, reason: "a clipped path coordinate could not be written safely — this page cannot be redacted by this build" };
        body.push(...clip.bytes);
        segmentsClipped += clip.clipped;
      }

      /* ⚠ Leading whitespace belongs to the operation that follows it, so the
         first pending operation's is preserved and the layout is not disturbed. */
      const first = pending[0]!;
      const lead = first.tokens.findIndex((t) => t.kind !== "space");
      if (lead > 0) pieces.push(emit(first.tokens.slice(0, lead), source));

      if (body.length) {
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
