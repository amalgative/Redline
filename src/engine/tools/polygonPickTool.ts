import { pdfToScreen } from "../viewport/ViewportTransform";
import type { Point, Tool, ToolContext } from "./Tool";

/**
 * A tool that collects a closed RING of clicked points and creates no markup.
 *
 * The rectangle pick (`RegionPickTool`) already serves the features whose target
 * really is a box — a crop, a search region, a form field. This is for the ones
 * whose data model is a polygon and whose only limit was the tool: a Space is
 * stored as a point list, and rooms are L-shaped far more often than they are
 * rectangular (§137).
 *
 * Interaction matches the Area and Polygon Cutout tools — click each corner,
 * double-click the last one or press Enter to close — because a user drawing a
 * room has just drawn an area the same way.
 */
export class PolygonPickTool implements Tool {
  private pts: Point[] = [];
  private cursor: Point | null = null;
  private lastClickAt = 0;
  private lastClickPt: Point | null = null;

  constructor(
    readonly id: string,
    private readonly deliver: (ctx: ToolContext, ring: Point[]) => void,
    /** Ghost outline colour. */
    private readonly color = "#0a84ff",
  ) {}

  onPointerDown(p: Point, ctx: ToolContext): void {
    const now = Date.now();
    const near =
      this.lastClickPt && Math.hypot(p.x - this.lastClickPt.x, p.y - this.lastClickPt.y) < 6;
    if (near && now - this.lastClickAt < 400 && this.pts.length >= 3) {
      this.complete(ctx);
      return;
    }
    this.lastClickAt = now;
    this.lastClickPt = p;
    this.pts.push(p);
    ctx.requestRedrawGhost();
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.pts.length) return;
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  onPointerUp(): void {
    // Corners land on pointer-DOWN, as in the Area tool.
  }

  complete(ctx: ToolContext): void {
    const ring = this.pts;
    this.cancel();
    // Two points enclose nothing; dropping it silently is right, because that is
    // what an accidental click looks like.
    if (ring.length < 3) return;
    this.deliver(ctx, ring);
    ctx.requestRedrawGhost();
  }

  cancel(): void {
    this.pts = [];
    this.cursor = null;
    this.lastClickPt = null;
    this.lastClickAt = 0;
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.pts.length) return;
    ctx2d.save();
    ctx2d.setLineDash([4, 3]);
    ctx2d.strokeStyle = this.color;
    ctx2d.lineWidth = 1.5;
    ctx2d.beginPath();
    this.pts.forEach((p, i) => {
      // ⚠ The shared transform, never a local copy of the Y-flip (plan.md §3).
      const s = pdfToScreen(ctx.vp, ctx.pageHeight, p.x, p.y);
      if (i === 0) ctx2d.moveTo(s.x, s.y);
      else ctx2d.lineTo(s.x, s.y);
    });
    if (this.cursor) {
      const c = pdfToScreen(ctx.vp, ctx.pageHeight, this.cursor.x, this.cursor.y);
      ctx2d.lineTo(c.x, c.y);
    }
    if (this.pts.length >= 2) ctx2d.closePath();
    ctx2d.stroke();
    ctx2d.restore();
  }

  /** Corners collected so far — for tests and the ghost. */
  points(): readonly Point[] {
    return this.pts;
  }
}
