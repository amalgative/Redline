import { LINE_STYLES, type LineStyle, type Markup, type Point } from "../scene/markup";
import { HATCH_IDS, type HatchId } from "../scene/hatch";

/**
 * How a stitching region or matchline LOOKS on the sheet — `Feature_list.md` §1762-1785.
 *
 * > The appearance of matchlines or stitching regions is configurable, including line and
 * > fill color, hatch pattern, line width and style, and opacity.
 *
 * ## ⛔⛔ BEFORE THIS THEY DID NOT LOOK LIKE ANYTHING — THEY WERE NOT DRAWN
 *
 * The 2026-10-02 audit recorded the gap as "appearance is not configurable". Building it
 * found the larger one underneath: **nothing drew a region or a matchline on the sheet at
 * all.** `Viewport.tsx` never read `stitchStore`. You dragged a region and the only sign of
 * it was a row in the panel and an outline in the panel's own preview canvas — on the
 * drawing itself, where §1764 has you "select the markup", there was nothing to see.
 * `render/stitchOverlay.ts` draws them now; this file says how.
 *
 * ## ⚠ THE VOCABULARY IS THE MARKUPS' OWN, ON PURPOSE
 *
 * §1769-1785 lists Color, Fill Color, Highlight, Hatch, Scale, Opacity, Fill Opacity, Line
 * Width and Style — word for word the appearance properties of a shape markup. So a style
 * here is a subset of `MarkupStyle`, and the overlay draws each item by handing an
 * EPHEMERAL markup to `drawMarkup` ({@link stitchOverlayMarkups}). One renderer: a dash
 * pattern, a hatch cell or a width-0 rule cannot come to mean one thing on a rectangle and
 * another on a stitching region.
 * ⚠ They are still NOT markups (`stitchDoc.ts` says why: they are instructions for building
 * a view, not annotations on the drawing). The ephemeral ones never enter the scene, are
 * never selected, saved, exported or synced.
 *
 * ## ⚠ Stated gaps against §1769-1785
 *
 * - **Hatch colour.** The spec gives the hatch its own colour selector; this app's hatch is
 *   drawn in the line colour (`MarkupRenderer`'s `paintHatch`), for every markup.
 * - **"Select the markup and … the Properties panel."** They cannot be selected on the
 *   sheet; the appearance is edited from the Stitching panel's row instead.
 */
export interface StitchStyle {
  /** §1769 Color — the line colour. */
  strokeColor: string;
  /** §1783 Line Width, points. ⚠ 0 "effectively renders the line invisible" — and does. */
  strokeWidth: number;
  /** §1779 Opacity of the line, 0..1. */
  strokeOpacity: number;
  /** §1785 Style — the line pattern. */
  lineStyle: LineStyle;
  /** §1771 Fill Color; `null` = none. ⚠ Regions only — a matchline is an open line. */
  fillColor: string | null;
  /** §1781 Fill Opacity, 0..1. */
  fillOpacity: number;
  /** §1775 Hatch. Absent = none. Regions only. */
  hatch?: HatchId;
  /** §1777 Scale — the hatch cell multiplier, 0.5 (50) to 2 (200). */
  hatchScale?: number;
  /** §1773 Highlight — the fill multiplies against the sheet, so the drawing shows through. */
  highlight?: boolean;
}

/** A region as first drawn: a firm outline and a wash light enough to draw through. */
export const DEFAULT_REGION_STYLE: StitchStyle = {
  strokeColor: "#00a2ff",
  strokeWidth: 1.5,
  strokeOpacity: 0.9,
  lineStyle: "solid",
  fillColor: "#00a2ff",
  fillOpacity: 0.1,
};

/** A matchline as first drawn — dashed, the drafting convention for a match line. */
export const DEFAULT_MATCHLINE_STYLE: StitchStyle = {
  strokeColor: "#ff8a00",
  strokeWidth: 2,
  strokeOpacity: 1,
  lineStyle: "dashed",
  fillColor: null,
  fillOpacity: 0,
};

const HEX = /^#[0-9a-f]{6}$/i;
const unit = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback;

/** §1777: "from 50 (half the default scale) to 200 (twice the default scale)". */
export const HATCH_SCALE_MIN = 0.5;
export const HATCH_SCALE_MAX = 2;
/** A width a slip of the hand cannot turn into a sheet-covering band. */
export const LINE_WIDTH_MAX = 24;

/**
 * A stored style made safe to draw, over `base`.
 *
 * ⚠ Field by field, never all-or-nothing: a file with one bad value keeps the rest of the
 * style the user chose. ⚠ Every number is clamped HERE, at the one reader — the canvas
 * takes whatever it is given, and a `NaN` line width or an opacity of 40 are both
 * "works on my machine" until a hand-edited or older file arrives.
 */
export function resolveStitchStyle(raw: unknown, base: StitchStyle): StitchStyle {
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Record<string, unknown>;
  const out: StitchStyle = { ...base };
  if (typeof o.strokeColor === "string" && HEX.test(o.strokeColor)) out.strokeColor = o.strokeColor.toLowerCase();
  if (typeof o.strokeWidth === "number" && Number.isFinite(o.strokeWidth)) out.strokeWidth = Math.min(LINE_WIDTH_MAX, Math.max(0, o.strokeWidth));
  out.strokeOpacity = unit(o.strokeOpacity, base.strokeOpacity);
  if (typeof o.lineStyle === "string" && (LINE_STYLES as readonly string[]).includes(o.lineStyle)) out.lineStyle = o.lineStyle as LineStyle;
  if (o.fillColor === null) out.fillColor = null;
  else if (typeof o.fillColor === "string" && HEX.test(o.fillColor)) out.fillColor = o.fillColor.toLowerCase();
  out.fillOpacity = unit(o.fillOpacity, base.fillOpacity);
  if (typeof o.hatch === "string" && (HATCH_IDS as readonly string[]).includes(o.hatch)) out.hatch = o.hatch as HatchId;
  else if ("hatch" in o) delete out.hatch; // an explicit "no hatch", or one this build does not know
  if (typeof o.hatchScale === "number" && Number.isFinite(o.hatchScale)) out.hatchScale = Math.min(HATCH_SCALE_MAX, Math.max(HATCH_SCALE_MIN, o.hatchScale));
  if (o.highlight === true) out.highlight = true;
  else if ("highlight" in o) delete out.highlight;
  return out;
}

/** What is stored: only what DIFFERS from the default, so an untouched item stores nothing. */
export function storedStitchStyle(style: StitchStyle, base: StitchStyle): Partial<StitchStyle> | undefined {
  const out: Record<string, unknown> = {};
  for (const k of ["strokeColor", "strokeWidth", "strokeOpacity", "lineStyle", "fillColor", "fillOpacity", "hatch", "hatchScale", "highlight"] as const) {
    if (style[k] !== base[k]) out[k] = style[k] ?? null;
  }
  // ⚠ `null` for an ABSENT optional (hatch, highlight) that the base has — "switched off"
  // must survive a save, or the default comes back. `resolveStitchStyle` reads it as off.
  return Object.keys(out).length ? (out as Partial<StitchStyle>) : undefined;
}

interface StyledRegion { id: string; page: number; points: Point[]; style?: unknown }
interface StyledMatchline { id: string; page: number; name: string; a: Point; b: Point; style?: unknown }

export const regionStyle = (r: { style?: unknown }): StitchStyle => resolveStitchStyle(r.style, DEFAULT_REGION_STYLE);
/**
 * ⚠ A matchline has NO fill, whatever a stored style says — it is a line, and a fill on
 * a two-point path is nothing. Forced here so a region's style pasted onto a matchline
 * (or a hand-edited file) cannot make the dialog and the sheet disagree.
 */
export const matchlineStyle = (m: { style?: unknown }): StitchStyle => {
  const s = resolveStitchStyle(m.style, DEFAULT_MATCHLINE_STYLE);
  const { hatch: _h, hatchScale: _s, highlight: _hl, ...line } = s;
  // ⚠ A revision cloud is an outline for a closed shape; on a two-point line it is the default.
  return { ...line, lineStyle: line.lineStyle === "cloud" ? DEFAULT_MATCHLINE_STYLE.lineStyle : line.lineStyle, fillColor: null, fillOpacity: 0 };
};

const EPHEMERAL = { layerId: null, author: "", createdAt: 0 } as const;

/**
 * The page's regions and matchlines as markups the ordinary renderer can draw.
 *
 * ⚠⚠ **EPHEMERAL — built per paint and thrown away.** Ids are prefixed `stitch:` so that if
 * one ever did reach a scene it would be recognisable as a thing that must not be there.
 * ⚠ Regions first, matchlines after: a matchline is drawn ALONG a region's edge, and a
 * region painted over it would hide the line whose position is the whole point.
 */
export function stitchOverlayMarkups(
  doc: { regions: readonly StyledRegion[]; matchlines: readonly StyledMatchline[] },
  page: number,
): Markup[] {
  const out: Markup[] = [];
  for (const r of doc.regions) {
    if (r.page !== page || r.points.length < 3) continue;
    const s = regionStyle(r);
    out.push({
      ...EPHEMERAL, id: `stitch:region:${r.id}`, page, subject: "Stitching region", type: "polygon",
      points: r.points.map((p) => ({ x: p.x, y: p.y })),
      strokeColor: s.strokeColor, strokeWidth: s.strokeWidth, strokeOpacity: s.strokeOpacity, lineStyle: s.lineStyle,
      fillColor: s.fillColor, fillOpacity: s.fillOpacity,
      ...(s.hatch && s.fillColor ? { hatch: s.hatch, ...(s.hatchScale !== undefined ? { hatchScale: s.hatchScale } : {}) } : {}),
      ...(s.highlight ? { blend: "multiply" as const } : {}),
      // ⚠ §1783: "A setting of 0 effectively renders the line invisible." The renderer
      // clamps a stroke to half a pixel, so 0 has to be SAID as outline-off.
      ...(s.strokeWidth === 0 ? { noStroke: true } : {}),
    } as unknown as Markup);
  }
  for (const m of doc.matchlines) {
    if (m.page !== page) continue;
    const s = matchlineStyle(m);
    // ⚠ A line has no `noStroke` to fall back on (its outline IS the drawing), so a width
    // of 0 is honoured by not drawing it at all.
    if (s.strokeWidth === 0 || s.strokeOpacity === 0) continue;
    out.push({
      ...EPHEMERAL, id: `stitch:matchline:${m.id}`, page, subject: m.name, type: "line",
      x1: m.a.x, y1: m.a.y, x2: m.b.x, y2: m.b.y,
      strokeColor: s.strokeColor, strokeWidth: s.strokeWidth, strokeOpacity: s.strokeOpacity, lineStyle: s.lineStyle,
      fillColor: null, fillOpacity: 0,
    } as unknown as Markup);
  }
  return out;
}
