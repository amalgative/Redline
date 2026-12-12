import { validCutouts } from "../measure/cutouts";
import { cssFontFamily } from "../fonts/cssFamily";
import { hatchCell, paintHatchCell } from "../scene/hatch";
import { customHatchOf, customHatchSegments, finestSpacing } from "../palettes/hatchSets";
import { STYLABLE_CLOSED, styledOutline, type StyledLine } from "../palettes/lineStylePath";
import { layoutLegendInBox } from "../measure/legendMarkup";
import type { Legend } from "../measure/legend";
import { areaCentroid, centroidMarkArms } from "../measure/centroid";
import type { Markup } from "../scene/markup";
import { arrowHeadLength, dimDotRadius, dimSlashHalfLength, dimTickHalfLength, dimWitnessOvershoot } from "../scene/arrowHead";
import type { CountStyle } from "../scene/markup";
import { arcPoints, arrowBranchChain, calloutDrawsBorder, calloutDrawsLeaders, calloutFramePoints, calloutLeaderChain, FLAG_NOTCH, flagLabelInside, flagLabelSize, lengthDimLabelAnchor, lengthDimPoints, markupBounds, markupCenter, markupRotation, measureLabelAnchor, polyChain, rotatePoint, COUNT_MARKER_RADIUS} from "../scene/markup";
import { markupGrips } from "../geometry/grips";
import { cloudPolyline, cloudRadius } from "./cloud";
import { effectiveDash } from "./dash";
import { countGlyphSubpaths, countGlyphWidth } from "./countGlyph";
import {
  DEFAULT_LABEL_SIZE,
  labelChipWidth as chipWidth,
  labelLines,
  layoutMeasureLabel,
  resolveLabelBg,
  type MeasureLabelStyle,
} from "./measureLabel";

import { TEXT_PAD } from "../export/textLayout";
import {
  lineFontSize, measureRuns, resolvedRunsOf, wrapSpans,
  type ResolvedTextStyle, type TextSpan,
} from "../scene/textSpan";
import { pdfToScreen, screenToPdf, type ViewportState } from "../viewport/ViewportTransform";
import { getGripColor, getGripSize, getSelectionColor } from "./renderStyle";
import { drawSymbolCanvas, getSymbol } from "../symbols/symbols";
import { imageFor } from "./imageStore";
import { contrastText, smartInvertColor } from "./smartInvert";

/**
 * ⚠⚠ **The five arrays used to be written out here AND in `pdfAnnots`.** One
 * definition now — `render/dash.ts` — because that duplication is the shape that
 * produced the arrowhead floors, the cloud radius, the flag caption and
 * `TEXT_PAD`, four of which paid out in the three days before this.
 *
 * ⚠ Takes the MARKUP, not a style name, because a foreign dash is carried on
 * `dashArray` and only the markup knows about it.
 */
function applyLineDash(
  ctx: CanvasRenderingContext2D,
  m: Pick<Markup, "lineStyle" | "dashScale" | "dashArray">,
  scale: number,
): void {
  const d = effectiveDash(m);
  ctx.setLineDash(d ? d.map((n) => n * scale) : []);
}

/**
 * Stroke a revision cloud through `cloudPolyline` (shared with the PDF
 * exporter, so a saved file matches the canvas). `pts` are screen points;
 * `closed` appends the closing edge. Caller sets strokeStyle/lineWidth/alpha.
 */
/**
 * The cloud bump radius in SCREEN pixels.
 *
 * ⚠⚠ **This existed as `Math.max(4, 8 * vp.scale * (dashScale ?? 1))`, written
 * out at FIVE call sites, and the `8` was the pre-parity nominal.** The Revu
 * pitch fix changed `cloudRadius` — the exporter's source — from that 8 to
 * `REVU_CLOUD_PITCH / 2` (7.3) and never reached the canvas. So the screen drew
 * a 16 pt pitch and the file was saved with a 14.6 pt one: **a ~10% drift
 * between what a drafter saw and what they sent**, which is precisely what
 * `cloud.ts`'s own docstring says sharing `cloudPolyline` prevents. Sharing the
 * POLYLINE was never enough; the radius is half the geometry.
 *
 * ⚠ Found by RENDERING the export after changing `arcR`, not by any test —
 * `cloudRevu.test.ts`'s pitch guard compares `cloudRadius(1) * 2` against a
 * constant and so cannot see a call site that never calls it.
 *
 * ⚠ The 4-pixel floor is KEPT and is a different thing from `cloudRadius`'s own
 * floor: that one bounds `dashScale` in canonical points, this one keeps the
 * scallops visible when zoomed out. It applies to the screen only, so it cannot
 * drift into the file.
 */
/**
 * Paint a markup's hatch inside a path already built on `ctx`.
 *
 * ## ⚠⚠ THE SAME GEOMETRY TABLE THE PDF USES
 *
 * `paintHatchCell` is the canvas half of `engine/scene/hatch.ts`; the export's
 * tiling pattern is the PDF half, and **both read one `GEOMETRY` table**. A
 * screen table and an export table that merely "match" drift in silence, and
 * the symptom is that *the takeoff you exported is not the one you approved.*
 *
 * ## ⚠ CLIPPED AND TILED HERE, a real `/Pattern` there — deliberately
 *
 * A `CanvasPattern` needs an offscreen canvas, and this renderer runs under
 * `@napi-rs/canvas` in tests where `document` does not exist. Clipping and
 * stepping the same cell needs nothing but the context it was handed.
 *
 * ⚠ The CALLER builds the path and passes the bounds; this function never
 * learns what shape it is filling, which is what lets a rectangle, an ellipse
 * and a polygon share it.
 */
function paintHatch(
  ctx: CanvasRenderingContext2D,
  m: Markup,
  bounds: { x: number; y: number; w: number; h: number },
  scale: number,
  vp: ViewportState,
  pageHeight: number,
): void {
  /*
   * §796 — a CUSTOM pattern wins over the built-in name (`customHatchOf` is its one reader).
   * ⚠ Walked in PAGE space (PDF points, y-up) and anchored to the page origin, then mapped
   * to the screen — the same walk the export makes, so the pattern does not crawl as the
   * markup moves or the view pans, and screen and file agree on where the lines fall.
   */
  const custom = customHatchOf(m as never);
  if (custom) {
    const k = (m as { hatchScale?: number }).hatchScale ?? 1;
    // ⚠ Lines closer than two pixels are mush, and the walk would be enormous: skipped, as the built-in's sub-2px cell is.
    if (!(finestSpacing(custom) * k * scale >= 2)) return;
    const a = screenToPdf(vp, pageHeight, bounds.x, bounds.y);
    const b = screenToPdf(vp, pageHeight, bounds.x + bounds.w, bounds.y + bounds.h);
    const segs = customHatchSegments(custom, { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) }, k);
    if (!segs) return; // ⚠ all or nothing — see customHatchSegments
    ctx.save();
    ctx.clip();
    ctx.globalAlpha = m.strokeOpacity;
    ctx.strokeStyle = m.strokeColor;
    ctx.lineWidth = Math.max(0.5, 0.6 * scale);
    ctx.lineCap = "round";
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of segs) {
      const p = pdfToScreen(vp, pageHeight, x1, y1);
      const q = pdfToScreen(vp, pageHeight, x2, y2);
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }
  const hatch = (m as { hatch?: string }).hatch;
  const fillColor = (m as { fillColor?: string | null }).fillColor;
  if (!hatch || !fillColor) return;
  const cell = hatchCell((m as { hatchScale?: number }).hatchScale) * scale;
  // ⚠ A sub-pixel cell would loop hundreds of thousands of times for one shape
  // at low zoom, and is not legible anyway — dropped rather than drawn as mush.
  if (!Number.isFinite(cell) || cell < 2) return;
  ctx.save();
  ctx.clip();
  ctx.globalAlpha = m.strokeOpacity;
  // ⚠ Floored to a cell boundary so the tiling is STABLE as the shape moves;
  // otherwise the pattern crawls under a dragged markup.
  const x0 = Math.floor(bounds.x / cell) * cell;
  const y0 = Math.floor(bounds.y / cell) * cell;
  for (let y = y0; y < bounds.y + bounds.h; y += cell) {
    for (let x = x0; x < bounds.x + bounds.w; x += cell) {
      ctx.save();
      ctx.translate(x, y);
      paintHatchCell(ctx, hatch as never, cell, m.strokeColor, Math.max(0.5, 0.6 * scale));
      ctx.restore();
    }
  }
  ctx.restore();
}

export function cloudScreenRadius(scale: number, dashScale: number | undefined): number {
  return Math.max(4, cloudRadius(dashScale) * scale);
}

function drawCloud(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number }[],
  closed: boolean,
  r: number,
): void {
  const poly = cloudPolyline(pts, closed, r);
  if (!poly.length) return;
  ctx.setLineDash([]);
  ctx.beginPath();
  poly.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.stroke();
}

/** Greedy word-wrap: split by explicit newlines, then wrap each paragraph. */
export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    if (para === "") {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of para.split(" ")) {
      const test = line ? line + " " + word : word;
      if (line && ctx.measureText(test).width > maxWidth) {
        out.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * A `length` measurement's end marker: a perpendicular tick, a dot, or nothing.
 * Caller sets strokeStyle/fillStyle to the markup colour.
 *
 * ⚠⚠ `half` and `radius` arrive in SCREEN units, already multiplied by the
 * zoom — they used to be the constants 5 and 3 written straight into this
 * function, which meant a tick was the same size on screen at every zoom and
 * therefore a DIFFERENT size on the sheet at every zoom. No constant in the
 * bake could match that at more than one zoom level, and the bake consequently
 * drew no tick at all. See `scene/arrowHead.ts`.
 */
function drawEndTick(
  ctx: CanvasRenderingContext2D,
  p: { x: number; y: number },
  ang: number,
  style: "tick" | "dot" | "none",
  half: number,
  radius: number,
): void {
  if (style === "none") return;
  ctx.setLineDash([]);
  if (style === "dot") {
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const tx = Math.cos(ang + Math.PI / 2);
  const ty = Math.sin(ang + Math.PI / 2);
  ctx.beginPath();
  ctx.moveTo(p.x - tx * half, p.y - ty * half);
  ctx.lineTo(p.x + tx * half, p.y + ty * half);
  ctx.stroke();
}

/** Draw an arrow shaft (a screen-space polyline) plus its terminator at the last
 *  point, in the given `arrowHead` style. Caller sets stroke/fill/alpha + dash;
 *  shared by the main arrow and each branch. */
function drawArrowShaftHead(
  ctx: CanvasRenderingContext2D,
  chain: { x: number; y: number }[],
  style: "arrow" | "open" | "dot" | "bar" | "none",
  head: number,
): void {
  if (chain.length < 2) return;
  const b = chain[chain.length - 1];
  const prev = chain[chain.length - 2];
  const angle = Math.atan2(b.y - prev.y, b.x - prev.x);
  const shortEnd = style === "arrow" || style === "open";
  ctx.beginPath();
  ctx.moveTo(chain[0].x, chain[0].y);
  for (let i = 1; i < chain.length - 1; i++) ctx.lineTo(chain[i].x, chain[i].y);
  ctx.lineTo(
    shortEnd ? b.x - Math.cos(angle) * head * 0.8 : b.x,
    shortEnd ? b.y - Math.sin(angle) * head * 0.8 : b.y,
  );
  ctx.stroke();
  ctx.setLineDash([]);
  const lx = b.x - Math.cos(angle - Math.PI / 6) * head;
  const ly = b.y - Math.sin(angle - Math.PI / 6) * head;
  const rx = b.x - Math.cos(angle + Math.PI / 6) * head;
  const ry = b.y - Math.sin(angle + Math.PI / 6) * head;
  if (style === "arrow") {
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(lx, ly);
    ctx.lineTo(rx, ry);
    ctx.closePath();
    ctx.fill();
  } else if (style === "open") {
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(rx, ry);
    ctx.stroke();
  } else if (style === "dot") {
    ctx.beginPath();
    ctx.arc(b.x, b.y, head * 0.4, 0, Math.PI * 2);
    ctx.fill();
  } else if (style === "bar") {
    const px = Math.cos(angle + Math.PI / 2) * head * 0.5;
    const py = Math.sin(angle + Math.PI / 2) * head * 0.5;
    ctx.beginPath();
    ctx.moveTo(b.x - px, b.y - py);
    ctx.lineTo(b.x + px, b.y + py);
    ctx.stroke();
  }
}

/** Width (screen px) of the label chip for the given lines/size — matches the
 *  box drawn by drawMeasureLabel, so the dimension-line gap fits it exactly. */
function labelChipWidth(ctx: CanvasRenderingContext2D, lines: string[], size: number): number {
  const prevFont = ctx.font;
  const w = chipWidth(lines, size, (t, s) => {
    ctx.font = `600 ${s}px sans-serif`;
    return ctx.measureText(t).width;
  });
  ctx.font = prevFont;
  return w;
}

/**
 * Draw a measurement's dimension label (value + optional note) as a filled chip
 * centred at / offset from a screen point.
 *
 * ⚠ **The layout is `measureLabel.ts`'s, not this file's** — the flatten bake
 * draws the same chip from the same numbers. Anything here that decides a
 * POSITION or a SIZE belongs there; what stays is the canvas API calls.
 */
function drawMeasureLabel(
  ctx: CanvasRenderingContext2D,
  screen: { x: number; y: number },
  value: string,
  opts: MeasureLabelStyle,
): void {
  const bg = opts.bg;

  ctx.save();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.font = `600 ${opts.size ?? DEFAULT_LABEL_SIZE}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const box = layoutMeasureLabel(screen, value, opts, (t, s) => {
    ctx.font = `600 ${s}px sans-serif`;
    return ctx.measureText(t).width;
  }, true);
  const { w, h } = box;

  // Rotate the chip parallel to the line if requested. cx/cy (incl. the pos
  // offset) become the rotation pivot; draw at the local origin afterwards.
  let cx = box.cx;
  let cy = box.cy;
  if (box.angle) {
    ctx.translate(cx, cy);
    ctx.rotate(box.angle);
    cx = 0;
    cy = 0;
  }

  if (bg) {
    ctx.globalAlpha = opts.bgOpacity ?? 1;
    ctx.fillStyle = bg;
    ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = opts.textColor ?? (bg ? contrastText(bg) : "#111111");
  box.lines.forEach((l, i) => ctx.fillText(l, cx, cy + box.rowOffsets[i]));
  ctx.restore();
}

/**
 * Shared label styling (colour / chip / note) read off a markup's style fields.
 * Used by every measurement type so they all honour the same label controls.
 *
 * ⚠⚠ **`size` is SCALED BY THE ZOOM, and it used not to be.** The chip was laid
 * out at `labelSize` *screen pixels* on a screen-space anchor while every other
 * part of the markup scaled — so a measurement label was a constant size on
 * screen and its relationship to the drawing changed at every zoom.
 *
 * ⚠ **Settled by measuring Revu, not by choosing.** `BB_test.pdf`'s six
 * dimension annotations each bake their label into the appearance stream as
 * `/Helv 12 Tf` in PDF user space, rotated with the segment. A baked appearance
 * has no zoom to be constant against — so Revu's label is INK, scaling with the
 * drawing, and the fixed screen size was ours alone. Three other signals already
 * said the same: `labelSize` is points in the model, the flatten path draws it
 * in points, and `/AmedLabelSize` carries it in points for interop.
 *
 * ⚠ The count marker's ordinal and its contrast ring stay in screen pixels on
 * purpose — the bake draws neither ("the ordinal is a live overlay, not baked
 * in"), so they are chrome that never becomes ink. `zoomInvariance.test.ts`
 * exempts them by name with that reason.
 */
function baseLabelOpts(m: Markup, scale: number): Pick<MeasureLabelStyle, "bg" | "size" | "textColor" | "bgOpacity" | "comment" | "commentPos"> {
  return {
    bg: resolveLabelBg(m.labelBg),
    size: (m.labelSize ?? DEFAULT_LABEL_SIZE) * scale,
    textColor: m.labelColor,
    bgOpacity: m.labelBgOpacity,
    comment: m.labelComment,
    commentPos: m.labelCommentPos,
  };
}

/** The text-styling fields shared by Text and Callout markups. */
interface TextBoxFields {
  x: number;
  y: number;
  width: number;
  height: number;
  content: string;
  fontFamily: string;
  fontSize: number;
  textColor: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: "left" | "center" | "right";
  lineHeight: number;
  /** See TextMarkup.vAlign — absent means top, the PDF default. */
  vAlign?: "top" | "middle";
  /** See TextMarkup.spans — absent means one run at the box style. */
  spans?: TextSpan[];
}

/**
 * How far below a line's `textBaseline = "top"` origin the BASELINE sits, in
 * ems — the fallback when the canvas will not say.
 *
 * ⚠⚠ **NOT MEASURED FROM A FIXTURE, and said plainly rather than implied.** It
 * is the Helvetica/Arial `hhea` ascender, which is what browsers place at the
 * `"top"` origin. `ctx.measureText().fontBoundingBoxAscent` is asked FIRST and
 * this is only reached when it is absent or non-finite.
 *
 * ⚠ **It is unreachable on a line with one font size**, which is every line of
 * every text markup written before `scene/textSpan.ts` existed: the offset it
 * scales is `(lineSize − runSize)`, and that is zero. It can only move a
 * MIXED-SIZE line — text that could not previously be authored — so no existing
 * document's rendering depends on the number being right.
 */
const TOP_ASCENT_EM = 0.905;

/** Draw wrapped, aligned, per-run styled glyphs inside a canonical box.
 *  Shared by the Text and Callout cases; the caller draws any box fill/border.
 *
 *  ⚠⚠ **The wrap and the run slicing are `scene/textSpan.ts`'s, the SAME ones
 *  `export/textLayout.ts` hands pdf-lib metrics.** That sharing is the whole
 *  reason the canvas and the bake agree about where a line breaks, and it is why
 *  `wrapText` was not left behind here when spans arrived — two wrappers is how
 *  the screen and the file come to disagree about a paragraph. */
function drawTextGlyphs(
  ctx: CanvasRenderingContext2D,
  m: TextBoxFields,
  vp: ViewportState,
  pageHeight: number,
): void {
  const p0 = pdfToScreen(vp, pageHeight, m.x, m.y);
  const p1 = pdfToScreen(vp, pageHeight, m.x + m.width, m.y + m.height);
  const left = Math.min(p0.x, p1.x);
  const top = Math.min(p0.y, p1.y);
  const w = Math.abs(p1.x - p0.x);
  ctx.setLineDash([]);
  ctx.textBaseline = "top";
  ctx.globalAlpha = 1;
  /**
   * ⚠⚠ **This was a second copy of `TEXT_PAD`, written as the literal `2`.** It
   * was latent while both said 2; the moment Revu's measured 4 was adopted it
   * would have become the flag-caption defect exactly — the screen inset at 2
   * and the file at 4, on every text box.
   *
   * ⚠ The import closes a CYCLE: `textLayout.ts` used to import `wrapText` from
   * this file. It no longer does — both now take their wrapper from
   * `scene/textSpan.ts`, which imports neither — so the cycle the previous note
   * described is gone.
   */
  const pad = TEXT_PAD * vp.scale;
  const maxW = Math.max(1, w - pad * 2);
  /** A run's canvas font string, in SCREEN px. */
  const fontOf = (st: ResolvedTextStyle) =>
    `${st.italic ? "italic " : ""}${st.bold ? "bold " : ""}${st.fontSize * vp.scale}px ${cssFontFamily(st.fontFamily)}`;
  const measure = (s: string, st: ResolvedTextStyle): number => {
    ctx.font = fontOf(st);
    return ctx.measureText(s).width;
  };
  /** Where the baseline sits below the `"top"` origin, in screen px. */
  const ascentOf = (st: ResolvedTextStyle): number => {
    ctx.font = fontOf(st);
    const a = ctx.measureText("M").fontBoundingBoxAscent;
    return Number.isFinite(a) && a > 0 ? a : st.fontSize * vp.scale * TOP_ASCENT_EM;
  };
  const lines = wrapSpans(resolvedRunsOf(m), measure, maxW);
  const h = Math.abs(p1.y - p0.y);
  // ⚠ Per line, so a line carrying a larger run is taller. With no size
  // overrides every entry is `fontPx * lineHeight` and the total is
  // `lines.length * lh` — the single-style arithmetic this replaced.
  const heights = lines.map((l) => lineFontSize(l, m.fontSize) * vp.scale * m.lineHeight);
  const total = heights.reduce((a, b) => a + b, 0);
  // "middle" centres the whole block in the box — see TextMarkup.vAlign.
  let rowTop = m.vAlign === "middle" ? top + Math.max(pad, (h - total) / 2) : top + pad;
  lines.forEach((line, i) => {
    const ty = rowTop;
    rowTop += heights[i];
    if (!line.runs.length) return;
    const lineW = measureRuns(line.runs, measure);
    let tx = left + pad;
    if (m.align === "center") tx = left + (w - lineW) / 2;
    else if (m.align === "right") tx = left + w - pad - lineW;
    // ⚠ Runs on one line share a BASELINE, not a top edge. `lineAscent` is the
    // tallest run's, and every shorter run drops by the difference — which is
    // exactly ZERO on a uniform line, so nothing that could be drawn before
    // moves by a pixel.
    let lineAscent = 0;
    for (const r of line.runs) lineAscent = Math.max(lineAscent, ascentOf(r.style));
    for (const r of line.runs) {
      const st = r.style;
      const fontPx = st.fontSize * vp.scale;
      ctx.font = fontOf(st);
      ctx.fillStyle = st.textColor;
      const runW = ctx.measureText(r.text).width;
      const ry = ty + (lineAscent - ascentOf(st));
      ctx.fillText(r.text, tx, ry);
      if (r.text && (st.underline || st.strike)) {
        ctx.strokeStyle = st.textColor;
        ctx.lineWidth = Math.max(1, fontPx * 0.06);
        // The canvas underlines at the line's baseline, across the drawn width;
        // a strike crosses the middle of the x-height.
        for (const dy of [st.underline ? fontPx : null, st.strike ? fontPx * 0.62 : null]) {
          if (dy === null) continue;
          ctx.beginPath();
          ctx.moveTo(tx, ry + dy);
          ctx.lineTo(tx + runW, ry + dy);
          ctx.stroke();
        }
      }
      tx += runW;
    }
  });
}

/** Extra rendering options — recomputed measurement label / count ordinal. */
/** A legend's paper: white, or near-black on Dark Sheets so it reads as part of the inverted sheet. */
const invertedOrWhite = (opts?: DrawMarkupOpts): string => (opts?.invert ? "#121212" : "#ffffff");

export interface DrawMarkupOpts {
  /** §141 — a placed legend's rows, computed live by the caller (`resolveLegend`). */
  legend?: Legend;
  /** Resolves a markup by id, so an ATTACHED callout leader can derive its tip
   *  from the target's live bounds instead of a stored point that goes stale
   *  the moment the target moves. Absent ⇒ the stored tip is used. */
  resolveMarkup?: (id: string) => Markup | undefined;
  /** Formatted dimension label for a measurement markup (drawn on the geometry). */
  measureLabel?: string;
  /** Per-segment length labels for a Multi-Length / Perimeter markup (segment
   *  order); present only when the markup shows segment labels. */
  segmentLabels?: string[];
  /** 1-based ordinal shown inside a count marker (per its subject group). */
  countIndex?: number;
  /** Skip the markup's own text glyphs (Text/Callout) — used while its inline
   *  editor is open so the text doesn't draw under the transparent editor. */
  hideText?: boolean;
  /** Dark Sheets (invert) is on: smart-invert this markup's CONTENT colors
   *  (stroke / fill / text) so near-black ink stays legible on the inverted
   *  raster. View-only — selection chrome and the export path never set this. */
  invert?: boolean;
  /** Draw content strokes at hairline width, ignoring `strokeWidth` (View ▸
   *  Disable Line Weights). Chrome is unaffected — selection outlines and grips
   *  draw in their own functions and never route through here. */
  hairline?: boolean;
  /** Force a note's "has content" ruling on (used by the tool ghost, which draws
   *  before any text has been typed). */
  noteHasText?: boolean;
  /**
   * Which half of a highlight to draw, for the screen's two-layer split.
   *
   * ⚠⚠ **A highlight's WASH cannot be drawn on the same canvas as everything
   * else.** It is painted with `globalCompositeOperation = "multiply"` so the
   * page reads through it like a marker — but on the screen's markup layer the
   * destination is TRANSPARENT, and multiply against nothing degenerates to
   * source-over. The wash came out flatly opaque and a highlight hid the words
   * it highlighted. `CanvasStack`'s `wash` layer carries a CSS
   * `mix-blend-mode: multiply` so it composites against the PAGE instead.
   *
   * ⚠ Absent means DRAW BOTH, and that is what the flatten bake uses: there the
   * destination already holds the page, so `multiply` works as written and the
   * split would be pointless. Only the screen passes this.
   */
  pass?: "wash" | "ink";
}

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
/**
 * Draw a custom line style's strokes and marks (§725), in the markup's stroke colour.
 * ⚠ Hairline mode pins every stroke to one CSS pixel, as it does for an ordinary outline.
 */
function paintStyledLine(
  ctx: CanvasRenderingContext2D,
  g: StyledLine,
  m: Markup,
  vp: ViewportState,
  pageHeight: number,
  opts?: DrawMarkupOpts,
): void {
  const S = (x: number, y: number) => pdfToScreen(vp, pageHeight, x, y);
  ctx.save();
  if (m.blend === "multiply" && opts?.pass !== "ink") ctx.globalCompositeOperation = "multiply";
  ctx.globalAlpha = m.strokeOpacity;
  ctx.strokeStyle = m.strokeColor;
  ctx.fillStyle = m.strokeColor;
  ctx.lineJoin = "round";
  for (const s of g.strokes) {
    if (s.points.length < 2) continue;
    ctx.lineWidth = opts?.hairline ? 1 : Math.max(0.5, s.width * vp.scale);
    ctx.setLineDash(s.dash.map((v) => v * vp.scale));
    ctx.beginPath();
    const p0 = S(s.points[0].x, s.points[0].y);
    ctx.moveTo(p0.x, p0.y);
    for (const p of s.points.slice(1)) {
      const q = S(p.x, p.y);
      ctx.lineTo(q.x, q.y);
    }
    if (s.closed) ctx.closePath();
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.lineWidth = opts?.hairline ? 1 : Math.max(0.5, m.strokeWidth * vp.scale);
  for (const mk of g.marks) {
    if (mk.kind === "vector") {
      if (mk.points.length < 2) continue;
      ctx.beginPath();
      const p0 = S(mk.points[0].x, mk.points[0].y);
      ctx.moveTo(p0.x, p0.y);
      for (const p of mk.points.slice(1)) {
        const q = S(p.x, p.y);
        ctx.lineTo(q.x, q.y);
      }
      if (mk.closed) ctx.closePath();
      ctx.stroke();
    } else {
      const c = S(mk.x, mk.y);
      ctx.save();
      ctx.translate(c.x, c.y);
      // Page space is y-up and the canvas y-down, so a CCW page angle is a CW canvas turn.
      ctx.rotate(-mk.angle);
      ctx.font = `${Math.max(1, mk.size * vp.scale)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(mk.text, 0, 0);
      ctx.restore();
    }
  }
  ctx.restore();
}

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
  if ((m as { customLine?: unknown }).customLine !== undefined) {
    const styled = opts?.pass === "wash" ? null : styledOutline(m);
    if (styled) {
      if (STYLABLE_CLOSED.has(m.type)) drawMarkup(ctx, { ...m, noStroke: true, customLine: undefined } as Markup, vp, pageHeight, opts);
      paintStyledLine(ctx, styled, m, vp, pageHeight, opts);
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
        ctx.globalAlpha = 1;
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = "#888";
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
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
      ctx.beginPath();
      // Rotation is applied by the outer transform (markupRotation = angle), so
      // the ellipse itself is drawn axis-aligned here.
      ctx.ellipse(c.x, c.y, Math.abs(m.rx) * vp.scale, Math.abs(m.ry) * vp.scale, 0, 0, Math.PI * 2);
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
          paintHatch(ctx, m, { x: c.x - rx, y: c.y - ry, w: rx * 2, h: ry * 2 }, vp.scale, vp, pageHeight);
        }
      }
      if (!m.noStroke) {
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
      ctx.globalAlpha = m.strokeOpacity;
      ctx.strokeStyle = m.strokeColor;
      ctx.fillStyle = m.strokeColor;
      const toScreen = (p: { x: number; y: number }) => pdfToScreen(vp, pageHeight, p.x, p.y);
      // Main shaft: tail → bends → head.
      drawArrowShaftHead(
        ctx,
        [{ x: m.x1, y: m.y1 }, ...(m.waypoints ?? []), { x: m.x2, y: m.y2 }].map(toScreen),
        style,
        head,
      );
      // Extra branches: each from its origin (a break point, or the tail) with
      // its own arrowhead.
      (m.branches ?? []).forEach((br, bi) => {
        if (br.length === 0) return;
        applyLineDash(ctx, m, vp.scale);
        drawArrowShaftHead(ctx, arrowBranchChain(m, bi).map(toScreen), style, head);
      });
      break;
    }
    case "length": {
      const a = pdfToScreen(vp, pageHeight, m.x1, m.y1);
      const b = pdfToScreen(vp, pageHeight, m.x2, m.y2);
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
      } else {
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
      ctx.beginPath();
      let sx = 0;
      let sy = 0;
      m.points.forEach((pt, i) => {
        const s = pdfToScreen(vp, pageHeight, pt.x, pt.y);
        sx += s.x;
        sy += s.y;
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      if (m.closed && m.points.length > 2) ctx.closePath();
      ctx.stroke();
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
      ctx.beginPath();
      sp.forEach((s, i) => {
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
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
          paintHatch(ctx, m, { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }, vp.scale, vp, pageHeight);
        }
      }
      if (!m.noStroke) {
        ctx.globalAlpha = m.strokeOpacity;
        ctx.strokeStyle = m.strokeColor;
        if (m.lineStyle === "cloud") drawCloud(ctx, sp, true, cloudScreenRadius(vp.scale, m.dashScale));
        else ctx.stroke();
      }
      break;
    }
    case "area": {
      if (m.points.length < 2) break;
      ctx.beginPath();
      let sx = 0;
      let sy = 0;
      m.points.forEach((pt, i) => {
        const s = pdfToScreen(vp, pageHeight, pt.x, pt.y);
        sx += s.x;
        sy += s.y;
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      // §645/§647 voids, as extra subpaths so an even-odd fill punches them out.
      //
      // ⚠ Only the VALID ones — the same set `netArea` subtracts. Drawing a
      // cutout the maths refused would show a hole in a shape whose number does
      // not have one, and the picture disagreeing with the value is worse than
      // either being wrong on its own.
      const holes = m.cutouts?.length ? validCutouts(m.points, m.cutouts) : [];
      for (const ring of holes) {
        ring.forEach((pt, i) => {
          const s = pdfToScreen(vp, pageHeight, pt.x, pt.y);
          if (i === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        ctx.closePath();
      }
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
      {
        /* ⚠ The area case builds its path inline and keeps no point array, so
           the bounds are re-derived here rather than borrowed from a variable
           the polygon case happens to have. */
        const pts = m.points.map((pt) => pdfToScreen(vp, pageHeight, pt.x, pt.y));
        const axs = pts.map((q) => q.x);
        const ays = pts.map((q) => q.y);
        const ax = Math.min(...axs);
        const ay = Math.min(...ays);
        paintHatch(ctx, m, { x: ax, y: ay, w: Math.max(...axs) - ax, h: Math.max(...ays) - ay }, vp.scale, vp, pageHeight);
      }
      if (!m.noStroke) {
        ctx.globalAlpha = m.strokeOpacity;
        ctx.strokeStyle = m.strokeColor;
        // Strokes every subpath, so a void's edge is drawn — it is a real edge.
        ctx.stroke();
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
      } else {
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

/** Draw a dashed selection box around a markup's bounds. */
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

/** Draw resize/vertex handles for a (single) selected markup. */
/**
 * The eight resize grips of a GROUP's bounding box.
 *
 * A grouped stamp is several markups, so it has no single markup to hang grips
 * off — the box is the union of its parts. Drawn in the same style as a markup's
 * own grips so a group reads as one object you can grab, which is how Revu
 * behaves and what makes a stamp feel like a stamp rather than a pile of shapes.
 */
/**
 * One count marker's glyph. Stroked, centred on (cx, cy), sized to fit a circle
 * of radius r so every style occupies the same footprint — a takeoff switched
 * from dots to checkmarks must not appear to move.
 */
function drawCountGlyph(
  ctx: CanvasRenderingContext2D,
  style: Exclude<CountStyle, "dot">,
  cx: number,
  cy: number,
  r: number,
  color: string,
  width: number,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // ⚠ The shapes live in `countGlyph.ts` because the BAKE draws them too — it
  // used to draw a plain disc for every style. See that module's header.
  for (const sp of countGlyphSubpaths(style, r)) {
    ctx.beginPath();
    sp.points.forEach((p, i) => (i === 0 ? ctx.moveTo(cx + p.x, cy + p.y) : ctx.lineTo(cx + p.x, cy + p.y)));
    if (sp.closed) ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();
}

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
    if (g.kind === "rotate" || g.arc) {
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
