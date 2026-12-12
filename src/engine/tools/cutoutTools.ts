import type { Markup } from "../scene/markup";
import type { Point, Tool, ToolContext } from "./Tool";
import { pdfToScreen } from "../viewport/ViewportTransform";

/**
 * Polygon Cutout and Ellipse Cutout (Feature_list.md §645, §647).
 *
 * > Polygon Cutout: Removes a polygonal area from an existing Area or Volume
 * > measurement.
 *
 * These tools only ever COLLECT GEOMETRY and name a target. Validating the void
 * against the shape, applying it and reporting a refusal all happen in the app,
 * through `ctx.beginCutout` — the same tool → bus → App path Dynamic Fill uses.
 * Keeping it that way means the rules live in one place (`measure/cutouts.ts`,
 * with `CUTOUT_PROBLEM_TEXT` next to them) rather than being half-enforced here
 * and half there.
 *
 * ## ⚠ "an EXISTING measurement" is the whole interaction
 *
 * A cutout is meaningless on its own — §645 defines it as removing area *from*
 * something. So the tool resolves a target before it collects anything: the
 * selected Area measurement, or the one under the first click. With no target it
 * does nothing at all rather than drawing a shape that would belong to nobody.
 */

/** The Area measurement a cutout should attach to, or null. */
export function resolveTarget(p: Point, ctx: ToolContext): Markup | null {
  // A selected area wins: it is the thing the user has already pointed at, and
  // hit-testing would otherwise pick whatever happens to be under the first
  // vertex — often the void's own interior, which is usually the page.
  const selected = ctx.getSelectedMarkups().find((m) => m.type === "area");
  if (selected && !ctx.isLocked(selected)) return selected;
  const hit = ctx.hitTest(p);
  if (hit && hit.type === "area" && !ctx.isLocked(hit)) return hit;
  return null;
}

/**
 * Polygon Cutout (§645) — click each corner, double-click or Enter to close.
 *
 * Mirrors the Area tool's own interaction, because a user cutting a void out of
 * an area has just drawn one the same way.
 */
export class PolygonCutoutTool implements Tool {
  readonly id = "polygoncutout";
  private target: Markup | null = null;
  private pts: Point[] = [];
  private cursor: Point | null = null;
  private lastClickAt = 0;
  private lastClickPt: Point | null = null;

  onPointerDown(p: Point, ctx: ToolContext): void {
    if (!this.target) {
      this.target = resolveTarget(p, ctx);
      // No area under the click and none selected — refuse to start, rather than
      // collecting points that could never be attached to anything.
      if (!this.target) return;
    }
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
    // Vertices land on pointer-DOWN, as in the Area tool; up does nothing.
  }

  complete(ctx: ToolContext): void {
    const target = this.target;
    const ring = this.pts;
    this.cancel();
    // Fewer than three corners encloses nothing — silently dropping it is right,
    // because it is what an accidental click looks like.
    if (!target || ring.length < 3) return;
    ctx.beginCutout?.({ markupId: target.id, ring });
    ctx.requestRedrawGhost();
  }

  cancel(): void {
    this.target = null;
    this.pts = [];
    this.cursor = null;
    this.lastClickPt = null;
    this.lastClickAt = 0;
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (this.pts.length < 1) return;
    drawRingGhost(ctx2d, ctx, this.pts, this.cursor, true);
  }

  /** Points collected so far — for tests and the ghost. */
  points(): readonly Point[] {
    return this.pts;
  }
}

/**
 * Ellipse Cutout (§647) — drag a bounding box; the void is the inscribed ellipse.
 *
 * The ring is sampled by the app (`ellipseRing`) rather than here, so there is
 * exactly one place that decides how many segments an ellipse becomes and what
 * that costs in accuracy.
 */
export class EllipseCutoutTool implements Tool {
  readonly id = "ellipsecutout";
  private target: Markup | null = null;
  private a: Point | null = null;
  private b: Point | null = null;

  onPointerDown(p: Point, ctx: ToolContext): void {
    this.target = resolveTarget(p, ctx);
    if (!this.target) return;
    this.a = p;
    this.b = p;
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.a) return;
    this.b = p;
    ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    const target = this.target;
    const a = this.a;
    this.cancel();
    if (!target || !a) return;
    const rx = Math.abs(p.x - a.x) / 2;
    const ry = Math.abs(p.y - a.y) / 2;
    // A click rather than a drag: no ellipse, so nothing to subtract.
    if (rx < 0.5 || ry < 0.5) return;
    ctx.beginCutout?.({
      markupId: target.id,
      ellipse: { cx: (a.x + p.x) / 2, cy: (a.y + p.y) / 2, rx, ry },
    });
    ctx.requestRedrawGhost();
  }

  complete(): void {
    // A drag has no separate completion step.
  }

  cancel(): void {
    this.target = null;
    this.a = null;
    this.b = null;
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.a || !this.b) return;
    const a = toScreen(ctx, this.a);
    const b = toScreen(ctx, this.b);
    ctx2d.save();
    ctx2d.setLineDash([4, 3]);
    ctx2d.strokeStyle = "#e11d48";
    ctx2d.lineWidth = 1.5;
    ctx2d.beginPath();
    ctx2d.ellipse(
      (a.x + b.x) / 2,
      (a.y + b.y) / 2,
      Math.abs(b.x - a.x) / 2,
      Math.abs(b.y - a.y) / 2,
      0,
      0,
      Math.PI * 2,
    );
    ctx2d.stroke();
    ctx2d.restore();
  }
}

/**
 * Canonical → screen for the ghost.
 *
 * ⚠ Uses the shared `pdfToScreen` rather than doing the arithmetic here. The
 * Y-flip lives in exactly one place in this codebase on purpose (plan.md §3);
 * a second copy is how a ghost ends up drawn mirrored from the shape it
 * previews, which looks plausible on a symmetric page.
 */
function toScreen(ctx: ToolContext, p: Point): Point {
  return pdfToScreen(ctx.vp, ctx.pageHeight, p.x, p.y);
}

function drawRingGhost(
  ctx2d: CanvasRenderingContext2D,
  ctx: ToolContext,
  pts: readonly Point[],
  cursor: Point | null,
  closing: boolean,
): void {
  ctx2d.save();
  ctx2d.setLineDash([4, 3]);
  ctx2d.strokeStyle = "#e11d48";
  ctx2d.lineWidth = 1.5;
  ctx2d.beginPath();
  pts.forEach((p, i) => {
    const s = toScreen(ctx, p);
    if (i === 0) ctx2d.moveTo(s.x, s.y);
    else ctx2d.lineTo(s.x, s.y);
  });
  if (cursor) {
    const c = toScreen(ctx, cursor);
    ctx2d.lineTo(c.x, c.y);
  }
  if (closing && pts.length >= 2) ctx2d.closePath();
  ctx2d.stroke();
  ctx2d.restore();
}
