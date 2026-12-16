import { dist, hexToRgba, DRAG_PX } from "./shared";
import type { Markup } from "../scene/markup";
import { groupSiblingIds, isCompositeGroup, markupBounds, markupCenter, markupRotation, measureLabelAnchor, rotatePoint, setMarkupRotation } from "../scene/markup";
import { gripAt, type GripKind } from "../geometry/grips";
import { groupGripPoints } from "../render/MarkupRenderer";
import { insertArrowBend, insertCalloutBend, resizeMarkup, scaleMarkupsAbout, spreadMarkupsAbout, translateMarkup } from "../scene/transform";
import { pdfToScreen } from "../viewport/ViewportTransform";
import { groupBounds } from "../scene/align";
import { useSettingsStore } from "../../state/settingsStore";
import { isMeasurement } from "../measure/measurement";
import { getGripSize } from "../render/renderStyle";
import type { Point, Tool, ToolContext } from "./Tool";

const GRIP_PX = 6;

const currentGripTol = (scale: number) => Math.max(GRIP_PX, getGripSize() + 2) / scale;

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
export class SelectTool implements Tool {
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
      const kind = groupGripAt(gb, p, currentGripTol(ctx.vp.scale));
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
      const kind = gripAt(selected[0], p, currentGripTol(ctx.vp.scale));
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
      const page = ctx.pageMarkups();
      const hitIds = isCompositeGroup(page, hit.groupId) ? [hit.id] : groupSiblingIds(page, hit.id);
      // Shift+click or Ctrl/Cmd+click toggles/extends multi-selection cleanly.
      if (ctx.modifiers?.shift || ctx.modifiers?.ctrl) {
        const currentIds = selected.map((m) => m.id);
        const allSelected = hitIds.every((id) => currentIds.includes(id));
        const nextIds = allSelected
          ? currentIds.filter((id) => !hitIds.includes(id))
          : [...currentIds, ...hitIds.filter((id) => !currentIds.includes(id))];
        ctx.setSelection(nextIds);
        if (!nextIds.length) {
          this.mode = "idle";
          return;
        }
      } else if (!selected.some((m) => m.id === hit.id)) {
        // Clicking any member of a group selects the WHOLE group — it moves as a
        // unit — EXCEPT a composite (a Cloud+ : parts joined by a leader), whose
        // parts Revu lets you select, move and resize on their own. Without this
        // the cloud can never be resized, because a grouped markup shows no
        // resize grips.
        ctx.setSelection(hitIds);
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
