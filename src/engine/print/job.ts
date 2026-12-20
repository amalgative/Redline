import { parsePageRange } from "../export/pageOps";
import { SHEET_SIZES } from "../pages/sheetSizes";
import type { BookletBinding } from "./booklet";

/**
 * The print job model — `spec_hard.md` §H3.2.
 *
 * ⚠⚠ **Printing here is an EXPORT FOLLOWED BY A SPOOL, and that decision shapes
 * this whole module** (§H3.1). `window.print()` gives no control over range,
 * scale or markup inclusion and re-rasterises through the browser engine;
 * direct CUPS/IPP bindings mean three platform backends before a single page
 * comes out. So the pipeline composes an exact PDF of what was asked for —
 * reusing `engine/export/exportPdf.ts`, which already handles markup
 * flattening, CropBox positioning and page transforms — and hands that file to
 * the platform spooler.
 *
 * Three consequences, all of them load-bearing further down:
 *   1. **Print preview cannot lie** — it renders the composed bytes, not an
 *      approximation of them.
 *   2. **Batch Print and Print Set are loops**, not new architecture.
 *   3. **The AEC work — scaling, tiling, banners — is PDF composition**, in
 *      TypeScript, testable, with no native code.
 */

/** A sheet size in PDF points (72 per inch). */
export interface MediaSize {
  /** Display name, e.g. "Letter", "A4", "ARCH D". */
  name: string;
  widthPt: number;
  heightPt: number;
}

/**
 * The sheets a print dialog offers by default.
 *
 * ⚠ ARCH and ANSI large formats are included because this is an AEC tool: a
 * drawing set is authored at ARCH D / E far more often than at A4, and a
 * "fit to Letter" that cannot name the source size is guesswork.
 *
 * ⚠⚠ **DERIVED from `engine/pages/sheetSizes.ts` — this used to be its own
 * list.** The same sizes lived here and as `PAGE_TEMPLATES` in
 * `export/newPdf.ts`, in two shapes (`{name,widthPt,heightPt}` vs
 * `{id,label,width,height}`), so neither name found the other. They had
 * drifted: **ARCH A, ARCH B and ANSI E were missing here**, so a drawing
 * authored at ARCH B — an ordinary check-print size — could not be printed to
 * ARCH B media. ⚠ Where the two overlapped the numbers agreed, which is the
 * luckier half; a drift in the SIZES prints at the wrong scale silently.
 *
 * ⚠ Letter stays first — {@link LETTER} is `MEDIA[0]`.
 */
export const MEDIA: readonly MediaSize[] = SHEET_SIZES.map((s) => ({
  name: s.name,
  widthPt: s.width,
  heightPt: s.height,
}));

export const LETTER: MediaSize = MEDIA[0];

/** Where a banner sits on the sheet. */
export type Corner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

/** Which pages to print. */
export type PageSelection =
  | "all"
  | "current"
  | "selected"
  | { ranges: string }; // "1-3,7,12-"

/**
 * How the page is placed on the sheet.
 *
 * ⚠⚠ **`actual` is the DEFAULT, and that is a deliberate break with every other
 * PDF application.** They default to fit-to-page, which on a scaled construction
 * drawing silently makes every printed dimension wrong — a drawing that says
 * 1" = 20' and prints at 94% is a drawing someone will scale off with a ruler
 * and get a wrong answer from. A user who wants it to fit must say so.
 */
export type PrintScaling =
  | { mode: "actual" }
  | { mode: "fit"; media: MediaSize }
  | { mode: "custom"; percent: number }
  | { mode: "tile"; media: MediaSize; overlapPt: number; marks: boolean; tileScalePct?: number }
  | { mode: "booklet"; media: MediaSize; binding?: BookletBinding; foldMarks?: boolean }
  | { mode: "nup"; media: MediaSize; cols: number; rows: number };

export interface PrintContent {
  /** Flatten annotations into the output. */
  markups: boolean;
  /**
   * ⚠ **Always false, and typed as the literal so it cannot be set.** Hidden
   * means hidden: a layer the user switched off must not reappear on paper,
   * where they have no way to notice before it is handed to a contractor.
   */
  hiddenLayers: false;
  formFields: boolean;
  comments: "none" | "summary-appendix";
}

export interface PrintBanner {
  text: string;
  position: Corner;
  fontSize: number;
}

/**
 * Where the composed bytes go.
 *
 * ⚠ `inputSlot` is on the PRINTER variant alone, and that is the point: a tray
 * is a property of a queue, and `savePdf` has no tray to be wrong about. The
 * value is a PPD option name read back from the queue itself
 * (`printer_input_slots`), never invented here — see `print/mod.rs`, where an
 * unrecognised name is silently ignored by CUPS and the job prints from the
 * wrong tray with no error anywhere.
 *
 * ⚠ Absent means "the queue's own default", which is a real choice and not a
 * missing one.
 */
export type PrintTarget = { printer: string; inputSlot?: string } | { savePdf: string };

export interface PrintJob {
  /** More than one ⇒ Batch Print (`Feature_list.md:404`). */
  docIds: string[];
  pages: PageSelection;
  copies: number;
  collate: boolean;
  duplex: "none" | "long" | "short";

  // — the AEC part —
  scaling: PrintScaling;
  orientation: "auto" | "portrait" | "landscape";
  centerOnSheet: boolean;

  content: PrintContent;
  banner?: PrintBanner;
  grayscale: boolean;
  target: PrintTarget;
}

/**
 * A job with every field at its default, for one document.
 *
 * ⚠ `scaling: { mode: "actual" }` — see `PrintScaling`. This is the single most
 * consequential default in the module and the one most likely to be "fixed" to
 * `fit` by someone matching other PDF apps.
 */
export function defaultPrintJob(docId: string, printer?: string): PrintJob {
  return {
    docIds: [docId],
    pages: "all",
    copies: 1,
    collate: true,
    duplex: "none",
    scaling: { mode: "actual" },
    orientation: "auto",
    centerOnSheet: true,
    content: { markups: true, hiddenLayers: false, formFields: true, comments: "none" },
    grayscale: false,
    target: printer ? { printer } : { savePdf: "" },
  };
}

/**
 * The 0-based page indices a selection resolves to.
 *
 * ⚠ **An empty result is a REFUSAL, not an empty print job.** A range naming no
 * existing page (`"20-"` on a 5-page document) must reach the user as "that
 * selects nothing", never as a spool of zero pages that reports success — the
 * caller checks the length. `parsePageRange` is the shared parser; a second copy
 * here would drift from the four dialogs that already use it.
 */
export function pagesToPrint(
  pages: PageSelection,
  pageCount: number,
  ctx: { current: number; selected: readonly number[] },
): number[] {
  if (pages === "all") return Array.from({ length: pageCount }, (_, i) => i);
  if (pages === "current") return ctx.current >= 0 && ctx.current < pageCount ? [ctx.current] : [];
  if (pages === "selected") {
    return [...new Set(ctx.selected)].filter((i) => i >= 0 && i < pageCount).sort((a, b) => a - b);
  }
  return parsePageRange(pages.ranges, pageCount);
}

/**
 * A scaling mode in words, for a confirmation line or a batch report.
 *
 * ⚠ `actual` says "1:1" rather than "actual size", because 1:1 is the fact a
 * drafter checks and "actual" is the word every other PDF app uses for whatever
 * it happens to do.
 */
export function describeScaling(s: PrintScaling): string {
  switch (s.mode) {
    case "actual":
      return "1:1";
    case "fit":
      return `fit to ${s.media.name}`;
    case "custom":
      return `${s.percent}%`;
    case "tile":
      return `tiled onto ${s.media.name}${s.tileScalePct && s.tileScalePct !== 100 ? ` (${s.tileScalePct}%)` : ""}`;
    case "booklet":
      return `booklet on ${s.media.name} (${s.binding === "right" ? "right" : "left"} binding)`;
    case "nup":
      return `${s.cols}×${s.rows} N-up on ${s.media.name}`;
  }
}

/**
 * The scale factor a page is drawn at, and the sheet it lands on.
 *
 * ⚠ `fit` never scales UP past 100%: enlarging a small page to fill ARCH E
 * makes a hairline into a 4 pt rule and is never what "fit to page" is asked
 * for. Shrinking to fit is the whole point; growing is a different request.
 */
export function scaleFor(
  scaling: PrintScaling,
  page: { widthPt: number; heightPt: number },
): { scale: number; media: MediaSize | null } {
  switch (scaling.mode) {
    case "actual":
      return { scale: 1, media: null };
    case "custom":
      // A zero or negative percentage would emit an empty sheet; treat it as 1:1
      // rather than printing nothing, and let the dialog validate the input.
      return { scale: scaling.percent > 0 ? scaling.percent / 100 : 1, media: null };
    case "fit": {
      const s = Math.min(
        scaling.media.widthPt / page.widthPt,
        scaling.media.heightPt / page.heightPt,
      );
      return { scale: Math.min(1, Number.isFinite(s) && s > 0 ? s : 1), media: scaling.media };
    }
    case "tile": {
      const pct = s_tilePct(scaling.tileScalePct);
      return { scale: pct / 100, media: scaling.media };
    }
    case "booklet": {
      const halfW = scaling.media.widthPt / 2;
      const s = Math.min(halfW / page.widthPt, scaling.media.heightPt / page.heightPt);
      return { scale: Math.min(1, Number.isFinite(s) && s > 0 ? s : 1), media: scaling.media };
    }
    case "nup": {
      const cols = Math.max(1, Math.floor(scaling.cols));
      const rows = Math.max(1, Math.floor(scaling.rows));
      const cellW = scaling.media.widthPt / cols;
      const cellH = scaling.media.heightPt / rows;
      const s = Math.min(cellW / page.widthPt, cellH / page.heightPt);
      return { scale: Math.min(1, Number.isFinite(s) && s > 0 ? s : 1), media: scaling.media };
    }
  }
}

function s_tilePct(raw: number | undefined): number {
  if (!raw || !Number.isFinite(raw)) return 100;
  return Math.max(25, Math.min(400, raw));
}
