import type { Markup } from "../scene/markup";
import { applyMatrix, userToCanonical, type Matrix, type PdfBox, type Quarter } from "../export/pageTransform";
import { appearanceAsPdf } from "./apRaster";
import type { RawAnnot } from "./pdfAnnotImport";

/**
 * Import annotations that exist only as a picture — Stamps, and anything else
 * whose shape lives entirely in its `/AP`.
 *
 * These are the annotations the modelling importer has to skip: the dictionary
 * says "there is a stamp here" and nothing about what it looks like. Until now
 * they stayed as passthrough — visible only because pdf.js draws them, and
 * therefore impossible to select, move or delete. Rasterizing the appearance
 * turns each one into an `image` markup: not editable in the sense of changing
 * its artwork, but a real object on the sheet that behaves like one.
 *
 * ## Why rasterizing loses something, and why it's still right
 *
 * A stamp becomes a bitmap, so its text stops being text and it doesn't stay
 * crisp at every zoom. The alternative is leaving it unselectable forever. The
 * raster is taken at {@link STAMP_RASTER_SCALE}× so it holds up well past normal
 * working zoom, and the ORIGINAL annotation is still replaced on export rather
 * than duplicated, so a round trip doesn't accumulate copies.
 */

/** Device px per PDF point for the stamp bitmap. 4× stays sharp to ~400% zoom. */
export const STAMP_RASTER_SCALE = 4;

/** Renders a one-page PDF to a data URL. Injected so this module never touches
 *  a canvas or pdf.js directly, and can be exercised without either. */
export type PdfRasterizer = (
  pdf: Uint8Array,
  widthPts: number,
  heightPts: number,
  scale: number,
) => Promise<string | null>;

export interface StampImportOptions {
  geometry?: { box: PdfBox; rotate: Quarter } | null;
  layerId?: string | null;
  fallbackAuthor?: string;
}

/** Subtypes whose whole identity is their appearance. */
const APPEARANCE_ONLY = new Set(["Stamp"]);

/**
 * Attach the real artwork to Count markers whose style is Revu's "Custom" — a
 * tool-chest symbol that exists only in the annotation's appearance stream.
 *
 * These already imported as counts (the tally is right); they just drew our
 * stand-in disc instead of the symbol the estimator recognises. This rasterizes
 * the appearance onto the markup without changing what it IS, so the count still
 * totals like a count.
 *
 * Markups whose symbol can't be rendered are returned unchanged — a disc that
 * counts correctly beats a blank space that counts correctly.
 */
export async function attachCustomCountSymbols(
  srcBytes: ArrayBuffer,
  annots: RawAnnot[],
  markups: Markup[],
  rasterize: PdfRasterizer,
): Promise<Markup[]> {
  const custom = new Map<string, RawAnnot>();
  for (const a of annots) {
    if (a.name && (a.countStyle ?? "").toLowerCase() === "custom") custom.set(a.name, a);
  }
  if (!custom.size) return markups;

  const out: Markup[] = [];
  for (const m of markups) {
    const a = m.type === "count" ? custom.get(m.id) : undefined;
    if (!a) {
      out.push(m);
      continue;
    }
    const ap = await appearanceAsPdf(srcBytes, m.id).catch(() => null);
    const src = ap ? await rasterize(ap.bytes, ap.width, ap.height, STAMP_RASTER_SCALE).catch(() => null) : null;
    if (!ap || !src) {
      out.push(m);
      continue;
    }
    out.push({ ...m, symbolSrc: src, symbolWidth: ap.width, symbolHeight: ap.height } as Markup);
  }
  return out;
}

export const isAppearanceOnly = (subtype: string | undefined): boolean =>
  !!subtype && APPEARANCE_ONLY.has(subtype);

/**
 * Build image markups for the appearance-only annotations in `annots`.
 *
 * Returns the markups plus the pdf.js ids they consumed, so the caller hides
 * exactly those from the page raster — otherwise the stamp is drawn twice, once
 * by pdf.js from the `/AP` and once by us from the bitmap we just made of it.
 *
 * An annotation whose appearance can't be extracted or rendered is left alone:
 * it stays passthrough and keeps rendering, which is strictly better than
 * replacing it with a blank rectangle.
 */
export async function importAppearanceAnnots(
  srcBytes: ArrayBuffer,
  annots: RawAnnot[],
  page: number,
  rasterize: PdfRasterizer,
  opts: StampImportOptions,
): Promise<{ markups: Markup[]; consumed: string[] }> {
  const markups: Markup[] = [];
  const consumed: string[] = [];

  const mat: Matrix | null = opts.geometry
    ? userToCanonical(opts.geometry.box, opts.geometry.rotate)
    : null;

  for (const a of annots) {
    if (!isAppearanceOnly(a.subtype) || !a.name || !a.rect) continue;

    const ap = await appearanceAsPdf(srcBytes, a.name).catch(() => null);
    if (!ap) continue;
    const src = await rasterize(ap.bytes, ap.width, ap.height, STAMP_RASTER_SCALE).catch(() => null);
    if (!src) continue;

    // The markup occupies the annotation's /Rect, mapped to canonical space —
    // NOT the appearance's BBox, which is in the form's own coordinates.
    const r = a.rect;
    const c0 = mat ? applyMatrix(mat, r[0], r[1]) : { x: r[0], y: r[1] };
    const c1 = mat ? applyMatrix(mat, r[2], r[3]) : { x: r[2], y: r[3] };
    const x = Math.min(c0.x, c1.x);
    const y = Math.min(c0.y, c1.y);
    const width = Math.abs(c1.x - c0.x);
    const height = Math.abs(c1.y - c0.y);
    if (!(width > 0.01) || !(height > 0.01)) continue;

    markups.push({
      id: a.name,
      page,
      layerId: opts.layerId ?? null,
      type: "image",
      src,
      x,
      y,
      width,
      height,
      author: a.titleObj?.str || a.title || opts.fallbackAuthor || "",
      subject: a.subject || "Stamp",
      createdAt: Date.now(),
      strokeColor: "#000000",
      strokeWidth: 0,
      strokeOpacity: a.opacity ?? 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
      noStroke: true,
    } as Markup);
    if (a.id) consumed.push(a.id);
  }

  return { markups, consumed };
}
