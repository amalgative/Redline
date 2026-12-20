/**
 * Visual Form Designer geometry & tab-order helpers (`Track G2`).
 * Pure math over form field rects so alignment, distribution, size matching,
 * snapping guides, and tab-order reordering are fast and unit-testable.
 */

export interface FormBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type FormAlignMode = "left" | "centerH" | "right" | "top" | "centerV" | "bottom";
export type FormDistributeAxis = "h" | "v";
export type FormMatchSizeDim = "width" | "height" | "both";

export function computeFormAlignRects(
  fields: readonly FormBox[],
  mode: FormAlignMode,
): Map<string, FormBox> {
  const out = new Map<string, FormBox>();
  if (fields.length < 2) return out;
  const minX = Math.min(...fields.map((f) => f.x));
  const maxX = Math.max(...fields.map((f) => f.x + f.width));
  const midX = (minX + maxX) / 2;
  const minY = Math.min(...fields.map((f) => f.y));
  const maxY = Math.max(...fields.map((f) => f.y + f.height));
  const midY = (minY + maxY) / 2;

  for (const f of fields) {
    let x = f.x;
    let y = f.y;
    if (mode === "left") x = minX;
    else if (mode === "right") x = maxX - f.width;
    else if (mode === "centerH") x = midX - f.width / 2;
    else if (mode === "bottom") y = minY;
    else if (mode === "top") y = maxY - f.height;
    else if (mode === "centerV") y = midY - f.height / 2;
    if (Math.abs(x - f.x) > 0.05 || Math.abs(y - f.y) > 0.05) {
      out.set(f.id, { ...f, x, y });
    }
  }
  return out;
}

export function computeFormDistributeRects(
  fields: readonly FormBox[],
  axis: FormDistributeAxis,
): Map<string, FormBox> {
  const out = new Map<string, FormBox>();
  if (fields.length < 3) return out;
  const sorted = [...fields].sort((a, b) =>
    axis === "h"
      ? (a.x + a.width / 2) - (b.x + b.width / 2)
      : (a.y + a.height / 2) - (b.y + b.height / 2),
  );
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const start = axis === "h" ? first.x + first.width / 2 : first.y + first.height / 2;
  const end = axis === "h" ? last.x + last.width / 2 : last.y + last.height / 2;
  const step = (end - start) / (sorted.length - 1);
  for (let i = 1; i < sorted.length - 1; i++) {
    const f = sorted[i]!;
    const targetCenter = start + step * i;
    const x = axis === "h" ? targetCenter - f.width / 2 : f.x;
    const y = axis === "v" ? targetCenter - f.height / 2 : f.y;
    if (Math.abs(x - f.x) > 0.05 || Math.abs(y - f.y) > 0.05) {
      out.set(f.id, { ...f, x, y });
    }
  }
  return out;
}

export function computeFormMatchSizeRects(
  fields: readonly FormBox[],
  dim: FormMatchSizeDim,
  referenceId?: string,
): Map<string, FormBox> {
  const out = new Map<string, FormBox>();
  if (fields.length < 2) return out;
  const ref = (referenceId ? fields.find((f) => f.id === referenceId) : undefined) ?? fields[0]!;
  for (const f of fields) {
    if (f.id === ref.id) continue;
    const width = dim === "width" || dim === "both" ? ref.width : f.width;
    const height = dim === "height" || dim === "both" ? ref.height : f.height;
    if (Math.abs(width - f.width) > 0.05 || Math.abs(height - f.height) > 0.05) {
      out.set(f.id, { ...f, width, height });
    }
  }
  return out;
}

export function snapFormRectToGuides(
  rect: FormBox,
  siblings: readonly FormBox[],
  opts: { gridPt?: number; tolerancePt?: number } = {},
): { rect: FormBox; guideX?: number; guideY?: number } {
  const tol = opts.tolerancePt ?? 6;
  let x = rect.x;
  let y = rect.y;
  let guideX: number | undefined;
  let guideY: number | undefined;
  let bestDx = tol + 1;
  let bestDy = tol + 1;

  for (const s of siblings) {
    if (s.id === rect.id) continue;
    const xTargets = [s.x, s.x + s.width / 2, s.x + s.width];
    const rXAnchors = [
      { off: 0, val: rect.x },
      { off: rect.width / 2, val: rect.x + rect.width / 2 },
      { off: rect.width, val: rect.x + rect.width },
    ];
    for (const t of xTargets) {
      for (const a of rXAnchors) {
        const d = Math.abs(t - a.val);
        if (d <= tol && d < bestDx) {
          bestDx = d;
          x = t - a.off;
          guideX = t;
        }
      }
    }
    const yTargets = [s.y, s.y + s.height / 2, s.y + s.height];
    const rYAnchors = [
      { off: 0, val: rect.y },
      { off: rect.height / 2, val: rect.y + rect.height / 2 },
      { off: rect.height, val: rect.y + rect.height },
    ];
    for (const t of yTargets) {
      for (const a of rYAnchors) {
        const d = Math.abs(t - a.val);
        if (d <= tol && d < bestDy) {
          bestDy = d;
          y = t - a.off;
          guideY = t;
        }
      }
    }
  }

  if (guideX === undefined && opts.gridPt && opts.gridPt > 0) {
    const g = opts.gridPt;
    x = Math.round(x / g) * g;
  }
  if (guideY === undefined && opts.gridPt && opts.gridPt > 0) {
    const g = opts.gridPt;
    y = Math.round(y / g) * g;
  }

  return {
    rect: { ...rect, x, y },
    ...(guideX !== undefined ? { guideX } : {}),
    ...(guideY !== undefined ? { guideY } : {}),
  };
}

export function reorderTabOrder(
  fieldIds: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (
    fromIndex < 0 ||
    fromIndex >= fieldIds.length ||
    toIndex < 0 ||
    toIndex >= fieldIds.length ||
    fromIndex === toIndex
  ) {
    return [...fieldIds];
  }
  const copy = [...fieldIds];
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved!);
  return copy;
}
