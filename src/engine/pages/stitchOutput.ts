import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  concatTransformationMatrix,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  type PDFEmbeddedPage,
} from "pdf-lib";
import { normalizeQuarter, userToCanonical, mapRect, type Matrix } from "../export/pageTransform";
import type { CalibrationRegion, DocCalibration, ScaleCalibration } from "../measure/calibration";
import type { Point } from "../scene/markup";
import type { StitchTransform } from "./stitch";
import type { PlacedRegion, StitchPlan } from "./stitchCompose";

/**
 * **The final stitched drawing** — §279 *"combine multiple drawings into one continuous
 * view"*, §1757 *"…before they appear in the final stitched drawing"*.
 *
 * `stitchCompose.ts` decides where everything goes; this writes it: ONE new page, each
 * region's sheet drawn onto it through its placement and clipped to its outline.
 *
 * ## ⚠⚠ Vector, never a raster
 *
 * The panel's preview rasterizes (`stitchRaster.ts`), which is right for a thumbnail and
 * wrong for the drawing itself: the point of a stitched drawing is to measure ACROSS the
 * seam, and a raster turns every line into pixels a snap cannot find, at a resolution
 * someone chose for a preview. Each sheet is embedded as a form XObject, so the text stays
 * text and the lines stay lines.
 *
 * ## ⚠ The source is the CALLER's — this module reads bytes, never a store
 *
 * `sourceBytes` must be the document as the user sees it: logical pages in order (a page
 * model applied), and — when §1757's "Include markups" is on — the markups already baked
 * into page content. The app half does that with `exportAnnotatedPdf(…, markupOutput:
 * "content")`, the same call print and flatten use, so a markup lands in the stitched
 * drawing exactly where it is drawn on the sheet. Annotations are NOT carried: a form
 * XObject has no `/Annots`, which is precisely why the markups must be content first.
 *
 * ## ⚠ Sheets are never scaled
 *
 * `stitchCompose.ts`'s rule, kept: every matrix here is a quarter turn of the page plus
 * the solver's rigid motion plus a shift. Determinant ±1, so a point on a sheet is the
 * same distance from every other point after stitching — the calibration carries over.
 */

/** Paper left around the stitched drawing, in points. */
export const STITCH_MARGIN_PT = 18;

/**
 * Acrobat's page-size ceiling (200 in). A larger page opens in pdf.js — and in this app —
 * but some viewers and plotters refuse it, so it is REPORTED rather than refused or scaled
 * (scaling would break the calibration, the one thing this output exists to keep).
 */
export const PDF_MAX_PAGE_PT = 14400;

export interface StitchedPdf {
  bytes: Uint8Array;
  /** The page, points. */
  width: number;
  height: number;
  /** Regions drawn. */
  drawn: number;
  /** §`StitchPlan.droppedPages` carried through — sheets the layout could not place. */
  droppedPages: number[];
  /**
   * Regions naming a page the source does not have.
   * ⚠ Reported, never skipped silently — the same rule as `droppedPages`: a stitched
   * drawing quietly missing a sheet looks complete.
   */
  missingPages: number[];
  /** True when either side passes {@link PDF_MAX_PAGE_PT}. */
  oversize: boolean;
}

/** `[a b c d e f]` as the matrix taking a point through `inner`, then `outer`. */
export function composeMatrix(outer: Matrix, inner: Matrix): Matrix {
  const [a, b, c, d, e, f] = outer;
  const [A, B, C, D, E, F] = inner;
  return [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
}

/** The solver's rigid motion as a PDF matrix. */
export function stitchMatrix(t: StitchTransform): Matrix {
  const c = Math.cos(t.rot);
  const s = Math.sin(t.rot);
  return [c, s, -s, c, t.dx, t.dy];
}

/**
 * Canonical (sheet) space → the stitched page: the region's placement, then the shift that
 * puts the plan's lower-left corner at the margin.
 */
export function regionToOutput(
  r: Pick<PlacedRegion, "transform">,
  bounds: { minX: number; minY: number },
  margin: number,
): Matrix {
  return composeMatrix([1, 0, 0, 1, margin - bounds.minX, margin - bounds.minY], stitchMatrix(r.transform));
}

/**
 * ⚠ Rounded to 6 places and snapped to zero: `cos(π/2)` is 6e-17, not 0, and a content
 * stream full of 17-digit decimals for what is a quarter turn is noise every reader parses.
 */
const tidy = (v: number) => (Math.abs(v) < 1e-9 ? 0 : Math.round(v * 1e6) / 1e6);
const cm = (m: Matrix) => concatTransformationMatrix(tidy(m[0]), tidy(m[1]), tidy(m[2]), tidy(m[3]), tidy(m[4]), tidy(m[5]));
const op = (name: PDFOperatorNames, ...args: number[]) => PDFOperator.of(name, args.map((v) => PDFNumber.of(tidy(v))));

export async function buildStitchedPdf(
  sourceBytes: Uint8Array,
  plan: StitchPlan,
  opts: { margin?: number; title?: string } = {},
): Promise<StitchedPdf> {
  if (!plan.bounds || !plan.regions.length) {
    throw new Error("Nothing is placed: add stitching regions and match their matchlines first.");
  }
  const margin = opts.margin ?? STITCH_MARGIN_PT;
  const src = await PDFDocument.load(sourceBytes);
  const count = src.getPageCount();

  const regions = plan.regions.filter((r) => r.page >= 0 && r.page < count);
  const missingPages = [...new Set(plan.regions.filter((r) => !regions.includes(r)).map((r) => r.page))].sort(
    (a, b) => a - b,
  );
  if (!regions.length) throw new Error("None of the stitched sheets exist in this document.");

  const pages = [...new Set(regions.map((r) => r.page))];
  const srcPages = pages.map((p) => src.getPage(p));
  for (const p of srcPages) {
    // ⚠ `compose.ts`'s fix: pdf-lib throws on a page with no `/Contents` and fails the
    // WHOLE document. Real Bluebeam output (`BB_test.pdf`) is like that on every page.
    if (!p.node.get(PDFName.of("Contents"))) p.node.set(PDFName.of("Contents"), PDFArray.withContext(src.context));
  }

  const out = await PDFDocument.create();
  /**
   * ⚠⚠ The IDENTITY form matrix, deliberately. pdf-lib's default shifts the form by the
   * MediaBox corner, so the form's space would be user space minus an offset nobody else
   * in this codebase knows about. With the identity, form space IS the page's user space
   * and `userToCanonical` — the one mapping every exporter shares — applies unchanged.
   */
  const embedded: PDFEmbeddedPage[] = await out.embedPages(
    srcPages,
    srcPages.map((p) => {
      const m = p.getMediaBox();
      return { left: m.x, bottom: m.y, right: m.x + m.width, top: m.y + m.height };
    }),
    srcPages.map(() => [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]),
  );
  const byPage = new Map(pages.map((p, i) => [p, { emb: embedded[i], page: srcPages[i] }]));

  const width = plan.bounds.maxX - plan.bounds.minX + margin * 2;
  const height = plan.bounds.maxY - plan.bounds.minY + margin * 2;
  const page = out.addPage([width, height]);

  for (const r of regions) {
    const { emb, page: sp } = byPage.get(r.page)!;
    const crop = sp.getCropBox();
    const u2c = userToCanonical(
      { x0: crop.x, y0: crop.y, x1: crop.x + crop.width, y1: crop.y + crop.height },
      normalizeQuarter(sp.getRotation().angle),
    );
    const place = regionToOutput(r, plan.bounds, margin);
    const name = page.node.newXObject("Sheet", emb.ref).asString().replace(/^\//, "");
    const path = clipPath(r.source);
    if (!path.length) continue;
    /**
     * ⚠⚠ The clip is set in SHEET space, before the page's own rotation is applied — so the
     * outline is written exactly as it was drawn (canonical points), with no second mapping
     * of it that could disagree with the first. Order: place → clip → page rotation → sheet.
     */
    page.pushOperators(
      pushGraphicsState(),
      cm(place),
      ...path,
      PDFOperator.of(PDFOperatorNames.ClipNonZero),
      PDFOperator.of(PDFOperatorNames.EndPath),
      cm(u2c),
      drawObject(name),
      popGraphicsState(),
    );
  }

  if (opts.title) out.setTitle(opts.title);
  const bytes = await out.save();
  return {
    bytes,
    width,
    height,
    drawn: regions.length,
    droppedPages: plan.droppedPages,
    missingPages,
    oversize: width > PDF_MAX_PAGE_PT || height > PDF_MAX_PAGE_PT,
  };
}

/** A closed polygon as path operators. Fewer than three finite points draws nothing. */
function clipPath(points: readonly Point[]): PDFOperator[] {
  const pts = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (pts.length < 3) return [];
  return [
    op(PDFOperatorNames.MoveTo, pts[0].x, pts[0].y),
    ...pts.slice(1).map((p) => op(PDFOperatorNames.LineTo, p.x, p.y)),
    PDFOperator.of(PDFOperatorNames.ClosePath),
  ];
}

// ── Calibration ──────────────────────────────────────────────────────────────

export type StitchedCalibrationNote =
  /** No placed sheet has a scale. */
  | "uncalibrated"
  /** Placed sheets disagree — one scale for the stitched page would be wrong somewhere. */
  | "mixed"
  /** An anisotropic scale on sheets turned by different amounts has no single X and Y. */
  | "anisotropic-turned";

export interface StitchedCalibration {
  /** The stitched page's scale, or null with the reason. */
  page: ScaleCalibration | null;
  note?: StitchedCalibrationNote;
  /** §9 Viewports carried onto the stitched page (page 0), moved with their sheet. */
  regions: CalibrationRegion[];
  /**
   * Viewports NOT carried, counted. ⚠ Only a Viewport wholly inside one placed region, on a
   * sheet turned by a quarter turn, is carried: a rect turned by any other angle is not a
   * rect, and one hanging past its region would claim a neighbouring sheet's area.
   */
  regionsDropped: number;
}

const QUARTER_TOL = 1e-6;
/** The rotation as a whole number of quarter turns, or null when it is not one. */
function quarterTurns(rot: number): number | null {
  const q = rot / (Math.PI / 2);
  const n = Math.round(q);
  return Math.abs(q - n) < QUARTER_TOL ? ((n % 4) + 4) % 4 : null;
}

function sameScale(a: ScaleCalibration, b: ScaleCalibration): boolean {
  const close = (x: number, y: number) => Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));
  return (
    a.unit === b.unit &&
    a.isAnisotropic === b.isAnisotropic &&
    close(a.scaleX, b.scaleX) &&
    close(a.scaleY, b.scaleY) &&
    (a.fractionalPrecision ?? null) === (b.fractionalPrecision ?? null)
  );
}

/** A scale seen through a turn: a quarter turn swaps which axis is X. */
function turned(cal: ScaleCalibration, rot: number): ScaleCalibration | null {
  if (!cal.isAnisotropic) return cal;
  const q = quarterTurns(rot);
  if (q === null) return null;
  return q % 2 ? { ...cal, scaleX: cal.scaleY, scaleY: cal.scaleX } : cal;
}

function inPolygon(p: Point, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * The stitched page's calibration — carried ONLY when it is the same on every placed sheet.
 *
 * ⚠⚠ "Most sheets agree" is not good enough, and neither is "the root sheet's": a scale
 * that is right on three sheets and wrong on the fourth gives wrong numbers there with
 * nothing on screen to say so. When they disagree the stitched page is left uncalibrated
 * and the caller says why — a measurement that asks for a scale is recoverable; one that
 * silently uses the wrong one is not.
 * ⚠ The page's ORIGIN (§43.1) is not carried: it is a point on one sheet, and on the
 * stitched page there is no reason to think the user still wants it there.
 */
export function stitchedCalibration(
  plan: Pick<StitchPlan, "regions" | "bounds">,
  dc: DocCalibration | null | undefined,
  margin = STITCH_MARGIN_PT,
): StitchedCalibration {
  const pageScale = (p: number) => dc?.pages[p] ?? dc?.default ?? undefined;
  const seen = plan.regions.map((r) => {
    const raw = pageScale(r.page);
    return raw ? turned(raw, r.transform.rot) : undefined;
  });
  let page: ScaleCalibration | null = null;
  let note: StitchedCalibrationNote | undefined;
  if (seen.every((s) => s === undefined)) note = "uncalibrated";
  // ⚠ One uncalibrated sheet beside calibrated ones is MIXED, never "use the others".
  else if (seen.some((s) => s === undefined)) note = "mixed";
  else if (seen.some((s) => s === null)) note = "anisotropic-turned";
  else if (seen.every((s) => sameScale(s!, seen[0]!))) page = seen[0]!;
  else note = "mixed";

  const regions: CalibrationRegion[] = [];
  let regionsDropped = 0;
  const onPlaced = (dc?.regions ?? []).filter((v) => plan.regions.some((r) => r.page === v.page));
  for (const v of onPlaced) {
    const corners: Point[] = [
      { x: v.rect.minX, y: v.rect.minY },
      { x: v.rect.maxX, y: v.rect.minY },
      { x: v.rect.maxX, y: v.rect.maxY },
      { x: v.rect.minX, y: v.rect.maxY },
    ];
    const home = plan.regions.find((r) => r.page === v.page && corners.every((c) => inPolygon(c, r.source)));
    const cal = home && plan.bounds ? turned(v.calibration, home.transform.rot) : null;
    if (!home || !plan.bounds || !cal || quarterTurns(home.transform.rot) === null) {
      regionsDropped++;
      continue;
    }
    const m = regionToOutput(home, plan.bounds, margin);
    regions.push({ id: v.id, page: 0, rect: mapRect(m, v.rect), calibration: cal });
  }
  return { page, ...(note ? { note } : {}), regions, regionsDropped };
}

export const STITCHED_CALIBRATION_TEXT: Record<StitchedCalibrationNote, string> = {
  uncalibrated: "The stitched sheets have no scale, so the stitched drawing has none either.",
  mixed: "The stitched sheets are drawn at different scales, so the stitched drawing was left uncalibrated — set its scale before measuring.",
  "anisotropic-turned":
    "A sheet with different X and Y scales was turned by the stitching, so it has no single X and Y scale — set the stitched drawing's scale before measuring.",
};
