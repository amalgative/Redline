import { markupBounds, type Markup, type Point } from "../scene/markup";

/**
 * Snapping — the single place a pointer position is nudged onto meaningful
 * geometry before a tool sees it.
 *
 * Four sources, each toggled on its own so a user can have (say) markup
 * snapping without a grid. ⚠ Guidelines ride on `markup` rather than a toggle of
 * their own — §533 describes them as one of "two related behaviors" of Snap to
 * Markup, not as a separate preference:
 *   1. GRID     — a fixed lattice in canonical points.
 *   2. MARKUP   — characteristic points of existing markups (ends, midpoints,
 *                 centres, corners).
 *   3. GUIDELINE — §533's second stated behaviour: the infinite extension of an
 *                 edge a nearby markup already has. Shown as well as snapped to,
 *                 which is why a `SnapResult` can carry the line itself.
 *   4. CONTENT  — the PDF's own vector geometry (§531, §80). Supplied by the
 *                 caller: `PdfJsRenderer.getPageVectorPoints` walks the content
 *                 stream and `Viewport`'s `contentPointsNear` feeds the result
 *                 in. ⚠ This comment used to say "wired in a later pass"; it
 *                 was wired, and the stale line cost a session. Fixed 2026-08-05.
 *
 * The tolerance is expressed in SCREEN pixels and converted to canonical units
 * by the caller's zoom, so snapping feels the same at every magnification
 * rather than becoming unusably grabby when zoomed out.
 *
 * A snap never silently moves a point far: candidates beyond the tolerance are
 * rejected and the original point is returned untouched.
 */

import { segmentIntersection, type ContentSegment } from "./contentPoints";

/** What a snap latched onto — drives the on-canvas indicator. */
export type SnapKind =
  | "grid"
  | "end"
  | "mid"
  | "center"
  | "corner"
  | "content"
  | "guide"
  | "intersection"
  | "extension"
  | "perpendicular"
  | "tangent";

/**
 * A GUIDELINE — §533's second stated behaviour, and the half that was missing:
 * *"app will also show—and the cursor will snap to—guidelines that are based on
 * lines in nearby markups."*
 *
 * ⚠⚠ **A guideline is the INFINITE EXTENSION of an edge a nearby markup already
 * has**, not a fresh axis through one of its points. That is the reading the
 * spec's own words carry ("based on LINES in nearby markups"), and it happens to
 * deliver the familiar alignment behaviour for free: a rectangle's edges are
 * horizontal and vertical, so extending them IS "aligns with that box's top
 * edge". One mechanism, and it satisfies both readings wherever the markup is
 * axis-aligned.
 *
 * ⚠ Carried on the result because the caller has to DRAW it. The spec says the
 * app shows the guideline as well as snapping to it, and a snap the user cannot
 * see explains nothing about why their point moved.
 */
export interface SnapGuide {
  a: Point;
  b: Point;
  kind?: "ortho" | "extension" | "perpendicular" | "tangent";
}

export interface SnapResult {
  point: Point;
  kind: SnapKind | null;
  /** True when the point was actually moved. */
  snapped: boolean;
  /** The guideline this latched onto, when `kind` is `"guide"`. */
  guide?: SnapGuide;
}

export interface SnapConfig {
  grid: boolean;
  markup: boolean;
  content: boolean;
  /** Grid pitch in canonical points. */
  spacing: number;
  /** Catch radius in canonical units (screen px ÷ zoom). */
  tolerance: number;
}

const NO_SNAP = (p: Point): SnapResult => ({ point: p, kind: null, snapped: false });

/**
 * Snap a DRAG. Given the markups as they were before the drag and the raw
 * translation the pointer asks for, return the translation adjusted so that one
 * of the moved markups' own characteristic points lands on a snap target.
 *
 * This is why a drag can't simply snap the pointer: the user grabs a markup at
 * an arbitrary offset, so snapping the cursor would align the grab point rather
 * than the geometry. Snapping the *result* is what makes an edge land on the
 * grid line you were aiming at.
 *
 * The smallest correction across all moved points wins, so a drag never jumps
 * further than the tolerance and never fights the pointer.
 */
export function snapTranslation(
  movers: readonly Markup[],
  dx: number,
  dy: number,
  cfg: SnapConfig,
  candidates: readonly Markup[] = [],
  contentPoints: readonly Point[] = [],
): { dx: number; dy: number; kind: SnapKind | null; at: Point | null; guide?: SnapGuide } {
  if (!movers.length || (!cfg.grid && !cfg.markup && !cfg.content)) {
    return { dx, dy, kind: null, at: null };
  }
  let best: { cx: number; cy: number; d2: number; kind: SnapKind; at: Point; guide?: SnapGuide } | null = null;

  // MARKUP / CONTENT: any characteristic point of the moved geometry may latch
  // onto any target — "drop this corner on that corner" is exactly the point.
  if (cfg.markup || cfg.content) {
    const pointCfg: SnapConfig = { ...cfg, grid: false };
    for (const m of movers) {
      for (const sp of snapPointsOf(m)) {
        const moved = { x: sp.p.x + dx, y: sp.p.y + dy };
        const res = snapPoint(moved, pointCfg, candidates, contentPoints);
        if (!res.snapped || !res.kind) continue;
        const cx = res.point.x - moved.x;
        const cy = res.point.y - moved.y;
        const d2 = cx * cx + cy * cy;
        if (!best || d2 < best.d2) best = { cx, cy, d2, kind: res.kind, at: res.point, guide: res.guide };
      }
    }
  }

  // GRID: one reference point only — the min corner of everything being moved.
  //
  // Offering every characteristic point here looks appealing but makes grid
  // dragging inert: with nine candidates per markup, one is almost always
  // ALREADY sitting on a grid line, so the best correction is zero and the
  // object never moves onto the lattice. A single reference gives the discrete,
  // predictable stepping a grid is for.
  if (cfg.grid && cfg.spacing > 0 && !best) {
    let minX = Infinity;
    let minY = Infinity;
    for (const m of movers) {
      const b = markupBounds(m);
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
    }
    if (Number.isFinite(minX)) {
      const moved = { x: minX + dx, y: minY + dy };
      const res = snapPoint(moved, { ...cfg, markup: false, content: false }, [], []);
      if (res.snapped) {
        return { dx: dx + (res.point.x - moved.x), dy: dy + (res.point.y - moved.y), kind: "grid", at: res.point };
      }
    }
  }

  if (!best) return { dx, dy, kind: null, at: null };
  const b = best as { cx: number; cy: number; kind: SnapKind; at: Point; guide?: SnapGuide };
  return { dx: dx + b.cx, dy: dy + b.cy, kind: b.kind, at: b.at, guide: b.guide };
}

/** The characteristic points of one markup that are worth snapping to. */
export function snapPointsOf(m: Markup): { p: Point; kind: SnapKind }[] {
  const out: { p: Point; kind: SnapKind }[] = [];
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  switch (m.type) {
    case "line":
    case "length": {
      const a = { x: m.x1, y: m.y1 };
      const b = { x: m.x2, y: m.y2 };
      out.push({ p: a, kind: "end" }, { p: b, kind: "end" }, { p: mid(a, b), kind: "mid" });
      break;
    }
    case "arrow": {
      const a = { x: m.x1, y: m.y1 };
      const b = { x: m.x2, y: m.y2 };
      out.push({ p: a, kind: "end" }, { p: b, kind: "end" });
      for (const w of m.waypoints ?? []) out.push({ p: w, kind: "corner" });
      for (const br of m.branches ?? []) for (const w of br) out.push({ p: w, kind: "corner" });
      break;
    }
    case "polyline":
    case "polygon":
    case "pen":
    case "polylength":
    case "area": {
      const pts = m.points;
      const closed = m.type === "polygon" || m.type === "area" || (m.type === "polylength" && m.closed);
      pts.forEach((p, i) => {
        out.push({ p, kind: i === 0 || i === pts.length - 1 ? "end" : "corner" });
        const next = pts[i + 1] ?? (closed ? pts[0] : null);
        if (next) out.push({ p: mid(p, next), kind: "mid" });
      });
      break;
    }
    case "ellipse":
      out.push({ p: { x: m.cx, y: m.cy }, kind: "center" });
      break;
    case "count":
      out.push({ p: { x: m.x, y: m.y }, kind: "center" });
      break;
    default: {
      // Everything box-shaped: four corners, four edge midpoints, the centre.
      const b = markupBounds(m);
      const l = b.minX, r = b.maxX, bo = b.minY, t = b.maxY;
      out.push(
        { p: { x: l, y: bo }, kind: "corner" },
        { p: { x: r, y: bo }, kind: "corner" },
        { p: { x: r, y: t }, kind: "corner" },
        { p: { x: l, y: t }, kind: "corner" },
        { p: { x: (l + r) / 2, y: bo }, kind: "mid" },
        { p: { x: (l + r) / 2, y: t }, kind: "mid" },
        { p: { x: l, y: (bo + t) / 2 }, kind: "mid" },
        { p: { x: r, y: (bo + t) / 2 }, kind: "mid" },
        { p: { x: (l + r) / 2, y: (bo + t) / 2 }, kind: "center" },
      );
      break;
    }
  }
  return out;
}

/**
 * The line SEGMENTS a markup contributes as guidelines.
 *
 * ⚠ Deliberately the markup's OWN edges, in its own coordinates — a rectangle
 * gives four, a polyline gives one per span, a line gives one. Nothing here
 * invents an axis the drawing does not contain.
 *
 * ⚠⚠ An ELLIPSE contributes none, and that is a decision rather than an
 * oversight: it has no straight edge. Offering its bounding box would snap the
 * user to a rectangle that is not drawn anywhere and that they cannot see —
 * the guideline would be a line through empty paper. A `count` marker is a
 * point and contributes none for the same reason.
 */
export function guideLinesOf(m: Markup): SnapGuide[] {
  const out: SnapGuide[] = [];
  const seg = (a: Point, b: Point) => {
    // ⚠ A zero-length edge has no direction, so it defines no line. Without this
    // the projection below divides by zero and returns NaN — a "snap" to
    // nowhere, which reads as the point vanishing.
    if (Math.abs(a.x - b.x) > 1e-9 || Math.abs(a.y - b.y) > 1e-9) out.push({ a, b });
  };

  switch (m.type) {
    case "line":
    case "length":
      seg({ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 });
      break;
    case "arrow": {
      const chain = [{ x: m.x1, y: m.y1 }, ...(m.waypoints ?? []), { x: m.x2, y: m.y2 }];
      for (let i = 0; i < chain.length - 1; i++) seg(chain[i], chain[i + 1]);
      break;
    }
    case "polyline":
    case "polygon":
    case "pen":
    case "polylength":
    case "area": {
      const pts = m.points;
      const closed = m.type === "polygon" || m.type === "area" || (m.type === "polylength" && m.closed);
      for (let i = 0; i < pts.length - 1; i++) seg(pts[i], pts[i + 1]);
      if (closed && pts.length > 2) seg(pts[pts.length - 1], pts[0]);
      break;
    }
    case "ellipse":
    case "count":
      break;
    default: {
      const b = markupBounds(m);
      const l = b.minX, r = b.maxX, bo = b.minY, t = b.maxY;
      seg({ x: l, y: bo }, { x: r, y: bo });
      seg({ x: r, y: bo }, { x: r, y: t });
      seg({ x: r, y: t }, { x: l, y: t });
      seg({ x: l, y: t }, { x: l, y: bo });
      break;
    }
  }
  return out;
}

/**
 * Where `p` lands on the infinite line through `g`, and how far it had to move.
 *
 * ⚠ The INFINITE line, not the segment: a point beyond an edge's end still
 * aligns with it, which is the whole reason a guideline is more useful than the
 * endpoint snapping that already exists.
 */
export function projectOntoGuide(p: Point, g: SnapGuide): { point: Point; dist: number } | null {
  const vx = g.b.x - g.a.x;
  const vy = g.b.y - g.a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 <= 0) return null;
  const t = ((p.x - g.a.x) * vx + (p.y - g.a.y) * vy) / len2;
  const q = { x: g.a.x + t * vx, y: g.a.y + t * vy };
  return { point: q, dist: Math.hypot(q.x - p.x, q.y - p.y) };
}

/**
 * Snap `p`. `candidates` are the markups on the current page (already filtered
 * by the caller — hidden/locked markups and the markup being dragged should not
 * be offered as targets). `contentPoints` carries tier-3 vector geometry when
 * available.
 *
 * Markup/content points win over the grid when both are in range: latching onto
 * real drawing geometry is almost always what was meant, and a grid hit is
 * everywhere so it would otherwise always shadow the more specific target.
 */
export function snapPoint(
  p: Point,
  cfg: SnapConfig,
  candidates: readonly Markup[] = [],
  contentPoints: readonly Point[] = [],
  contentSegments: readonly ContentSegment[] = [],
): SnapResult {
  if (!cfg.grid && !cfg.markup && !cfg.content) return NO_SNAP(p);
  const tol2 = cfg.tolerance * cfg.tolerance;

  let best: { p: Point; kind: SnapKind; d2: number } | null = null;
  const consider = (q: Point, kind: SnapKind) => {
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= tol2 && (!best || d2 < best.d2)) best = { p: q, kind, d2 };
  };

  if (cfg.markup) for (const m of candidates) for (const s of snapPointsOf(m)) consider(s.p, s.kind);
  if (cfg.content) for (const q of contentPoints) consider(q, "content");

  if (best) {
    const b = best as { p: Point; kind: SnapKind };
    return { point: b.p, kind: b.kind, snapped: true };
  }

  // Computed vector & markup segment intersections (strictly below exact vertices, above guides/grid).
  const segs: ContentSegment[] = [];
  if (cfg.markup) {
    for (const m of candidates) for (const g of guideLinesOf(m)) segs.push(g);
  }
  if (cfg.content && contentSegments.length > 0) {
    for (const s of contentSegments) segs.push(s);
  }
  if (segs.length >= 2) {
    const cap = Math.min(segs.length, 40);
    for (let i = 0; i < cap; i++) {
      for (let j = i + 1; j < cap; j++) {
        const hit = segmentIntersection(segs[i]!, segs[j]!);
        if (hit) consider(hit, "intersection");
      }
    }
    if (best) {
      const b = best as { p: Point; kind: SnapKind };
      return { point: b.p, kind: b.kind, snapped: true };
    }
  }

  /**
   * GUIDELINES — §533's second behaviour.
   *
   * ⚠⚠ Strictly BELOW the characteristic points above and ABOVE the grid below,
   * and the order is the same argument the file already makes for points over
   * grid: a point is the most specific target, a guideline is real drawing
   * geometry, and the grid is everywhere. Put guides first and a corner could
   * never be hit — the corner lies ON two of its own guidelines, at distance
   * zero, so the guide would shadow it every time.
   */
  if (cfg.markup) {
    let bestGuide: { p: Point; g: SnapGuide; d: number } | null = null;
    for (const m of candidates) {
      for (const g of guideLinesOf(m)) {
        const hit = projectOntoGuide(p, g);
        if (!hit || hit.dist > cfg.tolerance) continue;
        if (!bestGuide || hit.dist < bestGuide.d) bestGuide = { p: hit.point, g, d: hit.dist };
      }
    }
    if (bestGuide) return { point: bestGuide.p, kind: "guide", snapped: true, guide: bestGuide.g };
  }

  if (cfg.grid && cfg.spacing > 0) {
    // PER-AXIS, not to the nearest intersection. A point is usually near a grid
    // LINE without being near a crossing, and requiring a crossing would leave
    // snapping inert most of the time. Each axis latches independently, which is
    // what every CAD grid does — and it still yields the intersection when the
    // point is near one.
    const gx = Math.round(p.x / cfg.spacing) * cfg.spacing;
    const gy = Math.round(p.y / cfg.spacing) * cfg.spacing;
    const hitX = Math.abs(gx - p.x) <= cfg.tolerance;
    const hitY = Math.abs(gy - p.y) <= cfg.tolerance;
    if (hitX || hitY) {
      return { point: { x: hitX ? gx : p.x, y: hitY ? gy : p.y }, kind: "grid", snapped: true };
    }
  }

  return NO_SNAP(p);
}

export interface PolarOrOrthoOptions {
  /** Strictly constrain to 0° / 90° / 180° / 270° (takes precedence over polar). */
  ortho: boolean;
  /** Snap cursor ray to multiples of `incrementDeg` when within `snapToleranceDeg`. */
  polar: boolean;
  /** Polar angle increment in degrees (typically 15, 30, 45, or 90). */
  incrementDeg: number;
  /** Catch half-angle around each polar ray in degrees (default 6°). */
  snapToleranceDeg?: number;
}

export interface PolarOrOrthoResult {
  point: Point;
  snapped: boolean;
  angleDeg?: number;
  guide?: SnapGuide;
}

/**
 * Constrain a drawn point relative to an `anchor` using Ortho (90° hard lock)
 * or Polar Tracking (soft snap to multiples of `incrementDeg` with a guide ray).
 */
export function snapPolarOrOrtho(
  p: Point,
  anchor: Point,
  opts: PolarOrOrthoOptions,
): PolarOrOrthoResult {
  const dx = p.x - anchor.x;
  const dy = p.y - anchor.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) return { point: p, snapped: false };

  const rawRad = Math.atan2(dy, dx);
  const rawDeg = ((rawRad * 180) / Math.PI + 360) % 360;

  if (opts.ortho) {
    const snappedDeg = (Math.round(rawDeg / 90) * 90) % 360;
    const rad = (snappedDeg * Math.PI) / 180;
    const point = { x: anchor.x + Math.cos(rad) * dist, y: anchor.y + Math.sin(rad) * dist };
    const ext = Math.max(dist, 200);
    return {
      point,
      snapped: true,
      angleDeg: snappedDeg,
      guide: { a: anchor, b: { x: anchor.x + Math.cos(rad) * ext, y: anchor.y + Math.sin(rad) * ext } },
    };
  }

  if (opts.polar && opts.incrementDeg > 0) {
    const inc = opts.incrementDeg;
    const tol = opts.snapToleranceDeg ?? 6;
    const nearest = Math.round(rawDeg / inc) * inc;
    const diff = Math.abs(rawDeg - nearest);
    if (diff <= tol || Math.abs(diff - 360) <= tol) {
      const snappedDeg = ((nearest % 360) + 360) % 360;
      const rad = (snappedDeg * Math.PI) / 180;
      const point = { x: anchor.x + Math.cos(rad) * dist, y: anchor.y + Math.sin(rad) * dist };
      const ext = Math.max(dist, 200);
      return {
        point,
        snapped: true,
        angleDeg: snappedDeg,
        guide: { a: anchor, b: { x: anchor.x + Math.cos(rad) * ext, y: anchor.y + Math.sin(rad) * ext } },
      };
    }
  }

  return { point: p, snapped: false };
}

export interface ObjectTrackingResult {
  point: Point;
  snapped: boolean;
  guides: SnapGuide[];
  hitKind?: "guide" | "extension" | "perpendicular" | "tangent";
}

export interface ObjectTrackingOptions {
  anchor?: Point | null;
  extension?: boolean;
  perpendicular?: boolean;
  tangent?: boolean;
}

/** Compute exact tangent contact points from external point `anchor` to an axis-aligned ellipse. */
function ellipseTangentPoints(anchor: Point, cx: number, cy: number, rx: number, ry: number): Point[] {
  if (!(rx > 1e-6) || !(ry > 1e-6)) return [];
  const ux = (anchor.x - cx) / rx;
  const uy = (anchor.y - cy) / ry;
  const d = Math.hypot(ux, uy);
  if (!(d > 1 + 1e-6)) return [];
  const baseAngle = Math.atan2(uy, ux);
  const delta = Math.acos(1 / d);
  return [baseAngle + delta, baseAngle - delta].map((th) => ({
    x: cx + rx * Math.cos(th),
    y: cy + ry * Math.sin(th),
  }));
}

/**
 * Ortho Track / Object-Snap Tracking (OTRACK):
 * - Projects horizontal (`y = q.y`) and vertical (`x = q.x`) alignment rays from
 *   nearby markups' characteristic points.
 * - Optionally projects infinite **extension** rays from nearby segment edges,
 *   **perpendicular** foot points from `opts.anchor` onto nearby edges, and
 *   **tangent** contact points from `opts.anchor` to nearby ellipses/circles.
 */
export function snapObjectTracking(
  p: Point,
  candidates: readonly Markup[],
  tolerance: number,
  opts?: ObjectTrackingOptions,
): ObjectTrackingResult {
  if (!candidates.length || tolerance <= 0) {
    return { point: p, snapped: false, guides: [] };
  }

  const anchor = opts?.anchor ?? null;

  // 1. High-priority perpendicular & tangent snaps when an anchor point is active.
  if (anchor && opts?.perpendicular) {
    let bestPerp: { pt: Point; dist: number; guide: SnapGuide } | null = null;
    for (const m of candidates) {
      for (const g of guideLinesOf(m)) {
        const footHit = projectOntoGuide(anchor, g);
        if (!footHit) continue;
        const foot = footHit.point;
        const d = Math.hypot(p.x - foot.x, p.y - foot.y);
        if (d <= tolerance && (!bestPerp || d < bestPerp.dist)) {
          bestPerp = {
            pt: foot,
            dist: d,
            guide: { a: anchor, b: foot, kind: "perpendicular" },
          };
        }
      }
    }
    if (bestPerp) {
      return {
        point: bestPerp.pt,
        snapped: true,
        guides: [bestPerp.guide],
        hitKind: "perpendicular",
      };
    }
  }

  if (anchor && opts?.tangent) {
    let bestTan: { pt: Point; dist: number; guide: SnapGuide } | null = null;
    for (const m of candidates) {
      if (m.type !== "ellipse") continue;
      for (const tp of ellipseTangentPoints(anchor, m.cx, m.cy, m.rx, m.ry)) {
        const d = Math.hypot(p.x - tp.x, p.y - tp.y);
        if (d <= tolerance && (!bestTan || d < bestTan.dist)) {
          bestTan = {
            pt: tp,
            dist: d,
            guide: { a: anchor, b: tp, kind: "tangent" },
          };
        }
      }
    }
    if (bestTan) {
      return {
        point: bestTan.pt,
        snapped: true,
        guides: [bestTan.guide],
        hitKind: "tangent",
      };
    }
  }

  // 2. Classic orthogonal alignment tracking (H/V rays from snap points).
  let bestX: { x: number; dist: number; from: Point } | null = null;
  let bestY: { y: number; dist: number; from: Point } | null = null;

  for (const m of candidates) {
    for (const { p: q } of snapPointsOf(m)) {
      const dx = Math.abs(q.x - p.x);
      if (dx <= tolerance && (!bestX || dx < bestX.dist)) {
        bestX = { x: q.x, dist: dx, from: q };
      }
      const dy = Math.abs(q.y - p.y);
      if (dy <= tolerance && (!bestY || dy < bestY.dist)) {
        bestY = { y: q.y, dist: dy, from: q };
      }
    }
  }

  if (bestX || bestY) {
    const point: Point = {
      x: bestX ? bestX.x : p.x,
      y: bestY ? bestY.y : p.y,
    };
    const guides: SnapGuide[] = [];
    if (bestX) {
      guides.push({ a: bestX.from, b: { x: bestX.x, y: point.y === bestX.from.y ? point.y + 100 : point.y }, kind: "ortho" });
    }
    if (bestY) {
      guides.push({ a: bestY.from, b: { x: point.x === bestY.from.x ? point.x + 100 : point.x, y: bestY.y }, kind: "ortho" });
    }
    return { point, snapped: true, guides, hitKind: "guide" };
  }

  // 3. Extension rays along angled/arbitrary markup edges.
  if (opts?.extension) {
    let bestExt: { pt: Point; dist: number; guide: SnapGuide } | null = null;
    for (const m of candidates) {
      for (const g of guideLinesOf(m)) {
        const projHit = projectOntoGuide(p, g);
        if (!projHit) continue;
        const proj = projHit.point;
        const d = Math.hypot(p.x - proj.x, p.y - proj.y);
        if (d <= tolerance && (!bestExt || d < bestExt.dist)) {
          bestExt = {
            pt: proj,
            dist: d,
            guide: { a: g.a, b: proj, kind: "extension" },
          };
        }
      }
    }
    if (bestExt) {
      return {
        point: bestExt.pt,
        snapped: true,
        guides: [bestExt.guide],
        hitKind: "extension",
      };
    }
  }

  return { point: p, snapped: false, guides: [] };
}
