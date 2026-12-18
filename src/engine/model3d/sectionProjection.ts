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

export interface SectionCutProjectionResult {
  segmentsCount: number;
  elementsCount: number;
  cutElevation: number;
  markups: Markup[];
}

function rgbToHex(c: readonly [number, number, number]): string {
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return `#${byte(c[0])}${byte(c[1])}${byte(c[2])}`;
}

/**
 * Resolve the horizontal cut elevation (Three.js Y-up coordinate) from the
 * active SectionState, falling back to 50% of the model bounding box when no
 * active Y cut is below 99.5%.
 */
export function resolveSectionCutElevation(box: Box3 | null, section: SectionState): number {
  if (!box) return 0;
  const span = Math.max(0.0001, box.max[1] - box.min[1]);
  const pct =
    section.yEnabled && section.yPct < 99.5
      ? Math.max(0, Math.min(100, section.yPct))
      : section.boxEnabled && section.maxYPct !== undefined && section.maxYPct < 99.5
        ? Math.max(0, Math.min(100, section.maxYPct))
        : 50;
  return box.min[1] + (span * pct) / 100;
}

function intersectEdgeY(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cutY: number,
): [number, number] | null {
  const da = ay - cutY;
  const db = by - cutY;
  if ((da > 0 && db > 0) || (da < 0 && db < 0)) return null;
  if (Math.abs(da - db) < 1e-9) return null;
  const t = da / (da - db);
  if (t < -1e-6 || t > 1 + 1e-6) return null;
  const tc = Math.max(0, Math.min(1, t));
  const x = ax + (bx - ax) * tc;
  const z = az + (bz - az) * tc;
  // Plan view aligns Three.js (x, -z) with canonical PDF (x, y-up).
  return [x, -z];
}

/**
 * Intersect triangle mesh parts against a horizontal plane at the active
 * section-cut elevation and project the resulting 2D linework onto a target
 * PDF sheet inside `[marginPt .. pageSize - marginPt]`.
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
}): SectionCutProjectionResult {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of opts.parts) {
    for (let i = 1; i < p.positions.length; i += 3) {
      const y = p.positions[i]!;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const effectiveBox: Box3 | null =
    opts.box ??
    (Number.isFinite(minY) && Number.isFinite(maxY)
      ? { min: [-1, minY, -1], max: [1, maxY, 1] }
      : null);
  const cutY = resolveSectionCutElevation(effectiveBox, opts.section);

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
      const e01 = intersectEdgeY(pos[i0]!, pos[i0 + 1]!, pos[i0 + 2]!, pos[i1]!, pos[i1 + 1]!, pos[i1 + 2]!, cutY);
      const e12 = intersectEdgeY(pos[i1]!, pos[i1 + 1]!, pos[i1 + 2]!, pos[i2]!, pos[i2 + 1]!, pos[i2 + 2]!, cutY);
      const e20 = intersectEdgeY(pos[i2]!, pos[i2 + 1]!, pos[i2 + 2]!, pos[i0]!, pos[i0 + 1]!, pos[i0 + 2]!, cutY);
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
      cutElevation: Number(cutY.toFixed(3)),
      markups: [],
    };
  }

  let sMinX = Infinity;
  let sMaxX = -Infinity;
  let sMinY = Infinity;
  let sMaxY = -Infinity;
  for (const s of rawSegs) {
    sMinX = Math.min(sMinX, s.ax, s.bx);
    sMaxX = Math.max(sMaxX, s.ax, s.bx);
    sMinY = Math.min(sMinY, s.ay, s.by);
    sMaxY = Math.max(sMaxY, s.ay, s.by);
  }

  const margin = Math.max(12, opts.marginPt ?? 48);
  const availW = Math.max(40, opts.pageSize.width - margin * 2);
  const availH = Math.max(40, opts.pageSize.height - margin * 2);
  const spanX = Math.max(1e-4, sMaxX - sMinX);
  const spanY = Math.max(1e-4, sMaxY - sMinY);
  const scale = Math.min(availW / spanX, availH / spanY);
  const ox = margin + (availW - spanX * scale) / 2;
  const oy = margin + (availH - spanY * scale) / 2;

  const now = Date.now();
  const markups: LineMarkup[] = rawSegs.map((s) => ({
    id: newId(),
    type: "line",
    page: opts.page,
    layerId: opts.layerId,
    author: opts.author,
    createdAt: now,
    subject: `Section Cut — ${s.name}`,
    comments: `Projected @ Y=${cutY.toFixed(2)}`,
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
    cutElevation: Number(cutY.toFixed(3)),
    markups,
  };
}
