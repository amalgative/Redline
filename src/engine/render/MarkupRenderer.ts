import { validCutouts } from "../measure/cutouts";
import { customLineOf, DIRECT_LINE_STYLABLE, shortenTip, STYLABLE_CLOSED, styledLine, styledOutline } from "../palettes/lineStylePath";
import { layoutLegendInBox } from "../measure/legendMarkup";
import { areaCentroid, centroidMarkArms } from "../measure/centroid";
import { arrowHeadLength, dimDotRadius, dimSlashHalfLength, dimTickHalfLength, dimWitnessOvershoot } from "../scene/arrowHead";
import { arcPoints, arrowBranchChain, calloutDrawsBorder, calloutDrawsLeaders, calloutFramePoints, calloutLeaderChain, FLAG_NOTCH, flagLabelInside, flagLabelSize, lengthDimLabelAnchor, lengthDimPoints, markupCenter, markupRotation, measureLabelAnchor, polyChain, COUNT_MARKER_RADIUS, type Markup } from "../scene/markup";
import { countGlyphWidth } from "./countGlyph";
import { DEFAULT_LABEL_SIZE, labelLines } from "./measureLabel";
import { pdfToScreen, type ViewportState } from "../viewport/ViewportTransform";
import { drawSymbolCanvas, getSymbol } from "../symbols/symbols";
import { imageFor } from "./imageStore";
import { contrastText, smartInvertColor } from "./smartInvert";
import {
  applyLineDash, baseLabelOpts, cloudScreenRadius, drawArrowShaftHead, drawCloud,
  drawCountGlyph, drawEndTick, drawMeasureLabel, drawTextGlyphs, labelChipWidth,
  paintHatch, paintStyledLine, type DrawMarkupOpts,
} from "./markupPrimitives";

export { cloudScreenRadius, wrapText, type DrawMarkupOpts } from "./markupPrimitives";
export { drawGrips, drawGroupGrips, drawNoteBubble, drawSelection, groupGripPoints } from "./markupChrome";

/** A legend's paper: white, or near-black on Dark Sheets so it reads as part of the inverted sheet. */
const invertedOrWhite = (opts?: DrawMarkupOpts): string => (opts?.invert ? "#121212" : "#ffffff");

/**
 * Whether this markup paints a multiply wash, and so belongs on the wash layer.
 *
 * ⚠ Only the `highlight` textStyle. The other three are STROKES over the text —
 * an underline drawn as a wash would black out the glyphs it marks — and they
 * stay on the markup layer with everything else.
 *
 * ⚠⚠ **And anything carrying `blend: "multiply"`**, which is how Revu's
 * Highlight TOOL arrives: `/Ink` + `/BM /Multiply`, a fat freehand marker. It
 * imports as a `pen`, and a pen painted source-over is opaque — the highlight
 * would hide the words it marks, which is the same defect this split was built
 * to fix for our own highlight.
 */
export function hasWash(m: Markup): boolean {
  if (m.blend === "multiply") return true;
  return m.type === "highlight" && (m.textStyle ?? "highlight") === "highlight";
}

/** Return a copy of `m` with its content colors (stroke / fill / text) passed
 *  through {@link smartInvertColor}, so near-black ink stays legible when the
 *  Dark-Sheets raster invert is on. Geometry and every other field are untouched;
 *  chrome (selection/grips) is drawn separately and never routed through here. */
function invertMarkupInk(m: Markup): Markup {
  const inv = { ...m } as Markup & { fillColor?: string | null; textColor?: string };
  inv.strokeColor = smartInvertColor(m.strokeColor);
  if (typeof inv.fillColor === "string") inv.fillColor = smartInvertColor(inv.fillColor);
  if (typeof inv.textColor === "string") inv.textColor = smartInvertColor(inv.textColor);
  return inv;
}

/** Draw a markup onto a CSS-px-space context using the viewport transform. */
export function drawMarkup(
  ctx: CanvasRenderingContext2D,
  m: Markup,
  vp: ViewportState,
  pageHeight: number,
  opts?: DrawMarkupOpts,
): void {
  // Dark Sheets: smart-invert content colors so near-black ink stays legible on
  // the inverted raster. Only content is rerouted — selection/grip chrome draws
  // in drawSelection/drawGrips and is never passed through here.
  if (opts?.invert) m = invertMarkupInk(m);
  // The wash layer carries highlight fills and nothing else.
  if (opts?.pass === "wash" && !hasWash(m)) return;
  /*
   * §725 — a CUSTOM line style. The markup is drawn as it always is with its outline OFF
   * (fill and hatch untouched; an open type has nothing else to draw), and the style is drawn
   * over it from `styledOutline` — the walk the PDF writer reads too.
   * ⚠ `customLine` is removed from the copy, so the recursion is one level deep.
   */
  if ((m as { customLine?: unknown }).customLine !== undefined && DIRECT_LINE_STYLABLE.has(m.type)) {
    const styled = opts?.pass === "wash" ? null : styledOutline(m);
    if (styled) {
      if (STYLABLE_CLOSED.has(m.type)) drawMarkup(ctx, { ...m, noStroke: true, customLine: undefined } as Markup, vp, pageHeight, opts);
      paintStyledLine(ctx, styled, m, vp, pageHeight, opts);
      if (m.measureAs && opts?.measureLabel) {
        const la = measureLabelAnchor(m);
        if (la) drawMeasureLabel(ctx, pdfToScreen(vp, pageHeight, la.x, la.y), opts.measureLabel, baseLabelOpts(m, vp.scale));
      }
      return;
    }
  }
  ctx.save();
  // Hairline mode pins every content stroke to one CSS pixel — deliberately NOT
  // scaled by zoom, so a dense takeoff stays readable at any magnification.
  ctx.lineWidth = opts?.hairline ? 1 : Math.max(m.strokeWidth * vp.scale, 0.5);
  ctx.lineJoin = "round";
  /**
   * ⚠⚠ **`blend` at the CHOKEPOINT, not in each case.** Revu puts `/BM` on the
   * annotation, so it applies to whatever that annotation draws — putting it in
   * the `pen` case would make it a property of one type when the model says it
   * is a property of style. ⚠ `ctx.save()` is already taken above and restored
   * at the end of `drawMarkup`, so this rides that scope.
   *
   * ⚠ On screen this only ever runs on the WASH layer (see `hasWash`), whose CSS
   * `mix-blend-mode` supplies the page as a destination. Multiply against the
   * transparent markup layer degenerates to source-over and paints flat.
   */
  if (m.blend === "multiply" && opts?.pass !== "ink") ctx.globalCompositeOperation = "multiply";
  applyLineDash(ctx, m, vp.scale);

  // Display rotation about the markup centre (canonical CCW → screen CW).
  const rot = markupRotation(m);
  if (rot) {
    const c = markupCenter(m);
    const cs = pdfToScreen(vp, pageHeight, c.x, c.y);
    ctx.translate(cs.x, cs.y);
    ctx.rotate(-rot);
    ctx.translate(-cs.x, -cs.y);
  }

  // A Diameter / Radius / Angle is an ordinary shape flagged as a measurement
  // (Markup.measureAs), so its label can't hang off the type switch below — it
  // is drawn here, after the shape, for whichever base geometry it happens to be.
  if (m.measureAs && opts?.measureLabel) {
    const la = measureLabelAnchor(m);
    if (la) {
      drawShape(ctx, m, vp, pageHeight, opts);
      drawMeasureLabel(ctx, pdfToScreen(vp, pageHeight, la.x, la.y), opts.measureLabel, baseLabelOpts(m, vp.scale));
      return;
    }
  }
  drawShape(ctx, m, vp, pageHeight, opts);
}

/** The shape itself, without any measurement label. */
function drawShape(
  ctx: CanvasRenderingContext2D,
  m: Markup,
  vp: ViewportState,
  pageHeight: number,
  opts?: DrawMarkupOpts,
): void {
  const customStyle = opts?.pass === "wash" ? null : customLineOf(m as { customLine?: unknown });
  const paintCustomPath = (pts: readonly { x: number; y: number }[], closed: boolean): boolean => {
    if (!customStyle || pts.length < 2) return false;
    const styled = styledLine(customStyle, pts, closed, m.strokeWidth > 0 ? m.strokeWidth : 1);
    if (!styled) return false;
    paintStyledLine(ctx, styled, m, vp, pageHeight, opts);
    return true;
  };
  switch (m.type) {
    case "rectangle": {
      const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
      const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
      const x = Math.min(p0.x, p1.x);
      const y = Math.min(p0.y, p1.y);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      if (m.fillColor) {
        ctx.globalAlpha = m.fillOpacity;
        ctx.fillStyle = m.fillColor;
        ctx.fillRect(x, y, w, h);
        /* ⚠ The hatch clips to a PATH and `fillRect` leaves none, so the
           same rectangle is re-declared as one. */
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        paintHatch(ctx, m, { x, y, w, h }, vp.scale, vp, pageHeight);
      }
      if (!m.noStroke) {
        ctx.globalAlpha = m.strokeOpacity;
        ctx.strokeStyle = m.strokeColor;
        if (m.lineStyle === "cloud") {
          drawCloud(ctx, [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], true, cloudScreenRadius(vp.scale, m.dashScale));
        } else {
          ctx.strokeRect(x, y, w, h);
        }
      }
      break;
    }
    case "symbol": {
      const def = getSymbol(m.symbolId);
      if (def) {
        const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
        const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
        drawSymbolCanvas(
          ctx,
          def,
          { x: Math.min(p0.x, p1.x), y: Math.min(p0.y, p1.y), w: Math.abs(p1.x - p0.x), h: Math.abs(p1.y - p0.y) },
          {
            strokeColor: m.strokeColor,
            lineWidth: Math.max(m.strokeWidth * vp.scale, 0.75),
            strokeOpacity: m.strokeOpacity,
            fillColor: m.fillColor,
            fillOpacity: m.fillOpacity,
            label: m.label,
          },
        );
      }
      break;
    }
    case "image": {
      const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
      const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
      const x = Math.min(p0.x, p1.x);
      const y = Math.min(p0.y, p1.y);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      const img = imageFor(m.src);
      if (img) {
        ctx.globalAlpha = m.strokeOpacity ?? 1;
        ctx.drawImage(img, x, y, w, h);
        ctx.globalAlpha = 1;
      } else {
        // Still decoding: a faint placeholder box so the region is visible.
        ctx.globalAlpha = m.strokeOpacity ?? 1;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = "#888";
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      break;
    }
    /**
     * **A 3D model WINDOW** — the frame an existing `/3D` or `/RichMedia`
     * annotation occupies. `Feature_list.md:354`.
     *
     * ⚠⚠ **This draws a FRAME, never a model.** The mesh (when there is one we
     * can read at all) lives in the Model view's own WebGL canvas, which §H10.2
     * puts deliberately OUTSIDE `plan.md` A5's three-canvas stack. Painting a
     * grey box here with a model's name on it is precisely §H10.1's *"a viewport
     * showing a grey box where a Revit model should be"* — so the frame is drawn
     * as what it is, a region on the sheet, and says so with corner brackets
     * rather than pretending to be a render.
     *
     * ⚠ The corner brackets are not decoration: they are how a reader tells this
     * from an ordinary rectangle markup at a glance, and they are what the
     * probe's oracle counts to prove the frame moved rather than merely that
     * "some pixels changed".
     */
    /*
     * §141 — a PLACED legend: the shared layout (`layoutLegendInBox`), its rows from
     * `opts.legend` — computed live by the caller, never stored. ⚠ Without them (a thumbnail,
     * a test) the box still draws, saying it has no rows, rather than vanishing.
     */
    case "legend": {
      const legend = opts?.legend ?? { rows: [], hiddenRows: 0 };
      const font = (size: number, bold: boolean) => `${bold ? "600 " : ""}${Math.max(1, size)}px sans-serif`;
      // ⚠ `?? ""`: a legend arriving from a file, a Huddle or paste may lack its own fields.
      const ops = layoutLegendInBox(legend, m.title ?? "", { x: m.x, y: m.y, width: m.width, height: m.height }, (t, size) => {
        ctx.font = font(size, false);
        return ctx.measureText(t).width;
      });
      for (const op of ops) {
        if (op.kind === "frame") {
          const a = pdfToScreen(vp, pageHeight, op.x, op.y + op.height);
          const w = op.width * vp.scale;
          const h = op.height * vp.scale;
          ctx.globalAlpha = 0.92;
          ctx.fillStyle = invertedOrWhite(opts);
          ctx.fillRect(a.x, a.y, w, h);
          ctx.globalAlpha = m.strokeOpacity ?? 1;
          ctx.strokeStyle = m.strokeColor;
          ctx.lineWidth = opts?.hairline ? 1 : Math.max(0.5, m.strokeWidth * vp.scale);
          ctx.setLineDash([]);
          ctx.strokeRect(a.x, a.y, w, h);
        } else if (op.kind === "swatch") {
          // The swatch's BASELINE corner: it sits on the text baseline, `size` tall.
          const a = pdfToScreen(vp, pageHeight, op.x, op.y + op.size);
          ctx.globalAlpha = 1;
          ctx.fillStyle = op.color;
          ctx.fillRect(a.x, a.y, op.size * vp.scale, op.size * vp.scale);
        } else {
          const a = pdfToScreen(vp, pageHeight, op.x, op.y);
          ctx.globalAlpha = 1;
          ctx.fillStyle = op.muted ? "#8a8a8a" : opts?.invert ? "#e8e8e8" : "#1a1a1a";
          ctx.font = font(op.size * vp.scale, op.bold);
          ctx.textAlign = "left";
          ctx.textBaseline = "alphabetic";
          ctx.fillText(op.text, a.x, a.y);
        }
      }
      break;
    }
    case "model3d": {
      const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
      const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
      const x = Math.min(p0.x, p1.x);
      const y = Math.min(p0.y, p1.y);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      const lw = Math.max(m.strokeWidth * vp.scale, 1);
      // A faint wash so the region reads as a viewport rather than an outline.
      ctx.globalAlpha = 0.06 * (m.strokeOpacity ?? 1);
      ctx.fillStyle = m.strokeColor;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = m.strokeOpacity ?? 1;
      ctx.strokeStyle = m.strokeColor;
      ctx.lineWidth = lw;
      ctx.setLineDash([]);
      ctx.strokeRect(x, y, w, h);
      // Corner brackets, at a size that cannot exceed the frame it marks.
      const arm = Math.max(4, Math.min(16 * vp.scale, w / 3, h / 3));
      ctx.lineWidth = Math.max(lw * 2, 2);
      ctx.beginPath();
      for (const [cx, cy, sx, sy] of [
        [x, y, 1, 1],
        [x + w, y, -1, 1],
        [x, y + h, 1, -1],
        [x + w, y + h, -1, -1],
      ] as const) {
        ctx.moveTo(cx + sx * arm, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + sy * arm);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      break;
    }
    case "note": {
      const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
      const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
      const x = Math.min(p0.x, p1.x);
      const y = Math.min(p0.y, p1.y);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      const fold = Math.max(3, Math.min(w, h) * 0.3);
      // Sticky-note page with a turned-up corner: body, then the fold triangle.
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w - fold, y);
      ctx.lineTo(x + w, y + fold);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      ctx.fillStyle = m.fillColor ?? "#ffd54a";
      ctx.globalAlpha = m.fillOpacity ?? 1;
      ctx.fill();
      ctx.globalAlpha = m.strokeOpacity;
      // ⚠ `strokeStyle` set HERE, and it was not before 2026-07-30. This case
      // called `ctx.stroke()` without ever assigning one, so a note's outline
      // drew in the canvas default (black) whatever colour the user chose —
      // while the EXPORT honoured it via `borderColor`. Found by the
      // canvas-vs-bake sweep in its reverse direction (`tools/bake-audit`):
      // "the bake reads it and the canvas does not". The bake was right.
      ctx.strokeStyle = m.strokeColor;
      if (!m.noStroke) ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + w - fold, y);
      ctx.lineTo(x + w - fold, y + fold);
      ctx.lineTo(x + w, y + fold);
      if (!m.noStroke) ctx.stroke();
      // Text ruling — a few short lines so a note reads as "has content" at a
      // glance without covering the drawing. Skipped when the icon is tiny.
      if (w > 12 && h > 12 && (opts?.noteHasText ?? m.content.length > 0)) {
        const pad = w * 0.22;
        ctx.beginPath();
        for (let i = 1; i <= 3; i++) {
          const ly = y + (h * i) / 4;
          ctx.moveTo(x + pad, ly);
          ctx.lineTo(x + w - pad, ly);
        }
        ctx.globalAlpha = m.strokeOpacity * 0.75;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      break;
    }
    case "redaction": {
      const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
      const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
      const x = Math.min(p0.x, p1.x);
      const y = Math.min(p0.y, p1.y);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      // Opaque black box, so what's underneath is hidden on screen…
      ctx.globalAlpha = 1;
      ctx.fillStyle = m.fillColor ?? "#000000";
      ctx.fillRect(x, y, w, h);
      // …but a HATCHED warning border, because a MARK only covers content. The
      // purge (§179) shipped 2026-08-31 as a separate, destructive action, and
      // while this markup is on screen it has not been applied to it — so this
      // must never read as a finished, secure redaction.
      ctx.save();
      ctx.strokeStyle = m.strokeColor;
      /**
       * ⚠⚠ **× `vp.scale`. All three of these were SCREEN-SPACE CONSTANTS.**
       * The bake writes `borderWidth: Math.max(2, sw)` and
       * `borderDashArray: [6, 4]` in POINTS, and this drew the same numbers as
       * pixels — so at 200% the warning border was half the sheet width it would
       * be in the file, and at 50% double, with the hatch pitch drifting the same
       * way. The bake is the reference: a PDF has no zoom for a constant to be
       * constant against.
       *
       * ⚠ Found 2026-08-19 by giving `zoomInvariance.test.ts` a `redaction`
       * sample — one of four drawable types it had none for. ⚠ And the border
       * width needed a second fix to that oracle before it could be seen at all:
       * it attributed `lineWidth` only to `stroke`, never to `strokeRect`.
       */
      ctx.lineWidth = Math.max(2, m.strokeWidth) * vp.scale;
      ctx.setLineDash([6 * vp.scale, 4 * vp.scale]);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
      if (m.overlayText && w > 24) {
        ctx.fillStyle = "#ffffff";
        /**
         * ⚠⚠ **Computed in CANONICAL points, then scaled — and the floor is the
         * BAKE's 7, not this file's 9.** Both the floor and the 14 pt ceiling
         * were being applied to a screen height, so the caption clamped at 14
         * SCREEN px and stopped growing with the zoom entirely. Two different
         * floors for one number is the arrowhead defect verbatim
         * (`scene/arrowHead.ts`: "three DIFFERENT floors ... what you saw was
         * never quite what was written").
         */
        ctx.font = `700 ${Math.max(7, Math.min(m.height * 0.5, 14)) * vp.scale}px sans-serif`;
        /**
         * ⚠⚠ **REPORTED, NOT FIXED — the canvas CENTRES this caption and the
         * bake left-aligns it at `m.x + 3`.** Same redaction, same text, a
         * different place on screen from in the file. That is the parity family,
         * but unlike the border width above it is not a units bug with a right
         * answer: neither position is obviously the correct one, and picking one
         * changes how every existing redaction reads. Left for the owner, and
         * named here rather than in a comment nobody reads.
         *
         * ⚠ The `w - 6` max-width below is the same shape — the canvas squeezes
         * the caption to fit and the bake, which passes no max width, does not.
         */
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(m.overlayText, x + w / 2, y + h / 2, w - 6);
      }
      ctx.globalAlpha = 1;
      break;
    }
    case "flag": {
      const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
      const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
      const x = Math.min(p0.x, p1.x);
      const y = Math.min(p0.y, p1.y);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      // A SIGNATURE TAB: a rectangle with a triangular notch cut into its right
      // end — the stick-on "sign here" tab. Same outline as the PDF bake
      // (exportPdf `flag`), so screen and saved file agree.
      const notch = w * FLAG_NOTCH;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w - notch, y + h / 2);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      // A tab reads as a solid colour chip; the stroke colour drives it unless a
      // fill is set explicitly, so the Flag Properties colour is what you see.
      ctx.fillStyle = m.fillColor ?? m.strokeColor;
      ctx.globalAlpha = m.fillColor ? (m.fillOpacity ?? 1) : m.strokeOpacity;
      ctx.fill();
      if (!m.noStroke) {
        ctx.globalAlpha = m.strokeOpacity;
        ctx.stroke();
      }
      // Caption INSIDE the tab when it fits (a wide banner, as Revu's Flag tool
      // writes), otherwise beside it. `flagLabelInside` is shared with the PDF
      // bake so the two placements can't disagree.
      if (m.label && w > 10) {
        const tabColor = m.fillColor ?? m.strokeColor;
        const inside = flagLabelInside(m);
        ctx.globalAlpha = m.strokeOpacity;
        // On the chip the caption has to read against the chip, not the sheet.
        ctx.fillStyle = inside ? contrastText(tabColor) : m.strokeColor;
        /**
         * ⚠⚠ **`flagLabelSize`, not a second copy of it.** This read
         * `Math.max(9, Math.round(h * 0.72))` — the same formula the bake uses,
         * written out again with `h` in SCREEN pixels. `flagLabelSize`'s own
         * docstring says *"in the same units as the height"*, and the bake
         * passes canonical points, so **the 9 pt floor was being applied in
         * screen space on one path and in points on the other.** They agree at
         * 100% zoom and nowhere else: a 10 pt tab at 200% got a 7 pt caption on
         * screen against 9 pt in the file, and at 50% got 18 against 9 — twice
         * the size.
         *
         * ⚠ This is the third instance of one defect in this file. `drawEndTick`
         * above records the second ("a tick was the same size on screen at every
         * zoom and therefore a DIFFERENT size on the sheet"), `arrowHead.ts` the
         * first ("three DIFFERENT floors"), and `cloudScreenRadius` the fourth,
         * found the same day. **A floor in screen pixels cannot agree with a
         * floor in points at more than one zoom.**
         *
         * ⚠ No screen floor is added back. `cloudScreenRadius` keeps one because
         * a scallop that shrinks out of sight stops reading as a cloud at all; a
         * caption drawn at true scale is just small text, and forcing it larger
         * is what made the file and the screen disagree.
         */
        ctx.font = `600 ${flagLabelSize(m.height) * vp.scale}px sans-serif`;
        ctx.textAlign = inside ? "center" : "left";
        ctx.textBaseline = "middle";
        // Centred on the tab BODY — the notch end holds no text.
        const bodyMid = x + (w - w * FLAG_NOTCH) / 2;
        ctx.fillText(m.label, inside ? bodyMid : x + w + 4, y + h / 2);
      }
      ctx.globalAlpha = 1;
      break;
    }
    case "highlight": {
      const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
      const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
      const x = Math.min(p0.x, p1.x);
      const y = Math.min(p0.y, p1.y);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      /**
       * §1426-1432 — four text markups, one geometry. Only the drawing differs.
       *
       * ⚠⚠ The other three are LINES over the text box, not washes. Drawing an
       * underline as a filled rect would black out the very text it marks — the
       * reason `textStyle` changes the drawing rather than only the colour.
       *
       * ⚠ The line weight is proportional to the box height, not a fixed pixel
       * count: this renderer is called with SCREEN pixels by the canvas and with
       * POINTS by the flatten bake, so a constant would be two different weights
       * on the two paths — the `labelGap` mistake `measureLabel.ts` records.
       */
      const style = m.textStyle ?? "highlight";
      if (style === "highlight") {
        // Multiply blend so the underlying page/markups show through like a marker.
        // ⚠ On screen this lands on the WASH layer, whose CSS mix-blend-mode
        // supplies the page as a destination — see `DrawMarkupOpts.pass`. On the
        // bake path (no `pass`) the destination already holds the page.
        if (opts?.pass !== "ink") {
          ctx.save();
          ctx.globalCompositeOperation = "multiply";
          ctx.globalAlpha = m.fillOpacity;
          ctx.fillStyle = m.fillColor ?? "#ffff00";
          ctx.fillRect(x, y, w, h);
          ctx.restore();
        }
      } else {
        ctx.save();
        ctx.globalAlpha = m.strokeOpacity;
        ctx.strokeStyle = m.strokeColor;
        ctx.lineWidth = Math.max(1, h * 0.08);
        ctx.setLineDash([]);
        // ⚠ Screen space is Y-DOWN here (`pdfToScreen` has already flipped), so
        // the BOTTOM of the text is the larger y — an underline drawn at `y`
        // would sit above the glyphs.
        const baseline = y + h * 0.92;
        const middle = y + h * 0.55;
        ctx.beginPath();
        if (style === "underline") {
          ctx.moveTo(x, baseline);
          ctx.lineTo(x + w, baseline);
        } else if (style === "strikeout") {
          ctx.moveTo(x, middle);
          ctx.lineTo(x + w, middle);
        } else {
          // Squiggly: a triangular wave along the baseline. The period scales
          // with the text height so it stays legible at every zoom.
          const amp = Math.max(1, h * 0.09);
          const period = Math.max(2, amp * 4);
          ctx.moveTo(x, baseline);
          for (let i = 0, px = x; px < x + w; i++, px += period / 2) {
            ctx.lineTo(Math.min(px + period / 2, x + w), baseline + (i % 2 === 0 ? -amp : amp));
          }
        }
        ctx.stroke();
        ctx.restore();
      }
      // Optional outline (normal blend) — set by giving the highlight a stroke
      // colour; honours the line style + width like any box. ⚠ Ink, not wash:
      // it is an ordinary stroke and belongs with the rest of the line-work.
      if (style === "highlight" && !m.noStroke && opts?.pass !== "wash") {
        ctx.globalAlpha = m.strokeOpacity;
        ctx.strokeStyle = m.strokeColor;
        ctx.strokeRect(x, y, w, h);
      }
      break;
    }
    case "ellipse": {
      const c = pdfToScreen(vp, pageHeight, m.cx, m.cy);
      const traceEllipse = () => {
        ctx.beginPath();
        // Rotation is applied by the outer transform (markupRotation = angle), so
        // the ellipse itself is drawn axis-aligned here.
        ctx.ellipse(c.x, c.y, Math.abs(m.rx) * vp.scale, Math.abs(m.ry) * vp.scale, 0, 0, Math.PI * 2);
      };
      traceEllipse();
      let hatched = false;
      if (m.fillColor) {
        ctx.globalAlpha = m.fillOpacity;
        ctx.fillStyle = m.fillColor;
        ctx.fill();
        /* ⚠ `fill()` does not clear the path, so the hatch clips to the same
           ellipse. Bounds are the ellipse's box in the ALREADY-ROTATED screen
           space this case draws in — the outer transform owns the angle. */
        {
          const rx = Math.abs(m.rx) * vp.scale;
          const ry = Math.abs(m.ry) * vp.scale;
          hatched = paintHatch(ctx, m, { x: c.x - rx, y: c.y - ry, w: rx * 2, h: ry * 2 }, vp.scale, vp, pageHeight);
        }
      }
      if (!m.noStroke) {
        // Re-declare only when paintHatch() drew, because its beginPath() overwrites
        // the active path while unhatched strokes reuse the single traced path.
        if (hatched) traceEllipse();
        ctx.globalAlpha = m.strokeOpacity;
        ctx.strokeStyle = m.strokeColor;
        ctx.stroke();
      }
      break;
    }
    case "line": {
      const a = pdfToScreen(vp, pageHeight, m.x1, m.y1);
      const b = pdfToScreen(vp, pageHeight, m.x2, m.y2);
      ctx.globalAlpha = m.strokeOpacity;
      ctx.strokeStyle = m.strokeColor;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      break;
    }
    case "arrow": {
      const head = arrowHeadLength(m.strokeWidth) * vp.scale;
      const style = m.arrowHead ?? "arrow";
      const shortDist = style === "arrow" || style === "open" ? arrowHeadLength(m.strokeWidth) * 0.8 : 0;
      ctx.globalAlpha = m.strokeOpacity;
      ctx.strokeStyle = m.strokeColor;
      ctx.fillStyle = m.strokeColor;
      const toScreen = (p: { x: number; y: number }) => pdfToScreen(vp, pageHeight, p.x, p.y);
      const drawShaftChain = (rawChain: { x: number; y: number }[]) => {
        const customOk = paintCustomPath(shortenTip(rawChain, shortDist), false);
        drawArrowShaftHead(ctx, rawChain.map(toScreen), style, head, customOk);
      };
      // Main shaft: tail → bends → head.
      drawShaftChain([{ x: m.x1, y: m.y1 }, ...(m.waypoints ?? []), { x: m.x2, y: m.y2 }]);
      // Extra branches: each from its origin (a break point, or the tail) with
      // its own arrowhead.
      (m.branches ?? []).forEach((br, bi) => {
        if (br.length === 0) return;
        applyLineDash(ctx, m, vp.scale);
        drawShaftChain(arrowBranchChain(m, bi));
      });
      break;
    }
    case "length": {
      const pa = { x: m.x1, y: m.y1 };
      const pb = { x: m.x2, y: m.y2 };
      const a = pdfToScreen(vp, pageHeight, pa.x, pa.y);
      const b = pdfToScreen(vp, pageHeight, pb.x, pb.y);
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.globalAlpha = m.strokeOpacity;
      ctx.strokeStyle = m.strokeColor;
      ctx.fillStyle = m.strokeColor;
      // Line, broken behind the label when labelGap is on (label sitting on it,
      // not dragged away).
      const gapOn =
        !!m.labelGap && !!opts?.measureLabel && (m.labelPos ?? "on") === "on" && !(m.labelDx || m.labelDy);
      if (gapOn) {
        const cw = labelChipWidth(ctx, labelLines(opts!.measureLabel!, m.labelComment, m.labelCommentPos), (m.labelSize ?? DEFAULT_LABEL_SIZE) * vp.scale);
        const dl = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const ux = (b.x - a.x) / dl;
        const uy = (b.y - a.y) / dl;
        const half = cw / 2 + 4;
        const g1 = dl / 2 - half;
        const g2 = dl / 2 + half;
        const t1 = g1 / dl;
        const t2 = g2 / dl;
        const p1 = { x: pa.x + (pb.x - pa.x) * t1, y: pa.y + (pb.y - pa.y) * t1 };
        const p2 = { x: pa.x + (pb.x - pa.x) * t2, y: pa.y + (pb.y - pa.y) * t2 };
        const customActive = !!customStyle && (styledLine(customStyle, [pa, pb], false, m.strokeWidth > 0 ? m.strokeWidth : 1) !== null);
        if (customActive) {
          if (g1 > 0) paintCustomPath([pa, p1], false);
          if (g2 < dl) paintCustomPath([p2, pb], false);
        } else {
          ctx.beginPath();
          if (g1 > 0) {
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(a.x + ux * g1, a.y + uy * g1);
          }
          if (g2 < dl) {
            ctx.moveTo(a.x + ux * g2, a.y + uy * g2);
            ctx.lineTo(b.x, b.y);
          }
          ctx.stroke();
        }
      } else if (!paintCustomPath([pa, pb], false)) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      // End markers (dimension-line style): tick / dot / none.
      ctx.setLineDash([]);
      for (const p of [a, b])
        drawEndTick(ctx, p, ang, m.tickStyle ?? "tick",
          dimTickHalfLength(m.strokeWidth) * vp.scale, dimDotRadius(m.strokeWidth) * vp.scale);
      if (opts?.measureLabel) {
        const la = measureLabelAnchor(m)!;
        const sl = pdfToScreen(vp, pageHeight, la.x, la.y);
        const dragged = !!(m.labelDx || m.labelDy);
        drawMeasureLabel(ctx, sl, opts.measureLabel, {
          ...baseLabelOpts(m, vp.scale),
          pos: dragged ? "on" : m.labelPos,
          perp: { x: Math.cos(ang + Math.PI / 2), y: Math.sin(ang + Math.PI / 2) },
          rotate: m.labelRotate ? ang : undefined,
        });
      }
      break;
    }
    case "polyline":
    case "pen": {
      const chain = polyChain(m);
      if (chain.length < 2) break;
      ctx.globalAlpha = m.strokeOpacity;
      ctx.strokeStyle = m.strokeColor;
      const sp = chain.map((pt) => pdfToScreen(vp, pageHeight, pt.x, pt.y));
      if (m.lineStyle === "cloud") {
        drawCloud(ctx, sp, false, cloudScreenRadius(vp.scale, m.dashScale));
        break;
      }
      ctx.beginPath();
      sp.forEach((s, i) => {
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
      break;
    }
    case "arc": {
      const pts = arcPoints(m);
      if (pts.length < 2) break;
      ctx.globalAlpha = m.strokeOpacity;
      ctx.strokeStyle = m.strokeColor;
      ctx.beginPath();
      pts.forEach((pt, i) => {
        const s = pdfToScreen(vp, pageHeight, pt.x, pt.y);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
      break;
    }
    case "polylength": {
      if (m.points.length < 2) break;
      ctx.globalAlpha = m.strokeOpacity;
      ctx.strokeStyle = m.strokeColor;
      const closed = !!m.closed && m.points.length > 2;
      if (!paintCustomPath(m.points, closed)) {
        ctx.beginPath();
        m.points.forEach((pt, i) => {
          const s = pdfToScreen(vp, pageHeight, pt.x, pt.y);
          if (i === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        if (closed) ctx.closePath();
        ctx.stroke();
      }
      // Per-segment length labels (one at each segment midpoint).
      if (opts?.segmentLabels) {
        const pts = m.points;
        const closed = m.closed && pts.length > 2;
        const segCount = closed ? pts.length : pts.length - 1;
        for (let i = 0; i < segCount; i++) {
          const lbl = opts.segmentLabels[i];
          if (!lbl) continue;
          const pa = pts[i];
          const pb = pts[(i + 1) % pts.length];
          const sa = pdfToScreen(vp, pageHeight, pa.x, pa.y);
          const sb = pdfToScreen(vp, pageHeight, pb.x, pb.y);
          const ang = Math.atan2(sb.y - sa.y, sb.x - sa.x);
          drawMeasureLabel(ctx, { x: (sa.x + sb.x) / 2, y: (sa.y + sb.y) / 2 }, lbl, {
            ...baseLabelOpts(m, vp.scale),
            pos: m.labelPos ?? "above",
            perp: { x: Math.cos(ang + Math.PI / 2), y: Math.sin(ang + Math.PI / 2) },
            rotate: m.labelRotate ? ang : undefined,
          });
        }
      }
      // Overall total label at the centroid + drag offset (gated upstream by
      // showTotalLabel).
      if (opts?.measureLabel) {
        const la = measureLabelAnchor(m)!;
        drawMeasureLabel(ctx, pdfToScreen(vp, pageHeight, la.x, la.y), opts.measureLabel, baseLabelOpts(m, vp.scale));
      }
      break;
    }
    case "polygon": {
      const chain = polyChain(m);
      if (chain.length < 2) break;
      const sp = chain.map((pt) => pdfToScreen(vp, pageHeight, pt.x, pt.y));
      const tracePolygon = () => {
        ctx.beginPath();
        sp.forEach((s, i) => {
          if (i === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        ctx.closePath();
      };
      tracePolygon();
      let hatched = false;
      if (m.fillColor) {
        ctx.globalAlpha = m.fillOpacity;
        ctx.fillStyle = m.fillColor;
        ctx.fill();
        /* ⚠ Same closed path, clipped. Bounds from the screen points rather
           than the model's, so a rotated polygon hatches inside the shape the
           user is actually looking at. */
        {
          const xs = sp.map((q) => q.x);
          const ys = sp.map((q) => q.y);
          const x = Math.min(...xs);
          const y = Math.min(...ys);
          hatched = paintHatch(ctx, m, { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }, vp.scale, vp, pageHeight);
        }
      }
      if (!m.noStroke) {
        ctx.globalAlpha = m.strokeOpacity;
        ctx.strokeStyle = m.strokeColor;
        if (m.lineStyle === "cloud") drawCloud(ctx, sp, true, cloudScreenRadius(vp.scale, m.dashScale));
        else {
          if (hatched) tracePolygon();
          ctx.stroke();
        }
      }
      break;
    }
    case "area": {
      if (m.points.length < 2) break;
      let sx = 0;
      let sy = 0;
      const outer = m.points.map((pt) => {
        const s = pdfToScreen(vp, pageHeight, pt.x, pt.y);
        sx += s.x;
        sy += s.y;
        return s;
      });
      // §645/§647 voids, as extra subpaths so an even-odd fill punches them out.
      //
      // ⚠ Only the VALID ones — the same set `netArea` subtracts. Drawing a
      // cutout the maths refused would show a hole in a shape whose number does
      // not have one, and the picture disagreeing with the value is worse than
      // either being wrong on its own.
      const holes = (m.cutouts?.length ? validCutouts(m.points, m.cutouts) : []).map((ring) =>
        ring.map((pt) => pdfToScreen(vp, pageHeight, pt.x, pt.y)),
      );
      const traceArea = () => {
        ctx.beginPath();
        outer.forEach((s, i) => {
          if (i === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        ctx.closePath();
        for (const ring of holes) {
          ring.forEach((s, i) => {
            if (i === 0) ctx.moveTo(s.x, s.y);
            else ctx.lineTo(s.x, s.y);
          });
          ctx.closePath();
        }
      };
      traceArea();
      // Area takeoffs read best with a light shade even when hollow; use the
      // stroke color at low opacity when no explicit fill is set.
      ctx.globalAlpha = m.fillColor ? m.fillOpacity : 0.15;
      ctx.fillStyle = m.fillColor ?? m.strokeColor;
      // Even-odd so the voids read as voids. With the default nonzero rule a
      // cutout wound the same way as the outer ring fills solid.
      ctx.fill("evenodd");
      /*
       * §"Hatch / fill patterns" on a takeoff AREA — the shape the row exists
       * for. ⚠ The path above is still current (`fill` does not clear it), so
       * the hatch clips to the boundary AND its voids: a pattern that ran
       * through a hole would contradict the measured value.
       * ⚠⚠ `hatchScale` aside, this must stay in step with `exportPdf`'s area
       * case — `HATCHABLE` is the list both are tested against.
       */
      let hatched = false;
      {
        const axs = outer.map((q) => q.x);
        const ays = outer.map((q) => q.y);
        const ax = Math.min(...axs);
        const ay = Math.min(...ays);
        hatched = paintHatch(ctx, m, { x: ax, y: ay, w: Math.max(...axs) - ax, h: Math.max(...ays) - ay }, vp.scale, vp, pageHeight);
      }
      if (!m.noStroke) {
        let customDrawn = false;
        if (paintCustomPath(m.points, true)) {
          customDrawn = true;
          for (const ring of m.cutouts?.length ? validCutouts(m.points, m.cutouts) : []) {
            paintCustomPath(ring, true);
          }
        }
        if (!customDrawn) {
          if (hatched) traceArea();
          ctx.globalAlpha = m.strokeOpacity;
          ctx.strokeStyle = m.strokeColor;
          // Strokes every subpath, so a void's edge is drawn — it is a real edge.
          ctx.stroke();
        }
      }
      if (opts?.measureLabel && m.points.length >= 3) {
        const la = measureLabelAnchor(m)!;
        drawMeasureLabel(ctx, pdfToScreen(vp, pageHeight, la.x, la.y), opts.measureLabel, baseLabelOpts(m, vp.scale));
      }
      // §978 Show Centroid — the GEOMETRIC centre, net of the valid voids.
      //
      // ⚠⚠ `areaCentroid`, never `measureLabelAnchor`. The label anchor is the
      // vertex MEAN and is pinned that way on purpose; the two coincide only
      // for a triangle, so using the anchor here would look right in testing
      // and be wrong on every real shape.
      // ⚠ Returns null for a ring with no area — draw nothing rather than
      // fall back to a point that is not the centre.
      if (m.showCentroid) {
        const c = areaCentroid(m.points, m.cutouts ?? []);
        if (c) {
          ctx.globalAlpha = m.strokeOpacity;
          ctx.strokeStyle = m.strokeColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (const [a, b] of centroidMarkArms(c)) {
            const sa = pdfToScreen(vp, pageHeight, a.x, a.y);
            const sb = pdfToScreen(vp, pageHeight, b.x, b.y);
            ctx.moveTo(sa.x, sa.y);
            ctx.lineTo(sb.x, sb.y);
          }
          ctx.stroke();
        }
      }
      break;
    }
    case "lengthdim": {
      const g = lengthDimPoints(m);
      const a = pdfToScreen(vp, pageHeight, g.a.x, g.a.y);
      const b = pdfToScreen(vp, pageHeight, g.b.x, g.b.y);
      const ap = pdfToScreen(vp, pageHeight, g.ap.x, g.ap.y);
      const bp = pdfToScreen(vp, pageHeight, g.bp.x, g.bp.y);
      ctx.globalAlpha = m.strokeOpacity;
      ctx.strokeStyle = m.strokeColor;
      ctx.fillStyle = m.strokeColor;
      /**
       * Witness/extension lines from the measured points out to the dim line,
       * with an overshoot past it (always solid — a drafting convention).
       *
       * ⚠⚠ **The overshoot was `4` SCREEN PIXELS, and the bake had none at
       * all.** That is the third instance of the exact defect `arrowHead.ts`'s
       * own header describes: *"a floor applied in SCREEN pixels on the canvas
       * cannot agree with a floor applied in POINTS in the bake at any zoom but
       * one"* — except here the bake had no constant to disagree with, so a
       * dimension had extension-line tails on screen and none in the file.
       *
       * ⚠ Now `dimWitnessOvershoot`, in canonical points, shared with the bake
       * and MEASURED from Revu: its dimensions overshoot by 2.0 pt at
       * `/BS /W 1`. At zoom 1 that is half what the canvas used to draw.
       */
      const wx = ap.x - a.x;
      const wy = ap.y - a.y;
      const wlen = Math.hypot(wx, wy) || 1;
      const over = dimWitnessOvershoot(m.strokeWidth) * vp.scale;
      const ex = (wx / wlen) * over;
      const ey = (wy / wlen) * over;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(ap.x + ex, ap.y + ey);
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(bp.x + ex, bp.y + ey);
      ctx.stroke();
      // Dimension line between the offset endpoints — honours the line style,
      // separately from the end terminators. With labelGap on (and the label
      // sitting ON the line, not dragged/offset), break it with a gap sized to
      // the label so the line doesn't run through the text.
      applyLineDash(ctx, m, vp.scale);
      const gapOn =
        !!m.labelGap &&
        !!opts?.measureLabel &&
        (m.labelPos ?? "on") === "on" &&
        !(m.labelDx || m.labelDy);
      if (gapOn) {
        const cw = labelChipWidth(ctx, labelLines(opts!.measureLabel!, m.labelComment, m.labelCommentPos), (m.labelSize ?? DEFAULT_LABEL_SIZE) * vp.scale);
        const dl = Math.hypot(bp.x - ap.x, bp.y - ap.y) || 1;
        const ux = (bp.x - ap.x) / dl;
        const uy = (bp.y - ap.y) / dl;
        const half = cw / 2 + 4;
        const g1 = dl / 2 - half;
        const g2 = dl / 2 + half;
        const t1 = g1 / dl;
        const t2 = g2 / dl;
        const p1 = { x: g.ap.x + (g.bp.x - g.ap.x) * t1, y: g.ap.y + (g.bp.y - g.ap.y) * t1 };
        const p2 = { x: g.ap.x + (g.bp.x - g.ap.x) * t2, y: g.ap.y + (g.bp.y - g.ap.y) * t2 };
        const customActive = !!customStyle && (styledLine(customStyle, [g.ap, g.bp], false, m.strokeWidth > 0 ? m.strokeWidth : 1) !== null);
        if (customActive) {
          if (g1 > 0) paintCustomPath([g.ap, p1], false);
          if (g2 < dl) paintCustomPath([p2, g.bp], false);
        } else {
          ctx.beginPath();
          if (g1 > 0) {
            ctx.moveTo(ap.x, ap.y);
            ctx.lineTo(ap.x + ux * g1, ap.y + uy * g1);
          }
          if (g2 < dl) {
            ctx.moveTo(ap.x + ux * g2, ap.y + uy * g2);
            ctx.lineTo(bp.x, bp.y);
          }
          ctx.stroke();
        }
      } else if (!paintCustomPath([g.ap, g.bp], false)) {
        ctx.beginPath();
        ctx.moveTo(ap.x, ap.y);
        ctx.lineTo(bp.x, bp.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      // Terminators (dimEnd): arrow / tick / dot / tick+arrow / tick+dash / none.
      const head = arrowHeadLength(m.strokeWidth) * vp.scale;
      const ang = Math.atan2(bp.y - ap.y, bp.x - ap.x);
      const end = m.dimEnd ?? "arrow";
      const arrow = (tip: { x: number; y: number }, dir: number) => {
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(tip.x + Math.cos(dir - Math.PI / 7) * head, tip.y + Math.sin(dir - Math.PI / 7) * head);
        ctx.lineTo(tip.x + Math.cos(dir + Math.PI / 7) * head, tip.y + Math.sin(dir + Math.PI / 7) * head);
        ctx.closePath();
        ctx.fill();
      };
      // 45° slash (architectural tick) through a point.
      const slash = (p: { x: number; y: number }) => {
        // ⚠ `dimSlashHalfLength` — the one terminator measured from Revu. It
        // shared the tick's borrowed 0.7 and was 14 % short on both paths.
        const s = dimSlashHalfLength(m.strokeWidth) * vp.scale;
        const sx = Math.cos(ang + Math.PI / 4) * s;
        const sy = Math.sin(ang + Math.PI / 4) * s;
        ctx.beginPath();
        ctx.moveTo(p.x - sx, p.y - sy);
        ctx.lineTo(p.x + sx, p.y + sy);
        ctx.stroke();
      };
      const perpTick = (p: { x: number; y: number }) => {
        const t = dimTickHalfLength(m.strokeWidth) * vp.scale;
        const tx = Math.cos(ang + Math.PI / 2) * t;
        const ty = Math.sin(ang + Math.PI / 2) * t;
        ctx.beginPath();
        ctx.moveTo(p.x - tx, p.y - ty);
        ctx.lineTo(p.x + tx, p.y + ty);
        ctx.stroke();
      };
      const dot = (p: { x: number; y: number }) => {
        // ⚠ Was a fixed 3 SCREEN pixels while every other terminator beside it
        // scaled with the zoom — the one part of this case the bake could not
        // have matched even if it had read `dimEnd`.
        ctx.beginPath();
        ctx.arc(p.x, p.y, dimDotRadius(m.strokeWidth) * vp.scale, 0, Math.PI * 2);
        ctx.fill();
      };
      const term = (p: { x: number; y: number }, dir: number) => {
        if (end === "arrow" || end === "tickarrow") arrow(p, dir);
        if (end === "tick" || end === "tickarrow") perpTick(p);
        if (end === "tickdash") slash(p);
        if (end === "dot") dot(p);
      };
      term(ap, ang);
      term(bp, ang + Math.PI);
      if (opts?.measureLabel) {
        const la = pdfToScreen(vp, pageHeight, lengthDimLabelAnchor(m).x, lengthDimLabelAnchor(m).y);
        // A manual drag offset takes over placement, so skip the above/below shift.
        const dragged = !!(m.labelDx || m.labelDy);
        drawMeasureLabel(ctx, la, opts.measureLabel, {
          ...baseLabelOpts(m, vp.scale),
          pos: dragged ? "on" : m.labelPos,
          perp: { x: Math.cos(ang + Math.PI / 2), y: Math.sin(ang + Math.PI / 2) },
          rotate: m.labelRotate ? ang : undefined,
        });
      }
      break;
    }
    case "count": {
      const c = pdfToScreen(vp, pageHeight, m.x, m.y);
      /**
       * ⚠⚠ **Was a literal `9` in SCREEN PIXELS while the bake draws the same
       * disc at 9 canonical POINTS**, so the two agreed at zoom 1 and nowhere
       * else — a count mark that shrank relative to the drawing as you zoomed
       * in. The symbol branch immediately below already went through
       * `pdfToScreen` and scaled correctly, so one `case` disagreed with itself.
       *
       * ⚠ Found by `zoomInvariance.test.ts`, which asks the question directly:
       * draw at 1× and 2× and every geometric number must double. This defect
       * class had been caught by hand four times before anything asked.
       */
      const r = COUNT_MARKER_RADIUS * vp.scale;
      ctx.setLineDash([]);
      ctx.globalAlpha = m.strokeOpacity;
      // A real symbol beats any stand-in: Revu's "Custom" count style is a
      // tool-chest glyph we rasterized on import, so draw that.
      if (m.symbolSrc) {
        const img = imageFor(m.symbolSrc);
        if (img) {
          const wPts = m.symbolWidth ?? 12;
          const hPts = m.symbolHeight ?? 12;
          const a = pdfToScreen(vp, pageHeight, m.x - wPts / 2, m.y - hPts / 2);
          const b = pdfToScreen(vp, pageHeight, m.x + wPts / 2, m.y + hPts / 2);
          ctx.globalAlpha = m.strokeOpacity;
          ctx.drawImage(
            img,
            Math.min(a.x, b.x), Math.min(a.y, b.y),
            Math.abs(b.x - a.x), Math.abs(b.y - a.y),
          );
          ctx.globalAlpha = 1;
          break;
        }
        // Still loading — fall through to a glyph so the count is never invisible.
      }
      // A styled marker (Revu's /CountStyle) is a STROKED glyph with no disc and
      // no index — the shape is the tally. Only the default disc carries a number.
      if (m.countStyle && m.countStyle !== "dot") {
        /**
         * ⚠⚠ **× `vp.scale`. The glyph's stroke is INK and was in screen px.**
         * `r` above is `COUNT_MARKER_RADIUS * vp.scale`, so the shape scaled
         * while the line drawing it did not — a checkmark that grew thinner
         * as you zoomed in.
         *
         * ⚠ Note this is NOT the disc's contrast ring, which `zoomInvariance`'s
         * exemption list covers with the reason that the bake draws no border, so
         * the ring never becomes ink and belongs in device space. The glyph IS
         * the tally, so it is ink and must scale. Two `1.5`s three lines apart,
         * one exempt and one a defect.
         */
        drawCountGlyph(ctx, m.countStyle, c.x, c.y, r, m.strokeColor, countGlyphWidth(m.strokeWidth) * vp.scale);
        break;
      }
      // Filled disc in the markup color with a thin light ring for contrast.
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.fillStyle = m.strokeColor;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = contrastText(m.strokeColor);
      ctx.stroke();
      if (opts?.countIndex != null) {
        ctx.globalAlpha = 1;
        ctx.font = "600 11px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = contrastText(m.strokeColor);
        ctx.fillText(String(opts.countIndex), c.x, c.y + 0.5);
      }
      break;
    }
    case "text": {
      const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
      const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
      const x = Math.min(p0.x, p1.x);
      const y = Math.min(p0.y, p1.y);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      if (m.fillColor) {
        ctx.globalAlpha = m.fillOpacity;
        ctx.fillStyle = m.fillColor;
        ctx.fillRect(x, y, w, h);
      }
      // A text box can have a BORDER. Revu's Text Box and Keynote tools are
      // FreeText annotations with a real /BS width, and drawing only the glyphs
      // dropped the frame the user actually sees. Opt-in via `boxed` so existing
      // text markups — which carry a strokeWidth but have never drawn a border —
      // don't all sprout one.
      if (m.boxed && !m.noStroke && m.strokeWidth > 0) {
        ctx.globalAlpha = m.strokeOpacity;
        ctx.strokeStyle = m.strokeColor;
        if (m.lineStyle === "cloud") {
          drawCloud(ctx, [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], true, cloudScreenRadius(vp.scale, m.dashScale));
        } else {
          ctx.strokeRect(x, y, w, h);
        }
      }
      if (!opts?.hideText) drawTextGlyphs(ctx, m, vp, pageHeight);
      break;
    }
    case "callout": {
      // Leaders first (behind the box): box-edge attach → bends → arrow tip. The
      // leader colour is independent of the box outline.
      const head = arrowHeadLength(m.strokeWidth) * vp.scale;
      const leaderColor = m.leaderColor ?? m.strokeColor;
      ctx.globalAlpha = m.strokeOpacity;
      ctx.strokeStyle = leaderColor;
      ctx.fillStyle = leaderColor;
      // ⚠ Width 0 draws NO leader (§1783). `drawMarkup`'s ≥ 0.5 px clamp above
      // would otherwise paint a hairline — see `calloutDrawsLeaders`.
      const leaders = calloutDrawsLeaders(m) ? m.leaders.length : 0;
      for (let li = 0; li < leaders; li++) {
        const chain = calloutLeaderChain(m, li, opts?.resolveMarkup).map((p) => pdfToScreen(vp, pageHeight, p.x, p.y));
        if (chain.length < 2) continue;
        ctx.setLineDash([]); // the leader is always solid; the line style is the box's
        // The tip terminator is the markup's, not a fixed filled arrow: Revu's
        // Cloud+ leader has NO head at all (no /LE), and its plain Callout uses
        // an open one. Shares the arrow tool's terminator drawing so the two
        // can't render the same style differently.
        drawArrowShaftHead(ctx, chain, m.leaderEnd ?? "arrow", head);
      }
      // The frame (fill + optional border) over the leaders. It is a POLYGON,
      // not a rect: a Revu callout's frame can be a triangle, and a plain
      // rectangular one is simply that polygon's four corners — so there is one
      // drawing path here rather than a shape branch through each of fill,
      // stroke and cloud.
      const frame = calloutFramePoints(m).map((p) => pdfToScreen(vp, pageHeight, p.x, p.y));
      const tracePath = () => {
        ctx.beginPath();
        ctx.moveTo(frame[0].x, frame[0].y);
        for (let i = 1; i < frame.length; i++) ctx.lineTo(frame[i].x, frame[i].y);
        ctx.closePath();
      };
      if (m.fillColor) {
        ctx.globalAlpha = m.fillOpacity;
        ctx.fillStyle = m.fillColor;
        tracePath();
        ctx.fill();
      }
      // ⚠ The fill above does not depend on this, and must not: fill and
      // outline are independent. Width 0 is "no outline" exactly as `noStroke`
      // is — `calloutDrawsBorder`, shared with the bake.
      if (calloutDrawsBorder(m)) {
        ctx.globalAlpha = m.strokeOpacity;
        ctx.strokeStyle = m.strokeColor;
        if (m.lineStyle === "cloud") {
          drawCloud(ctx, frame, true, cloudScreenRadius(vp.scale, m.dashScale));
        } else {
          applyLineDash(ctx, m, vp.scale);
          tracePath();
          ctx.stroke();
        }
      }
      if (!opts?.hideText) drawTextGlyphs(ctx, m, vp, pageHeight);
      break;
    }
  }
  ctx.restore();
}
