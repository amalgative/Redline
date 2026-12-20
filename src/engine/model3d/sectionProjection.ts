import { newId, type LineMarkup, type Markup } from "../scene/markup";
import type { Box3 } from "./camera";
import type { IfcMeshPart } from "./ifcGeometry";
import type { SectionState } from "./section";

export interface CutSegment2D {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  nodeId: string;
  name: string;
  color: string;
}

export type SectionCutAxis = "x" | "y" | "z";

export interface SectionCutProjectionResult {
  segmentsCount: number;
  elementsCount: number;
  cutElevation: number;
  axis: SectionCutAxis;
  markups: Markup[];
}

function rgbToHex(c: readonly [number, number, number]): string {
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return `#${byte(c[0])}${byte(c[1])}${byte(c[2])}`;
}

/**
 * Resolve the cut coordinate along the chosen axis (default Y-up) from the
 * active SectionState, falling back to 50% of the model bounding box when no
 * active cut on that axis is below 99.5%.
 */
export function resolveSectionCutElevation(
  box: Box3 | null,
  section: SectionState,
  axis: SectionCutAxis = "y",
): number {
  if (!box) return 0;
  const idx = axis === "x" ? 0 : axis === "z" ? 2 : 1;
  const span = Math.max(0.0001, box.max[idx] - box.min[idx]);
  const en = axis === "x" ? section.xEnabled : axis === "z" ? section.zEnabled : section.yEnabled;
  const axisPct = axis === "x" ? section.xPct : axis === "z" ? section.zPct : section.yPct;
  const boxMaxPct = axis === "x" ? section.maxXPct : axis === "z" ? section.maxZPct : section.maxYPct;
  const pct =
    en && axisPct < 99.5
      ? Math.max(0, Math.min(100, axisPct))
      : section.boxEnabled && boxMaxPct !== undefined && boxMaxPct < 99.5
        ? Math.max(0, Math.min(100, boxMaxPct))
        : 50;
  return box.min[idx] + (span * pct) / 100;
}

function intersectEdgeAxis(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cutVal: number,
  axis: SectionCutAxis,
): [number, number] | null {
  const aCoord = axis === "x" ? ax : axis === "z" ? az : ay;
  const bCoord = axis === "x" ? bx : axis === "z" ? bz : by;
  const da = aCoord - cutVal;
  const db = bCoord - cutVal;
  if ((da > 0 && db > 0) || (da < 0 && db < 0)) return null;
  if (Math.abs(da - db) < 1e-9) return null;
  const t = da / (da - db);
  if (t < -1e-6 || t > 1 + 1e-6) return null;
  const tc = Math.max(0, Math.min(1, t));
  const x = ax + (bx - ax) * tc;
  const y = ay + (by - ay) * tc;
  const z = az + (bz - az) * tc;
  // Plan (Y cut): (x, -z). Section X: (-z, y). Section Z: (x, y).
  if (axis === "x") return [-z, y];
  if (axis === "z") return [x, y];
  return [x, -z];
}

function projectBoxToPlane(box: Box3, axis: SectionCutAxis): { minX: number; maxX: number; minY: number; maxY: number } {
  if (axis === "x") return { minX: -box.max[2], maxX: -box.min[2], minY: box.min[1], maxY: box.max[1] };
  if (axis === "z") return { minX: box.min[0], maxX: box.max[0], minY: box.min[1], maxY: box.max[1] };
  return { minX: box.min[0], maxX: box.max[0], minY: -box.max[2], maxY: -box.min[2] };
}

/**
 * Intersect triangle mesh parts against an active X/Y/Z section plane (default Y)
 * and project the resulting 2D linework onto a target PDF sheet inside
 * `[marginPt .. pageSize - marginPt]`.
 */
export function projectSectionCutTo2D(opts: {
  parts: readonly IfcMeshPart[];
  box?: Box3 | null;
  section: SectionState;
  page: number;
  pageSize: { width: number; height: number };
  layerId: string | null;
  author: string;
  marginPt?: number;
  axis?: SectionCutAxis;
  alignToModelBox?: boolean;
}): SectionCutProjectionResult {
  const axis: SectionCutAxis = opts.axis ?? "y";
  const axisIdx = axis === "x" ? 0 : axis === "z" ? 2 : 1;
  let minC = Infinity;
  let maxC = -Infinity;
  for (const p of opts.parts) {
    for (let i = axisIdx; i < p.positions.length; i += 3) {
      const c = p.positions[i]!;
      if (c < minC) minC = c;
      if (c > maxC) maxC = c;
    }
  }
  const effectiveBox: Box3 | null =
    opts.box ??
    (Number.isFinite(minC) && Number.isFinite(maxC)
      ? {
          min: [axis === "x" ? minC : -1, axis === "y" ? minC : -1, axis === "z" ? minC : -1],
          max: [axis === "x" ? maxC : 1, axis === "y" ? maxC : 1, axis === "z" ? maxC : 1],
        }
      : null);
  const cutVal = resolveSectionCutElevation(effectiveBox, opts.section, axis);

  const rawSegs: CutSegment2D[] = [];
  const elements = new Set<string>();

  for (const part of opts.parts) {
    const pos = part.positions;
    const idx = part.indices;
    const hex = rgbToHex(part.color);
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const i0 = idx[t]! * 3;
      const i1 = idx[t + 1]! * 3;
      const i2 = idx[t + 2]! * 3;
      const pts: [number, number][] = [];
      const e01 = intersectEdgeAxis(pos[i0]!, pos[i0 + 1]!, pos[i0 + 2]!, pos[i1]!, pos[i1 + 1]!, pos[i1 + 2]!, cutVal, axis);
      const e12 = intersectEdgeAxis(pos[i1]!, pos[i1 + 1]!, pos[i1 + 2]!, pos[i2]!, pos[i2 + 1]!, pos[i2 + 2]!, cutVal, axis);
      const e20 = intersectEdgeAxis(pos[i2]!, pos[i2 + 1]!, pos[i2 + 2]!, pos[i0]!, pos[i0 + 1]!, pos[i0 + 2]!, cutVal, axis);
      for (const hit of [e01, e12, e20]) {
        if (!hit) continue;
        if (!pts.some((p) => Math.hypot(p[0] - hit[0], p[1] - hit[1]) < 1e-6)) {
          pts.push(hit);
        }
      }
      if (pts.length >= 2) {
        const [a, b] = [pts[0]!, pts[1]!];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-5) {
          rawSegs.push({
            ax: a[0],
            ay: a[1],
            bx: b[0],
            by: b[1],
            nodeId: part.nodeId,
            name: part.name || part.ifcType,
            color: hex,
          });
          elements.add(part.nodeId);
        }
      }
    }
  }

  if (rawSegs.length === 0) {
    return {
      segmentsCount: 0,
      elementsCount: 0,
      cutElevation: Number(cutVal.toFixed(3)),
      axis,
      markups: [],
    };
  }

  let sMinX = Infinity;
  let sMaxX = -Infinity;
  let sMinY = Infinity;
  let sMaxY = -Infinity;
  if (opts.alignToModelBox && opts.box) {
    const pb = projectBoxToPlane(opts.box, axis);
    sMinX = pb.minX;
    sMaxX = pb.maxX;
    sMinY = pb.minY;
    sMaxY = pb.maxY;
  } else {
    for (const s of rawSegs) {
      sMinX = Math.min(sMinX, s.ax, s.bx);
      sMaxX = Math.max(sMaxX, s.ax, s.bx);
      sMinY = Math.min(sMinY, s.ay, s.by);
      sMaxY = Math.max(sMaxY, s.ay, s.by);
    }
  }

  const margin = Math.max(12, opts.marginPt ?? 48);
  const availW = Math.max(40, opts.pageSize.width - margin * 2);
  const availH = Math.max(40, opts.pageSize.height - margin * 2);
  const spanX = Math.max(1e-4, sMaxX - sMinX);
  const spanY = Math.max(1e-4, sMaxY - sMinY);
  const scale = Math.min(availW / spanX, availH / spanY);
  const ox = margin + (availW - spanX * scale) / 2;
  const oy = margin + (availH - spanY * scale) / 2;
  const axisLabel = axis.toUpperCase();

  const now = Date.now();
  const markups: LineMarkup[] = rawSegs.map((s) => ({
    id: newId(),
    type: "line",
    page: opts.page,
    layerId: opts.layerId,
    author: opts.author,
    createdAt: now,
    subject: `Section Cut — ${s.name}`,
    comments: `Projected @ ${axisLabel}=${cutVal.toFixed(2)}`,
    strokeColor: s.color,
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillColor: "none",
    fillOpacity: 0,
    lineStyle: "solid",
    x1: ox + (s.ax - sMinX) * scale,
    y1: oy + (s.ay - sMinY) * scale,
    x2: ox + (s.bx - sMinX) * scale,
    y2: oy + (s.by - sMinY) * scale,
  }));

  return {
    segmentsCount: markups.length,
    elementsCount: elements.size,
    cutElevation: Number(cutVal.toFixed(3)),
    axis,
    markups,
  };
}
