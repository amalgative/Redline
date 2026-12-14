import { ghostMeasureLabel, dist, directionDeg, common, DRAG_PX, SUBJECT } from "./shared";
import type { Markup } from "../scene/markup";
import { drawMarkup } from "../render/MarkupRenderer";
import { pdfToScreen } from "../viewport/ViewportTransform";
import type { Point, Tool, ToolContext } from "./Tool";

/**
 * Count tool: each click drops a `count` marker. Repeatable — stays active so
 * you can tally many in a row (the Markups List sums them per subject).
 */
export class CountTool implements Tool {
  readonly id = "count";
  readonly repeatable = true;
  private downPt: Point | null = null;

  onPointerDown(p: Point): void {
    this.downPt = p;
  }
  onPointerMove(): void {}
  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.downPt) return;
    // Only a click (not a drag) drops a marker — avoids stray drops on pan-like drags.
    if (dist(this.downPt, p) < DRAG_PX / ctx.vp.scale) {
      ctx.commitMarkup({ ...common(ctx, SUBJECT.count, "count"), type: "count", x: p.x, y: p.y });
    }
    this.downPt = null;
  }
  drawGhost(): void {}
  cancel(): void {
    this.downPt = null;
  }
}

/** Signed perpendicular distance of p from the line a→b (matches lengthDimPoints). */
function perpOffset(a: Point, b: Point, p: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return ((p.x - a.x) * -dy + (p.y - a.y) * dx) / len;
}

/**
 * Length Dimension: THREE clicks — A, then B (the measured span), then move to
 * pull the dimension line off to a perpendicular offset and click to commit.
 * The label shows the calibrated A→B distance (independent of the offset).
 */
export class LengthDimTool implements Tool {
  readonly id: string;
  private a: Point | null = null;
  private b: Point | null = null;
  private cursor: Point | null = null;

  /** `manual` = the Draw ▸ Dimension tool: user-entered text, no auto length. */
  constructor(private readonly manual = false) {
    this.id = manual ? "dimension" : "lengthdim";
  }

  onPointerDown(p: Point, ctx: ToolContext): void {
    if (!this.a) {
      this.a = p;
      this.cursor = p;
    } else if (!this.b) {
      if (dist(this.a, p) < 1) return; // ignore a zero-length span
      this.b = p;
      this.cursor = p;
    } else {
      const m = this.build(ctx, perpOffset(this.a, this.b, p));
      if (m) ctx.commitMarkup(m);
      this.cancel();
    }
    ctx.requestRedrawGhost();
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.a) return;
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  onPointerUp(): void {}

  /**
   * §138 — the SPAN runs from the first point, and only the span is offered.
   *
   * ⚠⚠ Once both ends are set the next click sets how far the dimension LINE
   * sits off that span — a presentation offset in PDF points, not a measured
   * length. A typed `12'` there would be read as twelve feet of drawing and
   * fling the label that far from the wall it annotates, so the tool returns
   * null and the keystroke falls through to the shortcut map exactly as it does
   * for a tool that offers nothing at all. **Refusing to offer a field whose
   * meaning we cannot state is the same rule the parser follows for `12-6`.**
   */
  precisionAnchor(): Point | null {
    return this.b ? null : this.a;
  }

  /** §138 — the way the span in progress is already pointing. */
  precisionDirection(): number | null {
    return directionDeg(this.precisionAnchor(), this.cursor);
  }

  /** §43.1 — a typed first end of the span, as a first click places it. */
  precisionStart(p: Point, ctx: ToolContext): void {
    if (this.a) return;
    this.a = p;
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  /** §138 — an exact far end; the offset is still picked with the pointer.
   *  ⚠ The zero-length guard is the click path's, kept because a typed `0` and
   *  a click in the same place produce the same degenerate span. */
  precisionCommit(p: Point, ctx: ToolContext): void {
    if (!this.a || this.b) return;
    if (dist(this.a, p) < 1) return;
    this.b = p;
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.a || !this.cursor) return;
    if (!this.b) {
      // Rubber-band the span before the second click.
      const s = pdfToScreen(ctx.vp, ctx.pageHeight, this.a.x, this.a.y);
      const e = pdfToScreen(ctx.vp, ctx.pageHeight, this.cursor.x, this.cursor.y);
      ctx2d.save();
      ctx2d.strokeStyle = "#00a2ff";
      ctx2d.lineWidth = 1.5;
      ctx2d.setLineDash([6, 4]);
      ctx2d.beginPath();
      ctx2d.moveTo(s.x, s.y);
      ctx2d.lineTo(e.x, e.y);
      ctx2d.stroke();
      ctx2d.restore();
      return;
    }
    const m = this.build(ctx, perpOffset(this.a, this.b, this.cursor));
    if (!m) return;
    // A manual dimension has no auto length; hint that text comes next.
    const label = this.manual ? "Text…" : ghostMeasureLabel(m, ctx);
    drawMarkup(ctx2d, m, ctx.vp, ctx.pageHeight, { measureLabel: label });
  }

  cancel(): void {
    this.a = null;
    this.b = null;
    this.cursor = null;
  }

  private build(ctx: ToolContext, offset: number): Markup | null {
    if (!this.a || !this.b) return null;
    const base = this.manual
      ? { ...common(ctx, "Dimension", "dimension"), manual: true as const, manualText: "" }
      : common(ctx, "Length Dimension", "lengthdim");
    return {
      ...base,
      type: "lengthdim",
      x1: this.a.x,
      y1: this.a.y,
      x2: this.b.x,
      y2: this.b.y,
      offset,
    };
  }
}


/**
 * §43.1.1 — Set Origin. Click where 0,0 is; then either click a second point for
 * the direction of +X, or press Enter to keep +X along the sheet. A DRAG from the
 * origin gives the direction in one gesture. Creates no markup.
 *
 * ⚠ The point it reports is the one the pointer gave it — already SNAPPED by the
 * Viewport like every tool's (ends, corners, PDF content) — which is what makes
 * an origin on a column grid line or a title-block corner land exactly on it.
 */
export class SetOriginTool implements Tool {
  readonly id = "setorigin";
  private origin: Point | null = null;
  private cursor: Point | null = null;
  private down = false;
  private moved = false;
  private waiting = false;

  onPointerDown(p: Point, ctx: ToolContext): void {
    if (this.waiting && this.origin) {
      this.finish(this.origin, p, ctx);
      return;
    }
    this.origin = p;
    this.cursor = p;
    this.down = true;
    this.moved = false;
    this.waiting = false;
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.origin) return;
    this.cursor = p;
    if (this.down && !this.moved && dist(this.origin, p) > DRAG_PX / ctx.vp.scale) this.moved = true;
    ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.origin) return;
    this.down = false;
    if (this.moved || dist(this.origin, p) > DRAG_PX / ctx.vp.scale) {
      this.finish(this.origin, p, ctx);
    } else {
      this.waiting = true;
      this.cursor = p;
      ctx.requestRedrawGhost();
    }
  }

  /** Enter: keep +X along the sheet. */
  complete(ctx: ToolContext): void {
    if (this.origin) this.finish(this.origin, null, ctx);
  }

  private finish(origin: Point, toward: Point | null, ctx: ToolContext): void {
    /* ⚠ A second point ON the origin names no direction; it is treated as none
       rather than as an angle computed from a zero-length vector. */
    const direction = toward && dist(origin, toward) > DRAG_PX / ctx.vp.scale ? toward : null;
    ctx.setOrigin?.({ point: origin, toward: direction });
    this.cancel();
    ctx.requestRedrawGhost();
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.origin) return;
    const o = pdfToScreen(ctx.vp, ctx.pageHeight, this.origin.x, this.origin.y);
    ctx2d.save();
    ctx2d.strokeStyle = "#00a2ff";
    ctx2d.lineWidth = 1.5;
    ctx2d.beginPath();
    ctx2d.arc(o.x, o.y, 5, 0, Math.PI * 2);
    ctx2d.stroke();
    if (this.cursor && dist(this.origin, this.cursor) > DRAG_PX / ctx.vp.scale) {
      const c = pdfToScreen(ctx.vp, ctx.pageHeight, this.cursor.x, this.cursor.y);
      ctx2d.setLineDash([6, 4]);
      ctx2d.beginPath();
      ctx2d.moveTo(o.x, o.y);
      ctx2d.lineTo(c.x, c.y);
      ctx2d.stroke();
    }
    ctx2d.restore();
  }

  cancel(): void {
    this.origin = null;
    this.cursor = null;
    this.down = false;
    this.moved = false;
    this.waiting = false;
  }
}

export class CalibrateTool implements Tool {
  readonly id = "setscale";
  private start: Point | null = null;
  private current: Point | null = null;
  private down = false;
  private moved = false;
  private waiting = false;

  onPointerDown(p: Point, ctx: ToolContext): void {
    if (this.waiting && this.start) {
      this.finishMeasure(this.start, p, ctx);
      return;
    }
    this.start = p;
    this.current = p;
    this.down = true;
    this.moved = false;
    this.waiting = false;
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.start) return;
    this.current = p;
    if (this.down && !this.moved && dist(this.start, p) > DRAG_PX / ctx.vp.scale) this.moved = true;
    ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.start) return;
    this.down = false;
    const far = dist(this.start, p) > DRAG_PX / ctx.vp.scale;
    if (this.moved || far) this.finishMeasure(this.start, p, ctx);
    else {
      this.waiting = true;
      this.current = p;
      ctx.requestRedrawGhost();
    }
  }

  private finishMeasure(a: Point, b: Point, ctx: ToolContext): void {
    if (dist(a, b) > 0) ctx.beginCalibrate?.({ a, b });
    this.cancel();
    ctx.requestRedrawGhost();
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.start || !this.current || (!this.down && !this.waiting)) return;
    const s = pdfToScreen(ctx.vp, ctx.pageHeight, this.start.x, this.start.y);
    const e = pdfToScreen(ctx.vp, ctx.pageHeight, this.current.x, this.current.y);
    ctx2d.save();
    ctx2d.strokeStyle = "#00a2ff";
    ctx2d.lineWidth = 1.5;
    ctx2d.setLineDash([6, 4]);
    ctx2d.beginPath();
    ctx2d.moveTo(s.x, s.y);
    ctx2d.lineTo(e.x, e.y);
    ctx2d.stroke();
    ctx2d.setLineDash([]);
    for (const pt of [s, e]) {
      ctx2d.beginPath();
      ctx2d.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
      ctx2d.stroke();
    }
    ctx2d.restore();
  }

  cancel(): void {
    this.start = null;
    this.current = null;
    this.down = false;
    this.moved = false;
    this.waiting = false;
  }
}

/**
 * Region Scale (Viewport, spec §9): TWO phases. First drag a rectangle = the
 * region bounds; then drag a known distance inside it. The two endpoints + the
 * rect go to the app via `beginCalibrate({..., regionRect})`, which stores a
 * per-region local scale. Creates no markup.
 */
export class CalibrateRegionTool implements Tool {
  readonly id = "regionscale";
  private phase: "rect" | "measure" = "rect";
  private a: Point | null = null;
  private b: Point | null = null;
  private rect: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  private down = false;

  onPointerDown(p: Point): void {
    this.a = p;
    this.b = p;
    this.down = true;
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.a) return;
    this.b = p;
    ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.a) return;
    this.down = false;
    this.b = p;
    if (this.phase === "rect") {
      const r = {
        minX: Math.min(this.a.x, p.x),
        minY: Math.min(this.a.y, p.y),
        maxX: Math.max(this.a.x, p.x),
        maxY: Math.max(this.a.y, p.y),
      };
      if (r.maxX - r.minX < 4 || r.maxY - r.minY < 4) {
        this.reset(ctx);
        return; // too small — ignore
      }
      this.rect = r;
      this.phase = "measure";
      this.a = null;
      this.b = null;
      ctx.requestRedrawGhost();
    } else if (this.rect) {
      if (dist(this.a, p) > 0) ctx.beginCalibrate?.({ a: this.a, b: p, regionRect: this.rect });
      this.reset(ctx);
    }
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    ctx2d.save();
    ctx2d.strokeStyle = "#00a2ff";
    ctx2d.lineWidth = 1.5;
    // The committed region rect (solid, faint) once we're measuring inside it.
    if (this.rect) {
      const tl = pdfToScreen(ctx.vp, ctx.pageHeight, this.rect.minX, this.rect.maxY);
      const br = pdfToScreen(ctx.vp, ctx.pageHeight, this.rect.maxX, this.rect.minY);
      ctx2d.globalAlpha = 0.6;
      ctx2d.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx2d.globalAlpha = 1;
    }
    if (this.a && this.b) {
      const s = pdfToScreen(ctx.vp, ctx.pageHeight, this.a.x, this.a.y);
      const e = pdfToScreen(ctx.vp, ctx.pageHeight, this.b.x, this.b.y);
      ctx2d.setLineDash([6, 4]);
      if (this.phase === "rect") {
        ctx2d.strokeRect(s.x, s.y, e.x - s.x, e.y - s.y); // rubber-band rectangle
      } else {
        ctx2d.beginPath(); // measuring line inside the region
        ctx2d.moveTo(s.x, s.y);
        ctx2d.lineTo(e.x, e.y);
        ctx2d.stroke();
      }
      ctx2d.setLineDash([]);
    }
    ctx2d.restore();
  }

  cancel(): void {
    this.phase = "rect";
    this.a = null;
    this.b = null;
    this.rect = null;
    this.down = false;
  }

  private reset(ctx: ToolContext): void {
    this.cancel();
    ctx.requestRedrawGhost();
  }
}

/**
 * Transient region picker: drag a rectangle, and on release its canonical bounds
 * go to the app via `deliver`. Creates no markup — the app activates one of
 * these and reverts to Select afterwards. Instances: Create Page Labels ▸ From
 * Region (`labelregion`), a flag's Snapshot View ▸ Get Rectangle
 * (`snapshotregion`), Hyperlink, Space, and Crop Pages (`croppage`).
 */
/**
 * A tool that delivers a single CLICKED POINT and creates no markup itself.
 *
 * Dynamic Fill needs a point, not a rectangle: the shape comes from the
 * drawing's own linework, which is the entire feature. Delivered on pointer-UP
 * so a click that turns into a drag — a user who meant to pan — does not fire a
 * fill they did not ask for.
 */
export class PointPickTool implements Tool {
  private down: Point | null = null;

  constructor(
    readonly id: string,
    private readonly deliver: (ctx: ToolContext, p: Point) => void,
  ) {}

  onPointerDown(p: Point): void {
    this.down = p;
  }

  onPointerMove(): void {}

  onPointerUp(p: Point, ctx: ToolContext): void {
    const start = this.down;
    this.down = null;
    if (!start) return;
    // A few pixels of travel is a click with a shaky hand; more is a drag.
    if (Math.hypot(p.x - start.x, p.y - start.y) > 4) return;
    this.deliver(ctx, p);
  }

  drawGhost(): void {}

  /** Escape mid-click just abandons the pending point; nothing was created. */
  cancel(): void {
    this.down = null;
  }
}

export class RegionPickTool implements Tool {
  private a: Point | null = null;
  private b: Point | null = null;
  private down = false;

  constructor(
    readonly id: string,
    private readonly deliver: (ctx: ToolContext, rect: { minX: number; minY: number; maxX: number; maxY: number }) => void,
  ) {}

  onPointerDown(p: Point): void {
    this.a = p;
    this.b = p;
    this.down = true;
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.down) return;
    this.b = p;
    ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.a) return;
    this.down = false;
    const r = {
      minX: Math.min(this.a.x, p.x),
      minY: Math.min(this.a.y, p.y),
      maxX: Math.max(this.a.x, p.x),
      maxY: Math.max(this.a.y, p.y),
    };
    this.cancel();
    ctx.requestRedrawGhost();
    if (r.maxX - r.minX >= 4 && r.maxY - r.minY >= 4) this.deliver(ctx, r);
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.a || !this.b) return;
    const s = pdfToScreen(ctx.vp, ctx.pageHeight, this.a.x, this.a.y);
    const e = pdfToScreen(ctx.vp, ctx.pageHeight, this.b.x, this.b.y);
    ctx2d.save();
    ctx2d.strokeStyle = "#00a2ff";
    ctx2d.lineWidth = 1.5;
    ctx2d.setLineDash([6, 4]);
    ctx2d.strokeRect(s.x, s.y, e.x - s.x, e.y - s.y);
    ctx2d.setLineDash([]);
    ctx2d.restore();
  }

  cancel(): void {
    this.a = null;
    this.b = null;
    this.down = false;
  }
}

/**
 * A two-point pick — drag a SEGMENT, not a box (Feature_list.md §1742).
 *
 * A matchline is the edge a sheet continues across, so what matters is the two
 * endpoints and their ORDER. ⚠ The order is delivered as drawn and is not
 * normalised: `alignMatchlines` joins START to START, and matching a start to an
 * end flips the joining sheet end-for-end — which reads as a plausible layout
 * with every room on the wrong side of the seam. Sorting these points "tidily"
 * would silently do exactly that.
 *
 * ⚠ Refuses a segment shorter than 4pt: a click that barely moved is a misclick,
 * and a zero-length matchline gives `alignMatchlines` no direction to work with.
 */
export class LinePickTool implements Tool {
  private a: Point | null = null;
  private b: Point | null = null;
  private down = false;

  constructor(
    readonly id: string,
    private readonly deliver: (ctx: ToolContext, seg: { a: Point; b: Point }) => void,
  ) {}

  onPointerDown(p: Point): void {
    this.a = p;
    this.b = p;
    this.down = true;
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.down) return;
    this.b = p;
    ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.a) return;
    this.down = false;
    const a = this.a;
    this.cancel();
    ctx.requestRedrawGhost();
    if (Math.hypot(p.x - a.x, p.y - a.y) >= 4) this.deliver(ctx, { a, b: p });
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.a || !this.b) return;
    const s = pdfToScreen(ctx.vp, ctx.pageHeight, this.a.x, this.a.y);
    const e = pdfToScreen(ctx.vp, ctx.pageHeight, this.b.x, this.b.y);
    ctx2d.save();
    ctx2d.strokeStyle = "#00a2ff";
    ctx2d.lineWidth = 2;
    ctx2d.setLineDash([8, 4]);
    ctx2d.beginPath();
    ctx2d.moveTo(s.x, s.y);
    ctx2d.lineTo(e.x, e.y);
    ctx2d.stroke();
    ctx2d.setLineDash([]);
    ctx2d.restore();
  }

  cancel(): void {
    this.a = null;
    this.b = null;
    this.down = false;
  }
}

/** Capture (snapshot): drag a region; its pixels (page + markups) become an
 *  image markup placed over the region, selected so it can be moved/copied. */
export class CaptureTool implements Tool {
  readonly id = "capture";
  private a: Point | null = null;
  private b: Point | null = null;
  private down = false;

  onPointerDown(p: Point): void {
    this.a = p;
    this.b = p;
    this.down = true;
  }
  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.down) return;
    this.b = p;
    ctx.requestRedrawGhost();
  }
  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.a) return;
    this.down = false;
    const rect = {
      minX: Math.min(this.a.x, p.x),
      minY: Math.min(this.a.y, p.y),
      maxX: Math.max(this.a.x, p.x),
      maxY: Math.max(this.a.y, p.y),
    };
    this.a = this.b = null;
    ctx.requestRedrawGhost();
    if (rect.maxX - rect.minX < 4 || rect.maxY - rect.minY < 4) return;
    const src = ctx.captureRegion?.(rect);
    if (!src) return;
    const m: Markup = {
      ...common(ctx, "Snapshot", "capture"),
      type: "image",
      src,
      x: rect.minX,
      y: rect.minY,
      width: rect.maxX - rect.minX,
      height: rect.maxY - rect.minY,
    };
    ctx.commitMarkup(m);
    ctx.setSelection([m.id]);
  }
  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.a || !this.b) return;
    const s = pdfToScreen(ctx.vp, ctx.pageHeight, this.a.x, this.a.y);
    const e = pdfToScreen(ctx.vp, ctx.pageHeight, this.b.x, this.b.y);
    ctx2d.save();
    ctx2d.strokeStyle = "#00a2ff";
    ctx2d.lineWidth = 1.5;
    ctx2d.setLineDash([6, 4]);
    ctx2d.strokeRect(s.x, s.y, e.x - s.x, e.y - s.y);
    ctx2d.setLineDash([]);
    ctx2d.restore();
  }
  cancel(): void {
    this.a = this.b = null;
    this.down = false;
  }
}
