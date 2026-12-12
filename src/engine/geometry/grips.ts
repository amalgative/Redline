import type { Markup } from "../scene/markup";
import {
  arrowBranchPointRefs,
  calloutLeaderPointRefs,
  isRotatable,
  lengthDimLabelAnchor,
  lengthDimPoints,
  markupBounds,
  markupRotation,
  measureLabelAnchor,
  rotatePoint,
} from "../scene/markup";
import type { Point } from "./hitTest";

/** Handle identifiers. 8-box for area shapes; endpoints for lines; `label` = the
 *  draggable Length Dimension label handle; `offset` = its dimension-line offset;
 *  `rotate` = the rotation handle; `v${i}` = the i-th vertex of a poly markup. */
export type GripKind =
  | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "p1" | "p2" | "label" | "offset" | "mid" | "rotate"
  | `v${number}` // poly vertex
  | `L${number}` // callout leader point (flat index across all leaders)
  | `w${number}` // arrow bend (waypoint)
  | `B${number}`; // arrow branch point (flat index across all branches)

export interface Grip {
  kind: GripKind;
  x: number; // canonical
  y: number;
  /**
   * §722: this poly vertex is an ARC, not a corner. Drawn as a circle rather
   * than a square, the way `rotate` already distinguishes itself in the same
   * loop.
   *
   * ⚠ A FLAG rather than a new `GripKind`. The drag code parses `v${i}` to know
   * which vertex it is holding; an `a${i}` kind would have to be parsed
   * everywhere `v` is, and one missed site is a grip you can see and cannot
   * drag.
   */
  arc?: boolean;
}

/** Editing handles for a markup, in canonical coordinates. Rotatable markups
 *  gain a rotation handle, and all handles are rotated to match the markup's
 *  current display rotation. */
export function markupGrips(m: Markup): Grip[] {
  const base = baseGrips(m);
  if (!isRotatable(m)) return base;
  // A rotation handle above the (unrotated) top-centre edge.
  const b = markupBounds(m);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const off = Math.max(15, (b.maxY - b.minY) * 0.25);
  const grips: Grip[] = [...base, { kind: "rotate", x: cx, y: b.maxY + off }];
  const rot = markupRotation(m);
  if (!rot) return grips;
  const c = { x: cx, y: cy };
  return grips.map((g) => {
    const r = rotatePoint({ x: g.x, y: g.y }, c, rot);
    return { ...g, x: r.x, y: r.y };
  });
}

function baseGrips(m: Markup): Grip[] {
  // A count marker is a point — no resize handles (move only).
  if (m.type === "count") return [];
  if (m.type === "lengthdim") {
    // Measured endpoints + an offset handle on the dimension line (drag to set how
    // far the ticks sit from the measured points) + a draggable label handle.
    const la = lengthDimLabelAnchor(m);
    const { ap } = lengthDimPoints(m);
    const grips: Grip[] = [
      { kind: "p1", x: m.x1, y: m.y1 },
      { kind: "p2", x: m.x2, y: m.y2 },
      { kind: "offset", x: ap.x, y: ap.y },
    ];
    // ⚠ Caption off (§952) → no label drawn → nothing to drag. See the poly
    // branch below for why an orphan label grip is worse than a missing one.
    if (m.showTotalLabel !== false) grips.push({ kind: "label", x: la.x, y: la.y });
    return grips;
  }
  // A highlight edits like a line: two grips at the ends of its centre-line (the
  // long axis), so an angled highlight has just two handles that match it.
  if (m.type === "highlight") {
    const cx = m.x + m.width / 2;
    const cy = m.y + m.height / 2;
    const rot = m.rotation ?? 0;
    const ux = Math.cos(rot);
    const uy = Math.sin(rot);
    const half = m.width / 2;
    return [
      { kind: "p1", x: cx - ux * half, y: cy - uy * half },
      { kind: "p2", x: cx + ux * half, y: cy + uy * half },
    ];
  }
  if (m.type === "line" || m.type === "arrow" || m.type === "length") {
    const grips: Grip[] = [
      { kind: "p1", x: m.x1, y: m.y1 },
      { kind: "p2", x: m.x2, y: m.y2 },
    ];
    // An Arrow can carry bend points (waypoints) + branch points — one grip each.
    if (m.type === "arrow") {
      (m.waypoints ?? []).forEach((pt, i) => grips.push({ kind: `w${i}` as GripKind, x: pt.x, y: pt.y }));
      arrowBranchPointRefs(m).forEach((ref, i) => {
        const pt = m.branches![ref.branch][ref.pt];
        grips.push({ kind: `B${i}` as GripKind, x: pt.x, y: pt.y });
      });
    }
    // A Length carries a draggable value/note label — unless its caption is off.
    if (m.type === "length" && m.showTotalLabel !== false) {
      const la = measureLabelAnchor(m);
      if (la) grips.push({ kind: "label", x: la.x, y: la.y });
    }
    return grips;
  }
  // Callout: 8 box handles + a grip on every leader point (last = arrow tip).
  if (m.type === "callout") {
    const minX = m.x;
    const minY = m.y;
    const maxX = m.x + m.width;
    const maxY = m.y + m.height;
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    const grips: Grip[] = [
      { kind: "nw", x: minX, y: maxY },
      { kind: "n", x: midX, y: maxY },
      { kind: "ne", x: maxX, y: maxY },
      { kind: "e", x: maxX, y: midY },
      { kind: "se", x: maxX, y: minY },
      { kind: "s", x: midX, y: minY },
      { kind: "sw", x: minX, y: minY },
      { kind: "w", x: minX, y: midY },
    ];
    calloutLeaderPointRefs(m).forEach((ref, i) => {
      const pt = m.leaders[ref.leader][ref.pt];
      grips.push({ kind: `L${i}` as GripKind, x: pt.x, y: pt.y });
    });
    return grips;
  }
  // Arc: two endpoints + the through-point that sets the curvature.
  if (m.type === "arc") {
    return [
      { kind: "p1", x: m.x1, y: m.y1 },
      { kind: "p2", x: m.x2, y: m.y2 },
      { kind: "mid", x: m.mx, y: m.my },
    ];
  }
  // Poly markups edit by vertex (corner grips), not a bounding box; measurement
  // polys also get a draggable value/note label when the overall label is shown.
  if (m.type === "polylength" || m.type === "area" || m.type === "polygon" || m.type === "polyline") {
    const grips: Grip[] = m.points.map((pt, i) => ({
      kind: `v${i}` as GripKind,
      x: pt.x,
      y: pt.y,
      // ⚠ Only polyline/polygon carry `arc`; on a measurement poly the field
      // does not exist and this is undefined, which is the corner rendering.
      ...((pt as { arc?: boolean }).arc ? { arc: true } : {}),
    }));
    if (m.type === "polylength" || m.type === "area") {
      // ⚠ Both conditions, and they are independent: an area needs 3 points
      // before it HAS a label to drag, and either type can have its caption
      // (§952 `/Cap` → `showTotalLabel`) switched off. Until 2026-08-06 the
      // area branch ignored the caption because `labelText.ts` honoured it only
      // for polylength — now that it applies to every type, dropping the check
      // here would leave a drag grip for a label that is not drawn.
      const showLabel = m.showTotalLabel !== false && (m.type !== "area" || m.points.length >= 3);
      if (showLabel) {
        const la = measureLabelAnchor(m);
        if (la) grips.push({ kind: "label", x: la.x, y: la.y });
      }
    }
    return grips;
  }
  // Rectangle, ellipse, polyline, polygon, pen → bounding-box handles.
  const b = markupBounds(m);
  const midX = (b.minX + b.maxX) / 2;
  const midY = (b.minY + b.maxY) / 2;
  // Names are screen-oriented (n = up); canonical Y-up means up = maxY.
  return [
    { kind: "nw", x: b.minX, y: b.maxY },
    { kind: "n", x: midX, y: b.maxY },
    { kind: "ne", x: b.maxX, y: b.maxY },
    { kind: "e", x: b.maxX, y: midY },
    { kind: "se", x: b.maxX, y: b.minY },
    { kind: "s", x: midX, y: b.minY },
    { kind: "sw", x: b.minX, y: b.minY },
    { kind: "w", x: b.minX, y: midY },
  ];
}

/** Grip under point p within tolerance (canonical units), or null. */
export function gripAt(m: Markup, p: Point, tol: number): GripKind | null {
  for (const g of markupGrips(m)) {
    if (Math.hypot(p.x - g.x, p.y - g.y) <= tol) return g.kind;
  }
  return null;
}
