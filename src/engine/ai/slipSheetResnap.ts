import type { SubpathBounds } from "../geometry/contentPoints.ts";
import type { TextRun } from "../render/PdfRenderer.ts";
import type { AreaMarkup, LengthMarkup, Markup, Point, PolylengthMarkup } from "../scene/markup.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import { resolveCalibration } from "../measure/calibration.ts";

export interface SlipSheetMatch {
  oldPage: number;
  newPage: number;
  sheetKey: string;
  oldLabel: string;
  newLabel: string;
}

export interface SlipSheetMatchResult {
  matched: SlipSheetMatch[];
  added: { page: number; label: string }[];
  removed: { page: number; label: string }[];
}

export interface ResnapPreviewItem {
  markupId: string;
  label: string;
  page: number;
  type: "area" | "polylength" | "length";
  movedVertices: number;
  maxShiftPt: number;
  deltaLabel: string;
  updatedMarkup: Markup;
}

/**
 * Normalize a drawing sheet label (e.g. `A-121 Rev 1 - L01 FLOOR PLAN`) into
 * its canonical NCS sheet key (e.g. `A-121`) for cross-revision matching.
 */
export function normalizeSheetKey(label: string): string {
  const clean = label.trim().toUpperCase();
  const ncs = clean.match(/\b([A-Z]{1,2})[-.\s]?(\d{3}(?:\.\d+)?)\b/);
  if (ncs) return `${ncs[1]}-${ncs[2]}`;
  return clean
    .replace(/\bREV(?:ISION)?\s*[\dA-Z]+\b/g, "")
    .replace(/\bADDENDUM\s*[\dA-Z]+\b/g, "")
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Match pages between an original bid set and a revised addendum set using
 * normalized NCS sheet keys.
 */
export function matchSlipSheetPages(
  oldPages: readonly { page: number; label: string }[],
  newPages: readonly { page: number; label: string }[],
): SlipSheetMatchResult {
  const oldByKey = new Map<string, { page: number; label: string }>();
  for (const p of oldPages) {
    const k = normalizeSheetKey(p.label);
    if (k && !oldByKey.has(k)) oldByKey.set(k, p);
  }

  const matched: SlipSheetMatch[] = [];
  const added: { page: number; label: string }[] = [];
  const seenOld = new Set<number>();

  for (const np of newPages) {
    const k = normalizeSheetKey(np.label);
    const op = k ? oldByKey.get(k) : undefined;
    if (op && !seenOld.has(op.page)) {
      seenOld.add(op.page);
      matched.push({
        oldPage: op.page,
        newPage: np.page,
        sheetKey: k,
        oldLabel: op.label,
        newLabel: np.label,
      });
    } else {
      added.push(np);
    }
  }

  const removed = oldPages.filter((op) => !seenOld.has(op.page));
  return { matched, added, removed };
}

function median(vals: number[]): number {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Compute median `(dx, dy)` registration offset between two revisions of the
 * same sheet by pairing unique exact anchor text tokens (grid bubbles, sheet keys).
 */
export function computeTitleblockAlignmentOffset(
  oldRuns: readonly TextRun[],
  newRuns: readonly TextRun[],
): { dx: number; dy: number; anchorCount: number } {
  const buildUniqueMap = (runs: readonly TextRun[]) => {
    const counts = new Map<string, number>();
    const pos = new Map<string, { x: number; y: number }>();
    for (const r of runs) {
      const k = r.str.trim().toUpperCase();
      if (k.length < 2 || k.length > 32) continue;
      counts.set(k, (counts.get(k) ?? 0) + 1);
      pos.set(k, { x: r.x + r.width / 2, y: r.y + r.height / 2 });
    }
    const out = new Map<string, { x: number; y: number }>();
    for (const [k, c] of counts) {
      if (c === 1) out.set(k, pos.get(k)!);
    }
    return out;
  };

  const oldMap = buildUniqueMap(oldRuns);
  const newMap = buildUniqueMap(newRuns);
  const dxs: number[] = [];
  const dys: number[] = [];

  for (const [k, op] of oldMap) {
    const np = newMap.get(k);
    if (!np) continue;
    dxs.push(np.x - op.x);
    dys.push(np.y - op.y);
  }

  if (!dxs.length) return { dx: 0, dy: 0, anchorCount: 0 };
  return { dx: median(dxs), dy: median(dys), anchorCount: dxs.length };
}

function closestPointOnSegment(p: Point, a: Point, b: Point): { pt: Point; dist: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return { pt: { x: a.x, y: a.y }, dist: Math.hypot(p.x - a.x, p.y - a.y) };
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  const pt = { x: a.x + t * dx, y: a.y + t * dy };
  return { pt, dist: Math.hypot(p.x - pt.x, p.y - pt.y) };
}

function polylineLen(pts: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    sum += Math.hypot(pts[i + 1]!.x - pts[i]!.x, pts[i + 1]!.y - pts[i]!.y);
  }
  return sum;
}

function polygonArea(pts: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function isBorderSeg(
  a: Point,
  b: Point,
  pageSize: { width: number; height: number } | null | undefined,
): boolean {
  if (!pageSize || pageSize.width < 200 || pageSize.height < 200) return false;
  const w = pageSize.width;
  const h = pageSize.height;
  const mx = Math.max(24, w * 0.035);
  const my = Math.max(24, h * 0.035);
  if (Math.abs(b.x - a.x) > w * 0.82 && Math.abs(b.y - a.y) < 4) return true;
  if (Math.abs(b.y - a.y) > h * 0.82 && Math.abs(b.x - a.x) < 4) return true;
  if ((a.x <= mx && b.x <= mx) || (a.x >= w - mx && b.x >= w - mx)) return true;
  if ((a.y <= my && b.y <= my) || (a.y >= h - my && b.y >= h - my)) return true;
  return false;
}

/**
 * Re-snap an existing `area`, `polylength`, or `length` takeoff markup onto the
 * nearest CAD vector segments from a revised sheet, computing shift & quantity delta.
 */
export function resnapMarkupToRevisedVectors(
  markup: Markup,
  revisedSubpaths: readonly SubpathBounds[],
  opts: {
    dx?: number;
    dy?: number;
    maxSnapDistancePt?: number;
    minMovePt?: number;
    pageSize?: { width: number; height: number } | null;
    calibration?: DocCalibration | null;
  } = {},
): ResnapPreviewItem | null {
  if (markup.type !== "area" && markup.type !== "polylength" && markup.type !== "length") {
    return null;
  }

  const dx = opts.dx ?? 0;
  const dy = opts.dy ?? 0;
  const maxSnap = opts.maxSnapDistancePt ?? 28;
  const minMove = opts.minMovePt ?? 0.5;
  const page = markup.page ?? 0;

  const segs: { a: Point; b: Point }[] = [];
  for (const sp of revisedSubpaths) {
    const pts = sp.points ?? [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (Math.hypot(b.x - a.x, b.y - a.y) < 4) continue;
      if (isBorderSeg(a, b, opts.pageSize)) continue;
      segs.push({ a, b });
      if (segs.length >= 6000) break;
    }
    if (segs.length >= 6000) break;
  }
  if (!segs.length) return null;

  const snapVertex = (pt: Point): { next: Point; shifted: number; moved: boolean } => {
    const shiftedPt = { x: pt.x + dx, y: pt.y + dy };
    // Prefer revised CAD corner endpoints within snap range so corners on extended walls snap
    // to the moved wall intersection instead of staying at distance 0 on the collinear edge.
    let bestCorner: Point | null = null;
    let bestCornerDist = maxSnap;
    for (const s of segs) {
      for (const end of [s.a, s.b]) {
        const d = Math.hypot(shiftedPt.x - end.x, shiftedPt.y - end.y);
        if (d < bestCornerDist) {
          bestCornerDist = d;
          bestCorner = end;
        }
      }
    }
    let bestPt = bestCorner ?? shiftedPt;
    if (!bestCorner) {
      let bestDist = maxSnap;
      for (const s of segs) {
        const hit = closestPointOnSegment(shiftedPt, s.a, s.b);
        if (hit.dist < bestDist) {
          bestDist = hit.dist;
          bestPt = hit.pt;
        }
      }
    }
    const moveDist = Math.hypot(bestPt.x - pt.x, bestPt.y - pt.y);
    return { next: bestPt, shifted: moveDist, moved: moveDist >= minMove };
  };

  const cal = opts.calibration ? resolveCalibration(opts.calibration, page) : null;
  const scaleX = cal && cal.scaleX > 0 ? cal.scaleX : 0;
  const scaleY = cal && cal.scaleY > 0 ? cal.scaleY : scaleX;
  const unit = cal?.unit ?? "pt";

  const label =
    (typeof markup.custom?.label === "string" && markup.custom.label.trim()) ||
    markup.subject ||
    markup.type;

  if (markup.type === "length") {
    const m = markup as LengthMarkup;
    const s0 = snapVertex({ x: m.x1, y: m.y1 });
    const s1 = snapVertex({ x: m.x2, y: m.y2 });
    const movedVertices = (s0.moved ? 1 : 0) + (s1.moved ? 1 : 0);
    if (movedVertices === 0) return null;
    const maxShiftPt = Math.max(s0.shifted, s1.shifted);
    const beforePt = Math.hypot(m.x2 - m.x1, m.y2 - m.y1);
    const afterPt = Math.hypot(s1.next.x - s0.next.x, s1.next.y - s0.next.y);
    const shiftStr = scaleX > 0 ? `${(maxShiftPt * scaleX).toFixed(1)} ${unit}` : `${Math.round(maxShiftPt)} pt`;
    const deltaVal = scaleX > 0 ? (afterPt - beforePt) * scaleX : afterPt - beforePt;
    const sign = deltaVal >= 0 ? "+" : "";
    const deltaLabel = `Wall moved ${shiftStr} · ${sign}${deltaVal.toFixed(1)} ${unit}`;
    return {
      markupId: m.id,
      label,
      page,
      type: "length",
      movedVertices,
      maxShiftPt,
      deltaLabel,
      updatedMarkup: {
        ...m,
        x1: s0.next.x,
        y1: s0.next.y,
        x2: s1.next.x,
        y2: s1.next.y,
      },
    };
  }

  const m = markup as AreaMarkup | PolylengthMarkup;
  let movedVertices = 0;
  let maxShiftPt = 0;
  const nextPoints = m.points.map((pt) => {
    const r = snapVertex(pt);
    if (r.moved) movedVertices++;
    if (r.shifted > maxShiftPt) maxShiftPt = r.shifted;
    return r.next;
  });
  if (movedVertices === 0) return null;

  const shiftStr = scaleX > 0 ? `${(maxShiftPt * scaleX).toFixed(1)} ${unit}` : `${Math.round(maxShiftPt)} pt`;
  let deltaLabel: string;
  if (m.type === "area") {
    const beforeArea = polygonArea(m.points);
    const afterArea = polygonArea(nextPoints);
    const deltaVal = scaleX > 0 ? (afterArea - beforeArea) * scaleX * scaleY : afterArea - beforeArea;
    const unitLbl = scaleX > 0 ? `sq ${unit}` : "sq pt";
    const sign = deltaVal >= 0 ? "+" : "";
    deltaLabel = `Wall moved ${shiftStr} · ${sign}${Math.round(deltaVal)} ${unitLbl}`;
  } else {
    const beforeLen = polylineLen(m.points);
    const afterLen = polylineLen(nextPoints);
    const deltaVal = scaleX > 0 ? (afterLen - beforeLen) * scaleX : afterLen - beforeLen;
    const sign = deltaVal >= 0 ? "+" : "";
    deltaLabel = `Wall moved ${shiftStr} · ${sign}${deltaVal.toFixed(1)} ${unit}`;
  }

  return {
    markupId: m.id,
    label,
    page,
    type: m.type,
    movedVertices,
    maxShiftPt,
    deltaLabel,
    updatedMarkup: { ...m, points: nextPoints },
  };
}
