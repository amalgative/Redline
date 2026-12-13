import { linkPiecesForPage } from "../engine/batch/linkPieces";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DockviewDefaultTab,
  DockviewReact,
  themeAbyss,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from "dockview-react";
import { MenuBar } from "./MenuBar";
import { PropertiesBar } from "./PropertiesBar";
import { StatusBar } from "./StatusBar";
import { ViewportPanel } from "./panels/ViewportPanel";
import { ToolsPanel } from "./panels/ToolsPanel";
import { ActivityBar } from "./panels/ActivityBar";
import { ACTIVITY_PANELS, isPanelEnabled } from "./panels/activityPanels";
import { PagesPanel } from "./panels/PagesPanel";
import { BookmarksPanel } from "./panels/BookmarksPanel";
import { LayersPanel } from "./panels/LayersPanel";
import { FolderPanel } from "./panels/FolderPanel";
import { AiPanel } from "./panels/AiPanel";
import { MeasurementsPanel } from "./panels/MeasurementsPanel";
import { PropertiesPanel } from "./panels/PropertiesPanel";
import { TakeoffHangerPanel } from "./panels/TakeoffHangerPanel";
import { StampCollectionPanel } from "./panels/StampCollectionPanel";
import { HistoryPanel } from "./panels/HistoryPanel";
import { FlagsPanel } from "./panels/FlagsPanel";
import { SearchPanel } from "./panels/SearchPanel";
import { SetsPanel } from "./panels/SetsPanel";
import { RedactionPanel } from "./panels/RedactionPanel";
import { LinksPanel } from "./panels/LinksPanel";
import { FormsPanel } from "./panels/FormsPanel";
import { SpacesPanel } from "./panels/SpacesPanel";
import { SignaturesPanel } from "./panels/SignaturesPanel";
import { PalettesPanel } from "./panels/PalettesPanel";
import { VersionPanel } from "./panels/VersionPanel";
import { Model3DPanel } from "./panels/Model3DPanel";
import { importDocumentLinks } from "../engine/links/importDocLinks";
import { adviseCommitBefore } from "../engine/version/cadence";
import { versionStoreFor } from "../engine/version/amedStore";
import { StitchingPanel } from "./panels/StitchingPanel";
import { CollabPanel } from "./panels/CollabPanel";
import { PlanroomPanel } from "./panels/PlanroomPanel";
import { BottomSheet } from "./panels/BottomSheet";
import { ShellContext, type PanelId, type ShellApi } from "./shell/ShellContext";
import { balancedFraction, toggledDirection, type SplitDirection } from "./shell/multiView";
import { gridPositions, type LayoutPreset } from "./shell/layouts";
import { SettingsPanel } from "./SettingsPanel";
import { CalibrationDialog } from "./CalibrationDialog";
import { NewPdfDialog } from "./NewPdfDialog";
import { createBlankPdf } from "../engine/export/newPdf";
import { ExtractPagesDialog } from "./ExtractPagesDialog";
import { OcrDialog } from "./OcrDialog";
import { ScanDialog } from "./ScanDialog";
import { describeSizing, scanToPdf, type ScanPage } from "../engine/scan/scanToPdf";
import type { ScanTarget } from "../engine/scan/pipeline";
import type { SheetSize } from "./ocrDialogModel";

/* ⚠ A stable identity: a fresh `new Map()` in the JSX would be a new prop every
   render, and the dialog's estimate memo would recompute on each one. */
const EMPTY_TEXT_CHARS: ReadonlyMap<number, number> = new Map<number, number>();
import { PageSetupDialog } from "./PageSetupDialog";
import { ExportFormatDialog, type ExportFormat } from "./ExportFormatDialog";
import { usePageSelectionStore } from "../state/pageSelectionStore";
import { selectedIndices } from "../engine/pages/pageSelection";
import { ReplacePagesDialog } from "./ReplacePagesDialog";
import { SplitDocumentDialog, type SplitMode } from "./SplitDocumentDialog";
import { NumberPagesDialog } from "./NumberPagesDialog";
import { CreatePageLabelsDialog, type LabelSource } from "./CreatePageLabelsDialog";
import { MultiplyDialog } from "./MultiplyDialog";
import { CompareDocumentsDialog } from "./CompareDocumentsDialog";
import { OverlayPagesDialog } from "./OverlayPagesDialog";
import { buildOverlayPdf } from "../engine/pages/overlay";
import { OptimizeDialog, type OptimizeMode } from "./OptimizeDialog";
import { StartScreen } from "./StartScreen";
import { PreflightDialog } from "./PreflightDialog";
import { PdfaDialog } from "./PdfaDialog";
import { EditTextDialog } from "./EditTextDialog";
import { EditParagraphDialog } from "./EditParagraphDialog";
import { applyParagraphEdit, isRagged, measureParagraphEdit, pickParagraphLine, selectionText } from "../engine/edit/editParagraphRun";
import { useEditParagraphStore, type ParagraphSelection } from "../state/editParagraphStore";
import { applyTextEdit, applyTextEditInFont, pickTextRun, suggestFamilies, undoTextEdit } from "../engine/edit/editTextRun";
import type { PageTextRun } from "../engine/edit/pageText";
import { VERSION } from "../version";
import { AccessibilityDialog } from "./AccessibilityDialog";
import { TaggedCopyDialog } from "./TaggedCopyDialog";
import { LegendMarkupDialog } from "./LegendMarkupDialog";
import { extractPages, splitByPageCount, splitByFileSize } from "../engine/export/pageOps";
import { describeSubsetLosses, remapToPageSubset } from "../engine/pages/pageSubset";
import { runBatch, runSlipSheet, summarize, type BatchFileResult, type BatchOp } from "../engine/batch/batch";
import { runBatchCompare, summarizeCompare } from "../engine/batch/batchCompare";
import { runBatchOverlay, summarizeOverlay } from "../engine/batch/batchOverlay";
import {
  macroBatchHost,
  macroBatchProblem,
  runMacroBatch,
  setMacroBatchHost,
  summarizeMacroBatch,
  type MacroBatchFileResult,
} from "../engine/batch/batchMacro";
import { parseMacro } from "../engine/macro/macro";
import { MacroRunnerDialog } from "./MacroRunnerDialog";
import { useLegendStore } from "../state/legendStore";
import { LegendDialog } from "./LegendDialog";
import { useRegistrationStore } from "../state/registrationStore";
import {
  buildSheetIndex, findSheetReferences, writeSheetLinks,
  type LinkHit, type SheetRef, type TextPiece,
} from "../engine/batch/batchLink";
import type { FlattenScope } from "../engine/flatten/flatten";
import { flattenDocument, unflattenDocument } from "../engine/flatten/flattenRun";
import { buildSummary, renderSummaryPdf, type SummaryOptions } from "../engine/export/summaryReport";
import { SummaryReportDialog } from "./SummaryReportDialog";
import { useHeaderFooterStore } from "../state/headerFooterStore";
import { HeaderFooterDialog } from "./HeaderFooterDialog";
import { useWatermarkStore } from "../state/watermarkStore";
import { WatermarkDialog } from "./WatermarkDialog";
import { SecurityDialog } from "./SecurityDialog";
import { forgetStripWarning } from "../state/stripWarnStore";
import { encryptPdfBytes } from "../engine/security/encryptPdf";
import { headerCtxFor, legendCtxFor, resolveExportLabels, resolveSubsetLabels } from "../engine/export/exportContext";
import { FlattenDialog } from "./FlattenDialog";
import { CombineDialog } from "./CombineDialog";
import { combineDocuments as runCombineDocuments, type CombineOptions } from "../engine/documents/combine";
import { forgetDocumentState } from "../engine/documents/forgetDocument";
import { PrintDialog } from "./PrintDialog";
import { composeSetForPrint, runPrintJob, spoolComposedFiles } from "../engine/print/printRun";
import { describeCollation } from "../engine/sets/printSet";
import { isRightsManaged, rightsManagedReason, securityHandlerOf } from "../engine/documents/encryption";
import { useSetsStore } from "../state/setsStore";
import type { PrintJob } from "../engine/print/job";
import { BatchDialog, type BatchKind } from "./BatchDialog";
import { PdfJsRenderer } from "../engine/render/PdfJsRenderer";
import {
  amedEmbedPdf,
  amedLoadDoc,
  amedLoadPdf,
  amedOpen,
  amedSaveDoc,
  arrayBufferToBase64,
  base64ToArrayBuffer,
  pickDocumentSource,
  pickSavePdf,
  pickSaveDirectory,
  pickTextFile,
  readPdfBytes,
  saveTextViaPicker,
  sidecarPath,
  takePendingOpens,
  onOpenWith,
  settingsLoad,
  settingsSave,
  profilesLoad,
  profilesSave,
  recentLoad,
  recentSave,
  sessionLoad,
  sessionSave,
  writeFileBytes,
  hasTauri,
  pickDocuments,
  signDocument,
  timestampDocument,
  addLtv,
} from "../ipc/commands";
import { exportAnnotatedPdf, finishPageSubset, parseMarkupsPayload, MARKUPS_FORMAT_VERSION, type MarkupsPayload } from "../engine/export/exportPdf";
import { summarizeDegrades } from "../engine/export/degradeSummary";
import { summarizeFontFallbacks } from "../engine/fonts/fontFallbackSummary";
import type { FontFallback } from "../engine/fonts/prepareFace";
import { exportFontsNow, pdfaFontSourceNow, useFontStore } from "../state/fontStore";
import type { AnnotDegrade } from "../engine/export/pdfAnnots";
import { serializeMarkups, MARKUPS_EXPORT_META, type MarkupsExportFormat } from "../engine/export/markupsExport";
import { AddMarkupsCommand } from "../engine/commands/markupCommands";
import { AddMarkupCommand, ModifyMarkupsCommand } from "../engine/commands/markupCommands";
import { SpellCheckDialog } from "./SpellCheckDialog";
import { allTargets } from "../engine/spell/targets";
import { scanFormFields } from "../engine/forms/formScan";
import { setFieldValues } from "../engine/forms/formValues";
import { areaFromFill, gapClosePixels, runDynamicFill, spaceFromFill } from "../engine/measure/dynamicFillRun";
import { FILL_FAILURE_TEXT } from "../engine/measure/dynamicFill";
import { CUTOUT_PROBLEM_TEXT, cutoutProblem, ellipseRing } from "../engine/measure/cutouts";
import { cutoutDisabledBy } from "../engine/measure/cutoutDisabled";
import { SUBJECT } from "../engine/tools/tools";
import { resolveToolStyle } from "../engine/settings/schema";
import type { Layer } from "../engine/scene/layer";
import { conductor } from "../engine/conductor/conductor";
import { registerConductorActions } from "../engine/conductor/actions";
import { useCalibrationStore } from "../state/calibrationStore";
import { hasCalibrationState } from "../engine/measure/calibration";
import { REAL_UNIT_BY_SYMBOL } from "../engine/measure/units";
import { useFlagsStore } from "../state/flagsStore";
import { useLinksStore } from "../state/linksStore";
import { useSpacesStore } from "../state/spacesStore";
import { SpacesCommand } from "../engine/commands/spaceCommands";
import { LinksCommand } from "../engine/commands/linkCommands";
import { useStitchStore } from "../state/stitchStore";
import { isEmptyStitch, nextMatchlineName } from "../engine/pages/stitchDoc";
import { EMPTY_DOC_SPACES, isEmptyDocSpaces, nextSpaceColor, nextSpaceName } from "../engine/spaces/spaces";
import { EMPTY_DOC_LINKS, isEmptyDocLinks } from "../engine/links/links";
import { EMPTY_DOC_FLAGS, isEmptyDocFlags } from "../engine/flags/flags";
import { buildPageSpace } from "../engine/export/pageSpace";
import { exportXfdf, parseXfdf } from "../engine/export/xfdf";
import { useXfdfVaultStore } from "../state/xfdfVaultStore";
import { markupsFromAnnots } from "../engine/import/pdfAnnotImport";
import { find3DWindows, model3DWindowMarkups } from "../engine/model3d/window";
import { attachCustomCountSymbols, importAppearanceAnnots } from "../engine/import/stampImport";
import { enrichAnnot, readAnnotDicts, type AnnotDictInfo } from "../engine/import/annotDicts";
import { claimRewrittenAnnots } from "../engine/import/reimportGuard";
import { importEachPage } from "../engine/import/perPage";
import { currentOutline } from "../engine/bookmarks/outlineState";
import { startMcpBridge, stopMcpBridge } from "../engine/conductor/mcpBridge";
import { newId, markupBounds, type Markup } from "../engine/scene/markup";
import { docRegistry, ensurePageLabels, registerAuxSource, exportSourcesFor, sourceRendererFor, replaceDocumentBytes, type DocRuntime } from "../engine/documents/registry";
import { eraseRegions, undoErase } from "../engine/edit/eraseRun";
import { pageSnapshotDataUrl } from "../engine/pages/pageSnapshot";
import { runOcr, describeOcr, trimmedChars } from "../engine/ocr/pipeline";
import { deskewAsync, detectSkewAsync } from "../engine/ocr/worker";
import { worthCorrecting } from "../engine/ocr/pageSkew";
import { appendTextLayer } from "../engine/ocr/textLayer";
import { ocrEngine, ocrPage, type OcrEngineReport } from "../ipc/commands";
import { ThumbnailCache } from "../engine/render/ThumbnailCache";
import { history } from "../engine/commands/history";
import { parseSettingsChecked, type Edge, type LayoutSettings } from "../engine/settings/schema";
import { bootLoad, bootMessage, bootWarnings, mayOverwrite } from "../engine/settings/bootLoad";
import { applyTheme, resolveTheme } from "../theme/themes";
import { setGrip, setSelectionColor } from "../engine/render/renderStyle";
import { sceneOf, useSceneStore } from "../state/sceneStore";
import { useDocumentsStore } from "../state/documentsStore";
import { isPdfStale, isUnsaved, noteSaved, notePdfSaved } from "../engine/documents/unsaved";
import { useSaveHealthStore, saveFailureMessage, saveFailureTooltip } from "../state/saveHealthStore";
import { uniqueDocumentName } from "../engine/documents/uniqueName";
import { discardQuestion, type StrandedDoc } from "../engine/documents/discardQuestion";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { usePageModelStore, identityModel, resolvePageEntry, resolvePageLabel } from "../state/pageModelStore";
import { normalizeCrop } from "../engine/pages/crop";
import { makeBlankThumb } from "../engine/render/blankPage";
import { useSettingsStore } from "../state/settingsStore";
import { useProfilesStore, type ProfilesFile } from "../state/profilesStore";
import { useRecentFilesStore, type RecentFile } from "../state/recentFilesStore";
import { resolveBrowserOpen } from "../ipc/browserOpen";
import { saveHintOnce } from "../ipc/browserFiles";
import { FileChooser } from "./common/FileChooser";
import { fileDialogShowing } from "./common/fileDialogRequest";
import { chooserFs } from "../ipc/chooserFs";
import { ChooserThumbnail, type ThumbnailText } from "./common/ChooserThumbnail";

/**
 * ⚠⚠ **Redline's words for the portable thumbnail.**
 *
 * `ChooserThumbnail` is byte-identity gated against Draft's copy (`chooserDrift`
 * in both repos), so it may import nothing outside `ui/common` — a string
 * catalogue least of all. Draft supplies these from its catalogue; Redline has
 * no catalogue yet, so they are LITERALS here.
 *
 * ⚠ That is the point of the contract rather than a shortcut: the portable file
 * is identical in both repos and each host answers for its own words. When
 * Redline gains an i18n layer, only this object changes.
 */
const THUMBNAIL_TEXT: ThumbnailText = {
  previewUnavailable: "Preview unavailable",
  noPreview: "No preview",
  previousPage: "Previous page",
  nextPage: "Next page",
  previewZoom: "Preview zoom",
  fit: "Fit",
  noNamedPreview: (label) => `No ${label} preview`,
};
import { pdfThumbnail } from "../ipc/pdfThumbnail";
import { useSessionStore } from "../state/sessionStore";
import { parseSession, serializeSession } from "../engine/documents/session";
import { useSecretsStore } from "../state/secretsStore";
import { installTauriAiHost } from "../engine/ai/tauriHost";
import { installBrowserAiHost } from "../engine/ai/browserHost";
import { sessionPreApproved, useAiApprovalStore } from "../state/aiApprovalStore";
import { useCollabStore } from "./useCollabSession";
import { useAiPanelStore } from "../state/aiPanelStore";
import { ApprovalDialog } from "./ai/ApprovalDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { PasswordDialog } from "./PasswordDialog";
import { DocusignSendDialog } from "./DocusignSendDialog";
import { SignDocumentDialog } from "./SignDocumentDialog";
import { ManageDigitalIdsDialog } from "./ManageDigitalIdsDialog";
import { SignatureBanner } from "./SignatureBanner";
import { readSignatureWidgets } from "../engine/sign/signatures";
import { describeSkew, detectPageSkew } from "../engine/ocr/pageSkew";
import { askPassword, usePasswordStore } from "../state/passwordStore";
import { setAiHost } from "../engine/ai/runtime";
import { useAppStore } from "../state/store";
import { useLayoutStore } from "../state/layoutStore";
import { bus, type AppEvents } from "../ipc/bus";
import { confirmAction, useConfirmStore } from "../state/confirmStore";
import { useUpdaterStore } from "../state/updaterStore";
import { UpdatePanel } from "../updater/ui/UpdatePanel";
import { currentAuthor } from "../state/authorStore";
import { startMarkupListMemory } from "./panels/markupListMemory";

const fileNameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * Resolve the per-logical-page labels to bake into /PageLabels on export, or
 * undefined when the doc has NO label overrides (so the source PDF's own labels
 * ride untouched). When any override exists, returns a full array — override ??
 * source label ?? (page number) per page — fetching the source labels lazily.
 */

/**
 * Per-page CropBox + `/Rotate` for the pages a document's markups sit on, as the
 * `PageSpace` lookup XFDF export needs to map canonical → PDF user space.
 * Resolves each LOGICAL page through the page model first, so a reordered or
 * combined document reads the right sheet. Pages whose geometry can't be
 * fetched are simply absent → identity, which is right for an origin-CropBox,
 * unrotated page.
 */

/**
 * Import a document's own PDF annotations — what a sheet marked up in Revu or
 * Acrobat carries — as editable markups, in the background so opening stays
 * fast on a large set.
 *
 * `known` is the set of markup ids the embedded payload already restored.
 *
 * Our own saved files carry BOTH the payload and the annotations written from it,
 * describing the same markups — so this only works because each annotation's
 * `/NM` is readable (`readAnnotDicts`, since pdf.js drops it). Matching on that
 * is what separates "the annotation for a markup I already have" from "a markup
 * a reviewer added in Revu", and therefore what lets a review come BACK into a
 * file we saved instead of doubling every markup.
 */
async function importPdfAnnotations(
  docId: string,
  renderer: PdfJsRenderer,
  pageCount: number,
  payloadMarkups: readonly Markup[],
  layerId: string | null,
): Promise<{
  added: number;
  skipped: { subtype: string; count: number }[];
  reclaimed: number;
  failedPages: readonly number[];
}> {
  if (!renderer.getPageAnnotations) return { added: 0, skipped: [], reclaimed: 0, failedPages: [] };
  const known = new Set(payloadMarkups.map((m) => m.id));
  /** Markups recognised as ours only because another editor stripped `/NM`. */
  let reclaimed = 0;
  let added = 0;
  const skipped = new Map<string, number>();
  /** pdf.js ids of annotations that became markups — hidden from the raster. */
  const consumed = new Set<string>();
  /** The page scale the file itself records, if any (see below). */
  // Derived from the reader rather than restated, so a new field there (the
  // fraction precision was one) can't go silently unused here.
  let scaleFromFile: AnnotDictInfo["scale"] | undefined;
  // /NM + /Subj come from the dictionaries; pdf.js surfaces neither.
  const rt = docRegistry.get(docId);
  const dicts = rt ? await readAnnotDicts(rt.pdfBytes).catch(() => new Map()) : new Map();
  // Every `/NM` the FILE carries. An imported markup whose id is absent from
  // this set came from an annotation with no `/NM` at all — which is the signal
  // `reimportGuard` needs, and it cannot be recovered from the markup alone
  // (a missing `/NM` yields a fresh uuid, indistinguishable from a real one).
  const namesInFile = new Set<string>(
    [...(dicts as Map<string, AnnotDictInfo>).values()]
      .map((d) => d.nm)
      .filter((n): n is string => !!n),
  );
  /**
   * **3D model windows** — `Feature_list.md:354`, second clause.
   *
   * ⚠⚠ **Derived with pdf-lib, NOT through pdf.js like every other annotation
   * here.** pdf.js models the subtypes it can draw; a `/RichMedia` or `/3D`
   * annotation is not among them, so `getPageAnnotations` is the wrong
   * instrument for this question and `find3DWindows` reads the dictionaries
   * directly. That also keeps the `skipped` census below honest — a window is
   * not an "unsupported subtype we dropped", it is content we now surface.
   *
   * ⚠⚠⚠ **These are DERIVED STATE and are never persisted.** The annotation's
   * own `/Rect` is the only copy another PDF viewer honours, so it is the single
   * source of truth; `exportAnnotatedPdf` keeps them out of the `.amed` payload
   * and writes a move back onto the annotation in place. Re-read on every open.
   * See `engine/model3d/window.ts` — and do NOT "fix" the fact that they are
   * absent from the payload.
   *
   * ⚠ `layerId: null` on purpose: a window belongs to the DOCUMENT, not to the
   * import layer. Putting it on one would let a layer toggle hide a frame the
   * file owns, and lock it out of the clause that says it must be movable.
   */
  const modelWindows = rt
    ? await find3DWindows(rt.pdfBytes)
        .then((w) => model3DWindowMarkups(w, { layerId: null }))
        .catch(() => [] as Markup[])
    : ([] as Markup[]);

  // ⚠⚠ ONE PAGE AT A TIME, and one page's failure costs that page only.
  // This used to accumulate every page into one array and insert once at the
  // end, so a single throw discarded the WHOLE document's markups — silently,
  // because the caller had no `.catch`. Measured blast radius: 49 markups on
  // FHES, 72 on BB_test, i.e. all of them. See `engine/import/perPage.ts`;
  // nothing in `fixtures/` actually throws today, so this is a latent gap closed
  // deliberately rather than a live bug fixed.
  const importPage = async (page: number): Promise<readonly Markup[]> => {
    const found: Markup[] = [];
    // ⚠ BEFORE the `raw.length` early return below: a page whose only
    // annotations are 3D has no pdf.js annotations at all, and returning early
    // would drop every window on it.
    for (const w of modelWindows) if (w.page === page && !known.has(w.id)) found.push(w);
    /**
     * ⚠⚠ **NO `.catch(() => [])` — A PAGE WE COULD NOT READ IS NOT A PAGE WITH
     * NO ANNOTATIONS.** `importEachPage` already has the right channel for this:
     * a throw here costs THIS page only, lands in `failedPages`, and the user is
     * told *"Could not read the annotations on page N — everything else was
     * imported."* The catch converted that into silence, and the reassurance in
     * that same sentence then covered a page it should have named.
     *
     * ⚠ `PdfJsRenderer.getPageAnnotations` already absorbs a malformed `/Annots`
     * array internally and returns `[]` — deliberately, so a bad annotation
     * cannot stop a document opening. What reaches here is `getPage` itself
     * failing, which is a broken page and worth saying out loud.
     */
    const raw = await renderer.getPageAnnotations!(page);
    if (!raw.length) return found;
    // Join by object reference — pdf.js's `id` IS that reference.
    const enriched = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      if (d?.scale && !scaleFromFile) scaleFromFile = d.scale;
      // ⚠⚠ This WAS a hand-written spread of eighteen named keys, and it had
      // fallen five behind `AnnotDictInfo` — every `/Amed*` model field plus
      // `strokeOpacity` and `borderWidth` were decoded and then dropped right
      // here. See `enrichAnnot`; the list is derived from the record now.
      return enrichAnnot(a, d);
    });
    /**
     * ⚠⚠⚠ **A FAILED GEOMETRY READ IS NOT AN ORIGIN CROPBOX.** `geometry: null`
     * makes `pdfAnnotImport` skip the user→canonical matrix entirely, so every
     * imported markup lands at its raw `/Rect` coordinates — correct on an
     * origin-CropBox page, and **displaced by the CropBox origin on a cropped
     * sheet**, where it enters the scene and is written on the next save.
     * Silently wrong, which is worse than absent: the page is now reported as
     * failed and its annotations are left drawn by the renderer instead.
     *
     * ⚠ `?.` stays and `?? null` stays. A renderer that does not IMPLEMENT
     * `pageGeometry` is a missing capability, not a failed read — same
     * distinction `forms/formScan.ts` already makes on the same call.
     */
    const geometry = (await renderer.pageGeometry?.(page)) ?? null;
    const res = markupsFromAnnots(enriched, page, {
      geometry: geometry ?? null,
      newId,
      layerId,
      fallbackAuthor: "Imported",
    });
    // Ours by /NM (the normal path), or ours-rewritten-by-another-editor (an
    // annotation whose /NM a third party destroyed — see `reimportGuard`).
    // ⚠ `consumed` is deliberately NOT narrowed for a claimed orphan: the
    // payload markup already draws that shape, so the annotation's baked raster
    // copy still has to stop being drawn or it shows twice. This is the same
    // pairing the /NM path has always used.
    const rewritten = claimRewrittenAnnots(res.markups, payloadMarkups, namesInFile);
    for (const m of res.markups) if (!known.has(m.id) && !rewritten.skip.has(m.id)) found.push(m);
    reclaimed += rewritten.claimed.length;
    for (const s of res.skipped) skipped.set(s.subtype, (skipped.get(s.subtype) ?? 0) + s.count);
    for (const id of res.consumed) consumed.add(id);

    // Counts drawn with a Revu "Custom" symbol keep their real artwork.
    if (rt?.pdfBytes) {
      const withSymbols = await attachCustomCountSymbols(rt.pdfBytes, enriched, res.markups, rasterizePdf)
        .catch(() => res.markups);
      for (let i = 0; i < res.markups.length; i++) {
        const better = withSymbols[i];
        if (better && better !== res.markups[i]) {
          const at = found.indexOf(res.markups[i]);
          if (at >= 0) found[at] = better;
        }
      }
    }

    // Annotations that are ONLY a picture (Stamps) can't be modelled, but their
    // appearance can be rasterized into an image markup — which is the
    // difference between "renders but can't be touched" and a real object.
    if (rt?.pdfBytes) {
      const ap = await importAppearanceAnnots(rt.pdfBytes, enriched, page, rasterizePdf, {
        geometry: geometry ?? null,
        layerId,
        fallbackAuthor: "Imported",
      }).catch(() => ({ markups: [], consumed: [] }));
      for (const m of ap.markups) if (!known.has(m.id)) found.push(m);
      for (const id of ap.consumed) {
        consumed.add(id);
        // It is no longer "not editable" — drop it from that report.
        const st = skipped.get("Stamp");
        if (st) st > 1 ? skipped.set("Stamp", st - 1) : skipped.delete("Stamp");
      }
    }
    return found;
  };
  const { failedPages } = await importEachPage(
    pageCount,
    () => !!docRegistry.get(docId),
    importPage,
    (_page, items) => {
      useSceneStore.getState().insertMarkups(docId, items as Markup[]);
      added += items.length;
    },
  );
  // pdf.js bakes annotation appearances into the page raster, so anything we
  // just turned into a markup has to stop being drawn by the renderer or it
  // shows twice — most visibly as a FreeText appearing in its own /AP colour
  // AND in ours. Annotations we could NOT import stay visible deliberately.
  // Adopt the file's own scale if we have none. Revu records it per measurement
  // in /Measure; without it every imported takeoff renders "uncalibrated" and
  // shows no quantity, which reads as data loss even though the geometry is fine.
  if (scaleFromFile && docRegistry.get(docId)) {
    const cal = useCalibrationStore.getState().ofDoc(docId);
    if (!cal.default && !Object.keys(cal.pages ?? {}).length) {
      const unit = REAL_UNIT_BY_SYMBOL[scaleFromFile.unit.trim()];
      if (unit) {
        useCalibrationStore.getState().setDefault(docId, {
          name: "From PDF",
          scaleX: scaleFromFile.perPoint,
          scaleY: scaleFromFile.perPoint,
          isAnisotropic: false,
          unit,
          // The drawing's own fraction denominator, when it states one. Adopted
          // with the scale and for the same reason: reporting a dimension to a
          // finer precision than the sheet claims is not more accurate, it is
          // just wrong about what the drawing says.
          ...(scaleFromFile.fractionalPrecision
            ? { fractionalPrecision: scaleFromFile.fractionalPrecision }
            : {}),
        });
      }
    }
  }
  if (consumed.size && docRegistry.get(docId)) {
    renderer.hideAnnotations?.(consumed);
    bus.emit("raster:invalidated", { docId });
  }
  return { added, skipped: [...skipped].map(([subtype, count]) => ({ subtype, count })), reclaimed, failedPages };
}

/**
 * Render a one-page PDF (an extracted annotation appearance) to a data URL.
 *
 * Its own renderer instance, deliberately: the document's renderer is busy with
 * the page the user is looking at, and pdf.js will not render two things from
 * one document at once.
 */
async function rasterizePdf(
  pdf: Uint8Array,
  widthPts: number,
  heightPts: number,
  scale: number,
): Promise<string | null> {
  const r = new PdfJsRenderer();
  try {
    await r.load(pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer);
    const rendered = await r.renderPage(0, scale);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(widthPts * scale));
    canvas.height = Math.max(1, Math.round(heightPts * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(rendered.bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  } finally {
    r.destroy?.();
  }
}

/** dockview id of the always-present tool chest side panel. */
const TOOLS_PANEL_ID = "tools";
/** dockview id of the activity bar (panel launcher rail). */
const ACTIVITY_PANEL_ID = "activity";
/** dockview id of the flexible center placeholder shown when no document is
 *  open. It absorbs the layout's slack so the fixed-width rails (tool chest,
 *  activity bar) stay pinned to their edges instead of collapsing together. */
const EMPTY_PANEL_ID = "empty";

/** Left/right dockview drawer panels (built in the next increment). */
const TOGGLEABLE: Record<PanelId, { title: string; component: string }> = {
  pages: { title: "Pages", component: "pages" },
  bookmarks: { title: "Bookmarks", component: "bookmarks" },
  layers: { title: "Layers", component: "layers" },
  files: { title: "Folder", component: "files" },
  ai: { title: "AI", component: "ai" },
  flags: { title: "Flags", component: "flags" },
  search: { title: "Search", component: "search" },
  sets: { title: "Sets", component: "sets" },
  redaction: { title: "Redaction", component: "redaction" },
  links: { title: "Links", component: "links" },
  forms: { title: "Forms", component: "forms" },
  spaces: { title: "Spaces", component: "spaces" },
  stitching: { title: "Stitching", component: "stitching" },
  collaboration: { title: "Huddles", component: "collaboration" },
  planroom: { title: "Plan Room", component: "planroom" },
  measurements: { title: "Measurements", component: "measurements" },
  properties: { title: "Properties", component: "properties" },
  toolbox: { title: "Takeoff Hanger", component: "toolbox" },
  "stamp-collection": { title: "Stamp Collection", component: "stamp-collection" },
  "audit-log": { title: "History", component: "audit-log" },
  "version-control": { title: "Version Control", component: "version-control" },
  "3d-model": { title: "Model", component: "3d-model" },
  signatures: { title: "Signatures", component: "signatures" },
  "color-palettes": { title: "Palettes", component: "color-palettes" },
};

// dockview panel component registry. Panels read the Zustand stores directly.
// Each viewport panel is one open document, bound via its `docId` param; closing
// the tab closes the document. (The Markups List is a bottom sheet — see
// BottomSheet.)
const DOCK_COMPONENTS: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  viewport: (props) => <ViewportPanel docId={props.params.docId as string} />,
  tools: (props) => <ToolsPanel api={props.api} />,
  activity: (props) => <ActivityBar api={props.api} />,
  pages: (props) => <PagesPanel api={props.api} />,
  bookmarks: (props) => <BookmarksPanel api={props.api} />,
  layers: (props) => <LayersPanel api={props.api} />,
  files: (props) => <FolderPanel api={props.api} />,
  ai: (props) => <AiPanel api={props.api} />,
  measurements: (props) => <MeasurementsPanel api={props.api} />,
  properties: (props) => <PropertiesPanel api={props.api} />,
  toolbox: (props) => <TakeoffHangerPanel api={props.api} />,
  "stamp-collection": (props) => <StampCollectionPanel api={props.api} />,
  flags: (props) => <FlagsPanel api={props.api} />,
  search: (props) => <SearchPanel api={props.api} />,
  sets: (props) => <SetsPanel api={props.api} />,
  redaction: (props) => <RedactionPanel api={props.api} />,
  links: (props) => <LinksPanel api={props.api} />,
  forms: (props) => <FormsPanel api={props.api} />,
  spaces: (props) => <SpacesPanel api={props.api} />,
  stitching: (props) => <StitchingPanel api={props.api} />,
  collaboration: () => <CollabPanel />,
  planroom: () => <PlanroomPanel />,
  "audit-log": (props) => <HistoryPanel api={props.api} />,
  "version-control": (props) => <VersionPanel api={props.api} />,
  "3d-model": (props) => <Model3DPanel api={props.api} />,
  signatures: (props) => <SignaturesPanel api={props.api} />,
  "color-palettes": (props) => <PalettesPanel api={props.api} />,
  empty: () => <StartScreen />,
};

// Grip "tab" for chrome panels — no title/close, just a short full-width drag
// handle (a 2×3 dot grid).
const GripTab = () => (
  <div className="grip-tab" title="Drag to move">
    <svg width="16" height="7" viewBox="0 0 16 7" aria-hidden="true">
      <g fill="currentColor">
        <circle cx="3" cy="2" r="1" />
        <circle cx="8" cy="2" r="1" />
        <circle cx="13" cy="2" r="1" />
        <circle cx="3" cy="5" r="1" />
        <circle cx="8" cy="5" r="1" />
        <circle cx="13" cy="5" r="1" />
      </g>
    </svg>
  </div>
);
// Headerless "tab" for the center placeholder — its group's header row is
// collapsed via CSS (:has(.blank-tab)), so the watermark shows no chrome.
const BlankTab = () => <div className="blank-tab" />;
/**
 * Close a document view, ASKING FIRST when that would destroy unsaved markups.
 *
 * ⚠⚠ **`onDidRemovePanel` cannot do this — it fires after the removal.**
 * dockview 7 has no preventable close event, so the only veto point is the
 * tab's own ✕, which `DockviewDefaultTab` exposes as `closeActionOverride`.
 * That keeps dockview's own tab markup (`.dv-default-tab`), so nothing about
 * the chrome changes — only what the button does.
 *
 * ⚠ **Only the LAST view of a document is guarded.** A document can be open in
 * several panes; closing one of them destroys nothing, and asking there is the
 * nagging `cadence.ts` warns about.
 *
 * ⚠⚠ **FLUSH IF IT CAN BE SAVED, ASK ONLY IF IT CANNOT.** A document with a
 * sidecar has somewhere for the work to go, and the app already writes there
 * every few seconds — so the honest close is to write it, not to interrogate
 * the user about work they never asked to be asked about. `File ▸ New PDF…` and
 * `File ▸ New from Template…` carry `amedPath: null`, autosave returns
 * immediately for them, and those are the documents where closing really is
 * destruction. ⚠ A FAILED flush falls through to the question rather than
 * closing quietly, because a write that did not happen is exactly the case the
 * user needs to be told about. ✅ **That branch is no longer a claim** — driven
 * 2026-08-28 against a PDF in a read-only directory, so its sidecar could not be
 * created and every write to it threw. See `discardQuestion.ts`.
 *
 * ⚠⚠ **The flush goes through `flushSavable`, the same function the quit guard
 * uses.** This carried its OWN copy of the try/catch, and the copies disagreed:
 * this one kept the REASON the work was stranded and the quit side threw it
 * away, so the tab's ✕ told the truth about a document and `WM_DELETE_WINDOW`,
 * one gesture later, contradicted it. One flush, one sentence composer.
 */
async function closeViewPanel(props: IDockviewPanelHeaderProps): Promise<void> {
  const docId = docIdOfPanel({ params: props.params as Record<string, unknown> });
  const others = docId
    ? props.containerApi.panels.filter((p) => docIdOfPanel(p) === docId && p.id !== props.api.id).length
    : 0;
  if (docId && others === 0) {
    const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
    const envelope = markupsEnvelope(docId);
    if (doc && isUnsaved(docId, envelope)) {
      const stranded = await flushSavable([{ id: docId, name: doc.name, amedPath: doc.amedPath, envelope }]);
      if (stranded.length) {
        const ok = await confirmAction({
          message: discardQuestion(stranded, "close"),
          confirmLabel: "Discard",
        });
        if (!ok) return;
      }
    }
    /**
     * ⚠⚠ **OUTSIDE the `isUnsaved` branch, deliberately.** A document whose
     * sidecar is current is not "unsaved" — and its PDF can still be missing
     * every markup on it. Asking this inside that branch would reproduce the
     * exact defect: the app satisfied about the sidecar, silent about the file.
     */
    if (doc && !(await askToBakePdf([{ id: docId, name: doc.name, path: doc.path, envelope }]))) return;
  }
  props.api.close();
}

/**
 * The display names already on screen, for `uniqueDocumentName`.
 *
 * ⚠ Read at the moment of the open, not captured earlier — `newFromTemplate`
 * awaits a file chooser first, and a name that was free when the dialog opened
 * can be taken by the time it closes.
 */
function openDocumentNames(): string[] {
  return useDocumentsStore.getState().documents.map((d) => d.name);
}

/**
 * Every open document whose work would be destroyed if it went away right now,
 * with the exact envelope that was measured — so the caller writes the bytes it
 * decided on rather than re-reading stores that may have moved underneath it.
 */
function unsavedDocuments(): { id: string; name: string; amedPath: string | null; envelope: string }[] {
  return useDocumentsStore
    .getState()
    .documents.map((d) => ({ id: d.id, name: d.name, amedPath: d.amedPath, envelope: markupsEnvelope(d.id) }))
    .filter((d) => isUnsaved(d.id, d.envelope));
}

/**
 * ⚠⚠ **THE ONLY PATH FROM MARKUPS TO A SIDECAR.** Every write goes through
 * here: the autosave tick, the close/quit flush, and the sidecar `Save As`
 * establishes. `amedSaveDoc` is called in exactly one place in this file and
 * `closeGuardWiring.test.ts` pins that.
 *
 * ⚠⚠ **Because the two outcomes have to be recorded together.** A resolved
 * write updates the unsaved baseline AND clears the failure state; a rejected
 * one records the failure and leaves the baseline alone. Split across three
 * call sites, one of them will eventually do half of it — which is precisely
 * how the close guard and the quit guard came to disagree about the same
 * document (`engine/documents/discardQuestion.ts`).
 *
 * ⚠ It never throws: every caller's honest response to a failed write is
 * different — the flush asks a question, autosave surfaces a condition — and
 * none of them wants an exception.
 *
 * ⚠⚠ **`announce` comes from the STORE, not from a counter here.** Whether this
 * is the first failure of a run is something only the thing holding the run's
 * state can answer, and a second copy of that question would drift from it the
 * first time a document recovered and failed again.
 */
type SidecarWrite = { ok: true } | { ok: false; reason: string; announce: boolean };

async function writeSidecar(docId: string, amedPath: string, envelope: string): Promise<SidecarWrite> {
  try {
    await amedSaveDoc(amedPath, envelope);
    /**
     * ⚠ `noteSaved` only AFTER the write resolves. Recording an envelope a
     * failed write never put on disk would make the close guard lie in the one
     * direction that costs work: reporting saved what is not saved.
     */
    noteSaved(docId, envelope);
    useSaveHealthStore.getState().clear(docId);
    return { ok: true };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return { ok: false, reason, announce: useSaveHealthStore.getState().fail(docId, reason) };
  }
}

/**
 * Write everything that HAS somewhere to go; return what is still stranded,
 * WITH THE REASON IT IS STRANDED.
 *
 * ⚠ A document whose write throws is returned as stranded rather than counted
 * as saved — a failed flush is exactly the case the user has to be told about,
 * and `noteSaved` is reached only on the resolved path.
 *
 * ⚠⚠ **`writeFailed` is the field this used to drop, and dropping it made the
 * quit guard tell a document's owner the opposite of the truth.** It returned
 * `{ name }`; the caller then had nothing left to tell "never had a sidecar"
 * apart from "has one and the write was refused", and hard-coded the first.
 * Driven 2026-08-28 on a PDF in a read-only directory: the tab's ✕ said the
 * write failed and the window's ✕ said there was no file to save to, about the
 * same document, seconds apart. See `engine/documents/discardQuestion.ts`.
 */
/**
 * Everything `exportAnnotatedPdf` needs to bake a document, in ONE place.
 *
 * ## ⚠⚠⚠ THIS BLOCK WAS WRITTEN OUT TWICE, VERBATIM
 *
 * `saveDocument` and `saveDocumentAs` each carried an identical 24-line options
 * literal — verified identical before they were merged, not assumed. **Every
 * option in it is a thing a save silently DROPS if a caller forgets it**, and
 * the block says so about itself: *"Without this a saved PDF DROPS stitching:
 * the option existing is not the same as a caller passing it, and that is the
 * third layer of the gap."* Two copies means the next option is added to one of
 * them, and one of the two save paths quietly stops carrying it.
 *
 * ▶ Extracted when a THIRD caller arrived (the close prompt's bake). Three
 * copies of a list whose whole risk is omission was not a thing to add to.
 *
 * ⚠ `onAnnotationDegrade` stays a parameter: the sink belongs to the caller,
 * which is what turns a dropped markup into a sentence the user reads.
 */
async function exportOptionsFor(
  docId: string,
  rt: DocRuntime,
  onAnnotationDegrade: (m: unknown, reason: AnnotDegrade) => void,
  /** §62.3 — told about each text markup that left in a StandardFont. */
  onFontFallback?: (f: FontFallback) => void,
) {
  const fonts = await exportFontsNow();
  const scene = sceneOf(useSceneStore.getState(), docId);
  return {
    markups: scene.markups,
    options: {
      layers: scene.layers,
      activeLayerId: scene.activeLayerId,
      calibration: useCalibrationStore.getState().ofDoc(docId),
      pageModel: usePageModelStore.getState().modelOf(docId),
      sources: exportSourcesFor(docId),
      pageLabels: await resolveExportLabels(docId),
      flags: useFlagsStore.getState().ofDoc(docId),
      markupOutput: useSettingsStore.getState().settings.pdfMarkupOutput,
      links: useLinksStore.getState().ofDoc(docId),
      spaces: useSpacesStore.getState().ofDoc(docId),
      // ⚠⚠ Without this a saved PDF DROPS stitching: the option existing is not
      // the same as a caller passing it, and that is the third layer of the gap.
      stitch: useStitchStore.getState().ofDoc(docId),
      xfdfVault: useXfdfVaultStore.getState().ofDoc(docId),
      // Only when edited — see DocRuntime.outlineEdited.
      bookmarks: rt.outlineEdited ? rt.outline ?? [] : undefined,
      headerFooter: useHeaderFooterStore.getState().ofDoc(docId),
      watermark: useWatermarkStore.getState().ofDoc(docId),
      headerCtx: headerCtxFor(docId),
      // §141 — the placed Dynamic Legend. Rows are computed inside the exporter
      // from the same `markups` argument, so a saved legend cannot disagree with
      // the one on screen.
      legend: useLegendStore.getState().ofDoc(docId),
      legendCtx: legendCtxFor(docId),
      onAnnotationDegrade,
      // §62.3 — ⚠ here, in the ONE list every save path shares, so no path embeds
      // the computer's fonts while another quietly exports StandardFonts.
      fonts: fonts && { ...fonts, onFallback: onFontFallback },
    },
  };
}

/**
 * **Ask whether to bake the scene into the document's own PDF, and do it.**
 *
 * ## ⚠⚠⚠ THE DEFECT, IN THE OWNER'S TWO SENTENCES
 *
 * *"The app doesn't ask you if you want to save before closing"* and *"when I
 * saved a PDF it didn't save my markups to the PDF"*. **They were one thing.**
 * The autosave writes the `.amed` SIDECAR and calls `noteSaved`, so `isUnsaved`
 * is false continuously; the quit guard flushes sidecars and asks only about
 * documents that are STRANDED, and a PDF opened from disk has a sidecar and is
 * never stranded. Nothing was ever at risk, and the user's own PDF never
 * contained a single markup they drew.
 *
 * ▶ `isPdfStale` is the second baseline (`engine/documents/unsaved.ts`) and this
 * is the question it exists to ask. The owner's ruling, 2026-09-08: ask, with
 * Save / Don't Save / Cancel.
 *
 * ⚠⚠ **`cancel` ABORTS THE CLOSE**, and it is also what a torn-down dialog
 * resolves to (`confirmStore`). The refusing answer had to be "change nothing",
 * not "discard" — a dropped dialog that answered "Don't Save" would throw the
 * work away with nobody having answered, which is the `window.confirm`
 * defect rebuilt one layer up.
 *
 * ⚠ A document with no `.pdf` path is NOT asked about here. It has nowhere to
 * bake to, and `flushSavable` + `discardQuestion` already own that case — asking
 * twice about one document, in two different vocabularies, is what the
 * `writeFailed` bug did on 2026-08-28.
 *
 * @returns `false` if the user cancelled — the caller must not close.
 */
/**
 * Everything the quit guard does before the app exits, for the UPDATER's restart.
 *
 * ⚠⚠ Installing an update EXITS the application (the Windows installer ends the
 * process; Linux and macOS relaunch), so it must be exactly as careful as quitting:
 * flush every document's markups to its sidecar through `flushSavable`, ask before
 * discarding any that have nowhere to go, and offer to bake markups into a stale
 * PDF. Resolves `false` to stay open. ⚠ The same three calls as the quit handler,
 * not a lighter routine — a second, gentler exit path is the one that would lose
 * work. `closeGuardWiring.test.ts` pins it.
 */
async function prepareToRestartForUpdate(): Promise<boolean> {
  const pending = unsavedDocuments();
  if (pending.length) {
    const stranded = await flushSavable(pending);
    if (stranded.length) {
      const ok = await confirmAction({
        message: discardQuestion(stranded, "restart"),
        confirmLabel: "Discard and restart",
      });
      if (!ok) return false;
    }
  }
  const openDocs = useDocumentsStore.getState().documents.map((d) => ({
    id: d.id,
    name: d.name,
    path: d.path,
    envelope: markupsEnvelope(d.id),
  }));
  return await askToBakePdf(openDocs);
}

async function askToBakePdf(
  docs: readonly { id: string; name: string; path: string | null; envelope: string }[],
): Promise<boolean> {
  for (const d of docs) {
    const known = d.path && /\.pdf$/i.test(d.path) ? d.path : null;
    if (!known || !isPdfStale(d.id, d.envelope)) continue;
    const rt = docRegistry.get(d.id);
    if (!rt) continue;
    const answer = await useConfirmStore.getState().askThreeWay({
      message:
        `Save your markups into ${d.name}?\n\n` +
        `They are stored alongside the document and will not be lost either way — ` +
        `but the PDF itself does not contain them until it is saved.`,
      confirmLabel: "Save",
      denyLabel: "Don't Save",
    });
    if (answer === "cancel") return false;
    if (answer === "deny") continue;
    try {
      const baked = await exportOptionsFor(d.id, rt, () => {});
      const out = await exportAnnotatedPdf(rt.pdfBytes.slice(0), baked.markups, baked.options);
      await writeFileBytes(known, out);
      // ⚠ AFTER the write resolves — `unsaved.ts`'s rule. Recording a write that
      // did not happen makes the next close skip the case this exists for.
      notePdfSaved(d.id, markupsEnvelope(d.id));
    } catch (e) {
      /**
       * ⚠⚠ A FAILED BAKE MUST NOT CLOSE THE DOCUMENT. The user asked for their
       * work to go into the file and it did not; closing anyway would discard
       * the answer they gave. Cancelling the close leaves everything on screen
       * and the sidecar still holds the work.
       */
      useAppStore.getState().setError(
        `${d.name} could not be saved (${e instanceof Error ? e.message : String(e)}). ` +
          `Nothing was closed, and your markups are still here.`,
      );
      return false;
    }
  }
  return true;
}

async function flushSavable(
  docs: readonly { id: string; name: string; amedPath: string | null; envelope: string }[],
): Promise<StrandedDoc[]> {
  const stranded: StrandedDoc[] = [];
  for (const d of docs) {
    if (!d.amedPath) {
      stranded.push({ name: d.name, writeFailed: false });
      continue;
    }
    if (!(await writeSidecar(d.id, d.amedPath, d.envelope)).ok) {
      stranded.push({ name: d.name, writeFailed: true });
    }
  }
  return stranded;
}

/**
 * The document tab — dockview's own, with the ✕ routed through the guard and a
 * marker when this document's markups are not reaching disk.
 *
 * ⚠⚠ **The marker rides on an ATTRIBUTE, not on new markup.** `DockviewDefaultTab`
 * spreads its unrecognised props onto its own `.dv-default-tab` div before it
 * sets `className`, so `data-save-failed` and `title` land on dockview's element
 * and everything else about the chrome is untouched — the same reason the ✕ goes
 * through `closeActionOverride` rather than a hand-rolled tab. ⚠ It cannot take
 * `children`: the component renders `api.title` into its content span and passes
 * explicit children to `createElement`, which override any in props.
 *
 * ⚠⚠ **And NOT by rewriting the title.** The name is the document's identity —
 * `Save As`, the print stem and three export stems are all derived from it, and
 * `uniqueDocumentName` exists because two documents sharing one made the quit
 * guard name nothing. A marker spliced into the title would have to be spliced
 * back out on recovery, exactly, forever.
 *
 * ⚠ Subscribed with a selector so a failure on ANOTHER document does not
 * re-render every tab.
 */
const ViewTab = (props: IDockviewPanelHeaderProps) => {
  const docId = docIdOfPanel({ params: props.params as Record<string, unknown> });
  /*
   * ⚠ `s.reasonFor(docId)`, not `s.failures[docId] ?? null` spelled out again.
   * The store already carries that exact body, with tests, and this line was
   * the reason it counted as unreachable — found by `tools/door-census.mjs`,
   * 2026-09-05.
   * ⚠⚠ `canReopen` was NOT wired the same way, deliberately. `MenuBar` already
   * subscribes to `session.previous.length` because the LABEL needs the count
   * ("Reopen 3 Files…"), so calling `canReopen()` there would add a second
   * subscription for something the count already answers. *Single-sourcing is
   * only an improvement where the duplicate can drift.*
   */
  const reason = useSaveHealthStore((s) => (docId ? s.reasonFor(docId) : null));
  return (
    <DockviewDefaultTab
      {...props}
      closeActionOverride={() => void closeViewPanel(props)}
      {...(reason === null ? {} : { "data-save-failed": "true", title: saveFailureTooltip(reason) })}
    />
  );
};

const DOCK_TABS: Record<string, React.FunctionComponent<IDockviewPanelHeaderProps>> = {
  grip: GripTab,
  blank: BlankTab,
  view: ViewTab,
};

/**
 * dockview's OWN watermark — the frame it paints when a group has no panel at
 * all. ⚠ Not the start screen: the placeholder PANEL renders `StartScreen`, and
 * this is the rarer state underneath it. Left as a line of text on purpose —
 * two full start screens on screen at once is worse than one plus a caption.
 */
const Watermark = () => (
  <div className="viewport-empty">Open a PDF to begin (File ▸ Open)</div>
);

const docIdOfPanel = (p: { params?: Record<string, unknown> } | undefined): string | null => {
  const id = p?.params?.docId;
  return typeof id === "string" ? id : null;
};
const isViewPanel = (p: { params?: Record<string, unknown> }) => docIdOfPanel(p) !== null;

const RAIL_WIDTH = 28; // fixed rail thickness (px, before interface-size scale)

type DvDirection = "left" | "right" | "above" | "below";
const isHorizontalEdge = (e: Edge) => e === "top" || e === "bottom";
/** Map a settings edge to a dockview dock direction. */
const dirOf = (e: Edge): DvDirection =>
  e === "top" ? "above" : e === "bottom" ? "below" : e;
/** The direction from an edge toward the center (where the document sits). */
const innerDir = (e: Edge): DvDirection =>
  e === "left" ? "right" : e === "right" ? "left" : e === "top" ? "below" : "above";

/**
 * Add a fixed-thickness chrome rail (tool chest or activity bar) with a grip
 * "tab" as its only header, pinned to `edge`. Equal min/max on the cross axis →
 * dockview shows no resize sash; useRail refines the exact size + orientation
 * once mounted (a horizontal strip when docked top/bottom).
 */
function addRailPanel(
  api: DockviewApi,
  opts: { id: string; component: string; title: string; uiScale: number },
  edge: Edge,
) {
  const w = Math.round(RAIL_WIDTH * opts.uiScale);
  const horizontal = isHorizontalEdge(edge);
  api.addPanel({
    id: opts.id,
    component: opts.component,
    tabComponent: "grip",
    title: opts.title,
    ...(horizontal ? { minimumHeight: w, maximumHeight: w } : { minimumWidth: w, maximumWidth: w }),
    position: { direction: dirOf(edge) },
  });
  api.getPanel(opts.id)?.api.setSize(horizontal ? { height: w } : { width: w });
}

/** Activity bar, pinned to its configured edge (settings.layout.activityBar). */
function addActivityPanel(api: DockviewApi, uiScale: number, edge: Edge) {
  addRailPanel(api, { id: ACTIVITY_PANEL_ID, component: "activity", title: "Activity", uiScale }, edge);
}

/** Tool chest, pinned to its configured edge (settings.layout.toolbar). */
function addToolsPanel(api: DockviewApi, uiScale: number, edge: Edge) {
  addRailPanel(api, { id: TOOLS_PANEL_ID, component: "tools", title: "Tools", uiScale }, edge);
}

const EDGES: Edge[] = ["left", "right", "top", "bottom"];
const railOnSide = (layout: LayoutSettings, edge: Edge): string | null =>
  layout.activityBar === edge ? ACTIVITY_PANEL_ID : layout.toolbar === edge ? TOOLS_PANEL_ID : null;

/** The dockable drawer panel ids (Pages/Bookmarks/Layers). */
const DRAWER_IDS = Object.keys(TOGGLEABLE) as PanelId[];

/**
 * Where a new document view (or the empty placeholder) docks: as a tab beside
 * existing views, else toward the center. With no view open, dock just INSIDE
 * the innermost chrome on the way to center: an open drawer sits inside its rail,
 * so reference the drawer if one is open (keeps it pinned to its edge — otherwise
 * inserting beside the rail shoves the drawer inward); else the first rail found.
 */
function docAreaPosition(api: DockviewApi, layout: LayoutSettings) {
  const firstView = api.panels.find(isViewPanel);
  if (firstView) return { referencePanel: firstView.id, direction: "within" as const };
  const openDrawer = DRAWER_IDS.find((id) => api.getPanel(id));
  if (openDrawer) return { referencePanel: openDrawer, direction: innerDir(layout.drawers) };
  for (const edge of EDGES) {
    const rail = railOnSide(layout, edge);
    if (rail && api.getPanel(rail)) return { referencePanel: rail, direction: innerDir(edge) };
  }
  return undefined;
}

/**
 * Where a drawer (Pages/Bookmarks/Layers) docks: just INSIDE its configured edge,
 * i.e. between the document and that edge (VS Code style). Falls back to that
 * edge's rail, else the absolute edge.
 */
function drawerPosition(api: DockviewApi, layout: LayoutSettings) {
  const edge = layout.drawers;
  const firstView = api.panels.find(isViewPanel);
  if (firstView) return { referencePanel: firstView.id, direction: dirOf(edge) };
  const rail = railOnSide(layout, edge);
  if (rail && api.getPanel(rail)) return { referencePanel: rail, direction: innerDir(edge) };
  return { direction: dirOf(edge) };
}

/** Default drawer width (px, pre-ui-scale) per panel. The Layers rows pack many
 *  controls (eye/lock/print/active/color/↑↓✕), so they need more room for the
 *  layer name to be visible; Pages/Bookmarks are comfortable narrower. */
const DRAWER_WIDTH: Record<PanelId, number> = {
  // §H12 — the rooms list plus a peer roster; narrower than Layers, wider than Pages.
  collaboration: 260,
  // §64 — a folder tree whose file rows carry a version, a check-out line and buttons.
  planroom: 300,
  // Forms rows carry name + type + value + flags, so they need Layers-like room.
  forms: 280,
  pages: 180,
  bookmarks: 180,
  layers: 260,
  files: 220,
  ai: 280,
  flags: 220,
  search: 280,
  sets: 260,
  redaction: 250,
  links: 260,
  spaces: 250,
  stitching: 270,
  measurements: 240,
  properties: 250,
  toolbox: 240,
  "stamp-collection": 240,
  "audit-log": 220,
  // Version rows carry a version, a message and tag badges on one line.
  "version-control": 260,
  // Signature rows are a stacked key/value block, not a single line.
  signatures: 280,
  // §H10.2 — the viewport is the content, and a narrow one crops the model left
  // and right rather than showing less of it (`camera.ts`'s aspect term).
  "3d-model": 300,
  // A palette row is a name + two buttons above a wrapping swatch grid; the
  // line-style and hatch inventories below it carry a 64 px preview + a label.
  "color-palettes": 250,
};

/** Add a drawer panel (Pages/Bookmarks/Layers) at its configured edge. */
function addDrawerPanel(
  api: DockviewApi,
  id: PanelId,
  layout: LayoutSettings,
  uiScale: number,
) {
  const { title, component } = TOGGLEABLE[id];
  const pos = drawerPosition(api, layout);
  api.addPanel({ id, component, tabComponent: "grip", title, minimumWidth: 120, position: pos });
  api.getPanel(id)?.api.setSize({ width: Math.round(DRAWER_WIDTH[id] * uiScale) });
}

/**
 * Add the flexible center placeholder (watermark) in the document area, so the
 * fixed-width rails keep their edges when no document is open. Docks where a
 * document view would (docAreaPosition), i.e. just inside any open drawer / the
 * rails. No-op if it's already present or a document view exists.
 *
 * Removing the last view frees its space to the adjacent drawer (dockview splits
 * it proportionally), leaving the drawer oversized; after docking the
 * placeholder, restore open drawers to their default width so the placeholder
 * absorbs the slack instead.
 */
function addEmptyPanel(api: DockviewApi, layout: LayoutSettings, uiScale: number) {
  if (api.getPanel(EMPTY_PANEL_ID) || api.panels.some(isViewPanel)) return;
  const pos = docAreaPosition(api, layout);
  api.addPanel({
    id: EMPTY_PANEL_ID,
    component: "empty",
    tabComponent: "blank",
    title: "",
    ...(pos ? { position: pos } : {}),
  });
  for (const id of DRAWER_IDS) {
    if (api.getPanel(id)) api.getPanel(id)!.api.setSize({ width: Math.round(DRAWER_WIDTH[id] * uiScale) });
  }
}

/**
 * Everything a sidecar keeps for one document, as the v2 envelope.
 *
 * ⚠ **One producer, because there are now two writers.** The autosave timer had
 * this inline; Save As needs the identical bytes the moment it adopts a new
 * sidecar, and two copies of a nine-field envelope is two places for a field to
 * be added to only one — which is a markup kind that silently stops persisting.
 * Same v2 shape as the payload embedded in a saved PDF.
 */
function markupsEnvelope(docId: string): string {
  const scene = sceneOf(useSceneStore.getState(), docId);
  return JSON.stringify({
    version: MARKUPS_FORMAT_VERSION,
    markups: scene.markups,
    layers: scene.layers,
    activeLayerId: scene.activeLayerId,
    calibration: useCalibrationStore.getState().ofDoc(docId),
    flags: useFlagsStore.getState().ofDoc(docId),
    links: useLinksStore.getState().ofDoc(docId),
    spaces: useSpacesStore.getState().ofDoc(docId),
    stitch: useStitchStore.getState().ofDoc(docId),
  });
}

/** Union size (canonical pts) of a scene's current selection, or {0,0} if empty.
 *  Module-scope + returns via caller-picked primitives so zustand snapshots stay
 *  referentially stable (no fresh object per render). */
function selectionSize(scene: { selection: string[]; markups: Markup[] } | undefined): { w: number; h: number } {
  if (!scene || !scene.selection.length) return { w: 0, h: 0 };
  const sel = new Set(scene.selection);
  const chosen = scene.markups.filter((m) => sel.has(m.id));
  if (!chosen.length) return { w: 0, h: 0 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const m of chosen) {
    const b = markupBounds(m);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { w: maxX - minX, h: maxY - minY };
}

export default function App() {
  const dockApiRef = useRef<DockviewApi | null>(null);
  // Set while programmatically rebuilding the layout (preset apply), so panel
  // removals from api.clear() don't trigger document teardown.
  const rebuildingRef = useRef(false);
  // Startup drawer (settings.layout.startupPanel): open it once, after BOTH the
  // dock is ready and settings have loaded (whichever lands last triggers it).
  // Self-contained (uses the module-level addDrawerPanel, not togglePanel) so it
  // can be referenced by the early settings-load effect without a TDZ.
  const settingsLoadedRef = useRef(false);
  /** True when the settings file on disk did not survive parsing — see the boot
   *  loader. While set, autosave is suppressed so the original is preserved. */
  const settingsDegradedRef = useRef(false);
  /** The same, for `profiles.json`. Separate refs on purpose: one file failing
   *  to load is no reason to stop persisting the other. */
  const profilesDegradedRef = useRef(false);
  /** The same for `recent.json` and `session.json`. Four separate refs: one
   *  file failing to load is no reason to stop persisting the other three. */
  const recentDegradedRef = useRef(false);
  const sessionDegradedRef = useRef(false);
  const startupDoneRef = useRef(false);
  const tryOpenStartupPanel = useCallback(() => {
    const api = dockApiRef.current;
    if (startupDoneRef.current || !api || !settingsLoadedRef.current) return;
    startupDoneRef.current = true;
    const s = useSettingsStore.getState().settings;
    const id = s.layout.startupPanel;
    if (id === "none" || api.getPanel(id)) return;
    addDrawerPanel(api, id, s.layout, s.theme.scale ?? 1);
  }, []);
  const [, bumpLayout] = useState(0); // re-render on dockview layout changes

  const setLoading = useAppStore((s) => s.setLoading);
  const setError = useAppStore((s) => s.setError);
  const setNotice = useAppStore((s) => s.setNotice);

  const [settingsOpen, setSettingsOpen] = useState(false);
  /**
   * The update panel — opened only by the user (status-bar indicator, Help ▸ Check
   * for Updates…, Settings ▸ Updates), never by the silent check.
   */
  const [updatePanelOpen, setUpdatePanelOpen] = useState(false);
  useEffect(() => bus.on("updater:open", () => setUpdatePanelOpen(true)), []);
  // §62.1 — the desktop lists the computer's fonts once per launch, in the background,
  // so the picker and the first save have them. ⚠ Desktop only: in the web preview the
  // list costs a permission prompt, which §62.1 allows only when the picker is opened.
  useEffect(() => {
    if (useFontStore.getState().source.kind === "desktop") void useFontStore.getState().load();
  }, []);
  /**
   * ⚠ The SILENT check (`updates.md` §5): at launch, then re-evaluated every minute
   * — `shouldCheck` (vendored policy) decides whether 4 hours have passed and
   * whether `updates.autoCheck` allows it. A no-op in a browser (`isSupported()`).
   */
  useEffect(() => {
    const tick = () =>
      void useUpdaterStore
        .getState()
        .runCheck(Date.now(), useSettingsStore.getState().settings.updates.autoCheck);
    const first = window.setTimeout(tick, 5000);
    const every = window.setInterval(tick, 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);
  /* §H6b — the DocuSign send dialog. ⚠ The bytes are captured when the request
     arrives, so a document edited while the dialog is open still sends what the
     sender reviewed. */
  const [docusignOpen, setDocusignOpen] = useState(false);
  const [docusignPdf, setDocusignPdf] = useState<ArrayBuffer | null>(null);
  const [docusignName, setDocusignName] = useState("document.pdf");
  const [signReq, setSignReq] = useState<AppEvents["sign:open"] | null>(null);
  const [manageIdsOpen, setManageIdsOpen] = useState(false);
  const [newPdfOpen, setNewPdfOpen] = useState(false);
  const [extractOpen, setExtractOpen] = useState(false);
  /**
   * §H4d — what the OCR dialog needs to open with.
   *
   * ⚠ The engine report is fetched BEFORE the dialog opens rather than inside
   * it: `ocrEngine()` is an IPC round trip, and a dialog that renders its
   * language list a beat after appearing offers an empty chooser first.
   * ⚠⚠ The dialog opens even when the engine is unavailable — `commands.ts`
   * states that absence is an answer a dialog has to render, and the three
   * unavailable states have three different fixes.
   */
  const [scanOpen, setScanOpen] = useState(false);
  const [ocrReq, setOcrReq] = useState<{
    engine: OcrEngineReport;
    sheets: SheetSize[];
    /** §H4d's `ocr.estimate` input — trimmed extractable characters per page. */
    textChars: Map<number, number>;
  } | null>(null);
  const [pageSetupOpen, setPageSetupOpen] = useState(false);
  const [spellOpen, setSpellOpen] = useState(false);
  const spellWords = useSettingsStore((s) => s.settings.behavior.spellUserWords);
  const [exportReq, setExportReq] = useState<{ format: ExportFormat; range: string } | null>(null);
  const [replaceOpen, setReplaceOpen] = useState(false);
  /** The picked replacement PDF, registered as an aux source so its pages can be
   *  referenced by the page model without merging anything. */
  const [replaceSrc, setReplaceSrc] = useState<{ sourceId: string; pageCount: number; name: string } | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);
  const [numberOpen, setNumberOpen] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [multiplyOpen, setMultiplyOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [optimize, setOptimize] = useState<{ mode: OptimizeMode } | null>(null);
  const [pdfaOpen, setPdfaOpen] = useState(false);
  /** §45.1 — the text run a click picked, while its dialog is open. */
  const [editText, setEditText] = useState<{
    docId: string;
    run: PageTextRun;
    error: string | null;
    busy: boolean;
    missing: string[] | null;
    suggestions: string[];
  } | null>(null);
  /** §45.2 — the paragraph whose dialog is open, with the text it showed. */
  const [editPara, setEditPara] = useState<{ selection: ParagraphSelection; shown: string; error: string | null; busy: boolean } | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [a11yOpen, setA11yOpen] = useState(false);
  const [tagCopyOpen, setTagCopyOpen] = useState(false);
  /** §141 — the placed legend whose settings are open, by document and id. */
  const [legendEdit, setLegendEdit] = useState<{ docId: string; id: string } | null>(null);
  useEffect(() => bus.on("legend:edit", (p) => setLegendEdit(p)), []);
  // The store's own array — passed to the compare dialog by reference, never
  // re-mapped, so the dialog's seeding effect can't be re-triggered per render.
  const openDocuments = useDocumentsStore((s) => s.documents);
  const signatureName = useSettingsStore((s) => s.settings.signature.name);
  // Which edge the quick-settings / properties bar docks to (or "off"). Reactive
  // so moving it re-mounts <PropertiesBar/> in the matching layout slot.
  const quickSettingsEdge = useSettingsStore((s) => s.settings.layout.quickSettings);
  // Active doc page info for page-op dialogs (Extract). Primitive selectors keep
  // referential stability so the props don't churn on unrelated store updates.
  const activePageCount = useDocumentsStore(
    (s) => s.documents.find((d) => d.id === s.activeDocId)?.pageCount ?? 1,
  );

  const activeCurrentPage = useDocumentsStore(
    (s) => s.documents.find((d) => d.id === s.activeDocId)?.currentPage ?? 0,
  );
  const activeDocIdReactive = useDocumentsStore((s) => s.activeDocId);

  /**
   * The Pages panel's selection, reactively, for the Print dialog's option list.
   *
   * ⚠ Separate from {@link selectedPageIndices}, which reads at print TIME
   * inside a callback. This one drives what the dialog OFFERS, so it has to
   * re-render when the selection changes — and the two must agree, which they do
   * by both resolving through `selectedIndices` against the page model.
   */
  const printPageSel = usePageSelectionStore((s) =>
    activeDocIdReactive ? s.byDoc[activeDocIdReactive] : undefined,
  );
  const printPageModel = usePageModelStore((s) => s.modelOf(activeDocIdReactive));
  /**
   * ⚠ MEMOIZED, and it has to be. `PrintDialog` re-composes its preview when
   * this changes, and `selectedIndices` returns a fresh array every call — an
   * unmemoized prop would give a new identity on every render and re-run the
   * (debounced, but real) compose forever. Both inputs are stable store values,
   * so the identity moves exactly when the selection or the page model does.
   */
  const printSelectedPages = useMemo(
    () => (printPageSel ? selectedIndices(printPageSel, printPageModel) : undefined),
    [printPageSel, printPageModel],
  );

  // §295 — how many markups each Flatten scope would consume, so the dialog can
  // label them and refuse an empty one.
  //
  // ⚠ Derived with useMemo from a STABLE store reference, not computed inside a
  // zustand selector. A selector returning a fresh object every call makes
  // `useSyncExternalStore` see a new snapshot each render and loop forever —
  // which typechecks, tests and builds clean, and takes the whole app down the
  // moment it mounts.
  const activeScene = useSceneStore((st) => sceneOf(st, activeDocIdReactive));
  const activeSelection = activeScene.selection;
  const flattenCounts = useMemo(
    () => ({
      all: activeScene.markups.length,
      page: activeScene.markups.filter((m) => m.page === activeCurrentPage).length,
      selection: activeScene.markups.filter((m) => activeSelection.includes(m.id)).length,
    }),
    [activeScene, activeCurrentPage, activeSelection],
  );
  // Whether exactly one rectangle markup is selected — the region for Create Page
  // Labels ▸ From Region. Re-evaluates on selection/active-doc changes.
  const regionSelected = useSceneStore((s) => {
    const scene = activeDocIdReactive ? s.scenes[activeDocIdReactive] : undefined;
    if (!scene || scene.selection.length !== 1) return false;
    return scene.markups.find((m) => m.id === scene.selection[0])?.type === "rectangle";
  });

  // Union size (canonical pts) of the current selection — seeds the Multiply
  // dialog's default spacing so copies tile without overlap. Two PRIMITIVE
  // selectors (not one object) so the zustand snapshot stays referentially stable.
  const multiplySelW = useSceneStore((s) => selectionSize(s.scenes[activeDocIdReactive ?? ""]).w);
  const multiplySelH = useSceneStore((s) => selectionSize(s.scenes[activeDocIdReactive ?? ""]).h);

  // Register the conductor's action set once (the schema-validated seam the GUI,
  // AI gateway, macros, and MCP server all dispatch through — spec §33/§61).
  useEffect(() => {
    registerConductorActions();
  }, []);

  // MCP bridge: connect to / disconnect from the external MCP server as the
  // opt-in setting changes (settings.ai.mcpBridge). Local-only, off by default.
  useEffect(() => {
    const apply = () => {
      const b = useSettingsStore.getState().settings.ai.mcpBridge;
      if (b.enabled && b.url) startMcpBridge(b.url);
      else stopMcpBridge();
    };
    apply();
    const unsub = useSettingsStore.subscribe(apply);
    return () => {
      unsub();
      stopMcpBridge();
    };
  }, []);

  // DEV: expose stores + the conductor for debugging/verification in a plain
  // browser (the conductor is also reachable in prod via the Tauri bridge).
  useEffect(() => {
    if (import.meta.env.DEV) {
      (window as unknown as Record<string, unknown>).__amed = {
        scene: useSceneStore,
        documents: useDocumentsStore,
        app: useAppStore,
        settings: useSettingsStore,
        layout: useLayoutStore,
        history,
        exportPdf: exportAnnotatedPdf,
        PdfJsRenderer,
        registry: docRegistry,
        dock: () => dockApiRef.current,
        conductor,
        calibration: useCalibrationStore,
        pageModel: usePageModelStore,
        // ⚠ Exposed like every other store, and worth stating why it matters:
        // a dynamic `import()` of a store module from the console gets a
        // DIFFERENT module instance with its own empty state, so reading links
        // that way reports zero however well the import worked. Reach the app's
        // real store through here.
        links: useLinksStore,
        flags: useFlagsStore,
        spaces: useSpacesStore,
        registerAuxSource,
        exportSourcesFor,
        bus,
        // ⚠ §H1.3's gate. Exposed for the same reason as the rest: the dialog
        // only appears in response to a real agent turn, which needs a key, a
        // network and the desktop app — so without this there is no way to see
        // it render at all until all three exist.
        aiApproval: useAiApprovalStore,
        // ⚠ Exposed for the same reason as `aiApproval` directly above: the AI
        // panel's transcript only fills in response to a real agent turn, which
        // needs a key, a network AND the desktop app — so without this there is
        // no way to see a tool card, a refused call or a summary line render at
        // all until all three exist.
        aiPanel: useAiPanelStore,
        // ⚠⚠ §H12's session, exposed for the SAME reason as the two above and
        // one more that is stronger: `displaced` is only ever populated by a
        // `welcome` frame from a real collaboration server, so until the server
        // product is running beside this app there is NO WAY to make the
        // Markups List's Room badge appear at all — not by clicking, not by
        // drawing, not by any sequence a probe can perform.
        // ⚠ What driving it here proves is the RENDERING half: the column, the
        // badge, the note and the Add button, against the real store the real
        // client writes to. The WIRE half is `collabSync.test.ts` and
        // §H12.7's two-client gate; this does not stand in for either.
        collab: useCollabStore,
      };
    }
  }, []);

  // Apply the UI theme (colors, interface scale, canvas selection color) live
  // whenever settings change.
  useEffect(() => {
    const apply = () => {
      const theme = useSettingsStore.getState().settings.theme;
      const colors = resolveTheme(theme);
      applyTheme(colors);
      document.documentElement.style.setProperty("--ui-scale", String(theme.scale ?? 1));
      setSelectionColor(colors.selection);
      setGrip(colors.grip, theme.gripSize ?? 4);
      // The rails (tool chest, activity bar) re-fit themselves to the new
      // interface scale via useRail listening to this event.
      bus.emit("theme:changed", undefined);
    };
    apply();
    return useSettingsStore.subscribe(apply);
  }, []);

  // Re-dock the rails + open drawers live when their configured edge changes
  // (settings.layout). Rails/drawers are removed + re-added at the new edge;
  // removing a chrome panel triggers no doc teardown (no docId).
  useEffect(() => {
    let prev = useSettingsStore.getState().settings.layout;
    return useSettingsStore.subscribe((state) => {
      const next = state.settings.layout;
      if (next === prev) return; // reference-stable unless the layout slice edited
      const from = prev;
      prev = next;
      const api = dockApiRef.current;
      if (!api) return;
      const uiScale = state.settings.theme.scale ?? 1;
      // Remove any panel whose edge changed and re-add it at the new edge. useRail
      // / useDockOrientation defer their re-fit off the dockview event, so the
      // removal reflow can't re-enter a splitview mid-mutation.
      if (next.activityBar !== from.activityBar && api.getPanel(ACTIVITY_PANEL_ID)) {
        api.removePanel(api.getPanel(ACTIVITY_PANEL_ID)!);
        addActivityPanel(api, uiScale, next.activityBar);
      }
      if (next.toolbar !== from.toolbar && api.getPanel(TOOLS_PANEL_ID)) {
        api.removePanel(api.getPanel(TOOLS_PANEL_ID)!);
        addToolsPanel(api, uiScale, next.toolbar);
      }
      if (next.drawers !== from.drawers) {
        for (const id of DRAWER_IDS) {
          if (api.getPanel(id)) {
            api.removePanel(api.getPanel(id)!);
            addDrawerPanel(api, id, next, uiScale);
          }
        }
      }
    });
  }, []);

  // Load persisted settings on boot.
  useEffect(() => {
    /**
     * ⚠⚠⚠ **A DEGRADED LOAD USED TO BE SAVED BACK OVER THE USER'S FILE IN
     * 800 ms, AND THAT MADE THE LOSS PERMANENT.**
     *
     * `parseSettings` DEGRADES AND RETURNS A VALUE — it never throws — so a
     * `catch` around the parse only ever fired on `JSON.parse`, never on a schema
     * replacement. The degraded settings entered the store, the store
     * subscription fired, and the autosave effect below wrote them over the
     * original. One malformed key cost the whole file, on disk.
     *
     * ⚠⚠ **AND THE FIX FOR THAT LIVED INSIDE `.then()`, SO IT MISSED THE WORSE
     * CASE.** The loader ended `.catch(() => {})`, so a REJECTED `settingsLoad()`
     * skipped the body entirely: the degraded flag stayed `false` and the
     * write-back went ahead 800 ms later. `commands/mod.rs` returns `Ok(None)`
     * when the file is ABSENT and `Err` when the read FAILS, so the swallowed
     * case was **"the file is there and we could not read it"** — every reason
     * to refuse applies more strongly to it than to the case that was guarded.
     *
     * ⚠⚠ The comment on the autosave below reads *"Preferences always persist
     * quickly … so settings are never lost."* For this path it was exactly
     * inverted: **the fast persistence is what made the loss permanent.**
     *
     * ▶ `spec.md:149` requires *"strip that key, log a warning, and apply the
     * system default"*. The warning was never built. `settings/bootLoad.ts` is
     * that clause plus the refusal to overwrite what we could not read, and every
     * decision lives THERE rather than here because `App()` is rendered by no
     * test in this tree — a decision made inside it cannot be mutated and watched.
     */
    bootLoad(settingsLoad, (raw) => {
      const { settings, replaced } = parseSettingsChecked(JSON.parse(raw));
      return { value: settings, replaced };
    })
      .then((outcome) => {
        // ⚠ FIRST, before anything below it can throw. This is the flag the
        // 800 ms write-back is suppressed on, and it must be set for every
        // outcome that is not writable, not only for the ones we can describe.
        settingsDegradedRef.current = !mayOverwrite(outcome);
        for (const line of bootWarnings(outcome, "Settings")) console.warn(line);
        /**
         * ⚠⚠ **`setError`, NOT `setNotice` — the colour IS the message.**
         * `MenuBar.tsx` says so in its own words ("A NOTICE IS NOT AN ERROR, and the colour is
         * the entire message"). A silently replaced
         * `signature.name` re-attributes every later markup to "user" and that
         * reaches `/T` in files other people already hold; a notice-coloured
         * banner would present unrecoverable loss as housekeeping.
         */
        const message = bootMessage(outcome, "Settings");
        if (message) useAppStore.getState().setError(message);
        if (outcome.kind === "loaded") useSettingsStore.getState().setSettings(outcome.value);
      })
      /**
       * ⚠ NO `.catch` HERE, DELIBERATELY. `bootLoad` never rejects, so the only
       * rejection that could reach one is a bug in the body above — which is the
       * swallow this replaced, not a failure worth absorbing. `.finally` runs on
       * a rejection either way, so the startup panel is unaffected.
       */
      .finally(() => {
        settingsLoadedRef.current = true;
        // ⚠ For every outcome, not only "loaded": a first run and an unreadable file have
        // also finished arriving. What waits on this is listed at `hydrated`'s definition.
        useSettingsStore.setState({ hydrated: true });
        tryOpenStartupPanel();
      });
  }, [tryOpenStartupPanel]);

  // The Markups List reopens as it was left — see `markupListMemory.ts` for why it waits.
  useEffect(() => startMarkupListMemory(), []);

  // Debounced autosave of settings back to the config dir.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Preferences always persist quickly (independent of the document
    // auto-save interval) so settings are never lost.
    const unsub = useSettingsStore.subscribe((state) => {
      /**
       * ⚠⚠ **REFUSE TO OVERWRITE A FILE WE COULD NOT READ.** On a degraded load
       * the store holds defaults where the user had values, and saving that back
       * destroys the original — which is how one malformed key became permanent
       * loss rather than a bad session.
       *
       * ⚠ The cost is stated rather than hidden: **after a degraded load,
       * settings changes do not persist for the rest of the session.** The
       * alternative is overwriting the file we are trying to protect. A
       * quarantine copy would remove the trade-off and needs a second file path.
       *
       * ⚠⚠ **This used to say "gated on `replaced.length > 0` ONLY", and that
       * was the bug** — the one outcome it did not gate on was the read
       * FAILING. `mayOverwrite` in `settings/bootLoad.ts` now decides, and it
       * fails CLOSED, so an outcome nobody has classified refuses the write
       * rather than allowing it.
       *
       * ⚠⚠ A clean file, and a first run with no file at all, must autosave
       * exactly as before — a suppression that fired too widely would mean
       * nobody's preferences persist, which is a worse bug than the one being
       * fixed and would present as "settings don't save". Two tests in
       * `bootLoad.test.ts` are named THE CONTROL for exactly that, and they are
       * half of what makes the guard above safe to have.
       */
      if (settingsDegradedRef.current) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void settingsSave(JSON.stringify(state.settings)), 800);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, []);

  // Load workspace profiles on boot, then debounced-autosave any change.
  useEffect(() => {
    /**
     * ⚠⚠ **THE SAME SHAPE AS SETTINGS ABOVE, AND UNTIL NOW WITH NO GUARD AT
     * ALL.** A rejected `profilesLoad()` — or a corrupt file — left the store
     * empty, and the subscription below wrote that empty store over
     * `profiles.json` 800 ms after the next edit.
     *
     * ⚠ Profiles are SAVED PRESETS. `engine/settings/schema.ts` names authored
     * content as explicitly not what a degrade-to-default policy is for: nothing
     * in the app can reconstruct one, and a silently emptied file is
     * indistinguishable from a user who never made any.
     */
    void bootLoad(profilesLoad, (raw) => {
      const file = JSON.parse(raw) as ProfilesFile | null;
      /**
       * ⚠ A throw here classifies as `unparseable`, which REFUSES the
       * write-back — so this validation is the refusal, not a cosmetic check.
       * `hydrate` reads `file.profiles` directly, which threw a TypeError on a
       * file holding `null` and accepted a non-array silently.
       */
      if (!file || typeof file !== "object") throw new Error("profiles.json is not an object");
      if (file.profiles != null && !Array.isArray(file.profiles)) {
        throw new Error("profiles.json: `profiles` is not an array");
      }
      return { value: file };
    }).then((outcome) => {
      profilesDegradedRef.current = !mayOverwrite(outcome);
      for (const line of bootWarnings(outcome, "Profiles")) console.warn(line);
      const message = bootMessage(outcome, "Profiles");
      if (message) useAppStore.getState().setError(message);
      if (outcome.kind === "loaded") useProfilesStore.getState().hydrate(outcome.value);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = useProfilesStore.subscribe((s) => {
      /**
       * ⚠⚠ **REFUSE TO OVERWRITE A FILE WE COULD NOT READ**, as the settings
       * autosave above does. The cost is the same and is stated rather than
       * hidden: after a boot we could not read, profile changes do not persist
       * for the rest of the session. The alternative is writing an empty file
       * over the presets we just failed to load.
       */
      if (profilesDegradedRef.current) return;
      if (timer) clearTimeout(timer);
      const file: ProfilesFile = { profiles: s.profiles, activeProfileId: s.activeProfileId };
      timer = setTimeout(() => void profilesSave(JSON.stringify(file)), 800);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, []);

  /**
   * What the file chooser is told about this app's preferences.
   *
   * ⚠ **Passed as a value with a callback, never read from a store by the
   * chooser** — that is what lets the same component serve Draft, which keeps
   * its favourites somewhere else entirely.
   *
   * ⚠ Favourites live in `localStorage` rather than `settings.json`. The
   * chooser does not care, and this keeps the settings schema untouched by a
   * port; move them when that schema is next opened for another reason.
   */
  const [favourites, setFavourites] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("amalgative-chooser-favourites");
      const list = raw ? (JSON.parse(raw) as unknown) : null;
      return Array.isArray(list) ? (list as string[]) : [];
    } catch {
      return [];
    }
  });
  const recentPaths = useRecentFilesStore((s) => s.recent);
  const chooserPrefs = useMemo(
    () => ({
      favourites,
      onFavouritesChange: (next: string[]) => {
        setFavourites(next);
        try {
          localStorage.setItem("amalgative-chooser-favourites", JSON.stringify(next));
        } catch {
          /* a full or disabled store must not break Open */
        }
      },
      recent: recentPaths.map((r) => r.path),
    }),
    [favourites, recentPaths],
  );

  // Load + debounced-save the Open Recent list (recent.json / localStorage).
  useEffect(() => {
    /**
     * ⚠ The last of `docs/CATCH_SITE_AUDIT.md`'s class-C rows, and the one it
     * ranked lowest — correctly: an Open Recent list is a convenience nobody
     * authored. **The shape is identical to settings and profiles all the same**,
     * and it is the shape rather than the value that made the other two cost a
     * file: a failed load leaves the store empty and the debounced save writes
     * that emptiness over `recent.json` 800 ms after the next document opens.
     *
     * ⚠ A non-array parses fine and is not a recent list. Throwing here
     * classifies it `unparseable`, which refuses the write-back — the previous
     * code silently kept the empty store and then persisted it.
     */
    void bootLoad(recentLoad, (raw) => {
      const list = JSON.parse(raw) as unknown;
      if (!Array.isArray(list)) throw new Error("recent.json is not an array");
      return { value: list as RecentFile[] };
    }).then((outcome) => {
      recentDegradedRef.current = !mayOverwrite(outcome);
      for (const line of bootWarnings(outcome, "Recent files")) console.warn(line);
      if (outcome.kind === "loaded") useRecentFilesStore.getState().hydrate(outcome.value);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = useRecentFilesStore.subscribe((s) => {
      // ⚠ See the settings autosave above. No banner here, deliberately: an
      // unreadable Open Recent list costs nothing the user authored, and
      // `bootMessage` is reserved for content that is. The console still carries it.
      if (recentDegradedRef.current) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void recentSave(JSON.stringify(s.recent)), 800);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, []);

  /**
   * §1662 — restore the stored session, THEN begin this launch.
   *
   * ⚠ Order is load-bearing. `begin` rotates `current` into `previous`; running
   * it before the hydrate would rotate an empty in-memory session and throw away
   * what was on disk — the feature would silently never have anything to offer.
   */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsub: (() => void) | undefined;
    /**
     * ⚠⚠ **`begin()` ROTATES `current` INTO `previous`, WHICH MAKES A FAILED
     * LOAD ACTIVELY DESTRUCTIVE HERE** rather than merely forgetful. On a
     * swallowed failure the store was empty, `begin` rotated that emptiness, and
     * the debounced save wrote it over `session.json` — so §1662's "restore my
     * last session" had nothing to offer, permanently, because of one unreadable
     * read at launch.
     *
     * ⚠ `begin()` still runs on every path: the launch must proceed whether or
     * not the previous session could be read. What is suppressed is the WRITE.
     */
    void bootLoad(sessionLoad, (raw) => ({ value: parseSession(JSON.parse(raw)) }))
      .then((outcome) => {
        sessionDegradedRef.current = !mayOverwrite(outcome);
        for (const line of bootWarnings(outcome, "Session")) console.warn(line);
        if (outcome.kind === "loaded") useSessionStore.getState().hydrate(outcome.value);
      })
      .finally(() => {
        useSessionStore.getState().begin(Date.now());
        unsub = useSessionStore.subscribe((st) => {
          // ⚠ The suppression, for the reason above: rather lose this launch's
          // session record than the one already on disk.
          if (sessionDegradedRef.current) return;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => void sessionSave(serializeSession(st.session)), 800);
        });
      });
    return () => {
      if (timer) clearTimeout(timer);
      unsub?.();
    };
  }, []);

  /**
   * Keep the session's remembered page in step with what each document shows.
   *
   * ⚠ Tracked continuously rather than captured on close. §1662 asks for each
   * file "viewed in the same way that it was when the file was closed", and a
   * desktop app is not reliably told it is closing — a page recorded only at
   * open time would put every restore back on page 1, which looks like the
   * feature working while quietly doing half of it.
   */
  useEffect(() => {
    let seen: { id: string; path: string | null; page: number }[] = [];
    return useDocumentsStore.subscribe((st) => {
      const now = st.documents.map((d) => ({ id: d.id, path: d.path, page: d.currentPage }));
      const session = useSessionStore.getState();
      for (const d of now) {
        const was = seen.find((p) => p.id === d.id);
        if (d.path && was && was.page !== d.page) session.page(d.path, d.page);
      }
      // A document that has gone is no longer part of this session.
      for (const was of seen) {
        if (was.path && !now.some((d) => d.id === was.id)) session.close(was.path);
      }
      seen = now;
    });
  }, []);

  // Which providers have an API key. ⚠ NAMES only — this used to load every key
  // into a store and debounce-save the map back, which is precisely what made
  // §H1.6 gate 5 false. Keys are now written straight to Rust and never read
  // back (see `state/secretsStore`).
  useEffect(() => {
    void useSecretsStore.getState().refresh();
  }, []);

  // Install the AI transport (spec_hard §H1.2) with its approval gate (§H1.3).
  // No-op in a browser: without a Tauri runtime there is no Rust to carry the
  // request, and `runtime.ts` says so rather than returning nothing.
  //
  // ⚠ The gate is installed HERE rather than in `AiPanel.tsx` on purpose. A
  // dispatch can arrive from the MCP bridge or an Action Wizard macro with no
  // panel open at all, and §H1.3's confirmation must still happen — an approval
  // UI that only exists while a panel is mounted is not a gate.
  //
  // ⚠ `preApproved` is a SNAPSHOT taken here, so approvals granted mid-turn
  // would not reach `agent.ts`. `aiApprovalStore.request` therefore checks the
  // session list itself before queueing; see its comment.
  useEffect(() => {
    const { request } = useAiApprovalStore.getState();
    // ⚠⚠ TAURI FIRST, AND THE ORDER IS LOAD-BEARING. The desktop host reaches
    // all six providers; the browser one reaches only the keyless local pair,
    // because the rest need a key and §H1.6 gate 5 keeps keys out of the
    // webview. Installing the browser host unconditionally would REPLACE a
    // working six-provider transport with a two-provider one in the app that
    // has the vault. `installTauriAiHost` returns false in a browser, which is
    // what makes this a fallback rather than a guess about the environment.
    const host = { confirm: request, preApproved: sessionPreApproved() };
    if (!installTauriAiHost(host)) installBrowserAiHost(host);
    return () => {
      setAiHost(null);
      // ⚠ Anything still waiting must be answered, or the agent loop waits for
      // ever on an unresolved promise while holding an open history batch.
      useAiApprovalStore.getState().cancelAll("The application closed this request before it was answered.");
      // ⚠ Same reason, and the same direction: an unanswered confirm is an
      // unresolved promise inside whatever asked. `cancelAll` resolves them
      // FALSE — a dropped dialog must refuse, never proceed.
      useConfirmStore.getState().cancelAll();
      /**
       * ⚠⚠ **Same shape again, and the LITERAL is inverted for a reason.** An
       * unanswered password request is an unresolved promise inside
       * `renderer.load`, which sits for ever holding a half-opened document.
       * But it must resolve **`null`**, not `false`: `false` is a VALUE and the
       * renderer would hand it to pdf.js as a password, fail, and re-prompt.
       * Only `null` ends pdf.js's loop, as a `PasswordRequiredError`.
       *
       * ⚠ Wired here because the door census caught it: `passwordStore.cancelAll`
       * was written, documented as "load-bearing on teardown", tested — and
       * called by nothing, so the teardown it describes did not happen. The
       * fifth capability-with-no-door found on 2026-09-07, and the only one
       * that was written that same day.
       */
      usePasswordStore.getState().cancelAll();
    };
  }, []);

  /**
   * Quit guard — closing the WINDOW must not destroy what closing a TAB now asks
   * about.
   *
   * ⚠⚠ **The larger half of the same defect**, in Draft's words: the tab's ✕
   * destroys one document, this gesture destroys every open one, and nothing
   * intercepted it at all — there was no `onCloseRequested` and no
   * `beforeunload` anywhere in `src/` or `src-tauri/src/`.
   *
   * ⚠⚠ **Flush first, ask only about what is stranded.** A document with a
   * sidecar has somewhere for its work to go and is written on the way out.
   * `File ▸ New PDF…` / `File ▸ New from Template…` documents (`amedPath: null`)
   * have nowhere; a document whose write JUST FAILED has somewhere and did not
   * get there. Both are worth a question, and `discardQuestion` says which is
   * which — this branch used to call every stranded document the first kind.
   * ⚠ That claim was measured, not reasoned: driven 2026-08-28 on a PDF in a
   * read-only directory, where the tab's ✕ and this handler described the same
   * document in contradictory terms.
   *
   * ⚠⚠ **THE WAY OUT IS `license_quit`, AND `destroy()` DID NOT WORK — measured,
   * not reasoned.** This first called `getCurrentWindow().destroy()`. Driven
   * against the release AppImage on 2026-08-28 the question appeared and Cancel
   * worked, but **"Discard and quit" dismissed the dialog and left the window
   * open** — the exact "a veto with no path past it" trap this comment used to
   * claim was avoided. `src-tauri/capabilities/default.json` grants only
   * `core:default` and `dialog:default`, and Tauri v2's default set does not
   * carry the destructive window permissions, so the call was denied and the
   * rejection vanished into the handler.
   *
   * `license_quit` is the app's OWN quit — `app.exit(0)`, registered in the
   * invoke handler and already used by the licence gate's Decline and expiry
   * screens — so it is permitted by construction and cannot re-emit
   * close-requested. ⚠ Nothing in TypeScript would have caught this: the
   * `destroy()` call typechecked perfectly. Only running it did.
   *
   * ⚠ The browser half can only be SYNCHRONOUS — `beforeunload` gives no chance
   * to await a save or to show our own dialog, so it does no more than let the
   * browser ask its own generic question. The desktop build is the real one.
   */
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!unsavedDocuments().length) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    let unlisten: (() => void) | undefined;
    let disposed = false;
    if (hasTauri()) {
      void getCurrentWindow()
        .onCloseRequested(async (event) => {
          /**
           * ⚠⚠ **`preventDefault()` UNCONDITIONALLY, AND THE REASON IS NOT THE
           * GUARD.** `@tauri-apps/api`'s own `onCloseRequested` ends:
           *
           *     await handler(evt);
           *     if (!evt.isPreventDefault()) await this.destroy();
           *
           * so "return and let it close" does not let it close — it routes into
           * `destroy()`, which `capabilities/default.json` does not grant
           * (`core:default` + `dialog:default` only). The rejection is swallowed
           * inside Tauri's own async listener and the window silently stays open.
           *
           * ⚠⚠ **Measured 2026-08-28 with NOTHING unsaved: two real
           * `WM_DELETE_WINDOW` messages, window still there, nothing in the log.**
           * The quit guard CAUSED that — before it there was no
           * `onCloseRequested` and the window closed normally — and it shipped
           * because every drive of this handler had used a document with unsaved
           * work, which takes the `license_quit` branch below. The clean exit,
           * which is the common one, had never been run.
           *
           * ⚠ Third instance of one defect: a permitted-looking window call,
           * denied at runtime, rejection swallowed. See `destroy()` in
           * `docs/CLOSE_GUARD_DATA_LOSS.md`. **One exit, and it is `license_quit`.**
           */
          event.preventDefault();
          const pending = unsavedDocuments();
          if (pending.length) {
            const stranded = await flushSavable(pending);
            if (stranded.length) {
              const ok = await confirmAction({
                message: discardQuestion(stranded, "quit"),
                confirmLabel: "Discard and quit",
              });
              if (!ok) return; // stay open
            }
          }
          /**
           * ⚠⚠ Every OPEN document, not just the "unsaved" ones — the whole
           * point is that a document can be entirely safe and still have a PDF
           * with none of its markups. `askToBakePdf` skips the ones whose PDF is
           * already current, so a clean quit still asks nothing.
           */
          const openDocs = useDocumentsStore.getState().documents.map((d) => ({
            id: d.id,
            name: d.name,
            path: d.path,
            envelope: markupsEnvelope(d.id),
          }));
          if (!(await askToBakePdf(openDocs))) return; // stay open
          await invoke("license_quit");
        })
        .then(
          (u) => {
            if (disposed) u();
            else unlisten = u;
          },
          () => {},
        );
    }
    return () => {
      disposed = true;
      window.removeEventListener("beforeunload", onBeforeUnload);
      unlisten?.();
    };
  }, []);

  // Document autosave: persist EVERY unsaved document's markups to its .amed on
  // the configured interval (app.autoSaveInterval seconds; 0 = off / manual
  // only). ⚠ It wrote only the ACTIVE document until 2026-08-28, and the cost
  // was not the background ones — it cancelled the pending write of the document
  // you had just drawn on, if you changed tabs inside the interval.
  /**
   * ⚠⚠ **Every store `markupsEnvelope` READS must be subscribed here.** This
   * watched `useSceneStore` alone, while the envelope carries six stores — so a
   * change confined to Spaces, Flags, Links, Calibration or Stitching **was
   * never written at all**. It rode along only if a scene change happened to
   * follow before the document closed, and closing a document tears every one of
   * those stores down (`onDidRemovePanel`) without saving first.
   *
   * ✅ Measured in the built app on 2026-08-13, driving the Spaces panel: a Space
   * renamed in the panel still read its OLD name in the `.amed` eight seconds
   * later (the interval is 5); selecting a markup — a scene change, and nothing
   * to do with Spaces — flushed it within five; and closing and reopening the
   * document without that scene change lost the rename with no warning and no
   * dirty indicator. `autosaveWiring.test.ts` pins the two lists against each
   * other so the next store added to the envelope cannot forget this.
   *
   * ⚠⚠ The teardown hazard this creates is handled STRUCTURALLY, and the note
   * here used to credit the wrong mechanism. It said the timer "re-reads the
   * active document below and bails when it has changed" — that read is gone now
   * (it was the defect), and the safety never depended on it. `clearDoc` fires
   * these subscriptions, but `onDidRemovePanel` clears the six stores and calls
   * `removeDocument` **synchronously**, and a `setTimeout` callback cannot run
   * inside synchronous code. Any tick therefore reads the store after the
   * closing document has already left it.
   */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const interval = useSettingsStore.getState().settings.app.autoSaveInterval;
      if (interval <= 0) return;
      /**
       * ⚠ Cheap precondition only. Whether a PARTICULAR document is worth
       * writing is decided in the tick, against state read there; this just
       * avoids arming a timer when nothing on screen has anywhere to go.
       */
      if (!useDocumentsStore.getState().documents.some((d) => d.amedPath)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        /**
         * ⚠⚠ **EVERY UNSAVED DOCUMENT, NOT THE ACTIVE ONE.** This read
         * `getActive()` twice — once to arm and once to fire — and bailed if
         * they disagreed. That did not merely skip background documents: it
         * **CANCELLED THE PENDING WRITE OF THE ONE YOU HAD JUST DRAWN ON**, and
         * nothing ever rescheduled it.
         *
         * ⚠⚠ Driven 2026-08-28 on two sheets from disk: drew on `sheetA`,
         * clicked `sheetB`'s tab **one second later**, waited 25 s — `sheetA.amed`
         * byte-identical, holding 1 markup while the document held 2. Then
         * re-activated `sheetA` and waited 12 s more: **still byte-identical.**
         * Re-activating does not flush, so the window is not "until you switch
         * back" — the markup stays in memory only, indefinitely, until that
         * document happens to change again. A crash, an OOM kill or a power cut
         * anywhere in there takes it, and nothing on screen says so.
         *
         * ⚠ The two things the old double-read was protecting are both still
         * protected, and better, because every field is read HERE: `Save As` can
         * adopt a new sidecar while this timer is in flight, and
         * `unsavedDocuments()` reads each `amedPath` at write time rather than
         * from a capture made 5 seconds ago.
         *
         * ⚠⚠ **The teardown hazard is structural, not a race this has to win.**
         * `onDidRemovePanel` clears six stores — which fires these subscriptions
         * — and then calls `removeDocument`, all SYNCHRONOUSLY. A `setTimeout`
         * callback cannot run inside that, so by the time any tick reads the
         * store the closing document is already out of it and cannot have its
         * emptied envelope written over its own sidecar. That is why this is safe
         * to widen from one document to all of them.
         */
        void (async () => {
          let announced = false;
          for (const d of unsavedDocuments()) {
            // ⚠ Nowhere to save — the close and quit guards ask about these.
            if (!d.amedPath) continue;
            const res = await writeSidecar(d.id, d.amedPath, d.envelope);
            /**
             * ⚠ At most ONE banner per tick. `error` is a single slot, so two
             * documents failing together would have the second silently replace
             * the first; the rest are still recorded, and their tabs show it.
             */
            if (!res.ok && res.announce && !announced) {
              announced = true;
              setError(saveFailureMessage(d.name, res.reason));
            }
          }
        })();
      }, interval * 1000);
    };
    const unsubs = [
      useSceneStore.subscribe(schedule),
      useCalibrationStore.subscribe(schedule),
      useFlagsStore.subscribe(schedule),
      useLinksStore.subscribe(schedule),
      useSpacesStore.subscribe(schedule),
      useStitchStore.subscribe(schedule),
    ];
    return () => {
      if (timer) clearTimeout(timer);
      for (const u of unsubs) u();
    };
  }, []);

  // Primary Save = a round-trip PDF (markups drawn + editable data embedded) for
  // the ACTIVE document.
  /**
   * File ▸ Print — compose and spool (§H3).
   *
   * ⚠ The dialog hands back the SAME `PrintJob` its preview was composed from,
   * and `runPrintJob` composes again from that job rather than reusing the
   * preview's bytes. Composing twice is cheap; spooling bytes that came from a
   * job the user then changed is the failure where paper disagrees with what
   * they approved.
   */
  /**
   * §1194 Print Set — compose the active Set through the shared dialog.
   *
   * ⚠ Memoised, because `PrintDialog` re-composes whenever this identity
   * changes and a fresh closure per render would recompose forever.
   */
  const printSetCompose = useCallback(async (job: PrintJob) => {
    const set = useSetsStore.getState().set;
    if (!set) throw new Error("No Set is open.");
    const r = await composeSetForPrint(set, job);
    // ⚠ Surfaced in the dialog BEFORE anything is printed: a stack two sheets
    // short is checked against the index, and by then the paper is spent.
    setSetCollation(describeCollation(r.collation));
    return r;
  }, []);

  const runSetPrint = useCallback(async (job: PrintJob) => {
    const set = useSetsStore.getState().set;
    if (!set) return;
    try {
      setError(null);
      setNotice(null);
      const r = await composeSetForPrint(set, job);
      if ("printer" in job.target && job.target.printer) {
        const [spooled] = await spoolComposedFiles(
          [{ name: `${set.name}.pdf`, bytes: r.bytes }], job.target.printer, job,
        );
        if (!spooled.ok) throw new Error(spooled.error ?? "Spooling failed.");
        setNotice(`Sent ${r.sheets} sheet(s) of "${set.name}" to ${job.target.printer}. ${describeCollation(r.collation)}.`);
      } else {
        setError("Choose a printer, or use Save print-ready PDF.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError, setNotice]);

  const saveSetPrintReady = useCallback(async (job: PrintJob) => {
    const set = useSetsStore.getState().set;
    if (!set) return;
    try {
      setError(null);
      setNotice(null);
      const r = await composeSetForPrint(set, job);
      const target = await pickSavePdf(`${set.name} — print.pdf`);
      if (!target) return;
      await writeFileBytes(target, r.bytes);
      setNotice(`Saved ${r.sheets} sheet(s) to ${target}. ${describeCollation(r.collation)}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError, setNotice]);

  /**
   * The Pages panel's selection, as logical indices, read at the moment a print
   * job runs.
   *
   * ⚠⚠ **Both call sites below passed `selected: []`.** `pagesToPrint` has a
   * complete `"selected"` branch and nothing had ever fed it — a finished engine
   * path reachable only through a caller that hardcoded the empty case, so
   * choosing "Selected pages" would have refused with *"that page selection
   * matches no page"* and looked like the selection was the broken part.
   *
   * ⚠ Read through `getState()` rather than a hook: this runs inside a callback
   * at print time, and the answer must be the selection as it is THEN.
   */
  const selectedPageIndices = useCallback((docId: string): number[] => {
    const sel = usePageSelectionStore.getState().byDoc[docId];
    return sel ? selectedIndices(sel, usePageModelStore.getState().modelOf(docId)) : [];
  }, []);

  const runPrint = useCallback(async (job: PrintJob) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return;
    try {
      setError(null);
      setNotice(null);
      const r = await runPrintJob(active.id, job, { current: active.currentPage, selected: selectedPageIndices(active.id) });
      // ⚠ A NOTICE, not an error — the same call `exportPdf`'s degrade surface
      // made: a successful job reported through `.menubar-error` (which renders
      // in `--danger`) reads as a failure.
      const bits = [`Sent ${r.sheets} sheet${r.sheets === 1 ? "" : "s"} to ${r.target}.`];
      if (r.note) bits.push(r.note);
      if (r.ignoredOptions?.length) bits.push(`This platform ignored: ${r.ignoredOptions.join(", ")}.`);
      setNotice(bits.join(" "));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError, setNotice, selectedPageIndices]);

  /** File ▸ Print ▸ Save print-ready PDF — §H3.1's degrade, and useful alone. */
  const savePrintReady = useCallback(async (job: PrintJob) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return;
    try {
      setError(null);
      setNotice(null);
      const target = await pickSavePdf(`${(active.name || "document").replace(/\.pdf$/i, "")}-print.pdf`);
      if (!target) return;
      const r = await runPrintJob(
        active.id,
        { ...job, target: { savePdf: target } },
        { current: active.currentPage, selected: selectedPageIndices(active.id) },
      );
      setNotice([`Saved ${r.sheets} sheet${r.sheets === 1 ? "" : "s"} to ${target}.`, r.note].filter(Boolean).join(" "));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError, setNotice, selectedPageIndices]);

  /**
   * Make a document BE the file it has just been written to.
   *
   * ⚠⚠ **Without this, Save As wrote a copy and then kept editing the
   * ORIGINAL.** Driven and hashed: Save As to `plan.pdf`, then File ▸ Save, and
   * `BB_test.pdf` — the source, the file the user had just branched away from —
   * was the one that changed. The tab still read `BB_test.pdf` the whole time,
   * so nothing on screen disagreed with the user's belief that they had moved.
   * The same omission made every save of a template copy or a New PDF re-prompt
   * for a path, at `$HOME`, with the default name — an invitation to save one
   * document twice under two names.
   *
   * ⚠ The SIDECAR follows too, which is the half that is easy to leave behind:
   * markup autosave and the version store are both keyed on `amedPath`, so
   * re-pointing only `path` would have left the copy's markups auto-saving into
   * the original's `.amed` — a worse state than before, because it looks right.
   *
   * ⚠ **The new sidecar starts EMPTY of history, deliberately.** Version commits
   * are about the file they were made against; the original keeps its own. What
   * follows the copy is the current state (embedded PDF + the markup envelope),
   * which is what makes the copy openable and complete on its own.
   *
   * ⚠ A target that is itself `.amed` gets NO sidecar. We have just written PDF
   * bytes to that name, and `amedOpen` on it would either fail or write a SQLite
   * header over the file it was asked to protect.
   */
  const adoptSavedPath = useCallback(async (docId: string, target: string, pdfBytes: Uint8Array) => {
    let amedPath: string | null = null;
    if (!/\.amed$/i.test(target)) {
      // ⚠⚠ The app data dir, not beside the target — see `sidecarPath`. A Save As
      // that dropped a `.amed` next to the PDF is half of what the owner reported.
      const side = await sidecarPath(target);
      try {
        await amedOpen(side);
        await amedEmbedPdf(
          side,
          arrayBufferToBase64(
            pdfBytes.buffer.slice(
              pdfBytes.byteOffset,
              pdfBytes.byteOffset + pdfBytes.byteLength,
            ) as ArrayBuffer,
          ),
        );
        if (!(await writeSidecar(docId, side, markupsEnvelope(docId))).ok) throw new Error("sidecar write failed");
        amedPath = side;
      } catch {
        /**
         * ⚠ Sidecar unavailable — the PDF is written, which is the part that
         * matters, and `amedPath` stays null below.
         *
         * ⚠⚠ **The failure state is CLEARED rather than left standing, and that
         * is not a swallow.** This document ends with NO sidecar, so "its last
         * write failed" is the wrong thing to say about it — `amedPath: null`
         * already says the true one, which is that there is nowhere to save. A
         * marker contradicting the close guard's own sentence is the exact
         * defect `engine/documents/discardQuestion.ts` was written to end, and
         * `writeSidecar` would otherwise have recorded one here.
         */
        useSaveHealthStore.getState().clear(docId);
      }
    }
    const name = fileNameOf(target);
    // ⚠ `amedPath` only when the sidecar actually opened, so a failed one leaves
    // the document with no sidecar rather than one pointing at a file we could
    // not write. Autosave skips a document without one.
    useDocumentsStore.getState().updateDocument(docId, { path: target, name, ...(amedPath ? { amedPath } : {}) });
    /**
     * ⚠⚠ **The TAB is dockview's, not the store's.** Its title was set once when
     * the panel was added and nothing re-reads `name`, so the store said
     * `copy1.pdf` while the tab still said `orig.pdf` — which is the whole
     * symptom this fix exists to remove, and it survived the first attempt at it.
     * Found by looking at the tab after a Save As that had otherwise worked.
     */
    const panel = dockApiRef.current?.panels.find((p) => docIdOfPanel(p) === docId);
    panel?.api.setTitle(name);
    useRecentFilesStore.getState().record({ path: target, name });
    useSessionStore.getState().open({ path: target, name });
  }, []);

  const saveDocument = useCallback(async () => {
    const active = useDocumentsStore.getState().getActive();
    const rt = active ? docRegistry.get(active.id) : undefined;
    if (!active || !rt) return;
    try {
      // §450 — "Printing is temporarily disabled while a document is being
      // saved." Both save paths bake the same bytes, so both raise the flag.
      setSavingNow(true);
      setError(null);
      setNotice(null);
      /**
       * ⚠⚠ **The export's own degrade reports, collected so the SAVE can say
       * so.** `onAnnotationDegrade` has existed since 2026-07-31 and no
       * production caller listened, so a markup that never reached the file
       * left no trace anywhere a user could see. Measured baseline: real
       * documents produce nothing here, which is what makes it safe to speak.
       */
      const degrades: { reason: AnnotDegrade }[] = [];
      const fontFallbacks: FontFallback[] = [];
      const baked = await exportOptionsFor(active.id, rt, (_m, reason) => degrades.push({ reason }), (f) => fontFallbacks.push(f));
      const out = await exportAnnotatedPdf(rt.pdfBytes.slice(0), baked.markups, baked.options);
      const known = active.path && /\.pdf$/i.test(active.path) ? active.path : null;
      /**
       * ⚠ The document's OWN name as the default, not `markup.pdf`. This branch
       * is a document with nowhere to go yet — a New PDF, or a copy opened from a
       * template — and it already knows what it is called; offering a generic
       * name was half of why saving one felt like starting over.
       */
      const target = known ?? (await pickSavePdf(active.name || "markup.pdf"));
      if (!target) return;
      await writeFileBytes(target, out);
      /**
       * ⚠ Only when the path was PICKED. Saving a document over its own file
       * changes nothing about which file it is, and re-adopting it would rewrite
       * the sidecar and push a duplicate Recent entry on every `Ctrl+S`.
       */
      if (!known) await adoptSavedPath(active.id, target, out);
      /**
       * ⚠ AFTER the write resolves, never before — `unsaved.ts`'s rule, and it
       * matters more for this baseline than for the sidecar's: recording a PDF
       * write that did not happen makes the close prompt skip the one case it
       * exists for.
       */
      notePdfSaved(active.id, markupsEnvelope(active.id));
      // ⚠ AFTER the write, never before: a notice about a file that was not
      // written is worse than silence. And the success word is the caller's —
      // `summarizeDegrades` owns only the facts.
      // §62.3 — a font fallback is said in the same "Saved — but" as a degrade.
      const degraded = [summarizeDegrades(degrades), summarizeFontFallbacks(fontFallbacks)].filter(Boolean).join("; ") || null;
      if (degraded) setNotice(`Saved — but ${degraded}`);
      // ⚠ In Firefox/Safari this save was a DOWNLOAD — point to Chromium, once.
      const hint = saveHintOnce(degraded ? `Saved — but ${degraded}` : null);
      if (hint) setNotice(hint);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      // ⚠ `finally`, so a failed save does not leave printing disabled for the
      // rest of the session.
      setSavingNow(false);
    }
  }, [adoptSavedPath, setError, setNotice]);

  // Save As = a round-trip PDF to a freshly-picked path (never reuses the source).
  const saveDocumentAs = useCallback(async () => {
    const active = useDocumentsStore.getState().getActive();
    const rt = active ? docRegistry.get(active.id) : undefined;
    if (!active || !rt) return;
    try {
      // §450 — "Printing is temporarily disabled while a document is being
      // saved." Both save paths bake the same bytes, so both raise the flag.
      setSavingNow(true);
      setError(null);
      setNotice(null);
      // ⚠ Same sink as Save, for the same reason — a Save As that quietly drops
      // a markup is the identical failure onto a different path.
      const degrades: { reason: AnnotDegrade }[] = [];
      const fontFallbacks: FontFallback[] = [];
      const baked = await exportOptionsFor(active.id, rt, (_m, reason) => degrades.push({ reason }), (f) => fontFallbacks.push(f));
      const out = await exportAnnotatedPdf(rt.pdfBytes.slice(0), baked.markups, baked.options);
      const target = await pickSavePdf((active.name || "markup").replace(/\.pdf$/i, "") + " copy.pdf");
      if (!target) return;
      await writeFileBytes(target, out);
      /**
       * ⚠⚠ **Save As MOVES the document to the copy — this is the line that was
       * missing.** Without it the copy was written and the next `Ctrl+S` went
       * back to the source: hashed, `BB_test.pdf` was the file that changed after
       * a Save As to `plan.pdf`, with the tab still reading `BB_test.pdf`.
       */
      await adoptSavedPath(active.id, target, out);
      // ⚠ Save As bakes the same bytes as Save, so it clears the same baseline.
      // Missing it here would prompt to save a PDF that was JUST written.
      notePdfSaved(active.id, markupsEnvelope(active.id));
      // §62.3 — a font fallback is said in the same "Saved — but" as a degrade.
      const degraded = [summarizeDegrades(degrades), summarizeFontFallbacks(fontFallbacks)].filter(Boolean).join("; ") || null;
      if (degraded) setNotice(`Saved — but ${degraded}`);
      // ⚠ In Firefox/Safari this save was a DOWNLOAD — point to Chromium, once.
      const hint = saveHintOnce(degraded ? `Saved — but ${degraded}` : null);
      if (hint) setNotice(hint);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      // ⚠ `finally`, so a failed save does not leave printing disabled for the
      // rest of the session.
      setSavingNow(false);
    }
  }, [adoptSavedPath, setError, setNotice]);

  // Combine: insert pages from another PDF into a document. Owns the file dialog +
  // aux-source load (the Pages panel asks via a bus event), then dispatches the
  // undoable page.insertExternal through the conductor. Inserts ALL pages of the
  // picked PDF (page-range selection is a later refinement).
  const insertExternalPages = useCallback(async (docId: string, at: number) => {
    try {
      setError(null);
      const src = await pickDocumentSource();
      if (!src) return;
      const bytes = src.kind === "path" ? await readPdfBytes(src.path) : src.bytes;
      const reg = await registerAuxSource(docId, bytes);
      if (!reg) return;
      await conductor.dispatch("page.insertExternal", {
        docId,
        at,
        source: reg.sourceId,
        sourcePageCount: reg.pageCount,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError]);

  /**
   * §H5 Phase 1 — put finished captures into a document.
   *
   * ## ⚠⚠ IT GOES THROUGH `page.insertExternal`, AND THAT IS THE POINT
   *
   * `scanToPdf` makes a PDF, and inserting a PDF is a path this app already has:
   * `registerAuxSource` + the conductor's `page.insertExternal`. So the captures
   * arrive **undoable, in the page model, with the aux source registered** —
   * none of which a bespoke "insert an image" path would have got for free, and
   * every one of which somebody would have had to remember.
   *
   * ⚠ The DPI travels with each page: `scanToPdf` sizes the page from it, and a
   * wrongly-sized page makes every measurement taken on it wrong, silently. See
   * that module's header — this is a takeoff product.
   *
   * ⚠⚠ **`describeSizing` goes to `setNotice`, not `setError`.** A page whose
   * size nothing measured is not a failure — the capture is there and it is
   * fine to read; what is unsafe is calibrating a scale on it. Red would say
   * "this did not work", which is false.
   */
  const insertScans = useCallback(
    async (pages: ScanPage[], target: ScanTarget) => {
      if (pages.length === 0) return;
      try {
        setError(null);
        setNotice(null);
        setLoading(true);
        const active = useDocumentsStore.getState().getActive();

        if (target.kind === "insert-pages" && active) {
          /* ⚠ `after` is the index of the page they FOLLOW; `page.insertExternal`
             takes the index they are inserted AT. `insertScanPages`' own tests
             pin the same off-by-one from the other side. */
          const { bytes, pages: sizings } = await scanToPdf(pages);
          const reg = await registerAuxSource(active.id, bytes);
          if (!reg) return;
          await conductor.dispatch("page.insertExternal", {
            docId: active.id,
            at: target.after + 1,
            source: reg.sourceId,
            sourcePageCount: reg.pageCount,
          });
          setNotice(describeSizing(sizings));
          return;
        }

        const { bytes, pages: sizings } = await scanToPdf(pages);
        await openBytes(
          uniqueDocumentName("Scan.pdf", openDocumentNames()),
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        );
        setNotice(describeSizing(sizings));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [setError, setNotice, setLoading],
  );

  /** Pick + register the PDF whose pages will replace this document's. Registered
   *  as an aux source (like combine), so nothing is merged — the page model just
   *  points some of its entries at the new file. */
  const pickReplacementSource = useCallback(async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return;
    try {
      setError(null);
      const src = await pickDocumentSource();
      if (!src) return;
      const bytes = src.kind === "path" ? await readPdfBytes(src.path) : src.bytes;
      const reg = await registerAuxSource(active.id, bytes);
      if (!reg) return;
      const name = src.kind === "path" ? fileNameOf(src.path) : src.name;
      setReplaceSrc({ sourceId: reg.sourceId, pageCount: reg.pageCount, name });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError]);

  /** Document ▸ Replace Pages — swap page CONTENT, keep the markups (§257). */
  const replaceDocPages = useCallback(
    async (targets: number[], sourcePages: number[]) => {
      const active = useDocumentsStore.getState().getActive();
      const src = replaceSrc;
      if (!active || !src) return;
      try {
        setError(null);
        await conductor.dispatch("page.replace", {
          docId: active.id,
          source: src.sourceId,
          targets,
          sourcePages,
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [replaceSrc, setError],
  );

  /**
   * A cutout was drawn on an Area measurement (§645, §647).
   *
   * ⚠ Validation lives HERE rather than in the tool, so the rules sit next to
   * each other in `measure/cutouts.ts` and a refusal can say why. Each refusal
   * is a case where subtracting anyway gives a plausible-looking wrong number.
   */
  /**
   * Say so when an outline edit stops a void being subtracted.
   *
   * ⚠⚠ **The other direction of the check below.** `cutout:picked` validates a
   * void as it is DRAWN; nothing watched what happens to one already there.
   * Measured 2026-08-27: dragging one corner of a 100×100 area inside its own
   * void took `netArea` from 9100 to 5000 with nothing on screen. Part of that
   * is a genuine reshape and part is an opening ceasing to exist, and the
   * number alone cannot tell the user which.
   *
   * ⚠ **Watches the SCENE, not the edit sites.** Vertex edits go through the
   * canvas context menu, resize through a grip drag, and there is `markup.move`
   * over MCP and undo/redo besides — instrumenting each is a list to forget
   * something from, which is the defect class this whole area keeps producing.
   * One subscription cannot miss a path.
   *
   * ⚠ It REPORTS; it does not repair. Reshaping an outline is legitimate, the
   * ring stays stored, and editing the outline back makes it count again.
   */
  useEffect(() => {
    let prev = sceneOf(useSceneStore.getState(), activeDocIdReactive ?? "")?.markups ?? [];
    return useSceneStore.subscribe((st) => {
      const now = sceneOf(st, activeDocIdReactive ?? "")?.markups ?? [];
      // ⚠ Reference check first: this fires on EVERY store change, and the
      // comparison below walks rings.
      if (now === prev) return;
      const was = prev;
      prev = now;
      const hit = cutoutDisabledBy(was, now);
      if (hit) setError(CUTOUT_PROBLEM_TEXT[hit.problem]);
    });
  }, [activeDocIdReactive]);

  useEffect(
    () =>
      bus.on("cutout:picked", ({ docId, markupId, ring, ellipse }) => {
        const scene = sceneOf(useSceneStore.getState(), docId);
        const before = scene.markups.find((m) => m.id === markupId);
        if (!before || before.type !== "area") return;
        const candidate = ring ?? ellipseRing(ellipse!.cx, ellipse!.cy, ellipse!.rx, ellipse!.ry);
        const problem = cutoutProblem(before.points, candidate, before.cutouts ?? []);
        if (problem) {
          setError(CUTOUT_PROBLEM_TEXT[problem]);
          return;
        }
        const after = { ...before, cutouts: [...(before.cutouts ?? []), candidate] };
        history.execute(new ModifyMarkupsCommand(docId, [before], [after]));
        useSceneStore.getState().setActiveTool("select");
      }),
    [setError],
  );

  // §1742 Stitching — a matchline or a region was drawn on the sheet.
  useEffect(
    () =>
      bus.on("stitch:matchlinePicked", ({ docId, page, a, b }) => {
        // ⚠ `a` and `b` go in AS DRAWN. `alignMatchlines` joins START to START,
        // so flipping them here would place the joining sheet end-for-end — a
        // layout that looks plausible with every room on the wrong side of the
        // seam, which only a measurement across the join would catch.
        const doc = useStitchStore.getState().ofDoc(docId);
        useStitchStore.getState().addMatchline(docId, {
          id: crypto.randomUUID(),
          page,
          name: nextMatchlineName(doc),
          a,
          b,
        });
        useSceneStore.getState().setActiveTool("select");
      }),
    [],
  );

  useEffect(
    () =>
      bus.on("stitch:regionPicked", ({ docId, page, rect }) => {
        useStitchStore.getState().addRegion(docId, {
          id: crypto.randomUUID(),
          page,
          points: [
            { x: rect.minX, y: rect.minY },
            { x: rect.maxX, y: rect.minY },
            { x: rect.maxX, y: rect.maxY },
            { x: rect.minX, y: rect.maxY },
          ],
        });
        useSceneStore.getState().setActiveTool("select");
      }),
    [],
  );

  // Dynamic Fill clicked a point (§649) — flood, measure, revert to Select.
  useEffect(
    () =>
      bus.on("fill:pointPicked", ({ docId, page, point }) => {
        // §649 — flood the drawing's content layer from the click and turn the
        // traced boundary into an Area measurement. ⚠ Failures are REPORTED:
        // clicking a wall, leaking through a doorway and clicking a speck are
        // three different mistakes with three different fixes, and "nothing
        // happened" would be indistinguishable from a tool that is broken.
        void (async () => {
          // ⚠ Gap Close must be READ HERE, not defaulted. `FILL_FAILURE_TEXT.leaked`
          // tells the user to raise it, so a call that passed no options made that
          // advice a dead end — the message named a control that did nothing.
          // `gapClosePixels` converts the setting's POINTS to the engine's raster
          // pixels and carries `outset` with it (see dynamicFill.ts).
          const gapClose = gapClosePixels(
            useSettingsStore.getState().settings.behavior.dynamicFillGapClose,
          );
          const res = await runDynamicFill(docId, page, point, { gapClose }).catch(() => null);
          if (!res || !res.polygon) {
            const why = res?.failure && res.failure !== "no-document"
              ? FILL_FAILURE_TEXT[res.failure]
              : "That page could not be read for filling.";
            setError(why);
            return;
          }
          const settings = useSettingsStore.getState().settings;
          const markup = areaFromFill(res.polygon, {
            page,
            layerId: sceneOf(useSceneStore.getState(), docId).activeLayerId,
            author: currentAuthor(),
            // §1021 — a fill has no properties of its own; it takes the Area
            // measurement's, so it lands in the same Markups List group as one
            // drawn by hand.
            subject: SUBJECT.area,
            style: resolveToolStyle(settings, "area") as never,
          });
          history.execute(new AddMarkupCommand(docId, markup));

          // §649 — "Automatically creates Spaces AND measurement markups from any
          // shape on the content layer of a drawing." Only the measurement half
          // shipped: `spaceFromFill` was written and tested but called by nobody,
          // so a fill produced no zone and the Spaces panel stayed empty.
          // ⚠ The SAME polygon, not a recomputed one — a Space whose boundary
          // drifted from the Area it was born with would tag markups by a shape
          // nothing on the sheet actually shows.
          const spaces = useSpacesStore.getState().ofDoc(docId).spaces;
          // Captured outside the closure: the narrowing on `res.polygon` does
          // not survive into it.
          const polygon = res.polygon;
          // ⚠ Through the history, not straight to the store. `SpacesCommand`
          // snapshots, so it is only correct while it is the ONLY writer.
          history.execute(
            new SpacesCommand(docId, "Add space", () => {
              useSpacesStore
                .getState()
                .add(
                  docId,
                  spaceFromFill(polygon, page, nextSpaceName(spaces), nextSpaceColor(spaces.length)),
                );
            }),
          );

          useSceneStore.getState().setActiveTool("select");
        })();
      }),
    [setError],
  );

  /**
   * §171 — collect registration picks (Feature_list.md §171).
   *
   * ⚠ Its own effect, not folded in beside `fill:pointPicked`: they share no
   * state and a combined effect would have to compose two unsubscribes by hand.
   */
  useEffect(
    () =>
      bus.on("registration:pointPicked", ({ docId, point }) => {
        // §171 — accumulate; the store decides whether this pick belongs to the
        // sheet the session is expecting.
        const outcome = useRegistrationStore.getState().addPick(docId, point);
        if (outcome === "wrong-document") {
          const want = useRegistrationStore.getState().session;
          const expected =
            useRegistrationStore.getState().expectedDocId() === want?.baseDocId
              ? want?.baseName
              : want?.overName;
          // ⚠ Said out loud. A refused pick that reported nothing looks exactly
          // like a tool that has stopped working.
          setError(`That point is on the wrong sheet — switch to ${expected ?? "the other document"} and click there.`);
          return;
        }
        if (outcome === "complete") {
          const session = useRegistrationStore.getState().session;
          /*
           * ⚠⚠⚠ A FAILED SOLVE STAYS IN THE TOOL, AND UNTIL 2026-09-01 IT DID
           * NOT — WHICH MADE SIX PICKS READ AS "YOU HAVE NOT STARTED".
           *
           * `solve` distinguishes `collinear` from `degenerate` and leaves
           * `result` null for both. This handler used to put the tool away and
           * reopen the dialog UNCONDITIONALLY — and the dialog keys its message
           * off `session.result`, so with none it rendered the *"Plotted at
           * different scales, or scanned crooked?"* prompt and an *"Align sheets
           * — pick 6 points…"* button: **byte-identical to never having picked
           * at all.** The user picks six points, is told nothing, and is invited
           * to start over with no hint why.
           *
           * ⚠⚠ And the sentence written for exactly this — *"Those points lie on
           * a line — undo and pick three that form a triangle"* — lives in
           * `PropertiesBar` behind `activeTool === "registerpoint"`, beside the
           * **Undo point** button it tells the user to press. Switching the tool
           * away made BOTH unreachable, and since the only two places that arm
           * that tool both call `begin()` (which resets `picks` to `[]`), the
           * condition `registerpoint && picks.length >= TOTAL_POINTS` could
           * never hold. **The guidance was dead code, and its own wording is the
           * specification for this branch.** Found by following a coverage lead
           * that looked like a merely-undriven line.
           */
          if (!session?.result) return;
          // Solved: put the tool away and bring back the dialog the session CAME
          // FROM, so the result is judged before it is applied — and so the
          // picks don't strand themselves in the wrong dialog.
          useSceneStore.getState().setActiveTool("select");
          if (session.origin === "compare") setCompareOpen(true);
          else setOverlayOpen(true);
        }
      }),
    [setError],
  );

  // The space tool dragged an area — define the room/zone and revert to Select.
  useEffect(
    () =>
      bus.on("spaces:areaPicked", ({ docId, page, rect, points }) => {
        // Both tools land here. The model has always stored a polygon; the
        // rectangle tool simply supplies its four corners.
        const ring =
          points ??
          (rect
            ? [
                { x: rect.minX, y: rect.minY },
                { x: rect.maxX, y: rect.minY },
                { x: rect.maxX, y: rect.maxY },
                { x: rect.minX, y: rect.maxY },
              ]
            : []);
        if (ring.length < 3) return;
        const existing = useSpacesStore.getState().ofDoc(docId).spaces;
        history.execute(
          new SpacesCommand(docId, "Add space", () => {
            useSpacesStore.getState().add(docId, {
              id: newId(),
              name: nextSpaceName(existing),
              page,
              points: ring,
              color: nextSpaceColor(existing.length),
            });
          }),
        );
        useSceneStore.getState().setActiveTool("select");
      }),
    [],
  );

  /**
   * Erase Content (`Feature_list.md:340`) — the drag is finished; take the text,
   * vectors and images under it out of the document.
   *
   * ⚠⚠ **The tool is disarmed FIRST, before the erase runs.** It is destructive
   * and takes a moment on a big sheet; leaving it armed lets a second drag start
   * against bytes that are already being replaced, and that run would be
   * measured against the PRE-erase document and write its result over the first
   * one's — losing the first erase and its recovery bytes together.
   */
  useEffect(
    () =>
      bus.on("edit:erasePicked", ({ docId, page, rect }) => {
        useSceneStore.getState().setActiveTool("select");
        setNotice("Erasing…");
        void eraseRegions(docId, [{ page, ...rect }])
          .then((o) => setNotice(o.message))
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      }),
    [setError, setNotice],
  );

  // §45.1 — the Edit Text tool clicked: find the run under it and open its dialog.
  // ⚠ The tool STAYS armed, so the next piece of text is one click away.
  useEffect(
    () =>
      bus.on("edit:textPicked", ({ docId, page, point }) => {
        void pickTextRun(docId, page, point)
          .then((r) => (r.kind === "run" ? setEditText({ docId, run: r.run, error: null, busy: false, missing: null, suggestions: [] }) : setNotice(r.message)))
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      }),
    [setError, setNotice],
  );

  // §45.2 — the Edit Paragraph tool clicked a line: highlight its paragraph, change the
  // highlight (Shift), or — on a line already highlighted — open the dialog.
  const openParagraph = useCallback(
    (selection: ParagraphSelection) => {
      const shown = selectionText(selection);
      if (shown === null) setNotice("Some of this paragraph's characters can't be read from the file, so it can't be edited safely.");
      else setEditPara({ selection, shown, error: null, busy: false });
    },
    [setNotice],
  );
  useEffect(
    () =>
      bus.on("edit:paragraphPicked", ({ docId, page, point, shift }) => {
        void pickParagraphLine(docId, page, point, shift)
          .then((r) => {
            if (r.kind === "message") setNotice(r.message);
            else if (r.kind === "open") openParagraph(r.selection);
          })
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      }),
    [setError, setNotice, openParagraph],
  );
  // Stable for the dialog's effect: it re-measures only when the text or the selection changes.
  const editParaSel = editPara?.selection ?? null;
  const measureParagraph = useCallback(
    (text: string) => (editParaSel ? measureParagraphEdit(editParaSel, text) : Promise.resolve({ ok: false as const, message: "" })),
    [editParaSel],
  );
  // Enter opens the highlighted paragraph; Escape drops the highlight. ⚠ Only while the tool
  // is armed and no dialog or field has the keyboard — Enter belongs to whatever is focused.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useSceneStore.getState().activeTool !== "editparagraph" || editPara) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const sel = useEditParagraphStore.getState().selection;
      if (!sel) return;
      if (e.key === "Enter") {
        e.preventDefault();
        openParagraph(sel);
      } else if (e.key === "Escape") useEditParagraphStore.getState().set(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editPara, openParagraph]);
  // The highlight belongs to the tool: leaving the tool drops it.
  useEffect(
    () =>
      useSceneStore.subscribe((s, prev) => {
        if (prev.activeTool === "editparagraph" && s.activeTool !== "editparagraph") useEditParagraphStore.getState().set(null);
      }),
    [],
  );

  // The crop tool dragged a rectangle — crop that page and revert to Select.
  useEffect(
    () =>
      bus.on("pages:cropPicked", ({ docId, page, rect }) => {
        useSceneStore.getState().setActiveTool("select");
        // The rect arrives in the CURRENT canonical space — which, on an
        // already-cropped page, is the cropped sheet. Re-base it onto the source
        // page's own space, since that is where a crop is stored (and where a
        // later rotation has to be able to turn it).
        const entry = usePageModelStore.getState().entryOf(docId, page);
        const base = entry?.crop ? { x: entry.crop.x0, y: entry.crop.y0 } : { x: 0, y: 0 };
        // Clamp to whatever the drag could legitimately cover. On an
        // already-cropped page that is the existing crop (you can only drag
        // within what is displayed); otherwise it is the page itself.
        const shown = docRegistry.get(docId)?.pageSizes.get(page);
        const limitW = entry?.crop ? entry.crop.x1 : shown?.width ?? Number.MAX_SAFE_INTEGER;
        const limitH = entry?.crop ? entry.crop.y1 : shown?.height ?? Number.MAX_SAFE_INTEGER;
        const crop = normalizeCrop(
          {
            x0: rect.minX + base.x,
            y0: rect.minY + base.y,
            x1: rect.maxX + base.x,
            y1: rect.maxY + base.y,
          },
          limitW,
          limitH,
        );
        if (!crop) {
          setError("That crop is too small — drag a larger area.");
          return;
        }
        // Through the conductor, like every other page op, so the menu, a script
        // and the AI panel all take the same path.
        void conductor.dispatch("page.crop", { docId, pages: [page], rect: crop });
      }),
    [setError],
  );

  // The hyperlink tool dragged an area — create the link and revert to Select.
  useEffect(
    () =>
      bus.on("links:areaPicked", ({ docId, page, rect }) => {
        // §1664 — a link armed from the Folder panel points at that file; an
        // ordinary one still gets the harmless self-page default, with Edit
        // Action one click away in the panel.
        const target = useLinksStore.getState().pendingLinkFile;
        // ⚠ Through the history: `LinksCommand` snapshots, so it is only
        // correct while it is the ONLY writer of user edits.
        history.execute(
          new LinksCommand(docId, "Add hyperlink", () => {
            useLinksStore.getState().addHyperlink(docId, {
              id: newId(),
              page,
              x: rect.minX,
              y: rect.minY,
              width: rect.maxX - rect.minX,
              height: rect.maxY - rect.minY,
              action: target ? { kind: "openFile", path: target.path } : { kind: "jumpPage", page },
              ...(target ? { title: target.name } : {}),
            });
          }),
        );
        // ⚠ Clear it here, not on tool change: a target that outlived its pick
        // would silently attach itself to the next link anybody drew.
        useLinksStore.getState().setPendingLinkFile(null);
        useSceneStore.getState().setActiveTool("select");
      }),
    [],
  );

  useEffect(() => {
    return bus.on("pages:insertExternalRequest", ({ docId, at }) => {
      void insertExternalPages(docId, at);
    });
  }, [insertExternalPages]);

  // Export the active document's markups to JSON / CSV / Markdown / XML / XFDF
  // (File ▸ Markup List ▸ Export). JSON round-trips everything; XFDF round-trips
  // the Tier A types and reports the rest.
  const exportMarkups = useCallback(async (format: MarkupsExportFormat) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return;
    try {
      setError(null);
      const scene = sceneOf(useSceneStore.getState(), active.id);
      // XFDF geometry is PDF USER space, so it needs each page's CropBox +
      // /Rotate to map out of canonical. Fetched only for the pages that carry
      // markups, and only for this one format.
      const meta = MARKUPS_EXPORT_META[format];
      const base = (active.name || "markups").replace(/\.pdf$/i, "");
      let text: string;
      if (format === "xfdf") {
        // XFDF geometry is PDF USER space, so it needs each page's CropBox +
        // /Rotate to map out of canonical. Called directly (not through
        // serializeMarkups) so the skipped-type report can be surfaced —
        // dropping types silently is the failure mode the conformance doc
        // warns about.
        const pageSpace = await buildPageSpace(active.id, scene.markups);
        const res = exportXfdf(scene.markups, {
          pageSpace,
          href: active.name || undefined,
          // R5 — hand back what we imported but could not model.
          foreign: useXfdfVaultStore.getState().ofDoc(active.id),
        });
        text = res.xml;
        if (res.skipped.length) {
          const total = res.skipped.reduce((n, s) => n + s.count, 0);
          setError(
            `Exported ${scene.markups.length - total} of ${scene.markups.length} markups. ` +
              `Not yet supported in XFDF: ` +
              res.skipped.map((s) => `${s.count}× ${s.type}`).join(", ") +
              ". Use JSON for a full round-trip.",
          );
        }
      } else {
        text = serializeMarkups(format, {
          markups: scene.markups,
          layers: scene.layers,
          activeLayerId: scene.activeLayerId,
          calibration: useCalibrationStore.getState().ofDoc(active.id),
          flags: useFlagsStore.getState().ofDoc(active.id),
          links: useLinksStore.getState().ofDoc(active.id),
          spaces: useSpacesStore.getState().ofDoc(active.id),
          xfdfVault: useXfdfVaultStore.getState().ofDoc(active.id),
        });
      }
      await saveTextViaPicker(`${base}-markups.${meta.ext}`, meta.ext, text, meta.mime);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError]);

  // Import markups from a JSON envelope OR an XFDF sidecar into the active
  // document (undoable). IDs are regenerated and markups re-homed to the active
  // layer so importing into any document is safe.
  const importMarkups = useCallback(async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return;
    try {
      setError(null);
      const raw = await pickTextFile(".json,.xfdf,application/json,application/vnd.adobe.xfdf");
      if (!raw) return;
      let markups: Markup[];
      if (/^\s*<\?xml|<xfdf[\s>]/.test(raw)) {
        // XFDF geometry is user space; map it back through each page's CropBox +
        // /Rotate. Page geometry is fetched for every page of the doc, since we
        // don't know which the sidecar targets until it's parsed.
        const probe = parseXfdf(raw, { newId });
        const space = await buildPageSpace(active.id, probe.markups);
        const res = parseXfdf(raw, { pageSpace: space, newId });
        markups = res.markups;
        // R5: annotations we can't model are kept verbatim so a later export
        // doesn't delete them. Appended, so importing a second reviewer's
        // sidecar doesn't discard the first one's.
        useXfdfVaultStore.getState().add(active.id, res.foreign);
        if (!markups.length && !res.foreign.length)
          throw new Error("No importable annotations in that XFDF.");
        // Never degrade silently (conformance doc §Foreign-provenance).
        if (res.skipped.length) {
          setError(
            `Imported ${markups.length}. ` +
              res.skipped.map((s) => `${s.count}× <${s.tag}>`).join(", ") +
              ` can't be edited here, but ${res.skipped.length === 1 ? "it is" : "they are"} ` +
              `preserved and will be written back on export.`,
          );
        }
      } else {
        const payload = parseMarkupsPayload(JSON.parse(raw));
        if (!payload) throw new Error("Unrecognised markups file (expected JSON or XFDF)");
        markups = payload.markups;
      }
      const layerId = sceneOf(useSceneStore.getState(), active.id).activeLayerId;
      const imported = markups.map((m) => ({ ...m, id: newId(), layerId }));
      if (imported.length) history.execute(new AddMarkupsCommand(active.id, imported));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError]);

  // Ctrl/Cmd+S saves the PDF; Ctrl/Cmd+Shift+S is Save As; Ctrl/Cmd+N is New PDF;
  // Ctrl/Cmd+P opens Print (Feature_list.md:62).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      /**
       * ⚠⚠ **Not while a chooser is open.** `Ctrl+S` here would ask for a path
       * while an unanswered request was already on screen, and
       * `serveFileDialog`'s listener is replaced rather than added to — the
       * first caller's promise would never resolve and its save would hang
       * silently for the rest of the session. Same for `Ctrl+N`, which would
       * open the New PDF dialog underneath the chooser.
       */
      if (fileDialogShowing()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (e.shiftKey) void saveDocumentAs();
        else void saveDocument();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setNewPdfOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
        // ⚠ `preventDefault` matters more here than elsewhere: without it the
        // WEBVIEW's own print dialog opens on top of ours, which is exactly the
        // `window.print()` path §H3.1 refused — no range, no scale, no markup
        // control, re-rasterised through the browser engine.
        e.preventDefault();
        if (useDocumentsStore.getState().getActive()) setPrintOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saveDocument, saveDocumentAs]);

  // Shared open core: given the decoded PDF bytes (+ optional sidecar path /
  // markups), render page 1, hydrate the scene, add the document + its viewport
  // pane, and record it as recent. Callers supply the bytes from a filesystem
  // path (openPath) or from a browser-picked file (openBytes). `path` is null for
  // an in-memory pick (no reopenable location → not recorded as recent).
  const finishOpen = useCallback(
    async (
      pdfBytes: ArrayBuffer,
      opts: { path: string | null; amedPath: string | null; name: string; markupsRaw: string | null },
    ) => {
      /**
       * §H11.3 — refuse a rights-managed file BEFORE anything renders.
       *
       * ⚠⚠ **The refusal is the feature.** §H11.1: the failure this prevents is
       * partially parsing a rights-protected file and rendering garbage that
       * LOOKS LIKE A DRAWING. A document-control tool that mis-renders a
       * controlled document is worse than one that declines it — the person
       * reading it has no way to tell which they are looking at.
       * ⚠ Checked here rather than inside the renderer: by the time pdf.js has
       * an opinion it has already begun parsing, and the point is not to start.
       * ⚠ A `/Standard` (password) file is NOT caught — it goes on to §H7's
       * password flow untouched.
       */
      const handler = await securityHandlerOf(pdfBytes);
      if (isRightsManaged(handler)) throw new Error(rightsManagedReason(handler));

      const renderer = new PdfJsRenderer();
      /**
       * §H7 Phase 1's door. ⚠⚠ **The retry loop is INSIDE `load`** — it asks
       * again on a wrong password, up to three times, and turns a `null` answer
       * into `PasswordRequiredError`. So this is a callback, not a retry: there
       * is no second `load`, no reconstructed renderer and no state machine
       * here, and adding one would fight the loop that already works.
       *
       * ⚠ `requestPassword` had existed and been tested since Phase 1 with **no
       * product caller** — every one of the six `load()` sites in `src/ui`
       * omitted it, so a protected file could not be opened at all. *A test is
       * a caller, so every gate reported it healthy.*
       *
       * ⚠ THIS SITE ONLY, deliberately. The thumbnail helper and the two batch
       * loops also call `load`, and prompting once per file through a
       * forty-file batch is a different feature and a worse one; batch reports
       * a protected file as skipped, with a reason, which is the right
       * behaviour there.
       */
      await renderer.load(pdfBytes, {
        requestPassword: (req) => askPassword({ name: opts.name, ...req }),
      });
      // Base raster at device-pixel density (renderPage caps huge sheets); sharp
      // deep zoom is layered on via region rendering in the Viewport.
      const page = await renderer.renderPage(0, window.devicePixelRatio || 1);

      // Prefer markups embedded in the PDF (round-trip); fall back to the sidecar.
      // Both yield a MarkupsPayload (markups + layers + active layer); legacy
      // bare-array data normalizes to empty layers (parseMarkupsPayload).
      /**
       * ⚠⚠⚠ **A DOCUMENT WHOSE MARKUP RECORD COULD NOT BE READ MUST NOT LOOK
       * LIKE A DOCUMENT WITH NO MARKUPS.** `getEmbeddedMarkups` used to swallow
       * a pdf-lib parse failure and answer `null`, which is the same answer a
       * clean unmarked-up file gives — so the sheet opened blank, the user
       * worked, and the FIRST thing that said anything was the save.
       *
       * ▶ Measured 2026-09-08 (`documents/markupsAttachment.test.ts`): every
       * input that makes the read throw makes `exportPdf`'s own
       * `PDFDocument.load` throw with the IDENTICAL message. So the file could
       * never have been saved, and the only thing the catch bought was moving
       * the discovery of that to an hour later.
       *
       * ⚠ It still OPENS. pdf.js is more tolerant than pdf-lib and renders these
       * files perfectly, so refusing the open would take away viewing that works
       * today. The failure is stated at the moment it is known instead.
       * ⚠⚠ **This is NOT a claim that the document is safe to edit.** It cannot
       * be saved, and the save will say so in its own words. Declining the open
       * outright — the choice `isRightsManaged` makes forty lines above, for the
       * same reason — is a product call and is the owner's, not a sweep's.
       */
      let payload: MarkupsPayload | null = null;
      /**
       * ⚠⚠⚠ **DID THE MARKUPS COME OUT OF THE PDF, OR OUT OF THE SIDECAR?**
       * The close prompt asks "does the file on disk contain this work", and at
       * open the answer is yes ONLY if the payload came from the PDF's own
       * attachment. A document restored from its `.amed` sidecar has a PDF that
       * never had those markups — recording it as current here would suppress
       * the very prompt this exists for, on exactly the documents that need it.
       */
      let payloadFromPdf = false;
      try {
        payload = await renderer.getEmbeddedMarkups();
        payloadFromPdf = payload !== null;
      } catch (e) {
        setError(
          `This document's markup record could not be read (${e instanceof Error ? e.message : String(e)}). ` +
            `Any markups already inside it are NOT shown, and this file cannot be saved.`,
        );
      }
      if (!payload && opts.markupsRaw) {
        try {
          payload = parseMarkupsPayload(JSON.parse(opts.markupsRaw));
        } catch {
          /* ignore corrupt markups */
        }
      }
      const markups = payload?.markups ?? [];
      const layers: Layer[] = payload?.layers ?? [];
      const activeLayerId: string | null = payload?.activeLayerId ?? null;
      const calibration = payload?.calibration;

      // Open ADDS a document (multiple may be open at once); each becomes a
      // dockview tab. The new panel becomes active → drives activeDocId.
      const id = newId();
      docRegistry.set(id, {
        renderer,
        pdfBytes,
        pages: new Map([[0, page]]),
        pageSizes: new Map([[0, { width: page.width, height: page.height }]]),
        thumbnails: new ThumbnailCache((logical, w) => {
          // Resolve the LOGICAL page → its source page + rotation (or a blank),
          // and the renderer that owns that source (self or an inserted external).
          const e = resolvePageEntry(id, logical);
          if (e?.blank) return makeBlankThumb(e.blank.width, e.blank.height, w);
          const rt = docRegistry.get(id);
          const r = (rt && e && sourceRendererFor(rt, e)) || renderer;
          return r.renderThumbnail(e?.sourceIndex ?? logical, w, e?.rotate ?? 0, e?.crop);
        }),
      });
      // Warm the page labels so the synchronous readers (the {sheet} stamp
      // token) see real sheet names without waiting for the Pages panel.
      void ensurePageLabels(id);
      useSceneStore.getState().createScene(id);
      // createScene seeds a default layer; a saved doc overrides it with its own.
      if (layers.length) {
        useSceneStore.getState().setLayers(id, layers);
        useSceneStore.getState().setActiveLayer(id, activeLayerId);
      }
      if (markups.length) useSceneStore.getState().insertMarkups(id, markups);
      // ⚠ Default, page overrides AND regions — see `hasCalibrationState`: a
      // regions-only document used to reopen uncalibrated.
      if (calibration && hasCalibrationState(calibration)) useCalibrationStore.getState().setDoc(id, calibration);
      // Panel-only flag state (unlinked flags / panel order). Linked flags need
      // nothing here — they arrived with `markups`.
      if (payload?.flags && !isEmptyDocFlags(payload.flags))
        useFlagsStore.getState().setDoc(id, payload.flags);
      if (payload?.links && !isEmptyDocLinks(payload.links))
        useLinksStore.getState().setDoc(id, payload.links);
      // §1719 — a PDF authored elsewhere shows its own Named Destinations as
      // Places. In the background, and AFTER the payload's own links are set, so
      // `mergePdfPlaces` can let an authored Place win a name clash. Failure is
      // silent by design: a document with no `/Dests`, or an unreadable name
      // tree, simply contributes no Places.
      void renderer
        .getNamedDestinations()
        .then((dests) => {
          if (!dests?.length) return;
          useLinksStore.getState().mergePdfPlaces(
            id,
            dests.map((d) => ({
              id: newId(),
              name: d.name,
              page: d.page,
              x: d.x,
              y: d.y,
              fromPdf: true as const,
            })),
          );
        })
        // ⚠ Class B: the Places panel simply shows none. Nothing WRITES from it.
        .catch((e) => {
          console.warn(
            `links: this document's named destinations could not be imported as Places ` +
              `(${String(e)}). Its own /Link annotations are unaffected.`,
          );
        });
      // §1730 — a PDF authored elsewhere carries its own `/Link` annotations:
      // on a real bid set those ARE the keynote and detail cross-references.
      // ⚠ Measured: `FHES_Bid_Set_Drawings.pdf` has 515 of them and we imported
      // none, so every keynote was dead. Runs AFTER the payload's own links are
      // set, in the background, and replaces only the `fromPdf` set — see
      // `importDocumentLinks`, which is idempotent precisely because this fires
      // on every open. Failure is silent: a document with no links, or a
      // malformed annots array, simply contributes none.
      void importDocumentLinks(id).catch((e) => {
        // ⚠ Class B. `importDocumentLinks` is idempotent and fires on every open,
        // so a transient failure self-heals on the next one — but silently, and
        // a document whose links never appear looked identical to one with none.
        console.warn(
          `links: this document's own /Link annotations could not be imported (${String(e)}). ` +
            `Links you authored are unaffected.`,
        );
      });
      if (payload?.spaces && !isEmptyDocSpaces(payload.spaces))
        useSpacesStore.getState().setDoc(id, payload.spaces);
      // §1742 — regions/matchlines are document data, so they have to come back
      // with the document. Without this the panel is empty after every reopen.
      if (payload?.stitch && !isEmptyStitch(payload.stitch))
        useStitchStore.getState().setDoc(id, payload.stitch);
      // R5 vault — a third party's annotations must survive a save/reopen too.
      if (payload?.xfdfVault?.length)
        useXfdfVaultStore.getState().setDoc(id, payload.xfdfVault);

      const pageCount = renderer.pageCount();
      // Seed the logical page-order/rotation model as identity (physical order).
      // Page reorder/insert/delete/rotate mutate THIS, not the source PDF, until
      // export flattens it back (engine/state/pageModelStore.ts).
      usePageModelStore.getState().setModel(id, identityModel(pageCount));
      // Pull in the PDF's OWN annotations (a sheet marked up in Revu/Acrobat)
      // as editable markups. In the background: on a large set this walks every
      // page, and the document should open immediately regardless.
      // Runs for every document: annotations a reviewer added in Revu land as
      // markups, while the ones we wrote ourselves are recognised by /NM and
      // skipped rather than duplicated.
      void importPdfAnnotations(
        id,
        renderer,
        pageCount,
        markups,
        activeLayerId,
      )
        .then((res) => {
          if (!res.added && !res.skipped.length && !res.failedPages.length) return;
          const parts: string[] = [];
          if (res.added) parts.push(`Imported ${res.added} markup${res.added === 1 ? "" : "s"} from this PDF's annotations.`);
          // ⚠ Never let a failed page pass as a short count. One page's import can
          // fail without costing the others (engine/import/perPage.ts), and saying
          // WHICH sheets came in incomplete is the difference between a reported
          // gap and silent data loss.
          if (res.failedPages.length)
          parts.push(
            `Could not read the annotations on page${res.failedPages.length === 1 ? "" : "s"} ` +
              `${res.failedPages.map((p) => p + 1).join(", ")} — everything else was imported.`,
          );
          /**
           * Never degrade silently — say what we couldn't make editable.
           *
           * ⚠ `/Popup` is excluded: it's the comment balloon attached to another
           * annotation, not an object on the sheet, so naming it reads as a
           * phantom failure.
           *
           * ⚠⚠ **`/Link` is excluded for a STRONGER reason — the sentence was
           * FALSE about it.** `importDocumentLinks` runs on every open and
           * imports `/Link` annotations into the Links panel, where they are
           * listed, editable and clickable. Reporting them as *"can't be
           * selected or edited yet"* described the one annotation type this app
           * handles BETTER than the rest.
           * ▶ Measured on the owner's transcript, 2026-09-08: 6 `/Link` annotations,
           * a banner reading "6× Link still shows on the sheet but can't be
           * selected or edited yet", and all six present in the Links panel.
           * ⚠ They are skipped by `markupsFromAnnots` because a link is not a
           * MARKUP — which is a fact about our model, not a limitation worth
           * interrupting somebody with.
           */
          const HANDLED_ELSEWHERE = new Set(["Popup", "Link"]);
          const notable = res.skipped.filter((s) => !HANDLED_ELSEWHERE.has(s.subtype));
          if (notable.length)
          parts.push(
            `${notable.map((s) => `${s.count}× ${s.subtype}`).join(", ")} ` +
              `still shows on the sheet but can't be selected or edited yet — ` +
              `left untouched in the file so nothing is lost on save.`,
          );
          setError(parts.join(" "));
        })
          // Symmetry with `importDocumentLinks` two calls up, which has always had
          // this. Without it a throw here was an unhandled rejection AND lost every
          // imported markup with no message at all.
          // ⚠ Class B. The per-page failures already reach the user through
          // `failedPages`; what this catches is the REPORTING chain itself
          // throwing, which said nothing at all.
        .catch((e) => {
          console.warn(
            `import: the annotation-import report could not be produced (${String(e)}). ` +
              `Markups that imported are in the scene; the summary is missing.`,
          );
        });

      /**
       * ⚠⚠ The baseline for "unsaved". Captured HERE, with the sidecar's own
       * markups already loaded into the stores, so a sheet that arrives marked
       * up does not read as unsaved work — see `engine/documents/unsaved.ts`.
       */
      noteSaved(id, markupsEnvelope(id));
      /**
       * ⚠⚠ The SECOND baseline — what the PDF itself contains — and it is
       * recorded only when the payload came FROM the PDF. A document restored
       * from its sidecar leaves this untracked, which `isPdfStale` reads as
       * stale: correct, because the file on disk really does lack that work, and
       * the close prompt is exactly the thing that should say so.
       * ⚠ A document with no payload at all (a clean PDF nobody has marked up)
       * IS current: an empty envelope is what that file contains.
       */
      if (payloadFromPdf || !payload) notePdfSaved(id, markupsEnvelope(id));
      useDocumentsStore.getState().addDocument({
        id,
        path: opts.path,
        amedPath: opts.amedPath,
        name: opts.name,
        pageCount,
        currentPage: 0,
        schemaVersion: 1,
      });
      const api = dockApiRef.current;
      if (api) {
        // Reclaim the center placeholder before the first real view docks there.
        const empty = api.getPanel(EMPTY_PANEL_ID);
        if (empty) api.removePanel(empty);
        const pos = docAreaPosition(api, useSettingsStore.getState().settings.layout);
        api.addPanel({
          id: `view:${newId()}`,
          component: "viewport",
          tabComponent: "view",
          title: opts.name,
          params: { docId: id },
          ...(pos ? { position: pos } : {}),
        });
      }
      // Only a real, reopenable path belongs in the Open Recent list.
      if (opts.path) {
        useRecentFilesStore.getState().record({ path: opts.path, name: opts.name });
        useSessionStore.getState().open({ path: opts.path, name: opts.name });
      }
      bus.emit("document:opened", { path: opts.path ?? opts.name, pageCount });
      /**
       * ⚠ The id, for callers that have to address the document they just
       * opened. Every existing caller ignores it and is unchanged.
       *
       * ⚠⚠ The one that does not is §39.0's macro batch host, which needs it for
       * the whole of its contract — it opens a file, replays a macro INTO that
       * document, bakes it and closes it, and cannot do any of the last three
       * without a handle. Returning the id is what stopped that host needing a
       * second way to open a PDF: the alternative on the table was a headless
       * open beside this one, which would be six hundred lines of decisions
       * (rights-managed refusal, the password retry, the embedded payload, the
       * annotation import) duplicated and free to drift.
       */
      return id;
    },
    [],
  );

  // Open a document from a known filesystem path (File ▸ Open on desktop, Open
  // Recent, and the Folder panel's Recent list). Reads bytes + sidecar, then
  // delegates to finishOpen.
  const openPath = useCallback(async (path: string) => {
    try {
      setError(null);
      setLoading(true);

      const isProject = /\.amed$/i.test(path);
      let amedPath: string;
      let pdfBytes: ArrayBuffer;
      let markupsRaw: string | null = null;

      if (isProject) {
        // Secondary format: a self-contained .amed project (embedded PDF).
        amedPath = path;
        const b64 = await amedLoadPdf(path);
        if (!b64) throw new Error("This .amed has no embedded PDF");
        pdfBytes = base64ToArrayBuffer(b64);
        markupsRaw = await amedLoadDoc(path);
      } else {
        /**
         * Primary format: a PDF. Editable state is kept in a sidecar `.amed`.
         *
         * ⚠⚠ **NOT `path.replace(/\.pdf$/i, "") + ".amed"` any more.** That put
         * the sidecar next to the user's document, so merely OPENING a PDF left
         * a second file in their folder — and Save As left another. The owner,
         * 2026-09-08: Save As should produce only the PDF, with its markups in it.
         * ▶ `sidecarPath` answers, and returns an EXISTING sibling when there is
         * one, so nobody's current work moves.
         */
        if (!hasTauri()) {
          /* ⚠⚠ A browser's "path" is a download's name — see `ipc/browserOpen.ts`.
             The copy the save kept is reopened first; nothing is re-embedded from it. */
          const r = await resolveBrowserOpen(path, {
            sidecarPath,
            loadPdfCopy: amedLoadPdf,
            loadMarkups: amedLoadDoc,
            fetchPdf: readPdfBytes,
          });
          amedPath = r.amedPath;
          markupsRaw = r.markupsRaw;
          if (r.kind === "copy") {
            pdfBytes = base64ToArrayBuffer(r.pdfBase64);
          } else {
            pdfBytes = r.pdfBytes;
            try {
              await amedEmbedPdf(amedPath, arrayBufferToBase64(pdfBytes));
            } catch {
              /* sidecar unavailable — still open the PDF */
            }
          }
        } else {
          amedPath = await sidecarPath(path);
          pdfBytes = await readPdfBytes(path);
          try {
            await amedOpen(amedPath);
            await amedEmbedPdf(amedPath, arrayBufferToBase64(pdfBytes));
            markupsRaw = await amedLoadDoc(amedPath);
          } catch {
            /* sidecar unavailable — still open the PDF */
          }
        }
      }

      await finishOpen(pdfBytes, { path, amedPath, name: fileNameOf(path), markupsRaw });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [finishOpen, setError, setLoading]);

  /**
   * ## ⚠⚠⚠ DOCUMENTS THE OS HANDS US — "Open With", a double-click, a drag
   *
   * Reported by the owner on macOS, 2026-09-08: right-click ▸ Open With ▸ Redline and
   * **nothing opened**. Measured in the source rather than guessed —
   * `src-tauri/` had no `RunEvent`, no `env::args` and no deep-link handling of
   * any kind, so the app launched and ignored whatever it was given, on every
   * platform. It went unnoticed because the app is normally started from a
   * launcher and files are opened through its own dialog.
   *
   * ⚠⚠ TWO SOURCES, because the platforms disagree: Linux and Windows pass the
   * path as an argv entry, macOS sends an Apple Event
   * (`RunEvent::Opened`). Both feed one queue in `openwith.rs`, so this has one
   * thing to ask.
   * ⚠ And TWO MOMENTS: the queue for what arrived before the webview existed,
   * and the event for a document opened while the app is already running — macOS
   * reuses the running instance rather than launching a second one, so polling
   * only at startup opens the first document and silently ignores every one
   * after it.
   *
   * ⚠ `openPath` reports its own failures through `setError`, so a path that has
   * since moved says so rather than doing nothing — which is what the whole
   * feature was doing before this.
   */
  useEffect(() => {
    let cancelled = false;
    const openAll = (paths: readonly string[]) => {
      for (const p of paths) if (!cancelled) void openPath(p);
    };
    void takePendingOpens().then(openAll);
    let un: (() => void) | undefined;
    void onOpenWith(openAll).then((u) => {
      if (cancelled) u();
      else un = u;
    });
    return () => {
      cancelled = true;
      un?.();
    };
  }, [openPath]);


  // Open a document from bytes the user picked in the browser (web preview build,
  // where there are no filesystem paths). PDF only; no sidecar / recent entry.
  const openBytes = useCallback(async (name: string, pdfBytes: ArrayBuffer): Promise<string | null> => {
    try {
      setError(null);
      setLoading(true);
      return (await finishOpen(pdfBytes, { path: null, amedPath: null, name, markupsRaw: null })) ?? null;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setLoading(false);
    }
  }, [finishOpen, setError, setLoading]);

  // File ▸ New PDF: create a blank PDF from the dialog's template/size/count and
  // open it as a fresh document (no path/sidecar until the user saves).
  /**
   * File ▸ New from Template — open a PDF as a NEW, untitled document.
   *
   * There is no Feature_list section for this (it exists only as a menu stub),
   * so the scope is a judgement call: a template is an ordinary PDF — a
   * title-block sheet, a standard detail — and starting from one means getting
   * its content AND its markups, but **detached from the source file** so Save
   * can't overwrite the template itself. That's the whole difference from Open:
   * `path` is null, so saving asks where to put it.
   */
  // Open bytes the app produced itself (Overlay Pages, and the conductor's
  // `doc.overlay` action — see engine/conductor/actions.ts).
  useEffect(
    () => bus.on("document:openBytes", ({ name, bytes, onOpened }) => void openBytes(name, bytes).then((id) => onOpened?.(id))),
    [openBytes],
  );

  const newFromTemplate = useCallback(async () => {
    try {
      setError(null);
      const src = await pickDocumentSource();
      if (!src) return;
      const bytes = src.kind === "path" ? await readPdfBytes(src.path) : src.bytes;
      const base = (src.kind === "path" ? fileNameOf(src.path) : src.name).replace(/\.pdf$/i, "");
      await openBytes(uniqueDocumentName(`${base} (from template).pdf`, openDocumentNames()), bytes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [openBytes, setError]);

  const createNewPdf = useCallback(
    async (opts: { width: number; height: number; pageCount: number }) => {
      try {
        setError(null);
        setLoading(true);
        const bytes = await createBlankPdf(opts);
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const name = uniqueDocumentName("Untitled.pdf", openDocumentNames());
        await finishOpen(buf, { path: null, amedPath: null, name, markupsRaw: null });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [finishOpen, setError, setLoading],
  );

  // Document ▸ Extract Pages: bake the active doc (markups + page order/rotation
  // flattened), copy the chosen LOGICAL pages into a new PDF, and save/download
  // it. "Delete after" then removes those pages from the source (undoable).
  const extractDocPages = useCallback(
    async (indices: number[], deleteAfter: boolean) => {
      const active = useDocumentsStore.getState().getActive();
      const rt = active ? docRegistry.get(active.id) : undefined;
      if (!active || !rt || !indices.length) return;
      try {
        setError(null);
        setLoading(true);
        const scene = sceneOf(useSceneStore.getState(), active.id);
        const baked = await exportAnnotatedPdf(
          rt.pdfBytes.slice(0),
          scene.markups,
          {
            layers: scene.layers,
            activeLayerId: scene.activeLayerId,
            calibration: useCalibrationStore.getState().ofDoc(active.id),
            pageModel: usePageModelStore.getState().modelOf(active.id),
            sources: exportSourcesFor(active.id),
            pageLabels: await resolveExportLabels(active.id),
          },
        );
        const out = await extractPages(baked, indices);
        /**
         * ⚠⚠ **Defect 31.** Building the subset is what drops the page-indexed
         * data: `extractPages` copies page CONTENT into a fresh document, so the
         * embedded payload, the `/Link` annotations and the page labels do not
         * come along — which is why the exporter above was never the place to fix
         * it. Remap onto the surviving pages, drop what dangles, and SAY SO
         * (the owner's ruling, the §1634 shape).
         */
        const { data: sub, report } = remapToPageSubset(
          {
            markups: scene.markups,
            flags: useFlagsStore.getState().ofDoc(active.id),
            links: useLinksStore.getState().ofDoc(active.id),
            spaces: useSpacesStore.getState().ofDoc(active.id),
            stitch: useStitchStore.getState().ofDoc(active.id),
            // ⚠ `resolveSubsetLabels`, not `resolveExportLabels`: the latter
            // answers `undefined` for "leave the source's own labels alone",
            // which a NEW document built by copying pages does not have. ✅ Drove
            // it: an A-101/A-102/A-103 fixture extracted to a file with no labels
            // at all while everything else arrived remapped.
            pageLabels: await resolveSubsetLabels(active.id),
          },
          indices,
        );
        const finished = await finishPageSubset(
          out,
          {
            markups: [...(sub.markups ?? [])],
            layers: scene.layers,
            activeLayerId: scene.activeLayerId,
            calibration: useCalibrationStore.getState().ofDoc(active.id),
            flags: sub.flags ?? EMPTY_DOC_FLAGS,
            links: sub.links ?? EMPTY_DOC_LINKS,
            spaces: sub.spaces ?? EMPTY_DOC_SPACES,
            stitch: sub.stitch,
            // ⚠ Carried WHOLE, and that is a stated limitation rather than a
            // clean answer: the vault is another tool's verbatim XFDF (R5), so
            // its own page references are NOT remapped — this repo does not model
            // that XML. Dropping it would lose a third party's annotations
            // outright, which is the worse of the two.
            xfdfVault: useXfdfVaultStore.getState().ofDoc(active.id),
          },
          sub.pageLabels ? [...sub.pageLabels] : undefined,
        );
        const base = (active.name || "document").replace(/\.pdf$/i, "");
        const target = await pickSavePdf(`${base}-extract.pdf`);
        if (!target) return;
        await writeFileBytes(target, finished);
        // ⚠ AFTER the write: a notice about a file that was not written is worse
        // than none. The count is of what was DONE, not of what was asked for.
        const lost = describeSubsetLosses(report);
        setNotice(
          `Extracted ${indices.length} page(s).` + (lost ? ` ${lost}` : ""),
        );
        // Move (not copy): drop the extracted pages from the source, undoably.
        if (deleteAfter) await conductor.dispatch("page.delete", { docId: active.id, pages: indices });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [setError, setLoading],
  );

  /* ── Flatten / Unflatten markups (§295, §297) ───────────────────────────── */
  const [flattenOpen, setFlattenOpen] = useState(false);
  /* File ▸ Combine… — the stapler. `files` is only the seed; the DIALOG owns the
     order once it is open, because rearranging is the operation's whole point. */
  const [combineOpen, setCombineOpen] = useState(false);
  const [combineBusy, setCombineBusy] = useState(false);
  const [combineError, setCombineError] = useState<string | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  // Which entry point opened Print — File ▸ Print is document-scoped, §1905's
  // Print Pages opens on the Pages panel's selection. One dialog, two defaults.
  const [printScope, setPrintScope] = useState<"document" | "selection">("document");
  /** §1194 — Print Set runs through the SAME dialog, from collated bytes. */
  const [printSetOpen, setPrintSetOpen] = useState(false);
  const [setCollation, setSetCollation] = useState<string | null>(null);
  /** §450 — printing is disabled while a document is being saved. */
  const [savingNow, setSavingNow] = useState(false);
  const [headerOpen, setHeaderOpen] = useState(false);
  const [watermarkOpen, setWatermarkOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);

  /** §402 — publish the markups as a PDF report. */
  const generateSummary = useCallback(async (opts: SummaryOptions) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return;
    try {
      setError(null);
      setLoading(true);
      const scene = sceneOf(useSceneStore.getState(), active.id);
      const labels = docRegistry.get(active.id)?.pageLabels ?? null;
      const summary = buildSummary(
        scene.markups,
        opts,
        (p) => resolvePageLabel(active.id, p, labels),
      );
      const bytes = await renderSummaryPdf(summary, {
        documentName: active.name || "Document",
        title: opts.title,
        generated: new Date().toLocaleString(),
      });
      const stem = (active.name || "document").replace(/\.pdf$/i, "");
      const target = await pickSavePdf(`${stem} — markups summary.pdf`);
      if (!target) return;
      await writeFileBytes(target, bytes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [setError, setLoading]);

  /**
   * Per-page token values for Headers & Footers.
   *
   * Built HERE, from the stores, so `engine/headers` stays pure — it never reads
   * a store and never touches the clock, which is what lets it be tested.
   */
  /**
   * §141 — the scale and units the legend's totals are formatted in.
   *
   * ⚠ Passed rather than defaulted inside the exporter. `buildLegend` formats
   * every total through the units, so a guessed default prints numbers in the
   * wrong system — confidently, in ink, on a drawing someone builds from. The
   * exporter draws NOTHING when this is absent, which is the recoverable failure.
   */


  /**
   * Bake markups into the page content and drop them from the scene.
   *
   * ⚠ The bake runs the REAL exporter, which also flattens page order, rotation,
   * crops and labels into the bytes — that is what makes the result a plain PDF.
   * So the page model is reset to identity afterwards: the bytes now embody it,
   * and leaving the old model in place would apply every reorder a second time.
   */
  const flattenMarkups = useCallback(
    async (scope: FlattenScope, allowRecovery: boolean) => {
      const active = useDocumentsStore.getState().getActive();
      const rt = active ? docRegistry.get(active.id) : undefined;
      if (!active || !rt) return;
      const docId = active.id;
      try {
        setError(null);
        setLoading(true);
        // ⚠ The whole sequence lives in `engine/flatten/flattenRun` so the
        // conductor's `flatten.apply` cannot drift from this menu item.
        await flattenDocument(docId, scope, allowRecovery);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [setError, setLoading],
  );

  /** §297 — put back exactly what the last recoverable flatten took. */
  const unflattenMarkups = useCallback(async () => {
    const active = useDocumentsStore.getState().getActive();
    const rt = active ? docRegistry.get(active.id) : undefined;
    if (!active || !rt) return;
    const docId = active.id;
    try {
      setError(null);
      setLoading(true);
      await unflattenDocument(docId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [setError, setLoading]);

  /* ── Automate ▸ batch over MANY FILES (§364-390) ────────────────────────── */
  // Distinct from the Document-menu ops above: those run against the OPEN
  // document's live scene and page model, while a batch runs over files on disk
  // that were never opened, have no scene, and must not be modified.
  const [batchKind, setBatchKind] = useState<BatchKind | null>(null);
  const [batchFiles, setBatchFiles] = useState<string[]>([]);
  const [slipFiles, setSlipFiles] = useState<string[]>([]);
  const [batchRunning, setBatchRunning] = useState<{ index: number; total: number; name: string } | null>(null);
  /**
   * The in-flight §380 comparison, so closing the dialog can stop it.
   *
   * ⚠ Only Batch Compare needs this. The other batches are byte edits measured
   * in milliseconds per file; this one rasterizes every page of every pair, so
   * abandoning the dialog without cancelling leaves minutes of work running and
   * then writes files nobody is waiting for.
   */
  const compareRunRef = useRef<{ cancel: () => void } | null>(null);
  const [batchResults, setBatchResults] = useState<BatchFileResult[] | null>(null);
  const [batchSummary, setBatchSummary] = useState<string | null>(null);

  /**
   * File ▸ Combine… — read the chosen PDFs, staple them, write, then OPEN it.
   *
   * ⚠⚠ **THE DESTINATION IS ASKED FOR BEFORE ANY WORK**, which is this file's own
   * rule for every batch: *"cancelling must cost nothing, and asking after a long
   * run would strand the results."* A hundred-sheet combine that ends in a
   * cancelled save dialog has spent the time for nothing.
   *
   * ⚠ It OPENS the result. Combine exists to make a file to send or archive, and
   * a file you cannot see is one you have to go and find to check.
   */
  const runCombine = useCallback(
    async (files: readonly string[], options: CombineOptions) => {
      setCombineError(null);
      const target = await pickSavePdf("Combined.pdf");
      if (!target) return;
      setCombineBusy(true);
      try {
        const sources = [];
        for (const path of files) {
          sources.push({
            name: path.split(/[\\/]/).pop() ?? path,
            bytes: new Uint8Array(await readPdfBytes(path)),
          });
        }
        const r = await runCombineDocuments(sources, options);
        await writeFileBytes(target, r.bytes);
        setCombineOpen(false);
        /* ⚠ The notes carry what was SKIPPED. A combine that is quietly short is
           the failure the engine's result type exists to prevent, and dropping
           the notes here would put it back. */
        setNotice([`Combined ${r.pages} page(s) into ${target}.`, ...r.notes].join(" "));
        await openPath(target);
      } catch (e) {
        setCombineError(e instanceof Error ? e.message : String(e));
      } finally {
        setCombineBusy(false);
      }
    },
    [openPath, setNotice],
  );

  const openBatch = useCallback((kind: BatchKind) => {
    setBatchKind(kind);
    setBatchFiles([]);
    setSlipFiles([]);
    setBatchResults(null);
    setBatchSummary(null);
  }, []);

  /* ── Automate ▸ Script… — §39.0's macro runner over MANY FILES ──────────── */
  const [macroOpen, setMacroOpen] = useState(false);
  const [macroFiles, setMacroFiles] = useState<string[]>([]);
  const [macroText, setMacroText] = useState("");
  const [macroContinue, setMacroContinue] = useState(false);
  const [macroRunning, setMacroRunning] = useState<{ index: number; total: number; name: string } | null>(null);
  const [macroResults, setMacroResults] = useState<MacroBatchFileResult[] | null>(null);
  const [macroSummary, setMacroSummary] = useState<string | null>(null);

  /**
   * ⚠⚠ **The macro batch's HOST — the one thing only this file can supply.**
   *
   * `engine/batch/batchMacro.ts` is deliberately ignorant of how a PDF becomes a
   * document: it takes `open`, `bake` and `close` and does the rest. All three
   * are paths that already exist here, and that is the point of the seam —
   * a runner with its own open would produce documents subtly unlike the ones
   * the user opens, on exactly the files where it matters.
   *
   * ⚠ `open` goes through `finishOpen`, so a batch gets the rights-managed
   * refusal, the embedded markup payload, the page model, the calibration and
   * the PDF's own annotations — the same document the user would have got.
   * ⚠ `bake` is `exportOptionsFor` + `exportAnnotatedPdf`, the same pair every
   * save and every export in this file uses.
   * ⚠ `close` removes the document's dock panels, which is what runs the
   * teardown in `onDidRemovePanel` — the ONE place that drops the scene, the
   * renderer, the caches and the per-document stores. Reimplementing that list
   * here is how one of them gets forgotten; the door census found exactly that
   * shape once already.
   *
   * ⚠⚠ **`api.removePanel` does NOT go through the close guard, and that is
   * correct here.** The guard lives on the tab's ✕ (`closeViewPanel`) and asks
   * whether unsaved work should be kept. A batch's document is a WORKER CONTEXT
   * the user never opened: its work has already been baked into the output bytes
   * by the line above, and prompting "save your changes?" forty times would be
   * asking about a document that is not theirs and does not exist on disk.
   *
   * ⚠ Registered in an effect and torn down with `null`, so a build where this
   * component is not mounted has NO host — and `batch.macro` then refuses,
   * rather than running a forty-file instruction once against whatever document
   * happens to be in front of somebody.
   */
  useEffect(() => {
    setMacroBatchHost({
      open: async (input) => {
        const buf = input.bytes.buffer.slice(
          input.bytes.byteOffset,
          input.bytes.byteOffset + input.bytes.byteLength,
        ) as ArrayBuffer;
        // ⚠ `path: null`. A batch must never be able to Save over its input, and
        // a document with no path cannot: §368's rule for every op in this
        // directory, enforced by giving the worker nowhere to write back to.
        return await finishOpen(buf, { path: null, amedPath: null, name: input.name, markupsRaw: null });
      },
      bake: async (docId) => {
        const rt = docRegistry.get(docId);
        if (!rt) throw new Error("this document was closed before its result could be written");
        const baked = await exportOptionsFor(docId, rt, () => {});
        return await exportAnnotatedPdf(rt.pdfBytes.slice(0), baked.markups, baked.options);
      },
      close: async (docId) => {
        const api = dockApiRef.current;
        if (!api) return;
        for (const p of api.panels.filter((x) => docIdOfPanel(x) === docId)) api.removePanel(p);
      },
    });
    return () => setMacroBatchHost(null);
  }, [finishOpen]);

  const openMacroRunner = useCallback(() => {
    setMacroOpen(true);
    setMacroFiles([]);
    setMacroResults(null);
    setMacroSummary(null);
  }, []);

  /**
   * Run the macro over the chosen files.
   *
   * ⚠⚠ **The refusals happen BEFORE the folder is chosen**, which is this
   * file's rule for every batch: cancelling must cost nothing, and a run refused
   * after the picker has been answered has spent the user's attention for
   * nothing. The dialog already shows the same sentence — this re-asks the
   * ENGINE rather than trusting the dialog's copy, because the two can only
   * agree if one of them is the authority.
   *
   * ⚠ The previously active document is restored afterwards. Every file the
   * batch opens becomes the active one in turn (that is how the steps reach it),
   * so without this a run leaves the user looking at whatever dockview activated
   * when the last worker closed.
   */
  const runMacroBatchOp = useCallback(async () => {
    if (!macroFiles.length) return;
    const parsed = parseMacro(macroText);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    const problem = macroBatchProblem(parsed.macro, (n) => conductor.has(n));
    if (problem) {
      setError(problem);
      return;
    }
    const host = macroBatchHost();
    if (!host) {
      setError("Running a macro over many files needs a window that can open documents.");
      return;
    }
    const wasActive = useDocumentsStore.getState().activeDocId;
    try {
      setError(null);
      setMacroResults(null);
      setMacroSummary(null);
      const dir = await pickSaveDirectory();
      if (dir === null) return;
      const inputs = [];
      for (const path of macroFiles) {
        inputs.push({ name: path.split(/[\\/]/).pop() ?? path, bytes: new Uint8Array(await readPdfBytes(path)) });
      }
      const result = await runMacroBatch(inputs, parsed.macro, host, {
        ...(macroContinue ? { continueOnError: true } : {}),
        // ⚠ The same prompt `macro.run` uses. Once per file — see
        // `MacroBatchOptions.secret` for why the runner does not cache it.
        secret: (req) =>
          askPassword({
            name: `step ${req.index + 1} — ${req.action}`,
            reason: "macro",
            attempt: 1,
            question:
              `This macro's step ${req.index + 1} (${req.action}) needs the ${req.field}. ` +
              `Macro files never store passwords, so it was not saved with the recording.`,
          }),
        onProgress: (index, name) => setMacroRunning({ index, total: inputs.length, name }),
      });
      for (const f of result.files) {
        await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      }
      setMacroResults(result.results);
      setMacroSummary(summarizeMacroBatch(result));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMacroRunning(null);
      if (wasActive && docRegistry.has(wasActive)) useDocumentsStore.getState().setActiveDoc(wasActive);
    }
  }, [macroFiles, macroText, macroContinue, setError]);

  /** §390 — pair each sheet with its new revision and swap the content. */
  const runSlipSheetOp = useCallback(async () => {
    if (!batchFiles.length || !slipFiles.length) return;
    try {
      setError(null);
      setBatchResults(null);
      const dir = await pickSaveDirectory();
      if (dir === null) return;
      const read = async (paths: string[]) => {
        const out = [];
        for (const path of paths) {
          out.push({ name: path.split(/[\\/]/).pop() ?? path, bytes: new Uint8Array(await readPdfBytes(path)) });
        }
        return out;
      };
      const targets = await read(batchFiles);
      const replacements = await read(slipFiles);
      const result = await runSlipSheet(targets, replacements, (index, name) =>
        setBatchRunning({ index, total: targets.length, name }),
      );
      for (const f of result.files) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      setBatchResults(result.results);
      setBatchSummary(summarize(result));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBatchRunning(null);
    }
  }, [batchFiles, slipFiles, setError]);

  /** §382 Batch Overlay — stack a group of files, or one file's pages, as layers. */
  const runBatchOverlayOp = useCallback(async () => {
    if (!batchFiles.length) return;
    try {
      setError(null);
      setBatchResults(null);
      const dir = await pickSaveDirectory();
      if (dir === null) return;
      const inputs = [];
      for (const path of batchFiles) {
        inputs.push({ name: path.split(/[\\/]/).pop() ?? path, bytes: new Uint8Array(await readPdfBytes(path)) });
      }
      setBatchRunning({ index: 0, total: inputs.length, name: inputs[0]?.name ?? "" });
      const res = await runBatchOverlay(inputs);
      for (const f of res.files) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      // ⚠ One output from many inputs, so the per-file rows report what each
      // input BECAME — a layer, or a failure — rather than a file it produced.
      setBatchResults([
        ...res.layers.map((name) => ({ input: name, outputs: res.files.map((f) => f.name), note: "layer" })),
        ...res.failed.map((f) => ({ input: f.input, outputs: [], error: f.error })),
      ]);
      setBatchSummary(summarizeOverlay(res));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBatchRunning(null);
    }
  }, [batchFiles, setError]);

  /**
   * §380 Batch Compare — compare two groups of drawings and cloud the differences.
   *
   * ⚠ Unlike every other batch, this one can take minutes: it rasterizes every
   * page of every pair. `batchRunning` drives the dialog's progress line, and the
   * run is cancellable — closing the dialog mid-run must stop the work rather
   * than leave it burning a core and writing files nobody is waiting for.
   */
  const runBatchCompareOp = useCallback(async () => {
    if (!batchFiles.length || !slipFiles.length) return;
    try {
      setError(null);
      setBatchResults(null);
      // The output folder is chosen BEFORE any work, as with every other batch:
      // cancelling here must cost nothing, and asking after a long run would
      // strand the results.
      const dir = await pickSaveDirectory();
      if (dir === null) return;
      const read = async (paths: string[]) => {
        const out = [];
        for (const path of paths) {
          out.push({ name: path.split(/[\\/]/).pop() ?? path, bytes: new Uint8Array(await readPdfBytes(path)) });
        }
        return out;
      };
      const originals = await read(batchFiles);
      const revised = await read(slipFiles);
      const run = runBatchCompare(
        originals,
        revised,
        { author: currentAuthor() },
        {
          onProgress: (index, total, name) => setBatchRunning({ index, total, name }),
        },
      );
      compareRunRef.current = run;
      const result = await run.done;
      compareRunRef.current = null;
      for (const f of result.files) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      // ⚠ Mapped into the shared results shape, which carries only name/outputs/
      // error — the per-sheet difference counts live in the summary line, so a
      // sheet that compared clean is still listed rather than vanishing.
      setBatchResults(
        result.results.map((r) => ({
          input: `${r.input} ↔ ${r.comparedWith}`,
          outputs: r.outputs,
          ...(r.error
            ? { error: r.error }
            : r.outputs.length
              ? {}
              // ⚠ A `note`, NOT an error — identical sheets are the answer, not a
              // fault. It still says how many pages were read, so "compared and
              // clean" cannot be mistaken for "never compared".
              : { note: `no differences (${r.pagesCompared} page${r.pagesCompared === 1 ? "" : "s"} compared)` }),
        })),
      );
      setBatchSummary(summarizeCompare(result));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      compareRunRef.current = null;
      setBatchRunning(null);
    }
  }, [batchFiles, slipFiles, setError]);

  /**
   * §378 Batch Link — turn every sheet-number reference in a group of files into
   * a link to the sheet it names.
   *
   * ⚠ Text extraction needs a RENDERER, so this lives here rather than in
   * `engine/batch/batchLink.ts`, which stays pure and tested. Each file gets a
   * throwaway renderer; they are destroyed as we go, because a drawing set is
   * eighty files and holding eighty pdf.js documents open would exhaust memory.
   *
   * ⚠ Runs in TWO passes. The index has to be complete before any file is
   * scanned — a reference on the first sheet to the last one must resolve, and a
   * single pass would only ever link backwards.
   */
  const runBatchLinkOp = useCallback(async () => {
    if (!batchFiles.length) return;
    try {
      setError(null);
      setBatchResults(null);
      const dir = await pickSaveDirectory();
      if (dir === null) return;

      const loaded: {
        name: string;
        bytes: Uint8Array;
        labels: (string | null)[];
        pages: number;
        /** The label read FAILED — this file's sheets are absent from the index. */
        labelsFailed: boolean;
      }[] = [];
      // Pass 1: read every file's sheet numbers.
      for (const [i, path] of batchFiles.entries()) {
        const name = path.split(/[\\/]/).pop() ?? path;
        setBatchRunning({ index: i, total: batchFiles.length, name });
        const bytes = new Uint8Array(await readPdfBytes(path));
        const r = new PdfJsRenderer();
        await r.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
        /**
         * ⚠⚠ **A FAILED LABEL READ IS NOT A FILE WITH NO SHEET NUMBERS.** This
         * was `.catch(() => null) ?? []`, and the `[]` dropped every one of that
         * file's pages out of `buildSheetIndex` — so a reference to any of its
         * sheets, **from any file in the batch**, resolved to nothing and the
         * link was never written. The outputs were still produced and reported
         * as successes, with cross-references silently missing.
         *
         * ⚠ `pageLabels()` resolving to `null` is different and stays `[]`: that
         * is a file with no `/PageLabels`, which for a single-sheet drawing falls
         * back to its own name below.
         */
        let labels: (string | null)[] = [];
        let labelsFailed = false;
        try {
          labels = (await r.pageLabels()) ?? [];
        } catch {
          labelsFailed = true;
        }
        loaded.push({ name, bytes, labels, pages: r.pageCount(), labelsFailed });
        r.destroy();
      }

      const sheets: SheetRef[] = [];
      for (const f of loaded) {
        for (let p = 0; p < f.pages; p++) {
          // The sheet number is the page label; a single-sheet file with none
          // falls back to its own name, which is what a drawing set uses.
          const label = (f.labels[p] ?? "").trim() || (f.pages === 1 ? f.name.replace(/\.[^.]+$/, "") : "");
          if (label) sheets.push({ sheet: label, file: f.name, page: p });
        }
      }
      const index = buildSheetIndex(sheets);

      // Pass 2: scan each file's text and write its links.
      const results: BatchFileResult[] = [];
      const outFiles: { name: string; bytes: Uint8Array }[] = [];
      for (const [i, f] of loaded.entries()) {
        setBatchRunning({ index: i, total: loaded.length, name: f.name });
        try {
          const r = new PdfJsRenderer();
          await r.load(f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength) as ArrayBuffer);
          const hits: LinkHit[] = [];
          /** Pages left unlinked because an input could not be read. */
          const unreadable: { geometry: number[]; text: number[] } = { geometry: [], text: [] };
          for (let p = 0; p < f.pages; p++) {
            /**
             * ⚠⚠⚠ **NO GEOMETRY MEANS NO LINKS ON THIS PAGE — it does NOT mean
             * "assume the CropBox is at the origin".** Runs are CANONICAL; a
             * `/Rect` is user space. On an origin-CropBox page they are the same
             * and on a cropped sheet they are not, which is the trap this
             * codebase has now hit four times. `pageGeometry` carried
             * `.catch(() => null)` and the branch below it silently chose the
             * first reading, writing DISPLACED link rects into an output PDF.
             *
             * ▶ Wrong is worse than absent: a missing link is visible to the
             * person who looks for it, and a link that opens the wrong sheet is
             * not. `linkPieces.ts` has no null-geometry path to fall into, and
             * the skipped pages are reported on this file's result below.
             */
            let geo;
            try {
              geo = await r.pageGeometry(p);
            } catch {
              unreadable.geometry.push(p);
              continue;
            }
            /**
             * ⚠ A failed text read is ABSENT rather than wrong — no reference is
             * found, so no link is written — but it was reported as a clean file
             * with no references on that sheet. It is stated now.
             */
            let runs;
            try {
              runs = await r.getPageTextRuns(p);
            } catch {
              unreadable.text.push(p);
              continue;
            }
            const pieces: TextPiece[] = linkPiecesForPage(runs, geo);
            const selfSheet = (f.labels[p] ?? "").trim() || f.name.replace(/\.[^.]+$/, "");
            hits.push(...findSheetReferences(pieces, p, index, { file: f.name, sheet: selfSheet }));
          }
          r.destroy();
          const written = await writeSheetLinks(f.bytes, hits, f.name);
          /**
           * ⚠⚠ **AN INCOMPLETE RUN MUST SAY SO ON THE FILE IT IS INCOMPLETE
           * FOR.** Every clause here names something that was NOT done: pages
           * whose geometry or text could not be read and were therefore left
           * unlinked, and a file whose own sheet numbers could not be read and
           * which nothing else in the batch can link TO.
           *
           * ⚠ `note`, not `error`. `batch.ts` is explicit that both mean "this
           * file produced nothing" and that reporting a partial outcome through
           * `error` renders it as a FAILURE — the inversion Batch Compare paid
           * for. The file WAS processed and its other pages ARE linked.
           */
          const gaps: string[] = [];
          if (unreadable.geometry.length) {
            gaps.push(
              `${unreadable.geometry.length} page(s) left unlinked — the page geometry could not ` +
                `be read, and a link placed without it would open the wrong part of the sheet`,
            );
          }
          if (unreadable.text.length) {
            gaps.push(`${unreadable.text.length} page(s) left unlinked — the text could not be read`);
          }
          if (f.labelsFailed) {
            gaps.push(`this file's sheet numbers could not be read, so nothing links TO its sheets`);
          }
          const note = (base: string) => [base, ...gaps].filter(Boolean).join("; ");
          if (written.written) {
            outFiles.push({ name: f.name, bytes: written.bytes });
            results.push({
              input: f.name,
              outputs: [f.name],
              ...(gaps.length ? { note: note("").replace(/^; /, "") } : {}),
            });
          } else {
            // ⚠ A note, not an error: a sheet that names no other sheet is a
            // normal drawing, not a failed file. Same inversion as Compare's.
            results.push({ input: f.name, outputs: [], note: note("no sheet references found") });
          }
        } catch (e) {
          results.push({ input: f.name, outputs: [], error: e instanceof Error ? e.message : String(e) });
        }
      }

      for (const f of outFiles) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      setBatchResults(results);
      setBatchSummary(summarize({ files: outFiles, results }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBatchRunning(null);
    }
  }, [batchFiles, setError]);

  /**
   * Run `op` over ONE file, for the dialog's preview — the REAL runner, on the
   * real bytes.
   *
   * ⚠⚠ **A preview that drew the settings instead of running them would be a
   * second implementation of the operation, and the two would drift.**
   * `PrintDialog` states the same rule about its own: the preview "cannot lie
   * about scale, page range, tiling or what a markup layer" does. Here it
   * matters twice over, because Rotate ADDS to each page's existing `/Rotate` —
   * a simulated quarter turn would show the same angle on every sheet of a
   * mixed set, which is the one thing somebody previews a batch to check.
   *
   * ⚠ Memoised: `BatchDialog` re-previews whenever this identity changes, and a
   * fresh closure per render would preview forever.
   */
  const previewBatchOp = useCallback(async (op: BatchOp, path: string) => {
    const bytes = new Uint8Array(await readPdfBytes(path));
    const name = path.split(/[\\/]/).pop() ?? path;
    const r = await runBatch([{ name, bytes }], op);
    // ⚠ The runner's OWN message, verbatim — an encrypted file says so here
    // rather than after the output folder has been chosen and the run has gone.
    const failed = r.results[0]?.error;
    if (failed) throw new Error(failed);
    const after = r.files[0]?.bytes;
    if (!after) throw new Error("this operation produced no file to preview");
    return { before: bytes, after };
  }, []);

  const runBatchOp = useCallback(
    async (op: BatchOp) => {
      if (!batchFiles.length) return;
      try {
        setError(null);
        setBatchResults(null);
        /**
         * ⚠⚠ **Batch Print to a PRINTER asks for no folder** — §404 is "printing
         * of multiple PDFs", and a folder picker in the middle of that is a
         * question about an artifact the user never asked to keep. Every other
         * batch, and Batch Print's own save-to-folder target, still chooses the
         * folder BEFORE any work: cancelling must cost nothing, and asking after
         * a long run would strand the results.
         */
        const toPrinter =
          op.kind === "print" && "printer" in op.job.target && !!op.job.target.printer
            ? op.job.target.printer
            : null;
        const dir = toPrinter ? "" : await pickSaveDirectory();
        if (dir === null) return;
        const inputs = [];
        for (const path of batchFiles) {
          inputs.push({ name: path.split(/[\\/]/).pop() ?? path, bytes: new Uint8Array(await readPdfBytes(path)) });
        }
        const result = await runBatch(inputs, op, (index, name) =>
          setBatchRunning({ index, total: inputs.length, name }),
        );
        if (toPrinter && op.kind === "print") {
          // ⚠ The spool is a SECOND pass over what composed, and its failures
          // are merged into the same per-file report. A queue that goes offline
          // halfway through forty drawings must leave thirty-nine rows saying
          // what happened — not a green report and a silent printer.
          const spooled = await spoolComposedFiles(
            result.files, toPrinter, op.job,
            (index, name) => setBatchRunning({ index, total: result.files.length, name }),
          );
          const failed = new Map(spooled.filter((x) => !x.ok).map((x) => [x.name, x.error ?? "spooling failed"]));
          for (const r of result.results) {
            const bad = r.outputs.map((n) => failed.get(n)).find(Boolean);
            if (bad) {
              r.error = bad;
              r.outputs = [];
            }
          }
          // ⚠ Drop what did not reach the queue from the output list too, or
          // `summarize` reports "37 of 40 files → 40 outputs, 3 failed" — a
          // sentence that contradicts itself in its own second clause.
          result.files = result.files.filter((f) => !failed.has(f.name));
        } else {
          for (const f of result.files) {
            await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
          }
        }
        setBatchResults(result.results);
        setBatchSummary(summarize(result));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBatchRunning(null);
      }
    },
    [batchFiles, setError],
  );

  // Document ▸ Split Document: bake the active doc, split into parts by page
  // count or file size, and write each part. Desktop writes numbered files into
  // a chosen folder; the web preview downloads each part by name.
  const splitDoc = useCallback(
    async (mode: SplitMode, value: number) => {
      const active = useDocumentsStore.getState().getActive();
      const rt = active ? docRegistry.get(active.id) : undefined;
      if (!active || !rt) return;
      try {
        setError(null);
        setLoading(true);
        const scene = sceneOf(useSceneStore.getState(), active.id);
        const baked = await exportAnnotatedPdf(
          rt.pdfBytes.slice(0),
          scene.markups,
          {
            layers: scene.layers,
            activeLayerId: scene.activeLayerId,
            calibration: useCalibrationStore.getState().ofDoc(active.id),
            pageModel: usePageModelStore.getState().modelOf(active.id),
            sources: exportSourcesFor(active.id),
            pageLabels: await resolveExportLabels(active.id),
          },
        );
        const parts =
          mode === "count"
            ? await splitByPageCount(baked, value)
            : await splitByFileSize(baked, value * 1024 * 1024);
        if (parts.length <= 1) {
          setError("Split produced a single file — increase the split granularity.");
          return;
        }
        const dir = await pickSaveDirectory();
        if (dir === null) return; // cancelled
        const base = (active.name || "document").replace(/\.pdf$/i, "");
        for (const part of parts) {
          const name = `${base}-p${part.from}-${part.to}.pdf`;
          await writeFileBytes(dir ? `${dir}/${name}` : name, part.bytes);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [setError, setLoading],
  );

  // Document ▸ Number Pages: apply a numbering scheme as per-page label overrides
  // (undoable via the conductor); the exporter bakes them into /PageLabels.
  const numberPages = useCallback((labels: { page: number; label: string }[]) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active || !labels.length) return;
    void conductor.dispatch("page.setLabels", { docId: active.id, labels });
  }, []);

  // Read the text inside a canonical rect on each page in `indices` and apply it
  // as that page's label (undoable page.setLabels). Shared by the Create Page
  // Labels region flows — a pre-selected rectangle and the in-tool "draw region".
  const applyRegionLabels = useCallback(
    async (rect: { minX: number; minY: number; maxX: number; maxY: number }, indices: number[]) => {
      const active = useDocumentsStore.getState().getActive();
      const rt = active ? docRegistry.get(active.id) : undefined;
      if (!active || !rt || !indices.length) return;
      try {
        setError(null);
        setLoading(true);
        const b = { x: rect.minX, y: rect.minY, width: rect.maxX - rect.minX, height: rect.maxY - rect.minY };
        const labels: { page: number; label: string }[] = [];
        for (const page of indices) {
          const text = await rt.renderer.getPageTextInRegion(page, b);
          if (text) labels.push({ page, label: text });
        }
        if (!labels.length) {
          setError("No text found in that region on the selected pages.");
          return;
        }
        await conductor.dispatch("page.setLabels", { docId: active.id, labels });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [setError, setLoading],
  );

  // Document ▸ Create Page Labels: derive labels from bookmarks (each page's first
  // outline title) or a page region. Region source uses the selected rectangle's
  // bounds; the dialog's "Draw region" path instead activates the label-region
  // tool (below) and applies once a rectangle is dragged. Applies via the same
  // undoable page.setLabels seam.
  const createPageLabels = useCallback(
    async (source: LabelSource, indices: number[]) => {
      const active = useDocumentsStore.getState().getActive();
      const rt = active ? docRegistry.get(active.id) : undefined;
      if (!active || !rt || !indices.length) return;
      if (source === "region") {
        const scene = sceneOf(useSceneStore.getState(), active.id);
        const sel = scene.markups.find((m) => m.id === scene.selection[0]);
        if (!sel) {
          setError("Select a single rectangle to use as the label region.");
          return;
        }
        await applyRegionLabels(markupBounds(sel), indices);
        return;
      }
      try {
        setError(null);
        setLoading(true);
        const want = new Set(indices);
        const labels: { page: number; label: string }[] = [];
        /**
         * ⚠⚠ **THE TENTH WRITER OF THE POISONED OUTLINE CACHE, AND IT WROTE THE
         * SAME LIE.** This read `getOutline().catch(() => null)` and CACHED that
         * null on `rt.outline`, so a failed read became, for the rest of the
         * session, "this document has no bookmarks" — to the Bookmarks panel, to
         * `bookmark.list`, and to whatever the AI was told next.
         *
         * ⚠ `currentOutline` exists so no caller does this by hand. It caches a
         * SUCCESS, propagates a failure, and the rejection lands in the `catch`
         * fourteen lines below, which calls `setError` — so the user is told the
         * bookmarks could not be read instead of *"No bookmarks point to the
         * selected pages"*, which is a confident statement about their file.
         */
        const outline = await currentOutline(active.id);
        const firstByPage = new Map<number, string>();
        const walk = (nodes: import("../engine/render/PdfRenderer").OutlineNode[]) => {
          for (const n of nodes) {
            if (n.pageIndex != null && n.title && !firstByPage.has(n.pageIndex))
              firstByPage.set(n.pageIndex, n.title);
            if (n.children.length) walk(n.children);
          }
        };
        if (outline) walk(outline);
        for (const [page, title] of firstByPage) if (want.has(page)) labels.push({ page, label: title });
        if (!labels.length) {
          setError("No bookmarks point to the selected pages.");
          return;
        }
        await conductor.dispatch("page.setLabels", { docId: active.id, labels });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [applyRegionLabels, setError, setLoading],
  );

  // Create Page Labels ▸ Draw region: activate the label-region tool and remember
  // the page range; when the user drags a rectangle the Viewport emits
  // `pageLabels:regionPicked`, which the effect below turns into labels.
  const pendingLabelRangeRef = useRef<number[] | null>(null);
  const startLabelRegionDraw = useCallback(
    (indices: number[]) => {
      pendingLabelRangeRef.current = indices;
      useSceneStore.getState().setActiveTool("labelregion");
      setError("Drag a rectangle on the page to set the label region (Esc to cancel).");
    },
    [setError],
  );
  useEffect(() => {
    return bus.on("pageLabels:regionPicked", ({ rect }) => {
      const indices = pendingLabelRangeRef.current;
      pendingLabelRangeRef.current = null;
      useSceneStore.getState().setActiveTool("select");
      if (indices && indices.length) void applyRegionLabels(rect, indices);
    });
  }, [applyRegionLabels]);

  // The REAL Open: native file dialog on desktop, browser file input in the web
  // preview (opens whichever real file the user chooses).
  const openDocument = useCallback(async () => {
    const src = await pickDocumentSource();
    if (!src) return;
    if (src.kind === "path") await openPath(src.path);
    else await openBytes(src.name, src.bytes);
  }, [openPath, openBytes]);

  // Toggle a dockable drawer panel. Drawers are MUTUALLY EXCLUSIVE (VS Code
  // sidebar model): clicking the open drawer's icon closes it; clicking a
  // different one switches — the previously-open drawer(s) close so they don't
  // pile up as extra columns. The incoming drawer reuses the outgoing one's
  // width, so the region stays put and only its content changes.
  const togglePanel = useCallback((id: PanelId) => {
    const api = dockApiRef.current;
    if (!api || !(id in TOGGLEABLE)) return;
    /*
     * ⚠⚠ **THE STAGE GATE, AT THE ONE PLACE EVERY OPENER PASSES THROUGH.** The
     * rail, the Window menu and Settings all ask `isPanelEnabled` before they
     * offer a panel — but this function only asked whether the id EXISTS, and
     * the `panel:open` bus event forwards any valid id straight here. So a panel
     * hidden by its stage could still be opened by id. Found 2026-09-13 while
     * deferring Collaboration to 1.1: it is a real `PanelId` (it is built), so
     * nothing else would have stopped it on a beta build.
     * ⚠ A `planned` panel was never at risk — it is deliberately NOT a `PanelId`
     * (`panelWiring.test.ts`) — so in practice this guards DEFERRED panels.
     * ⚠ `tryOpenStartupPanel` bypasses this function, and is safe by SCHEMA:
     * `layout.startupPanel` only admits none/pages/bookmarks/layers.
     */
    const def = ACTIVITY_PANELS.find((p) => p.id === id);
    if (def && !isPanelEnabled(def)) return;
    const existing = api.getPanel(id);
    if (existing) {
      api.removePanel(existing);
      return;
    }
    const others = DRAWER_IDS.map((d) => api.getPanel(d)).filter((p) => p != null);
    const inheritWidth = others[0]?.api.width;
    for (const p of others) api.removePanel(p);
    // Add the drawer (grip tab, no docId → ignored by applyLayout / active-doc
    // tracking / doc teardown) at its configured edge.
    const s = useSettingsStore.getState().settings;
    addDrawerPanel(api, id, s.layout, s.theme.scale ?? 1);
    if (inheritWidth) api.getPanel(id)?.api.setSize({ width: inheritWidth });
  }, []);

  // Ctrl/Cmd+F opens the Search panel and puts the caret in its field
  // (Feature_list.md §1320). The panel owns the field, so this only opens it and
  // asks; when it's already open the bus event just re-focuses.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⚠ Not while a chooser is open — it would open the Search panel behind
      // the dialog and steal the caret from the field being typed into.
      if (fileDialogShowing()) return;
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "f") return;
      e.preventDefault();
      if (!dockApiRef.current?.getPanel("search")) togglePanel("search");
      bus.emit("search:focus", undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePanel]);

  // Open the Search panel because a request is waiting in `searchStore`.
  //
  // ⚠ This handler USED to call `requestRun` itself, from the event's payload.
  // That made the app a second place deciding what a search request means — and
  // it would have silently overridden the scope any other sender had just set,
  // because `requestRun` defaults to the current document. Senders now write the
  // request; this only opens the dock, which is the one thing they cannot do.
  useEffect(
    () =>
      bus.on("search:run", () => {
        if (!dockApiRef.current?.getPanel("search")) togglePanel("search");
      }),
    [togglePanel],
  );

  /**
   * Timestamp the active document — §H6.3 Phase 4.
   *
   * ## ⚠⚠⚠ IT MUST **NOT** BAKE, AND THE FIRST VERSION DID
   *
   * Signing bakes, because it CREATES the artefact being signed. Timestamping
   * does not, because the document may **already be signed** — and baking
   * re-serialises the whole file through pdf-lib, which moves every byte and
   * destroys the very signature the timestamp is meant to preserve.
   *
   * ▶ Measured 2026-09-09 by running it end to end in the built app: pdfsig
   * reported **"Digest Mismatch"** on the signature in the output. The pattern
   * was copied from `sign:document`, where it is right, to here, where it is
   * exactly wrong.
   *
   * ⚠ So this works on the document AS IT IS. Markups that have not been
   * exported are not included — and could not be, since adding them to a signed
   * document would break the signature just as surely.
   * ⚠ No identity is involved: this needs no digital ID at all.
   */
  useEffect(
    () =>
      bus.on("timestamp:document", (e) => {
        void (async () => {
          const docId = useDocumentsStore.getState().activeDocId;
          const rt = docId ? docRegistry.get(docId) : null;
          if (!docId || !rt) {
            setError("Open a document before timestamping it.");
            return;
          }
          try {
            // ⚠ `rt.pdfBytes`, NOT a bake — see above.
            await timestampDocument({
              pdf: new Uint8Array(rt.pdfBytes.slice(0)),
              outputPath: e.outputPath,
              timestampUrl: e.timestampUrl,
            });
            setNotice(`Timestamped — written to ${e.outputPath.split("/").pop() ?? e.outputPath}`);
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        })();
      }),
    [setError, setNotice],
  );

  /**
   * Add long-term validation material — §H6.3 Phase 4.
   *
   * ⚠⚠⚠ **NO BAKE, for the same reason as the timestamp above**: this is only
   * ever applied to a document that is ALREADY SIGNED, and re-serialising it
   * would destroy the signature the material is being gathered for. The first
   * version baked and pdfsig reported "Digest Mismatch" on the result.
   *
   * ⚠⚠ **The GAPS are reported, and an incomplete result is not announced as a
   * success.** A `/DSS` written over a partial answer looks exactly like one
   * written over a whole answer; saying "done" over the first would be claiming
   * something nobody checked.
   */
  useEffect(
    () =>
      bus.on("ltv:document", (e) => {
        void (async () => {
          const docId = useDocumentsStore.getState().activeDocId;
          const rt = docId ? docRegistry.get(docId) : null;
          if (!docId || !rt) {
            setError("Open a document first.");
            return;
          }
          try {
            // ⚠ `rt.pdfBytes`, NOT a bake — see above.
            const gaps = await addLtv({
              pdf: new Uint8Array(rt.pdfBytes.slice(0)),
              outputPath: e.outputPath,
              timestampUrl: e.timestampUrl,
              // ⚠ Widens the pool a chain may be built THROUGH, not what is
              // trusted — the /DSS records evidence, and `verify` decides.
              trustSystemRoots: useSettingsStore.getState().settings.trustSystemRoots,
            });
            const name = e.outputPath.split("/").pop() ?? e.outputPath;
            if (gaps.length) {
              // ⚠ setError, not setNotice — the colour IS the message. The file
              // was written and it is NOT long-term valid, which a green
              // "Saved" would hide.
              setError(
                `Written to ${name}, but the validation material is incomplete, so it is not long-term valid: ${gaps.join("; ")}`,
              );
            } else {
              setNotice(`Long-term validation added — written to ${name}`);
            }
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        })();
      }),
    [setError, setNotice],
  );

  /**
   * Sign the active document — §H6.3 Phase 3.
   *
   * ## ⚠⚠⚠ IT BAKES FIRST, AND THAT IS THE WHOLE REASON THIS LIVES HERE
   *
   * **What gets signed is what would be EXPORTED.** Signing `rt.pdfBytes` would
   * put a user's name on a drawing WITHOUT the redlines they just drew — a
   * failure with no symptom, because the signed file opens perfectly and is
   * simply missing the work. `exportOptionsFor` is where that decision already
   * lives, so the bake happens here and the panel only says "sign".
   *
   * ⚠⚠ The signed bytes are written by RUST, straight to `outputPath`, and never
   * come back. They must not re-enter the document model: every save and export
   * path here goes through pdf-lib, which rewrites the whole file and destroys
   * the signature it is rewriting. The open document is untouched — the same
   * COPY-NOW rule `security.set` states.
   *
   * ⚠ A failed bake must NOT reach the signer. Signing a half-built document
   * would produce a perfectly valid signature over the wrong bytes, which is
   * worse than an error.
   */
  /**
   * §H4a — measure the scanned sheets' skew and report it.
   *
   * ⚠⚠ **A REPORT. It writes nothing**, and that is not a stopgap: applying a
   * correction means replacing a page's content with a raster, which on a vector
   * sheet flattens the drawing SILENTLY. `engine/ocr/pageSkew.ts` carries the
   * whole reasoning; the refusal rule that would make `apply` safe is undesigned.
   *
   * ⚠ Every page, not the current one. Skew is a property of a SCAN, and a set
   * is scanned in one pass — the useful question is "is this batch straight",
   * and answering it for the sheet that happens to be open answers nothing.
   */
  /**
   * §H4d — Document ▸ Recognise Text (OCR)…, the DOOR.
   *
   * ⚠⚠ **It opens a dialog now; it used to start the run.** What shipped on
   * 2026-09-09 recognised the whole document, in whatever language happened to
   * be installed, at one fixed resolution, on one click — a long run that
   * changes the file, with nothing on screen saying how big it was.
   * `OcrDialog.tsx` is §H4d's four built controls; this only gathers what the
   * dialog cannot ask for itself.
   *
   * ⚠ The engine report is fetched HERE rather than in the dialog so the
   * language chooser is populated the moment it appears. ⚠⚠ An unavailable
   * engine still OPENS it: `commands.ts` states that absence is an answer a
   * dialog has to render, and `mod.rs`'s three unavailable states have three
   * different fixes — a `setError` threw all three into one line.
   */
  const recogniseText = useCallback(async () => {
    const docId = useDocumentsStore.getState().activeDocId;
    const rt = docId ? docRegistry.get(docId) : null;
    if (!docId || !rt) {
      setError("Open a document before recognising its text.");
      return;
    }
    setNotice("Checking the OCR engine…");
    /* ⚠ Typed explicitly: without it the catch branch's `languages: []` narrows
       to `never[]` and every later use of a language code is an error. */
    const engine: OcrEngineReport = await ocrEngine().catch((e) => ({
      available: false,
      version: null,
      languages: [] as string[],
      reason: e instanceof Error ? e.message : String(e),
    }));

    /*
     * ⚠⚠ **The page SIZES, gathered here and not read out of `rt.pageSizes`.**
     * That map is a lazily-filled cache — it answers only for pages somebody has
     * already looked at — so a fresh 86-sheet document would hand the dialog one
     * entry and the resolution figure would describe the cover sheet. ⚠ A page
     * that cannot be sized is OMITTED rather than defaulted: the dialog says the
     * sizes are not known, which is true, instead of predicting 300 DPI from a
     * size it invented.
     */
    const count = useDocumentsStore.getState().getActive()?.pageCount ?? 0;
    const sheets: SheetSize[] = [];
    /**
     * §H4d's `ocr.estimate`, measured HERE so the confirmation can lead with the
     * number of pages anything will actually happen to.
     *
     * ⚠⚠ **A page whose text cannot be read is OMITTED, never recorded as 0.**
     * Zero characters means "scanned, and OCR would recognise it" — the exact
     * opposite of "we could not tell" — so a failure counted as zero would
     * promise a run over a page that then refuses.
     * ⚠ Text extraction only: no raster, no engine. It is a fraction of what the
     * run itself does on the same pages, and the run re-checks anyway — the
     * estimate is a promise, never a substitute for the refusal.
     */
    const textChars = new Map<number, number>();
    if (count > 0) setNotice(`Checking ${count} page${count === 1 ? "" : "s"}…`);
    for (let p = 0; p < count; p++) {
      const cached = rt.pageSizes.get(p);
      if (cached) {
        sheets.push({ page: p, width: cached.width, height: cached.height });
      } else {
        try {
          const s = await rt.renderer.pageSize(p);
          if (s) sheets.push({ page: p, width: s.width, height: s.height });
        } catch {
          /* omitted — see above */
        }
      }
      try {
        textChars.set(p, trimmedChars(await rt.renderer.getPageText(p)));
      } catch {
        /* omitted, not zeroed — see above */
      }
    }
    setNotice(null);
    setOcrReq({ engine, sheets, textChars });
  }, [setError, setNotice]);

  /**
   * §H4d — the RUN, once the dialog has said what to do.
   *
   * ⚠⚠ **The refusals are the feature.** A page that already carries selectable
   * text is skipped with a reason (§H4's gate: *"OCR of an already-text page
   * must be refused, not run twice"*), and so is one that will not rasterize.
   * `engine/ocr/pipeline.ts` owns those rules and takes every side effect as an
   * argument; what lives HERE is only the wiring, so the ordering and the
   * arithmetic stay testable under `node --test`.
   */
  const runOcrJob = useCallback(
    async (o: { pages: number[]; lang: string; dpi: number; deskew: boolean }) => {
      const docId = useDocumentsStore.getState().activeDocId;
      const rt = docId ? docRegistry.get(docId) : null;
      if (!docId || !rt) {
        setError("Open a document before recognising its text.");
        return;
      }
      try {
        const result = await runOcr(
          o.pages,
          o.lang,
          {
            // ⚠ The page's own size, not the runtime's raster maps: those are
            // lazily filled, so they answer only for pages already looked at.
            pageSize: (p) => rt.pageSizes.get(p) ?? null,
            existingText: (p) => rt.renderer.getPageText(p),
            raster: (p, scale) => pageSnapshotDataUrl(docId, p, { includeMarkups: false, scale }),
            recognise: (imageBase64, l, dpi, pageRotation) => ocrPage({ imageBase64, lang: l, dpi, pageRotation }),
            source: () => new Uint8Array(rt.pdfBytes.slice(0)),
            append: async (source, byPage) => {
              const r = await appendTextLayer(source, byPage);
              return { bytes: r.bytes, wordsPlaced: r.wordsPlaced };
            },
            write: async (bytes) => {
              // ⚠ EXACTLY these bytes, never `.buffer.slice(0)` — see `sourceHygiene.test.ts`.
              await replaceDocumentBytes(docId, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
            },
            onProgress: (done, total) =>
              setNotice(`Recognising text — page ${Math.min(done + 1, total)} of ${total}…`),
            /*
             * §H4d's deskew-first. ⚠⚠ **The RASTER is straightened, never the
             * page.** §H4a's report writes nothing on purpose: correcting a page
             * means replacing its content with an image, which flattens a vector
             * sheet silently. Rotating the pixels handed to Tesseract changes
             * nothing in the document, and §H4b says its accuracy collapses on
             * skewed input.
             *
             * ⚠ The DOM half lives here for the same reason `checkScanSkew`'s
             * does — `deskew.ts` takes a decoder as an argument precisely so it
             * can run under `node --test`, which has neither `Image` nor canvas.
             */
            deskew: async (dataUrl) => {
              const img = new Image();
              await new Promise<void>((res, rej) => {
                img.onload = () => res();
                img.onerror = () => rej(new Error("the page raster could not be decoded"));
                img.src = dataUrl;
              });
              const c = document.createElement("canvas");
              c.width = img.naturalWidth;
              c.height = img.naturalHeight;
              const ctx = c.getContext("2d", { willReadFrequently: true });
              if (!ctx) return dataUrl;
              ctx.drawImage(img, 0, 0);
              const bmp = ctx.getImageData(0, 0, c.width, c.height);
              const angle = await detectSkewAsync(bmp);
              /*
               * ⚠⚠ **A straight page is left ALONE, and that is not an
               * optimisation.** `rotateBilinear` resamples every pixel, so
               * rotating by 0.05° blurs a scan that had nothing wrong with it —
               * and blur is what §H4b says recognition is weakest against.
               * `worthCorrecting` is §H4a's own 0.2° threshold, reused rather
               * than re-chosen.
               */
              if (!worthCorrecting(angle)) return dataUrl;
              const straight = await deskewAsync(bmp, -angle);
              const out = document.createElement("canvas");
              out.width = straight.width;
              out.height = straight.height;
              const octx = out.getContext("2d");
              if (!octx) return dataUrl;
              octx.putImageData(new ImageData(straight.data, straight.width, straight.height), 0, 0);
              return out.toDataURL("image/png");
            },
          },
          { targetDpi: o.dpi, deskew: o.deskew },
        );
        setNotice(describeOcr(result));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [setError, setNotice],
  );

  const checkScanSkew = useCallback(async () => {
    const docId = useDocumentsStore.getState().activeDocId;
    const rt = docId ? docRegistry.get(docId) : null;
    if (!docId || !rt) {
      setError("Open a document before checking it for skew.");
      return;
    }
    setNotice("Measuring skew…");
    try {
      // ⚠ The page count lives on the DOCUMENT, not the runtime — the runtime
      // holds lazily-rendered rasters, so its maps are only as long as what has
      // been looked at, and using them would measure the pages already visited.
      const count = useDocumentsStore.getState().getActive()?.pageCount ?? 0;
      const pages = Array.from({ length: count }, (_, i) => i);
      const results = await detectPageSkew(docId, pages, async (dataUrl) => {
        /*
         * ⚠ The DOM half lives HERE, not in the engine: `pageSkew.ts` takes the
         * decoder as an argument precisely so it can be tested under
         * `node --test`, which has neither `Image` nor a canvas.
         */
        const img = new Image();
        await new Promise<void>((res, rej) => {
          img.onload = () => res();
          img.onerror = () => rej(new Error("the page raster could not be decoded"));
          img.src = dataUrl;
        });
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height);
      });
      setNotice(describeSkew(results));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError, setNotice]);

  /**
   * §H6b — open the DocuSign send dialog with the document's CURRENT bytes.
   *
   * ⚠⚠ **`rt.pdfBytes`, NOT a bake, and this is the opposite choice from
   * `sign:document` one block down.** Signing must cover what the signer saw, so
   * it bakes. DocuSign is signing a copy on somebody else's server: baking here
   * would send a flattened drawing whose markups the recipient cannot open,
   * differing from the file the sender is looking at. The sender sends what they
   * have.
   */
  useEffect(
    () =>
      bus.on("docusign:open", () => {
        const docId = useDocumentsStore.getState().activeDocId;
        const rt = docId ? docRegistry.get(docId) : null;
        if (!docId || !rt) {
          setError("Open a document before sending it for signature.");
          return;
        }
        setDocusignPdf(rt.pdfBytes.slice(0));
        setDocusignName(useDocumentsStore.getState().getActive()?.name ?? "document.pdf");
        setDocusignOpen(true);
      }),
    [],
  );

  useEffect(() => bus.on("sign:open", (req) => setSignReq(req)), []);
  useEffect(() => bus.on("digitalIds:manage", () => setManageIdsOpen(true)), []);

  useEffect(
    () =>
      bus.on("sign:document", (e) => {
        void (async () => {
          const docId = useDocumentsStore.getState().activeDocId;
          const rt = docId ? docRegistry.get(docId) : null;
          if (!docId || !rt) {
            setError("Open a document before signing.");
            return;
          }
          try {
            // Countersigning must append incrementally to the already-signed PDF
            // bytes — baking through pdf-lib would rewrite every byte and break
            // existing signatures.
            const alreadySigned = (await readSignatureWidgets(rt.pdfBytes.slice(0))).some((w) => w.signed);
            let out: Uint8Array;
            if (alreadySigned) {
              out = new Uint8Array(rt.pdfBytes.slice(0));
            } else {
              const baked = await exportOptionsFor(docId, rt, () => {});
              out = await exportAnnotatedPdf(rt.pdfBytes.slice(0), baked.markups, baked.options);
            }
            await signDocument({
              pdf: out,
              outputPath: e.outputPath,
              id: e.id,
              passphrase: e.passphrase,
              name: e.name,
              reason: e.reason,
              location: e.location,
              timestampUrl: e.timestampUrl,
              certify: e.certify,
              targetField: e.targetField,
              appearance: e.appearance,
            });
            setNotice(
              `${e.certify ? "Certified" : "Signed"} — written to ${e.outputPath.split("/").pop() ?? e.outputPath}`,
            );
            if (e.openAfter !== false && hasTauri()) {
              await openPath(e.outputPath);
            }
            bus.emit("signatures:changed", { docId });
          } catch (err) {
            // ⚠ SHOWN. "Wrong passphrase" is the one message the whole store
            // goes to trouble to distinguish, and swallowing it here throws
            // that away at the last step.
            setError(err instanceof Error ? err.message : String(err));
          }
        })();
      }),
    [openPath, setError, setNotice],
  );

  /**
   * Open a panel on request (right-click ▸ Properties is the first sender).
   *
   * ⚠ The id is VALIDATED against `TOGGLEABLE` rather than cast. The event
   * carries a plain string — `bus.ts` deliberately does not import `PanelId` —
   * so an id that no longer exists must be a quiet no-op here. Casting it would
   * hand `togglePanel` a key it cannot resolve, and the panel machinery reads
   * `TOGGLEABLE[id]` unguarded one call later.
   * ⚠ Opens only: if the panel is already up this does nothing, because a
   * "Properties" that CLOSED the panel when it happened to be open would be a
   * toggle wearing the wrong name.
   */
  useEffect(
    () =>
      bus.on("panel:open", ({ id }) => {
        if (!(id in TOGGLEABLE)) return;
        if (!dockApiRef.current?.getPanel(id)) togglePanel(id as PanelId);
      }),
    [togglePanel],
  );

  // Tile the open viewport panes into a preset grid. Rearranges ONLY the view
  // panels (via moveTo), leaving side/chrome panels (tools, etc.) in place.
  /**
   * §501's memory — the direction of the split the user last asked for.
   *
   * ⚠ A ref, not state: nothing renders from it, and making it state would
   * re-render the whole shell on a menu click that only moves a pane.
   */
  const lastSplitRef = useRef<SplitDirection>("right");

  const applyLayout = useCallback((preset: LayoutPreset) => {
    const api = dockApiRef.current;
    if (!api) return;
    const views = api.panels.filter(isViewPanel);
    if (views.length === 0) return;
    const positions = gridPositions(views.map((v) => v.id), preset.cols, preset.rows);
    rebuildingRef.current = true;
    try {
      // Consolidate every view into the first view's group…
      const home = views[0].api.group;
      for (let i = 1; i < views.length; i++) views[i].api.moveTo({ group: home, position: "center" });
      // …then split into the grid, row-major.
      for (let i = 1; i < views.length; i++) {
        const pos = positions[i];
        if (!pos) continue;
        const anchor = api.getPanel(pos.referencePanel);
        if (!anchor) continue;
        const position =
          pos.direction === "within" ? "center" : pos.direction === "right" ? "right" : "bottom";
        views[i].api.moveTo({ group: anchor.api.group, position });
      }
      const active = useDocumentsStore.getState().activeDocId;
      (api.panels.find((p) => docIdOfPanel(p) === active) ?? views[0]).api.setActive();
    } finally {
      rebuildingRef.current = false;
    }
    bumpLayout((n) => n + 1);
  }, []);

  // Open another viewport pane of the active document (shared markups, own zoom).
  /**
   * §497 / §499 — open another pane of the active document, to the right or
   * below. Window ▸ New View is the `"right"` case, which is what this did
   * before MultiView named it.
   */
  const splitView = useCallback((direction: SplitDirection) => {
    const api = dockApiRef.current;
    const active = useDocumentsStore.getState().getActive();
    if (!api || !active) return;
    // Split beside the active document's view (not the tool chest).
    const ref = api.panels.find((p) => docIdOfPanel(p) === active.id);
    lastSplitRef.current = direction;
    api.addPanel({
      id: `view:${newId()}`,
      component: "viewport",
      // ⚠⚠ Without this the split pane gets dockview's DEFAULT tab, whose ✕ does
      // not route through `closeViewPanel` — so closing the last pane of a dirty
      // document destroyed it in silence. Measured 2026-08-28 by driving
      // View ▸ Layout ▸ New View; `closeGuardWiring.test.ts` now pins it.
      tabComponent: "view",
      title: active.name,
      params: { docId: active.id },
      ...(ref ? { position: { referencePanel: ref.id, direction } } : {}),
    });
  }, []);

  const newView = useCallback(() => splitView("right"), [splitView]);

  /** The view panes, and the active one — the pair every command below needs. */
  const viewPanes = useCallback(() => {
    const api = dockApiRef.current;
    if (!api) return null;
    const views = api.panels.filter(isViewPanel);
    if (views.length < 2) return null;
    const activeGroup = api.activeGroup;
    const active =
      views.find((v) => v.api.group === activeGroup) ?? views[views.length - 1];
    const other = views.find((v) => v.api.group !== active.api.group);
    return other ? { api, views, active, other } : null;
  }, []);

  /**
   * §501 Toggle Split — *"toggles between vertical and horizontal orientation
   * for the current split."*
   *
   * ⚠ The orientation is remembered rather than read back out of the grid.
   * dockview's layout is a tree, so "which way is the current split" has no
   * single answer once there are three panes; the last direction the user
   * ASKED for is the thing this command is toggling, and it is what they will
   * expect it to flip.
   */
  const toggleSplit = useCallback(() => {
    const ctx = viewPanes();
    if (!ctx) return;
    const next = toggledDirection(lastSplitRef.current);
    lastSplitRef.current = next;
    ctx.active.api.moveTo({
      group: ctx.other.api.group,
      position: next === "right" ? "right" : "bottom",
    });
  }, [viewPanes]);

  /**
   * §503 Switch — *"puts the active document tab in the last active split and
   * removes it from the current split."*
   *
   * ⚠ `position: "center"` is dockview for "as a TAB in that group", which is
   * exactly what the sentence describes: the pane stops being its own split and
   * joins the other one.
   */
  const switchView = useCallback(() => {
    const ctx = viewPanes();
    if (!ctx) return;
    ctx.active.api.moveTo({ group: ctx.other.api.group, position: "center" });
  }, [viewPanes]);

  /**
   * §505 Balance — *"sets all splits to equal size."*
   *
   * ⚠⚠ **The VIEW groups, not `api.groups`.** That list includes whatever group
   * holds the tool chest and each dockable panel, so dividing by its length
   * gave every split a quarter of the window and left them 70% apart. Measured
   * by `probe-multiview.mjs`; it is the same over-count that made `paneCount`
   * light up four commands with one viewport open.
   *
   * ⚠ And ONE axis. Setting both width and height fights the layout: panes side
   * by side share a row and need their widths equalised, stacked panes need
   * their heights. Which one is read off the boxes rather than remembered, so a
   * layout the user dragged into shape is still balanced correctly.
   */
  const balanceSplits = useCallback(() => {
    const api = dockApiRef.current;
    if (!api) return;
    const groups = [...new Set(api.panels.filter(isViewPanel).map((p) => p.api.group))];
    const share = balancedFraction(groups.length);
    if (share == null) return;
    const boxes = groups.map((g) => g.element.getBoundingClientRect());
    const sameRow = boxes.every((b) => Math.abs(b.y - boxes[0].y) < 4);
    const total = boxes.reduce((n, b) => n + (sameRow ? b.width : b.height), 0);
    const size = Math.floor(total * share);
    for (const g of groups) g.api.setSize(sameRow ? { width: size } : { height: size });
  }, []);

  /**
   * §507 Unsplit — *"eliminates the current split."*
   *
   * ⚠⚠ **The panes are MOVED, not closed.** Removing the group would eliminate
   * the split and take its documents' views off screen with it — and if that
   * group held the only view of a document, the reader loses the sheet they
   * were on with no undo. Moving them into the surviving group as tabs
   * eliminates the split exactly as the sentence asks and costs nothing.
   */
  const unsplit = useCallback(() => {
    const ctx = viewPanes();
    if (!ctx) return;
    const home = ctx.other.api.group;
    for (const v of ctx.views) {
      if (v.api.group !== home) v.api.moveTo({ group: home, position: "center" });
    }
  }, [viewPanes]);

  // Show/hide the drawing tool chest (Window ▸ Toolbar, mirrored by the activity
  // bar). Removing it triggers no doc teardown (it carries no docId).
  const toggleTools = useCallback(() => {
    const api = dockApiRef.current;
    if (!api) return;
    const existing = api.getPanel(TOOLS_PANEL_ID);
    if (existing) {
      api.removePanel(existing);
      return;
    }
    const s = useSettingsStore.getState().settings;
    addToolsPanel(api, s.theme.scale ?? 1, s.layout.toolbar);
  }, []);

  // Show/hide the activity bar (Window ▸ Activity Bar). No docId → no teardown.
  const toggleActivityBar = useCallback(() => {
    const api = dockApiRef.current;
    if (!api) return;
    const existing = api.getPanel(ACTIVITY_PANEL_ID);
    if (existing) {
      api.removePanel(existing);
      return;
    }
    const s = useSettingsStore.getState().settings;
    addActivityPanel(api, s.theme.scale ?? 1, s.layout.activityBar);
  }, []);

  const shell: ShellApi = useMemo(
    () => ({
      newPdf: () => setNewPdfOpen(true),
      cropPage: () => useSceneStore.getState().setActiveTool("croppage"),
      eraseContent: () => useSceneStore.getState().setActiveTool("eraseregion"),
      undoEraseContent: () => {
        const id = useDocumentsStore.getState().activeDocId;
        if (!id) return;
        void undoErase(id)
          .then((what) => setNotice(what ? `Put back: ${what}` : "There is nothing to put back."))
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      },
      editText: () => useSceneStore.getState().setActiveTool("edittext"),
      editParagraph: () => useSceneStore.getState().setActiveTool("editparagraph"),
      undoEditText: () => {
        const id = useDocumentsStore.getState().activeDocId;
        if (!id) return;
        void undoTextEdit(id)
          .then((what) => setNotice(what ? `Undid the text edit ${what}` : "There is no text edit to undo."))
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      },
      removeCrop: () => {
        const id = useDocumentsStore.getState().activeDocId;
        if (!id) return;
        const page = useDocumentsStore.getState().documents.find((d) => d.id === id)?.currentPage ?? 0;
        void conductor.dispatch("page.crop", { docId: id, pages: [page] });
      },
      extractPages: () => setExtractOpen(true),
      pageSetup: () => setPageSetupOpen(true),
      checkSpelling: () => setSpellOpen(true),
      exportAs: (format, range) => setExportReq({ format, range: range ?? "" }),
      newFromTemplate: () => void newFromTemplate(),
      /**
       * §H2.5 — offer a restore point BEFORE the sheet changes.
       *
       * ⚠⚠ This is not a courtesy prompt. Replace Pages swaps which source
       * fills a logical page, which changes the drawing under every markup —
       * and `sheetHash` covers the page model, so afterwards EVERY existing
       * commit fails `checkout`'s sheet check by design. The moment before
       * this dialog opens is the last one at which a restore point can be made
       * against the sheet the markups belong to.
       *
       * ⚠ The offer is conditional (`adviseCommitBefore`): silent on an
       * unversioned document, on one with no markups, and when nothing has
       * changed since the tip. A prompt that always fires is one people learn
       * to dismiss.
       */
      replacePages: () => {
        void (async () => {
          const id = useDocumentsStore.getState().activeDocId;
          const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
          const rt = id ? docRegistry.get(id) : null;
          if (id && doc?.amedPath && rt) {
            const store = versionStoreFor(doc.amedPath);
            const markups = sceneOf(useSceneStore.getState(), id).markups;
            /**
             * ⚠ Class B, and the most consequential of them: a failed advisory
             * SILENTLY WITHDRAWS the offer to make a restore point before pages
             * are replaced. The user is never asked, and never learns they
             * weren't.
             */
            const advice = await adviseCommitBefore(store, markups, "Replace Pages").catch((e) => {
              console.warn(
                `versions: the restore-point advisory failed (${String(e)}), so no restore point ` +
                  `was offered before Replace Pages. Earlier versions are unaffected.`,
              );
              return null;
            });
            if (advice?.offer && (await confirmAction({ message: advice.message, confirmLabel: "Commit" }))) {
              const res = await conductor.dispatch("version.commit", {
                docId: id,
                message: `Before Replace Pages`,
              });
              // ⚠ Reported, not swallowed. If the restore point could not be
              // made, the user must find out NOW — not when a later checkout
              // refuses and there is nothing to fall back to.
              if (!res.ok) {
                setError(`Could not create a restore point: ${res.error}`);
                return;
              }
            }
          }
          setReplaceSrc(null);
          setReplaceOpen(true);
        })();
      },
      splitDocument: () => setSplitOpen(true),
      batch: (kind) => openBatch(kind),
      macroRunner: () => openMacroRunner(),
      flattenMarkups: () => setFlattenOpen(true),
      combineDocuments: () => {
        setCombineError(null);
        setCombineOpen(true);
      },
      printDocument: () => { setPrintScope("document"); setPrintOpen(true); },
      // §1905 Print Pages — the same dialog, opened from the Pages panel. ⚠ Not
      // a second dialog: `PrintDialog`'s own note says a copy is a second place
      // for `actual` to become `fit`. It offers "Selected pages" whenever a
      // selection exists, so this is the same command with the panel's scope.
      printPages: () => { setPrintScope("selection"); setPrintOpen(true); },
      printSet: () => setPrintSetOpen(true),
      headersFooters: () => setHeaderOpen(true),
      watermark: () => setWatermarkOpen(true),
      security: () => setSecurityOpen(true),
      markupSummary: () => setSummaryOpen(true),
      compareDocuments: () => setCompareOpen(true),
      overlayPages: () => setOverlayOpen(true),
      legendOnExport: () => setLegendOpen(true),
      optimizeDocument: (mode) => setOptimize({ mode }),
      preflightDocument: () => setPreflightOpen(true),
      accessibilityDocument: () => setA11yOpen(true),
      saveTaggedCopy: () => setTagCopyOpen(true),
      checkScanSkew: () => void checkScanSkew(),
      recogniseText: () => void recogniseText(),
      fromScannerCamera: () => setScanOpen(true),
      // §237 — the Properties panel's File Properties section is the dialog's
      // content, so this reveals the panel rather than duplicating it in a modal
      // that would have to be kept in step with it.
      documentProperties: () => {
        if (!dockApiRef.current?.getPanel("properties")) togglePanel("properties");
      },
      unflattenMarkups: () => void unflattenMarkups(),
      numberPages: () => setNumberOpen(true),
      createPageLabels: () => setLabelsOpen(true),
      multiply: () => setMultiplyOpen(true),
      openDocument,
      openRecent: (path: string) => void openPath(path),
      lastSessionCount: () => useSessionStore.getState().session.previous.length,
      /**
       * §1662 — reopen the previous launch's documents, each on the page it was
       * showing. ⚠ Files are opened SEQUENTIALLY: `openPath` registers a
       * renderer and mutates shared page/scene state, and firing them in
       * parallel interleaves those registrations. ⚠ A file that has since been
       * moved or deleted is REPORTED rather than skipped — "some of them
       * opened" with no explanation is the confusing outcome.
       */
      reopenLastSession: () => {
        void (async () => {
          const files = useSessionStore.getState().toReopen();
          const missing: string[] = [];
          for (const f of files) {
            try {
              await openPath(f.path);
              const doc = useDocumentsStore
                .getState()
                .documents.find((d) => d.path === f.path);
              if (doc && f.page > 0) {
                useDocumentsStore.getState().setCurrentPage(doc.id, f.page);
              }
            } catch {
              missing.push(f.name);
            }
          }
          if (missing.length) {
            setError(
              `Could not reopen ${missing.length} file${missing.length === 1 ? "" : "s"} from the last session: ${missing.join(", ")}. ${missing.length === 1 ? "It has" : "They have"} probably been moved or renamed.`,
            );
          }
        })();
      },
      saveDocument: () => void saveDocument(),
      saveDocumentAs: () => void saveDocumentAs(),
      saveCopyPdfA: () => setPdfaOpen(true),
      exportMarkups: (f) => void exportMarkups(f),
      importMarkups: () => void importMarkups(),
      openSettings: () => setSettingsOpen(true),
      togglePanel,
      isPanelOpen: (id) => dockApiRef.current?.getPanel(id) != null,
      toggleTools,
      isToolsOpen: () => dockApiRef.current?.getPanel(TOOLS_PANEL_ID) != null,
      toggleActivityBar,
      isActivityBarOpen: () => dockApiRef.current?.getPanel(ACTIVITY_PANEL_ID) != null,
      applyLayout,
      newView,
      // ⚠ VIEW panes, not `panels.length` — that counts the tool chest and every
      // dockable panel too, so a lone viewport with the Pages panel open would
      // report 2 and light up four commands that have nothing to act on.
      paneCount: () => dockApiRef.current?.panels.filter(isViewPanel).length ?? 0,
      splitView,
      toggleSplit,
      switchView,
      balanceSplits,
      unsplit,
    }),
    [openDocument, openPath, saveDocument, saveDocumentAs, exportMarkups, importMarkups, togglePanel, toggleTools, toggleActivityBar, applyLayout, newView, splitView, toggleSplit, switchView, balanceSplits, unsplit],
  );

  const onDockReady = useCallback((event: DockviewReadyEvent) => {
    const api = event.api;
    dockApiRef.current = api;

    // Two fixed-width chrome rails with grip "tabs": the activity bar (panel
    // launchers) and the drawing tool chest, each pinned to its configured edge
    // (settings.layout). Both present on boot and toggleable via the Window menu.
    const s = useSettingsStore.getState().settings;
    const uiScale = s.theme.scale ?? 1;
    addActivityPanel(api, uiScale, s.layout.activityBar);
    addToolsPanel(api, uiScale, s.layout.toolbar);
    // Flexible center placeholder so the rails keep their edges with no doc open.
    addEmptyPanel(api, s.layout, uiScale);
    // Open the configured startup drawer (once settings have also loaded).
    tryOpenStartupPanel();

    // dockview's active viewport panel is the single source of truth for the
    // active document — but activating a chrome panel (tools) must not clear it.
    api.onDidActivePanelChange((event) => {
      const p = event.panel;
      if (p && !isViewPanel(p)) return;
      useDocumentsStore.getState().setActiveDoc(docIdOfPanel(p ?? undefined));
    });
    // Closing the LAST viewport pane of a document closes that document — tear
    // down its scene + runtime. Other panes of the same doc keep it alive.
    // Skipped during a programmatic layout rebuild (panes are re-added).
    api.onDidRemovePanel((panel) => {
      if (rebuildingRef.current) return;
      const docId = docIdOfPanel(panel);
      if (!docId) return;
      const stillOpen = api.panels.some((p) => docIdOfPanel(p) === docId);
      if (stillOpen) return;
      docRegistry.get(docId)?.thumbnails.dispose();
      docRegistry.get(docId)?.sources?.forEach((s) => s.renderer.destroy());
      docRegistry.delete(docId);
      useSceneStore.getState().destroyScene(docId);
      useCalibrationStore.getState().clearDoc(docId);
      useFlagsStore.getState().clearDoc(docId);
      useLinksStore.getState().clearDoc(docId);
      useSpacesStore.getState().clearDoc(docId);
      useXfdfVaultStore.getState().clearDoc(docId);
      usePageModelStore.getState().clearDoc(docId);
      /* ⚠⚠ `forgetDocumentState`, not `forgetDoc` alone. The version store was
         the ONE kind of per-document state this handler did not drop —
         `amedStore`'s cache grew by an entry per document opened and was never
         pruned, because `forgetVersionStore` had no caller in the product at
         all. Found by the door census, 2026-09-06.
         ⚠ The `amedPath` is read BEFORE `removeDocument` below takes the row
         away; reading it after would silently pass null and drop nothing. */
      forgetDocumentState({
        id: docId,
        amedPath: useDocumentsStore.getState().documents.find((d) => d.id === docId)?.amedPath ?? null,
      });
      // ⚠ Paired with `forgetDoc` deliberately: both are per-document state keyed
      // by an id the app reuses, and a closed document's failure marker
      // reappearing on an unrelated one would be a lie about a file on disk.
      useSaveHealthStore.getState().forget(docId);
      /* ⚠⚠ Same reason as `forgetDoc` and the save-health marker above: the app
         REUSES document ids, so a closed protected document's "already warned"
         mark surviving would skip the strip warning on an unrelated file — a
         warning the user never saw, silently spent.
         ⚠ And it is here rather than nowhere because `forgetStripWarning` would
         otherwise be exactly what the door census keeps finding: exported,
         tested, and called by nothing in the product. Noticed while writing it,
         on the day spent hunting that shape. */
      forgetStripWarning(docId);
      useDocumentsStore.getState().removeDocument(docId);
      // Last view closed → clear the active doc (so chrome like the Markups List
      // shows nothing, not the just-closed doc) and restore the center placeholder
      // so the rails keep their edges. Deferred off this removal event (like
      // useRail) so we don't re-enter a splitview mid-mutation.
      if (!api.panels.some(isViewPanel)) {
        useDocumentsStore.getState().setActiveDoc(null);
        requestAnimationFrame(() => {
          if (rebuildingRef.current) return;
          const s = useSettingsStore.getState().settings;
          addEmptyPanel(api, s.layout, s.theme.scale ?? 1);
        });
      }
    });
    // Keep Window-menu checkmarks + chrome in sync with the live layout. The
    // bus event reaches chrome rendered INSIDE the dock (the activity bar), which
    // App's own re-render doesn't touch.
    api.onDidLayoutChange(() => {
      bumpLayout((n) => n + 1);
      bus.emit("layout:changed", undefined);
    });
  }, [tryOpenStartupPanel]);

  return (
    <ShellContext.Provider value={shell}>
      <div className="app">
        <MenuBar />
        {quickSettingsEdge === "top" && <PropertiesBar />}
        <SignatureBanner />

        <div className="stage-row">
          {quickSettingsEdge === "left" && <PropertiesBar />}
          <main className="stage">
            <DockviewReact
              className="dockroot"
              theme={themeAbyss}
              components={DOCK_COMPONENTS}
              tabComponents={DOCK_TABS}
              watermarkComponent={Watermark}
              onReady={onDockReady}
            />
          </main>
          {quickSettingsEdge === "right" && <PropertiesBar />}
        </div>

        {quickSettingsEdge === "bottom" && <PropertiesBar />}
        <BottomSheet />
        <StatusBar />

        <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
        {updatePanelOpen && (
          <UpdatePanel onClose={() => setUpdatePanelOpen(false)} prepareToRestart={prepareToRestartForUpdate} />
        )}
        {/* §H1.3 — always mounted, so an MCP or macro dispatch is still gated. */}
        <ApprovalDialog />
        {/* ⚠⚠ Always mounted, and it replaces `window.confirm`, which PRESENTS
            NOTHING and returns truthy in this build — nine destructive actions
            shipped with no guard at all. See `state/confirmStore.ts`. */}
        <ConfirmDialog />
        <PasswordDialog />
        {/* §H6b. ⚠ Always mounted like the other gates: the dialog IS the
            per-send confirmation, so it must exist wherever the request can
            arrive from. */}
        <DocusignSendDialog
          open={docusignOpen}
          pdf={docusignPdf}
          fileName={docusignName}
          onClose={() => setDocusignOpen(false)}
        />
        <SignDocumentDialog
          open={signReq !== null}
          request={signReq}
          onClose={() => setSignReq(null)}
        />
        <ManageDigitalIdsDialog
          open={manageIdsOpen}
          onClose={() => setManageIdsOpen(false)}
        />
        <NewPdfDialog
          open={newPdfOpen}
          onClose={() => setNewPdfOpen(false)}
          onCreate={(opts) => void createNewPdf(opts)}
        />
        <ExportFormatDialog
          open={exportReq !== null}
          docId={activeDocIdReactive}
          docName={useDocumentsStore.getState().getActive()?.name ?? "document"}
          pageCount={activePageCount}
          initialFormat={exportReq?.format ?? "png"}
          initialRange={exportReq?.range ?? ""}
          onClose={() => setExportReq(null)}
          onDone={(m) => { setError(null); setNotice(m); }}
          onError={(m) => setError(m)}
        />
        {/**
          * §356/§358 Check Spelling. ⚠ Markup text only in this slice — the
          * menu label says so; correcting a FORM FIELD rewrites the document's
          * bytes through `setFieldValues`, which has to batch rather than fire
          * per word inside a walker.
          */}
        <SpellCheckDialog
          open={spellOpen}
          userWords={spellWords}
          collect={async () => {
            const id = useDocumentsStore.getState().activeDocId;
            if (!id) return [];
            /*
             * ⚠ The scene is read HERE, before the await below, and that is not
             * incidental — it snapshots the markups as they stood when the check
             * began, so one added while the form scan runs cannot appear
             * half-way down a list the user is already reading.
             */
            const scene = sceneOf(useSceneStore.getState(), id);
            /**
             * ⚠ Field values too — §358 names *"markups and form fields"*.
             * A document with no form fields simply contributes none, and the
             * scan is cheap enough not to gate on that.
             */
            const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
            const pages = Array.from({ length: doc?.pageCount ?? 0 }, (_, i) => i);
            // ⚠ Class B: the Forms panel shows nothing, which is what it shows
            // for a document with no fields. Nothing WRITES from this.
            const fields = await scanFormFields(id, pages).catch((e) => {
              console.warn(
                `forms: this document's form fields could not be scanned (${String(e)}). ` +
                  `The Forms panel will show none; the fields are untouched in the file.`,
              );
              return [];
            });
            /*
             * ⚠⚠ `allTargets`, and NOT the two calls spelled out again here.
             * This site used to carry its own copy of that concatenation while
             * `allTargets` — the same two calls, in the same order — sat in
             * `targets.ts` with a test pinning the ORDER ("markups come before
             * form fields — a drafter is looking at the markups") and **no
             * caller at all**. The claim was pinned against a function nothing
             * ran, beside the one site that could break it freely. Found by the
             * 2026-09-03 census of exports whose only caller is a test.
             */
            return allTargets(scene.markups, fields);
          }}
          onApplyFields={async (values) => {
            const id = useDocumentsStore.getState().activeDocId;
            const rt = id ? docRegistry.get(id) : null;
            if (!id || !rt) return "The document went away before the corrections could be written.";
            try {
              const res = await setFieldValues(rt.pdfBytes.slice(0), values);
              await replaceDocumentBytes(
                id,
                res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer,
              );
              /**
               * ⚠⚠ Reported, never swallowed — `setFieldValues`' own note. A
               * refused field (signed, or a type that cannot take the value)
               * looks exactly like one that was written if nothing says so.
               */
              if (res.skipped.length) {
                return `Corrected ${res.applied.length} field(s); ${res.skipped.length} refused: ${res.skipped[0].reason}`;
              }
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : String(e);
            }
          }}
          onClose={() => setSpellOpen(false)}
          onNavigate={(ownerId) => {
            const id = useDocumentsStore.getState().activeDocId;
            if (!id) return;
            const markupId = ownerId.split(":")[0];
            const m = sceneOf(useSceneStore.getState(), id).markups.find((x) => x.id === markupId);
            if (m) useDocumentsStore.getState().setCurrentPage(id, m.page);
          }}
          onAddWord={(w) => {
            const next = [...new Set([...spellWords, w])];
            useSettingsStore
              .getState()
              .update((s) => ({ ...s, behavior: { ...s.behavior, spellUserWords: next } }));
          }}
          onChange={(ownerId, start, end, replacement) => {
            const id = useDocumentsStore.getState().activeDocId;
            if (!id) return false;
            const [markupId, field, replyId] = ownerId.split(":");
            const before = sceneOf(useSceneStore.getState(), id).markups.find((x) => x.id === markupId);
            if (!before) return false;
            const splice = (t: string) => t.slice(0, start) + replacement + t.slice(end);
            /**
             * ⚠⚠ Written through `ModifyMarkupsCommand`, not `markup.modify`.
             * The conductor's `markupPatch` schema carries `comments` but
             * **not `content` or `label`** — and a zod object STRIPS unknown
             * keys, so a correction to a text markup's body would have been
             * accepted, discarded, and reported as applied. The text editor in
             * `Viewport` writes through this same command.
             */
            let after: typeof before;
            if (field === "reply" && replyId) {
              const replies = (before as unknown as { replies?: { id: string; text?: string }[] }).replies ?? [];
              if (!replies.some((r) => r.id === replyId)) return false;
              after = {
                ...before,
                replies: replies.map((r) => (r.id === replyId ? { ...r, text: splice(r.text ?? "") } : r)),
              } as typeof before;
            } else {
              const cur = (before as unknown as Record<string, unknown>)[field];
              if (typeof cur !== "string") return false;
              after = { ...before, [field]: splice(cur) } as typeof before;
            }
            history.execute(new ModifyMarkupsCommand(id, [before], [after]));
            return true;
          }}
        />
        <PageSetupDialog
          open={pageSetupOpen}
          docId={activeDocIdReactive}
          pageCount={activePageCount}
          currentPage={activeCurrentPage}
          onClose={() => setPageSetupOpen(false)}
        />
        <ScanDialog
          open={scanOpen}
          pageCount={activePageCount}
          currentPage={activeCurrentPage}
          onClose={() => setScanOpen(false)}
          onInsert={(pages, target) => void insertScans(pages, target)}
        />
        <OcrDialog
          open={ocrReq !== null}
          pageCount={activePageCount}
          sheets={ocrReq?.sheets ?? []}
          engineAvailable={ocrReq?.engine.available ?? false}
          engineReason={ocrReq?.engine.reason ?? null}
          languages={ocrReq?.engine.languages ?? []}
          engineVersion={ocrReq?.engine.version ?? null}
          textChars={ocrReq?.textChars ?? EMPTY_TEXT_CHARS}
          onClose={() => setOcrReq(null)}
          onRun={(o) => void runOcrJob(o)}
        />
        <ExtractPagesDialog
          open={extractOpen}
          pageCount={activePageCount}
          currentPage={activeCurrentPage}
          onClose={() => setExtractOpen(false)}
          onExtract={(indices, del) => void extractDocPages(indices, del)}
        />
        <ReplacePagesDialog
          open={replaceOpen}
          pageCount={activePageCount}
          currentPage={activeCurrentPage}
          sourcePageCount={replaceSrc?.pageCount ?? 0}
          sourceName={replaceSrc?.name ?? null}
          onPickFile={() => void pickReplacementSource()}
          onClose={() => setReplaceOpen(false)}
          onApply={(o) => void replaceDocPages(o.targets, o.sourcePages)}
        />
        <SplitDocumentDialog
          open={splitOpen}
          pageCount={activePageCount}
          onClose={() => setSplitOpen(false)}
          onSplit={(mode, value) => void splitDoc(mode, value)}
        />
        <PreflightDialog
          open={preflightOpen}
          documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
          // ⚠ The runtime's own bytes — the file as opened, not a re-export.
          // Preflighting our own export would report on a document the user has
          // not got, which is the whole point of checking one.
          bytes={(() => {
            const a = useDocumentsStore.getState().getActive();
            return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
          })()}
          onClose={() => setPreflightOpen(false)}
        />
        <EditParagraphDialog
          selection={editPara?.selection ?? null}
          shown={editPara?.shown ?? ""}
          ragged={editPara ? isRagged(editPara.selection) : false}
          error={editPara?.error ?? null}
          busy={editPara?.busy ?? false}
          measure={measureParagraph}
          onClose={() => setEditPara(null)}
          onApply={(text) => {
            if (!editPara) return;
            const state = editPara;
            setEditPara({ ...state, busy: true, error: null });
            void applyParagraphEdit(state.selection, state.shown, text)
              .then((r) => {
                if (r.ok) {
                  setEditPara(null);
                  setNotice(r.message);
                } else setEditPara({ ...state, busy: false, error: r.message });
              })
              .catch((e) => setEditPara({ ...state, busy: false, error: e instanceof Error ? e.message : String(e) }));
          }}
        />
        <EditTextDialog
          run={editText?.run ?? null}
          error={editText?.error ?? null}
          missing={editText?.missing ?? null}
          suggestions={editText?.suggestions ?? []}
          busy={editText?.busy ?? false}
          onClose={() => setEditText(null)}
          onApply={(text) => {
            if (!editText) return;
            const state = editText;
            setEditText({ ...state, busy: true, error: null });
            void applyTextEdit(state.docId, state.run, text)
              .then(async (r) => {
                if (r.ok) {
                  setEditText(null);
                  setNotice(r.message);
                } else if (r.missing) {
                  // §45.1.3 — the font lacks characters: offer another, best match first.
                  const suggestions = await suggestFamilies(state.run);
                  setEditText({ ...state, busy: false, error: r.message, missing: r.missing, suggestions });
                } else setEditText({ ...state, busy: false, error: r.message });
              })
              .catch((e) => setEditText({ ...state, busy: false, error: e instanceof Error ? e.message : String(e) }));
          }}
          onApplyInFont={(text, family) => {
            if (!editText) return;
            const state = editText;
            setEditText({ ...state, busy: true });
            void applyTextEditInFont(state.docId, state.run, text, family)
              .then((r) => {
                if (r.ok) {
                  setEditText(null);
                  setNotice(r.message);
                } else setEditText({ ...state, busy: false, error: r.message });
              })
              .catch((e) => setEditText({ ...state, busy: false, error: e instanceof Error ? e.message : String(e) }));
          }}
        />
        <PdfaDialog
          open={pdfaOpen}
          documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
          // ⚠ The document AS SAVE WRITES IT — markups, stitching, legend, the computer's
          // fonts — through the one options list every save path shares. Converting the
          // runtime's original bytes would archive a drawing without its markups.
          bake={async () => {
            const active = useDocumentsStore.getState().getActive();
            const rt = active ? docRegistry.get(active.id) : undefined;
            if (!active || !rt) throw new Error("No document is open.");
            const baked = await exportOptionsFor(active.id, rt, () => {});
            return exportAnnotatedPdf(rt.pdfBytes.slice(0), baked.markups, baked.options);
          }}
          fonts={pdfaFontSourceNow}
          producer={VERSION.full}
          onSave={(bytes, name) => {
            void (async () => {
              try {
                const target = await pickSavePdf(name);
                if (!target) return;
                await writeFileBytes(target, bytes);
                setPdfaOpen(false);
                setNotice(`Saved a PDF/A copy — ${name}`);
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            })();
          }}
          onClose={() => setPdfaOpen(false)}
        />
        <AccessibilityDialog
          open={a11yOpen}
          documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
          /* ⚠ The runtime's own bytes, for PreflightDialog's reason: authoring onto a
             re-export would write the facts into a document the user has not got. */
          bytes={(() => {
            const a = useDocumentsStore.getState().getActive();
            return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
          })()}
          onApply={(bytes, message) => {
            const id = useDocumentsStore.getState().activeDocId;
            if (!id) return;
            void replaceDocumentBytes(id, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
              .then(() => setNotice(message))
              .catch((e) => setError(e instanceof Error ? e.message : String(e)));
          }}
          onClose={() => setA11yOpen(false)}
        />
        <LegendMarkupDialog
          legend={(() => {
            if (!legendEdit) return null;
            const m = sceneOf(useSceneStore.getState(), legendEdit.docId).markups.find((x) => x.id === legendEdit.id);
            return m && m.type === "legend" ? m : null;
          })()}
          // ⚠ One undoable edit, the same command the properties bar uses.
          onApply={(next) => {
            if (!legendEdit) return;
            const before = sceneOf(useSceneStore.getState(), legendEdit.docId).markups.find((x) => x.id === legendEdit.id);
            if (before) history.execute(new ModifyMarkupsCommand(legendEdit.docId, [before], [next]));
            setLegendEdit(null);
          }}
          onClose={() => setLegendEdit(null)}
        />
        <TaggedCopyDialog
          open={tagCopyOpen}
          documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
          // ⚠ The document AS SAVE WRITES IT, for PdfaDialog's reason: tagging the runtime's
          // original bytes would describe a drawing without its markups — and the markups
          // are half of what the tags are for.
          bake={async () => {
            const active = useDocumentsStore.getState().getActive();
            const rt = active ? docRegistry.get(active.id) : undefined;
            if (!active || !rt) throw new Error("No document is open.");
            const baked = await exportOptionsFor(active.id, rt, () => {});
            return exportAnnotatedPdf(rt.pdfBytes.slice(0), baked.markups, baked.options);
          }}
          // ⚠ The Pages panel's OWN labels (`resolvePageLabel`): an edited sheet number is
          // the one the user sees, so it is the one a sheet is titled with.
          pageLabels={() => {
            const active = useDocumentsStore.getState().getActive();
            if (!active) return [];
            const source = docRegistry.get(active.id)?.pageLabels;
            return usePageModelStore.getState().modelOf(active.id).map((_, i) => resolvePageLabel(active.id, i, source));
          }}
          appLanguage={typeof navigator !== "undefined" ? navigator.language : ""}
          onSave={(bytes, name) => {
            void (async () => {
              try {
                const target = await pickSavePdf(name);
                if (!target) return;
                await writeFileBytes(target, bytes);
                setTagCopyOpen(false);
                setNotice(`Saved a tagged copy — ${name}`);
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            })();
          }}
          onClose={() => setTagCopyOpen(false)}
        />
        <OptimizeDialog
          open={!!optimize}
          mode={optimize?.mode ?? "reduce"}
          documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
          // The runtime's own bytes — the file as opened, not a re-export, so
          // "before" is the size the user sees on disk.
          bytes={(() => {
            const a = useDocumentsStore.getState().getActive();
            return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
          })()}
          onClose={() => setOptimize(null)}
          onSave={(out, name) => {
            void (async () => {
              try {
                const target = await pickSavePdf(name);
                if (!target) return;
                await writeFileBytes(target, out);
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            })();
          }}
        />
        <LegendDialog
          open={legendOpen}
          config={useLegendStore.getState().ofDoc(activeDocIdReactive)}
          onClose={() => setLegendOpen(false)}
          onApply={(cfg) => {
            if (activeDocIdReactive) useLegendStore.getState().setDoc(activeDocIdReactive, cfg);
          }}
        />
        <OverlayPagesDialog
          open={overlayOpen}
          documents={openDocuments}
          activeDocId={activeDocIdReactive}
          onClose={() => setOverlayOpen(false)}
          onStartRegistration={(b, o) => {
            // ⚠ Dismiss, then arm. The canvas is behind a modal backdrop, so the
            // dialog cannot stay open while six points are clicked; the session
            // lives in its own store precisely so it survives this.
            useRegistrationStore.getState().begin({
              origin: "overlay",
              baseDocId: b.id,
              baseName: b.name,
              overDocId: o.id,
              overName: o.name,
            });
            setOverlayOpen(false);
            useSceneStore.getState().setActiveTool("registerpoint");
          }}
          onRun={async (baseId, overId, align) => {
            // ⚠ The SOURCE BYTES, not an export of the live scene. §277 overlays
            // "the pages of two PDF files"; baking each document's markups in
            // would layer the reviewers' clouds too, and the reader could not
            // tell a drawing change from someone's comment.
            const a = docRegistry.get(baseId);
            const b = docRegistry.get(overId);
            if (!a || !b) throw new Error("One of those documents is no longer open.");
            const nameOf = (id: string) =>
              openDocuments.find((d) => d.id === id)?.name ?? "Document";
            const res = await buildOverlayPdf([
              { name: nameOf(baseId), bytes: new Uint8Array(a.pdfBytes), pages: Array.from({ length: a.renderer.pageCount() }, (_, i) => i) },
              {
                name: nameOf(overId),
                bytes: new Uint8Array(b.pdfBytes),
                pages: Array.from({ length: b.renderer.pageCount() }, (_, i) => i),
                // §171 — only the TOP layer moves; the bottom one is what
                // everything is aligned onto, so transforming both would be a
                // second, invisible change of frame.
                ...(align ? { transform: align } : {}),
              },
            ]);
            // The session has been consumed; leaving it would silently apply to
            // the next pair the user picks.
            useRegistrationStore.getState().cancel();
            // Opens untitled, so Save asks where to put it rather than
            // overwriting either issued drawing.
            await openBytes(
              `${nameOf(baseId).replace(/\.pdf$/i, "")} + ${nameOf(overId).replace(/\.pdf$/i, "")} (overlay).pdf`,
              res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer,
            );
            if (res.shortLayers.length) {
              // Reported, never silently padded — one issue has sheets the other
              // does not, and an output that looks complete would hide it.
              setError(
                res.shortLayers
                  .map((s) => `${s.layer} has no page for ${s.missingPages} of ${res.pageCount} sheets`)
                  .join("; "),
              );
            }
          }}
        />
        <CompareDocumentsDialog
          onStartRegistration={(b, o) => {
            // ⚠ Same dismiss-then-arm flow as Overlay: the canvas is behind a
            // modal backdrop, so the six picks cannot happen with this open.
            // §171 aligns the REVISED onto the ORIGINAL, so the original is base.
            useRegistrationStore.getState().begin({
              origin: "compare",
              baseDocId: b.id, baseName: b.name, overDocId: o.id, overName: o.name,
            });
            setCompareOpen(false);
            useSceneStore.getState().setActiveTool("registerpoint");
          }}
          open={compareOpen}
          documents={openDocuments}
          activeDocId={activeDocIdReactive}
          author={signatureName || "user"}
          onClose={() => setCompareOpen(false)}
          // One command for the whole run, so a comparison is one Ctrl+Z — not
          // one per cloud, which on a busy revision is hundreds of undo steps.
          onApply={(docId, marks) => history.execute(new AddMarkupsCommand(docId, marks))}
        />
        <SummaryReportDialog
          open={summaryOpen}
          documentName={useDocumentsStore.getState().getActive()?.name ?? ""}
          markupCount={activeScene.markups.length}
          onClose={() => setSummaryOpen(false)}
          onGenerate={(o) => void generateSummary(o)}
        />
        <SecurityDialog
          open={securityOpen}
          documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
          onClose={() => setSecurityOpen(false)}
          onProtect={({ ownerPassword, userPassword, permissions }) => {
            void (async () => {
              try {
                const rt = activeDocIdReactive ? docRegistry.get(activeDocIdReactive) : null;
                if (!rt) return;
                /**
                 * ⚠⚠ **ENCRYPTION IS THE LAST THING THAT TOUCHES THESE BYTES,
                 * and that is the whole reason Protect writes a COPY.** Anything
                 * that mutates the document afterwards adds plaintext to a file
                 * claiming to be encrypted, and objects inside an `ObjStm` must
                 * not be individually encrypted while `optimize.ts` defaults
                 * object streams to true. `encryptPdfBytes` forces
                 * `useObjectStreams: false`; taking the runtime's bytes straight
                 * here means nothing runs after it.
                 */
                const out = await encryptPdfBytes(rt.pdfBytes.slice(0), {
                  ownerPassword,
                  userPassword,
                  permissions,
                });
                const base = (useDocumentsStore.getState().getActive()?.name ?? "document").replace(/\.pdf$/i, "");
                const target = await pickSavePdf(`${base} protected.pdf`);
                if (!target) return;
                await writeFileBytes(target, out);
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            })();
          }}
        />
        <WatermarkDialog
          open={watermarkOpen}
          initial={useWatermarkStore.getState().ofDoc(activeDocIdReactive)}
          onClose={() => setWatermarkOpen(false)}
          onApply={(cfg) => {
            if (!activeDocIdReactive) return;
            if (cfg) useWatermarkStore.getState().setDoc(activeDocIdReactive, cfg);
            else useWatermarkStore.getState().clearDoc(activeDocIdReactive);
          }}
        />
        <HeaderFooterDialog
          open={headerOpen}
          initial={useHeaderFooterStore.getState().ofDoc(activeDocIdReactive)}
          sample={headerCtxFor(activeDocIdReactive ?? "")(activeCurrentPage)}
          onClose={() => setHeaderOpen(false)}
          onApply={(cfg) => {
            if (!activeDocIdReactive) return;
            if (cfg) useHeaderFooterStore.getState().setDoc(activeDocIdReactive, cfg);
            else useHeaderFooterStore.getState().clearDoc(activeDocIdReactive);
          }}
        />
        <PrintDialog
          open={printOpen}
          docId={activeDocIdReactive}
          currentPage={activeCurrentPage}
          pageCount={activePageCount}
          selectedPages={printSelectedPages}
          initialPagesMode={printScope === "selection" ? "selected" : "all"}
          busyReason={savingNow ? "Printing is disabled while this document is saving." : null}
          onClose={() => setPrintOpen(false)}
          onPrint={(job) => void runPrint(job)}
          onSavePdf={(job) => void savePrintReady(job)}
        />
        <PrintDialog
          open={printSetOpen}
          docId={null}
          title="Print Set"
          note={setCollation ?? undefined}
          compose={printSetCompose}
          currentPage={0}
          pageCount={0}
          busyReason={savingNow ? "Printing is disabled while a document is saving." : null}
          onClose={() => setPrintSetOpen(false)}
          onPrint={(job) => void runSetPrint(job)}
          onSavePdf={(job) => void saveSetPrintReady(job)}
        />
        <CombineDialog
          open={combineOpen}
          files={[]}
          busy={combineBusy}
          error={combineError}
          onPickFiles={pickDocuments}
          onClose={() => setCombineOpen(false)}
          onCombine={(files, options) => void runCombine(files, options)}
        />
        <FlattenDialog
          open={flattenOpen}
          counts={flattenCounts}
          currentPage={String(activeCurrentPage + 1)}
          pageIndex={activeCurrentPage}
          selectionIds={activeSelection}
          onClose={() => setFlattenOpen(false)}
          onFlatten={(scope, allowRecovery) => void flattenMarkups(scope, allowRecovery)}
        />
        <BatchDialog
          open={batchKind !== null}
          kind={batchKind ?? "rotate"}
          available={hasTauri()}
          files={batchFiles}
          previewOp={previewBatchOp}
          onPickFiles={() => void pickDocuments().then(setBatchFiles)}
          replacements={slipFiles}
          onPickReplacements={() => void pickDocuments().then(setSlipFiles)}
          onRunSlip={() => void runSlipSheetOp()}
          onRunLink={() => void runBatchLinkOp()}
          onRunCompare={() => void runBatchCompareOp()}
          onRunOverlay={() => void runBatchOverlayOp()}
          onClose={() => {
            // ⚠ Stop the comparison before dropping the dialog — see
            // `compareRunRef`. Every other batch finishes too fast to matter.
            compareRunRef.current?.cancel();
            setBatchKind(null);
          }}
          onRun={(op) => void runBatchOp(op)}
          headerSeed={useHeaderFooterStore.getState().ofDoc(activeDocIdReactive)}
          running={batchRunning}
          results={batchResults}
          summary={batchSummary}
        />
        {/* Automate ▸ Script… — §39.0's macro runner over many files. ⚠ Its own
            dialog rather than a twelfth `BatchKind`: a macro is a LIST of
            operations authored elsewhere, and the user has to be able to READ it
            before it runs over a folder. */}
        <MacroRunnerDialog
          open={macroOpen}
          available={hasTauri()}
          files={macroFiles}
          onPickFiles={() => void pickDocuments().then(setMacroFiles)}
          macroText={macroText}
          onMacroText={setMacroText}
          onLoadMacro={() => {
            void pickTextFile(".json,application/json").then((t) => {
              // ⚠ null is a CANCELLED picker, not an empty file. Writing it in
              // would wipe a macro the user had already pasted.
              if (t !== null) setMacroText(t);
            });
          }}
          continueOnError={macroContinue}
          onContinueOnError={setMacroContinue}
          onClose={() => setMacroOpen(false)}
          onRun={() => void runMacroBatchOp()}
          running={macroRunning}
          results={macroResults}
          summary={macroSummary}
        />
        <NumberPagesDialog
          open={numberOpen}
          pageCount={activePageCount}
          onClose={() => setNumberOpen(false)}
          onApply={numberPages}
        />
        <CreatePageLabelsDialog
          open={labelsOpen}
          pageCount={activePageCount}
          hasRegion={regionSelected}
          onClose={() => setLabelsOpen(false)}
          onCreate={(source, indices) => void createPageLabels(source, indices)}
          onDrawRegion={(indices) => startLabelRegionDraw(indices)}
        />
        <MultiplyDialog
          open={multiplyOpen}
          selWidth={multiplySelW}
          selHeight={multiplySelH}
          onClose={() => setMultiplyOpen(false)}
          onApply={(opts) => void conductor.dispatch("markup.multiply", opts)}
        />
        <CalibrationDialog />
        {/**
         * ⚠⚠ Mounted ONCE, and it is what answers `requestFilePath`. Every Open,
         * Save As, Export and folder pick parks on a promise until this
         * resolves; nothing that awaits a path knows React exists.
         *
         * ⚠ The component came from `amalgative_draft` unchanged — it takes a
         * host adapter precisely so it belongs to no application. `chooserFs`
         * is the editor's half; keep the coupling there and not in the
         * component, or the next port becomes a merge.
         */}
        {/**
         * ⚠ The preview is the HOST's, by design: the chooser hands over a path
         * and takes back a node, so it never learns what a file in this app is.
         * `ChooserThumbnail` is the portable half — load, cancel, empty state —
         * and `pdfThumbnail` is the only part that knows about pdf.js.
         */}
        <FileChooser
          fs={chooserFs}
          prefs={chooserPrefs}
          /**
           * ⚠⚠ **REDLINE'S BUTTON VOCABULARY, and it is not shared.** The
           * chooser used to hardcode `className="btn"` on all eighteen of its
           * buttons. `.btn` here is the ACCENT FILL, so Back, Forward, Cancel
           * and Keep it all rendered exactly as loud as Open — measured
           * 2026-08-29: 15 plain `btn`, 2 `btn btn-danger`, 1 `btn filedlg-wide`.
           *
           * ⚠ These are REQUIRED props, deliberately — a default of `"btn"`
           * would let a host keep the defect silently, which is the failure the
           * updater module was caught making with its affirming class.
           *
           * ⚠ Measured from this app's own dialogs, not chosen: every one pairs
           * `tool` for Cancel with `btn` for the affirming action —
           * Calibration, Flatten, FlagAction, HeaderFooter, Legend, Print,
           * FlagProperties. That pair is why Redline needs no `.btn-primary`
           * and deleted it on 2026-08-26.
           *
           * ⚠ `.btn-danger` here is OUTLINED, not a red fill, and its own rule
           * says why: a fill "would read as the recommended action by sheer
           * weight". Sequence's is filled, so this confirm looks different in
           * the two products — a known, recorded divergence, NOT to be settled
           * by whichever repo moves first.
           */
          neutralButtonClass="tool"
          affirmingButtonClass="btn"
          dangerButtonClass="btn btn-danger"
          preview={(path) => (
            <ChooserThumbnail
              path={path}
              render={pdfThumbnail}
              label="PDF"
              text={THUMBNAIL_TEXT}
            />
          )}
        />
      </div>
    </ShellContext.Provider>
  );
}
