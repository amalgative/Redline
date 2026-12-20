import type { Markup, Point } from "../scene/markup";

import {
  arcPoints,
  arrowBranchChain,
  calloutFramePoints,
  calloutLeaderChain,
  lengthDimPoints,
  markupBounds,
  markupCenter,
  markupRotation,
  polyChain,
  rotatePoint,
} from "../scene/markup";

export type { Point };

/** Shortest distance from point p to segment a-b. */
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Shortest distance from p to a polyline chain (optionally closed). */
function distanceToChain(p: Point, pts: Point[], closed: boolean): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(p.x - pts[0].x, p.y - pts[0].y);
  let min = Infinity;
  const n = pts.length;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    min = Math.min(min, distanceToSegment(p, pts[i], pts[(i + 1) % n]));
  }
  return min;
}

/** Ray-casting point-in-polygon test. */
function pointInPolygon(p: Point, pts: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersect =
      yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Is point p on/inside markup m within tolerance `tol` (canonical units)? */
export function hitTestMarkup(
  m: Markup,
  p: Point,
  tol: number,
  /** Resolves an ATTACHED leader's target so the grabbable leader is the one
   *  actually drawn (engine/scene/markup `calloutLeaderChain`). */
  resolve?: (id: string) => Markup | undefined,
): boolean {
  // For a rotated markup, test in its local (unrotated) frame.
  const rot = markupRotation(m);
  if (rot) p = rotatePoint(p, markupCenter(m), -rot);
  // AABB quick-reject in local space (skip attached callouts whose resolved
  // leader extends dynamically, and curved polylines/polygons whose arcs
  // can bow outside vertex bounds).
  const skipQuickReject =
    (m.type === "callout" && Boolean(m.leaderAttach?.some(Boolean))) ||
    ((m.type === "polyline" || m.type === "polygon") && m.points.some((v) => v.arc));
  if (!skipQuickReject) {
    const b = markupBounds(m);
    if (p.x < b.minX - tol || p.x > b.maxX + tol || p.y < b.minY - tol || p.y > b.maxY + tol) {
      return false;
    }
  }
  switch (m.type) {
    case "redaction":
    case "rectangle": {
      const b = markupBounds(m);
      if (m.fillColor) {
        return (
          p.x >= b.minX - tol &&
          p.x <= b.maxX + tol &&
          p.y >= b.minY - tol &&
          p.y <= b.maxY + tol
        );
      }
      const corners: Point[] = [
        { x: b.minX, y: b.minY },
        { x: b.maxX, y: b.minY },
        { x: b.maxX, y: b.maxY },
        { x: b.minX, y: b.maxY },
      ];
      for (let i = 0; i < 4; i++) {
        if (distanceToSegment(p, corners[i], corners[(i + 1) % 4]) <= tol) return true;
      }
      return false;
    }
    case "ellipse": {
      const rx = Math.max(Math.abs(m.rx), 1e-6);
      const ry = Math.max(Math.abs(m.ry), 1e-6);
      const nx = (p.x - m.cx) / rx;
      const ny = (p.y - m.cy) / ry;
      const d = Math.sqrt(nx * nx + ny * ny);
      const band = tol / Math.min(rx, ry);
      return m.fillColor ? d <= 1 + band : Math.abs(d - 1) <= band;
    }
    case "arrow": {
      if (distanceToChain(p, [{ x: m.x1, y: m.y1 }, ...(m.waypoints ?? []), { x: m.x2, y: m.y2 }], false) <= tol) return true;
      return (m.branches ?? []).some((_, bi) => distanceToChain(p, arrowBranchChain(m, bi), false) <= tol);
    }
    case "line":
    case "length":
      return distanceToSegment(p, { x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 }) <= tol;
    case "lengthdim": {
      const { a, b, ap, bp } = lengthDimPoints(m);
      // Grabbable on the dimension line or either witness line.
      return (
        distanceToSegment(p, ap, bp) <= tol ||
        distanceToSegment(p, a, ap) <= tol ||
        distanceToSegment(p, b, bp) <= tol
      );
    }
    case "arc":
      return distanceToChain(p, arcPoints(m), false) <= tol;
    case "polyline":
    case "pen":
      return distanceToChain(p, polyChain(m), false) <= tol;
    case "polylength":
      return distanceToChain(p, m.points, m.closed) <= tol;
    case "polygon":
      if (m.fillColor && pointInPolygon(p, polyChain(m))) return true;
      return distanceToChain(p, polyChain(m), true) <= tol;
    case "area":
      // Area markups are always shaded → their interior is grabbable.
      if (pointInPolygon(p, m.points)) return true;
      return distanceToChain(p, m.points, true) <= tol;
    case "text":
    case "count":
    case "highlight":
    case "symbol":
    case "image":
    // ⚠ A window is grabbable ANYWHERE inside, unlike an unfilled rectangle
    // (which is edge-only just above). A viewport is a solid thing on the sheet
    // and its middle is where anyone will aim to drag it.
    case "model3d":
    // §141 — a legend is a solid box on the sheet; grab it anywhere, as a 3D window.
    case "legend":
    case "note":
    case "flag": {
      const b = markupBounds(m);
      return (
        p.x >= b.minX - tol && p.x <= b.maxX + tol && p.y >= b.minY - tol && p.y <= b.maxY + tol
      );
    }
    case "callout": {
      // Grabbable anywhere on the FRAME, or along any leader (box edge → tip).
      // Point-in-polygon rather than a box test, so a triangle callout isn't
      // grabbable in the empty corners beside its apex — and its edge is
      // grabbable within tolerance the same way every other outline is.
      const frame = calloutFramePoints(m);
      if (pointInPolygon(p, frame) || distanceToChain(p, frame, true) <= tol) return true;
      return m.leaders.some((_, li) => distanceToChain(p, calloutLeaderChain(m, li, resolve), false) <= tol);
    }
  }
}
