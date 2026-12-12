import { applyMatrix, isIdentity, userToCanonical, type PdfBox, type Quarter } from "../export/pageTransform";
import type { PdfDestination } from "./PdfRenderer";

/**
 * Reading a PDF's own **Named Destinations** (§1719).
 *
 * Kept out of `PdfJsRenderer` so it can be tested: the renderer imports Vite's
 * `?url` form of the pdf.js worker, which the node test runner stubs — the same
 * reason the import tests drive `pdfjs-dist/legacy` directly rather than going
 * through the renderer. This module needs only the three document methods below,
 * so a test can hand it a real pdf.js document or a stand-in.
 */

/** The slice of a pdf.js document this needs. */
export interface DestDocument {
  getDestinations(): Promise<Record<string, unknown[]> | null>;
  getPageIndex(ref: { num: number; gen: number }): Promise<number>;
  getPage(pageNumber: number): Promise<{ view: readonly number[]; rotate?: number }>;
}

/** pdf.js hands back arbitrary rotations; the transform takes quarter turns. */
const quarter = (deg: number): Quarter => ((((Math.round(deg / 90) * 90) % 360) + 360) % 360) as Quarter;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Every named destination, resolved to a page index and a CANONICAL point, or
 * null when the document defines none.
 *
 * Two things here are easy to get wrong and are pinned by tests:
 *
 * - **Not every destination names a point.** PDF 32000-1 §12.3.2.2 defines eight
 *   forms; `/Fit` and `/FitB` fit the whole page and carry no coordinates at all,
 *   `/FitH` gives only a top and `/FitV` only a left, and an `/XYZ` may write
 *   null for "keep the viewer's current value". Each missing axis falls back to
 *   the page's top-left, which is where a viewer lands anyway.
 * - **A destination is in PDF USER space.** Places are compared against markups
 *   in canonical space, which is anchored at the CropBox — so on a cropped or
 *   rotated sheet an unmapped point is off by exactly the crop origin. This is
 *   the same defect that hit markup export and snap-to-content; everything that
 *   reads geometry out of a PDF goes through `engine/export/pageTransform`.
 */
export async function readNamedDestinations(doc: DestDocument): Promise<PdfDestination[] | null> {
  let all: Record<string, unknown[]> | null;
  try {
    all = await doc.getDestinations();
  } catch {
    return null;
  }
  const names = Object.keys(all ?? {});
  if (!names.length) return null;

  // One geometry fetch per PAGE, not per destination — a drawing set can name
  // many anchors on the same sheet.
  const geo = new Map<number, { box: PdfBox; rotate: Quarter }>();
  const geometryOf = async (index: number) => {
    const hit = geo.get(index);
    if (hit) return hit;
    const page = await doc.getPage(index + 1); // pdf.js is 1-based
    const v = page.view;
    const g = {
      box: { x0: v[0], y0: v[1], x1: v[2], y1: v[3] } as PdfBox,
      rotate: quarter(page.rotate ?? 0),
    };
    geo.set(index, g);
    return g;
  };

  const out: PdfDestination[] = [];
  for (const name of names) {
    const dest = all![name];
    if (!Array.isArray(dest) || !dest.length) continue;

    // The page is a ref on a normal destination; an explicit index turns up in
    // destinations that came from an embedded or remote context.
    let page: number;
    try {
      const ref = dest[0];
      if (typeof ref === "number") page = ref;
      else if (ref && typeof ref === "object") page = await doc.getPageIndex(ref as { num: number; gen: number });
      else continue;
    } catch {
      continue;
    }
    if (!Number.isInteger(page) || page < 0) continue;

    let g: { box: PdfBox; rotate: Quarter };
    try {
      g = await geometryOf(page);
    } catch {
      continue;
    }

    const mode = ((dest[1] as { name?: string } | undefined)?.name ?? "").replace(/^\//, "");
    let left: number | null = null;
    let top: number | null = null;
    if (mode === "XYZ") { left = num(dest[2]); top = num(dest[3]); }
    else if (mode === "FitR") { left = num(dest[2]); top = num(dest[5]); }
    else if (mode === "FitH" || mode === "FitBH") { top = num(dest[2]); }
    else if (mode === "FitV" || mode === "FitBV") { left = num(dest[2]); }

    const user = { x: left ?? g.box.x0, y: top ?? g.box.y1 };
    const m = userToCanonical(g.box, g.rotate);
    const p = isIdentity(m) ? user : applyMatrix(m, user.x, user.y);
    out.push({ name, page, x: p.x, y: p.y });
  }

  // Stable order: by page, then by name. `/Dests` is a name tree and the order
  // it enumerates in is not something a panel should inherit.
  out.sort((a, b) => a.page - b.page || a.name.localeCompare(b.name));
  return out.length ? out : null;
}
