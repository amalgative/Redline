import { cssFontFamily } from "../fonts/cssFamily";
import { hatchCell, paintHatchCell } from "../scene/hatch";
import { customHatchOf, customHatchSegments, finestSpacing } from "../palettes/hatchSets";
import type { StyledLine } from "../palettes/lineStylePath";
import type { Legend } from "../measure/legend";
import type { CountStyle, Markup } from "../scene/markup";
import { cloudPolyline, cloudRadius } from "./cloud";
import { effectiveDash } from "./dash";
import { countGlyphSubpaths } from "./countGlyph";
import {
  DEFAULT_LABEL_SIZE,
  labelChipWidth as chipWidth,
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
import { contrastText } from "./smartInvert";

/** Extra rendering options — recomputed measurement label / count ordinal. */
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
 * ⚠⚠ **The five arrays used to be written out here AND in `pdfAnnots`.** One
 * definition now — `render/dash.ts` — because that duplication is the shape that
 * produced the arrowhead floors, the cloud radius, the flag caption and
 * `TEXT_PAD`, four of which paid out in the three days before this.
 *
 * ⚠ Takes the MARKUP, not a style name, because a foreign dash is carried on
 * `dashArray` and only the markup knows about it.
 */
export function applyLineDash(
  ctx: CanvasRenderingContext2D,
  m: Pick<Markup, "lineStyle" | "dashScale" | "dashArray">,
  scale: number,
): void {
  const d = effectiveDash(m);
  ctx.setLineDash(d ? d.map((n) => n * scale) : []);
}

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
export function paintHatch(
  ctx: CanvasRenderingContext2D,
  m: Markup,
  bounds: { x: number; y: number; w: number; h: number },
  scale: number,
  vp: ViewportState,
  pageHeight: number,
): boolean {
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
    if (!(finestSpacing(custom) * k * scale >= 2)) return false;
    const a = screenToPdf(vp, pageHeight, bounds.x, bounds.y);
    const b = screenToPdf(vp, pageHeight, bounds.x + bounds.w, bounds.y + bounds.h);
    const segs = customHatchSegments(custom, { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) }, k);
    if (!segs) return false; // ⚠ all or nothing — see customHatchSegments
    ctx.save();
    ctx.clip("evenodd");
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
    return true;
  }
  const hatch = (m as { hatch?: string }).hatch;
  const fillColor = (m as { fillColor?: string | null }).fillColor;
  if (!hatch || !fillColor) return false;
  const cell = hatchCell((m as { hatchScale?: number }).hatchScale) * scale;
  // ⚠ A sub-pixel cell would loop hundreds of thousands of times for one shape
  // at low zoom, and is not legible anyway — dropped rather than drawn as mush.
  if (!Number.isFinite(cell) || cell < 2) return false;
  ctx.save();
  ctx.clip("evenodd");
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
  return true;
}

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
export function cloudScreenRadius(scale: number, dashScale: number | undefined): number {
  return Math.max(4, cloudRadius(dashScale) * scale);
}

/**
 * Stroke a revision cloud through `cloudPolyline` (shared with the PDF
 * exporter, so a saved file matches the canvas). `pts` are screen points;
 * `closed` appends the closing edge. Caller sets strokeStyle/lineWidth/alpha.
 */
export function drawCloud(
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
export function drawEndTick(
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
export function drawArrowShaftHead(
  ctx: CanvasRenderingContext2D,
  chain: { x: number; y: number }[],
  style: "arrow" | "open" | "dot" | "bar" | "none",
  head: number,
  headOnly = false,
): void {
  if (chain.length < 2) return;
  const b = chain[chain.length - 1];
  const prev = chain[chain.length - 2];
  const angle = Math.atan2(b.y - prev.y, b.x - prev.x);
  const shortEnd = style === "arrow" || style === "open";
  if (!headOnly) {
    ctx.beginPath();
    ctx.moveTo(chain[0].x, chain[0].y);
    for (let i = 1; i < chain.length - 1; i++) ctx.lineTo(chain[i].x, chain[i].y);
    ctx.lineTo(
      shortEnd ? b.x - Math.cos(angle) * head * 0.8 : b.x,
      shortEnd ? b.y - Math.sin(angle) * head * 0.8 : b.y,
    );
    ctx.stroke();
  }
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
export function labelChipWidth(ctx: CanvasRenderingContext2D, lines: string[], size: number): number {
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
export function drawMeasureLabel(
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
export function baseLabelOpts(m: Markup, scale: number): Pick<MeasureLabelStyle, "bg" | "size" | "textColor" | "bgOpacity" | "comment" | "commentPos"> {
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
export function drawTextGlyphs(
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

/**
 * Draw a custom line style's strokes and marks (§725), in the markup's stroke colour.
 * ⚠ Hairline mode pins every stroke to one CSS pixel, as it does for an ordinary outline.
 */
export function paintStyledLine(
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

/**
 * One count marker's glyph. Stroked, centred on (cx, cy), sized to fit a circle
 * of radius r so every style occupies the same footprint — a takeoff switched
 * from dots to checkmarks must not appear to move.
 */
export function drawCountGlyph(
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
