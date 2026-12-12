import type { Markup } from "../scene/markup";
import { FLAG_HEIGHT, FLAG_WIDTH, groupSiblingIds, isCompositeGroup, markupBounds, markupCenter, markupRotation, measureLabelAnchor, newId, NOTE_SIZE, rotatePoint, setMarkupRotation } from "../scene/markup";
import { drawMarkup } from "../render/MarkupRenderer";
import { placedSize } from "../signature/signatureImage";
import { gripAt, type GripKind } from "../geometry/grips";
import { lassoSelect } from "../geometry/lasso";
import { erasedByStroke } from "../geometry/eraser";
import { groupGripPoints } from "../render/MarkupRenderer";
import { insertArrowBend, insertCalloutBend, resizeMarkup, scaleMarkupsAbout, spreadMarkupsAbout, translateMarkup } from "../scene/transform";
import { pdfToScreen } from "../viewport/ViewportTransform";
import { EllipseCutoutTool, PolygonCutoutTool } from "./cutoutTools";
import { PolygonPickTool } from "./polygonPickTool";
import { resolveToolStyle } from "../settings/schema";
import type { CustomTool } from "../settings/schema";
import { groupBounds } from "../scene/align";
import { useSettingsStore } from "../../state/settingsStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useSceneStore } from "../../state/sceneStore";
import { getSymbol, symbolSize, SYMBOLS } from "../symbols/symbols";
import { hasStampTokens, substituteStampTokens, consumeTokensIn } from "../symbols/stampVars";
import { isMeasurement, measureAnchor, measurementLabel } from "../measure/measurement";
import type { Point, Tool, ToolContext } from "./Tool";
import { currentAuthor } from "../../state/authorStore";

/** Live dimension label for a measurement markup being drawn (ghost preview). */
function ghostMeasureLabel(m: Markup, ctx: ToolContext): string | undefined {
  const anchor = measureAnchor(m);
  if (!anchor) return undefined;
  const cal = useCalibrationStore.getState().resolve(ctx.docId, ctx.page, anchor);
  const units = useSettingsStore.getState().settings.units;
  return measurementLabel(m, cal, units) ?? undefined;
}

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * §138 — the direction a gesture currently points: degrees CCW from +x in
 * canonical (Y-up) space, from the anchor toward the live cursor.
 *
 * ⚠⚠ **`null` IS NOT ZERO, AND THAT IS THE WHOLE POINT.** A typed distance with
 * no angle follows this direction, and a missing one silently defaulting to 0°
 * draws DUE EAST — a line of exactly the length asked for, pointing somewhere
 * nobody chose. `precisionInput.test.ts` already refuses `@abc` for that reason
 * ("must not become 0° — that draws due east"); this is the same hazard reached
 * from the other side, so the absence is reported and `projectNextPoint`
 * refuses.
 */
function directionDeg(from: Point | null, to: Point | null): number | null {
  if (!from || !to) return null;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.hypot(dx, dy) < 1e-9) return null;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

/** #rgb / #rrggbb → an rgba() string at the given alpha (for translucent fills). */
function hexToRgba(hex: string, alpha: number): string {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  if (h.length !== 6 || Number.isNaN(n)) return `rgba(0,162,255,${alpha})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/** Common metadata + style (from the user's settings template) for a new markup. */
function common(ctx: ToolContext, subject: string, tool: string) {
  const settings = useSettingsStore.getState().settings;
  // A Takeoff Tools measurement preset overrides the default subject (and label)
  // so an estimator's runs land pre-tagged. Only applies to the tool it targets.
  const tk = useSceneStore.getState().activeTakeoff;
  const takeoff = tk && tk.tool === tool ? tk : null;
  // A Subject/Name pre-set in the Properties panel (before drawing) names the
  // run; a takeoff preset's subject wins over it.
  const ps = useSceneStore.getState().pendingSubject;
  const pending = ps && ps.tool === tool ? ps.text.trim() : "";
  return {
    id: newId(),
    page: ctx.page,
    layerId: ctx.activeLayerId,
    ...resolveToolStyle(settings, tool),
    author: currentAuthor(),
    createdAt: Date.now(),
    subject: takeoff?.subject ?? (pending || subject),
    ...(takeoff?.label ? { label: takeoff.label } : {}),
    ...(takeoff?.depth != null ? { depth: takeoff.depth } : {}),
  };
}

type MakeMarkup = (a: Point, b: Point, ctx: ToolContext) => Markup | null;

function rectMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const width = Math.abs(b.x - a.x);
  const height = Math.abs(b.y - a.y);
  if (width < 1 && height < 1) return null;
  return { ...common(ctx, "Rectangle", "rectangle"), type: "rectangle", x, y, width, height };
}

function ellipseMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  const rx = Math.abs(b.x - a.x) / 2;
  const ry = Math.abs(b.y - a.y) / 2;
  if (rx < 0.5 && ry < 0.5) return null;
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  return { ...common(ctx, "Ellipse", "ellipse"), type: "ellipse", cx, cy, rx, ry, angle: 0 };
}

function lineMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  if (dist(a, b) < 1) return null;
  return { ...common(ctx, "Line", "line"), type: "line", x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

function lengthMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  if (dist(a, b) < 1) return null;
  return { ...common(ctx, SUBJECT.length, "length"), type: "length", x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

const DRAG_PX = 3; // movement (screen px) that distinguishes a drag from a click

/**
 * Two-point tool (rectangle / ellipse / line / arrow) supporting BOTH methods:
 *  - click-drag: press (p1) → drag → release (p2) commits.
 *  - click-click: click (p1) → move (ghost rubber-bands) → click (p2) commits.
 */
class ShapeTool implements Tool {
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
class LassoTool implements Tool {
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

class PenTool implements Tool {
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
 * The eraser nib, in SCREEN pixels.
 *
 * ⚠ Screen, then divided by the zoom — like {@link PEN_MIN_DIST}. A canonical
 * radius would be a hairline zoomed in and swallow the sheet zoomed out, so the
 * tool would need re-learning at every scale.
 */
export const ERASER_RADIUS_PX = 10;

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
class EraserTool implements Tool {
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

const POLY_SNAP_PX = 8;

/**
 * Default Subject per tool, matching Bluebeam Revu's names.
 *
 * **Subject is not a label — it is the grouping key.** The Markups List rolls
 * takeoff totals up by Subject, so if our Length measurements said "Length" and
 * Revu's said "Length Measurement", a sheet containing both would show two
 * groups and split the total. Matching the names is what lets a drawing marked
 * up in Revu and finished here add up to one number.
 *
 * Only NEW markups get these; existing ones keep whatever Subject they were
 * saved with, because Subject is user-editable data and rewriting it would
 * silently regroup someone's finished takeoff.
 */
export const SUBJECT = {
  length: "Length Measurement",
  polylength: "Polylength Measurement",
  perimeter: "Perimeter",
  area: "Area Measurement",
  count: "Count Measurement",
  polyline: "PolyLine",
  text: "Text Box",
} as const;

/** What a PolyTool builds: a plain shape, a polylength measurement, or an area. */
type PolyKind = "shape" | "polylength" | "area";

/** Multi-click polyline (open) / polygon (closed). Double-click or Enter finishes;
 *  for a closed tool, clicking near the first vertex closes it. Measurement
 *  variants (`polylength` / `area`) show a live dimension label in the ghost. */
class PolyTool implements Tool {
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

const GRIP_PX = 6;

/** Is this selection an ENTIRE group? A partial one isn't a group any more, and
 *  scaling it would tear the stamp apart. */
function isWholeGroup(selected: Markup[], ctx: ToolContext): boolean {
  const gid = selected[0]?.groupId;
  if (!gid || !selected.every((m) => m.groupId === gid)) return false;
  return ctx.pageMarkups().filter((m) => m.groupId === gid).length === selected.length;
}

/** Which group handle (if any) is under `p`. */
function groupGripAt(
  b: { minX: number; minY: number; maxX: number; maxY: number },
  p: Point,
  tol: number,
): GripKind | null {
  for (const g of groupGripPoints(b)) {
    if (Math.hypot(p.x - g.x, p.y - g.y) <= tol) return g.kind;
  }
  return null;
}

/**
 * Selection tool: click to select the topmost markup (or empty to clear),
 * drag the body to move, or drag a grip to resize / move a line endpoint.
 * A completed move/resize is pushed as one undoable ModifyMarkupsCommand.
 */
class SelectTool implements Tool {
  readonly id = "select";
  private mode: "idle" | "move" | "resize" | "groupResize" | "rotate" | "marquee" = "idle";
  private last: Point | null = null;
  private gripKind: GripKind | null = null;
  /** Pre-drag copies + box for a GROUP resize (scaling a stamp as a unit). */
  private groupBefore: Markup[] = [];
  private groupBox: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  private before: Markup[] = [];
  private dirty = false;
  private lastDownAt = 0;
  private lastDownPt: Point | null = null;
  private rotCenter: Point | null = null;
  private rotStart = 0;
  private beforeRot = 0;
  /** Pointer position where a move began — the move applies an ABSOLUTE delta
   *  from here to the pre-drag copies, so snapping can adjust it without the
   *  per-frame drift an incremental delta would accumulate. */
  private dragStart: Point | null = null;
  /** Which markup the pointer actually landed on — a group drag needs to know,
   *  because a grabbed callout moves alone while its siblings stay put. */
  private grabbed: string | null = null;
  /** An Alt-click on a selected arrow/callout, armed on pointer-down and only
   *  applied on pointer-up if the pointer never moved (so Alt-DRAG stays free to
   *  mean "no snapping"). */
  private pendingBend: { id: string; at: Point } | null = null;
  private marqueeStart: Point | null = null;
  private marqueeCur: Point | null = null;

  onPointerDown(p: Point, ctx: ToolContext): void {
    this.dirty = false;

    // Double-click a text / callout / note markup to edit its text.
    const now = Date.now();
    const isDouble =
      this.lastDownPt !== null && now - this.lastDownAt < 350 && dist(p, this.lastDownPt) < 6 / ctx.vp.scale;
    this.lastDownAt = now;
    this.lastDownPt = p;
    if (isDouble) {
      const hit = ctx.hitTest(p);
      if (hit && (hit.type === "text" || hit.type === "callout" || hit.type === "note")) {
        ctx.beginText?.({ x: hit.x, y: hit.y + hit.height, markupId: hit.id });
        this.reset();
        return;
      }
      // Double-click a measurement (its geometry, or near its value label) to edit
      // the note/text inline on the label — Length, Multi-Length, Perimeter, Area
      // and Length Dimension.
      const nearLabel = (m: Markup): boolean => {
        const a = measureLabelAnchor(m);
        return !!a && dist(p, a) < 16 / ctx.vp.scale;
      };
      const dim =
        hit && isMeasurement(hit)
          ? hit
          : ctx.getSelectedMarkups().find((m) => isMeasurement(m) && nearLabel(m)) ?? null;
      if (dim && ctx.beginDimNote) {
        ctx.beginDimNote({ markupId: dim.id });
        this.reset();
        return;
      }
    }

    const selected = ctx.getSelectedMarkups();

    // Alt-click a selected arrow / callout leader inserts a bend point at the
    // click (one undoable step); the new grip is then draggable.
    //
    // Deferred to the pointer-UP with a no-movement check so Alt can also mean
    // "suppress snapping" during a DRAG. The two never collide: a bend is a
    // click, snap suppression only matters once you move.
    if (ctx.modifiers?.alt && selected.length === 1 && !ctx.isLocked(selected[0])) {
      const m = selected[0];
      const hit = ctx.hitTest(p);
      if (hit && hit.id === m.id && (m.type === "arrow" || m.type === "callout")) {
        this.pendingBend = { id: m.id, at: p };
        this.mode = "idle";
        this.last = p;
        return;
      }
    }

    // A whole group selected → its box has eight handles, like a Revu stamp.
    // Checked before the single-markup path because a group member's own grips
    // are not drawn, so they must not be grabbable either.
    if (selected.length > 1 && isWholeGroup(selected, ctx) && !selected.some((m) => ctx.isLocked(m))) {
      const gb = groupBounds(selected);
      const kind = groupGripAt(gb, p, GRIP_PX / ctx.vp.scale);
      if (kind) {
        this.mode = "groupResize";
        this.gripKind = kind;
        this.groupBefore = selected.map((m) => ({ ...m }));
        this.groupBox = gb;
        this.before = selected.map((m) => ({ ...m }));
        this.last = p;
        return;
      }
    }

    // Locked markups can't be resized (or moved — see the move loop below).
    // `isLocked` composes the markup's own flag with its layer's lock. A grouped
    // markup resizes through its GROUP's box (above), never on its own.
    if (selected.length === 1 && !ctx.isLocked(selected[0]) && !selected[0].groupId) {
      const kind = gripAt(selected[0], p, GRIP_PX / ctx.vp.scale);
      if (kind === "rotate") {
        this.mode = "rotate";
        this.before = [{ ...selected[0] }];
        this.rotCenter = markupCenter(selected[0]);
        this.rotStart = Math.atan2(p.y - this.rotCenter.y, p.x - this.rotCenter.x);
        this.beforeRot = markupRotation(selected[0]);
        this.last = p;
        return;
      }
      if (kind) {
        this.mode = "resize";
        this.gripKind = kind;
        this.before = [{ ...selected[0] }];
        this.last = p;
        return;
      }
    }

    const hit = ctx.hitTest(p);
    if (hit) {
      // Clicking any member of a group selects the WHOLE group — it moves as a
      // unit — EXCEPT a composite (a Cloud+ : parts joined by a leader), whose
      // parts Revu lets you select, move and resize on their own. Without this
      // the cloud can never be resized, because a grouped markup shows no
      // resize grips.
      if (!selected.some((m) => m.id === hit.id)) {
        const page = ctx.pageMarkups();
        ctx.setSelection(
          isCompositeGroup(page, hit.groupId) ? [hit.id] : groupSiblingIds(page, hit.id),
        );
      }
      this.mode = "move";
      this.last = p;
      this.dragStart = p;
      this.grabbed = hit.id;
      this.before = ctx.getSelectedMarkups().map((m) => ({ ...m }));
      return;
    }

    // Empty space: begin a marquee (rubber-band) select; a click with no drag
    // just clears (handled on release).
    ctx.setSelection([]);
    this.mode = "marquee";
    this.marqueeStart = p;
    this.marqueeCur = p;
    this.last = p;
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (this.mode === "marquee" && this.marqueeStart) {
      this.marqueeCur = p;
      ctx.requestRedrawGhost();
      return;
    }
    if (this.mode === "idle" || !this.last) return;
    if (this.mode === "rotate" && this.rotCenter && this.before[0]) {
      const cur = Math.atan2(p.y - this.rotCenter.y, p.x - this.rotCenter.x);
      ctx.replaceMarkup(setMarkupRotation(this.before[0], this.beforeRot + (cur - this.rotStart)));
      this.dirty = true;
      return;
    }
    if (this.mode === "groupResize" && this.gripKind && this.groupBox) {
      const b = this.groupBox;
      const w = b.maxX - b.minX;
      const h = b.maxY - b.minY;
      const k = this.gripKind;
      // The anchor is the corner/edge OPPOSITE the one being dragged, so that
      // side stays put — the same convention as a single markup's grips.
      const holdsRight = k === "nw" || k === "w" || k === "sw";
      const holdsTop = k === "sw" || k === "s" || k === "se";
      const anchor = {
        x: holdsRight ? b.maxX : b.minX,
        y: holdsTop ? b.maxY : b.minY,
      };
      const movesX = k !== "n" && k !== "s";
      const movesY = k !== "e" && k !== "w";
      let sx = movesX && w > 1e-6 ? Math.abs(p.x - anchor.x) / w : 1;
      let sy = movesY && h > 1e-6 ? Math.abs(p.y - anchor.y) / h : 1;
      // Shift keeps the stamp's proportions — the common case for a symbol.
      if (ctx.modifiers?.shift && movesX && movesY) {
        const s2 = Math.max(sx, sy);
        sx = s2;
        sy = s2;
      }
      // A stamp scaled to nothing can't be grabbed again; hold a floor.
      const MIN = 0.02;
      // A composite (a group holding a CALLOUT — Revu's Cloud+) spreads its
      // parts apart instead of scaling them: the cloud keeps its shape and the
      // attached leader stretches to cover the difference, which is what
      // stretching one of these means. A stamp has no callout in it and scales
      // as a single drawing, so it is unaffected.
      const composite = this.groupBefore.some((g) => g.type === "callout");
      const next = composite
        ? spreadMarkupsAbout(this.groupBefore, anchor, Math.max(MIN, sx), Math.max(MIN, sy))
        : scaleMarkupsAbout(this.groupBefore, anchor, Math.max(MIN, sx), Math.max(MIN, sy));
      for (const m of next) ctx.replaceMarkup(m);
      this.dirty = true;
      return;
    }
    if (this.mode === "resize" && this.gripKind) {
      const target = ctx.getSelectedMarkups()[0];
      if (!target) return;
      // Resize a rotated markup in its local frame (inverse-rotate the pointer
      // about the pre-drag centre so the box edges track the handles). Highlights
      // edit via world-space endpoints, so they skip this.
      const before = this.before[0];
      const rot = before && before.type !== "highlight" ? markupRotation(before) : 0;
      const lp = rot ? rotatePoint(p, markupCenter(before!), -rot) : p;
      ctx.replaceMarkup(resizeMarkup(target, this.gripKind, lp, { lockAspect: !!ctx.modifiers?.shift }));
      this.dirty = true;
      return;
    }
    // Move by an ABSOLUTE delta from the grab point applied to the pre-drag
    // copies. Incremental deltas can't be snapped: each frame's correction would
    // feed into the next and the markup would crawl away from the pointer.
    const origin = this.dragStart ?? this.last;
    let dx = p.x - origin.x;
    let dy = p.y - origin.y;
    this.last = p;
    // Locked markups stay put even in a multi-selection drag, so they must not
    // influence the snap either.
    const movers = this.before.filter((m) => !ctx.isLocked(m));
    // Alt suppresses snapping for this gesture (same escape hatch the drawing
    // tools use).
    if (!ctx.modifiers?.alt && ctx.snapDelta && movers.length) {
      const snapped = ctx.snapDelta(movers, dx, dy);
      dx = snapped.dx;
      dy = snapped.dy;
    }
    // Dragging a CALLOUT moves its BOX only: the leaders stay anchored at their
    // tips and stretch to the box's new edge (their origin is the box edge, so it
    // follows automatically). Hold Shift to move box and leaders together.
    //
    // ⚠ This holds INSIDE A GROUP, and that is the point. Revu's Cloud+ is a
    // cloud polygon plus a callout, grouped — so selecting the callout selects
    // the group, and moving the group rigidly dragged the cloud along with the
    // text. In Revu the text box moves and the leader stretches back to the
    // cloud, which stays put. Only the GRABBED callout moves; its group
    // siblings hold still, which is what makes the leader stretch visible.
    //
    // A group with no callout in it (a tool-chest stamp) is unaffected and still
    // moves as one piece — that is what stops a stamp coming apart.
    const grabbed = this.before.find((m) => m.id === this.grabbed);
    const calloutSolo = grabbed?.type === "callout" && !ctx.modifiers?.shift;
    for (const m of this.before) {
      if (ctx.isLocked(m)) continue;
      // Siblings of a solo-moving callout stay where they are.
      if (calloutSolo && m.id !== grabbed!.id) continue;
      ctx.replaceMarkup(
        m.type === "callout" && calloutSolo ? { ...m, x: m.x + dx, y: m.y + dy } : translateMarkup(m, dx, dy),
      );
      this.dirty = true;
    }
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    // Armed Alt-click on a selected arrow/callout: insert the bend only if this
    // really was a click. An Alt-DRAG means "no snapping" and must not also
    // sprout a bend point.
    if (this.pendingBend) {
      const { id, at } = this.pendingBend;
      this.pendingBend = null;
      if (dist(at, p) <= DRAG_PX / ctx.vp.scale) {
        const m = ctx.getSelectedMarkups().find((x) => x.id === id);
        if (m && (m.type === "arrow" || m.type === "callout")) {
          const after = m.type === "arrow" ? insertArrowBend(m, at) : insertCalloutBend(m, at);
          ctx.pushModify([{ ...m }], [after]);
        }
        this.reset();
        return;
      }
    }
    if (this.mode === "marquee" && this.marqueeStart) {
      const a = this.marqueeStart;
      const b = this.marqueeCur ?? p;
      // A real drag (not a click) resolves the marquee; tiny drags stay a click
      // (selection already cleared on press).
      if (dist(a, b) > DRAG_PX / ctx.vp.scale) {
        const rect = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
        // AutoCAD convention: left→right = window (fully enclosed), right→left =
        // crossing (anything the box touches). `marqueeFlip` swaps them.
        const flip = useSettingsStore.getState().settings.behavior.marqueeFlip;
        const enclose = flip ? b.x < a.x : b.x >= a.x;
        const all = ctx.pageMarkups();
        const ids = all
          .filter((m) => {
            const mb = markupBounds(m);
            return enclose ? boundsWithin(mb, rect) : boundsIntersect(mb, rect);
          })
          .map((m) => m.id);
        // Expand to whole groups so a group is never partially marquee-selected.
        const expanded = new Set<string>();
        for (const gid of ids) for (const sid of groupSiblingIds(all, gid)) expanded.add(sid);
        ctx.setSelection([...expanded]);
      }
      this.reset();
      ctx.requestRedrawGhost();
      return;
    }
    if ((this.mode === "move" || this.mode === "resize" || this.mode === "rotate") && this.dirty) {
      const after = ctx.getSelectedMarkups().map((m) => ({ ...m }));
      if (this.before.length && after.length) ctx.pushModify(this.before, after);
    }
    this.reset();
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (this.mode !== "marquee" || !this.marqueeStart || !this.marqueeCur) return;
    const s = pdfToScreen(ctx.vp, ctx.pageHeight, this.marqueeStart.x, this.marqueeStart.y);
    const e = pdfToScreen(ctx.vp, ctx.pageHeight, this.marqueeCur.x, this.marqueeCur.y);
    const b = useSettingsStore.getState().settings.behavior;
    const enclose = b.marqueeFlip ? this.marqueeCur.x < this.marqueeStart.x : this.marqueeCur.x >= this.marqueeStart.x;
    const color = enclose ? b.marqueeWindowColor : b.marqueeCrossingColor;
    ctx2d.save();
    ctx2d.strokeStyle = color;
    ctx2d.fillStyle = hexToRgba(color, 0.1);
    ctx2d.lineWidth = 1;
    // Window = solid; crossing = dashed (AutoCAD cue).
    ctx2d.setLineDash(enclose ? [] : [5, 3]);
    const x = Math.min(s.x, e.x);
    const y = Math.min(s.y, e.y);
    const w = Math.abs(e.x - s.x);
    const h = Math.abs(e.y - s.y);
    ctx2d.fillRect(x, y, w, h);
    ctx2d.strokeRect(x, y, w, h);
    ctx2d.restore();
  }

  cancel(): void {
    this.reset();
  }

  private reset(): void {
    this.mode = "idle";
    this.last = null;
    this.dragStart = null;
    this.pendingBend = null;
    this.gripKind = null;
    this.groupBefore = [];
    this.groupBox = null;
    this.before = [];
    this.dirty = false;
    this.rotCenter = null;
    this.marqueeStart = null;
    this.marqueeCur = null;
  }
}

/** Is bounds `b` fully inside `rect`? (marquee window select) */
function boundsWithin(b: { minX: number; minY: number; maxX: number; maxY: number }, rect: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
  return b.minX >= rect.minX && b.maxX <= rect.maxX && b.minY >= rect.minY && b.maxY <= rect.maxY;
}

/** Do bounds `b` and `rect` overlap at all? (marquee crossing select) */
function boundsIntersect(b: { minX: number; minY: number; maxX: number; maxY: number }, rect: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
  return b.minX <= rect.maxX && b.maxX >= rect.minX && b.minY <= rect.maxY && b.maxY >= rect.minY;
}

/**
 * Count tool: each click drops a `count` marker. Repeatable — stays active so
 * you can tally many in a row (the Markups List sums them per subject).
 */
class CountTool implements Tool {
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
class LengthDimTool implements Tool {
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

/** Text tool: a click opens the DOM text editor overlay (handled by the Viewport). */
/**
 * Arc tool: a 3-click circular arc — click the start, click the end, then move
 * to bow the arc (a point it passes through) and click to commit.
 */
class ArcTool implements Tool {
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

/**
 * Text tool: a single click opens a default text box; a click-DRAG draws a
 * user-sized box (text then wraps to that width). Either way the DOM editor opens.
 */
class TextTool implements Tool {
  readonly id = "text";
  private start: Point | null = null;
  private cur: Point | null = null;
  private down = false;
  private moved = false;

  onPointerDown(p: Point): void {
    this.start = p;
    this.cur = p;
    this.down = true;
    this.moved = false;
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.start) return;
    this.cur = p;
    if (!this.moved && dist(this.start, p) > DRAG_PX / ctx.vp.scale) this.moved = true;
    if (this.moved) ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.start) return;
    this.down = false;
    if (this.moved && dist(this.start, p) > DRAG_PX / ctx.vp.scale) {
      const minX = Math.min(this.start.x, p.x);
      const maxX = Math.max(this.start.x, p.x);
      const minY = Math.min(this.start.y, p.y);
      const maxY = Math.max(this.start.y, p.y); // canonical top edge (screen top-left)
      ctx.beginText?.({ x: minX, y: maxY, width: maxX - minX, height: maxY - minY });
    } else {
      ctx.beginText?.({ x: this.start.x, y: this.start.y });
    }
    this.cancel();
    ctx.requestRedrawGhost();
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.moved || !this.start || !this.cur) return;
    const s = pdfToScreen(ctx.vp, ctx.pageHeight, this.start.x, this.start.y);
    const e = pdfToScreen(ctx.vp, ctx.pageHeight, this.cur.x, this.cur.y);
    ctx2d.save();
    ctx2d.strokeStyle = "#00a2ff";
    ctx2d.lineWidth = 1;
    ctx2d.setLineDash([5, 3]);
    ctx2d.strokeRect(Math.min(s.x, e.x), Math.min(s.y, e.y), Math.abs(e.x - s.x), Math.abs(e.y - s.y));
    ctx2d.restore();
  }

  cancel(): void {
    this.start = null;
    this.cur = null;
    this.down = false;
    this.moved = false;
  }
}

/**
 * Note (sticky note): one click drops a fixed-size icon and opens the inline
 * text editor on it, so placing and writing are a single gesture. The icon is a
 * marker rather than a shape, so there is no drag-to-size — the click point
 * becomes the icon's centre.
 */
class NoteTool implements Tool {
  readonly id = "note";
  readonly repeatable = true;

  onPointerDown(): void {}
  onPointerMove(): void {}

  onPointerUp(p: Point, ctx: ToolContext): void {
    const half = NOTE_SIZE / 2;
    const m: Markup = {
      ...common(ctx, "Note", "note"),
      type: "note",
      x: p.x - half,
      y: p.y - half,
      width: NOTE_SIZE,
      height: NOTE_SIZE,
      content: "",
    };
    ctx.commitMarkup(m);
    ctx.setSelection([m.id]);
    // Straight into typing — a blank note is useless, so don't make the user
    // find the edit affordance after placing it.
    ctx.beginText?.({ x: m.x, y: m.y + m.height, markupId: m.id });
  }

  drawGhost(): void {}
  cancel(): void {}
}

/**
 * Flag: a one-click page pin for follow-up. Same placement model as Note, but
 * it carries a short label instead of a body and is what the Flags panel lists.
 */
class FlagTool implements Tool {
  readonly id = "flag";
  readonly repeatable = true;

  onPointerDown(): void {}
  onPointerMove(): void {}

  onPointerUp(p: Point, ctx: ToolContext): void {
    const m: Markup = {
      ...common(ctx, "Flag", "flag"),
      type: "flag",
      x: p.x,
      y: p.y - FLAG_HEIGHT,
      width: FLAG_WIDTH,
      height: FLAG_HEIGHT,
    };
    ctx.commitMarkup(m);
    ctx.setSelection([m.id]);
  }

  drawGhost(): void {}
  cancel(): void {}
}

/** Snap `p` to the nearest arrow vertex (head / tail / bend / branch point) on the
 *  page within `tol`, so a new arrow can start exactly on an existing one's break
 *  point. Returns the snapped point, or `p` unchanged. */
function snapToArrowVertex(p: Point, ctx: ToolContext, tol: number): Point {
  let best = p;
  let bestD = tol;
  for (const m of ctx.pageMarkups()) {
    if (m.type !== "arrow") continue;
    const verts: Point[] = [{ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 }, ...(m.waypoints ?? []), ...(m.branches ?? []).flat()];
    for (const v of verts) {
      const d = dist(p, v);
      if (d < bestD) {
        bestD = d;
        best = { x: v.x, y: v.y };
      }
    }
  }
  return best;
}

/**
 * Arrow tool: HEAD-first MULTI-click, like the callout. Click 1 sets the
 * ARROWHEAD (snapping to an existing arrow's break point if near one), each
 * further click adds a bend, and a double-click or Enter ends it (the last point
 * is the tail). A quick press-drag also draws a straight arrow (head at the press,
 * tail at the release). Builds an ArrowMarkup with `waypoints`.
 */
class ArrowTool implements Tool {
  readonly id = "arrow";
  private pts: Point[] = [];
  private cursor: Point | null = null;
  private down = false;
  private moved = false;
  private lastClickAt = 0;
  private lastClickPt: Point | null = null;

  onPointerDown(p: Point, ctx: ToolContext): void {
    const now = Date.now();
    const tol = POLY_SNAP_PX / ctx.vp.scale;
    const isDouble = this.lastClickPt !== null && now - this.lastClickAt < 350 && dist(p, this.lastClickPt) < tol;
    if (isDouble && this.pts.length >= 2) {
      this.finish(ctx);
      return;
    }
    // The first point (the arrowhead) snaps to a nearby existing arrow vertex.
    if (this.pts.length === 0) p = snapToArrowVertex(p, ctx, POLY_SNAP_PX / ctx.vp.scale);
    this.pts.push(p);
    this.cursor = p;
    this.down = true;
    this.moved = false;
    this.lastClickAt = now;
    this.lastClickPt = p;
    ctx.requestRedrawGhost();
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (this.pts.length === 0) return;
    this.cursor = p;
    // A drag away from the first point → quick straight-arrow mode.
    if (this.down && this.pts.length === 1 && !this.moved && dist(this.pts[0], p) > DRAG_PX / ctx.vp.scale) {
      this.moved = true;
    }
    ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down) return;
    this.down = false;
    // A press-drag from the tail commits a straight arrow on release.
    if (this.pts.length === 1 && this.moved && dist(this.pts[0], p) > DRAG_PX / ctx.vp.scale) {
      this.commit(ctx, [this.pts[0], p]);
    }
    // Otherwise it was a click — wait for more clicks / a double-click / Enter.
  }

  complete(ctx: ToolContext): void {
    this.finish(ctx);
  }

  /** §138 — a typed distance runs from the last point placed. */
  precisionAnchor(): Point | null {
    return this.pts.length ? this.pts[this.pts.length - 1] : null;
  }

  /** §138 — the way the leader in progress is already pointing. */
  precisionDirection(): number | null {
    return directionDeg(this.precisionAnchor(), this.cursor);
  }

  /**
   * §43.1 — a typed arrowhead.
   * ⚠⚠ NOT snapped to a nearby arrow vertex, although a CLICKED first point is:
   * a typed coordinate is exact by definition, and snapping it would move the
   * point the user named to one they did not. ⚠ And, like `precisionCommit`, it
   * does not arm the double-click that finishes the arrow.
   */
  precisionStart(p: Point, ctx: ToolContext): void {
    if (this.pts.length) return;
    this.pts = [p];
    this.cursor = p;
    this.down = false;
    this.moved = false;
    ctx.requestRedrawGhost();
  }

  /**
   * §138 — an exact next point, and the arrow carries on.
   *
   * ⚠⚠ `lastClickAt` / `lastClickPt` are deliberately NOT armed, for the reason
   * `PolyTool` gives: they detect the double-click that FINISHES the arrow, and
   * two typed points landing near one another would otherwise finish it on
   * their own.
   * ⚠ `down` and `moved` are left alone too. They belong to a press-drag, and
   * arming them here would let the pointer-up that follows commit a straight
   * arrow to wherever the cursor happens to be sitting.
   */
  precisionCommit(p: Point, ctx: ToolContext): void {
    if (!this.pts.length) return;
    this.pts.push(p);
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (this.pts.length === 0 || !this.cursor) return;
    const m = this.build(ctx, [...this.pts, this.cursor]);
    if (m) drawMarkup(ctx2d, m, ctx.vp, ctx.pageHeight);
  }

  cancel(): void {
    this.pts = [];
    this.cursor = null;
    this.lastClickPt = null;
    this.down = false;
    this.moved = false;
  }

  private finish(ctx: ToolContext): void {
    if (this.pts.length >= 2) this.commit(ctx, this.pts);
    else this.cancel();
    ctx.requestRedrawGhost();
  }

  private commit(ctx: ToolContext, pts: Point[]): void {
    const m = this.build(ctx, pts);
    if (m) ctx.commitMarkup(m);
    this.cancel();
    ctx.requestRedrawGhost();
  }

  private build(ctx: ToolContext, pts: Point[]): Markup | null {
    if (pts.length < 2) return null;
    // Head-first: pts[0] = arrowhead, pts[last] = tail, the middle are bends.
    // `waypoints` are stored tail→head, so reverse the interior clicks.
    const head = pts[0];
    const tail = pts[pts.length - 1];
    const waypoints = pts.slice(1, -1).reverse();
    if (dist(tail, head) < 1 && waypoints.length === 0) return null;
    return {
      ...common(ctx, "Arrow", "arrow"),
      type: "arrow",
      x1: tail.x,
      y1: tail.y,
      x2: head.x,
      y2: head.y,
      ...(waypoints.length ? { waypoints } : {}),
    };
  }
}

/**
 * Callout tool: MULTI-click. Click 1 sets the leader tip (the arrow target),
 * each further click adds a bend, and the last point placed is the text box —
 * finish with a double-click or Enter. So click→click = a straight leader;
 * click→click→…→double-click bends it. The callout is created on text commit.
 * Stored order: `pts[0]` = tip, `pts[last]` = box, the middle points are bends.
 */
class CalloutTool implements Tool {
  readonly id = "callout";
  private pts: Point[] = [];
  private cursor: Point | null = null;
  private lastClickAt = 0;
  private lastClickPt: Point | null = null;

  onPointerDown(p: Point, ctx: ToolContext): void {
    const now = Date.now();
    const tol = POLY_SNAP_PX / ctx.vp.scale;
    const isDouble = this.lastClickPt !== null && now - this.lastClickAt < 350 && dist(p, this.lastClickPt) < tol;
    // A double-click's first click already appended the box point → just finish.
    if (isDouble && this.pts.length >= 2) {
      this.finish(ctx);
      return;
    }
    this.pts.push(p);
    this.cursor = p;
    this.lastClickAt = now;
    this.lastClickPt = p;
    ctx.requestRedrawGhost();
  }

  onPointerMove(p: Point, ctx: ToolContext): void {
    if (this.pts.length === 0) return;
    this.cursor = p;
    ctx.requestRedrawGhost();
  }

  onPointerUp(): void {}

  /** Enter finishes using the points placed so far (last = the box). */
  complete(ctx: ToolContext): void {
    this.finish(ctx);
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (this.pts.length === 0 || !this.cursor) return;
    // Dashed leader through all placed points then out to the cursor (the box).
    const chain = [...this.pts, this.cursor].map((q) => pdfToScreen(ctx.vp, ctx.pageHeight, q.x, q.y));
    ctx2d.save();
    ctx2d.strokeStyle = "#00a2ff";
    ctx2d.lineWidth = 1.5;
    ctx2d.setLineDash([6, 4]);
    ctx2d.beginPath();
    ctx2d.moveTo(chain[0].x, chain[0].y);
    for (let i = 1; i < chain.length; i++) ctx2d.lineTo(chain[i].x, chain[i].y);
    ctx2d.stroke();
    ctx2d.setLineDash([]);
    // Mark the tip (arrow target) with a small ring.
    ctx2d.beginPath();
    ctx2d.arc(chain[0].x, chain[0].y, 3, 0, Math.PI * 2);
    ctx2d.stroke();
    ctx2d.restore();
  }

  cancel(): void {
    this.pts = [];
    this.cursor = null;
    this.lastClickPt = null;
  }

  private finish(ctx: ToolContext): void {
    if (this.pts.length < 2) return; // need at least a tip + a box location
    const boxAnchor = this.pts[this.pts.length - 1];
    // Stored leader runs box-side → tip: drop the box point, reverse the rest.
    const leader = this.pts.slice(0, -1).reverse();
    ctx.beginCallout?.({ boxAnchor, leader });
    this.cancel();
    ctx.requestRedrawGhost();
  }
}

/**
 * Set Scale (calibration): measure a known distance (click-click or drag), then
 * hand the two canonical endpoints to the app via `beginCalibrate` — the dialog
 * asks for the real-world length and stores the page's scale. Creates no markup.
 */
/**
 * §43.1.1 — Set Origin. Click where 0,0 is; then either click a second point for
 * the direction of +X, or press Enter to keep +X along the sheet. A DRAG from the
 * origin gives the direction in one gesture. Creates no markup.
 *
 * ⚠ The point it reports is the one the pointer gave it — already SNAPPED by the
 * Viewport like every tool's (ends, corners, PDF content) — which is what makes
 * an origin on a column grid line or a title-block corner land exactly on it.
 */
class SetOriginTool implements Tool {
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

class CalibrateTool implements Tool {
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
class CalibrateRegionTool implements Tool {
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
class PointPickTool implements Tool {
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

class RegionPickTool implements Tool {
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
class LinePickTool implements Tool {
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

/** Build a Redaction MARK from a dragged box. Opaque black by default so it
 *  visibly covers, with the warning border supplied by the renderer. */
function redactionMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  const width = Math.abs(b.x - a.x), height = Math.abs(b.y - a.y);
  if (width < 2 || height < 2) return null;
  return {
    ...common(ctx, "Redaction", "redaction"),
    type: "redaction",
    x, y, width, height,
    fillColor: "#000000",
    strokeColor: "#ff3b30",
  } as Markup;
}

/** Build a Symbol markup from a placement box (down→up). A near-zero drag drops
 *  the symbol at its default size centred on the click; a real drag sizes it. */
function symbolMarkup(a: Point, b: Point, ctx: ToolContext): Markup | null {
  // Fall back to the first library symbol so the Stamp tool is never a dead click
  // before anything has been picked from the Toolbox.
  const id = useSceneStore.getState().activeSymbolId;
  const def = (id ? getSymbol(id) : null) ?? SYMBOLS[0];
  if (!def) return null;
  const dw = Math.abs(b.x - a.x);
  const dh = Math.abs(b.y - a.y);
  const s = symbolSize(def);
  let x: number, y: number, width: number, height: number;
  if (dw > 4 || dh > 4) {
    // Keep the symbol's aspect ratio: grow its natural box to cover the drag,
    // anchored at the down point.
    const scale = Math.max(dw / s.w, dh / s.h, 0.2);
    width = s.w * scale;
    height = s.h * scale;
    x = b.x >= a.x ? a.x : a.x - width;
    y = b.y >= a.y ? a.y : a.y - height;
  } else {
    width = s.w;
    height = s.h;
    x = a.x - width / 2;
    y = a.y - height / 2;
  }
  // Dynamic stamps resolve their token label ({date}/{user}/{bates}/…) at
  // placement; Bates is peeked here (ghost + build) and advanced on commit.
  let label = def.hasLabel ? def.defaultLabel : undefined;
  if (label && hasStampTokens(label)) {
    label = substituteStampTokens(label, { docId: ctx.docId, page: ctx.page });
  }
  return {
    ...common(ctx, def.name, "symbol"),
    type: "symbol",
    symbolId: def.id,
    x, y, width, height,
    label,
  };
}

/** Build a composite stamp's markups placed (centred) at `at`: copies of the
 *  stored group with a fresh shared groupId + new ids, on the current page/layer,
 *  with any dynamic text tokens resolved. */
function groupStampMarkups(ctx: ToolContext, at: Point, tool: CustomTool): Markup[] {
  const stored = (tool.markups ?? []) as Markup[];
  if (!stored.length) return [];
  const b = groupBounds(stored);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const gid = newId();
  // Stored markups have their min-corner near the origin; centre the group on the click.
  const dx = at.x - w / 2 - b.minX;
  const dy = at.y - h / 2 - b.minY;
  return stored.map((m) => {
    const mk = {
      ...translateMarkup(m, dx, dy),
      id: newId(),
      groupId: gid,
      page: ctx.page,
      layerId: ctx.activeLayerId,
      createdAt: Date.now(),
    } as Markup & { content?: string };
    if ((mk.type === "text" || mk.type === "callout") && hasStampTokens(mk.content)) {
      mk.content = substituteStampTokens(mk.content!, { docId: ctx.docId, page: ctx.page });
    }
    return mk;
  });
}

/** Places a library symbol: single click drops it at default size; drag sizes it.
 *  Or, when a composite stamp is armed (`activeStampGroup`), drops that whole group.
 *  Repeatable so you can stamp several before switching tools. */
class SymbolTool implements Tool {
  readonly id = "stamp";
  readonly repeatable = true;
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
    // Composite (group) stamp: drop the whole group centred on the click.
    const group = useSceneStore.getState().activeStampGroup;
    if (group) {
      const ms = groupStampMarkups(ctx, p, group);
      this.a = this.b = null;
      if (ms.length) {
        ctx.commitMarkups(ms);
        // Advance any auto-increment counters used by the group's text children.
        consumeTokensIn(((group.markups ?? []) as Markup[]).map((m) => (m as Markup & { content?: string }).content));
      }
      ctx.requestRedrawGhost();
      return;
    }
    const m = symbolMarkup(this.a, p, ctx);
    this.a = this.b = null;
    if (m) {
      ctx.commitMarkup(m);
      // A committed dynamic stamp advances its counters ({bates}/{count}/{alpha})
      // for the next placement (the peeked value baked into m.label stays put).
      const def = getSymbol(useSceneStore.getState().activeSymbolId ?? "");
      consumeTokensIn([def?.defaultLabel]);
    }
    ctx.requestRedrawGhost();
  }
  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.a || !this.b) return;
    const group = useSceneStore.getState().activeStampGroup;
    if (group) {
      for (const mk of groupStampMarkups(ctx, this.b, group)) drawMarkup(ctx2d, mk, ctx.vp, ctx.pageHeight);
      return;
    }
    const m = symbolMarkup(this.a, this.b, ctx);
    if (m) drawMarkup(ctx2d, m, ctx.vp, ctx.pageHeight);
  }
  cancel(): void {
    this.a = this.b = null;
    this.down = false;
  }
}

/** Insert Image: click to pick a raster off disk and place it (centred on the
 *  click) at a sensible size; resize afterwards with the aspect-locked handles. */
class InsertImageTool implements Tool {
  readonly id = "image";
  private busy = false;

  onPointerDown(p: Point, ctx: ToolContext): void {
    if (this.busy || !ctx.pickImage) return;
    this.busy = true;
    void ctx.pickImage().then((res) => {
      this.busy = false;
      if (!res) return;
      const cap = 240; // cap the placed longest side (canonical pt); resize after
      const scale = Math.min(1, cap / Math.max(res.w, res.h)) || 1;
      const width = Math.max(8, res.w * scale);
      const height = Math.max(8, res.h * scale);
      const m: Markup = {
        ...common(ctx, "Image", "image"),
        type: "image",
        src: res.src,
        x: p.x - width / 2,
        y: p.y - height / 2,
        width,
        height,
      };
      ctx.commitMarkup(m);
      ctx.setSelection([m.id]);
    });
  }
  onPointerMove(): void {}
  onPointerUp(): void {}
  drawGhost(): void {}
  cancel(): void {
    this.busy = false;
  }
}

/**
 * Signature: click to stamp the ACTIVE saved signature (Fill & Sign).
 *
 * ⚠⚠ **A PICTURE, NOT A CRYPTOGRAPHIC SIGNATURE.** This places an image markup —
 * the gesture Preview and Acrobat call Fill & Sign. It proves nothing about who
 * placed it. `redline.sign.digitalIds` (real certificates) is deferred as its own
 * project, and the signature FIELDS the Signatures panel places are a third,
 * separate thing. Nothing in this file may be worded as if it were either.
 *
 * ▶ Deliberately the same shape as {@link InsertImageTool}: an `ImageMarkup`
 * with a data-URL `src`. That path already round-trips in the markup JSON and
 * bakes into the PDF on export, and is already tested. A private placement path
 * for signatures would be a second implementation of an exercised one.
 *
 * ⚠ Sized HEIGHT-first — see `placedSize`. Sizing by width would put a long
 * name and a monogram at wildly different scales.
 */
class SignatureTool implements Tool {
  readonly id = "signature";

  onPointerDown(p: Point, ctx: ToolContext): void {
    const settings = useSettingsStore.getState().settings;
    const sig =
      settings.signatures.find((s) => s.id === settings.activeSignatureId) ?? settings.signatures[0];
    /*
     * ⚠ Nothing saved is not an error state to throw at the canvas — the tool
     * simply has nothing to stamp. The Signatures panel is where one is made,
     * and its button says so; a dialog fired from a canvas click would be a
     * second, worse place to learn it.
     */
    if (!sig) return;
    const { width, height } = placedSize(sig.w, sig.h);
    const m: Markup = {
      ...common(ctx, "Signature", "signature"),
      type: "image",
      src: sig.src,
      x: p.x - width / 2,
      y: p.y - height / 2,
      width,
      height,
    };
    ctx.commitMarkup(m);
    ctx.setSelection([m.id]);
  }
  onPointerMove(): void {}
  onPointerUp(): void {}
  drawGhost(): void {}
  cancel(): void {}
}

/** Capture (snapshot): drag a region; its pixels (page + markups) become an
 *  image markup placed over the region, selected so it can be moved/copied. */
class CaptureTool implements Tool {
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

const registry: Record<string, Tool> = {
  select: new SelectTool(),
  lasso: new LassoTool(),
  setscale: new CalibrateTool(),
  setorigin: new SetOriginTool(),
  regionscale: new CalibrateRegionTool(),
  labelregion: new RegionPickTool("labelregion", (ctx, r) => ctx.beginLabelRegion?.(r)),
  snapshotregion: new RegionPickTool("snapshotregion", (ctx, r) => ctx.beginSnapshotRegion?.(r)),
  hyperlink: new RegionPickTool("hyperlink", (ctx, r) => ctx.beginHyperlink?.(r)),
  space: new RegionPickTool("space", (ctx, r) => ctx.beginSpace?.(r)),
  spacepoly: new PolygonPickTool("spacepoly", (ctx, ring) => ctx.beginSpacePolygon?.(ring)),
  // §1742 Stitching. ⚠ Both ids MUST be here: getTool falls back to Select
  // silently (HANDOFF trap 12), so a tool armed from a menu but never registered
  // behaves as Select — no error, nothing drawn, indistinguishable from broken.
  matchline: new LinePickTool("matchline", (ctx, seg) => ctx.beginMatchline?.(seg)),
  stitchregion: new RegionPickTool("stitchregion", (ctx, r) => ctx.beginStitchRegion?.(r)),
  dynamicfill: new PointPickTool("dynamicfill", (ctx, p) => ctx.beginDynamicFill?.(p)),
  registerpoint: new PointPickTool("registerpoint", (ctx, p) => ctx.beginRegistrationPoint?.(p)),
  polygoncutout: new PolygonCutoutTool(),
  ellipsecutout: new EllipseCutoutTool(),
  croppage: new RegionPickTool("croppage", (ctx, r) => ctx.beginCropPage?.(r)),
  // Erase Content (`Feature_list.md:340`, `:746`) — a dragged box whose content
  // is removed from the page. ⚠ The only region tool here that is DESTRUCTIVE:
  // it takes text, vectors and images out of the document's bytes. It leaves
  // annotations alone, which is what separates it from Mark for Redaction.
  eraseregion: new RegionPickTool("eraseregion", (ctx, r) => ctx.beginEraseRegion?.(r)),
  edittext: new PointPickTool("edittext", (ctx, p) => ctx.beginEditText?.(p)),
  // §45.2 — the same click, on a LINE; Shift is read off the pointer event that ended it.
  editparagraph: new PointPickTool("editparagraph", (ctx, p) => ctx.beginEditParagraph?.(p, !!ctx.modifiers?.shift)),
  formfield: new RegionPickTool("formfield", (ctx, r) => ctx.beginFormField?.(r)),
  visualregion: new RegionPickTool("visualregion", (ctx, r) => ctx.beginVisualRegion?.(r)),
  rectangle: new ShapeTool("rectangle", rectMarkup),
  // Mark for Redaction (§348, §869) — a dragged box marking content for removal.
  // It MARKS only; the purge is Apply Redactions (§179), a separate destructive
  // action on the Redaction panel that rewrites the document's bytes.
  /**
   * ⚠⚠ **REPEATABLE, and the pair was inconsistent without it.** Reported by
   * The owner 2026-09-08: the redaction tool dropped back to the cursor after every
   * mark. Redacting a sheet means marking several regions in a row, and a mark
   * is NOT destructive — Apply Redactions is — so staying armed costs nothing
   * and reverting costs a click per region.
   *
   * ▶ The measurement that settles it: **`Select Redact` already stayed armed**,
   * because `Viewport.tsx`'s `commitTextMarks` writes through
   * `AddMarkupsCommand` directly and never touches `activeTool`. So the two
   * redaction tools behaved differently from each other, and the drag one was
   * the odd one out.
   *
   * ⚠ Only FOUR tools were repeatable before this (Note, Flag, Stamp, Count) —
   * see the survey in `HANDOFF.md`. This does not change the other 33; whether
   * any of them should is the owner's call, not a sweep's.
   */
  redaction: new ShapeTool("redaction", redactionMarkup, true),
  signature: new SignatureTool(),
  // "highlight" is a TEXT-highlight tool handled by the Viewport (it selects PDF
  // text via the text layer and creates highlight boxes) — not a shape tool.
  ellipse: new ShapeTool("ellipse", ellipseMarkup),
  line: new ShapeTool("line", lineMarkup),
  arrow: new ArrowTool(),
  length: new ShapeTool("length", lengthMarkup),
  polyline: new PolyTool("polyline", false),
  polygon: new PolyTool("polygon", true),
  multilength: new PolyTool("multilength", false, "polylength"),
  perimeter: new PolyTool("perimeter", true, "polylength"),
  area: new PolyTool("area", true, "area"),
  count: new CountTool(),
  lengthdim: new LengthDimTool(),
  dimension: new LengthDimTool(true),
  arc: new ArcTool(),
  pen: new PenTool(),
  // §556, §905. ⚠ Registered here or `getTool` falls back to Select SILENTLY
  // (HANDOFF trap 12) — armed from the toolbar, behaving as Select, nothing
  // erased and no error anywhere.
  eraser: new EraserTool(),
  text: new TextTool(),
  callout: new CalloutTool(),
  stamp: new SymbolTool(),
  image: new InsertImageTool(),
  capture: new CaptureTool(),
  note: new NoteTool(),
  flag: new FlagTool(),
};

export function getTool(id: string): Tool {
  return registry[id] ?? registry.select;
}
