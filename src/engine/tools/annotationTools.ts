import { dist, directionDeg, common, DRAG_PX, POLY_SNAP_PX, symbolMarkup, groupStampMarkups } from "./shared";
import type { Markup } from "../scene/markup";
import { FLAG_HEIGHT, FLAG_WIDTH, NOTE_SIZE } from "../scene/markup";
import { drawMarkup } from "../render/MarkupRenderer";
import { placedSize } from "../signature/signatureImage";
import { pdfToScreen } from "../viewport/ViewportTransform";
import { useSettingsStore } from "../../state/settingsStore";
import { useSceneStore } from "../../state/sceneStore";
import { getSymbol } from "../symbols/symbols";
import { consumeTokensIn, hasStampTokens, incrementLabel } from "../symbols/stampVars";
import type { Point, Tool, ToolContext } from "./Tool";

/**
 * Text tool: a single click opens a default text box; a click-DRAG draws a
 * user-sized box (text then wraps to that width). Either way the DOM editor opens.
 */
export class TextTool implements Tool {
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
export class NoteTool implements Tool {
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

/** Build a Flag markup at `p`, applying any pending label/colour from FlagsPanel. */
function buildFlag(p: Point, ctx: ToolContext): Extract<Markup, { type: "flag" }> {
  const { label, color } = useSceneStore.getState().activeFlagDefaults;
  const trimmed = label.trim();
  return {
    ...common(ctx, "Flag", "flag"),
    type: "flag",
    x: p.x,
    y: p.y - FLAG_HEIGHT,
    width: FLAG_WIDTH,
    height: FLAG_HEIGHT,
    ...(trimmed ? { label: trimmed } : {}),
    ...(color ? { strokeColor: color, fillColor: color } : {}),
  };
}

/**
 * Flag: a one-click page pin for follow-up. Same placement model as Note, but
 * it carries a short label instead of a body and is what the Flags panel lists.
 */
export class FlagTool implements Tool {
  readonly id = "flag";
  readonly repeatable = true;
  private hover: Point | null = null;

  onPointerDown(): void {}

  onPointerMove(p: Point, ctx: ToolContext): void {
    this.hover = p;
    ctx.requestRedrawGhost();
  }

  onPointerUp(p: Point, ctx: ToolContext): void {
    const m = buildFlag(p, ctx);
    ctx.commitMarkup(m);
    ctx.setSelection([m.id]);
  }

  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    if (!this.hover) return;
    ctx2d.save();
    ctx2d.globalAlpha = 0.65;
    drawMarkup(ctx2d, buildFlag(this.hover, ctx), ctx.vp, ctx.pageHeight);
    ctx2d.restore();
  }

  cancel(): void {
    this.hover = null;
  }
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
export class ArrowTool implements Tool {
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
export class CalloutTool implements Tool {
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

/** Places a library symbol: single click drops it at default size; drag sizes it.
 *  Or, when a composite stamp is armed (`activeStampGroup`), drops that whole group.
 *  Repeatable so you can stamp several before switching tools. */
export class SymbolTool implements Tool {
  readonly id = "stamp";
  readonly repeatable = true;
  private a: Point | null = null;
  private b: Point | null = null;
  private hover: Point | null = null;
  private down = false;

  onPointerDown(p: Point): void {
    this.a = p;
    this.b = p;
    this.hover = p;
    this.down = true;
  }
  onPointerMove(p: Point, ctx: ToolContext): void {
    this.hover = p;
    if (this.down) this.b = p;
    ctx.requestRedrawGhost();
  }
  onPointerUp(p: Point, ctx: ToolContext): void {
    if (!this.down || !this.a) return;
    this.down = false;
    // Composite (group) stamp: drop the whole group centred on the click.
    const state = useSceneStore.getState();
    const group = state.activeStampGroup;
    if (group) {
      if (group.promptFields?.length && ctx.beginPromptedStamp) {
        this.a = this.b = null;
        ctx.beginPromptedStamp({ at: p, tool: group });
        ctx.requestRedrawGhost();
        return;
      }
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
      // Advance token counters ({bates}/{count}/{alpha}) or sequential numeric/alpha
      // labels (keynotes, room tags, detail callouts) for the next placement.
      const latest = useSceneStore.getState();
      const def = getSymbol(latest.activeSymbolId ?? "");
      const template =
        latest.activeSymbolLabel !== null && latest.activeSymbolId === def?.id
          ? latest.activeSymbolLabel
          : def?.defaultLabel;
      consumeTokensIn([template]);
      if (latest.activeSymbolAutoIncrement && def?.hasLabel && template && !hasStampTokens(template)) {
        const next = incrementLabel(template, def.incrementPart ?? "last");
        if (next !== template) latest.setActiveSymbolLabel(next);
      }
    }
    ctx.requestRedrawGhost();
  }
  drawGhost(ctx2d: CanvasRenderingContext2D, ctx: ToolContext): void {
    const group = useSceneStore.getState().activeStampGroup;
    if (group) {
      const at = this.down ? this.b : this.hover;
      if (!at) return;
      ctx2d.save();
      if (!this.down) ctx2d.globalAlpha = 0.6;
      for (const mk of groupStampMarkups(ctx, at, group)) drawMarkup(ctx2d, mk, ctx.vp, ctx.pageHeight);
      ctx2d.restore();
      return;
    }
    const a = this.down ? this.a : this.hover;
    const b = this.down ? this.b : this.hover;
    if (!a || !b) return;
    const m = symbolMarkup(a, b, ctx);
    if (!m) return;
    ctx2d.save();
    if (!this.down) ctx2d.globalAlpha = 0.6;
    drawMarkup(ctx2d, m, ctx.vp, ctx.pageHeight);
    ctx2d.restore();
  }
  cancel(): void {
    this.a = this.b = this.hover = null;
    this.down = false;
  }
}

/** Insert Image: click to pick a raster off disk and place it (centred on the
 *  click) at a sensible size; resize afterwards with the aspect-locked handles. */
export class InsertImageTool implements Tool {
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
export class SignatureTool implements Tool {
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
    const { width, height } = placedSize(sig.w, sig.h, sig.placedHeight);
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
