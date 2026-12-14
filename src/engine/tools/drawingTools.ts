import { ghostMeasureLabel, dist, directionDeg, common, type MakeMarkup, DRAG_PX, ERASER_RADIUS_PX, POLY_SNAP_PX, SUBJECT } from "./shared";
import type { Markup } from "../scene/markup";
import { groupSiblingIds, markupBounds } from "../scene/markup";
import { drawMarkup } from "../render/MarkupRenderer";
import { lassoSelect } from "../geometry/lasso";
import { erasedByStroke } from "../geometry/eraser";
import { pdfToScreen } from "../viewport/ViewportTransform";
import type { Point, Tool, ToolContext } from "./Tool";

/**
 * Two-point tool (rectangle / ellipse / line / arrow) supporting BOTH methods:
 *  - click-drag: press (p1) → drag → release (p2) commits.
 *  - click-click: click (p1) → move (ghost rubber-bands) → click (p2) commits.
 */
export class ShapeTool implements Tool {
  private start: Point | null = null;
  private current: Point | null = null;
  private down = false;
  private moved = false;
  private waiting = false;

  /**
   * ⚠ `repeatable` stays armed after a commit, ignoring
   * `behavior.revertToSelectAfterDraw`. It is for tools whose whole use is
   * REPETITION — you do not mark one region for redaction and stop.
   */
  constructor(
    readonly id: string,
    private readonly make: MakeMarkup,
    readonly repeatable = false,
  ) {}

  onPointerDown(p: Point, ctx: ToolContext): void {
    if (this.waiting && this.start) {
      const m = this.make(this.start, p, ctx);
      if (m) ctx.commitMarkup(m);
      this.finish(ctx);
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
    if (this.down && !this.moved) {
      if (dist(this.start, p) > DRAG_PX / ctx.vp.scale) this.moved = true;
    }
    ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.start) return;
    this.down = false;
    const far = dist(this.start, p) > DRAG_PX / ctx.vp.scale;
    if (this.moved || far) {
      const m = this.make(this.start, p, ctx);
      if (m) ctx.commitMarkup(m);
      this.finish(ctx);
    } else {
      this.waiting = true;
      this.current = p;
      ctx.requestRedrawGhost();
    }
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.start || !this.current || (!this.down && !this.waiting)) return;
    const m = this.make(this.start, this.current, ctx);
    if (m) drawMarkup(ctx2d, m, ctx.vp, ctx.pageHeight, { measureLabel: ghostMeasureLabel(m, ctx) });
  }

  cancel(): void {
    this.start = null;
    this.current = null;
    this.down = false;
    this.moved = false;
    this.waiting = false;
  }

  /** §138 — a typed distance runs from the first point. */
  precisionAnchor(): Point | null {
    return this.start;
  }

  /** §138 — the way the rubber band is already pointing. */
  precisionDirection(): number | null {
    return directionDeg(this.start, this.current);
  }

  /**
   * §43.1 — a typed first corner. Leaves the tool exactly where a CLICK-and-release
   * does: waiting for the second point, which may then be clicked or typed.
   */
  precisionStart(p: Point, ctx: ToolContext): void {
    if (this.start) return;
    this.start = p;
    this.current = p;
    this.down = false;
    this.moved = false;
    this.waiting = true;
    ctx.requestRedrawGhost();
  }

  /** §138 — an exact second point finishes the shape, exactly as a click does. */
  precisionCommit(p: Point, ctx: ToolContext): void {
    if (!this.start) return;
    const m = this.make(this.start, p, ctx);
    if (m) ctx.commitMarkup(m);
    this.finish(ctx);
  }

  private finish(ctx: ToolContext): void {
    this.cancel();
    ctx.requestRedrawGhost();
  }
}

const PEN_MIN_DIST = 1.5; // min screen px between recorded freehand points

/** Freehand pen: collect points while dragging, commit on release. */
/**
 * §328 — **Lasso: a free-form loop that SELECTS.**
 *
 * ⚠⚠ It creates no markup, and that is the whole difference from `PenTool`,
 * which it otherwise resembles exactly. The stroke is a gesture, not ink: it
 * lives on the ghost layer for the length of the drag and leaves nothing behind.
 *
 * ⚠ Registered as an ordinary registry tool rather than a `NavTool`. Nav tools
 * bypass the registry because they drive the viewport or a DOM overlay; the
 * lasso needs pointer handling and a ghost like any drawing tool, and only its
 * RESULT is a selection.
 *
 * Which markups it catches — and why enclosing rather than crossing — is
 * `geometry/lasso.ts`, along with why `marqueeFlip` is deliberately not
 * consulted.
 */
export class LassoTool implements Tool {
  readonly id = "lasso";
  private pts: Point[] = [];
  private drawing = false;

  onPointerDown(p: Point): void {
    this.drawing = true;
    this.pts = [p];
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.drawing) return;
    const last = this.pts[this.pts.length - 1];
    // Same minimum spacing as the pen: a loop drawn slowly should not become
    // thousands of points, each of which the ray cast below must cross.
    if (dist(last, p) >= PEN_MIN_DIST / ctx.vp.scale) {
      this.pts.push(p);
      ctx.requestRedrawGhost();
    }
  }

  onPointerUp(_p: Point, ctx: ToolContext): void {
    if (!this.drawing) return;
    this.drawing = false;
    const ring = this.pts;
    this.pts = [];
    ctx.requestRedrawGhost();
    // ⚠ A click, or a loop too small to enclose anything, must not clear the
    // selection AND must not select everything. `lassoSelect` refuses a ring of
    // fewer than three points; leaving early here keeps a stray click harmless.
    if (ring.length < 3) return;
    const all = ctx.pageMarkups();
    const hit = lassoSelect(ring, all);
    /**
     * ⚠ Whole groups, exactly as the marquee does. A group that is partly inside
     * the loop is still one object, and selecting half of it would let the next
     * drag tear a stamp apart.
     *
     * ⚠⚠ NOT covered by `probe-lasso.mjs`: its scene has no groups, and removing
     * this expansion fails nothing there. Measured by mutation, and said here
     * rather than left for someone to assume otherwise — the marquee's identical
     * rule is what it rests on.
     */
    const expanded = new Set<string>();
    for (const id of hit) for (const sid of groupSiblingIds(all, id)) expanded.add(sid);
    ctx.setSelection([...expanded]);
  }

  /**
   * The loop as it is drawn: dashed, and CLOSED back to the start so the shape
   * on screen is the shape being tested. An open trail would show the user a
   * stroke while the selection used a polygon they were never shown.
   */
  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (this.pts.length < 2) return;
    const scr = this.pts.map((q) => pdfToScreen(ctx.vp, ctx.pageHeight, q.x, q.y));
    ctx2d.save();
    ctx2d.setLineDash([6, 4]);
    ctx2d.lineWidth = 1.5;
    ctx2d.strokeStyle = "#00a2ff";
    ctx2d.beginPath();
    ctx2d.moveTo(scr[0].x, scr[0].y);
    for (const q of scr.slice(1)) ctx2d.lineTo(q.x, q.y);
    ctx2d.closePath();
    ctx2d.stroke();
    ctx2d.restore();
  }

  cancel(): void {
    this.pts = [];
    this.drawing = false;
  }
}


export class PenTool implements Tool {
  readonly id = "pen";
  private pts: Point[] = [];
  private drawing = false;

  onPointerDown(p: Point): void {
    this.drawing = true;
    this.pts = [p];
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.drawing) return;
    const last = this.pts[this.pts.length - 1];
    if (dist(last, p) >= PEN_MIN_DIST / ctx.vp.scale) {
      this.pts.push(p);
      ctx.requestRedrawGhost();
    }
  }

  onPointerUp(_p: Point, ctx: ToolContext): void {
    if (!this.drawing) return;
    this.drawing = false;
    if (this.pts.length >= 2) {
      ctx.commitMarkup({ ...common(ctx, "Pen", "pen"), type: "pen", points: this.pts });
    }
    this.pts = [];
    ctx.requestRedrawGhost();
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (this.pts.length < 2) return;
    drawMarkup(ctx2d, { ...common(ctx, "Pen", "pen"), type: "pen", points: this.pts }, ctx.vp, ctx.pageHeight);
  }

  cancel(): void {
    this.drawing = false;
    this.pts = [];
  }
}

/**
 * §556 / §905 — **Eraser: "Removes pen and highlighter markups."**
 *
 * Which markups that IS — and why it is one type here rather than two, and the
 * text markup it must not touch — is `geometry/eraser.ts`. This class is the
 * gesture only.
 *
 * ⚠⚠ **IT MARKS DURING THE DRAG AND DELETES ONCE ON RELEASE, AND THAT IS FOR
 * UNDO.** Deleting each stroke as the sweep reaches it would push one command
 * per stroke, so a single sweep across five strokes would take FIVE undos to put
 * back — and the user performed one action. The doomed set is drawn struck
 * through while the button is down, so nothing is hidden; the sheet just does
 * not change until the gesture is finished.
 * ⚠ The cost, stated rather than discovered: the strokes stay VISIBLE under the
 * cursor until release. Live removal with one undo step is possible but needs a
 * command built before the removal rather than after it —
 * `DeleteMarkupsCommand` snapshots from the store in its constructor, so
 * removing first leaves it with nothing to restore.
 *
 * ⚠ It never calls `commitMarkup`, which is the only path that reverts to
 * Select — so the eraser stays armed across sweeps with no `repeatable` flag
 * needed. Said here because the ABSENCE of that flag looks like an oversight.
 */
export class EraserTool implements Tool {
  readonly id = "eraser";
  private pts: Point[] = [];
  private drawing = false;
  private doomed = new Set<string>();

  /** Ink under the nib, excluding anything the delete would refuse anyway. */
  private sweep(seg: Point[], ctx: ToolContext): void {
    /* ⚠ LOCKED MARKUPS ARE FILTERED HERE, not in the geometry.
       `DeleteMarkupsCommand` skips them regardless, so without this the ghost
       would strike through a locked stroke and then leave it on the sheet — the
       tool promising something it does not do. */
    const targets = ctx.pageMarkups().filter((m) => !ctx.isLocked(m));
    for (const id of erasedByStroke(seg, ERASER_RADIUS_PX / ctx.vp.scale, targets)) {
      this.doomed.add(id);
    }
  }

  onPointerDown(p: Point, ctx: ToolContext): void {
    this.drawing = true;
    this.pts = [p];
    this.doomed.clear();
    // ⚠ A TAP must erase. Down+up with no move in between never reaches
    // `onPointerMove`, so the first point is swept here or a click does nothing.
    this.sweep([p], ctx);
    ctx.requestRedrawGhost();
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.drawing) return;
    const last = this.pts[this.pts.length - 1];
    if (dist(last, p) < PEN_MIN_DIST / ctx.vp.scale) return;
    /* ⚠⚠ The NEW SEGMENT is swept, not the accumulated path: the union over
       segments is the union of the per-segment answers, so this is the same
       result at O(markups) per event instead of O(path × markups) — and a long
       sweep over a busy sheet is exactly when a tool must not stutter. */
    this.sweep([last, p], ctx);
    this.pts.push(p);
    ctx.requestRedrawGhost();
  }

  onPointerUp(_p: Point, ctx: ToolContext): void {
    if (!this.drawing) return;
    this.drawing = false;
    const ids = [...this.doomed];
    this.pts = [];
    this.doomed.clear();
    ctx.requestRedrawGhost();
    // ⚠ Guarded: an empty delete would still push an undo entry, so a stray
    // click on blank paper would silently consume a step of the user's history.
    if (ids.length) ctx.deleteMarkups(ids);
  }

  /**
   * The nib, the swept path, and every stroke about to go.
   *
   * ⚠ The doomed strokes are drawn OVER, not hidden — the sheet is unchanged
   * until release, so an outline that did not match what is really there would
   * be the tool lying about its own state.
   */
  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    const r = ERASER_RADIUS_PX;
    ctx2d.save();

    if (this.doomed.size) {
      const doomedMarks = ctx.pageMarkups().filter((m) => this.doomed.has(m.id));
      ctx2d.strokeStyle = "#ff3b30";
      ctx2d.lineWidth = 2;
      ctx2d.setLineDash([4, 3]);
      for (const m of doomedMarks) {
        const b = markupBounds(m);
        const a = pdfToScreen(ctx.vp, ctx.pageHeight, b.minX, b.maxY);
        const c = pdfToScreen(ctx.vp, ctx.pageHeight, b.maxX, b.minY);
        ctx2d.strokeRect(a.x, a.y, c.x - a.x, c.y - a.y);
      }
      ctx2d.setLineDash([]);
    }

    if (this.pts.length) {
      const scr = this.pts.map((q) => pdfToScreen(ctx.vp, ctx.pageHeight, q.x, q.y));
      if (scr.length > 1) {
        ctx2d.strokeStyle = "rgba(255,59,48,0.35)";
        ctx2d.lineWidth = r * 2;
        ctx2d.lineCap = "round";
        ctx2d.lineJoin = "round";
        ctx2d.beginPath();
        ctx2d.moveTo(scr[0].x, scr[0].y);
        for (const q of scr.slice(1)) ctx2d.lineTo(q.x, q.y);
        ctx2d.stroke();
      }
      // The nib itself, so the radius on screen is the radius being tested.
      const tip = scr[scr.length - 1];
      ctx2d.strokeStyle = "#ff3b30";
      ctx2d.lineWidth = 1.5;
      ctx2d.beginPath();
      ctx2d.arc(tip.x, tip.y, r, 0, Math.PI * 2);
      ctx2d.stroke();
    }
    ctx2d.restore();
  }

  cancel(): void {
    this.drawing = false;
    this.pts = [];
    this.doomed.clear();
  }
}

/** What a PolyTool builds: a plain shape, a polylength measurement, or an area. */
type PolyKind = "shape" | "polylength" | "area";

/** Multi-click polyline (open) / polygon (closed). Double-click or Enter finishes;
 *  for a closed tool, clicking near the first vertex closes it. Measurement
 *  variants (`polylength` / `area`) show a live dimension label in the ghost. */
export class PolyTool implements Tool {
  private pts: Point[] = [];
  private cursor: Point | null = null;
  private lastClickAt = 0;
  private lastClickPt: Point | null = null;

  constructor(
    readonly id: string,
    private readonly closed: boolean,
    private readonly kind: PolyKind = "shape",
  ) {}

  onPointerDown(p: Point, ctx: ToolContext): void {
    const now = Date.now();
    const tol = POLY_SNAP_PX / ctx.vp.scale;
    const minPts = this.closed ? 3 : 2;
    const isDouble = this.lastClickPt !== null && now - this.lastClickAt < 350 && dist(p, this.lastClickPt) < tol;
    if (isDouble && this.pts.length >= minPts) {
      this.finish(ctx);
      return;
    }
    if (this.closed && this.pts.length >= 3 && dist(p, this.pts[0]) < tol) {
      this.finish(ctx);
      return;
    }
    this.pts.push(p);
    this.cursor = p;
    this.lastClickAt = now;
    this.lastClickPt = p;
    ctx.requestRedrawGhost();
  }

  /** §138 — a typed distance runs from the last vertex placed. */
  precisionAnchor(): Point | null {
    return this.pts.length ? this.pts[this.pts.length - 1] : null;
  }

  /**
   * §43.1 — a typed first vertex. ⚠ Like `precisionCommit`, it does NOT arm the
   * double-click detector: a typed point is not a click.
   */
  precisionStart(p: Point, ctx: ToolContext): void {
    if (this.pts.length) return;
    this.pts.push(p);
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  /** §138 — the way the segment in progress is already pointing. */
  precisionDirection(): number | null {
    return directionDeg(this.precisionAnchor(), this.cursor);
  }

  /**
   * §138 — an exact vertex, and the poly carries on.
   *
   * ⚠⚠ `lastClickAt` / `lastClickPt` are deliberately NOT updated. They exist to
   * detect the double-click that FINISHES the shape, and a typed vertex is not a
   * click — arming them would let two typed segments landing near one another
   * close the polygon on their own.
   */
  precisionCommit(p: Point, ctx: ToolContext): void {
    if (!this.pts.length) return;
    this.pts.push(p);
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (this.pts.length === 0) return;
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  onPointerUp(): void {}

  complete(ctx: ToolContext): void {
    this.finish(ctx);
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (this.pts.length === 0) return;
    const chain = this.cursor ? [...this.pts, this.cursor] : this.pts;
    const m = this.build(ctx, chain);
    drawMarkup(ctx2d, m, ctx.vp, ctx.pageHeight, { measureLabel: ghostMeasureLabel(m, ctx) });
  }

  cancel(): void {
    this.pts = [];
    this.cursor = null;
    this.lastClickPt = null;
  }

  private build(ctx: ToolContext, points: Point[]): Markup {
    if (this.kind === "area") {
      return { ...common(ctx, SUBJECT.area, "area"), type: "area", points };
    }
    if (this.kind === "polylength") {
      const subject = this.closed ? SUBJECT.perimeter : SUBJECT.polylength;
      const tool = this.closed ? "perimeter" : "multilength";
      return { ...common(ctx, subject, tool), type: "polylength", points, closed: this.closed };
    }
    return this.closed
      ? { ...common(ctx, "Polygon", "polygon"), type: "polygon", points }
      : { ...common(ctx, SUBJECT.polyline, "polyline"), type: "polyline", points };
  }

  private finish(ctx: ToolContext): void {
    const minPts = this.closed ? 3 : 2;
    if (this.pts.length >= minPts) ctx.commitMarkup(this.build(ctx, this.pts));
    this.cancel();
    ctx.requestRedrawGhost();
  }
}

/**
 * Arc tool: a 3-click circular arc — click the start, click the end, then move
 * to bow the arc (a point it passes through) and click to commit.
 */
export class ArcTool implements Tool {
  readonly id = "arc";
  private a: Point | null = null;
  private b: Point | null = null;
  private cursor: Point | null = null;

  onPointerDown(p: Point, ctx: ToolContext): void {
    if (!this.a) {
      this.a = p;
      this.cursor = p;
    } else if (!this.b) {
      if (dist(this.a, p) < 1) return;
      this.b = p;
      this.cursor = p;
    } else {
      const m = this.build(ctx, p);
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
   * §138 — the CHORD runs from the first point, and only the chord is offered.
   *
   * ⚠⚠ The third click bows the arc — a point it passes THROUGH — and there is
   * no dimension a draughtsman would type for it as a vector from the chord's
   * end. The number they mean is a mid-ordinate measured from the chord's
   * MIDDLE, so a field here would take a typed length and apply it to a
   * different quantity, off by the whole half-chord and plausible on screen.
   * Null once the chord is set: the keystroke falls through untouched.
   */
  precisionAnchor(): Point | null {
    return this.b ? null : this.a;
  }

  /** §138 — the way the chord in progress is already pointing. */
  precisionDirection(): number | null {
    return directionDeg(this.precisionAnchor(), this.cursor);
  }

  /** §43.1 — a typed first end of the chord, as a first click places it. */
  precisionStart(p: Point, ctx: ToolContext): void {
    if (this.a) return;
    this.a = p;
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  /** §138 — an exact chord end; the bow is still picked with the pointer.
   *  ⚠ The zero-length guard is the click path's — `dist < 1` there, and a
   *  typed `0` reaches the same degenerate chord by another road. */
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
      // Rubber-band the chord before the second click.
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
    const m = this.build(ctx, this.cursor);
    if (m) drawMarkup(ctx2d, m, ctx.vp, ctx.pageHeight);
  }

  cancel(): void {
    this.a = null;
    this.b = null;
    this.cursor = null;
  }

  private build(ctx: ToolContext, through: Point): Markup | null {
    if (!this.a || !this.b) return null;
    return {
      ...common(ctx, "Arc", "arc"),
      type: "arc",
      x1: this.a.x,
      y1: this.a.y,
      x2: this.b.x,
      y2: this.b.y,
      mx: through.x,
      my: through.y,
    };
  }
}
