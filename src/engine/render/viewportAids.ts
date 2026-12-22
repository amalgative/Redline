/**
 * View-only viewport aids drawn on the interaction layer (screen-px space):
 * Rulers, Crosshair, and the screen-dim veil. All are pure canvas painters — the
 * caller (Viewport) supplies already-resolved screen geometry + theme colors and
 * decides when to repaint (pan / zoom / pointer-move / toggle). Nothing here
 * touches the document model, so these overlays never affect markups or export.
 */

/** Ruler band thickness, in CSS px (top band height == left band width). */
export const RULER_SIZE = 20;

/** Theme colors pulled from the app's CSS custom properties (so the aids track
 *  light/dark). */
export interface AidTheme {
  /** Ruler band fill. */
  panel: string;
  /** Corner box fill (where the two bands meet). */
  elev: string;
  /** Band edges + tick marks. */
  border: string;
  /** Tick labels + unit caption. */
  text: string;
  /** Cursor position marker on the rulers + the crosshair lines. */
  accent: string;
}

export interface RulerModel {
  /** Viewport (canvas) CSS size. */
  width: number;
  height: number;
  /** Screen x/y of the ruler origin (the page's top-left screen corner). */
  originX: number;
  originY: number;
  /** Display units per screen px along the horizontal / vertical screen axis
   *  (already rotation- and calibration-adjusted). */
  unitsPerPxH: number;
  unitsPerPxV: number;
  /** Short unit caption shown in the corner box, e.g. `ft`, `mm`, `pt`. */
  unitLabel: string;
  theme: AidTheme;
  /** Cursor position (canvas px) for the ruler position markers, or null. */
  cursor: { x: number; y: number } | null;
}

/** A "nice" round number ≥ the given raw value (1 / 2 / 5 × 10ⁿ). */
function niceNumber(x: number): number {
  if (!(x > 0) || !isFinite(x)) return 1;
  const exp = Math.floor(Math.log10(x));
  const base = Math.pow(10, exp);
  const f = x / base;
  const nf = f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10;
  return nf * base;
}

/** Format a tick value, trimming a negative zero. */
function fmtTick(v: number, decimals: number): string {
  const n = Math.abs(v) < 1e-9 ? 0 : v;
  return n.toFixed(decimals);
}

function drawRulerAxis(ctx: CanvasRenderingContext2D, m: RulerModel, axis: "h" | "v"): void {
  const isH = axis === "h";
  const upp = isH ? m.unitsPerPxH : m.unitsPerPxV;
  const origin = isH ? m.originX : m.originY;
  const end = isH ? m.width : m.height;
  if (!(upp > 0) || !isFinite(upp)) return;
  const step = niceNumber(72 * upp); // aim for ~72px between labelled ticks
  const minor = step / 5;
  const valAt = (px: number) => (px - origin) * upp;
  const posAt = (v: number) => origin + v / upp;
  const vStart = valAt(RULER_SIZE);
  const vEnd = valAt(end);
  const decimals = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));

  ctx.font = "9px system-ui, -apple-system, sans-serif";
  ctx.lineWidth = 1;

  // Minor ticks (short, faint).
  ctx.strokeStyle = m.theme.border;
  ctx.globalAlpha = 0.6;
  ctx.beginPath();
  for (let v = Math.ceil(vStart / minor) * minor; v <= vEnd + 1e-6; v += minor) {
    if (Math.abs(v / step - Math.round(v / step)) < 1e-6) continue; // majors below
    const p = Math.round(posAt(v)) + 0.5;
    if (p < RULER_SIZE) continue;
    if (isH) {
      ctx.moveTo(p, RULER_SIZE);
      ctx.lineTo(p, RULER_SIZE - 4);
    } else {
      ctx.moveTo(RULER_SIZE, p);
      ctx.lineTo(RULER_SIZE - 4, p);
    }
  }
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Major ticks + labels.
  ctx.strokeStyle = m.theme.border;
  ctx.fillStyle = m.theme.text;
  ctx.beginPath();
  const labels: { p: number; text: string }[] = [];
  for (let v = Math.ceil(vStart / step) * step; v <= vEnd + 1e-6; v += step) {
    const p = Math.round(posAt(v)) + 0.5;
    if (p < RULER_SIZE) continue;
    if (isH) {
      ctx.moveTo(p, RULER_SIZE);
      ctx.lineTo(p, RULER_SIZE - 8);
    } else {
      ctx.moveTo(RULER_SIZE, p);
      ctx.lineTo(RULER_SIZE - 8, p);
    }
    labels.push({ p, text: fmtTick(v, decimals) });
  }
  ctx.stroke();

  for (const { p, text } of labels) {
    if (isH) {
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(text, p + 2, 2);
    } else {
      ctx.save();
      ctx.translate(2, p - 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(text, 0, 0);
      ctx.restore();
    }
  }
}

/** Draw horizontal + vertical rulers along the top / left edges. */
export function drawRulers(ctx: CanvasRenderingContext2D, m: RulerModel): void {
  const { width, height, theme } = m;
  ctx.save();
  ctx.setLineDash([]);

  // Bands.
  ctx.fillStyle = theme.panel;
  ctx.fillRect(0, 0, width, RULER_SIZE);
  ctx.fillRect(0, 0, RULER_SIZE, height);

  // Inner edges.
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, RULER_SIZE + 0.5);
  ctx.lineTo(width, RULER_SIZE + 0.5);
  ctx.moveTo(RULER_SIZE + 0.5, 0);
  ctx.lineTo(RULER_SIZE + 0.5, height);
  ctx.stroke();

  drawRulerAxis(ctx, m, "h");
  drawRulerAxis(ctx, m, "v");

  // Corner box with the unit caption (drawn last so ticks don't bleed under it).
  ctx.fillStyle = theme.elev;
  ctx.fillRect(0, 0, RULER_SIZE, RULER_SIZE);
  ctx.fillStyle = theme.text;
  ctx.font = "9px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(m.unitLabel, RULER_SIZE / 2, RULER_SIZE / 2 + 0.5);

  // Cursor position markers.
  if (m.cursor) {
    ctx.fillStyle = theme.accent;
    if (m.cursor.x >= RULER_SIZE) ctx.fillRect(Math.round(m.cursor.x), 0, 1, RULER_SIZE);
    if (m.cursor.y >= RULER_SIZE) ctx.fillRect(0, Math.round(m.cursor.y), RULER_SIZE, 1);
  }
  ctx.restore();
}

/** Full-width/height crosshair guide lines through (x, y). */
export function drawCrosshair(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  color: string,
): void {
  ctx.save();
  ctx.setLineDash([]);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.75;
  const px = Math.round(x) + 0.5;
  const py = Math.round(y) + 0.5;
  ctx.beginPath();
  ctx.moveTo(0, py);
  ctx.lineTo(width, py);
  ctx.moveTo(px, 0);
  ctx.lineTo(px, height);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw the snap grid over the sheet, clipped to the page so it reads as being
 * ON the drawing rather than floating over the whole viewport.
 *
 * `originX/Y` are the page's top-left in screen px and `stepPx` the grid pitch
 * already scaled by zoom. Lines thin out automatically: below ~4 px apart a
 * full lattice is visual noise, so the grid is skipped entirely, and every
 * fifth line is drawn stronger to keep it countable.
 */
export function drawGrid(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; w: number; h: number },
  stepPx: number,
  color: string,
): void {
  if (!(stepPx > 4)) return; // denser than this is noise, not a guide
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = color;

  const line = (x1: number, y1: number, x2: number, y2: number) => {
    ctx.beginPath();
    // +0.5 keeps a 1px line on a device-pixel boundary instead of blurring it.
    ctx.moveTo(Math.round(x1) + 0.5, Math.round(y1) + 0.5);
    ctx.lineTo(Math.round(x2) + 0.5, Math.round(y2) + 0.5);
    ctx.stroke();
  };

  for (let i = 0, x = rect.x; x <= rect.x + rect.w + 0.5; i++, x = rect.x + i * stepPx) {
    ctx.globalAlpha = i % 5 === 0 ? 0.55 : 0.25;
    line(x, rect.y, x, rect.y + rect.h);
  }
  for (let i = 0, y = rect.y; y <= rect.y + rect.h + 0.5; i++, y = rect.y + i * stepPx) {
    ctx.globalAlpha = i % 5 === 0 ? 0.55 : 0.25;
    line(rect.x, y, rect.x + rect.w, y);
  }
  ctx.restore();
}

/**
 * Mark where a snap latched on: a small square for a grid hit, a diamond for a
 * markup/content point (so the two are distinguishable without colour alone).
 */
export function drawSnapIndicator(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  kind:
    | "grid"
    | "end"
    | "mid"
    | "center"
    | "corner"
    | "content"
    | "guide"
    | "intersection"
    | "extension"
    | "perpendicular"
    | "tangent",
  color: string,
): void {
  const r = 5;
  ctx.save();
  ctx.setLineDash([]);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  ctx.globalAlpha = 1;
  ctx.beginPath();
  if (kind === "grid") {
    ctx.rect(x - r, y - r, r * 2, r * 2);
  } else if (kind === "mid") {
    // Triangle for a midpoint — the CAD convention.
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.lineTo(x - r, y + r);
    ctx.closePath();
  } else if (kind === "center") {
    ctx.arc(x, y, r, 0, Math.PI * 2);
  } else if (kind === "intersection") {
    // Diagonal X cross for computed vector/markup intersections.
    ctx.moveTo(x - r, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.moveTo(x + r, y - r);
    ctx.lineTo(x - r, y + r);
  } else if (kind === "perpendicular") {
    // Right-angle corner symbol (⊥) for perpendicular snap.
    ctx.moveTo(x - r, y + r);
    ctx.lineTo(x + r, y + r);
    ctx.moveTo(x, y + r);
    ctx.lineTo(x, y - r);
    ctx.moveTo(x, y + r - 4);
    ctx.lineTo(x + 4, y + r - 4);
    ctx.lineTo(x + 4, y + r);
  } else if (kind === "tangent") {
    // Circle with top tangent bar — standard CAD tangent glyph.
    ctx.arc(x, y + 1, r - 1, 0, Math.PI * 2);
    ctx.moveTo(x - r, y - r + 1);
    ctx.lineTo(x + r, y - r + 1);
  } else if (kind === "guide" || kind === "extension") {
    // ⚠ A small cross, not a diamond: a guide snap is a point on a LINE, and the
    // line itself is drawn by `drawSnapGuide`. Reusing the corner diamond here
    // would say "you latched onto a vertex" about a place where no vertex is.
    ctx.moveTo(x - r, y);
    ctx.lineTo(x + r, y);
    ctx.moveTo(x, y - r);
    ctx.lineTo(x, y + r);
  } else {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * §533's guideline itself, extended across the whole viewport.
 *
 * ⚠⚠ **Drawn to the VIEWPORT's edges, not to the source edge's ends.** The
 * guideline exists because a point aligns with an edge it is nowhere near, so a
 * line stopping at that edge would leave the snapped point floating beside
 * nothing — the user would see the cursor jump and no reason for it. §533 says
 * the app SHOWS the guideline; showing the part that explains the jump is the
 * whole job.
 *
 * ⚠ Dashed and half-transparent: it is an aid, not ink. It lives on the
 * interaction layer, so it never reaches an export.
 *
 * `a` and `b` are two distinct points ON the line, already in screen px.
 */
export function drawSnapGuide(
  ctx: CanvasRenderingContext2D,
  a: { x: number; y: number },
  b: { x: number; y: number },
  width: number,
  height: number,
  color: string,
): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-9)) return;
  // Extend far enough to cross any viewport from any anchor, then let the canvas
  // clip. Cheaper and steadier than solving the four edge intersections.
  const k = (width + height) * 2;
  const ux = dx / len;
  const uy = dy / len;
  ctx.save();
  ctx.setLineDash([6, 4]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.6;
  ctx.beginPath();
  ctx.moveTo(a.x - ux * k, a.y - uy * k);
  ctx.lineTo(a.x + ux * k, a.y + uy * k);
  ctx.stroke();
  ctx.restore();
}

/** Veil the WHOLE viewport — sheet included — with black at `intensity` (0..1),
 *  to cut glare on bright drawings. The caller paints the rulers/crosshair after
 *  this so the aids stay legible through the veil. */
export function drawScreenDim(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  intensity: number,
): void {
  if (!(intensity > 0)) return;
  ctx.save();
  ctx.setLineDash([]);
  ctx.fillStyle = `rgba(0,0,0,${Math.min(1, intensity)})`;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

/** One legend row, already formatted by `measure/legend.ts`. */
export interface LegendDrawRow {
  subject: string;
  color: string;
  count: number;
  total: string | null;
}

/**
 * Dynamic Legend (§141) — a live summary table drawn over the sheet.
 *
 * ⚠ A VIEW AID, not a placed markup. It is recomputed from the scene on every
 * paint, so it can never go stale after an edit — which is what "dynamic" is
 * asking for — but it is therefore not part of the document and does NOT export.
 * A legend that had to be saved would be a markup type with geometry, selection
 * and an export bake; this is deliberately the cheaper half, and the gap is
 * recorded rather than left to be discovered.
 *
 * Screen space throughout: it is pinned to a corner of the viewport, so it stays
 * put and legible at any zoom rather than scaling into uselessness.
 */
export function drawLegend(
  ctx: CanvasRenderingContext2D,
  rows: readonly LegendDrawRow[],
  hiddenRows: number,
  opts: {
    /** Viewport rect in screen px. */
    view: { x: number; y: number; w: number; h: number };
    title: string;
    fg: string;
    bg: string;
    border: string;
    scale?: number;
  },
): void {
  if (!rows.length) return;
  const s = opts.scale ?? 1;
  const pad = 8 * s;
  const rowH = 16 * s;
  const font = `${11 * s}px system-ui, sans-serif`;
  const titleFont = `600 ${11 * s}px system-ui, sans-serif`;

  ctx.save();
  ctx.font = font;
  // Width from the widest row, so nothing is clipped and the box does not
  // reserve space it never uses.
  let textW = ctx.measureText(opts.title).width;
  for (const r of rows) {
    const w =
      ctx.measureText(`${r.subject}  ${r.count}`).width +
      (r.total ? ctx.measureText(`   ${r.total}`).width : 0);
    if (w > textW) textW = w;
  }
  const swatch = 9 * s;
  const boxW = textW + pad * 3 + swatch;
  const extra = hiddenRows > 0 ? 1 : 0;
  const boxH = pad * 2 + rowH * (rows.length + 1 + extra);
  const x = opts.view.x + opts.view.w - boxW - 12 * s;
  const y = opts.view.y + 12 * s;

  ctx.globalAlpha = 0.92;
  ctx.fillStyle = opts.bg;
  ctx.fillRect(x, y, boxW, boxH);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = opts.border;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 0.5, y + 0.5, boxW - 1, boxH - 1);

  ctx.fillStyle = opts.fg;
  ctx.textBaseline = "middle";
  ctx.font = titleFont;
  ctx.fillText(opts.title, x + pad, y + pad + rowH / 2);
  ctx.font = font;

  rows.forEach((r, i) => {
    const ry = y + pad + rowH * (i + 1) + rowH / 2;
    ctx.fillStyle = r.color;
    ctx.fillRect(x + pad, ry - swatch / 2, swatch, swatch);
    ctx.fillStyle = opts.fg;
    ctx.fillText(`${r.subject}  ${r.count}`, x + pad * 2 + swatch, ry);
    if (r.total) {
      const w = ctx.measureText(r.total).width;
      ctx.fillText(r.total, x + boxW - pad - w, ry);
    }
  });

  if (hiddenRows > 0) {
    // ⚠ Say what was hidden. A silently truncated legend reads as a complete
    // one, and the missing rows are exactly the ones nobody would look for.
    ctx.globalAlpha = 0.7;
    ctx.fillText(
      `+${hiddenRows} more`,
      x + pad * 2 + swatch,
      y + pad + rowH * (rows.length + 1) + rowH / 2,
    );
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}
