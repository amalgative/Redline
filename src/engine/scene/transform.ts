import type { ArrowMarkup, CalloutMarkup, Markup, PolyMarkup, PolyVertex } from "./markup";
import {
  arrowBranchChain,
  arrowBranchPointRefs,
  calloutLeaderChain,
  calloutLeaderPointRefs,
  markupBounds,
  measureLabelBase,
} from "./markup";
import type { GripKind } from "../geometry/grips";
import { distanceToSegment, type Point } from "../geometry/hitTest";

/** Translate a markup by (dx, dy) in canonical units. */
export function translateMarkup(m: Markup, dx: number, dy: number): Markup {
  switch (m.type) {
    case "rectangle":
    case "redaction":
    case "text":
    case "count":
    case "symbol":
    case "image":
    case "model3d":
    case "legend":
    case "note":
    case "flag":
      return { ...m, x: m.x + dx, y: m.y + dy };
    case "highlight":
      // Move the locked-extent anchor with the box.
      return {
        ...m,
        x: m.x + dx,
        y: m.y + dy,
        anchorX: (m.anchorX ?? m.x + m.width / 2) + dx,
        anchorY: (m.anchorY ?? m.y + m.height / 2) + dy,
      };
    case "ellipse":
      return { ...m, cx: m.cx + dx, cy: m.cy + dy };
    case "arrow":
      return {
        ...m,
        x1: m.x1 + dx,
        y1: m.y1 + dy,
        x2: m.x2 + dx,
        y2: m.y2 + dy,
        waypoints: m.waypoints?.map((p) => ({ x: p.x + dx, y: p.y + dy })),
        branches: m.branches?.map((br) => br.map((p) => ({ x: p.x + dx, y: p.y + dy }))),
        branchOrigins: m.branchOrigins?.map((o) => (o ? { x: o.x + dx, y: o.y + dy } : null)),
      };
    case "line":
    case "length":
    case "lengthdim":
      return { ...m, x1: m.x1 + dx, y1: m.y1 + dy, x2: m.x2 + dx, y2: m.y2 + dy };
    case "callout":
      return {
        ...m,
        x: m.x + dx,
        y: m.y + dy,
        leaders: m.leaders.map((ld) => ld.map((p) => ({ x: p.x + dx, y: p.y + dy }))),
        leaderOrigins: m.leaderOrigins?.map((o) => (o ? { x: o.x + dx, y: o.y + dy } : null)),
      };
    case "arc":
      return { ...m, x1: m.x1 + dx, y1: m.y1 + dy, x2: m.x2 + dx, y2: m.y2 + dy, mx: m.mx + dx, my: m.my + dy };
    case "area":
      return {
        ...m,
        points: m.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
        /**
         * ⚠⚠ **§645/§647 voids, and leaving them behind was a WRONG QUANTITY.**
         * Measured 2026-08-27: translating an area moved its outline to
         * (1000, 500) and left the cutout at (20, 20) — outside the shape
         * entirely. `measure/cutouts.ts` IGNORES a ring that is not wholly
         * inside `points`, so the void was not merely misplaced, it stopped
         * being subtracted: the markup reported its FULL area with the opening
         * gone. Reachable by paste, align, distribute, page-shift and
         * `markup.move` over MCP — every one of which routes through here.
         *
         * ⚠ Absent stays ABSENT rather than becoming `cutouts: undefined`: an
         * area that never had a void must not gain the key on a move.
         */
        ...(m.cutouts ? { cutouts: m.cutouts.map((c) => c.map((p) => ({ x: p.x + dx, y: p.y + dy }))) } : {}),
      };
    case "polyline":
    case "polygon":
    case "pen":
    case "polylength":
      return { ...m, points: m.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
  }
}

/**
 * Reflect a markup across an axis-aligned line (Flip). `axis:"h"` mirrors X about
 * the vertical line X=`at` (Flip Horizontal); `axis:"v"` mirrors Y about Y=`at`
 * (Flip Vertical). Box-anchored shapes keep their size (the corner moves to the
 * reflected far edge); a rotation is negated since reflection reverses handedness.
 * Canonical PDF points, Y-up.
 */
export function reflectMarkup(m: Markup, axis: "h" | "v", at: number): Markup {
  const rx = (x: number) => (axis === "h" ? 2 * at - x : x);
  const ry = (y: number) => (axis === "v" ? 2 * at - y : y);
  const rp = (p: Point) => ({ x: rx(p.x), y: ry(p.y) });
  // A box's bottom-left corner reflects to the opposite corner; keep width/height.
  const boxX = (x: number, w: number) => (axis === "h" ? 2 * at - x - w : x);
  const boxY = (y: number, h: number) => (axis === "v" ? 2 * at - y - h : y);

  const out: Markup = (() => {
    switch (m.type) {
      case "rectangle":
      case "redaction":
      case "text":
      case "symbol":
      case "image":
      case "model3d":
      case "legend":
      case "note":
      case "flag":
        return { ...m, x: boxX(m.x, m.width), y: boxY(m.y, m.height) };
      case "highlight":
        return {
          ...m,
          x: boxX(m.x, m.width),
          y: boxY(m.y, m.height),
          anchorX: m.anchorX != null ? rx(m.anchorX) : m.anchorX,
          anchorY: m.anchorY != null ? ry(m.anchorY) : m.anchorY,
        };
      case "count":
        return { ...m, x: rx(m.x), y: ry(m.y) };
      case "ellipse":
        return { ...m, cx: rx(m.cx), cy: ry(m.cy) };
      case "line":
      case "length":
      case "lengthdim":
        return { ...m, x1: rx(m.x1), y1: ry(m.y1), x2: rx(m.x2), y2: ry(m.y2) };
      case "arrow":
        return {
          ...m,
          x1: rx(m.x1),
          y1: ry(m.y1),
          x2: rx(m.x2),
          y2: ry(m.y2),
          waypoints: m.waypoints?.map(rp),
          branches: m.branches?.map((br) => br.map(rp)),
          branchOrigins: m.branchOrigins?.map((o) => (o ? rp(o) : null)),
        };
      case "arc":
        return { ...m, x1: rx(m.x1), y1: ry(m.y1), x2: rx(m.x2), y2: ry(m.y2), mx: rx(m.mx), my: ry(m.my) };
      case "callout":
        return {
          ...m,
          x: boxX(m.x, m.width),
          y: boxY(m.y, m.height),
          leaders: m.leaders.map((ld) => ld.map(rp)),
          leaderOrigins: m.leaderOrigins?.map((o) => (o ? rp(o) : null)),
        };
      case "area":
        return {
          ...m,
          points: m.points.map(rp),
        /**
         * ⚠⚠ **§645/§647 voids, missed by EVERY transform until 2026-08-27.**
         * `cutouts` were added and not one of `translateMarkup`,
         * `reflectMarkup`, `scaleMarkupToBounds` or `resizeMarkup` learned
         * about them. Left behind, a ring is no longer wholly inside `points`,
         * and `measure/cutouts.ts` then IGNORES it — so the opening stops being
         * subtracted and the markup reports its FULL area. A wrong quantity
         * from a flip, a scale or a resize.
         *
         * ⚠ Absent stays ABSENT: an area that never had a void must not gain
         * the key by being transformed.
         */
          ...(m.cutouts ? { cutouts: m.cutouts.map((c) => c.map(rp)) } : {}),
        };
      case "polyline":
      case "polygon":
      case "pen":
      case "polylength":
        return { ...m, points: m.points.map(rp) };
    }
  })();

  const rot = (out as { rotation?: number }).rotation;
  return typeof rot === "number" && rot !== 0 ? ({ ...out, rotation: -rot } as Markup) : out;
}

/**
 * Resize a markup so its bounds match a target width and/or height, scaling every
 * coordinate about the markup's own bounds-center (so it stays put while it grows
 * or shrinks). A `width`/`height` left undefined leaves that axis untouched — this
 * is what powers Align Width / Align Height / Align Size. Canonical PDF points, Y-up.
 *
 * Point-anchored `count` markers have no size, so they pass through unchanged.
 */
export function scaleMarkupToBounds(m: Markup, target: { width?: number; height?: number }): Markup {
  // Point-anchored markers (count) and fixed-size icons (note / flag) have no
  // meaningful extent to scale — they are markers, not shapes.
  if (m.type === "count" || m.type === "note" || m.type === "flag") return m;
  const b = markupBounds(m);
  const ow = b.maxX - b.minX;
  const oh = b.maxY - b.minY;
  const sx = target.width != null && ow > 1e-6 ? target.width / ow : 1;
  const sy = target.height != null && oh > 1e-6 ? target.height / oh : 1;
  if (sx === 1 && sy === 1) return m;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const mp = (x: number, y: number): Point => ({ x: cx + (x - cx) * sx, y: cy + (y - cy) * sy });
  const mpp = (p: Point): Point => mp(p.x, p.y);

  switch (m.type) {
    case "rectangle":
    case "redaction":
    case "text":
    case "symbol":
    case "image":
    case "model3d":
    case "legend": {
      // The box centre is fixed; the far corner slides out. mp() of the stored
      // min corner lands exactly on centre − (newWidth/2, newHeight/2).
      const c = mp(m.x, m.y);
      return { ...m, x: c.x, y: c.y, width: m.width * sx, height: m.height * sy };
    }
    case "highlight": {
      const c = mp(m.x, m.y);
      const a = m.anchorX != null && m.anchorY != null ? mp(m.anchorX, m.anchorY) : null;
      return {
        ...m,
        x: c.x,
        y: c.y,
        width: m.width * sx,
        height: m.height * sy,
        anchorX: a ? a.x : m.anchorX,
        anchorY: a ? a.y : m.anchorY,
        maxWidth: m.maxWidth != null ? m.maxWidth * sx : m.maxWidth,
      };
    }
    case "callout": {
      const c = mp(m.x, m.y);
      return {
        ...m,
        x: c.x,
        y: c.y,
        width: m.width * sx,
        height: m.height * sy,
        leaders: m.leaders.map((ld) => ld.map(mpp)),
        leaderOrigins: m.leaderOrigins?.map((o) => (o ? mpp(o) : null)),
      };
    }
    case "ellipse":
      return { ...m, cx: cx + (m.cx - cx) * sx, cy: cy + (m.cy - cy) * sy, rx: m.rx * sx, ry: m.ry * sy };
    case "line":
    case "length": {
      const p1 = mp(m.x1, m.y1);
      const p2 = mp(m.x2, m.y2);
      return { ...m, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    }
    case "lengthdim": {
      const p1 = mp(m.x1, m.y1);
      const p2 = mp(m.x2, m.y2);
      // The offset is a perpendicular distance; scale it by the mean factor so the
      // dimension line keeps roughly its relative standoff.
      return { ...m, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, offset: m.offset * ((sx + sy) / 2) };
    }
    case "arrow": {
      const p1 = mp(m.x1, m.y1);
      const p2 = mp(m.x2, m.y2);
      return {
        ...m,
        x1: p1.x,
        y1: p1.y,
        x2: p2.x,
        y2: p2.y,
        waypoints: m.waypoints?.map(mpp),
        branches: m.branches?.map((br) => br.map(mpp)),
        branchOrigins: m.branchOrigins?.map((o) => (o ? mpp(o) : null)),
      };
    }
    case "arc": {
      const p1 = mp(m.x1, m.y1);
      const p2 = mp(m.x2, m.y2);
      const mid = mp(m.mx, m.my);
      return { ...m, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, mx: mid.x, my: mid.y };
    }
    case "area":
      return {
        ...m,
        points: m.points.map(mpp),
      /**
       * ⚠⚠ **§645/§647 voids, missed by EVERY transform until 2026-08-27.**
       * `cutouts` were added and not one of `translateMarkup`,
       * `reflectMarkup`, `scaleMarkupToBounds` or `resizeMarkup` learned
       * about them. Left behind, a ring is no longer wholly inside `points`,
       * and `measure/cutouts.ts` then IGNORES it — so the opening stops being
       * subtracted and the markup reports its FULL area. A wrong quantity
       * from a flip, a scale or a resize.
       *
       * ⚠ Absent stays ABSENT: an area that never had a void must not gain
       * the key by being transformed.
       */
        ...(m.cutouts ? { cutouts: m.cutouts.map((c) => c.map(mpp)) } : {}),
      };
    case "polyline":
    case "polygon":
    case "pen":
    case "polylength":
      return { ...m, points: m.points.map(mpp) };
  }
}

/** Insert a bend point into an arrow at `p`, splitting the nearest segment of
 *  EITHER the main tail→(waypoints)→head chain OR a branch chain. */
export function insertArrowBend(m: ArrowMarkup, p: Point): ArrowMarkup {
  const mainChain: Point[] = [{ x: m.x1, y: m.y1 }, ...(m.waypoints ?? []), { x: m.x2, y: m.y2 }];
  let best: { kind: "main" | "branch"; branch: number; seg: number } = { kind: "main", branch: -1, seg: 0 };
  let bestD = Infinity;
  for (let i = 0; i + 1 < mainChain.length; i++) {
    const d = distanceToSegment(p, mainChain[i], mainChain[i + 1]);
    if (d < bestD) {
      bestD = d;
      best = { kind: "main", branch: -1, seg: i };
    }
  }
  (m.branches ?? []).forEach((_br, bi) => {
    const chain = arrowBranchChain(m, bi);
    for (let i = 0; i + 1 < chain.length; i++) {
      const d = distanceToSegment(p, chain[i], chain[i + 1]);
      if (d < bestD) {
        bestD = d;
        best = { kind: "branch", branch: bi, seg: i };
      }
    }
  });
  if (best.kind === "main") {
    const wp = [...(m.waypoints ?? [])];
    wp.splice(best.seg, 0, { x: p.x, y: p.y }); // waypoints[i] splits main segment i
    return { ...m, waypoints: wp };
  }
  const branches = (m.branches ?? []).map((br, bi) => {
    if (bi !== best.branch) return br;
    const next = [...br];
    next.splice(best.seg, 0, { x: p.x, y: p.y }); // branch point i splits its segment i
    return next;
  });
  return { ...m, branches };
}

/** A reference to a removable arrow bend: a main waypoint, or a branch's
 *  intermediate point (never a branch tip — that's removed by "Remove leader"). */
export type ArrowBendRef = { kind: "main"; i: number } | { kind: "branch"; branch: number; pt: number };

/** The removable arrow bend nearest `p` within `tol`, or null. */
export function nearestArrowBend(m: ArrowMarkup, p: Point, tol: number): ArrowBendRef | null {
  let best: ArrowBendRef | null = null;
  let bestD = tol;
  (m.waypoints ?? []).forEach((q, i) => {
    const d = Math.hypot(p.x - q.x, p.y - q.y);
    if (d <= bestD) {
      bestD = d;
      best = { kind: "main", i };
    }
  });
  (m.branches ?? []).forEach((br, bi) => {
    for (let pi = 0; pi < br.length - 1; pi++) {
      const d = Math.hypot(p.x - br[pi].x, p.y - br[pi].y);
      if (d <= bestD) {
        bestD = d;
        best = { kind: "branch", branch: bi, pt: pi };
      }
    }
  });
  return best;
}

/** Remove one arrow bend by reference. */
export function removeArrowBend(m: ArrowMarkup, ref: ArrowBendRef): ArrowMarkup {
  if (ref.kind === "main") {
    const wp = (m.waypoints ?? []).filter((_, i) => i !== ref.i);
    return { ...m, waypoints: wp.length ? wp : undefined };
  }
  const branches = (m.branches ?? []).map((br, bi) => (bi === ref.branch ? br.filter((_, pi) => pi !== ref.pt) : br));
  return { ...m, branches };
}

/** Append a new arrowhead branch aimed at `target` (default: a staggered point off
 *  the head). `origin` (a break point) fixes where the branch starts; absent = the
 *  tail. Mirrors the callout's "Add leader". */
export function appendArrowBranch(m: ArrowMarkup, target?: Point, origin?: Point | null): ArrowMarkup {
  const n = (m.branches ?? []).length;
  const t = target ?? { x: m.x2 + 30 + n * 14, y: m.y2 - 20 - n * 14 };
  const origins = padOrigins(m.branchOrigins, n);
  origins.push(origin ?? null);
  return { ...m, branches: [...(m.branches ?? []), [t]], branchOrigins: origins };
}

/** Remove the arrow branch whose chain is nearest `p` (and its parallel origin). */
export function removeArrowBranchNear(m: ArrowMarkup, p: Point): ArrowMarkup {
  const brs = m.branches ?? [];
  if (!brs.length) return m;
  let best = -1;
  let bestD = Infinity;
  brs.forEach((_br, bi) => {
    const chain = arrowBranchChain(m, bi);
    for (let i = 0; i + 1 < chain.length; i++) {
      const d = distanceToSegment(p, chain[i], chain[i + 1]);
      if (d < bestD) {
        bestD = d;
        best = bi;
      }
    }
  });
  if (best < 0) return m;
  const next = brs.filter((_, bi) => bi !== best);
  const origins = (m.branchOrigins ?? []).filter((_, bi) => bi !== best);
  return { ...m, branches: next.length ? next : undefined, branchOrigins: next.length ? origins : undefined };
}

/** Grow a parallel origins array to length `n` (padding with null) so pushing a
 *  new entry keeps it aligned with the branch/leader array. */
function padOrigins(origins: (Point | null)[] | undefined, n: number): (Point | null)[] {
  const out = origins ? [...origins] : [];
  while (out.length < n) out.push(null);
  return out;
}

/** The canonical point of an arrow bend reference (for using it as a new branch's
 *  origin). */
export function arrowBendPoint(m: ArrowMarkup, ref: ArrowBendRef): Point {
  return ref.kind === "main" ? (m.waypoints ?? [])[ref.i] : (m.branches ?? [])[ref.branch][ref.pt];
}

/** The canonical point of a callout bend reference. */
export function calloutBendPoint(m: CalloutMarkup, ref: { leader: number; pt: number }): Point {
  return m.leaders[ref.leader][ref.pt];
}

/** Whether a poly markup's vertex ring is closed (last→first edge exists). */
function polyIsClosed(m: PolyMarkup): boolean {
  if (m.type === "polygon" || m.type === "area") return true;
  if (m.type === "polylength") return m.closed;
  return false; // polyline / pen
}

/** Insert a vertex into a poly markup at `p`, splitting its nearest edge. */
export function insertPolyVertex(m: PolyMarkup, p: Point): PolyMarkup {
  const pts = m.points;
  const n = pts.length;
  if (n < 2) return m;
  const closed = polyIsClosed(m);
  let bestSeg = 0;
  let bestD = Infinity;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const d = distanceToSegment(p, pts[i], pts[(i + 1) % n]);
    if (d < bestD) {
      bestD = d;
      bestSeg = i;
    }
  }
  const next = [...pts];
  next.splice(bestSeg + 1, 0, { x: p.x, y: p.y });
  return { ...m, points: next };
}

/** Index of the poly vertex nearest `p` within `tol`, or null. */
export function nearestPolyVertex(m: PolyMarkup, p: Point, tol: number): number | null {
  let best = -1;
  let bestD = tol;
  m.points.forEach((q, i) => {
    const d = Math.hypot(p.x - q.x, p.y - q.y);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  return best < 0 ? null : best;
}

/**
 * Can vertex `i` be an ARC? (Feature_list.md §722 Convert Control Point.)
 *
 * ⚠⚠ **One owner, deliberately.** The context menu asks this to decide whether
 * to OFFER the item, and {@link togglePolyVertexArc} asks it to decide whether
 * to act. Two copies of the rule would let the menu offer a toggle that does
 * nothing — which is this repo's `runFlagAction` defect (a control that refuses
 * silently is indistinguishable from a broken one).
 *
 * Two conditions, both structural:
 * - **Only `polyline` and `polygon`.** Measurements are excluded because a
 *   curved area is a different quantity; `pen` is a dense freehand sample.
 * - **The vertex needs a neighbour on each side.** An arc is fitted through
 *   three points, so on an OPEN chain the first and last vertex cannot be one.
 *   A polygon wraps, so every vertex qualifies.
 */
export function canArcVertex(m: PolyMarkup, i: number): boolean {
  if (m.type !== "polyline" && m.type !== "polygon") return false;
  if (!Number.isInteger(i) || i < 0 || i >= m.points.length) return false;
  if (m.points.length < 3) return false;
  if (m.type === "polygon") return true;
  return i > 0 && i < m.points.length - 1;
}

/**
 * Toggle vertex `i` between a corner and an arc (§722).
 *
 * ⚠ PURE — returns a new markup, like every other function here, because these
 * run inside `ModifyMarkupsCommand` and an in-place edit would leave the undo
 * stack holding the object it was meant to restore.
 *
 * ⚠ Returns the markup UNCHANGED when {@link canArcVertex} says no, rather than
 * throwing: a programmatic caller gets a no-op it can compare, and the UI never
 * reaches it because it asks the same predicate before offering the item.
 */
export function togglePolyVertexArc(m: PolyMarkup, i: number): PolyMarkup {
  if (!canArcVertex(m, i)) return m;
  const points = m.points.map((pt, idx) => {
    if (idx !== i) return pt;
    const { arc, ...rest } = pt as PolyVertex;
    // ⚠ Turning it OFF deletes the key rather than writing `arc: false`.
    // Absent is the model's "corner", and a document full of `arc: false` would
    // round-trip noise through every exporter for no gain.
    return arc ? (rest as PolyVertex) : { ...rest, arc: true };
  });
  return { ...m, points } as PolyMarkup;
}

/** Remove vertex `i` from a poly markup (keeps the minimum: 3 closed / 2 open). */
export function removePolyVertex(m: PolyMarkup, i: number): PolyMarkup {
  const min = polyIsClosed(m) ? 3 : 2;
  if (m.points.length <= min) return m;
  return { ...m, points: m.points.filter((_, idx) => idx !== i) };
}

/** Insert a bend into whichever callout leader is nearest `p`, splitting that
 *  leader's nearest segment (box-edge → tip). Returns a new callout. */
export function insertCalloutBend(m: CalloutMarkup, p: Point): CalloutMarkup {
  let bestLeader = -1;
  let bestSeg = 0;
  let bestD = Infinity;
  m.leaders.forEach((_ld, li) => {
    const chain = calloutLeaderChain(m, li);
    for (let i = 0; i + 1 < chain.length; i++) {
      const d = distanceToSegment(p, chain[i], chain[i + 1]);
      if (d < bestD) {
        bestD = d;
        bestLeader = li;
        bestSeg = i;
      }
    }
  });
  if (bestLeader < 0) return m;
  const leaders = m.leaders.map((ld, li) => {
    if (li !== bestLeader) return ld;
    const next = [...ld];
    next.splice(bestSeg, 0, { x: p.x, y: p.y }); // leader[i] splits chain segment i
    return next;
  });
  return { ...m, leaders };
}

/** Append a new leader to a callout, aimed at `target` (default: a point staggered
 *  off the box's lower-right). `origin` (a break point) fixes where the leader
 *  starts; absent = the box edge. */
export function appendCalloutLeader(m: CalloutMarkup, target?: Point, origin?: Point | null): CalloutMarkup {
  const n = m.leaders.length;
  const t = target ?? { x: m.x + m.width + 40 + n * 14, y: m.y - 24 - n * 14 };
  const origins = padOrigins(m.leaderOrigins, n);
  origins.push(origin ?? null);
  return { ...m, leaders: [...m.leaders, [t]], leaderOrigins: origins };
}

/** Remove the callout leader whose chain is nearest `p` (never drops the last
 *  leader — a callout keeps at least one). */
export function removeCalloutLeaderNear(m: CalloutMarkup, p: Point): CalloutMarkup {
  if (m.leaders.length <= 1) return m;
  let best = -1;
  let bestD = Infinity;
  m.leaders.forEach((_ld, li) => {
    const chain = calloutLeaderChain(m, li);
    for (let i = 0; i + 1 < chain.length; i++) {
      const d = distanceToSegment(p, chain[i], chain[i + 1]);
      if (d < bestD) {
        bestD = d;
        best = li;
      }
    }
  });
  if (best < 0) return m;
  return {
    ...m,
    leaders: m.leaders.filter((_, li) => li !== best),
    leaderOrigins: m.leaderOrigins?.filter((_, li) => li !== best),
  };
}

/** Index of the callout bend (a non-tip leader point) nearest `p`, or null.
 *  The last point of each leader is the tip and is never a bend. */
export function nearestCalloutBend(m: CalloutMarkup, p: Point, tol: number): { leader: number; pt: number } | null {
  let best: { leader: number; pt: number } | null = null;
  let bestD = tol;
  m.leaders.forEach((ld, li) => {
    for (let pi = 0; pi < ld.length - 1; pi++) {
      const d = Math.hypot(p.x - ld[pi].x, p.y - ld[pi].y);
      if (d <= bestD) {
        bestD = d;
        best = { leader: li, pt: pi };
      }
    }
  });
  return best;
}

/** Remove one callout bend by (leader, pt) index. */
export function removeCalloutBend(m: CalloutMarkup, ref: { leader: number; pt: number }): CalloutMarkup {
  const leaders = m.leaders.map((ld, li) => (li === ref.leader ? ld.filter((_, pi) => pi !== ref.pt) : ld));
  return { ...m, leaders };
}

/**
 * Scale a set of markups about a fixed point — how a grouped stamp resizes.
 *
 * `scaleMarkupToBounds` scales a markup about its OWN centre, which is wrong for
 * a group: each part must also move, or the parts scale in place and the stamp
 * comes apart. So each member is scaled and then translated so its centre lands
 * where the group transform puts it.
 *
 * Point-anchored members (count dots, notes, flags) keep their size — they are
 * markers, not shapes — but still MOVE with the group, which is what makes a
 * stamp with a count dot in it survive a resize.
 */
/**
 * Spread markups apart about `origin` WITHOUT resizing any of them.
 *
 * Each markup's centre scales; its own size is untouched. This is what
 * stretching a Revu-style composite means — a Cloud+ or a detail callout is a
 * cloud/bubble plus a caption joined by a leader, and pulling it wider must move
 * the parts apart and let the LEADER take up the difference, not deform the
 * cloud into an ellipse and squash the text.
 *
 * It only works cleanly because an attached leader's tip is DERIVED from its
 * target (see `CalloutMarkup.leaderAttach`): move the parts and the connection
 * re-draws itself, so nothing has to guess which member is the connector.
 *
 * A tool-chest STAMP is the opposite case and must keep scaling properly — a
 * stamp is one drawing, not parts joined by a line. Callers choose.
 */
export function spreadMarkupsAbout(
  ms: readonly Markup[],
  origin: Point,
  sx: number,
  sy: number,
): Markup[] {
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || (sx === 1 && sy === 1)) return [...ms];
  return ms.map((m) => {
    const b = markupBounds(m);
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const nx = origin.x + (cx - origin.x) * sx;
    const ny = origin.y + (cy - origin.y) * sy;
    return translateMarkup(m, nx - cx, ny - cy);
  });
}

export function scaleMarkupsAbout(
  ms: readonly Markup[],
  origin: Point,
  sx: number,
  sy: number,
): Markup[] {
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || (sx === 1 && sy === 1)) return [...ms];
  return ms.map((m) => {
    const b = markupBounds(m);
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const scaled = scaleMarkupToBounds(m, {
      width: (b.maxX - b.minX) * sx,
      height: (b.maxY - b.minY) * sy,
    });
    // Where this member's centre must end up under the group transform.
    const tx = origin.x + (cx - origin.x) * sx;
    const ty = origin.y + (cy - origin.y) * sy;
    const nb = markupBounds(scaled);
    return translateMarkup(scaled, tx - (nb.minX + nb.maxX) / 2, ty - (nb.minY + nb.maxY) / 2);
  });
}

/** Resize a markup by dragging grip `kind` to canonical point p. */
export function resizeMarkup(
  m: Markup,
  kind: GripKind,
  p: Point,
  opts?: { lockAspect?: boolean },
): Markup {
  // Markers have no resize handles: a count dot, and the fixed-size note / flag
  // icons (their size is the icon's, not the user's, so grips would lie).
  if (m.type === "count" || m.type === "note" || m.type === "flag") return m;
  // Highlight endpoint drag: LOCKED to the text run's axis (angle fixed) and
  // clamped to its full extent — you can drag an end inward to un-highlight, but
  // not past the other end or beyond the original text length.
  if (m.type === "highlight" && (kind === "p1" || kind === "p2")) {
    const cx = m.x + m.width / 2;
    const cy = m.y + m.height / 2;
    const rot = m.rotation ?? 0;
    const ux = Math.cos(rot);
    const uy = Math.sin(rot);
    const half = m.width / 2;
    const p1 = { x: cx - ux * half, y: cy - uy * half };
    const p2 = { x: cx + ux * half, y: cy + uy * half };
    // Fixed axis: the full run's midpoint + max half-length.
    const ax = m.anchorX ?? cx;
    const ay = m.anchorY ?? cy;
    const halfMax = (m.maxWidth ?? m.width) / 2;
    const MIN = 2; // keep a sliver so the highlight never fully collapses
    const proj = (pt: Point) => (pt.x - ax) * ux + (pt.y - ay) * uy; // signed dist along axis
    const other = kind === "p1" ? proj(p2) : proj(p1);
    let t = proj(p);
    t =
      kind === "p1"
        ? Math.max(-halfMax, Math.min(t, other - MIN))
        : Math.min(halfMax, Math.max(t, other + MIN));
    const moved = { x: ax + ux * t, y: ay + uy * t };
    const fixed = kind === "p1" ? p2 : p1;
    const nc = { x: (fixed.x + moved.x) / 2, y: (fixed.y + moved.y) / 2 };
    const nw = Math.hypot(moved.x - fixed.x, moved.y - fixed.y);
    return { ...m, x: nc.x - nw / 2, y: nc.y - m.height / 2, width: nw, rotation: rot };
  }
  // Vertex drag on a poly markup: move just that corner.
  if (
    (m.type === "polylength" || m.type === "area" || m.type === "polygon" || m.type === "polyline") &&
    kind.startsWith("v")
  ) {
    const i = Number(kind.slice(1));
    if (Number.isInteger(i) && i >= 0 && i < m.points.length) {
      const points = m.points.map((pt, idx) => (idx === i ? { x: p.x, y: p.y } : pt));
      return { ...m, points };
    }
    return m;
  }
  // Callout leader point drag: `L${i}` is a flat index across all leader points.
  if (m.type === "callout" && kind.startsWith("L")) {
    const i = Number(kind.slice(1));
    const refs = calloutLeaderPointRefs(m);
    if (Number.isInteger(i) && i >= 0 && i < refs.length) {
      const { leader, pt } = refs[i];
      const leaders = m.leaders.map((ld, li) =>
        li === leader ? ld.map((q, pi) => (pi === pt ? { x: p.x, y: p.y } : q)) : ld,
      );
      return { ...m, leaders };
    }
    return m;
  }
  // Arrow bend (waypoint) drag: `w${i}` moves just that intermediate point.
  if (m.type === "arrow" && kind.startsWith("w")) {
    const i = Number(kind.slice(1));
    const wp = m.waypoints ?? [];
    if (Number.isInteger(i) && i >= 0 && i < wp.length) {
      return { ...m, waypoints: wp.map((q, idx) => (idx === i ? { x: p.x, y: p.y } : q)) };
    }
    return m;
  }
  // Arrow branch point drag: `B${i}` is a flat index across all branch points.
  if (m.type === "arrow" && kind.startsWith("B")) {
    const i = Number(kind.slice(1));
    const refs = arrowBranchPointRefs(m);
    if (Number.isInteger(i) && i >= 0 && i < refs.length) {
      const { branch, pt } = refs[i];
      const branches = (m.branches ?? []).map((br, bi) =>
        bi === branch ? br.map((q, pi) => (pi === pt ? { x: p.x, y: p.y } : q)) : br,
      );
      return { ...m, branches };
    }
    return m;
  }
  // Dragging a measurement's value-label handle stores a canonical offset from
  // its default anchor, so the label tracks the geometry if it later moves.
  if (kind === "label") {
    const base = measureLabelBase(m);
    if (base) return { ...m, labelDx: p.x - base.x, labelDy: p.y - base.y };
    return m;
  }
  // Dragging the offset handle slides the whole dimension line perpendicular to
  // the measured A→B line: the new offset is the signed distance of the drag point
  // from A along the unit normal (keeps the dim line parallel).
  if (m.type === "lengthdim" && kind === "offset") {
    const dx = m.x2 - m.x1;
    const dy = m.y2 - m.y1;
    const len = Math.hypot(dx, dy) || 1;
    return { ...m, offset: (p.x - m.x1) * (-dy / len) + (p.y - m.y1) * (dx / len) };
  }
  // Endpoint drags (line / arrow / length / lengthdim).
  if (m.type === "line" || m.type === "arrow" || m.type === "length" || m.type === "lengthdim") {
    if (kind === "p1") return { ...m, x1: p.x, y1: p.y };
    if (kind === "p2") return { ...m, x2: p.x, y2: p.y };
    return m;
  }
  // Arc: endpoints or the through-point.
  if (m.type === "arc") {
    if (kind === "p1") return { ...m, x1: p.x, y1: p.y };
    if (kind === "p2") return { ...m, x2: p.x, y2: p.y };
    if (kind === "mid") return { ...m, mx: p.x, my: p.y };
    return m;
  }

  // Box resize: derive new bounds from the dragged grip.
  const b = markupBounds(m);
  let minX = b.minX;
  let minY = b.minY;
  let maxX = b.maxX;
  let maxY = b.maxY;
  if (kind.includes("w")) minX = p.x;
  if (kind.includes("e")) maxX = p.x;
  if (kind.includes("n")) maxY = p.y; // canonical Y-up: north = larger Y
  if (kind.includes("s")) minY = p.y;
  let nMinX = Math.min(minX, maxX);
  let nMaxX = Math.max(minX, maxX);
  let nMinY = Math.min(minY, maxY);
  let nMaxY = Math.max(minY, maxY);

  // Aspect lock: keep the original width:height ratio. Symbols always lock (a
  // circle mustn't become an oval); other markups lock while Shift is held.
  // Corner grips scale uniformly anchored at the opposite corner; edge grips
  // scale both axes about the box centre.
  if ((opts?.lockAspect || m.type === "symbol") && b.maxX > b.minX && b.maxY > b.minY) {
    const ow = b.maxX - b.minX;
    const oh = b.maxY - b.minY;
    const isCorner = (kind.includes("n") || kind.includes("s")) && (kind.includes("e") || kind.includes("w"));
    const horiz = kind.includes("e") || kind.includes("w");
    const scale = Math.max(
      isCorner ? Math.max((nMaxX - nMinX) / ow, (nMaxY - nMinY) / oh) : horiz ? (nMaxX - nMinX) / ow : (nMaxY - nMinY) / oh,
      0.02,
    );
    const nw = ow * scale;
    const nh = oh * scale;
    if (isCorner) {
      const ax = kind.includes("w") ? b.maxX : b.minX; // fixed (opposite) corner
      const ay = kind.includes("s") ? b.maxY : b.minY;
      nMinX = kind.includes("w") ? ax - nw : ax;
      nMaxX = kind.includes("w") ? ax : ax + nw;
      nMinY = kind.includes("s") ? ay - nh : ay;
      nMaxY = kind.includes("s") ? ay : ay + nh;
    } else if (horiz) {
      const ax = kind.includes("w") ? b.maxX : b.minX;
      const cy = (b.minY + b.maxY) / 2;
      nMinX = kind.includes("w") ? ax - nw : ax;
      nMaxX = kind.includes("w") ? ax : ax + nw;
      nMinY = cy - nh / 2;
      nMaxY = cy + nh / 2;
    } else {
      const ay = kind.includes("s") ? b.maxY : b.minY;
      const cx = (b.minX + b.maxX) / 2;
      nMinY = kind.includes("s") ? ay - nh : ay;
      nMaxY = kind.includes("s") ? ay : ay + nh;
      nMinX = cx - nw / 2;
      nMaxX = cx + nw / 2;
    }
  }

  // ⚠⚠ AN `if`-CHAIN AMONG EXHAUSTIVE `switch`es, AND THAT ASYMMETRY IS THE TRAP.
  // `translateMarkup`, `reflectMarkup` and `scaleMarkupToBounds` above all fail
  // the BUILD when a new box type is omitted; this one does not — it falls
  // through to the poly branch below and calls `.points.map` on a markup with no
  // `points`. ⚠ `model3d` happened to be caught here by `strict` because the
  // poly branch's own return type narrowed, but do not rely on that: a box type
  // whose fields overlap a poly's would fall through in silence.
  if (m.type === "rectangle" || m.type === "redaction" || m.type === "text" || m.type === "highlight" || m.type === "callout" || m.type === "symbol" || m.type === "image" || m.type === "model3d" || m.type === "legend") {
    return { ...m, x: nMinX, y: nMinY, width: nMaxX - nMinX, height: nMaxY - nMinY };
  }
  if (m.type === "ellipse") {
    return {
      ...m,
      cx: (nMinX + nMaxX) / 2,
      cy: (nMinY + nMaxY) / 2,
      rx: (nMaxX - nMinX) / 2,
      ry: (nMaxY - nMinY) / 2,
    };
  }

  // polyline / polygon / pen / polylength / area: scale every vertex from old
  // bounds to new bounds.
  const ow = b.maxX - b.minX || 1;
  const oh = b.maxY - b.minY || 1;
  const nw = nMaxX - nMinX;
  const nh = nMaxY - nMinY;
  /**
   * ⚠ ONE map, applied to the outline AND the voids.
   *
   * ⚠⚠ **This loop used to inline the arithmetic over `m.points` alone**, which
   * made it the fourth place that transformed a markup's geometry and the
   * fourth to drop §645/§647 `cutouts`. Left behind, a ring is no longer wholly
   * inside `points`, `measure/cutouts.ts` IGNORES it, and the opening stops
   * being subtracted — a resize that silently reports the FULL area.
   */
  const remap = (pt: Point) => ({
    x: nMinX + ((pt.x - b.minX) / ow) * nw,
    y: nMinY + ((pt.y - b.minY) / oh) * nh,
  });
  return {
    ...m,
    points: m.points.map(remap),
    // ⚠ Absent stays ABSENT — a resize must not add the key to an area that
    // never had a void.
    ...(m.type === "area" && m.cutouts ? { cutouts: m.cutouts.map((c) => c.map(remap)) } : {}),
  };
}
