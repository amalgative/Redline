import { PDFDocument } from "pdf-lib";
import { SHEET_SIZES } from "../pages/sheetSizes";

/**
 * Blank-PDF creation for File ▸ New PDF (Feature_list "New PDF": template size or
 * custom W×H, orientation, page count). Pure pdf-lib — no native deps. The output
 * bytes are opened like any other PDF (App `openBytes`), so the page model /
 * markups / export all treat it as a normal document.
 *
 * Sizes are in PDF POINTS (1 in = 72 pt). Templates store their PORTRAIT
 * dimensions (width ≤ height); orientation swaps them.
 */

/**
 * ⚠⚠ **This list moved to `engine/pages/sheetSizes.ts` — it is DERIVED now.**
 * The same sizes existed here and as `MEDIA` in `print/job.ts`, in two different
 * shapes, and the two had drifted apart: ARCH A, ARCH B and ANSI E could be
 * created here and then not chosen as print media, while A1 and A0 could be
 * printed to and not created. Rule 7 — a duplicate in a different shape is
 * invisible to a search for the shape.
 *
 * ⚠ The type is kept so existing callers are untouched. ⚠ New Pdf now offers
 * **A1 and A0** as well, which is the merge, not a separate decision.
 */
export interface PageTemplate {
  id: string;
  label: string;
  /** Portrait width in points (the shorter side). */
  width: number;
  /** Portrait height in points (the longer side). */
  height: number;
}

/** Standard page sizes (portrait), office → ISO → ARCH → ANSI. */
export const PAGE_TEMPLATES: PageTemplate[] = SHEET_SIZES.map((s) => ({
  id: s.id,
  label: s.label,
  width: s.width,
  height: s.height,
}));

export type Orientation = "portrait" | "landscape";

export interface NewPdfOptions {
  /** Page size in points (already oriented — width/height as they should appear). */
  width: number;
  height: number;
  /** Number of identical blank pages. */
  pageCount: number;
}

/** Resolve a template + orientation into oriented {width,height} points. */
export function orientedSize(t: PageTemplate, orientation: Orientation): { width: number; height: number } {
  const w = Math.min(t.width, t.height);
  const h = Math.max(t.width, t.height);
  return orientation === "landscape" ? { width: h, height: w } : { width: w, height: h };
}

/** Build a blank PDF's bytes: `pageCount` empty pages sized `width`×`height` pt. */
export async function createBlankPdf(opts: NewPdfOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const count = Math.max(1, Math.floor(opts.pageCount));
  for (let i = 0; i < count; i++) doc.addPage([opts.width, opts.height]);
  return doc.save();
}
