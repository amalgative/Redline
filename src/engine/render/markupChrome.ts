import { markupBounds, markupCenter, markupRotation, rotatePoint, type Markup } from "../scene/markup";
import { markupGrips } from "../geometry/grips";
import { pdfToScreen, type ViewportState } from "../viewport/ViewportTransform";
import { getGripColor, getGripSize, getSelectionColor } from "./renderStyle";
import { wrapText } from "./markupPrimitives";

/**
 * A note's body text, drawn in a bubble beside the icon. Deliberately part of
 * the SELECTION pass, not the content pass: the whole point of a sticky note is
 * that its text doesn't cover the drawing, so it appears only while the note is
 * selected (or explicitly expanded) and never bakes into the exported sheet.
 */
export function drawNoteBubble(
  ctx: CanvasRenderingContext2D,
  m: Markup,
  vp: ViewportState,
  pageHeight: number,
): void {
  if (m.type !== "note" || !m.content) return;
  const p = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
  const pad = 6;
  const maxW = 220;
  ctx.save();
  ctx.font = "12px sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const lines = wrapText(ctx, m.content, maxW - pad * 2);
  const lh = 15;
  const w = Math.min(maxW, Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2);
  const h = lines.length * lh + pad * 2;
  const x = p.x + 8;
  const y = p.y - h - 4;
  ctx.fillStyle = "rgba(28,28,30,0.92)";
  ctx.strokeStyle = m.strokeColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#f5f7fa";
  lines.forEach((l, i) => ctx.fillText(l, x + pad, y + pad + i * lh));
  ctx.restore();
}

/** Draw a dashed selection box around a markup's bounds. */
export function drawSelection(
  ctx: CanvasRenderingContext2D,
  m: Markup,
  vp: ViewportState,
  pageHeight: number,
): void {
  const b = markupBounds(m);
  const rot = markupRotation(m);
  ctx.save();
  ctx.strokeStyle = getSelectionColor();
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  if (rot) {
    // Rotated: draw the box rotated about the markup centre (canonical corners
    // rotated, then to screen), padded outward a touch.
    const c = markupCenter(m);
    const pad = 3 / vp.scale;
    const corners = [
      { x: b.minX - pad, y: b.minY - pad },
      { x: b.maxX + pad, y: b.minY - pad },
      { x: b.maxX + pad, y: b.maxY + pad },
      { x: b.minX - pad, y: b.maxY + pad },
    ].map((p) => rotatePoint(p, c, rot));
    ctx.beginPath();
    corners.forEach((p, i) => {
      const s = pdfToScreen(vp, pageHeight, p.x, p.y);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.closePath();
    ctx.stroke();
  } else {
    const p0 = pdfToScreen(vp, pageHeight, b.minX, b.minY);
    const p1 = pdfToScreen(vp, pageHeight, b.maxX, b.maxY);
    ctx.strokeRect(Math.min(p0.x, p1.x) - 3, Math.min(p0.y, p1.y) - 3, Math.abs(p1.x - p0.x) + 6, Math.abs(p1.y - p0.y) + 6);
  }
  ctx.restore();
}

/**
 * The eight resize grips of a GROUP's bounding box.
 *
 * A grouped stamp is several markups, so it has no single markup to hang grips
 * off — the box is the union of its parts. Drawn in the same style as a markup's
 * own grips so a group reads as one object you can grab, which is how Revu
 * behaves and what makes a stamp feel like a stamp rather than a pile of shapes.
 */
export function drawGroupGrips(
  ctx: CanvasRenderingContext2D,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  vp: ViewportState,
  pageHeight: number,
): void {
  ctx.save();
  const a = pdfToScreen(vp, pageHeight, bounds.minX, bounds.maxY);
  const b = pdfToScreen(vp, pageHeight, bounds.maxX, bounds.minY);

  // The box itself — dashed, so it reads as a selection rather than a drawn rect.
  ctx.strokeStyle = getGripColor();
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);

  ctx.setLineDash([]);
  ctx.lineWidth = 1.5;
  const s = getGripSize();
  for (const g of groupGripPoints(bounds)) {
    const pt = pdfToScreen(vp, pageHeight, g.x, g.y);
    ctx.strokeRect(pt.x - s, pt.y - s, s * 2, s * 2);
  }
  ctx.restore();
}

/** The eight handle positions of a group box, in canonical space. */
export function groupGripPoints(
  b: { minX: number; minY: number; maxX: number; maxY: number },
): { kind: "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w"; x: number; y: number }[] {
  const mx = (b.minX + b.maxX) / 2;
  const my = (b.minY + b.maxY) / 2;
  return [
    { kind: "nw", x: b.minX, y: b.maxY },
    { kind: "n", x: mx, y: b.maxY },
    { kind: "ne", x: b.maxX, y: b.maxY },
    { kind: "e", x: b.maxX, y: my },
    { kind: "se", x: b.maxX, y: b.minY },
    { kind: "s", x: mx, y: b.minY },
    { kind: "sw", x: b.minX, y: b.minY },
    { kind: "w", x: b.minX, y: my },
  ];
}

/** Draw resize/vertex handles for a (single) selected markup. */
export function drawGrips(
  ctx: CanvasRenderingContext2D,
  m: Markup,
  vp: ViewportState,
  pageHeight: number,
): void {
  // Grips are hollow: a customizable outline with a see-through inside so the
  // markup/content underneath stays visible.
  ctx.save();
  ctx.strokeStyle = getGripColor();
  ctx.lineWidth = 1.5;
  ctx.setLineDash([]);
  const s = getGripSize();
  for (const g of markupGrips(m)) {
    const pt = pdfToScreen(vp, pageHeight, g.x, g.y);
    if (g.kind === "label") {
      // Draw a crisp underline bracket beneath the measurement caption rather than
      // a centered box directly over digits like "2019.20 SF".
      const barY = pt.y + Math.max(9, s * 2);
      const halfW = Math.max(10, s * 2.5);
      ctx.beginPath();
      ctx.moveTo(pt.x - halfW, barY - 3);
      ctx.lineTo(pt.x - halfW, barY);
      ctx.lineTo(pt.x + halfW, barY);
      ctx.lineTo(pt.x + halfW, barY - 3);
      ctx.stroke();
    } else if (g.kind === "rotate" || g.arc) {
      // The rotation handle reads as a circle to distinguish it from resize
      // boxes — and §722 borrows that: an ARC vertex is round, a corner is
      // square. ⚠ Without this the toggle is invisible. The vertex would curve
      // the line, which is real feedback, but nothing would say WHICH vertex
      // carries the arc, so a second toggle becomes guesswork.
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, s, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.strokeRect(pt.x - s, pt.y - s, s * 2, s * 2);
    }
  }
  ctx.restore();
}
