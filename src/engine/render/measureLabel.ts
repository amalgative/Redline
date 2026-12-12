/**
 * The pure geometry of a measurement's dimension-label chip.
 *
 * ⚠⚠ **Shared between the canvas and the bake on purpose — this module exists
 * because a second copy is how the two drift.** `HANDOFF.md` item 10 states the
 * rule in as many words: the canvas-vs-bake audit found four defects that were
 * all one path keeping its own copy of something the other already had
 * (`arrowHead` never read, `lineStyle` never reaching an arrow shaft, rotation
 * dropped by four cases). `cloudPolyline` is the precedent — one geometry, two
 * renderers — and this follows it.
 *
 * What lives here is everything that does NOT touch a drawing API: which lines
 * the chip holds, how wide and tall it is, where it sits relative to its anchor,
 * and how far the text rows are from its centre. Filling a rectangle and drawing
 * glyphs stays with each caller, because a `CanvasRenderingContext2D` and a
 * pdf-lib `PDFPage` have nothing in common.
 *
 * ⚠ **The one axis difference is a parameter, not a fork.** The canvas works in
 * screen space (Y grows DOWN) and the bake in canonical PDF space (Y grows UP),
 * so every "above/below" decision needs to know which it is in. `yDown` carries
 * that and nothing else does — see `layoutMeasureLabel`.
 */

/** A point in whichever 2-D space the caller is working in. */
export interface LabelPoint {
  x: number;
  y: number;
}

/** Chip styling read off a markup — see `MarkupRenderer.baseLabelOpts`. */
export interface MeasureLabelStyle {
  /** Chip/highlight colour; null = no chip (draw text only). */
  bg: string | null;
  size?: number;
  /** Text colour; default auto-contrasts on the chip (or the chip colour when
   *  there is no chip). */
  textColor?: string;
  /** Chip opacity (0..1); default 1. */
  bgOpacity?: number;
  /** Extra note shown around the value. */
  comment?: string;
  commentPos?: "before" | "after" | "above" | "below";
  /** Unit perpendicular for above/below placement, in the caller's own space. */
  perp?: LabelPoint;
  /** Placement vs. the anchor point: above / on / below the line. */
  pos?: "above" | "on" | "below";
  /** Rotate the chip by this angle (radians, the caller's own sense) so it runs
   *  parallel to the line; auto-flipped so text never renders upside-down. */
  rotate?: number;
}

/** The chip size when a markup carries no `labelSize`. */
/**
 * Default measurement-label font size, in canonical points.
 *
 * ⚠⚠ **MEASURED from Revu, 2026-08-05.** All six dimension annotations in
 * `BB_test.pdf` bake their label as `/Helv 12 Tf` in PDF user space —
 * every type, every stroke width, no exceptions. It was 11, which was ours.
 */
export const DEFAULT_LABEL_SIZE = 12;

/**
 * The chip colour behind a measurement label, or `null` for no chip.
 *
 * ⚠⚠ **The default is NO CHIP, measured from Revu**, and it used to be the
 * markup's stroke colour. None of the fixture's six dimension appearance
 * streams contains a single filled rectangle — Revu draws the label as bare
 * text in the markup's colour and gets its legibility from breaking the
 * dimension line behind it instead, which is what `labelGap` already does here.
 *
 * ⚠ **This changes how every existing measurement label looks** — the coloured
 * chip goes away unless the markup asks for one. `labelBg` keeps all three of
 * its states and the `/Amed*` encoding is untouched; only what ABSENT resolves
 * to has moved. One line to revert if the chip is wanted back as the default.
 *
 * ⚠ Shared by the canvas and the bake, because they had the same default
 * written out twice — which is how the two paths drift.
 */
export const DEFAULT_LABEL_BG: string | null = null;

/** Resolve a markup's chip colour: absent → the default, `null` → no chip. */
export function resolveLabelBg(labelBg: string | null | undefined): string | null {
  return labelBg === undefined ? DEFAULT_LABEL_BG : labelBg;
}

/** The display lines of a measurement label (value + optional note). before/after
 *  put the note inline with the value; above/below stack it on its own line. */
export function labelLines(value: string, comment: string | undefined, commentPos?: string): string[] {
  const c = comment?.trim() ? comment.trim() : "";
  if (!c) return [value];
  if (commentPos === "before") return [`${c} ${value}`];
  if (commentPos === "above") return [c, value];
  if (commentPos === "below") return [value, c];
  return [`${value} ${c}`]; // after (default)
}

/** Horizontal padding inside the chip, either side of the widest line. */
export function labelPadX(size: number): number {
  return size * 0.36;
}

/**
 * Distance between the centres of two stacked lines.
 *
 * ⚠⚠ **Proportional, and it used to be `size + 3`.** Every constant in this file
 * is in *whatever unit the caller works in* — the flatten passes POINTS, the
 * canvas passes SCREEN PIXELS — so a fixed `+ 3` means two different distances
 * on the two paths, and on the canvas it does not move when the zoom does.
 * `labelPadX` above already had this right at `size × 0.36`; these three did not.
 *
 * ⚠ The ratio reproduces the old formula at the sizes that matter — `11 × 1.27
 * = 13.97` against `11 + 3 = 14`, `12 × 1.27 = 15.24` against `15`.
 *
 * ⚠⚠ **NOT rounded, and the previous commit's `Math.round` was wrong.** Rounding
 * snaps to whole DEVICE PIXELS, which is meaningless in the point space the
 * flatten works in — and it breaks exact scaling: `round(12 × 0.36) = 4` but
 * `round(24 × 0.36) = 9`, so doubling the zoom did not double the padding.
 * Sub-pixel values are correct here; the caller rasterises.
 */
export function labelLineHeight(size: number): number {
  return size * 1.27;
}

/**
 * Vertical padding inside the chip, above and below the text block.
 *
 * ⚠ Was a bare `+ 4` inside the layout. Same ratio as {@link labelPadX} and the
 * same reason; `round(11 × 0.36) = 4` keeps the default identical.
 */
export function labelPadY(size: number): number {
  return size * 0.36;
}

/**
 * Gap between the chip and the line it sits above or below.
 *
 * ⚠ Was a bare `+ 3`. `round(11 × 0.27) = 3` keeps the default identical.
 */
export function labelGapY(size: number): number {
  return size * 0.27;
}

/** Width of the chip for the given lines — the measure a dimension line's gap
 *  is cut to, so the break fits the chip exactly. */
export function labelChipWidth(
  lines: string[],
  size: number,
  measure: (text: string, size: number) => number,
): number {
  return Math.max(...lines.map((l) => measure(l, size))) + labelPadX(size) * 2;
}

/** Everything a renderer needs to put the chip on a page or a canvas. */
export interface MeasureLabelBox {
  lines: string[];
  size: number;
  /** Chip extent. The chip is centred on the draw origin (see `cx`/`angle`). */
  w: number;
  h: number;
  /**
   * Where the chip's centre goes, in the caller's space.
   *
   * ⚠ When `angle` is non-zero these are the ROTATION PIVOT and the chip is
   * drawn at the local origin instead — translate here, rotate, then draw at
   * (0, 0). That is what the canvas has always done; the bake pre-rotates its
   * points about the same pivot to the same effect.
   */
  cx: number;
  cy: number;
  /** Rotation about (cx, cy), already flipped so the text stays upright. */
  angle: number;
  /** Each line's CENTRE offset from the chip centre, along the caller's own +Y.
   *  A caller that draws from a baseline converts; the canvas draws from the
   *  middle and uses these directly. */
  rowOffsets: number[];
}

/**
 * Lay out one measurement label.
 *
 * `measure` returns the width of a string at a size in the caller's units —
 * `ctx.measureText` on the canvas, `font.widthOfTextAtSize` in the bake.
 *
 * ⚠ **`yDown` is not cosmetic.** With it wrong the chip lands on the opposite
 * side of the dimension line and the note stacks under the value instead of over
 * it — a label that looks plausible and describes the wrong side of the mark.
 */
export function layoutMeasureLabel(
  anchor: LabelPoint,
  value: string,
  opts: MeasureLabelStyle,
  measure: (text: string, size: number) => number,
  yDown: boolean,
): MeasureLabelBox {
  const size = opts.size ?? DEFAULT_LABEL_SIZE;
  const lines = labelLines(value, opts.comment, opts.commentPos);
  const lineH = labelLineHeight(size);
  const w = labelChipWidth(lines, size, measure);
  const h = lineH * lines.length + labelPadY(size);

  // Offset above/below the anchor along the perpendicular (chip clears the line).
  let cx = anchor.x;
  let cy = anchor.y;
  if (opts.pos && opts.pos !== "on" && opts.perp) {
    const d = (h / 2 + labelGapY(size)) * (opts.pos === "above" ? -1 : 1);
    // ⚠ ±perp are the same line; pick the representative that points DOWN the
    // page, so "above" is consistently the negative direction along it. Which of
    // the two that is depends entirely on which way Y grows.
    const pointsDown = yDown ? opts.perp.y >= 0 : opts.perp.y <= 0;
    const py = pointsDown ? opts.perp : { x: -opts.perp.x, y: -opts.perp.y };
    cx += py.x * d;
    cy += py.y * d;
  }

  // Keep the text upright: a chip parallel to a line running right-to-left would
  // otherwise render its value mirrored.
  let angle = opts.rotate ?? 0;
  if (angle > Math.PI / 2) angle -= Math.PI;
  else if (angle < -Math.PI / 2) angle += Math.PI;

  const half = (lineH * (lines.length - 1)) / 2;
  const rowOffsets = lines.map((_, i) => {
    // Distance BELOW the chip centre, first line highest.
    const below = -half + i * lineH;
    // ⚠ The 0.5 is a canvas half-pixel nudge for crisp glyph rows and is kept
    // only there; adding it to a PDF would be a sub-point shift with no reason.
    return yDown ? below + 0.5 : -below;
  });

  return { lines, size, w, h, cx, cy, angle, rowOffsets };
}
