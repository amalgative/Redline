import type { Point } from "../../engine/geometry/hitTest";
import { markupBounds, type Markup } from "../../engine/scene/markup";
import { REPLY_BADGE, replyBadgeLabel, replyBadgeRect } from "../../engine/scene/replyIndicator";
import { lengthUnitLabel } from "../../engine/measure/format";
import { convertLength, type RealUnit } from "../../engine/measure/units";
import { buildLegend } from "../../engine/measure/legend";
import {
  drawCrosshair,
  drawGrid,
  drawLegend,
  drawRulers,
  drawScreenDim,
  drawSnapGuide,
  drawSnapIndicator,
  type AidTheme,
  type RulerModel,
} from "../../engine/render/viewportAids";
import type { SnapGuide, SnapKind } from "../../engine/geometry/snap";
import type { PageRotation } from "../../engine/viewport/pageRotation";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSceneStore } from "../../state/sceneStore";
import { useSearchStore } from "../../state/searchStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useEditImageStore } from "../../state/editImageStore";
import { useEditVectorStore } from "../../state/editVectorStore";
import { useReadAloudStore } from "../../state/readAloudStore";
import type { VisualHit } from "../../engine/search/visualSearch";
import { formHandlePositions } from "./formFieldInteraction";

export interface OverlaySigField {
  fieldName: string;
  page: number;
  required: boolean;
  signed?: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportAidsParams {
  ctx: CanvasRenderingContext2D;
  docId: string;
  pageIndex: number;
  pageWidth: number | null;
  pageHeight: number | null;
  scale: number;
  cssSize: { w: number; h: number } | null;
  screenRect: { x: number; y: number; w: number; h: number } | null;
  pageRotate: PageRotation;
  aidTheme: AidTheme;
  snapHit: { point: Point; kind: SnapKind; guide?: SnapGuide; guides?: SnapGuide[] } | null;
  cursorScreen: { x: number; y: number } | null;
  hideCrosshair: boolean;
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number };
}

/**
 * Ruler units per canonical PDF point along the page's X / Y axes, plus the
 * short unit caption ("auto" follows drawing scale; explicit units read paper).
 */
function computeRulerScale(opts: {
  docId: string;
  pageIndex: number;
  pageWidth: number | null;
  pageHeight: number | null;
}): { perPointX: number; perPointY: number; label: string } {
  const settings = useSettingsStore.getState().settings;
  const u = settings.units;
  const ru = settings.behavior.rulerUnit;
  if (ru !== "auto") {
    const per = ru === "pt" ? 1 : ru === "in" ? 1 / 72 : ru === "mm" ? 25.4 / 72 : 2.54 / 72;
    return { perPointX: per, perPointY: per, label: ru };
  }
  const cal =
    opts.pageWidth !== null && opts.pageHeight !== null && u.system !== "pixel"
      ? useCalibrationStore
          .getState()
          .resolve(opts.docId, opts.pageIndex, { x: opts.pageWidth / 2, y: opts.pageHeight / 2 })
      : undefined;
  if (!cal) return { perPointX: 1, perPointY: 1, label: "pt" };
  const target: RealUnit = u.system === "metric" ? u.metricUnit : u.imperialUnit === "inches" ? "inch" : "foot";
  return {
    perPointX: convertLength(cal.scaleX, cal.unit, target),
    perPointY: convertLength(cal.scaleY, cal.unit, target),
    label: lengthUnitLabel(u),
  };
}

/** Draw enabled view aids (dim veil, grid, snap guide/indicator, crosshair, rulers, legend). */
export function paintViewportAids(p: ViewportAidsParams): void {
  const {
    ctx,
    docId,
    pageIndex,
    pageWidth,
    pageHeight,
    scale,
    cssSize,
    screenRect,
    pageRotate,
    aidTheme,
    snapHit,
    cursorScreen,
    hideCrosshair,
    canonToScreen,
  } = p;
  const behavior = useSettingsStore.getState().settings.behavior;
  if (
    !behavior.screenDim &&
    !behavior.showCrosshair &&
    !behavior.showRulers &&
    !behavior.showGrid &&
    !behavior.showLegend &&
    !snapHit
  ) {
    return;
  }
  if (!cssSize) return;
  const { w, h } = cssSize;

  drawScreenDim(ctx, w, h, behavior.screenDim);

  if (behavior.showGrid && screenRect) {
    drawGrid(ctx, screenRect, behavior.gridSpacing * scale, aidTheme.border);
  }
  if (snapHit) {
    if (snapHit.guide) {
      const ga = canonToScreen(snapHit.guide.a.x, snapHit.guide.a.y);
      const gb = canonToScreen(snapHit.guide.b.x, snapHit.guide.b.y);
      drawSnapGuide(ctx, ga, gb, w, h, behavior.crosshairColor);
    }
    if (snapHit.guides?.length) {
      for (const g of snapHit.guides) {
        const ga = canonToScreen(g.a.x, g.a.y);
        const gb = canonToScreen(g.b.x, g.b.y);
        drawSnapGuide(ctx, ga, gb, w, h, behavior.crosshairColor);
      }
    }
    const sp = canonToScreen(snapHit.point.x, snapHit.point.y);
    drawSnapIndicator(ctx, sp.x, sp.y, snapHit.kind, behavior.crosshairColor);
  }

  if (behavior.showCrosshair && cursorScreen && !hideCrosshair) {
    drawCrosshair(ctx, cursorScreen.x, cursorScreen.y, w, h, behavior.crosshairColor);
  }

  if (behavior.showRulers) {
    const swap = pageRotate === 90 || pageRotate === 270;
    const sc = computeRulerScale({ docId, pageIndex, pageWidth, pageHeight });
    const perPointH = swap ? sc.perPointY : sc.perPointX;
    const perPointV = swap ? sc.perPointX : sc.perPointY;
    const effectiveScale = scale || 1;
    const model: RulerModel = {
      width: w,
      height: h,
      originX: screenRect ? screenRect.x : 0,
      originY: screenRect ? screenRect.y : 0,
      unitsPerPxH: perPointH / effectiveScale,
      unitsPerPxV: perPointV / effectiveScale,
      unitLabel: sc.label,
      theme: aidTheme,
      cursor: cursorScreen,
    };
    drawRulers(ctx, model);
  }

  if (behavior.showLegend) {
    const scene = useSceneStore.getState().scenes[docId] ?? { markups: [] };
    const cal = useCalibrationStore.getState().resolve(docId, pageIndex);
    const pageMarkups = scene.markups.filter((m) => m.page === pageIndex);
    const legend = buildLegend(pageMarkups, cal, useSettingsStore.getState().settings.units);
    drawLegend(ctx, legend.rows, legend.hiddenRows, {
      view: { x: 0, y: 0, w, h },
      title: `Page ${pageIndex + 1} — ${pageMarkups.length} markups`,
      fg: aidTheme.text,
      bg: aidTheme.panel,
      border: aidTheme.border,
    });
  }
}

/** Paint clickable dashed sign-here boxes for unsigned signature widgets on visible sheets. */
export function paintSignatureFields(
  ctx: CanvasRenderingContext2D,
  list: OverlaySigField[],
  shownPages: Set<number>,
  hovered: string | null,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
): void {
  if (!list.length) return;
  ctx.save();
  for (const f of list) {
    if (!shownPages.has(f.page)) continue;
    const a = canonToScreen(f.x, f.y, f.page);
    const b = canonToScreen(f.x + f.width, f.y + f.height, f.page);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    if (w < 2 || h < 2) continue;
    const on = hovered === f.fieldName;
    if (f.signed) {
      if (!on) continue;
      ctx.fillStyle = "rgba(21, 128, 61, 0.14)";
      ctx.strokeStyle = "#15803d";
      ctx.lineWidth = 2;
      ctx.setLineDash([]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      if (w >= 48 && h >= 16) {
        ctx.font = "600 10px system-ui, sans-serif";
        ctx.textBaseline = "middle";
        const label = `Inspect: ${f.fieldName}`;
        const padX = 5;
        const maxLabelW = Math.max(20, w - 8);
        const text = ctx.measureText(label).width <= maxLabelW ? label : "Inspect signature";
        const textW = Math.min(maxLabelW, ctx.measureText(text).width + padX * 2);
        const pillH = 15;
        const pillY = Math.min(y + 3, y + h - pillH);
        ctx.fillStyle = "#15803d";
        ctx.fillRect(x + 3, pillY, textW, pillH);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(text, x + 3 + padX, pillY + pillH / 2, maxLabelW - padX);
      }
      continue;
    }
    ctx.fillStyle = on ? "rgba(37, 99, 235, 0.16)" : "rgba(37, 99, 235, 0.07)";
    ctx.strokeStyle = on ? "#1d4ed8" : "rgba(37, 99, 235, 0.72)";
    ctx.lineWidth = on ? 2 : 1.25;
    ctx.setLineDash(on ? [] : [5, 3]);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    if (w >= 48 && h >= 16) {
      ctx.setLineDash([]);
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.textBaseline = "middle";
      const label = f.required ? `Sign (req): ${f.fieldName}` : `Sign: ${f.fieldName}`;
      const padX = 5;
      const maxLabelW = Math.max(20, w - 8);
      const text = ctx.measureText(label).width <= maxLabelW ? label : "Click to sign";
      const textW = Math.min(maxLabelW, ctx.measureText(text).width + padX * 2);
      const pillH = 15;
      const pillY = Math.min(y + 3, y + h - pillH);
      ctx.fillStyle = on ? "#1d4ed8" : "rgba(37, 99, 235, 0.88)";
      ctx.fillRect(x + 3, pillY, textW, pillH);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(text, x + 3 + padX, pillY + pillH / 2, maxLabelW - padX);
    }
  }
  ctx.restore();
}

/** Shared screen-space computation for §543 reply badges (used by paint + hit-test). */
export function computeReplyBadges(
  docId: string,
  shownPages: Set<number>,
  canonToScreen: (x: number, y: number, page?: number) => Point,
): { m: Markup; rect: { x: number; y: number; w: number; h: number } }[] {
  if (!useSettingsStore.getState().settings.behavior.alwaysShowReplyIndicators) return [];
  const out: { m: Markup; rect: { x: number; y: number; w: number; h: number } }[] = [];
  for (const m of useSceneStore.getState().scenes[docId]?.markups ?? []) {
    if (!shownPages.has(m.page) || m.hidden || !m.replies?.length) continue;
    const b = markupBounds(m);
    const p1 = canonToScreen(b.minX, b.minY, m.page);
    const p2 = canonToScreen(b.maxX, b.maxY, m.page);
    const sb = {
      minX: Math.min(p1.x, p2.x),
      minY: Math.min(p1.y, p2.y),
      maxX: Math.max(p1.x, p2.x),
      maxY: Math.max(p1.y, p2.y),
    };
    out.push({ m, rect: replyBadgeRect(sb, m.replies.length) });
  }
  return out;
}

/** Draw §543 reply indicator pills on visible sheets. */
export function paintReplyIndicators(
  ctx: CanvasRenderingContext2D,
  badges: { m: Markup; rect: { x: number; y: number; w: number; h: number } }[],
  hoveredId: string | null,
): void {
  if (!badges.length) return;
  ctx.save();
  ctx.font = `600 ${REPLY_BADGE.fontPx}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const { m, rect } of badges) {
    const on = m.id === hoveredId;
    const r = rect.h / 2;
    ctx.beginPath();
    ctx.moveTo(rect.x + r, rect.y);
    ctx.lineTo(rect.x + rect.w - r, rect.y);
    ctx.arc(rect.x + rect.w - r, rect.y + r, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(rect.x + r, rect.y + rect.h);
    ctx.arc(rect.x + r, rect.y + r, r, Math.PI / 2, -Math.PI / 2);
    ctx.closePath();
    ctx.fillStyle = on ? "#00a2ff" : "rgba(0,162,255,0.85)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.fillText(replyBadgeLabel(m.replies!.length), rect.x + rect.w / 2, rect.y + r + 0.5);
  }
  ctx.restore();
}

/** Draw text-search and visual-search boxes on visible sheets in screen space. */
export function paintSearchHits(
  ctx: CanvasRenderingContext2D,
  docId: string,
  shownPages: Set<number>,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
): void {
  const { results, visualResults, template, checked, activeId, mode, visualMinScore, hoveredVisualId } = useSearchStore.getState();
  const hasText = results.length > 0;
  const hasVisual = visualResults.length > 0 || (mode === "visual" && template !== null);
  if (!hasText && !hasVisual) return;

  const drawCanonRect = (
    page: number,
    r: { minX: number; minY: number; maxX: number; maxY: number },
  ) => {
    const a = canonToScreen(r.minX, r.minY, page);
    const b = canonToScreen(r.maxX, r.maxY, page);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.max(2, Math.abs(b.x - a.x));
    const h = Math.max(2, Math.abs(b.y - a.y));
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    return { x, y, w, h };
  };

  ctx.save();
  for (const hit of results) {
    if (hit.docId !== docId || !shownPages.has(hit.page)) continue;
    const active = hit.id === activeId;
    ctx.fillStyle = active ? "rgba(255,163,0,0.55)" : "rgba(255,225,0,0.32)";
    ctx.strokeStyle = active ? "#ff8a00" : "rgba(200,160,0,0.55)";
    ctx.lineWidth = active ? 1.5 : 1;
    for (const r of hit.rects) {
      drawCanonRect(hit.page, r);
    }
  }

  if (mode === "visual" && template && shownPages.has(template.page) && docId === useDocumentsStore.getState().activeDocId) {
    ctx.save();
    ctx.setLineDash([5, 3]);
    ctx.fillStyle = "rgba(99,102,241,0.12)";
    ctx.strokeStyle = "#4f46e5";
    ctx.lineWidth = 1.5;
    drawCanonRect(template.page, template.rect);
    ctx.restore();
  }

  for (const hit of visualResults) {
    if (hit.docId !== docId || !shownPages.has(hit.page)) continue;
    if (hit.score < visualMinScore) continue;
    const active = hit.id === activeId;
    const hovered = hit.id === hoveredVisualId;
    const isChecked = checked.has(hit.id);
    ctx.save();
    if (isChecked) {
      ctx.setLineDash([]);
      ctx.fillStyle = active || hovered ? "rgba(22,163,74,0.28)" : "rgba(22,163,74,0.16)";
      ctx.strokeStyle = active ? "#ff8a00" : "#16a34a";
      ctx.lineWidth = active || hovered ? 2.5 : 1.75;
    } else {
      ctx.setLineDash([4, 3]);
      ctx.fillStyle = active || hovered ? "rgba(100,116,139,0.22)" : "rgba(100,116,139,0.10)";
      ctx.strokeStyle = active ? "#ff8a00" : "#64748b";
      ctx.lineWidth = active || hovered ? 2.25 : 1.25;
    }
    const box = drawCanonRect(hit.page, hit.bounds);
    ctx.setLineDash([]);
    // Clickable candidate pill badge at top-right corner (`✓ 92%` / `× 76%`).
    const pct = Math.round(hit.score * 100);
    const label = `${isChecked ? "✓" : "×"} ${pct}%`;
    ctx.font = "600 10px ui-sans-serif, system-ui, sans-serif";
    const tw = Math.ceil(ctx.measureText(label).width);
    const pw = tw + 8;
    const ph = 14;
    const px = box.x + box.w - pw;
    const py = Math.max(0, box.y - ph - 2);
    ctx.fillStyle = isChecked ? "#16a34a" : "#64748b";
    ctx.fillRect(px, py, pw, ph);
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.fillText(label, px + 4, py + ph / 2);
    ctx.restore();
  }
  ctx.restore();
}

/**
 * Hit-test clickable visual Auto-Count candidate boxes (and their corner pill badge)
 * in screen coordinates relative to the viewport container.
 */
export function hitTestVisualSearchHit(
  docId: string,
  shownPages: Set<number>,
  screenX: number,
  screenY: number,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
): VisualHit | null {
  const { mode, visualResults, visualMinScore } = useSearchStore.getState();
  if (mode !== "visual" || visualResults.length === 0) return null;
  let best: VisualHit | null = null;
  let bestArea = Infinity;
  for (const hit of visualResults) {
    if (hit.docId !== docId || !shownPages.has(hit.page)) continue;
    if (hit.score < visualMinScore) continue;
    const a = canonToScreen(hit.bounds.minX, hit.bounds.minY, hit.page);
    const b = canonToScreen(hit.bounds.maxX, hit.bounds.maxY, hit.page);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.max(2, Math.abs(b.x - a.x));
    const h = Math.max(2, Math.abs(b.y - a.y));
    const insideBox = screenX >= x - 2 && screenX <= x + w + 2 && screenY >= y - 16 && screenY <= y + h + 2;
    if (insideBox) {
      const area = w * h;
      if (area < bestArea) {
        bestArea = area;
        best = hit;
      }
    }
  }
  return best;
}

/**
 * Draw outlines around top-level PDF vector paths when the `editvectors` tool is active.
 */
export function paintEditableVectors(
  ctx: CanvasRenderingContext2D,
  docId: string,
  shownPages: Set<number>,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
): void {
  if (useSceneStore.getState().activeTool !== "editvectors") return;
  const st = useEditVectorStore.getState();
  if (st.docId !== docId || !shownPages.has(st.page) || st.vectors.length === 0) return;

  ctx.save();
  const selSet = new Set(st.selectedIds);
  const singleSel = st.selectedIds.length === 1;
  let grpMinX = Infinity;
  let grpMinY = Infinity;
  let grpMaxX = -Infinity;
  let grpMaxY = -Infinity;
  let grpPage = st.page;

  for (const v of st.vectors) {
    const isSel = selSet.has(v.id);
    const drawBox =
      isSel && singleSel && st.previewBox
        ? st.previewBox
        : isSel && st.previewDelta
          ? {
              minX: v.box.minX + st.previewDelta.dx,
              minY: v.box.minY + st.previewDelta.dy,
              maxX: v.box.maxX + st.previewDelta.dx,
              maxY: v.box.maxY + st.previewDelta.dy,
            }
          : v.box;
    if (isSel) {
      if (drawBox.minX < grpMinX) grpMinX = drawBox.minX;
      if (drawBox.minY < grpMinY) grpMinY = drawBox.minY;
      if (drawBox.maxX > grpMaxX) grpMaxX = drawBox.maxX;
      if (drawBox.maxY > grpMaxY) grpMaxY = drawBox.maxY;
      grpPage = v.page;
    }
    const a = canonToScreen(drawBox.minX, drawBox.minY, v.page);
    const b = canonToScreen(drawBox.maxX, drawBox.maxY, v.page);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.max(4, Math.abs(b.x - a.x));
    const h = Math.max(4, Math.abs(b.y - a.y));
    if (isSel) {
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(14, 165, 233, 0.16)";
      ctx.strokeStyle = "#0ea5e9";
      ctx.lineWidth = 2;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      if (singleSel && !v.shared) {
        const hs = 8;
        const rect = {
          x: drawBox.minX,
          y: drawBox.minY,
          width: Math.max(1, drawBox.maxX - drawBox.minX),
          height: Math.max(1, drawBox.maxY - drawBox.minY),
        };
        const handles = formHandlePositions(rect);
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#0ea5e9";
        ctx.lineWidth = 1.5;
        for (const hPos of Object.values(handles)) {
          const sp = canonToScreen(hPos.x, hPos.y, v.page);
          ctx.fillRect(sp.x - hs / 2, sp.y - hs / 2, hs, hs);
          ctx.strokeRect(sp.x - hs / 2, sp.y - hs / 2, hs, hs);
        }
      }
    } else {
      ctx.setLineDash(v.form ? [2, 2] : [4, 3]);
      ctx.fillStyle = "rgba(14, 165, 233, 0.04)";
      ctx.strokeStyle = v.form ? "rgba(168, 85, 247, 0.65)" : "rgba(14, 165, 233, 0.65)";
      ctx.lineWidth = 1;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
    }
  }
  if (st.selectedIds.length > 1 && grpMinX < grpMaxX) {
    const ga = canonToScreen(grpMinX, grpMinY, grpPage);
    const gb = canonToScreen(grpMaxX, grpMaxY, grpPage);
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = "#0284c7";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.min(ga.x, gb.x) - 3, Math.min(ga.y, gb.y) - 3, Math.abs(gb.x - ga.x) + 6, Math.abs(gb.y - ga.y) + 6);
  }
  if (st.marqueeBox) {
    const ma = canonToScreen(st.marqueeBox.minX, st.marqueeBox.minY, st.page);
    const mb = canonToScreen(st.marqueeBox.maxX, st.marqueeBox.maxY, st.page);
    const mx = Math.min(ma.x, mb.x);
    const my = Math.min(ma.y, mb.y);
    const mw = Math.abs(mb.x - ma.x);
    const mh = Math.abs(mb.y - ma.y);
    ctx.setLineDash([4, 3]);
    ctx.fillStyle = "rgba(14, 165, 233, 0.14)";
    ctx.strokeStyle = "#0ea5e9";
    ctx.lineWidth = 1.25;
    ctx.fillRect(mx, my, mw, mh);
    ctx.strokeRect(mx, my, mw, mh);
  }
  ctx.restore();
}

/**
 * Draw outlines + resize handles around embedded PDF images when the `editimage` tool is active.
 */
export function paintEditableImages(
  ctx: CanvasRenderingContext2D,
  docId: string,
  shownPages: Set<number>,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
): void {
  if (useSceneStore.getState().activeTool !== "editimage") return;
  const st = useEditImageStore.getState();
  if (st.docId !== docId || !shownPages.has(st.page) || st.images.length === 0) return;

  ctx.save();
  for (const im of st.images) {
    const isSel = im.id === st.selectedId;
    const r = isSel && st.previewRect ? st.previewRect : im.rect;
    const a = canonToScreen(r.x, r.y, im.ref.page);
    const b = canonToScreen(r.x + r.width, r.y + r.height, im.ref.page);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.max(2, Math.abs(b.x - a.x));
    const h = Math.max(2, Math.abs(b.y - a.y));

    if (isSel) {
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(239, 74, 74, 0.12)";
      ctx.strokeStyle = "#ef4a4a";
      ctx.lineWidth = 2;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);

      const handles = formHandlePositions(r);
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#ef4a4a";
      ctx.lineWidth = 1.5;
      for (const pt of Object.values(handles)) {
        const sp = canonToScreen(pt.x, pt.y, im.ref.page);
        ctx.fillRect(sp.x - 4, sp.y - 4, 8, 8);
        ctx.strokeRect(sp.x - 4, sp.y - 4, 8, 8);
      }
    } else {
      ctx.setLineDash([5, 3]);
      ctx.fillStyle = "rgba(59, 130, 246, 0.06)";
      ctx.strokeStyle = "rgba(59, 130, 246, 0.78)";
      ctx.lineWidth = 1.25;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
    }
  }
  ctx.restore();
}

export interface ReadingOrderDragState {
  page: number;
  fromIndex: number;
  hoverIndex: number | null;
}

function readingBlockScreenBox(
  blk: { index: number; rect: { x: number; y: number; width: number; height: number } },
  page: number,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
) {
  const a = canonToScreen(blk.rect.x, blk.rect.y, page);
  const b = canonToScreen(blk.rect.x + blk.rect.width, blk.rect.y + blk.rect.height, page);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.max(4, Math.abs(b.x - a.x));
  const h = Math.max(4, Math.abs(b.y - a.y));
  const label = String(blk.index);
  const tw = Math.max(12, label.length * 6 + 8);
  const badgeY = Math.max(0, y - 16);
  return { x, y, w, h, label, tw, badgeY };
}

/**
 * Hit-test the numbered reading-order badge in screen space for drag reordering.
 */
export function hitTestReadingBlockBadge(
  docId: string,
  page: number,
  sx: number,
  sy: number,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
): number | null {
  const st = useReadAloudStore.getState();
  if (!st.readingOrderVisible) return null;
  const blocks = st.getPageBlocks(docId, page);
  for (let i = blocks.length - 1; i >= 0; i--) {
    const box = readingBlockScreenBox(blocks[i]!, page, canonToScreen);
    if (
      sx >= box.x - 2 &&
      sx <= box.x + box.tw + 4 &&
      sy >= box.badgeY - 2 &&
      sy <= box.badgeY + 17
    ) {
      return i;
    }
  }
  return null;
}

/**
 * Hit-test the target reading block index under a screen pointer while dragging a badge.
 */
export function hitTestReadingBlockBody(
  docId: string,
  page: number,
  sx: number,
  sy: number,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
): number | null {
  const st = useReadAloudStore.getState();
  const blocks = st.getPageBlocks(docId, page);
  if (!blocks.length) return null;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const box = readingBlockScreenBox(blocks[i]!, page, canonToScreen);
    if (sx >= box.x && sx <= box.x + box.w && sy >= box.y && sy <= box.y + box.h) {
      return i;
    }
  }
  let bestIdx: number | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < blocks.length; i++) {
    const box = readingBlockScreenBox(blocks[i]!, page, canonToScreen);
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const d = Math.hypot(sx - cx, sy - cy);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

const PUNCH_BADGE_COLOR: Record<string, string> = {
  open: "#DC2626",
  in_progress: "#D97706",
  ready_for_review: "#2563EB",
  verified: "#0D9488",
  closed: "#16A34A",
};

/**
 * Draw numbered status-colored circular badges (and photo dot indicators) on
 * visible markups carrying `m.punch` in screen space on the interaction layer.
 */
export function paintPunchPinIndicators(
  ctx: CanvasRenderingContext2D,
  docId: string,
  shownPages: Set<number>,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
): void {
  const scene = useSceneStore.getState().scenes[docId];
  if (!scene?.markups.length) return;
  const sel = new Set(scene.selection);

  ctx.save();
  ctx.font = "700 10px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const m of scene.markups) {
    if (m.hidden || !m.punch || !shownPages.has(m.page)) continue;
    const b = markupBounds(m);
    const anchor = canonToScreen(b.maxX, b.maxY, m.page);
    const r = sel.has(m.id) ? 12 : 10;
    const fill = PUNCH_BADGE_COLOR[m.punch.punchStatus ?? "open"] ?? "#DC2626";
    const label = (m.punch.number || "P").slice(0, 5);

    ctx.beginPath();
    ctx.arc(anchor.x, anchor.y, r + 2, 0, Math.PI * 2);
    ctx.fillStyle = sel.has(m.id) ? "#22C55E" : "#FFFFFF";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(anchor.x, anchor.y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();

    ctx.fillStyle = "#FFFFFF";
    ctx.fillText(label, anchor.x, anchor.y + 0.5);

    const photosCount = m.photos?.length ?? 0;
    if (photosCount > 0) {
      ctx.beginPath();
      ctx.arc(anchor.x + r - 1, anchor.y - r + 1, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#1E293B";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "700 8px system-ui, sans-serif";
      ctx.fillText(String(Math.min(9, photosCount)), anchor.x + r - 1, anchor.y - r + 1.5);
      ctx.font = "700 10px system-ui, sans-serif";
    }
  }
  ctx.restore();
}

/**
 * Draw visual reading-order numbered blocks and active Read Out Loud highlight in screen space.
 */
export function paintReadingOrder(
  ctx: CanvasRenderingContext2D,
  docId: string,
  shownPages: Set<number>,
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number },
  dragState?: ReadingOrderDragState | null,
): void {
  const st = useReadAloudStore.getState();
  const showAll = st.readingOrderVisible;
  const activePlaying = st.docId === docId && st.blockIndex >= 0 && st.status !== "idle";
  if (!showAll && !activePlaying) return;

  ctx.save();
  for (const page of shownPages) {
    const blocks = st.getPageBlocks(docId, page);
    if (!blocks.length) continue;
    for (let i = 0; i < blocks.length; i++) {
      const blk = blocks[i]!;
      const isActive = st.docId === docId && st.page === page && i === st.blockIndex;
      if (!showAll && !isActive) continue;
      const isDragged = Boolean(dragState && dragState.page === page && dragState.fromIndex === i);
      const isDropTarget = Boolean(
        dragState && dragState.page === page && dragState.hoverIndex === i && dragState.fromIndex !== i,
      );

      const box = readingBlockScreenBox(blk, page, canonToScreen);
      const { x, y, w, h, label } = box;

      if (isDropTarget) {
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(16, 185, 129, 0.16)";
        ctx.strokeStyle = "#10b981";
        ctx.lineWidth = 2;
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      } else if (isDragged) {
        ctx.setLineDash([4, 3]);
        ctx.fillStyle = "rgba(217, 119, 6, 0.18)";
        ctx.strokeStyle = "#d97706";
        ctx.lineWidth = 2;
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      } else if (isActive) {
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(239, 74, 74, 0.16)";
        ctx.strokeStyle = "#ef4a4a";
        ctx.lineWidth = 2;
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      } else {
        ctx.setLineDash([4, 3]);
        ctx.fillStyle = "rgba(37, 99, 235, 0.08)";
        ctx.strokeStyle = "rgba(37, 99, 235, 0.72)";
        ctx.lineWidth = 1;
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      }

      if (showAll || isActive) {
        ctx.font = "600 10px system-ui, sans-serif";
        const tw = Math.max(box.tw, Math.ceil(ctx.measureText(label).width) + 8);
        ctx.fillStyle = isDragged ? "#d97706" : isDropTarget ? "#10b981" : isActive ? "#ef4a4a" : "#2563eb";
        ctx.fillRect(x, box.badgeY, tw, 15);
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.fillText(label, x + 4, Math.max(8, y - 8));
      }
    }
  }
  ctx.restore();
}
