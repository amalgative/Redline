import type { Point } from "../scene/markup";
import { applyStitch, stitchBounds, type StitchLayout, type StitchTransform } from "./stitch";
import type { DocStitch } from "./stitchDoc";

/**
 * Composing the stitched view (Feature_list.md §279, §1742).
 *
 * Splits into two halves on purpose. This module answers **where everything
 * goes** — pure geometry, no canvas — and the drawing half consumes the plan.
 * The full-fidelity output rasterizes each page and paints its region through
 * the page's transform; that part cannot be verified in this harness at all
 * (HANDOFF trap 11 parks the render loop), so keeping the placement decisions
 * out here means the untestable part is a thin painter and nothing else.
 *
 * ⚠ **Sheets are never scaled.** `solveStitch` refuses a length mismatch
 * because matchlines of different lengths mean different plot scales, and
 * resizing one would corrupt every measurement taken across the join. Nothing
 * here reintroduces a scale factor per page: the only per-page transform is the
 * rigid one the solver produced.
 */

/** One region, placed. Canonical points in COMPOSED space. */
export interface PlacedRegion {
  regionId: string;
  /** 0-based logical page the pixels come from. */
  page: number;
  /** The region's outline on its own sheet — the source to read. */
  source: Point[];
  /** The same outline placed in composed space — where to put it. */
  placed: Point[];
  /**
   * The rigid transform from this sheet's own space into composed space.
   *
   * ⚠ Carried so the RASTER painter can set it on the canvas directly rather
   * than re-deriving it from `source` → `placed`. Re-deriving means recovering a
   * rotation from two point lists, which is fine until a region is a square and
   * the recovered angle is ambiguous by a quarter turn — a sheet placed sideways
   * in a layout that otherwise looks right.
   */
  transform: StitchTransform;
}

/** A matchline, placed — the seam, for drawing and for explaining the layout. */
export interface PlacedSeam {
  matchlineId: string;
  name: string;
  page: number;
  a: Point;
  b: Point;
  /** True when this matchline is paired; an unpaired one is a loose edge. */
  joined: boolean;
}

export interface StitchPlan {
  regions: PlacedRegion[];
  seams: PlacedSeam[];
  /** Composed-space bounds of everything placed, or null when nothing is. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** §1757 — carried through so the painter flattens markups or does not. */
  includeMarkups: boolean;
  /**
   * Pages that carry regions but were not placed by the solver.
   *
   * ⚠ Reported, never silently omitted. An unplaced page contributes nothing to
   * the view, and a composed drawing that is quietly missing a sheet is the
   * single most expensive way this feature can fail: it looks complete.
   */
  droppedPages: number[];
}

/**
 * Build the plan for a composed view.
 *
 * ⚠ A region on an unplaced page is DROPPED and listed, not placed at the
 * identity. Falling back to the identity transform stacks every unplaced sheet
 * on top of the root at the origin, which reads as a garbled overlay rather
 * than as "these sheets have no route into the layout".
 */
export function planStitch(doc: DocStitch, layout: StitchLayout): StitchPlan {
  const regions: PlacedRegion[] = [];
  const dropped = new Set<number>();

  for (const r of doc.regions) {
    const t = layout.placement.get(r.page);
    if (!t) {
      dropped.add(r.page);
      continue;
    }
    regions.push({
      regionId: r.id,
      page: r.page,
      source: r.points,
      placed: r.points.map((p) => applyStitch(t, p)),
      transform: t,
    });
  }

  const paired = new Set<string>();
  for (const p of doc.pairs) {
    paired.add(p.fromId);
    paired.add(p.toId);
  }

  const seams: PlacedSeam[] = [];
  for (const m of doc.matchlines) {
    const t = layout.placement.get(m.page);
    if (!t) continue; // its sheet is not in the view; the page is already listed
    seams.push({
      matchlineId: m.id,
      name: m.name,
      page: m.page,
      a: applyStitch(t, m.a),
      b: applyStitch(t, m.b),
      joined: paired.has(m.id),
    });
  }

  return {
    regions,
    seams,
    // Bounds come from the REGIONS only. A matchline drawn past the edge of the
    // region it belongs to would otherwise pad the view with empty paper.
    bounds: stitchBounds(
      doc.regions.filter((r) => layout.placement.has(r.page)),
      layout,
    ),
    includeMarkups: doc.includeMarkups,
    droppedPages: [...dropped].sort((a, b) => a - b),
  };
}

/** Fit `bounds` into a `w`×`h` box: composed units → preview pixels. */
export interface FitTransform {
  scale: number;
  tx: number;
  ty: number;
}

/**
 * ⚠ ONE scale for both axes, and it is a fit for DISPLAY only — it never
 * reaches the placement. Fitting x and y independently would stretch the view
 * and every angle in it, which on a drawing reads as a real geometric error.
 */
export function fitPlan(
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null,
  w: number,
  h: number,
  pad = 8,
): FitTransform {
  if (!bounds || w <= 0 || h <= 0) return { scale: 1, tx: 0, ty: 0 };
  const bw = Math.max(1e-6, bounds.maxX - bounds.minX);
  const bh = Math.max(1e-6, bounds.maxY - bounds.minY);
  const scale = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
  return {
    scale,
    tx: pad - bounds.minX * scale + ((w - pad * 2) - bw * scale) / 2,
    ty: pad - bounds.minY * scale + ((h - pad * 2) - bh * scale) / 2,
  };
}

/**
 * Composed point → preview pixel.
 *
 * ⚠ Flips Y. Composed space is canonical (Y-UP, as every other geometry in the
 * app); a canvas is Y-DOWN. Skipping the flip mirrors the whole layout about its
 * centre, which on a symmetric set of sheets looks like a plausible arrangement.
 */
export function toPreview(p: Point, f: FitTransform, h: number): Point {
  return { x: p.x * f.scale + f.tx, y: h - (p.y * f.scale + f.ty) };
}
