import { attachPayload, EMPTY_CALIBRATION, MARKUPS_ATTACHMENT, MARKUPS_FORMAT_VERSION, parseMarkupsPayload, readMarkupsPayload, type MarkupsPayload } from "./pdf/payload";
import { dropControls, embedImages, embedTextFonts, standardFontFor, type TextFonts, type TextRun } from "./pdf/fonts";
import { drawMarkup } from "./pdf/drawMarkup";
import { bakeCrop, bakeOutlines, bakePageLabels, drawHeaderFooter, drawLegendOn, drawWatermark, matrixForPage, reattachAcroForm, stampWatermarkBehind, writeLinks } from "./pdf/decorations";

export {
  MARKUPS_ATTACHMENT,
  MARKUPS_FORMAT_VERSION,
  parseMarkupsPayload,
  readMarkupsPayload,
  standardFontFor,
  dropControls,
  embedTextFonts,
  drawMarkup,
  reattachAcroForm,
  bakeOutlines,
  type MarkupsPayload,
  type TextFonts,
  type TextRun,
};
import { PDFBool, PDFDict, PDFDocument, PDFName, concatTransformationMatrix, degrees, popGraphicsState, pushGraphicsState, type PDFImage, type PDFPage } from "pdf-lib";
import { FLATTENED_STREAM_KEY, attachFlattenRecovery, readFlattenRecovery, stripFlattenRecovery } from "../flatten/flattenRecovery";
import { resolveConnectors, type Markup } from "../scene/markup";
import { measureLabelText, type MeasureLabelText } from "../measure/labelText";
import type { OutlineNode } from "../render/PdfRenderer";
import type { Layer } from "../scene/layer";
import { resolveCalibration, type DocCalibration, type ScaleCalibration } from "../measure/calibration";
import { SELF_SOURCE, type PageEntry } from "../../state/pageModelStore";
import { EMPTY_DOC_FLAGS, type DocFlags } from "../flags/flags";
import { EMPTY_DOC_LINKS, type DocLinks } from "../links/links";
import { EMPTY_DOC_SPACES, type DocSpaces } from "../spaces/spaces";
import { EMPTY_STITCH, type DocStitch } from "../pages/stitchDoc";
import type { Units } from "../settings/schema";
import { isEmptyLegend, type LegendConfig } from "../measure/legendPlace";
import { isEmptyHeaderFooter, type HeaderCtx, type HeaderFooterConfig } from "../headers/headers";
import { isEmptyWatermark, type WatermarkConfig } from "../watermark/watermark";
import { canonicalToUser, isIdentity, normalizeQuarter, type PdfBox } from "./pageTransform";
import { applyModel3DWindows, isModel3DWindow } from "../model3d/window";
import { addMarkupAnnotations, removeReplacedAnnotations } from "./pdfAnnots";
import { type ExportFonts } from "../fonts/prepareFace";
import { type Model3DPersistedState } from "../model3d/section";
import { MeasureDicts } from "./measureDict";
import type { AnnotDegrade } from "./pdfAnnots";
import { resolveLegend } from "../measure/legendMarkup";
import type { TakeoffAssembly } from "../measure/assemblies";

export interface ExportOptions {
  layers?: Layer[];
  activeLayerId?: string | null;
  calibration?: DocCalibration;
  pageModel?: PageEntry[];
  sources?: Record<string, ArrayBuffer>;
  pageLabels?: (string | null)[];
  flags?: DocFlags;
  markupOutput?: MarkupOutput;
  /** When `markupOutput === "content"`, persist tagged `/AmalgativeFlattened` streams + recovery JSON (`true`) or strip prior recovery (`false`). */
  recoverableFlatten?: boolean;
  /** Override the editable markups list stored in `amalgative-markups.json` (used by Flatten to keep only non-flattened markups editable). */
  payloadMarkups?: Markup[];
  links?: DocLinks;
  spaces?: DocSpaces;
  /**
   * Stitching regions, matchlines and pairings (§1742-1760).
   *
   * ⚠⚠ **This option did not exist, so a save-to-PDF DROPPED stitching** — the
   * other half of the defect whose sidecar half was `parseMarkupsPayload` never
   * reading the key. The gap was three deep and every layer compiled:
   * `MarkupsPayload.stitch` is optional (a file written before the key existed
   * has none), there was nothing here to pass, and `attachPayload`'s two call
   * sites did not name it. ✅ Measured on real exported bytes read back with
   * pdf.js — the region did not survive.
   */
  stitch?: DocStitch;
  /** Saved 3D viewpoints, section cuts, and camera projection mode keyed by model label. */
  model3d?: Model3DPersistedState;
  /** XFDF passthrough vault (R5) — carried through a save so an imported third
   *  party's annotations survive reopening, not just the current session. */
  xfdfVault?: string[];
  /** Preserved quantity snapshots (manual & slip-sheet baselines). */
  quantitySnapshots?: import("../measure/quantityAudit").QuantitySnapshot[];
  /** The bookmark tree to bake as `/Outlines` (§1438-1462). `undefined` leaves
   *  the source document's own outline untouched; `[]` clears it. */
  bookmarks?: OutlineNode[] | null;
  /** Headers & Footers drawn onto every page this applies to (§267-271). */
  headerFooter?: HeaderFooterConfig | null;
  /**
   * The watermark drawn OVER every page it applies to.
   *
   * ⚠⚠ The `behind` path and its traps are in `docs/CONTENTS_PREPEND.md` — two
   * approaches that do not work, four traps, and why the oracle is RUN ORDER
   * rather than presence. The register no longer points anyone there.
   * ⚠ Over, never under — see `watermark/watermark.ts`. `pushOperators` appends,
   * so this cannot produce a background, and there is deliberately no flag
   * pretending it could.
   */
  watermark?: WatermarkConfig | null;
  /** Per-page token values; the engine never reads a store or the clock. */
  headerCtx?: (page: number) => HeaderCtx;
  /** §141 — the placed Dynamic Legend, or null. Rows are computed here from
   *  `markups`, so the export cannot disagree with the on-screen aid. */
  legend?: LegendConfig | null;
  /** Scale + units the legend's totals are formatted in. */
  legendCtx?: { calibration?: ScaleCalibration; units: Units };
  /** Resolved takeoff assemblies for live assembly summary rows inside placed legends. */
  assemblies?: readonly TakeoffAssembly[];
  /**
   * Display units for measurement labels baked into page CONTENT — the FLATTEN
   * answer to "does the number go in the paper?", and the switch that turns it
   * on.
   *
   * ⚠⚠ **Absent means no labels, and that is the safe answer rather than a
   * missing feature.** A round-trip save deliberately leaves the value out: the
   * markup also rides in the embedded JSON and stays live, so ink saying `42'-6"`
   * beside a mark the reader can recalibrate is a second, silently stale copy.
   * A flatten has no such second copy — the markup leaves the scene and the ink
   * is the only record left of what was measured — so `flattenDocument` passes
   * this and an ordinary export does not.
   *
   * ⚠ Guessing a default would be worse than drawing nothing, for the reason
   * `drawLegendOn` already states about the legend: a sheet reading "40 SF"
   * where it means square metres is not recoverable by looking at it.
   *
   * ⚠ Read only on the CONTENT path. `markupOutput: "annotations"` never
   * reaches the baker, so setting this on an ordinary save changes nothing.
   */
  units?: Units;
  /**
   * Called once per markup the draw path could not bake into page CONTENT.
   *
   * ⚠ A sink rather than a richer return type, deliberately: changing
   * `Promise<Uint8Array>` would churn every caller to report a condition that is
   * latent. Callers that can tell the user opt in; the rest are untouched.
   * ⚠ **CONTENT only.** The ANNOTATIONS path degrades separately and reports
   * through `onAnnotationDegrade` below — see the note there for why the two are
   * not one callback.
   */
  onUndrawable?: (m: Markup) => void;
  /**
   * Called once per markup that did not survive the ANNOTATIONS path intact —
   * either dropped entirely (`unmeasurable`) or written without an `/AP`
   * (`no-appearance`). See `AnnotDegrade`.
   *
   * ⚠ Separate from `onUndrawable`, not merged with it: in `"both"` mode a
   * markup travels both paths, so one sink would report it twice for two
   * different reasons. ⚠ Fires only when annotations are actually written —
   * `markupOutput: "content"` never reaches this path.
   */
  onAnnotationDegrade?: (m: Markup, reason: AnnotDegrade) => void;
  /**
   * `spec.md` §62.3 — embed each text markup's OWN font from this computer, and
   * report every one that fell back to a StandardFont. Absent: StandardFonts only,
   * as before §62 (tests, and any caller with no font source).
   */
  fonts?: ExportFonts;
}

/** Each placed legend, copied with its rows resolved live against the whole list. */
function withLiveLegends(
  markups: Markup[],
  calibration: DocCalibration,
  units: Units | null,
  assemblies?: readonly TakeoffAssembly[],
): Markup[] {
  if (!markups.some((m) => m.type === "legend")) return markups;
  return markups.map((m) =>
    m.type === "legend"
      ? ({ ...m, resolvedLegend: resolveLegend(m, markups, (p) => resolveCalibration(calibration, p), units, assemblies) } as Markup)
      : m,
  );
}

export async function exportAnnotatedPdf(
  pdfBytes: ArrayBuffer,
  markups: Markup[],
  opts: ExportOptions = {},
): Promise<Uint8Array> {
  // ⚠ Destructured with the SAME names and the SAME defaults the nineteen
  // positional parameters carried, so the body below is untouched by the move
  // to an options object — which is what made the change reviewable.
  const {
    layers = [],
    activeLayerId = null,
    calibration = EMPTY_CALIBRATION,
    pageModel,
    sources = {},
    pageLabels,
    flags = EMPTY_DOC_FLAGS,
    markupOutput = "annotations",
    recoverableFlatten,
    payloadMarkups: payloadMarkupsOverride,
    links = EMPTY_DOC_LINKS,
    spaces = EMPTY_DOC_SPACES,
    stitch = EMPTY_STITCH,
    model3d,
    xfdfVault = [],
    quantitySnapshots,
    bookmarks,
    headerFooter,
    watermark,
    headerCtx,
    legend,
    legendCtx,
    assemblies,
    units,
    onUndrawable,
    onAnnotationDegrade,
    fonts: exportFonts,
  } = opts;
  /**
   * §62.3 — the computer's fonts go into the PAGE only when markups are drawn onto
   * it. ⚠⚠ In "annotations" mode the page path draws no markup text, and embedding
   * there anyway left an UNUSED font file in every export — which also let a test
   * pass when the appearances never received the font (mutation, 2026-09-17).
   * The annotations path embeds per appearance (`pdfAnnots`).
   */
  const pageFonts = markupOutput !== "annotations" ? exportFonts : undefined;
  /**
   * The label each measurement bakes, or an empty map when nothing should.
   *
   * ⚠ Built ONCE for the whole export rather than per page: `measureLabelText`
   * resolves the region → page → document calibration cascade per markup, and
   * doing that inside the draw loop would repeat it on every page of a set.
   */
  /**
   * ⚠⚠⚠ **3D MODEL WINDOWS COME OUT OF `markups` HERE, BEFORE ANYTHING READS
   * IT — AND LEAVING THEM IN DESTROYS THE FILE.**
   *
   * A `model3d` markup's `id` IS the source annotation's `/NM` (R4). So if one
   * reaches `addMarkupAnnotations`, `keptAfterReplacing` drops the real
   * `/RichMedia` or `/3D` annotation from `/Annots` on the grounds that a markup
   * now represents it — and the writer, which has no arm for `model3d`, writes
   * nothing back. The window, its asset name tree and its model stream are gone
   * on an ordinary Save, with every gate green.
   *
   * ⚠ The same reassignment also keeps them out of `attachPayload`, which is
   * required rather than incidental: a window is DERIVED from the annotation's
   * `/Rect` and re-read on every open (`engine/model3d/window.ts`). Persisting a
   * second copy would create two opinions about where a window is and nothing
   * able to reconcile them.
   *
   * ⚠⚠ **A REASSIGNMENT RATHER THAN A RENAMED LOCAL, DELIBERATELY.** `markups`
   * is read by `byPage`, `embedImages`, `embedTextFonts`, `drawPageMarkups`,
   * `measureLabels`, `drawLegendOn` and `attachPayload` on two separate branches.
   * Filtering into a new name would leave every one of those to be found by
   * hand, and the one that was missed would be the one that deletes the model.
   * `window.export.test.ts` mutation-proves this line by removing it.
   */
  const model3dWindows = markups.filter(isModel3DWindow);
  if (model3dWindows.length) markups = markups.filter((m) => !isModel3DWindow(m));
  /*
   * §141 — placed legends get their rows HERE, live, on a working copy each draw path reads
   * (the flattened page, the annotation appearance). ⚠⚠ The PROJECT PAYLOAD is written from
   * `payloadMarkups`: a legend's rows are never stored (`measure/legendMarkup.ts`), and a
   * payload carrying `resolvedLegend` would freeze them.
   * ⚠⚠ Captured AFTER the model-window filter above, not at the top of the function: the
   * first version took it first and put 3D windows BACK into the payload, which
   * `window.export.test.ts` caught ("the /Rect is the only truth").
   */
  const payloadMarkups = payloadMarkupsOverride ?? markups;
  markups = withLiveLegends(markups, calibration, legendCtx?.units ?? null, assemblies);

  const measureLabels = new Map<string, MeasureLabelText>();
  if (units) {
    for (const m of markups) {
      const t = measureLabelText(m, calibration, units);
      if (t) measureLabels.set(m.id, t);
    }
  }
  const selfDoc = await PDFDocument.load(pdfBytes);
  // ⚠ ONE per export, so 21 measurements on a sheet share one /Measure object
  // exactly as Revu does (§5.1) rather than writing 21 copies of the same scale.
  const selfMeasure = new MeasureDicts(selfDoc);

  // Markups grouped by their logical page index (drawn onto that output page).
  const byPage = new Map<number, Markup[]>();
  for (const m of markups) {
    const list = byPage.get(m.page);
    if (list) list.push(m);
    else byPage.set(m.page, [m]);
  }

  // A trivial identity model (self pages, in order, no rotation, no blanks) means
  // no page-management edits — keep the ORIGINAL document and draw in place, so
  // single-PDF saves preserve every document-level feature (OCGs, outlines, form
  // fields, named dests) that a copyPages rebuild would drop.
  const isTrivial =
    !pageModel ||
    (pageModel.length === selfDoc.getPageCount() &&
      pageModel.every(
        (e, i) => !e.blank && e.source === SELF_SOURCE && e.sourceIndex === i && e.rotate === 0,
      ));

  if (isTrivial) {
    const fonts = await embedTextFonts(selfDoc, markups, pageFonts);
    const font = fonts.regular;
    const images = await embedImages(selfDoc, markups);
    const pages = selfDoc.getPages();
    // Crops first, and over the whole model rather than `byPage`: a cropped
    // sheet with no markups on it still has to export cropped, and every crop
    // must be set before that page's markups draw (see bakeCrop).
    if (pageModel) {
      for (let i = 0; i < pageModel.length; i++) {
        const crop = pageModel[i]?.crop;
        const page = pages[i];
        if (crop && page) bakeCrop(page, crop, page.getRotation().angle);
      }
    }
    // ⚠ Headers walk EVERY page, not `byPage` — a header belongs on pages that
    // carry no markups just as much as on ones that do. Drawing it inside the
    // markup loop would put it only where someone happened to annotate.
    if (headerFooter && !isEmptyHeaderFooter(headerFooter) && headerCtx) {
      pages.forEach((page, i) => drawHeaderFooter(page, headerFooter, headerCtx(i), font));
    }
    // ⚠ AFTER the header, and after nothing else matters — `pushOperators`
    // appends, so whatever is drawn last sits on top. A watermark that landed
    // under the page's own content would be a BACKGROUND, which this is not and
    // cannot be; see `watermark/watermark.ts`.
    if (!isEmptyWatermark(watermark)) {
      if (watermark!.behind) await stampWatermarkBehind(selfDoc, pages, watermark!);
      else pages.forEach((page, i) => drawWatermark(page, watermark!, i, font));
    }
    if (!isEmptyLegend(legend)) {
      pages.forEach((page, i) => drawLegendOn(page, i, legend!, markups, legendCtx, font));
    }
    // Grouped per page so each page's canonical→user matrix is emitted once,
    // around only that page's markups.
    for (const [index, pageMarkups] of byPage) {
      const page = pages[index];
      if (!page) continue;
      // In-place path: nothing rotates the page, so what it carries IS intrinsic.
      const rot = page.getRotation().angle;
      if (markupOutput !== "annotations")
        drawPageMarkups(
          page,
          pageMarkups,
          fonts,
          images,
          rot,
          onUndrawable,
          measureLabels,
          Boolean(recoverableFlatten),
        );
      if (markupOutput !== "content")
        await addMarkupAnnotations(selfDoc, page, pageMarkups,
          { matrix: matrixForPage(page, rot), onDegrade: onAnnotationDegrade, fonts: exportFonts,
            measure: { dicts: selfMeasure, calibration },
            measureLabels: measureLabels.size ? measureLabels : undefined });
      // ⚠⚠ FLATTEN. `addMarkupAnnotations` is what prunes a source annotation
      // the markup replaced, and it does not run here — so a markup imported
      // from this file's own annotation was baked into the content while the
      // annotation stayed, and the sheet drew it twice. Pruning is still needed
      // even though nothing is written.
      else removeReplacedAnnotations(selfDoc, page, pageMarkups);
    }
    await writeLinks(selfDoc, selfDoc.getPages(), links, spaces);
    bakePageLabels(selfDoc, pageLabels);
    bakeOutlines(selfDoc, bookmarks);
    await attachPayload(selfDoc, { markups: payloadMarkups, layers, activeLayerId, calibration, flags, links, spaces, stitch, ...(model3d ? { model3d } : {}), xfdfVault, ...(quantitySnapshots?.length ? { quantitySnapshots } : {}), headerFooter, watermark });
    if (markupOutput === "content") {
      if (recoverableFlatten === true) {
        const prev = await readFlattenRecovery(pdfBytes);
        await attachFlattenRecovery(selfDoc, [...(prev?.markups ?? []), ...markups]);
      } else if (recoverableFlatten === false) {
        stripFlattenRecovery(selfDoc);
      }
    }
    // The window rects, written onto the annotations the file already owns.
    applyModel3DWindows(selfDoc, model3dWindows);
    return await selfDoc.save();
  }

  const model = pageModel!;
  const out = await PDFDocument.create();
  // ⚠ A PDFRef belongs to ONE document, so the rebuild path needs its own
  // cache — sharing `selfMeasure` here would write a reference into a document
  // that has no such object.
  const outMeasure = new MeasureDicts(out);
  const fonts = await embedTextFonts(out, markups, pageFonts);
  const font = fonts.regular;
  const images = await embedImages(out, markups);

  // Lazily load + cache each external source doc (combine); "self" is preloaded.
  const loaded = new Map<string, PDFDocument>([[SELF_SOURCE, selfDoc]]);
  const sourceDoc = async (id: string): Promise<PDFDocument | null> => {
    if (loaded.has(id)) return loaded.get(id)!;
    const bytes = sources[id];
    if (!bytes) return null;
    const d = await PDFDocument.load(bytes);
    loaded.set(id, d);
    return d;
  };

  // NOTE: `hidden` (markup or layer) is a live canvas view toggle only — a
  // saved/exported PDF includes ALL markups (hidden ones drawn too). Honoring
  // hidden/printable is a print-time concern for the future print subsystem.
  for (let i = 0; i < model.length; i++) {
    const entry = model[i];
    let page: PDFPage;
    // The source page's own /Rotate, captured BEFORE the model's rotation is
    // baked on — markups are authored in the intrinsic frame (see drawPageMarkups).
    let intrinsicRotation = 0;
    if (entry.blank) {
      page = out.addPage([entry.blank.width, entry.blank.height]);
    } else {
      const srcDoc = await sourceDoc(entry.source);
      if (!srcDoc || entry.sourceIndex < 0 || entry.sourceIndex >= srcDoc.getPageCount()) {
        // Missing source (should not happen) — fall back to a blank so page
        // indices (and markup attachment) stay aligned.
        page = out.addPage();
      } else {
        const [copied] = await out.copyPages(srcDoc, [entry.sourceIndex]);
        out.addPage(copied);
        page = copied;
        intrinsicRotation = page.getRotation().angle;
        if (entry.rotate) page.setRotation(degrees((intrinsicRotation + entry.rotate) % 360));
        if (entry.crop) bakeCrop(page, entry.crop, intrinsicRotation);
      }
    }
    // Every page, markups or not — see the note on the in-place path.
    if (headerFooter && !isEmptyHeaderFooter(headerFooter) && headerCtx)
      drawHeaderFooter(page, headerFooter, headerCtx(i), font);
    // ⚠ The `behind` pass runs once over every page AFTER this loop — a
    // per-page embed would rebuild an identical form for each sheet.
    if (!isEmptyWatermark(watermark) && !watermark!.behind) drawWatermark(page, watermark!, i, font);
    if (!isEmptyLegend(legend)) drawLegendOn(page, i, legend!, markups, legendCtx, font);
    const pageMarkups = byPage.get(i);
    if (pageMarkups) {
      if (markupOutput !== "annotations")
        drawPageMarkups(
          page,
          pageMarkups,
          fonts,
          images,
          intrinsicRotation,
          onUndrawable,
          measureLabels,
          Boolean(recoverableFlatten),
        );
      if (markupOutput !== "content")
        await addMarkupAnnotations(out, page, pageMarkups, {
          matrix: matrixForPage(page, intrinsicRotation),
          onDegrade: onAnnotationDegrade,
          fonts: exportFonts,
          measure: { dicts: outMeasure, calibration },
          measureLabels: measureLabels.size ? measureLabels : undefined,
        });
      // ⚠⚠ FLATTEN — see the in-place path above. Both branches need it, and
      // only one of them having it would make the bug depend on whether the
      // export happened to take the rebuild path.
      else removeReplacedAnnotations(out, page, pageMarkups);
    }
  }

  /*
   * ⚠ The `behind` pass runs ONCE, over the finished page list, rather than
   * inside the loop above: the embedded form is cached by page size, and a
   * per-page embed would do a full save-and-load per sheet to build 86 identical
   * forms on the bid set. It runs here, after every page exists and after any
   * crop or rotation, so the canonical frame it measures is the final one.
   */
  if (!isEmptyWatermark(watermark) && watermark!.behind)
    await stampWatermarkBehind(out, out.getPages(), watermark!);

  await writeLinks(out, out.getPages(), links, spaces);
  bakePageLabels(out, pageLabels);
  bakeOutlines(out, bookmarks);
  reattachAcroForm(out);
  await attachPayload(out, { markups: payloadMarkups, layers, activeLayerId, calibration, flags, links, spaces, stitch, ...(model3d ? { model3d } : {}), xfdfVault, ...(quantitySnapshots?.length ? { quantitySnapshots } : {}), headerFooter, watermark });
  if (markupOutput === "content") {
    if (recoverableFlatten === true) {
      const prev = await readFlattenRecovery(pdfBytes);
      await attachFlattenRecovery(out, [...(prev?.markups ?? []), ...markups]);
    } else if (recoverableFlatten === false) {
      stripFlattenRecovery(out);
    }
  }
  // ⚠ AFTER `copyPages`: a ref captured before the copy is stale, which is why
  // `applyModel3DWindows` matches on `/NM` and not on a reference.
  applyModel3DWindows(out, model3dWindows);
  return await out.save();
}

/**
 * Finish a PAGE SUBSET — re-apply the links, page labels and embedded payload
 * that building one throws away (defect 31).
 *
 * ⚠⚠ **`PDFDocument.create()` + `copyPages` carries page CONTENT and nothing
 * else.** No embedded `.amed` payload, no `/Link` annotations, no page labels, no
 * outline. So Extract Pages and Split Document produced files that were ink and
 * paper — every Flag, Place, hyperlink, Space and stitching region gone, silently
 * — and passing the data to the exporter *before* the subset was taken would not
 * have helped, because the subset is what drops it.
 *
 * ⚠ The caller must have run `remapToPageSubset` first: the page indices in `p`
 * are the SUBSET's, and writing a payload whose pages point past the end of the
 * file is the same defect with more steps.
 *
 * ⚠ Bakes no ink. The markups are already in the copied page content; this adds
 * the live copies and the annotations, which is exactly the state a plain Save
 * leaves a file in, so an extracted file reopens like a saved one.
 */
export async function finishPageSubset(
  bytes: Uint8Array,
  p: MarkupsPayload,
  pageLabels?: (string | null)[],
): Promise<Uint8Array> {
  const out = await PDFDocument.load(bytes);
  await writeLinks(out, out.getPages(), p.links, p.spaces);
  bakePageLabels(out, pageLabels);
  reattachAcroForm(out);
  await attachPayload(out, p);
  return await out.save();
}

/**
 * Draw a page's markups in CANONICAL coordinates.
 *
 * Canonical space is anchored to the page as pdf.js renders it — the **CropBox**,
 * at the page's total rotation — while pdf-lib writes into raw user space. Where
 * those differ, every markup would bake out displaced (and, on a rotated page,
 * turned). So the page's canonical→user matrix is concatenated onto its content
 * stream once, and the markups are then drawn exactly as authored.
 *
 * The matrix is rigid (|det| = 1), so stroke widths and text sizes are unaffected;
 * `drawMarkup` needs no knowledge of any of this. When the matrix is the identity
 * — an origin CropBox with no rotation, i.e. every file we had before — nothing is
 * emitted at all, so those outputs are unchanged.
 *
 * `intrinsicRotation` is the SOURCE page's own `/Rotate`, deliberately NOT
 * including any rotation the page model adds. The viewport treats a model
 * rotation as a pure screen-space affine and hands markups back in the page's
 * intrinsic frame (`pageOrient` in Viewport.tsx un-swaps it), and the baked
 * `/Rotate` then turns markup and content together — so folding the delta in here
 * would rotate the markups twice.
 *
 * See `pageTransform.ts` for the mapping and how it was verified against pdf.js.
 */

/** How markups are written into a saved PDF (settings.pdfMarkupOutput).
 *  Defaults to `annotations`: Revu and Acrobat are annotation-native, and
 *  writing content as well leaves an un-deletable flattened copy under every
 *  markup. See the setting's doc comment. */
export type MarkupOutput = "both" | "annotations" | "content";

function drawPageMarkups(
  page: PDFPage,
  pageMarkups: Markup[],
  fonts: TextFonts,
  images: Map<string, PDFImage>,
  intrinsicRotation: number,
  /** Called for each markup the draw path could not bake — see `draw` below. */
  onUndrawable?: (m: Markup) => void,
  /** Dimension labels to bake, by markup id. Empty for an ordinary export —
   *  see `ExportOptions.units` for why that is the default. */
  measureLabels?: Map<string, MeasureLabelText>,
  tagFlattened = false,
): void {
  // Attached leaders resolve against the page's own markups, so a baked leader
  // ends on the cloud exactly as the canvas draws it. Connector LINES resolve
  // the same way, up front, so the rest of this function sees drawn geometry.
  pageMarkups = resolveConnectors(pageMarkups);
  const byId = new Map(pageMarkups.map((k) => [k.id, k]));
  const resolveMarkup = (id: string) => byId.get(id);
  if (!pageMarkups.length) return;
  if (tagFlattened) {
    page.node.normalize();
    const stream = (
      page as unknown as { getContentStream(useExisting?: boolean): { dict: PDFDict } }
    ).getContentStream(false);
    stream.dict.set(PDFName.of(FLATTENED_STREAM_KEY), PDFBool.True);
  }
  const cb = page.getCropBox();
  const box: PdfBox = { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
  const matrix = canonicalToUser(box, normalizeQuarter(intrinsicRotation));

  /**
   * ⚠⚠ **One markup the draw path cannot handle must not sink the whole save.**
   * The ANNOTATIONS path has said so for a while — `pdfAnnots.ts`'s
   * `buildAppearance` wraps its draw and degrades to "no appearance" — but this,
   * the CONTENT (flatten) path, had no guard at all, so a single throw escaped
   * `exportAnnotatedPdf` and the document could not be saved in any form.
   * Measured: a `lengthdim` whose `offset` is missing makes `lengthDimPoints`
   * return NaN and `drawLine` throw, taking the export with it.
   *
   * ⚠ Latent rather than live: every one of the 21 types in the model bakes ink
   * from a well-formed stub, so nothing reachable through the UI is known to
   * throw here. It is closed for the same reason the per-page import walk was —
   * this codebase has already paid for this exact shape, and `buildAppearance`'s
   * own comment is the statement of the rule this violated.
   *
   * ⚠ **It degrades SILENTLY, and that is a known gap, not a decision to
   * imitate.** The import path names what it dropped (`perPage.ts` returns
   * `failedPages`, and the caller lists them); this cannot, because
   * `drawPageMarkups` returns void several layers below the caller that owns the
   * user-facing message. Plumbing a report out is the follow-up.
   */
  const draw = (m: Markup): void => {
    try {
      drawMarkup(page, m, fonts, images, resolveMarkup, measureLabels?.get(m.id));
    } catch {
      // This markup is missing from the flattened output; the rest still bake.
      // ⚠ REPORTED, not swallowed: a silent omission reads as success on an
      // operation nobody can check by looking — the same reason the annotation
      // import names the pages it could not read.
      onUndrawable?.(m);
    }
  };
  if (isIdentity(matrix)) {
    for (const m of pageMarkups) draw(m);
    return;
  }
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix));
  for (const m of pageMarkups) draw(m);
  page.pushOperators(popGraphicsState());
}
