import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DockviewDefaultTab,
  DockviewReact,
  themeAbyss,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelHeaderProps,
} from "dockview-react";
import { MenuBar } from "./MenuBar";
const PropertiesBar = lazy(() => import("./PropertiesBar").then((m) => ({ default: m.PropertiesBar })));
import { StatusBar } from "./StatusBar";
import { ACTIVITY_PANELS, isPanelEnabled } from "./panels/activityPanels";
const BottomSheet = lazy(() =>
  import("./panels/BottomSheet").then((m) => ({ default: m.BottomSheet })),
);
import { ShellContext, type ComparePrefill, type PanelId, type ShellApi } from "./shell/ShellContext";
import {
  ACTIVITY_PANEL_ID,
  addActivityPanel,
  addDrawerPanel,
  addEmptyPanel,
  addToolsPanel,
  BlankTab,
  DOCK_COMPONENTS,
  docAreaPosition,
  docIdOfPanel,
  DRAWER_IDS,
  EMPTY_PANEL_ID,
  GripTab,
  isViewPanel,
  TOGGLEABLE,
  TOOLS_PANEL_ID,
  Watermark,
} from "./shell/dockLayout";
import { balancedFraction, toggledDirection, type SplitDirection } from "./shell/multiView";
import { appCommandIdForEvent } from "../engine/input/keymap";
import { gridPositions, type LayoutPreset } from "./shell/layouts";
const SettingsPanel = lazy(() => import("./SettingsPanel").then((m) => ({ default: m.SettingsPanel })));
const CommandPaletteDialog = lazy(() =>
  import("./CommandPaletteDialog").then((m) => ({ default: m.CommandPaletteDialog })),
);
const CalibrationDialog = lazy(() =>
  import("./CalibrationDialog").then((m) => ({ default: m.CalibrationDialog })),
);
const NewPdfDialog = lazy(() => import("./NewPdfDialog").then((m) => ({ default: m.NewPdfDialog })));
const ExtractPagesDialog = lazy(() => import("./ExtractPagesDialog").then((m) => ({ default: m.ExtractPagesDialog })));
const OcrDialog = lazy(() => import("./OcrDialog").then((m) => ({ default: m.OcrDialog })));
const ScanDialog = lazy(() => import("./ScanDialog").then((m) => ({ default: m.ScanDialog })));
import type { ScanEncoder, ScanPage } from "../engine/scan/scanToPdf";
import type { ScanTarget } from "../engine/scan/pipeline";
const PageSetupDialog = lazy(() => import("./PageSetupDialog").then((m) => ({ default: m.PageSetupDialog })));
import type { ExportFormat } from "./ExportFormatDialog";
const ExportFormatDialog = lazy(() => import("./ExportFormatDialog").then((m) => ({ default: m.ExportFormatDialog })));
import { usePageSelectionStore } from "../state/pageSelectionStore";
import { selectedIndices } from "../engine/pages/pageSelection";
const ReplacePagesDialog = lazy(() => import("./ReplacePagesDialog").then((m) => ({ default: m.ReplacePagesDialog })));
import type { SplitMode } from "./SplitDocumentDialog";
const SplitDocumentDialog = lazy(() => import("./SplitDocumentDialog").then((m) => ({ default: m.SplitDocumentDialog })));
const NumberPagesDialog = lazy(() => import("./NumberPagesDialog").then((m) => ({ default: m.NumberPagesDialog })));
const CreatePageLabelsDialog = lazy(() => import("./CreatePageLabelsDialog").then((m) => ({ default: m.CreatePageLabelsDialog })));
const MultiplyDialog = lazy(() => import("./MultiplyDialog").then((m) => ({ default: m.MultiplyDialog })));
const LazyOfflineQueueModal = lazy(() => import("./OfflineQueueModal").then((m) => ({ default: m.OfflineQueueModal })));
const SheetJumpDialog = lazy(() => import("./SheetJumpDialog").then((m) => ({ default: m.SheetJumpDialog })));
const CompareDocumentsDialog = lazy(() => import("./CompareDocumentsDialog").then((m) => ({ default: m.CompareDocumentsDialog })));
const OverlayPagesDialog = lazy(() => import("./OverlayPagesDialog").then((m) => ({ default: m.OverlayPagesDialog })));
import type { OptimizeMode } from "./OptimizeDialog";
const OptimizeDialog = lazy(() => import("./OptimizeDialog").then((m) => ({ default: m.OptimizeDialog })));
const SanitizeDialog = lazy(() => import("./SanitizeDialog").then((m) => ({ default: m.SanitizeDialog })));
const PreflightDialog = lazy(() => import("./PreflightDialog").then((m) => ({ default: m.PreflightDialog })));
const PdfaDialog = lazy(() => import("./PdfaDialog").then((m) => ({ default: m.PdfaDialog })));
const EditTextDialog = lazy(() => import("./EditTextDialog").then((m) => ({ default: m.EditTextDialog })));
const InsertTextBlockDialog = lazy(() => import("./InsertTextBlockDialog").then((m) => ({ default: m.InsertTextBlockDialog })));
const EditParagraphDialog = lazy(() => import("./EditParagraphDialog").then((m) => ({ default: m.EditParagraphDialog })));
import { VERSION } from "../version";
const AccessibilityDialog = lazy(() => import("./AccessibilityDialog").then((m) => ({ default: m.AccessibilityDialog })));
const TaggedCopyDialog = lazy(() => import("./TaggedCopyDialog").then((m) => ({ default: m.TaggedCopyDialog })));
const ScheduleExtractorDialog = lazy(() =>
  import("./ScheduleExtractorDialog").then((m) => ({ default: m.ScheduleExtractorDialog })),
);
const LegendMarkupDialog = lazy(() => import("./LegendMarkupDialog").then((m) => ({ default: m.LegendMarkupDialog })));
import { setMacroBatchHost } from "../engine/batch/macroBatchHostRegistry";
import type { BatchOp } from "../engine/batch/batch";
const MacroRunnerDialog = lazy(() => import("./MacroRunnerDialog").then((m) => ({ default: m.MacroRunnerDialog })));
const ScriptManagerDialog = lazy(() => import("./ScriptManagerDialog").then((m) => ({ default: m.ScriptManagerDialog })));
const HotFoldersDialog = lazy(() => import("./HotFoldersDialog").then((m) => ({ default: m.HotFoldersDialog })));
import { useLegendStore } from "../state/legendStore";
const LegendDialog = lazy(() => import("./LegendDialog").then((m) => ({ default: m.LegendDialog })));
const QuantityLinkDialog = lazy(() => import("./QuantityLinkDialog").then((m) => ({ default: m.QuantityLinkDialog })));
const SendToSequenceDialog = lazy(() => import("./SendToSequenceDialog").then((m) => ({ default: m.SendToSequenceDialog })));
import type { SendToSequenceInitial } from "./SendToSequenceDialog";
import type { CollabHandoffTarget } from "../engine/interop/collabHandoff";
const FormResponseExportDialog = lazy(() =>
  import("./FormResponseExportDialog").then((m) => ({ default: m.FormResponseExportDialog })),
);
import { useRegistrationStore } from "../state/registrationStore";
const SummaryReportDialog = lazy(() => import("./SummaryReportDialog").then((m) => ({ default: m.SummaryReportDialog })));
import { useHeaderFooterStore } from "../state/headerFooterStore";
const HeaderFooterDialog = lazy(() => import("./HeaderFooterDialog").then((m) => ({ default: m.HeaderFooterDialog })));
import { useWatermarkStore } from "../state/watermarkStore";
const WatermarkDialog = lazy(() => import("./WatermarkDialog").then((m) => ({ default: m.WatermarkDialog })));
const SecurityDialog = lazy(() => import("./SecurityDialog").then((m) => ({ default: m.SecurityDialog })));
import { forgetStripWarning } from "../state/stripWarnStore";
import { headerCtxFor, legendCtxFor, resolveExportLabels, resolveSubsetLabels } from "../engine/export/exportContext";
const FlattenDialog = lazy(() => import("./FlattenDialog").then((m) => ({ default: m.FlattenDialog })));
const CombineDialog = lazy(() => import("./CombineDialog").then((m) => ({ default: m.CombineDialog })));
const CreateFromFilesDialog = lazy(() =>
  import("./CreateFromFilesDialog").then((m) => ({ default: m.CreateFromFilesDialog })),
);
import { forgetDocumentState } from "../engine/documents/forgetDocument";
const PrintDialog = lazy(() => import("./PrintDialog").then((m) => ({ default: m.PrintDialog })));
import { isRightsManaged, rightsManagedReason, securityHandlerOf } from "../engine/documents/encryption";
const BatchDialog = lazy(() => import("./BatchDialog").then((m) => ({ default: m.BatchDialog })));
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
  readFileBytes,
  readPdfBytes,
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
  windowGetBounds,
  windowOpenPopout,
  windowTakePopoutInit,
  windowClosePopout,
  windowSetTitle,
  windowReattachToMain,
  windowTakeReattach,
  windowListPopouts,
  windowFocus,
  onPopoutReattach,
} from "../ipc/commands";
import { parseMarkupsPayload, MARKUPS_FORMAT_VERSION, type MarkupsPayload } from "../engine/export/pdf/payloadData";
import { summarizeDegrades } from "../engine/export/degradeSummary";
import { summarizeFontFallbacks } from "../engine/fonts/fontFallbackSummary";
import type { FontFallback } from "../engine/fonts/prepareFace";
import { exportFontsNow, pdfaFontSourceNow, useFontStore } from "../state/fontStore";
import { consumePwaShortcutAction, initPwaLaunchQueue } from "../state/pwaStore";
import type { AnnotDegrade } from "../engine/export/pdfAnnots";
import { AddMarkupsCommand } from "../engine/commands/markupCommands";
import { AddMarkupCommand, ModifyMarkupsCommand } from "../engine/commands/markupCommands";
const SpellCheckDialog = lazy(() => import("./SpellCheckDialog").then((m) => ({ default: m.SpellCheckDialog })));
import { allTargets } from "../engine/spell/targets";
import { SUBJECT } from "../engine/tools/shared";
import { resolveToolStyle } from "../engine/settings/schema";
import type { Layer } from "../engine/scene/layer";
import { conductor } from "../engine/conductor/conductor";
import { useCalibrationStore } from "../state/calibrationStore";
import { hasCalibrationState } from "../engine/measure/calibration";
import { useFlagsStore } from "../state/flagsStore";
import { useLinksStore } from "../state/linksStore";
import { useSpacesStore } from "../state/spacesStore";
import { SpacesCommand } from "../engine/commands/spaceCommands";
import { LinksCommand } from "../engine/commands/linkCommands";
import { useStitchStore } from "../state/stitchStore";
import { useModel3DStore } from "../state/model3dStore";
import { EMPTY_DOC_SPACES, isEmptyDocSpaces, nextSpaceColor, nextSpaceName } from "../engine/spaces/spaces";
import { EMPTY_DOC_LINKS, isEmptyDocLinks } from "../engine/links/links";
import { EMPTY_DOC_FLAGS, isEmptyDocFlags } from "../engine/flags/flags";
import { useXfdfVaultStore } from "../state/xfdfVaultStore";
import { useQuantityAuditStore } from "../state/quantityAuditStore";
import { newId, markupBounds, type Markup } from "../engine/scene/markup";
import { docRegistry, ensurePageLabels, registerAuxSource, exportSourcesFor, sourceRendererFor, replaceDocumentBytes, type DocRuntime } from "../engine/documents/registry";
import { PageRasterCache } from "../engine/documents/pageCache";
import { useFlattenStore } from "../state/flattenStore";
import { ThumbnailCache } from "../engine/render/ThumbnailCache";
import { history } from "../engine/commands/history";
import { parseSettingsChecked } from "../engine/settings/schema";
import { bootLoad, bootMessage, bootWarnings, mayOverwrite } from "../engine/settings/bootLoad";
import { applyTheme, resolveTheme } from "../theme/themes";
import { applyDocumentLocale, ensureLocaleLoaded } from "../engine/i18n/runtime";
import { setGrip, setSelectionColor } from "../engine/render/renderStyle";
import { sceneOf, useSceneStore } from "../state/sceneStore";
import { useEditTextStore } from "../state/editTextStore";
import { useDocumentsStore } from "../state/documentsStore";
import { isPdfStale, isUnsaved, noteSaved, notePdfSaved } from "../engine/documents/unsaved";
import { useSaveHealthStore, saveFailureMessage, saveFailureTooltip } from "../state/saveHealthStore";
import { uniqueDocumentName } from "../engine/documents/uniqueName";
import { discardQuestion, type StrandedDoc } from "../engine/documents/discardQuestion";
import { invoke } from "@tauri-apps/api/core";
import { usePageModelStore, identityModel, resolvePageEntry, resolvePageLabel } from "../state/pageModelStore";
import type { PageCrop } from "../engine/pages/crop";
import { SHEET_SIZES } from "../engine/pages/sheetSizes";
import { makeBlankThumb } from "../engine/render/blankPage";
import { useSettingsStore } from "../state/settingsStore";
import { registerProfileDockBridge, useProfilesStore, type ProfilesFile } from "../state/profilesStore";
import { useRecentFilesStore, type RecentFile } from "../state/recentFilesStore";
import { resolveBrowserOpen } from "../ipc/browserOpen";
import { isHandlePath, saveHintOnce } from "../ipc/browserFiles";
import { isCloudPath } from "../engine/cloud/cloudPath";
const FileChooser = lazy(() => import("./common/FileChooser").then((m) => ({ default: m.FileChooser })));
import { fileDialogShowing } from "./common/fileDialogRequest";
import { chooserFs } from "../ipc/chooserFs";
import type { ThumbnailText } from "./common/ChooserThumbnail";
const ChooserThumbnail = lazy(() =>
  import("./common/ChooserThumbnail").then((m) => ({ default: m.ChooserThumbnail })),
);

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
import { sessionPreApproved, useAiApprovalStore } from "../state/aiApprovalStore";
const ApprovalDialog = lazy(() => import("./ai/ApprovalDialog").then((m) => ({ default: m.ApprovalDialog })));
const ConfirmDialog = lazy(() => import("./ConfirmDialog").then((m) => ({ default: m.ConfirmDialog })));
const PromptDialog = lazy(() => import("./PromptDialog").then((m) => ({ default: m.PromptDialog })));
const PasswordDialog = lazy(() => import("./PasswordDialog").then((m) => ({ default: m.PasswordDialog })));
const DocusignSendDialog = lazy(() => import("./DocusignSendDialog").then((m) => ({ default: m.DocusignSendDialog })));
const SignatureRequestDialog = lazy(() => import("./SignatureRequestDialog").then((m) => ({ default: m.SignatureRequestDialog })));
const SubmittalBuilderDialog = lazy(() => import("./SubmittalBuilderDialog").then((m) => ({ default: m.SubmittalBuilderDialog })));
const DraftRevisionDialog = lazy(() => import("./DraftRevisionDialog").then((m) => ({ default: m.DraftRevisionDialog })));
const TitleBlockWizardDialog = lazy(() => import("./TitleBlockWizardDialog").then((m) => ({ default: m.TitleBlockWizardDialog })));
const SignDocumentDialog = lazy(() => import("./SignDocumentDialog").then((m) => ({ default: m.SignDocumentDialog })));
const ManageDigitalIdsDialog = lazy(() => import("./ManageDigitalIdsDialog").then((m) => ({ default: m.ManageDigitalIdsDialog })));
const SignatureBanner = lazy(() => import("./SignatureBanner").then((m) => ({ default: m.SignatureBanner })));
import { askPassword, usePasswordStore } from "../state/passwordStore";
import { setAiHost } from "../engine/ai/aiHostRegistry";
import { useAppStore } from "../state/store";
import { useLayoutStore } from "../state/layoutStore";
import { useFormsUiStore } from "../state/formsUiStore";
import { bus, type AppEvents } from "../ipc/bus";
import { confirmAction, useConfirmStore } from "../state/confirmStore";
import { promptAction } from "../state/promptStore";
import { useUpdaterStore } from "../state/updaterStore";
const UpdatePanel = lazy(() => import("../updater/ui/UpdatePanel").then((m) => ({ default: m.UpdatePanel })));
import { currentAuthor } from "../state/authorStore";
import { startMarkupListMemory } from "./panels/markupListMemory";
import { fileNameOf, importPdfAnnotations } from "./shell/appDocumentHelpers";
import { revealOnPage } from "../engine/viewport/revealOnPage";
import { usePrintActions } from "./shell/usePrintActions";
import { useShell } from "./shell/ShellContext";
import { ContextMenu, type ContextMenuItem } from "./common/ContextMenu";
const FieldQuickBar = lazy(() =>
  import("./FieldQuickBar").then((m) => ({ default: m.FieldQuickBar })),
);
const OnboardingTourDialog = lazy(() =>
  import("./OnboardingTourDialog").then((m) => ({ default: m.OnboardingTourDialog })),
);
import { useReadAloudStore } from "../state/readAloudStore";
const ReadAloudBar = lazy(() =>
  import("./ReadAloudBar").then((m) => ({ default: m.ReadAloudBar })),
);
import {
  base64ToBytes,
  bytesToBase64,
  isPopoutWindow,
  loadPopoutBounds,
  popoutWindowTitle,
  savePopoutBounds,
} from "./shell/popout";
import { useBatchOperations } from "./shell/useBatchOperations";
import { usePageLabelActions } from "./shell/usePageLabelActions";
import { useOcrActions } from "./shell/useOcrActions";
import { useTextEditAndMarkupsIo } from "./shell/useTextEditAndMarkupsIo";
import { useDocumentActions } from "./shell/useDocumentActions";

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
      model3d: useModel3DStore.getState().ofDoc(docId),
      xfdfVault: useXfdfVaultStore.getState().ofDoc(docId),
      quantitySnapshots: useQuantityAuditStore.getState().ofDoc(docId),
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
      const { exportAnnotatedPdf } = await import("../engine/export/exportPdf");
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
  const shell = useShell();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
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
  const menuItems: ContextMenuItem[] = [
    ...(hasTauri() && docId
      ? [{ label: "Pop Out to New Window", onClick: () => shell.popOutTab(docId) }]
      : []),
    ...(hasTauri() && shell.isPopoutWindow && docId
      ? [{ label: "Move Tab to Main Window", onClick: () => shell.reattachTab(docId) }]
      : []),
    {
      label: "Close Tab",
      separatorBefore: hasTauri(),
      onClick: () => void closeViewPanel(props),
    },
  ];
  return (
    <>
      <DockviewDefaultTab
        {...props}
        closeActionOverride={() => void closeViewPanel(props)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        {...(reason === null ? {} : { "data-save-failed": "true", title: saveFailureTooltip(reason) })}
      />
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
      )}
    </>
  );
};

const DOCK_TABS: Record<string, React.FunctionComponent<IDockviewPanelHeaderProps>> = {
  grip: GripTab,
  blank: BlankTab,
  view: ViewTab,
};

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
    model3d: useModel3DStore.getState().ofDoc(docId),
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
  const [dockReady, setDockReady] = useState(false);
  const isPopout = useMemo(() => isPopoutWindow(), []);
  const popoutInitStartedRef = useRef(false);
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

  const {
    setCollation,
    printSetCompose,
    runSetPrint,
    saveSetPrintReady,
    runPrint,
    savePrintReady,
  } = usePrintActions({ setError, setNotice });
  const {
    batchKind,
    setBatchKind,
    batchFiles,
    setBatchFiles,
    slipFiles,
    setSlipFiles,
    batchRunning,
    cancelBatch,
    compareRunRef,
    batchResults,
    batchSummary,
    slipQuantityDeltas,
    openBatch,
    macroOpen,
    setMacroOpen,
    macroFiles,
    setMacroFiles,
    macroText,
    setMacroText,
    macroContinue,
    setMacroContinue,
    macroRunning,
    macroResults,
    macroSummary,
    runScriptBatch,
    runSlipSheetOp,
    runBatchOverlayOp,
    runBatchCompareOp,
    runBatchLinkOp,
    runBatchOp,
    runBatchOcrOp,
    runBatchSignOp,
    runBatchSecurityOp,
    ...batchOps
  } = useBatchOperations({ setError });
  const { numberPages, createPageLabels, startLabelRegionDraw } = usePageLabelActions({
    setError,
    setLoading,
  });
  const { ocrReq, setOcrReq, recogniseText, runOcrJob, previewOcrPage, checkScanSkew, straightenScans } = useOcrActions({
    setError,
    setNotice,
  });
  const { editText, setEditText, editPara, setEditPara, measureParagraph, exportMarkups, importMarkups } =
    useTextEditAndMarkupsIo({ setError, setNotice });
  const [insertTextOpen, setInsertTextOpen] = useState(false);
  const [insertTextPos, setInsertTextPos] = useState<{ xPt: number; yPt: number } | null>(null);
  useEffect(
    () =>
      bus.on("edit:insertTextPicked", ({ docId, point }) => {
        const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
        if (!doc) return;
        const pageSize = docRegistry.get(docId)?.pageSizes.get(doc.currentPage);
        const xPt = Math.max(0, Math.min(pageSize?.width ?? 10000, Math.round(point.x * 10) / 10));
        const yPt = Math.max(0, Math.min(pageSize?.height ?? 10000, Math.round(point.y * 10) / 10));
        setInsertTextPos({ xPt, yPt });
        useSceneStore.getState().setActiveTool("select");
        setInsertTextOpen(true);
      }),
    [],
  );

  const [scriptManagerOpen, setScriptManagerOpen] = useState(false);
  const [hotFoldersOpen, setHotFoldersOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<{ group: string; sub?: string } | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  useEffect(() => bus.on("commandPalette:open", () => setCommandPaletteOpen(true)), []);
  useEffect(
    () =>
      bus.on("document:focus", ({ docId }) => {
        useDocumentsStore.getState().setActiveDoc(docId);
        const api = dockApiRef.current;
        api?.panels.find((p) => docIdOfPanel(p) === docId)?.api.setActive();
      }),
    [],
  );
  /**
   * The update panel — opened only by the user (status-bar indicator, Help ▸ Check
   * for Updates…, Settings ▸ Updates), never by the silent check.
   */
  const [updatePanelOpen, setUpdatePanelOpen] = useState(false);
  useEffect(() => bus.on("updater:open", () => setUpdatePanelOpen(true)), []);
  // §62.1 — list the computer's fonts once per launch, in the background, so the
  // picker and first export have them. ⚠ On web this reads Chromium local fonts ONLY
  // when `local-fonts` permission is already granted; it never prompts at launch.
  useEffect(() => {
    void useFontStore.getState().loadIfGranted();
  }, []);
  /**
   * ⚠ The SILENT check (`updates.md` §5): at launch, then re-evaluated every minute
   * — `shouldCheck` (vendored policy) decides whether 4 hours have passed and
   * whether `updates.autoCheck` allows it. A no-op in a browser (`isSupported()`).
   */
  useEffect(() => {
    if (isPopout) return;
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
  }, [isPopout]);
  /* §H6b — the DocuSign send dialog. ⚠ The bytes are captured when the request
     arrives, so a document edited while the dialog is open still sends what the
     sender reviewed. */
  const [docusignOpen, setDocusignOpen] = useState(false);
  const [docusignPdf, setDocusignPdf] = useState<ArrayBuffer | null>(null);
  const [docusignName, setDocusignName] = useState("document.pdf");
  const [sigReqOpen, setSigReqOpen] = useState<{
    reqId?: string;
    signerEmail?: string;
    signerToken?: string;
    server?: string;
    code?: string;
    fileId?: string;
    recordJobId?: string;
    recordWorkspace?: string;
  } | null>(null);
  const [submittalOpen, setSubmittalOpen] = useState(false);
  const [submittalMode, setSubmittalMode] = useState<"submittal" | "om-turnover">("submittal");
  const [draftRevOpen, setDraftRevOpen] = useState<{ bytes?: Uint8Array; name?: string } | null>(null);
  const [titleBlockWizardOpen, setTitleBlockWizardOpen] = useState(false);
  const [signReq, setSignReq] = useState<AppEvents["sign:open"] | null>(null);
  const [manageIdsOpen, setManageIdsOpen] = useState(false);
  const [newPdfOpen, setNewPdfOpen] = useState(false);
  const [createFromFilesOpen, setCreateFromFilesOpen] = useState(false);
  const [fileDropActive, setFileDropActive] = useState(false);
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
  const [comparePrefill, setComparePrefill] = useState<ComparePrefill | null>(null);
  const [offlineQueueOpen, setOfflineQueueOpen] = useState(false);
  useEffect(() => bus.on("offlineQueue:open", () => setOfflineQueueOpen(true)), []);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  useEffect(() => bus.on("onboarding:open", () => setOnboardingOpen(true)), []);
  const [sheetJumpOpen, setSheetJumpOpen] = useState(false);
  useEffect(() => bus.on("sheetJump:open", () => {
    if (useDocumentsStore.getState().getActive()) setSheetJumpOpen(true);
  }), []);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [optimize, setOptimize] = useState<{ mode: OptimizeMode } | null>(null);
  const [sanitizeOpen, setSanitizeOpen] = useState(false);
  const [quantityLinkOpen, setQuantityLinkOpen] = useState(false);
  const [sendSequenceReq, setSendSequenceReq] = useState<SendToSequenceInitial | null>(null);
  const handoffRef = useRef<CollabHandoffTarget | null>(null);
  useEffect(() => bus.on("sequence:sendOpen", (req) => setSendSequenceReq(req)), []);
  const [collectFormDataOpen, setCollectFormDataOpen] = useState(false);
  const [pdfaOpen, setPdfaOpen] = useState(false);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [a11yOpen, setA11yOpen] = useState(false);
  const [tagCopyOpen, setTagCopyOpen] = useState(false);
  const [scheduleExtractorOpen, setScheduleExtractorOpen] = useState(false);
  const [scheduleRegion, setScheduleRegion] = useState<{
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  } | null>(null);
  const [titleBlockRect, setTitleBlockRect] = useState<{ minX: number; minY: number; maxX: number; maxY: number } | null>(null);
  useEffect(
    () =>
      bus.on("a11y:titleBlockPicked", ({ rect }) => {
        setTitleBlockRect(rect);
        useSceneStore.getState().setActiveTool("select");
        setTagCopyOpen(true);
      }),
    [],
  );
  useEffect(
    () =>
      bus.on("schedule:regionPicked", ({ page, rect }) => {
        setScheduleRegion({ page, rect });
        useSceneStore.getState().setActiveTool("select");
        setScheduleExtractorOpen(true);
      }),
    [],
  );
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
  const fieldMode = useSettingsStore((s) => s.settings.behavior.fieldMode);
  const fieldDockPos = useLayoutStore((s) => s.fieldDockPos);
  const markupsCollapsed = useLayoutStore((s) => s.markupsCollapsed);
  const readAloudOpen = useReadAloudStore((s) => s.open);
  const activeFillDocId = useFormsUiStore((s) => s.activeFillField?.docId ?? null);
  const showFormContextTop = quickSettingsEdge === "off" && activeFillDocId !== null;
  const rasterCachePages = useSettingsStore((s) => s.settings.behavior.rasterCachePages);
  const rasterCacheMb = useSettingsStore((s) => s.settings.behavior.rasterCacheMb);
  const thumbnailCacheEntries = useSettingsStore((s) => s.settings.behavior.thumbnailCacheEntries);
  useEffect(() => {
    const maxBytes = rasterCacheMb * 1024 * 1024;
    for (const d of useDocumentsStore.getState().documents) {
      const rt = docRegistry.get(d.id);
      if (!rt) continue;
      if (rt.pages instanceof PageRasterCache) rt.pages.setBudget(rasterCachePages, maxBytes);
      rt.thumbnails.setMaxEntries(thumbnailCacheEntries);
    }
  }, [rasterCachePages, rasterCacheMb, thumbnailCacheEntries]);
  useEffect(() => {
    document.documentElement.dataset.field = fieldMode ? "true" : "";
  }, [fieldMode]);
  // Active doc page info for page-op dialogs (Extract). Primitive selectors keep
  // referential stability so the props don't churn on unrelated store updates.
  const activePageCount = useDocumentsStore(
    (s) => s.documents.find((d) => d.id === s.activeDocId)?.pageCount ?? 1,
  );

  const activeCurrentPage = useDocumentsStore(
    (s) => s.documents.find((d) => d.id === s.activeDocId)?.currentPage ?? 0,
  );
  const activeDocIdReactive = useDocumentsStore((s) => s.activeDocId);
  const activeDocName = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId)?.name ?? null);
  useEffect(() => {
    setTitleBlockRect(null);
    setScheduleRegion(null);
  }, [activeDocIdReactive]);

  useEffect(() => {
    if (!isPopout || !hasTauri()) return;
    void windowSetTitle(popoutWindowTitle(activeDocName));
  }, [isPopout, activeDocName]);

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
    void import("../engine/conductor/actions").then((m) => m.registerConductorActions());
  }, []);

  // MCP bridge: connect to / disconnect from the external MCP server as the
  // opt-in setting changes (settings.ai.mcpBridge). Local-only, off by default.
  useEffect(() => {
    if (isPopout || !hasTauri()) return;
    let active = true;
    const apply = () => {
      const b = useSettingsStore.getState().settings.ai.mcpBridge;
      void import("../engine/conductor/mcpBridge").then((m) => {
        if (!active) return;
        if (b.enabled && b.url) m.startMcpBridge(b.url);
        else m.stopMcpBridge();
      });
    };
    apply();
    const unsub = useSettingsStore.subscribe(apply);
    return () => {
      active = false;
      unsub();
      void import("../engine/conductor/mcpBridge").then((m) => m.stopMcpBridge());
    };
  }, [isPopout]);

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
        exportPdf: (...args: Parameters<typeof import("../engine/export/exportPdf").exportAnnotatedPdf>) =>
          import("../engine/export/exportPdf").then((m) => m.exportAnnotatedPdf(...args)),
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
      };
      // ⚠⚠ §H12's session, attached lazily so `useCollabSession` (and its
      // collabSync / collabProtocol / huddleClient graph) stays out of the
      // cold-boot entry chunk.
      void import("./useCollabSession").then(({ useCollabStore }) => {
        const w = window as unknown as { __amed?: Record<string, unknown> };
        if (w.__amed) w.__amed.collab = useCollabStore;
      });
      void import("../state/aiPanelStore").then(({ useAiPanelStore }) => {
        const w = window as unknown as { __amed?: Record<string, unknown> };
        if (w.__amed) w.__amed.aiPanel = useAiPanelStore;
      });
    }
  }, []);

  // Apply the UI theme (colors, interface scale, canvas selection color) live
  // whenever settings change.
  useEffect(() => {
    const apply = () => {
      const theme = useSettingsStore.getState().settings.theme;
      const colors = resolveTheme(theme);
      applyTheme(colors);
      const activeLocale = applyDocumentLocale(useSettingsStore.getState().settings.behavior.language);
      if (activeLocale !== "en") void ensureLocaleLoaded(activeLocale);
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
    if (isPopout) return;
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
  }, [isPopout]);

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
    if (isPopout) return;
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
  }, [isPopout]);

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
    let cancelled = false;
    const host = { confirm: request, preApproved: sessionPreApproved() };
    void (async () => {
      const { installTauriAiHost } = await import("../engine/ai/tauriHost");
      if (cancelled) return;
      if (!installTauriAiHost(host)) {
        const { installBrowserAiHost } = await import("../engine/ai/browserHost");
        if (!cancelled) installBrowserAiHost(host);
      }
    })();
    return () => {
      cancelled = true;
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
      void import("../engine/batch/hotFolder").then((m) => m.stopAllHotFolders());
      if (!unsavedDocuments().length) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    let unlisten: (() => void) | undefined;
    let disposed = false;
    if (hasTauri()) {
      void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
        if (disposed) return;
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
          if (isPopout) {
            await windowClosePopout();
            return;
          }
          const popouts = await windowListPopouts();
          if (popouts.length > 0) {
            const ok = await confirmAction({
              message: `${popouts.length} detached document window${popouts.length === 1 ? " is" : "s are"} still open. Close all windows and quit? Any unsaved changes in detached windows will be discarded.`,
              confirmLabel: "Quit all windows",
            });
            if (!ok) {
              void windowFocus(popouts[0].label);
              return;
            }
          }
          await import("../engine/batch/hotFolder").then((m) => m.stopAllHotFolders()).catch(() => {});
          await invoke("license_quit");
        })
        .then(
          (u) => {
            if (disposed) u();
            else unlisten = u;
          },
          () => {},
        );
      });
    }
    return () => {
      disposed = true;
      window.removeEventListener("beforeunload", onBeforeUnload);
      unlisten?.();
    };
  }, [isPopout]);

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
      useModel3DStore.subscribe(schedule),
    ];
    return () => {
      if (timer) clearTimeout(timer);
      for (const u of unsubs) u();
    };
  }, []);

  // Primary Save = a round-trip PDF (markups drawn + editable data embedded) for
  // the ACTIVE document.
  // (Print actions live in ./shell/usePrintActions.ts.)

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
    const { signedFields } = await import("../engine/forms/formValues");
    const signed = await signedFields(rt.pdfBytes.slice(0));
    if (signed.length > 0) {
      const names = signed.map((s) => s.name).join(", ");
      const ok = await useConfirmStore.getState().ask({
        message:
          `“${active.name}” carries ${signed.length} digital signature${signed.length === 1 ? "" : "s"} (${names}). ` +
          `Saving rewrites the PDF and invalidates existing signatures. Continue and overwrite?`,
        confirmLabel: "Save & Invalidate Signatures",
      });
      if (!ok) return;
    }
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
      const { exportAnnotatedPdf } = await import("../engine/export/exportPdf");
      const baked = await exportOptionsFor(active.id, rt, (_m, reason) => degrades.push({ reason }), (f) => fontFallbacks.push(f));
      const out = await exportAnnotatedPdf(rt.pdfBytes.slice(0), baked.markups, baked.options);
      const known =
        active.path && (/\.pdf$/i.test(active.path) || isCloudPath(active.path)) ? active.path : null;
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
    const { signedFields } = await import("../engine/forms/formValues");
    const signed = await signedFields(rt.pdfBytes.slice(0));
    if (signed.length > 0) {
      const names = signed.map((s) => s.name).join(", ");
      const ok = await useConfirmStore.getState().ask({
        message:
          `“${active.name}” carries ${signed.length} digital signature${signed.length === 1 ? "" : "s"} (${names}). ` +
          `The saved copy will be re-serialized and will not keep valid signatures (the original stays untouched). Continue?`,
        confirmLabel: "Save Copy",
      });
      if (!ok) return;
    }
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
      const { exportAnnotatedPdf } = await import("../engine/export/exportPdf");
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

  const transcodeImageForDrop = useMemo(
    () =>
      typeof createImageBitmap === "function"
        ? async (bytes: Uint8Array, mime?: string) => {
            const blob = new Blob(
              [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
              { type: mime || "image/webp" },
            );
            const bitmap = await createImageBitmap(blob);
            const canvas = document.createElement("canvas");
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              bitmap.close();
              throw new Error("Could not initialize image canvas.");
            }
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(bitmap, 0, 0);
            bitmap.close();
            const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
            if (!png) throw new Error("Failed to decode image.");
            return new Uint8Array(await png.arrayBuffer());
          }
        : undefined,
    [],
  );

  const insertDroppedIntoPages = useCallback(
    async (docId: string, at: number, entries: { name: string; bytes: Uint8Array }[]) => {
      try {
        setError(null);
        const { prepareDroppedPages } = await import("../engine/pages/insertDropped");
        const prepared = await prepareDroppedPages(entries, {
          transcodeImageToPng: transcodeImageForDrop,
        });
        let cursor = Math.max(0, at);
        for (const chunk of prepared.chunks) {
          const ab = chunk.bytes.buffer.slice(
            chunk.bytes.byteOffset,
            chunk.bytes.byteOffset + chunk.bytes.byteLength,
          ) as ArrayBuffer;
          const reg = await registerAuxSource(docId, ab);
          if (!reg) continue;
          await conductor.dispatch("page.insertExternal", {
            docId,
            at: cursor,
            source: reg.sourceId,
            sourcePageCount: reg.pageCount,
          });
          cursor += reg.pageCount;
        }
        if (prepared.totalPages > 0) {
          setNotice(
            `Inserted ${prepared.totalPages} page${prepared.totalPages === 1 ? "" : "s"} from ${prepared.acceptedFiles} dropped file${prepared.acceptedFiles === 1 ? "" : "s"}.`,
          );
        }
        if (prepared.skipped.length > 0) {
          setError(`Unsupported files skipped: ${prepared.skipped.join(", ")}`);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [setError, setNotice, transcodeImageForDrop],
  );

  const insertLayeredPagesIntoActive = useCallback(async () => {
    const docId = useDocumentsStore.getState().activeDocId;
    const rt = docId ? docRegistry.get(docId) : null;
    if (!docId || !rt) {
      setError("Open a document before inserting layered pages.");
      return;
    }
    try {
      setError(null);
      const src = await pickDocumentSource();
      if (!src) return;
      const raw = src.kind === "path" ? await readPdfBytes(src.path) : src.bytes;
      const srcName = src.kind === "path" ? (src.path.split(/[\\/]/).pop() ?? src.path) : src.name;
      const defaultLayer = srcName.replace(/\.pdf$/i, "") || "Inserted Layer";
      const entered = await promptAction({
        title: "Insert Pages as Layer",
        label: "Layer name",
        initial: defaultLayer,
        confirmLabel: "Insert",
      });
      if (entered === null) return;
      const layerName = entered.trim() || defaultLayer;
      const startPage = Math.max(0, useDocumentsStore.getState().getActive()?.currentPage ?? 0);
      const { insertLayeredPages } = await import("../engine/pages/layeredInsert");
      const res = await insertLayeredPages(rt.pdfBytes.slice(0), raw.slice(0), { layerName, startPage });
      const next = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
      await replaceDocumentBytes(docId, next);
      setNotice(`Overlaid ${res.overlaidPages} page${res.overlaidPages === 1 ? "" : "s"} onto layer “${res.layerName}”.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError, setNotice]);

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
    async (pages: ScanPage[], target: ScanTarget, encode?: ScanEncoder) => {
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
          const { describeSizing, scanToPdf } = await import("../engine/scan/scanToPdf");
          const { bytes, pages: sizings } = await scanToPdf(pages, encode);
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

        const { describeSizing, scanToPdf } = await import("../engine/scan/scanToPdf");
        const { bytes, pages: sizings } = await scanToPdf(pages, encode);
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
      if (!was.some((m) => m.type === "area") && !now.some((m) => m.type === "area")) return;
      void Promise.all([
        import("../engine/measure/cutoutDisabled"),
        import("../engine/measure/cutouts"),
      ]).then(([{ cutoutDisabledBy }, { CUTOUT_PROBLEM_TEXT }]) => {
        const hit = cutoutDisabledBy(was, now);
        if (hit) setError(CUTOUT_PROBLEM_TEXT[hit.problem]);
      });
    });
  }, [activeDocIdReactive]);

  useEffect(
    () =>
      bus.on("cutout:picked", ({ docId, markupId, ring, ellipse }) => {
        const scene = sceneOf(useSceneStore.getState(), docId);
        const before = scene.markups.find((m) => m.id === markupId);
        if (!before || before.type !== "area") return;
        void import("../engine/measure/cutouts").then(({ CUTOUT_PROBLEM_TEXT, cutoutProblem, ellipseRing }) => {
          const candidate = ring ?? ellipseRing(ellipse!.cx, ellipse!.cy, ellipse!.rx, ellipse!.ry);
          const problem = cutoutProblem(before.points, candidate, before.cutouts ?? []);
          if (problem) {
            setError(CUTOUT_PROBLEM_TEXT[problem]);
            return;
          }
          const after = { ...before, cutouts: [...(before.cutouts ?? []), candidate] };
          history.execute(new ModifyMarkupsCommand(docId, [before], [after]));
          useSceneStore.getState().setActiveTool("select");
        });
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
        void import("../engine/pages/stitchDoc").then(({ nextMatchlineName }) => {
          useStitchStore.getState().addMatchline(docId, {
            id: crypto.randomUUID(),
            page,
            name: nextMatchlineName(doc),
            a,
            b,
          });
          useSceneStore.getState().setActiveTool("select");
        });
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
          const { areaFromFill, gapClosePixels, runDynamicFill, spaceFromFill } = await import(
            "../engine/measure/dynamicFillRun"
          );
          const gapClose = gapClosePixels(
            useSettingsStore.getState().settings.behavior.dynamicFillGapClose,
          );
          const res = await runDynamicFill(docId, page, point, { gapClose }).catch(() => null);
          if (!res || !res.polygon) {
            const { FILL_FAILURE_TEXT } = await import("../engine/measure/dynamicFill");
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
        void import("../engine/edit/eraseRun")
          .then(({ eraseRegions }) => eraseRegions(docId, [{ page, ...rect }]))
          .then((o) => setNotice(o.message))
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      }),
    [setError, setNotice],
  );

  // (Text editing & markups export/import live in ./shell/useTextEditAndMarkupsIo.ts.)

  const [cropDraft, setCropDraft] = useState<{
    docId: string;
    page: number;
    pageCount: number;
    crop: PageCrop;
    hasExisting: boolean;
    scopeAll: boolean;
    matchedLabel: string | null;
  } | null>(null);

  // The crop tool dragged a rectangle — stage an interactive confirmation bar.
  useEffect(
    () =>
      bus.on("pages:cropPicked", ({ docId, page, rect }) => {
        useSceneStore.getState().setActiveTool("select");
        setNotice(null);
        // The rect arrives in the CURRENT canonical space — which, on an
        // already-cropped page, is the cropped sheet. Re-base it onto the source
        // page's own space, since that is where a crop is stored (and where a
        // later rotation has to be able to turn it).
        const entry = usePageModelStore.getState().entryOf(docId, page);
        const shown = docRegistry.get(docId)?.pageSizes.get(page);
        const pageW = shown?.width ?? Number.MAX_SAFE_INTEGER;
        const pageH = shown?.height ?? Number.MAX_SAFE_INTEGER;
        const rawRect: PageCrop = { x0: rect.minX, y0: rect.minY, x1: rect.maxX, y1: rect.maxY };
        void import("../engine/pages/crop").then(({ inverseRotateCropRect, normalizeCrop }) => {
          const unrotated = entry?.rotate && shown
            ? inverseRotateCropRect(rawRect, pageW, pageH, entry.rotate)
            : rawRect;
          const base = entry?.crop ? { x: entry.crop.x0, y: entry.crop.y0 } : { x: 0, y: 0 };
          const limitW = entry?.crop ? entry.crop.x1 : pageW;
          const limitH = entry?.crop ? entry.crop.y1 : pageH;
          const crop = normalizeCrop(
            {
              x0: unrotated.x0 + base.x,
              y0: unrotated.y0 + base.y,
              x1: unrotated.x1 + base.x,
              y1: unrotated.y1 + base.y,
            },
            limitW,
            limitH,
          );
          if (!crop) {
            setError("That crop is too small — drag a larger area.");
            return;
          }
          const cw = crop.x1 - crop.x0;
          const ch = crop.y1 - crop.y0;
          const lo = Math.min(cw, ch);
          const hi = Math.max(cw, ch);
          const match = SHEET_SIZES.find((s) => Math.abs(s.width - lo) < 6 && Math.abs(s.height - hi) < 6);
          const docPages = useDocumentsStore.getState().documents.find((d) => d.id === docId)?.pageCount ?? 1;
          setCropDraft({
            docId,
            page,
            pageCount: docPages,
            crop,
            hasExisting: !!entry?.crop,
            scopeAll: false,
            matchedLabel: match ? match.name : null,
          });
        });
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

  useEffect(() => {
    return bus.on("pages:insertDroppedFiles", ({ docId, at, entries }) => {
      void insertDroppedIntoPages(docId, at, entries);
    });
  }, [insertDroppedIntoPages]);

  // Ctrl/Cmd+S saves the PDF; Ctrl/Cmd+Shift+S is Save As; Ctrl/Cmd+N is New PDF;
  // Clear the Crop Pages armed notice if the user cancels or switches tools.
  const activeToolNow = useSceneStore((s) => s.activeTool);
  useEffect(() => {
    if (activeToolNow !== "croppage" && useAppStore.getState().notice?.startsWith("Crop Pages:")) {
      setNotice(null);
    }
  }, [activeToolNow, setNotice]);

  // Global rebindable app & navigation shortcuts live cleanly in one place so user
  // overrides in Settings -> Shortcuts apply identically across the workspace.
  const openDocShortcutRef = useRef<() => void>(() => {});
  const togglePanelShortcutRef = useRef<(id: PanelId) => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || fileDialogShowing()) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isEditable && !e.ctrlKey && !e.metaKey && !e.altKey) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        e.key.toLowerCase() === "w" &&
        typeof document !== "undefined" &&
        !document.querySelector("[aria-modal='true']")
      ) {
        e.preventDefault();
        if (e.shiftKey) void closeAllDocsRef.current();
        else void closeActiveDocRef.current();
        return;
      }
      const cmdId = appCommandIdForEvent(e, useSettingsStore.getState().settings.shortcuts);
      if (!cmdId) return;
      e.preventDefault();
      switch (cmdId) {
        case "app:settings":
          setSettingsSection(null);
          setSettingsOpen(true);
          break;
        case "app:commandPalette":
          setCommandPaletteOpen((o) => !o);
          break;
        case "app:save":
          void saveDocument();
          break;
        case "app:saveAs":
          void saveDocumentAs();
          break;
        case "app:newPdf":
          setNewPdfOpen(true);
          break;
        case "app:open":
          openDocShortcutRef.current();
          break;
        case "app:print":
          if (useDocumentsStore.getState().getActive()) setPrintOpen(true);
          break;
        case "app:find":
          if (!dockApiRef.current?.getPanel("search")) togglePanelShortcutRef.current("search");
          bus.emit("search:focus", undefined);
          break;
        case "app:jumpToSheet":
          if (useDocumentsStore.getState().getActive()) setSheetJumpOpen((o) => !o);
          break;
        case "app:nextUnresolved":
        case "app:previousUnresolved": {
          const active = useDocumentsStore.getState().getActive();
          if (!active) break;
          const scene = useSceneStore.getState().scenes[active.id];
          if (!scene) break;
          const closedRe = /^(completed|accepted|cancelled|closed|resolved)$/i;
          const open = scene.markups
            .filter((m) => {
              const st = (m.status ?? "").trim();
              if (!st) return false;
              return !closedRe.test(st);
            })
            .sort((a, b) => a.page - b.page);
          if (open.length === 0) break;
          const curId = scene.selection[0];
          const curIdx = open.findIndex((m) => m.id === curId);
          const delta = cmdId === "app:nextUnresolved" ? 1 : -1;
          const nextIdx = curIdx < 0 ? (delta > 0 ? 0 : open.length - 1) : (curIdx + delta + open.length) % open.length;
          const target = open[nextIdx]!;
          useSceneStore.getState().setSelection(active.id, [target.id]);
          useDocumentsStore.getState().setCurrentPage(active.id, target.page);
          revealOnPage({
            docId: active.id,
            page: target.page,
            rect: markupBounds(target),
            mode: "center",
          });
          break;
        }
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
      opts: { path: string | null; amedPath: string | null; name: string; markupsRaw: string | null; preferRawMarkups?: boolean },
    ) => {
      void import("./PropertiesBar");
      void import("./panels/ViewportPanel");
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
      if (opts.preferRawMarkups && opts.markupsRaw) {
        try {
          payload = parseMarkupsPayload(JSON.parse(opts.markupsRaw));
        } catch {
          /* ignore corrupt markups */
        }
        try {
          const embedded = await renderer.getEmbeddedMarkups();
          const curMarkups = payload?.markups ?? [];
          payloadFromPdf = embedded ? JSON.stringify(embedded.markups) === JSON.stringify(curMarkups) : curMarkups.length === 0;
        } catch {
          payloadFromPdf = false;
        }
      } else {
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
      }
      const markups = payload?.markups ?? [];
      const layers: Layer[] = payload?.layers ?? [];
      const activeLayerId: string | null = payload?.activeLayerId ?? null;
      const calibration = payload?.calibration;

      // Open ADDS a document (multiple may be open at once); each becomes a
      // dockview tab. The new panel becomes active → drives activeDocId.
      const id = newId();
      const { rasterCachePages: rcPages, rasterCacheMb: rcMb, thumbnailCacheEntries: rcThumbs } =
        useSettingsStore.getState().settings.behavior;
      docRegistry.set(id, {
        renderer,
        pdfBytes,
        pages: new PageRasterCache([[0, page]], rcPages, rcMb * 1024 * 1024),
        pageSizes: new Map([[0, { width: page.width, height: page.height }]]),
        thumbnails: new ThumbnailCache(
          (logical, w) => {
            // Resolve the LOGICAL page → its source page + rotation (or a blank),
            // and the renderer that owns that source (self or an inserted external).
            const e = resolvePageEntry(id, logical);
            if (e?.blank) return makeBlankThumb(e.blank.width, e.blank.height, w);
            const rt = docRegistry.get(id);
            const r = (rt && e && sourceRendererFor(rt, e)) || renderer;
            return r.renderThumbnail(e?.sourceIndex ?? logical, w, e?.rotate ?? 0, e?.crop);
          },
          { maxEntries: rcThumbs },
        ),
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
      if (payload?.quantitySnapshots?.length)
        useQuantityAuditStore.getState().setDoc(id, payload.quantitySnapshots);
      const { readFlattenRecovery } = await import("../engine/flatten/flattenRecovery");
      const flatRec = await readFlattenRecovery(pdfBytes.slice(0)).catch(() => null);
      if (flatRec) {
        useFlattenStore.getState().setDoc(id, {
          bytes: null,
          markups: flatRec.markups,
          pageModel: null,
          count: flatRec.count,
        });
      }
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
      void import("../engine/links/importDocLinks")
        .then(({ importDocumentLinks }) => importDocumentLinks(id))
        .catch((e) => {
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
      if (payload?.stitch) {
        const { isEmptyStitch } = await import("../engine/pages/stitchDoc");
        if (!isEmptyStitch(payload.stitch)) useStitchStore.getState().setDoc(id, payload.stitch);
      }
      if (payload?.model3d)
        useModel3DStore.getState().setDoc(id, payload.model3d);
      // R5 vault — a third party's annotations must survive a save/reopen too.
      if (payload?.xfdfVault?.length)
        useXfdfVaultStore.getState().setDoc(id, payload.xfdfVault);

      const pageCount = renderer.pageCount();
      // Seed the logical page-order/rotation model as identity (physical order).
      // Page reorder/insert/delete/rotate mutate THIS, not the source PDF, until
      // export flattens it back (engine/state/pageModelStore.ts).
      usePageModelStore.getState().setModel(id, identityModel(pageCount));
      // Amalgative Draft plot PDFs embed per-sheet scales and sheet names in
      // Keywords (`amalgative:draft-meta=v1`). Apply them automatically unless
      // an .amed sidecar or saved payload already calibrated this document.
      if (!(calibration && hasCalibrationState(calibration))) {
        void import("../engine/interop/draftPdfMeta").then(async ({ readDraftPlotPdfMeta, draftSheetToCalibration }) => {
          const meta = await readDraftPlotPdfMeta(pdfBytes);
          if (!meta || !meta.sheets.length || !docRegistry.get(id)) return;
          const calStore = useCalibrationStore.getState();
          let firstCal: ReturnType<typeof draftSheetToCalibration> | null = null;
          let applied = 0;
          const currentModel = usePageModelStore.getState().modelOf(id);
          let nextModel = currentModel;
          let modelChanged = false;
          for (const sheet of meta.sheets) {
            const pageIdx = sheet.page >= 1 ? sheet.page - 1 : 0;
            if (pageIdx < 0 || pageIdx >= pageCount) continue;
            const cal = draftSheetToCalibration(sheet, meta.units);
            if (!firstCal) firstCal = cal;
            calStore.setPage(id, pageIdx, cal);
            applied++;
            if (sheet.name && nextModel[pageIdx] && !nextModel[pageIdx]!.label) {
              if (!modelChanged) {
                nextModel = currentModel.slice();
                modelChanged = true;
              }
              nextModel[pageIdx] = { ...nextModel[pageIdx]!, label: sheet.name };
            }
          }
          if (firstCal) calStore.setDefault(id, firstCal);
          if (modelChanged) usePageModelStore.getState().setModel(id, nextModel);
          if (applied > 0) {
            setNotice(`Applied Draft calibration (${applied} sheet${applied === 1 ? "" : "s"}).`);
          }
        });
      }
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
      // Only a real, reopenable path belongs in the Open Recent list (skipped in popouts).
      if (opts.path && !isPopout) {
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
    [isPopout],
  );

  // Open a document from a known filesystem path (File ▸ Open on desktop, Open
  // Recent, and the Folder panel's Recent list). Reads bytes + sidecar, then
  // delegates to finishOpen.
  const openPath = useCallback(async (path: string): Promise<string | null> => {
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

      return (await finishOpen(pdfBytes, { path, amedPath, name: fileNameOf(path), markupsRaw })) ?? null;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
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
  const importAmtcPath = useCallback(async (path: string) => {
    try {
      const bytes = await readFileBytes(path);
      const text = new TextDecoder("utf-8").decode(bytes);
      const fileName = path.split(/[\\/]/).pop() || "library.amtc";
      const [{ parseToolChestBundle }, { importToolSet }] = await Promise.all([
        import("../engine/toolbox/toolsetFormat"),
        import("../engine/toolbox/toolbox"),
      ]);
      const parsed = parseToolChestBundle(text, fileName, { preferredPanel: "toolbox" });
      if (parsed.fileRefusal) {
        setError(parsed.fileRefusal);
        return;
      }
      let added = 0;
      const sections: string[] = [];
      let openStamps = false;
      let openToolbox = false;
      for (const ts of parsed.toolSets) {
        const res = importToolSet(ts.name, ts.tools, ts.panel);
        if (res.added > 0) {
          added += res.added;
          sections.push(res.section);
          if (ts.panel === "stampCollection") openStamps = true;
          else openToolbox = true;
        }
      }
      if (added > 0) {
        if (openToolbox) bus.emit("panel:open", { id: "toolbox" });
        if (openStamps) bus.emit("panel:open", { id: "stamp-collection" });
        setNotice(`Imported ${added} tool${added === 1 ? "" : "s"} from ${fileName} into ${sections.join(", ")}.`);
      } else {
        setError(`No valid tools were found in ${fileName}.`);
      }
    } catch (e) {
      setError(`Could not open ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [setError, setNotice]);

  useEffect(() => {
    if (isPopout) return;
    let cancelled = false;
    const openAll = async (paths: readonly string[]) => {
      for (const p of paths) {
        if (cancelled) continue;
        const looksLikeHandoff = /^amalgative(-redline)?:\/\//i.test(p) || p.includes("/open/resource");
        if (looksLikeHandoff) {
          const { parseCollabHandoffUrl, setPendingCollabHandoff } = await import("../engine/interop/collabHandoff");
          const handoff = parseCollabHandoffUrl(p);
          if (handoff) {
            if (handoff.kind === "connect") {
              const normalized = handoff.server.trim().replace(/\/+$/, "");
              if (normalized) {
                useSettingsStore.getState().update((s) => ({
                  ...s,
                  collab: {
                    ...s.collab,
                    pairedServers: [...new Set([normalized, ...(s.collab.pairedServers ?? [])])],
                  },
                }));
                void import("../state/serverAuthStore").then(({ checkServerInfo }) => checkServerInfo(normalized));
                setNotice(`Paired Amalgative Server: ${normalized}`);
              }
              handoffRef.current = { ...handoff, server: normalized };
              setPendingCollabHandoff({ ...handoff, server: normalized });
              bus.emit("panel:open", { id: "collaboration" });
              bus.emit("collab:handoff", { ...handoff, server: normalized });
            } else if (handoff.kind === "sign") {
              if (handoff.server && handoff.code) setPendingCollabHandoff(handoff);
              bus.emit("sigreq:open", {
                reqId: handoff.reqId,
                signerEmail: handoff.signer,
                signerToken: handoff.token,
                server: handoff.server || undefined,
                code: handoff.code || undefined,
                fileId: handoff.fileId,
                recordJobId: handoff.recordJobId,
                recordWorkspace: handoff.recordWorkspace,
              });
            } else if (handoff.kind === "punch" && (!handoff.server || !handoff.code)) {
              bus.emit("panel:open", { id: "flags" });
              const active = useDocumentsStore.getState().activeDocId;
              if (active && handoff.page !== undefined) useDocumentsStore.getState().setCurrentPage(active, handoff.page);
              if (active && handoff.markupId) useSceneStore.getState().setSelection(active, [handoff.markupId]);
            } else {
              handoffRef.current = handoff;
              setPendingCollabHandoff(handoff);
              bus.emit("panel:open", { id: "collaboration" });
              bus.emit("collab:handoff", handoff);
            }
            continue;
          }
        }
        if (/\.amtc$/i.test(p)) {
          void importAmtcPath(p);
        } else {
          void openPath(p);
        }
      }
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
  }, [importAmtcPath, isPopout, openPath]);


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

  const {
    combineOpen,
    setCombineOpen,
    combineBusy,
    combineError,
    setCombineError,
    newFromTemplate,
    createNewPdf,
    generateSummary,
    flattenMarkups,
    unflattenMarkups,
    runCombine,
  } = useDocumentActions({
    openDocumentNames,
    openPath,
    openBytes,
    finishOpen,
    setError,
    setNotice,
    setLoading,
  });

  useEffect(() => {
    const onCombineKey = (e: KeyboardEvent) => {
      if (fileDialogShowing()) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        setCombineError(null);
        setCombineOpen(true);
      }
    };
    window.addEventListener("keydown", onCombineKey);
    return () => window.removeEventListener("keydown", onCombineKey);
  }, [setCombineError, setCombineOpen]);

  // Shared importer for workspace drag-and-drop and PWA file-handler launches.
  const handleOpenedFileEntries = useCallback(
    async (entries: { name: string; bytes: Uint8Array; path?: string }[]) => {
      if (!entries.length) return;
      const { classifyDropOrInputFile, createPdfFromInputs } = await import("../engine/export/createFromFiles");
      const { extractDraftDocument, extractSequenceDocument } = await import("../ipc/commands");
      const desktop = hasTauri();
      const convertible: { name: string; bytes: Uint8Array; preExtractedJson?: string }[] = [];
      for (const entry of entries) {
        if (/\.amproj$/i.test(entry.name)) {
          const { parseAmproj } = await import("../engine/interop/amproj");
          const { useProjectWorkspaceStore } = await import("../state/projectWorkspaceStore");
          const parsed = parseAmproj(new TextDecoder().decode(entry.bytes));
          if (parsed) {
            useProjectWorkspaceStore.getState().loadManifest(parsed, entry.path ?? null);
            bus.emit("panel:open", { id: "collaboration" });
            setNotice(`Opened project workspace "${parsed.name}" (${parsed.assets.length} linked assets).`);
          }
          continue;
        }
        if (/\.amqty$/i.test(entry.name)) {
          const [{ parseDraftQuantityLinks }, { quantitySnapshotFromAmqty }] = await Promise.all([
            import("../engine/interop/draftBimInterop"),
            import("../engine/measure/quantityAudit"),
          ]);
          const parsed = parseDraftQuantityLinks(entry.bytes);
          const activeId = useDocumentsStore.getState().activeDocId;
          if (parsed.links.length === 0) {
            setNotice(`No quantity links found in "${entry.name}".`);
          } else if (activeId) {
            const snap = quantitySnapshotFromAmqty(parsed);
            useQuantityAuditStore.getState().appendSnapshot(activeId, snap);
            useAppStore.getState().setNotice(
              `Loaded BIM .amqty baseline "${parsed.project.name || entry.name}" (${parsed.links.length} link${parsed.links.length === 1 ? "" : "s"}) for 2D variance comparison.`,
              "openMarkupsBom",
            );
          } else {
            setNotice(
              `Open a drawing first, then drop "${entry.name}" to compare ${parsed.links.length} BIM quantities against 2D takeoff.`,
            );
          }
          continue;
        }
        if (/\.zip$/i.test(entry.name)) {
          const { parseSubmittalPackageZip, formatSubmittalPackageForReview } = await import(
            "../engine/interop/submittalPackage"
          );
          try {
            const pkg = await parseSubmittalPackageZip(entry.bytes);
            let openedDocs = 0;
            const openPdf = async (pdfName: string, pdfBytes: Uint8Array): Promise<string | null> => {
              const buf = pdfBytes.buffer.slice(
                pdfBytes.byteOffset,
                pdfBytes.byteOffset + pdfBytes.byteLength,
              ) as ArrayBuffer;
              const id = await openBytes(uniqueDocumentName(pdfName, openDocumentNames()), buf);
              if (id) openedDocs++;
              return id;
            };
            const primaryPdf = pkg.sheetsPdf
              ? { name: `${pkg.manifest.projectName || "cd-set"}-sheets.pdf`, bytes: pkg.sheetsPdf }
              : pkg.bundledPdfs[0] ?? null;
            if (primaryPdf) {
              const openedId = await openPdf(primaryPdf.name, primaryPdf.bytes);
              if (openedId && pkg.sheets.length > 0) {
                const labels = pkg.sheets
                  .map((s, idx) => ({ page: idx, label: (s.number || s.name || "").trim() }))
                  .filter((l) => l.label.length > 0);
                if (labels.length > 0) {
                  void conductor.dispatch("page.setLabels", { docId: openedId, labels });
                }
              }
            }
            if (pkg.specManualPdf) {
              await openPdf(`${pkg.manifest.projectName || "cd-set"}-manual.pdf`, pkg.specManualPdf);
            }
            if (pkg.specBook) {
              const { useAiPanelStore } = await import("../state/aiPanelStore");
              const review = formatSubmittalPackageForReview(pkg);
              useAiPanelStore
                .getState()
                .setSpecInput(`${pkg.manifest.projectName || entry.name} (.amspec)`, review.text);
            }
            const kindLabel = pkg.packageKind === "cd-set" ? "Draft CD Set" : "Draft package";
            const schedCount = Object.keys(pkg.scheduleCounts).length;
            useAppStore.getState().setNotice(
              `Imported ${kindLabel} "${pkg.manifest.projectName || entry.name}" (${openedDocs} PDF${openedDocs === 1 ? "" : "s"}, ${pkg.sheets.length} sheet${pkg.sheets.length === 1 ? "" : "s"}${schedCount ? `, ${schedCount} schedules` : ""}${pkg.specBook ? `, .amspec loaded` : ""}).`,
              pkg.specBook ? "openAi" : null,
            );
            continue;
          } catch {
            // Not a Draft CD Set / submittal ZIP; ignore silently or fall through.
          }
        }
        const kind = classifyDropOrInputFile(entry.name);
        if (kind === "pdf" || kind === "amed") {
          if (entry.path) {
            await openPath(entry.path);
          } else {
            const buf = entry.bytes.buffer.slice(
              entry.bytes.byteOffset,
              entry.bytes.byteOffset + entry.bytes.byteLength,
            ) as ArrayBuffer;
            await openBytes(uniqueDocumentName(entry.name, openDocumentNames()), buf);
          }
        } else if (kind !== null) {
          let preExtractedJson: string | undefined;
          if (desktop && entry.path && kind === "draft") {
            preExtractedJson = await extractDraftDocument(entry.path);
          } else if (desktop && entry.path && entry.name.toLowerCase().endsWith(".amsq")) {
            preExtractedJson = await extractSequenceDocument(entry.path);
          }
          convertible.push({ name: entry.name, bytes: entry.bytes, preExtractedJson });
        }
      }
      if (convertible.length > 0) {
        const res = await createPdfFromInputs(convertible, {
          transcodeImageToPng: transcodeImageForDrop,
        });
        const outBuf = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
        await openBytes(uniqueDocumentName(res.suggestedName, openDocumentNames()), outBuf);
        setNotice(`Created ${res.pageCount}-page PDF from ${res.convertedCount} file${res.convertedCount === 1 ? "" : "s"}.`);
      }
    },
    [openPath, openBytes, openDocumentNames, setNotice, transcodeImageForDrop],
  );

  // PWA file-handler launches (window.launchQueue) & manifest ?action= shortcuts.
  useEffect(() => {
    if (hasTauri()) return;
    const shortcut = consumePwaShortcutAction();
    if (shortcut === "new-pdf") setNewPdfOpen(true);
    else if (shortcut === "combine") {
      setCombineError(null);
      setCombineOpen(true);
    } else if (shortcut === "create-from-files") {
      setCreateFromFilesOpen(true);
    }
    initPwaLaunchQueue(async (files) => {
      try {
        const entries: { name: string; bytes: Uint8Array }[] = [];
        for (const f of files) {
          entries.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
        }
        await handleOpenedFileEntries(entries);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    });
  }, [handleOpenedFileEntries, setCombineError, setCombineOpen, setError]);

  // File drag-and-drop (PDFs/.amed open directly; images/Markdown/text/HTML/CSV convert to PDF)
  useEffect(() => {
    const handleDroppedInputs = handleOpenedFileEntries;

    const pagesDropTargetAt = (pos: { x: number; y: number }): { docId: string; at: number } | null => {
      const docId = useDocumentsStore.getState().activeDocId;
      if (!docId || typeof document.elementFromPoint !== "function") return null;
      const dpr = window.devicePixelRatio || 1;
      const el = document.elementFromPoint(pos.x / dpr, pos.y / dpr)
        ?? document.elementFromPoint(pos.x, pos.y);
      const panel = el?.closest("[data-pages-drop]");
      if (!panel) return null;
      const cell = el?.closest("[data-page-index]");
      if (cell) {
        const idx = Number(cell.getAttribute("data-page-index"));
        if (Number.isFinite(idx)) {
          const r = cell.getBoundingClientRect();
          const cy = pos.y / dpr;
          const at = cy < r.top + r.height * 0.4 ? idx : idx + 1;
          return { docId, at };
        }
      }
      return { docId, at: usePageModelStore.getState().countOf(docId) };
    };

    if (hasTauri()) {
      let unlisten: (() => void) | null = null;
      let cancelled = false;
      void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
        if (cancelled) return;
        void getCurrentWindow()
          .onDragDropEvent((event) => {
          const p = event.payload;
          if (p.type === "over" || p.type === "enter") {
            const overPages = "position" in p && p.position ? pagesDropTargetAt(p.position) !== null : false;
            setFileDropActive(!overPages);
          } else if (p.type === "leave") {
            setFileDropActive(false);
          } else if (p.type === "drop") {
            setFileDropActive(false);
            void (async () => {
              try {
                const pagesTarget = "position" in p && p.position ? pagesDropTargetAt(p.position) : null;
                if (pagesTarget) {
                  const entries: { name: string; bytes: Uint8Array }[] = [];
                  for (const path of p.paths) {
                    const name = path.split(/[/\\]/).pop() ?? path;
                    const ab = await readFileBytes(path);
                    entries.push({ name, bytes: new Uint8Array(ab) });
                  }
                  if (entries.length > 0) {
                    await insertDroppedIntoPages(pagesTarget.docId, pagesTarget.at, entries);
                  }
                  return;
                }
                const { classifyDropOrInputFile } = await import("../engine/export/createFromFiles");
                const items: { name: string; bytes: Uint8Array; path?: string }[] = [];
                for (const path of p.paths) {
                  const name = path.split(/[/\\]/).pop() ?? path;
                  const kind = classifyDropOrInputFile(name);
                  if (kind === "pdf" || kind === "amed") {
                    await openPath(path);
                  } else if (kind !== null) {
                    const ab = await readFileBytes(path);
                    items.push({ name, bytes: new Uint8Array(ab) });
                  }
                }
                if (items.length) await handleDroppedInputs(items);
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            })();
          }
        })
        .then((fn) => {
          if (cancelled) fn();
          else unlisten = fn;
        });
      });
      return () => {
        cancelled = true;
        unlisten?.();
      };
    }

    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
    const isInsidePagesDrop = (e: DragEvent) =>
      e.target instanceof Element && e.target.closest("[data-pages-drop]") !== null;
    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (isInsidePagesDrop(e)) {
        setFileDropActive(false);
        return;
      }
      e.preventDefault();
      depth++;
      setFileDropActive(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (isInsidePagesDrop(e)) {
        setFileDropActive(false);
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setFileDropActive(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (isInsidePagesDrop(e)) {
        depth = 0;
        setFileDropActive(false);
        return;
      }
      e.preventDefault();
      depth = 0;
      setFileDropActive(false);
      const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
      if (!dropped.length) return;
      void (async () => {
        try {
          const items: { name: string; bytes: Uint8Array }[] = [];
          for (const f of dropped) {
            items.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
          }
          await handleDroppedInputs(items);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })();
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [handleOpenedFileEntries, openPath, openBytes, openDocumentNames, setError, setNotice, transcodeImageForDrop, insertDroppedIntoPages]);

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
        const { exportAnnotatedPdf, finishPageSubset } = await import("../engine/export/exportPdf");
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
        const { extractPages } = await import("../engine/export/pageOps");
        const out = await extractPages(baked, indices);
        /**
         * ⚠⚠ **Defect 31.** Building the subset is what drops the page-indexed
         * data: `extractPages` copies page CONTENT into a fresh document, so the
         * embedded payload, the `/Link` annotations and the page labels do not
         * come along — which is why the exporter above was never the place to fix
         * it. Remap onto the surviving pages, drop what dangles, and SAY SO
         * (the owner's ruling, the §1634 shape).
         */
        const { describeSubsetLosses, remapToPageSubset } = await import("../engine/pages/pageSubset");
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
  const [printOpen, setPrintOpen] = useState(false);
  // Which entry point opened Print — File ▸ Print is document-scoped, §1905's
  // Print Pages opens on the Pages panel's selection. One dialog, two defaults.
  const [printScope, setPrintScope] = useState<"document" | "selection">("document");
  /** §1194 — Print Set runs through the SAME dialog, from collated bytes. */
  const [printSetOpen, setPrintSetOpen] = useState(false);
  /** §450 — printing is disabled while a document is being saved. */
  const [savingNow, setSavingNow] = useState(false);
  const [headerOpen, setHeaderOpen] = useState(false);
  const [watermarkOpen, setWatermarkOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);

  /* ── Automate ▸ batch over MANY FILES (§364-390) live in ./shell/useBatchOperations.ts ─ */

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
        const { exportAnnotatedPdf } = await import("../engine/export/exportPdf");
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

  const openMacroRunner = batchOps.openMacroRunner;

  /**
   * Run `op` over ONE file, for the dialog's preview — the REAL runner, on the
   * real bytes (pinned in `App.tsx` by `batchPreview.test.ts`).
   */
  const previewBatchOp = useCallback(async (op: BatchOp, path: string) => {
    const bytes = new Uint8Array(await readPdfBytes(path));
    const name = path.split(/[\\/]/).pop() ?? path;
    const { runBatch } = await import("../engine/batch/batch");
    const r = await runBatch([{ name, bytes }], op);
    const failed = r.results[0]?.error;
    if (failed) throw new Error(failed);
    const after = r.files[0]?.bytes;
    if (!after) throw new Error("this operation produced no file to preview");
    return { before: bytes, after };
  }, []);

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
        const { exportAnnotatedPdf } = await import("../engine/export/exportPdf");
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
        const { splitByPageCount, splitByFileSize, splitByNamedGroups } = await import("../engine/export/pageOps");
        const resolvedLabels = await resolveExportLabels(active.id);
        if (mode === "sheet" || mode === "discipline") {
          const { buildSplitGroups } = await import("./SplitDocumentDialog");
          const labelArr = Array.from({ length: active.pageCount }, (_, i) => resolvedLabels?.[i] ?? "");
          const groups = buildSplitGroups(mode, active.pageCount, labelArr);
          const named = await splitByNamedGroups(baked, groups);
          if (named.length <= 1) {
            setError("Split produced a single file — add sheet labels or choose another split mode.");
            return;
          }
          const dir = await pickSaveDirectory();
          if (dir === null) return;
          for (const part of named) {
            const name = `${part.filename}.pdf`;
            await writeFileBytes(dir ? `${dir}/${name}` : name, part.bytes);
          }
          return;
        }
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

  // (Page numbering and label derivation live in ./shell/usePageLabelActions.ts.)

  // The REAL Open: native file dialog on desktop, browser file input in the web
  // preview (opens whichever real file the user chooses).
  const openDocument = useCallback(async () => {
    void import("./panels/ViewportPanel");
    void import("./PropertiesBar");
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

  openDocShortcutRef.current = () => { void openDocument(); };
  togglePanelShortcutRef.current = togglePanel;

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
            const stampedBytes = await timestampDocument({
              pdf: new Uint8Array(rt.pdfBytes.slice(0)),
              outputPath: e.outputPath,
              timestampUrl: e.timestampUrl,
            });
            setNotice(`Timestamped — written to ${e.outputPath.split(/[\\/]/).pop() ?? e.outputPath}`);
            let openedId: string | null = null;
            if (!hasTauri() && stampedBytes) {
              const name = fileNameOf(e.outputPath) || "timestamped.pdf";
              const ab = stampedBytes.buffer.slice(
                stampedBytes.byteOffset,
                stampedBytes.byteOffset + stampedBytes.byteLength,
              ) as ArrayBuffer;
              if (isHandlePath(e.outputPath)) {
                openedId =
                  (await finishOpen(ab, {
                    path: e.outputPath,
                    amedPath: null,
                    name,
                    markupsRaw: null,
                  })) ?? null;
              } else {
                openedId = await openBytes(name, ab);
              }
            } else if (hasTauri()) {
              openedId = await openPath(e.outputPath);
            }
            bus.emit("signatures:changed", { docId: openedId ?? docId });
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        })();
      }),
    [finishOpen, openBytes, openPath, setError, setNotice],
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
  // (OCR & scan-skew actions live in ./shell/useOcrActions.ts.)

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

  useEffect(() => bus.on("sigreq:open", (payload) => setSigReqOpen(payload ?? {})), []);
  useEffect(() => bus.on("submittal:open", (payload) => {
    setSubmittalMode(payload?.mode ?? "submittal");
    setSubmittalOpen(true);
  }), []);
  useEffect(() => bus.on("draft:revisionRoundTrip", (payload) => setDraftRevOpen(payload ?? {})), []);
  useEffect(() => bus.on("titleblockWizard:open", () => setTitleBlockWizardOpen(true)), []);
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
            const { readSignatureWidgets } = await import("../engine/sign/signatures");
            const alreadySigned = (await readSignatureWidgets(rt.pdfBytes.slice(0))).some((w) => w.signed);
            let out: Uint8Array;
            if (alreadySigned) {
              out = new Uint8Array(rt.pdfBytes.slice(0));
            } else {
              const { exportAnnotatedPdf } = await import("../engine/export/exportPdf");
              const baked = await exportOptionsFor(docId, rt, () => {});
              out = await exportAnnotatedPdf(rt.pdfBytes.slice(0), baked.markups, baked.options);
            }
            const signedBytes = await signDocument({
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
              `${e.certify ? "Certified" : "Signed"} — written to ${e.outputPath.split(/[\\/]/).pop() ?? e.outputPath}`,
            );
            if (e.sigReqContext?.reqId) {
              void (async () => {
                try {
                  const [{ sha256Hex }, { useSignatureRequestStore }, { nextEligibleSigners }, { postServerSignRequestEvent }, { tokenForServer }] = await Promise.all([
                    import("../ipc/huddleClient"),
                    import("../state/signatureRequestStore"),
                    import("../engine/sign/signatureRequest"),
                    import("../ipc/signRequestsClient"),
                    import("../state/serverAuthStore"),
                  ]);
                  const rawSigned = signedBytes ?? (hasTauri() ? new Uint8Array(await readFileBytes(e.outputPath)) : null);
                  const signedSha256 = rawSigned ? await sha256Hex(rawSigned) : undefined;
                  const store = useSignatureRequestStore.getState();
                  const env = store.envelopes.find((x) => x.id === e.sigReqContext!.reqId);
                  if (!env) return;
                  const signerId =
                    e.sigReqContext!.signerId ||
                    (e.sigReqContext!.signerEmail
                      ? env.signers.find((s) => s.email.toLowerCase() === e.sigReqContext!.signerEmail!.toLowerCase())?.id
                      : undefined) ||
                    nextEligibleSigners(env)[0]?.id;
                  if (!signerId) return;
                  const targetServer = env.server || e.sigReqContext!.server;
                  const manageKey = store.manageKeys[env.id];
                  const tok = store.signerTokens[env.id]?.[signerId] ?? store.inboundTokens[env.id];
                  const bearer = targetServer ? (tokenForServer(targetServer) ?? undefined) : undefined;
                  if (targetServer && (manageKey || tok || bearer)) {
                    const res = await postServerSignRequestEvent({
                      server: targetServer,
                      reqId: env.id,
                      signerId,
                      action: "signed",
                      ...(signedSha256 ? { signedSha256 } : {}),
                      ...(tok ? { token: tok } : {}),
                      ...(manageKey ? { manageKey } : {}),
                      ...(bearer ? { bearerToken: bearer } : {}),
                    });
                    if (res.ok) {
                      store.upsertEnvelope({
                        ...res.value.envelope,
                        ...(e.sigReqContext!.recordJobId ? { recordJobId: e.sigReqContext!.recordJobId } : {}),
                        ...(e.sigReqContext!.recordWorkspace ? { recordWorkspace: e.sigReqContext!.recordWorkspace } : {}),
                      });
                      return;
                    }
                  }
                  store.recordEvent(env.id, signerId, "signed", "Cryptographically signed in Redline", signedSha256);
                } catch {
                  /* best-effort envelope completion sync; PDF signature already succeeded */
                }
              })();
            }
            e.onDone?.(null);
            let openedId: string | null = null;
            if (e.openAfter !== false) {
              if (hasTauri()) {
                openedId = await openPath(e.outputPath);
              } else if (signedBytes) {
                const name = fileNameOf(e.outputPath) || "signed.pdf";
                const ab = signedBytes.buffer.slice(
                  signedBytes.byteOffset,
                  signedBytes.byteOffset + signedBytes.byteLength,
                ) as ArrayBuffer;
                if (isHandlePath(e.outputPath)) {
                  try {
                    openedId =
                      (await finishOpen(ab, {
                        path: e.outputPath,
                        amedPath: null,
                        name,
                        markupsRaw: null,
                      })) ?? null;
                  } catch (openErr) {
                    setError(openErr instanceof Error ? openErr.message : String(openErr));
                  }
                } else {
                  openedId = await openBytes(name, ab);
                }
              }
            }
            bus.emit("signatures:changed", { docId: openedId ?? docId });
          } catch (err) {
            // ⚠ SHOWN. "Wrong passphrase" is the one message the whole store
            // goes to trouble to distinguish, and swallowing it here throws
            // that away at the last step.
            const msg = err instanceof Error ? err.message : String(err);
            setError(msg);
            e.onDone?.(msg);
          }
        })();
      }),
    [finishOpen, openBytes, openPath, setError, setNotice],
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
        const existing = dockApiRef.current?.getPanel(id);
        if (!existing) togglePanel(id as PanelId);
        else existing.api.setActive();
      }),
    [togglePanel],
  );

  // Full Workspace Profiles dock bridge: captures open toggleable drawer panels
  // and drawer width without touching open document viewports, rails, or empty placeholder.
  useEffect(() => {
    return registerProfileDockBridge({
      capture: () => {
        const api = dockApiRef.current;
        if (!api) return { openPanels: [] };
        const openPanels: PanelId[] = [];
        const drawerWidths: Record<string, number> = {};
        const activePanels: Partial<Record<"left" | "right", string>> = {};
        let drawerWidth: number | undefined;
        for (const id of DRAWER_IDS) {
          const panel = api.getPanel(id);
          if (panel) {
            openPanels.push(id);
            if (typeof panel.api.width === "number" && panel.api.width > 0) {
              const w = Math.round(panel.api.width);
              drawerWidths[id] = w;
              if (drawerWidth === undefined) drawerWidth = w;
            }
            if (panel.api.isActive) {
              const edge = panel.id === "3d-model" || panel.id === "properties" || panel.id === "measurements" ? "right" : "left";
              activePanels[edge] = id;
            }
          }
        }
        return {
          openPanels,
          ...(drawerWidth !== undefined ? { drawerWidth } : {}),
          ...(Object.keys(drawerWidths).length > 0 ? { drawerWidths } : {}),
          ...(activePanels.left || activePanels.right ? { activePanels } : {}),
        };
      },
      apply: (dock) => {
        const api = dockApiRef.current;
        if (!api) return;
        const wanted = new Set<PanelId>(
          dock.openPanels.filter((id): id is PanelId => {
            if (!(id in TOGGLEABLE)) return false;
            const def = ACTIVITY_PANELS.find((p) => p.id === id);
            return !def || isPanelEnabled(def);
          }),
        );
        for (const id of DRAWER_IDS) {
          const existing = api.getPanel(id);
          if (existing && !wanted.has(id)) api.removePanel(existing);
        }
        const s = useSettingsStore.getState().settings;
        const uiScale = s.theme.scale ?? 1;
        const fallbackWidth =
          typeof dock.drawerWidth === "number" && Number.isFinite(dock.drawerWidth)
            ? Math.max(120, Math.min(720, Math.round(dock.drawerWidth)))
            : undefined;
        for (const id of wanted) {
          if (!api.getPanel(id)) addDrawerPanel(api, id, s.layout, uiScale);
          const perPanel = dock.drawerWidths?.[id];
          const w =
            typeof perPanel === "number" && Number.isFinite(perPanel)
              ? Math.max(120, Math.min(720, Math.round(perPanel)))
              : fallbackWidth;
          if (w !== undefined) api.getPanel(id)?.api.setSize({ width: w });
        }
        for (const edge of ["left", "right"] as const) {
          const activeId = dock.activePanels?.[edge];
          if (activeId && wanted.has(activeId as PanelId)) {
            api.getPanel(activeId)?.api.setActive();
          }
        }
      },
    });
  }, []);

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
    const homeDocs = new Set(home.panels.map(docIdOfPanel).filter((id): id is string => !!id));
    for (const v of ctx.views) {
      if (v.api.group === home) continue;
      const id = docIdOfPanel(v);
      if (id && homeDocs.has(id)) {
        ctx.api.removePanel(v);
      } else {
        v.api.moveTo({ group: home, position: "center" });
        if (id) homeDocs.add(id);
      }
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

  const buildPopoutPayload = useCallback(async (targetDocId?: string) => {
    const id = targetDocId ?? useDocumentsStore.getState().activeDocId;
    if (!id) return null;
    const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
    const rt = docRegistry.get(id);
    if (!doc || !rt) return null;
    const envelope = markupsEnvelope(id);
    if (doc.amedPath && isUnsaved(id, envelope)) {
      await flushSavable([{ id, name: doc.name, amedPath: doc.amedPath, envelope }]);
    }
    return {
      id,
      meta: {
        name: doc.name,
        path: doc.path,
        amedPath: doc.amedPath,
        currentPage: doc.currentPage,
        markupsRaw: envelope,
      },
      pdfBase64: bytesToBase64(new Uint8Array(rt.pdfBytes)),
    };
  }, []);

  const detachDocPanels = useCallback((docId: string) => {
    const api = dockApiRef.current;
    if (!api) return;
    for (const p of api.panels.filter((panel) => docIdOfPanel(panel) === docId)) {
      api.removePanel(p);
    }
  }, []);

  const openPopoutTransfer = useCallback(
    async (transfer: {
      meta: { path: string | null; amedPath: string | null; name: string; currentPage: number; markupsRaw: string | null };
      pdfBase64: string;
    }) => {
      try {
        setLoading(true);
        const bytes = base64ToBytes(transfer.pdfBase64);
        const ab = bytes.slice().buffer;
        const openedId = await finishOpen(ab, {
          path: transfer.meta.path,
          amedPath: transfer.meta.amedPath,
          name: transfer.meta.name,
          markupsRaw: transfer.meta.markupsRaw,
          preferRawMarkups: true,
        });
        if (openedId && transfer.meta.currentPage > 0) {
          useDocumentsStore.getState().setCurrentPage(openedId, transfer.meta.currentPage);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [finishOpen, setError, setLoading],
  );

  const popOutTab = useCallback(
    (targetDocId?: string) => {
      if (!hasTauri()) return;
      void (async () => {
        try {
          const payload = await buildPopoutPayload(targetDocId);
          if (!payload) return;
          await windowOpenPopout(payload.meta, payload.pdfBase64, loadPopoutBounds());
          detachDocPanels(payload.id);
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      })();
    },
    [buildPopoutPayload, detachDocPanels, setError],
  );

  const reattachTab = useCallback(
    (targetDocId?: string) => {
      if (!hasTauri() || !isPopout) return;
      void (async () => {
        try {
          const payload = await buildPopoutPayload(targetDocId);
          if (!payload) return;
          const b = await windowGetBounds().catch(() => null);
          if (b) savePopoutBounds(b);
          await windowReattachToMain(payload.meta, payload.pdfBase64);
          detachDocPanels(payload.id);
          if (useDocumentsStore.getState().documents.length === 0) {
            await windowClosePopout();
          }
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      })();
    },
    [buildPopoutPayload, detachDocPanels, isPopout, setError],
  );

  const focusMainWindow = useCallback(() => {
    if (!hasTauri()) return;
    void windowFocus("main").catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [setError]);

  useEffect(() => {
    if (!dockReady || !isPopout || !hasTauri() || popoutInitStartedRef.current) return;
    popoutInitStartedRef.current = true;
    void windowTakePopoutInit().then((transfer) => {
      if (transfer) return openPopoutTransfer(transfer);
    });
  }, [dockReady, isPopout, openPopoutTransfer]);

  useEffect(() => {
    if (isPopout || !hasTauri()) return;
    let cancelled = false;
    let un: (() => void) | undefined;
    void onPopoutReattach((token) => {
      if (cancelled) return;
      void windowTakeReattach(token).then((transfer) => {
        if (transfer && !cancelled) return openPopoutTransfer(transfer);
      });
    }).then((u) => {
      if (cancelled) u();
      else un = u;
    });
    return () => {
      cancelled = true;
      un?.();
    };
  }, [isPopout, openPopoutTransfer]);

  const openSampleDrawing = useCallback(async () => {
    try {
      const { SAMPLE_DRAWING_NAME, buildSampleDrawingPdf } = await import("../engine/documents/sampleDrawing");
      const bytes = await buildSampleDrawingPdf();
      await openBytes(uniqueDocumentName(SAMPLE_DRAWING_NAME, openDocumentNames()), bytes);
    } catch (e) {
      setError(`Could not generate sample drawing: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [openBytes, setError]);

  const closeActiveDoc = useCallback(async () => {
    const api = dockApiRef.current;
    const docId = useDocumentsStore.getState().activeDocId;
    if (!api || !docId) return;
    const panels = api.panels.filter((p) => docIdOfPanel(p) === docId);
    if (!panels.length) return;
    for (const p of panels) {
      if (!api.panels.includes(p)) continue;
      await closeViewPanel({ params: p.params, containerApi: api, api: p.api } as IDockviewPanelHeaderProps);
      if (api.panels.includes(p)) return;
    }
  }, []);

  const closeAllDocs = useCallback(async () => {
    const api = dockApiRef.current;
    if (!api) return;
    const panels = api.panels.filter((p) => !!docIdOfPanel(p));
    for (const p of panels) {
      if (!api.panels.includes(p)) continue;
      await closeViewPanel({ params: p.params, containerApi: api, api: p.api } as IDockviewPanelHeaderProps);
      if (api.panels.includes(p)) return;
    }
  }, []);

  const closeActiveDocRef = useRef(closeActiveDoc);
  closeActiveDocRef.current = closeActiveDoc;
  const closeAllDocsRef = useRef(closeAllDocs);
  closeAllDocsRef.current = closeAllDocs;

  const shell: ShellApi = useMemo(
    () => ({
      newPdf: () => setNewPdfOpen(true),
      closeActiveDoc: () => closeActiveDoc(),
      closeAllDocs: () => closeAllDocs(),
      openSampleDrawing: () => void openSampleDrawing(),
      createFromFiles: () => setCreateFromFilesOpen(true),
      cropPage: () => {
        useSceneStore.getState().setActiveTool("croppage");
        setNotice("Crop Pages: drag a rectangle on the sheet to crop (Esc to cancel).");
      },
      eraseContent: () => useSceneStore.getState().setActiveTool("eraseregion"),
      undoEraseContent: () => {
        const id = useDocumentsStore.getState().activeDocId;
        if (!id) return;
        void import("../engine/edit/eraseRun")
          .then(({ undoErase }) => undoErase(id))
          .then((what) => setNotice(what ? `Put back: ${what}` : "There is nothing to put back."))
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      },
      editText: () => useSceneStore.getState().setActiveTool("edittext"),
      editParagraph: () => useSceneStore.getState().setActiveTool("editparagraph"),
      editImages: () => useSceneStore.getState().setActiveTool("editimage"),
      insertPdfImage: () => {
        const doc = useDocumentsStore.getState().getActive();
        if (!doc) return;
        bus.emit("edit:insertImage", { docId: doc.id, page: doc.currentPage });
      },
      insertTextBlock: () => {
        const doc = useDocumentsStore.getState().getActive();
        if (!doc) return;
        setInsertTextOpen(true);
      },
      undoEditImage: () => {
        const doc = useDocumentsStore.getState().getActive();
        if (!doc) return;
        void import("../engine/edit/editImageRun")
          .then(({ undoImageEdit }) => undoImageEdit(doc.id, doc.currentPage))
          .then((what) => setNotice(what ? `Undid the image edit: ${what}` : "There is no image edit to undo."))
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      },
      editVectors: () => useSceneStore.getState().setActiveTool("editvectors"),
      undoEditVectors: () => {
        const doc = useDocumentsStore.getState().getActive();
        if (!doc) return;
        void import("../engine/edit/editVectorRun")
          .then(({ undoVectorEdit }) => undoVectorEdit(doc.id))
          .then((what) => setNotice(what ? `Undid the vector edit: ${what}` : "There is no vector edit to undo."))
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      },
      undoEditText: () => {
        const id = useDocumentsStore.getState().activeDocId;
        if (!id) return;
        void import("../engine/edit/editTextRun")
          .then(({ undoTextEdit }) => undoTextEdit(id))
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
      extractSchedules: () => setScheduleExtractorOpen(true),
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
            const [{ versionStoreFor }, { adviseCommitBefore }] = await Promise.all([
              import("../engine/version/amedStore"),
              import("../engine/version/cadence"),
            ]);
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
      scriptManager: () => setScriptManagerOpen(true),
      hotFolders: () => setHotFoldersOpen(true),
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
      compareDocuments: (prefill) => {
        setComparePrefill(prefill ?? null);
        setCompareOpen(true);
      },
      overlayPages: () => setOverlayOpen(true),
      legendOnExport: () => setLegendOpen(true),
      optimizeDocument: (mode) => setOptimize({ mode }),
      sanitizeDocument: () => setSanitizeOpen(true),
      preflightDocument: () => setPreflightOpen(true),
      accessibilityDocument: () => setA11yOpen(true),
      saveTaggedCopy: () => setTagCopyOpen(true),
      checkScanSkew: () => void checkScanSkew(),
      straightenScans: () => void straightenScans(),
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
      insertLayeredPages: () => void insertLayeredPagesIntoActive(),
      openRecent: async (path: string, page?: number, bounds?: { minX: number; minY: number; maxX: number; maxY: number }) => {
        const docs = useDocumentsStore.getState().documents;
        const existing = docs.find((d) => d.path === path || d.amedPath === path);
        const wasOpen = Boolean(existing);
        const docId = existing ? existing.id : await openPath(path);
        if (!docId) return null;
        if (wasOpen) useDocumentsStore.getState().setActiveDoc(docId);
        if (page != null && page >= 0) {
          useDocumentsStore.getState().setCurrentPage(docId, page);
          if (bounds) {
            if (wasOpen) {
              revealOnPage({ docId, page, rect: bounds, mode: "center" });
            } else {
              setTimeout(() => revealOnPage({ docId, page, rect: bounds, mode: "center" }), 90);
            }
          }
        }
        return docId;
      },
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
      openQuantityLink: () => setQuantityLinkOpen(true),
      collectFormData: () => setCollectFormDataOpen(true),
      importMarkups: () => void importMarkups(),
      openSettings: (section) => {
        setSettingsSection(section && typeof section.group === "string" ? section : null);
        setSettingsOpen(true);
      },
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
      isPopoutWindow: isPopout,
      popOutTab,
      reattachTab,
      focusMainWindow,
    }),
    [openDocument, openPath, saveDocument, saveDocumentAs, exportMarkups, importMarkups, togglePanel, toggleTools, toggleActivityBar, applyLayout, newView, splitView, toggleSplit, switchView, balanceSplits, unsplit, isPopout, popOutTab, reattachTab, focusMainWindow],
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
    if (handoffRef.current || (typeof window !== "undefined" && window.location.search.length > 1)) {
      void import("../engine/interop/collabHandoff").then(({ consumeCollabHandoffFromWindow, setPendingCollabHandoff }) => {
        const handoff = handoffRef.current ?? consumeCollabHandoffFromWindow();
        if (!handoff) return;
        if (handoff.kind === "connect") {
          const normalized = handoff.server.trim().replace(/\/+$/, "");
          if (normalized) {
            useSettingsStore.getState().update((s) => ({
              ...s,
              collab: {
                ...s.collab,
                pairedServers: [...new Set([normalized, ...(s.collab.pairedServers ?? [])])],
              },
            }));
            void import("../state/serverAuthStore").then(({ checkServerInfo }) => checkServerInfo(normalized));
          }
          const nextHandoff = { ...handoff, server: normalized };
          handoffRef.current = nextHandoff;
          setPendingCollabHandoff(nextHandoff);
          if (!api.getPanel("collaboration")) togglePanel("collaboration");
          else api.getPanel("collaboration")!.api.setActive();
          bus.emit("collab:handoff", nextHandoff);
        } else if (handoff.kind === "sign") {
          if (handoff.server && handoff.code) setPendingCollabHandoff(handoff);
          bus.emit("sigreq:open", {
            reqId: handoff.reqId,
            signerEmail: handoff.signer,
            signerToken: handoff.token,
            server: handoff.server || undefined,
            code: handoff.code || undefined,
            fileId: handoff.fileId,
            recordJobId: handoff.recordJobId,
            recordWorkspace: handoff.recordWorkspace,
          });
        } else if (handoff.kind === "punch" && (!handoff.server || !handoff.code)) {
          if (!api.getPanel("flags")) togglePanel("flags");
          else api.getPanel("flags")!.api.setActive();
          const active = useDocumentsStore.getState().activeDocId;
          if (active && handoff.page !== undefined) useDocumentsStore.getState().setCurrentPage(active, handoff.page);
          if (active && handoff.markupId) useSceneStore.getState().setSelection(active, [handoff.markupId]);
        } else {
          handoffRef.current = handoff;
          setPendingCollabHandoff(handoff);
          if (!api.getPanel("collaboration")) togglePanel("collaboration");
          else api.getPanel("collaboration")!.api.setActive();
          bus.emit("collab:handoff", handoff);
        }
      });
    }

    // dockview's active viewport panel is the single source of truth for the
    // active document — but activating a chrome panel (tools) must not clear it.
    api.onDidActivePanelChange((event) => {
      const p = event.panel;
      if (p && !isViewPanel(p)) return;
      useDocumentsStore.getState().setActiveDoc(docIdOfPanel(p ?? undefined));
      useDocumentsStore.getState().setActivePane(p?.id ?? null);
    });
    // Closing the LAST viewport pane of a document closes that document — tear
    // down its scene + runtime. Other panes of the same doc keep it alive.
    // Skipped during a programmatic layout rebuild (panes are re-added).
    api.onDidRemovePanel((panel) => {
      if (rebuildingRef.current) return;
      if (isViewPanel(panel) && useDocumentsStore.getState().activePaneId === panel.id) {
        const nextPane = (api.activePanel && isViewPanel(api.activePanel) ? api.activePanel : null) ?? api.panels.find(isViewPanel);
        useDocumentsStore.getState().setActivePane(nextPane?.id ?? null);
      }
      const docId = docIdOfPanel(panel);
      if (!docId) return;
      const stillOpen = api.panels.some((p) => docIdOfPanel(p) === docId);
      if (stillOpen) return;
      docRegistry.get(docId)?.thumbnails.dispose();
      docRegistry.get(docId)?.pages.clear();
      docRegistry.get(docId)?.sources?.forEach((s) => s.renderer.destroy());
      docRegistry.delete(docId);
      useSceneStore.getState().destroyScene(docId);
      useCalibrationStore.getState().clearDoc(docId);
      useFlagsStore.getState().clearDoc(docId);
      useLinksStore.getState().clearDoc(docId);
      useSpacesStore.getState().clearDoc(docId);
      useModel3DStore.getState().clearDoc(docId);
      useXfdfVaultStore.getState().clearDoc(docId);
      usePageModelStore.getState().clearDoc(docId);
      useFlattenStore.getState().clearDoc(docId);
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
        useDocumentsStore.getState().setActivePane(null);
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
    setDockReady(true);
  }, [tryOpenStartupPanel, togglePanel]);

  return (
    <ShellContext.Provider value={shell}>
      <div className="app">
        <MenuBar />
        {(quickSettingsEdge === "top" || showFormContextTop) && (
          <Suspense fallback={null}>
            <PropertiesBar />
          </Suspense>
        )}
        <Suspense fallback={null}>
          <SignatureBanner />
        </Suspense>

        <div className="stage-row">
          {quickSettingsEdge === "left" && (
            <Suspense fallback={null}>
              <PropertiesBar />
            </Suspense>
          )}
          {fieldMode && fieldDockPos === "left" && (
            <Suspense fallback={null}>
              <FieldQuickBar onNotice={setNotice} onError={setError} />
            </Suspense>
          )}
          <main className="stage" aria-label="Document workspace">
            <DockviewReact
              className="dockroot"
              theme={themeAbyss}
              components={DOCK_COMPONENTS}
              tabComponents={DOCK_TABS}
              watermarkComponent={Watermark}
              onReady={onDockReady}
            />
          </main>
          {fieldMode && fieldDockPos === "right" && (
            <Suspense fallback={null}>
              <FieldQuickBar onNotice={setNotice} onError={setError} />
            </Suspense>
          )}
          {quickSettingsEdge === "right" && (
            <Suspense fallback={null}>
              <PropertiesBar />
            </Suspense>
          )}
        </div>

        {quickSettingsEdge === "bottom" && (
          <Suspense fallback={null}>
            <PropertiesBar />
          </Suspense>
        )}
        {!markupsCollapsed && (
          <Suspense fallback={null}>
            <BottomSheet />
          </Suspense>
        )}
        {fieldMode && fieldDockPos === "bottom" && (
          <Suspense fallback={null}>
            <FieldQuickBar onNotice={setNotice} onError={setError} />
          </Suspense>
        )}
        {readAloudOpen && (
          <Suspense fallback={null}>
            <ReadAloudBar />
          </Suspense>
        )}
        <StatusBar />
        {fileDropActive && (
          <div className="drop-overlay" aria-hidden="true">
            <div className="drop-overlay-card">Drop PDF or images / text / CSV to open as PDF</div>
          </div>
        )}

        <Suspense fallback={null}>
          {settingsOpen && (
            <SettingsPanel
              open
              initialSection={settingsSection}
              onClose={() => {
                setSettingsOpen(false);
                setSettingsSection(null);
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {commandPaletteOpen && (
            <CommandPaletteDialog open onClose={() => setCommandPaletteOpen(false)} />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {updatePanelOpen && (
            <UpdatePanel onClose={() => setUpdatePanelOpen(false)} prepareToRestart={prepareToRestartForUpdate} />
          )}
        </Suspense>
        {/* §H6b. ⚠ Lazy-loaded; opened via `docusignOpen` request. */}
        <Suspense fallback={null}>
          {docusignOpen && (
            <DocusignSendDialog
              open
              pdf={docusignPdf}
              fileName={docusignName}
              onClose={() => setDocusignOpen(false)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {titleBlockWizardOpen && (
            <TitleBlockWizardDialog
              open
              docId={useDocumentsStore.getState().getActive()?.id ?? null}
              pageCount={useDocumentsStore.getState().getActive()?.pageCount ?? 0}
              onDone={(msg) => setNotice(msg)}
              onError={(msg) => setError(msg)}
              onClose={() => setTitleBlockWizardOpen(false)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {submittalOpen && (
            <SubmittalBuilderDialog
              open
              initialMode={submittalMode}
              onDone={(msg) => setNotice(msg)}
              onError={(msg) => setError(msg)}
              onClose={() => setSubmittalOpen(false)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {draftRevOpen !== null && (
            <DraftRevisionDialog
              open
              initialBytes={draftRevOpen.bytes ?? null}
              initialName={draftRevOpen.name ?? null}
              onDone={(msg) => setNotice(msg)}
              onClose={() => setDraftRevOpen(null)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sigReqOpen !== null && (
            <SignatureRequestDialog
              open
              pdfBytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                const buf = a ? docRegistry.get(a.id)?.pdfBytes : null;
                return buf ? new Uint8Array(buf) : null;
              })()}
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document.pdf"}
              initialReqId={sigReqOpen.reqId}
              initialSignerEmail={sigReqOpen.signerEmail}
              initialSignerToken={sigReqOpen.signerToken}
              initialServer={sigReqOpen.server}
              initialCode={sigReqOpen.code}
              initialFileId={sigReqOpen.fileId}
              initialRecordJobId={sigReqOpen.recordJobId}
              initialRecordWorkspace={sigReqOpen.recordWorkspace}
              onDone={(m) => setNotice(m)}
              onError={(m) => setError(m)}
              onClose={() => setSigReqOpen(null)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {signReq !== null && (
            <SignDocumentDialog
              open
              request={signReq}
              onClose={() => setSignReq(null)}
            />
          )}
          {manageIdsOpen && (
            <ManageDigitalIdsDialog
              open
              onClose={() => setManageIdsOpen(false)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {newPdfOpen && (
            <NewPdfDialog
              open
              onClose={() => setNewPdfOpen(false)}
              onCreate={(opts) => void createNewPdf(opts)}
            />
          )}
          {createFromFilesOpen && (
            <CreateFromFilesDialog
              open
              onClose={() => setCreateFromFilesOpen(false)}
              onCreated={async (name, buf) => {
                await openBytes(uniqueDocumentName(name, openDocumentNames()), buf);
              }}
              onError={(m) => setError(m)}
            />
          )}
          {exportReq !== null && (
            <ExportFormatDialog
              open
              docId={activeDocIdReactive}
              docName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              pageCount={activePageCount}
              initialFormat={exportReq.format}
              initialRange={exportReq.range}
              onClose={() => setExportReq(null)}
              onDone={(m) => { setError(null); setNotice(m); }}
              onError={(m) => setError(m)}
            />
          )}
          {quantityLinkOpen && (
            <QuantityLinkDialog
              open
              onClose={() => setQuantityLinkOpen(false)}
              onDone={(m) => { setError(null); setNotice(m); }}
              onError={(m) => setError(m)}
            />
          )}
          {sendSequenceReq && (
            <SendToSequenceDialog
              open
              initial={sendSequenceReq}
              onClose={() => setSendSequenceReq(null)}
              onDone={(m) => { setError(null); setNotice(m); }}
              onError={(m) => setError(m)}
            />
          )}
          {collectFormDataOpen && (
            <FormResponseExportDialog
              open
              onClose={() => setCollectFormDataOpen(false)}
              onDone={(m) => { setError(null); setNotice(m); }}
              onError={(m) => setError(m)}
            />
          )}
        </Suspense>
        {/**
          * §356/§358 Check Spelling. ⚠ Markup text only in this slice — the
          * menu label says so; correcting a FORM FIELD rewrites the document's
          * bytes through `setFieldValues`, which has to batch rather than fire
          * per word inside a walker.
          */}
        <Suspense fallback={null}>
          {spellOpen && (
            <SpellCheckDialog
              open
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
            const fields = await import("../engine/forms/formScan")
              .then(({ scanFormFields }) => scanFormFields(id, pages))
              .catch((e) => {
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
              const { setFieldValues } = await import("../engine/forms/formValues");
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
          )}
          {pageSetupOpen && (
            <PageSetupDialog
              open
              docId={activeDocIdReactive}
              pageCount={activePageCount}
              currentPage={activeCurrentPage}
              onClose={() => setPageSetupOpen(false)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {scanOpen && (
            <ScanDialog
              open
              pageCount={activePageCount}
              currentPage={activeCurrentPage}
              onClose={() => setScanOpen(false)}
              onInsert={(pages, target, encode) => void insertScans(pages, target, encode)}
            />
          )}
          {ocrReq !== null && (
            <OcrDialog
              open
              pageCount={activePageCount}
              sheets={ocrReq.sheets}
              engineAvailable={ocrReq.engine.available}
              engineReason={ocrReq.engine.reason}
              languages={ocrReq.engine.languages}
              engineVersion={ocrReq.engine.version}
              textChars={ocrReq.textChars}
              onClose={() => setOcrReq(null)}
              onRun={(o) => void runOcrJob(o)}
              onPreview={previewOcrPage}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {extractOpen && (
            <ExtractPagesDialog
              open
              pageCount={activePageCount}
              currentPage={activeCurrentPage}
              initialRange={
                activeDocIdReactive
                  ? (() => {
                      const sel = selectedIndices(
                        usePageSelectionStore.getState().of(activeDocIdReactive),
                        usePageModelStore.getState().modelOf(activeDocIdReactive),
                      );
                      return sel.length > 0 ? sel.map((i) => i + 1).join(",") : undefined;
                    })()
                  : undefined
              }
              onClose={() => setExtractOpen(false)}
              onExtract={(indices, del) => void extractDocPages(indices, del)}
            />
          )}
          {replaceOpen && (
            <ReplacePagesDialog
              open
              pageCount={activePageCount}
              currentPage={activeCurrentPage}
              sourcePageCount={replaceSrc?.pageCount ?? 0}
              sourceName={replaceSrc?.name ?? null}
              onPickFile={() => void pickReplacementSource()}
              onClose={() => setReplaceOpen(false)}
              onApply={(o) => void replaceDocPages(o.targets, o.sourcePages)}
            />
          )}
          {splitOpen && (
            <SplitDocumentDialog
              open
              pageCount={activePageCount}
              pageLabels={(() => {
                const a = useDocumentsStore.getState().getActive();
                const rt = a ? docRegistry.get(a.id) : undefined;
                if (!a || !rt) return undefined;
                return Array.from({ length: a.pageCount }, (_, i) => rt.pageLabels?.[i] ?? "");
              })()}
              onClose={() => setSplitOpen(false)}
              onSplit={(mode, value) => void splitDoc(mode, value)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {preflightOpen && (
            <PreflightDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              // ⚠ The runtime's own bytes — the file as opened, not a re-export.
              // Preflighting our own export would report on a document the user has
              // not got, which is the whole point of checking one.
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onApplyFixup={(nextBytes, message) => {
                const id = useDocumentsStore.getState().activeDocId;
                if (!id) return;
                const buf = nextBytes.buffer.slice(nextBytes.byteOffset, nextBytes.byteOffset + nextBytes.byteLength) as ArrayBuffer;
                void replaceDocumentBytes(id, buf)
                  .then(() => setNotice(message))
                  .catch((e) => setError(e instanceof Error ? e.message : String(e)));
              }}
              onOpenPdfA={() => {
                setPreflightOpen(false);
                setPdfaOpen(true);
              }}
              onOpenA11y={() => {
                setPreflightOpen(false);
                setA11yOpen(true);
              }}
              onClose={() => setPreflightOpen(false)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {editPara && (
            <EditParagraphDialog
              selection={editPara.selection}
              shown={editPara.shown}
              ragged={editPara.ragged}
              error={editPara.error}
              missing={editPara.missing}
              suggestions={editPara.suggestions}
              busy={editPara.busy}
              measure={measureParagraph}
              onClose={() => setEditPara(null)}
              onApply={(text, style) => {
                const state = editPara;
                setEditPara({ ...state, busy: true, error: null });
                void import("../engine/edit/editParagraphRun")
                  .then(({ applyParagraphEdit }) => applyParagraphEdit(state.selection, state.shown, text, style))
                  .then(async (r) => {
                    if (r.ok) {
                      setEditPara(null);
                      setNotice(r.message);
                    } else if (r.missing) {
                      const { suggestParagraphFamilies } = await import("../engine/edit/editParagraphRun");
                      const suggestions = await suggestParagraphFamilies(state.selection);
                      setEditPara({ ...state, busy: false, error: r.message, missing: r.missing, suggestions });
                    } else setEditPara({ ...state, busy: false, error: r.message });
                  })
                  .catch((e) => setEditPara({ ...state, busy: false, error: e instanceof Error ? e.message : String(e) }));
              }}
              onApplyInFont={(text, family, style) => {
                const state = editPara;
                setEditPara({ ...state, busy: true });
                void import("../engine/edit/editParagraphRun")
                  .then(({ applyParagraphEditInFont }) => applyParagraphEditInFont(state.selection, state.shown, text, family, style))
                  .then((r) => {
                    if (r.ok) {
                      setEditPara(null);
                      setNotice(r.message);
                    } else setEditPara({ ...state, busy: false, error: r.message });
                  })
                  .catch((e) => setEditPara({ ...state, busy: false, error: e instanceof Error ? e.message : String(e) }));
              }}
            />
          )}
          {editText && (
            <EditTextDialog
              run={editText.run}
              error={editText.error}
              missing={editText.missing}
              suggestions={editText.suggestions}
              busy={editText.busy}
              onClose={() => setEditText(null)}
              onApply={(text, style) => {
                const state = editText;
                setEditText({ ...state, busy: true, error: null });
                void import("../engine/edit/editTextRun")
                  .then(({ applyTextEdit }) => applyTextEdit(state.docId, state.run, text, style))
                  .then(async (r) => {
                    if (r.ok) {
                      setEditText(null);
                      setNotice(r.message);
                    } else if (r.missing) {
                      // §45.1.3 — the font lacks characters: offer another, best match first.
                      const { suggestFamilies } = await import("../engine/edit/editTextRun");
                      const suggestions = await suggestFamilies(state.run);
                      setEditText({ ...state, busy: false, error: r.message, missing: r.missing, suggestions });
                    } else setEditText({ ...state, busy: false, error: r.message });
                  })
                  .catch((e) => setEditText({ ...state, busy: false, error: e instanceof Error ? e.message : String(e) }));
              }}
              onApplyInFont={(text, family, style) => {
                const state = editText;
                setEditText({ ...state, busy: true });
                void import("../engine/edit/editTextRun")
                  .then(({ applyTextEditInFont }) => applyTextEditInFont(state.docId, state.run, text, family, style))
                  .then((r) => {
                    if (r.ok) {
                      setEditText(null);
                      setNotice(r.message);
                    } else setEditText({ ...state, busy: false, error: r.message });
                  })
                  .catch((e) => setEditText({ ...state, busy: false, error: e instanceof Error ? e.message : String(e) }));
              }}
            />
          )}
          {insertTextOpen && (
            <InsertTextBlockDialog
              open={insertTextOpen}
              pageNumber={(useDocumentsStore.getState().getActive()?.currentPage ?? 0) + 1}
              defaultX={insertTextPos?.xPt ?? 72}
              defaultY={insertTextPos?.yPt ?? 700}
              onPickOnSheet={() => {
                setInsertTextOpen(false);
                useSceneStore.getState().setActiveTool("inserttext");
                setNotice("Click anywhere on the sheet to place the text block (Esc to cancel).");
              }}
              onCancel={() => {
                setInsertTextOpen(false);
                setInsertTextPos(null);
              }}
              onInsert={async (params) => {
                const doc = useDocumentsStore.getState().getActive();
                if (!doc) return;
                const rt = docRegistry.get(doc.id);
                if (!rt) return;
                try {
                  const prevBuf = rt.pdfBytes.slice(0);
                  const { insertTextBlockIntoPage } = await import("../engine/edit/insertTextBlock");
                  const next = await insertTextBlockIntoPage(new Uint8Array(rt.pdfBytes.slice(0)), {
                    page: doc.currentPage,
                    xPt: params.xPt,
                    yPt: params.yPt,
                    text: params.text,
                    fontSize: params.fontSize,
                    colorHex: params.colorHex,
                    fontFamily: params.fontFamily,
                  });
                  useEditTextStore.getState().setDoc(doc.id, {
                    bytes: prevBuf,
                    what: `insert “${params.text.trim().slice(0, 24)}”`,
                  });
                  await replaceDocumentBytes(
                    doc.id,
                    next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer,
                  );
                  setNotice("Inserted text block onto the PDF page.");
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                }
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {pdfaOpen && (
            <PdfaDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              // ⚠ The document AS SAVE WRITES IT — markups, stitching, legend, the computer's
              // fonts — through the one options list every save path shares. Converting the
              // runtime's original bytes would archive a drawing without its markups.
              bake={async () => {
                const active = useDocumentsStore.getState().getActive();
                const rt = active ? docRegistry.get(active.id) : undefined;
                if (!active || !rt) throw new Error("No document is open.");
                const { exportAnnotatedPdf } = await import("../engine/export/exportPdf");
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
          )}
          {a11yOpen && (
            <AccessibilityDialog
              open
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
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {legendEdit && (
            <LegendMarkupDialog
              legend={(() => {
                const m = sceneOf(useSceneStore.getState(), legendEdit.docId).markups.find((x) => x.id === legendEdit.id);
                return m && m.type === "legend" ? m : null;
              })()}
              // ⚠ One undoable edit, the same command the properties bar uses.
              onApply={(next) => {
                const before = sceneOf(useSceneStore.getState(), legendEdit.docId).markups.find((x) => x.id === legendEdit.id);
                if (before) history.execute(new ModifyMarkupsCommand(legendEdit.docId, [before], [next]));
                setLegendEdit(null);
              }}
              onClose={() => setLegendEdit(null)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {tagCopyOpen && (
            <TaggedCopyDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              // ⚠ The document AS SAVE WRITES IT, for PdfaDialog's reason: tagging the runtime's
              // original bytes would describe a drawing without its markups — and the markups
              // are half of what the tags are for.
              bake={async () => {
                const active = useDocumentsStore.getState().getActive();
                const rt = active ? docRegistry.get(active.id) : undefined;
                if (!active || !rt) throw new Error("No document is open.");
                const { exportAnnotatedPdf } = await import("../engine/export/exportPdf");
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
              titleBlockRect={titleBlockRect}
              onPickTitleBlock={() => {
                setTagCopyOpen(false);
                useSceneStore.getState().setActiveTool("titleblockregion");
                setNotice("Drag a rectangle around the title block on any sheet.");
              }}
              onClearTitleBlock={() => setTitleBlockRect(null)}
              readTitleBlockTexts={async (rect, limit) => {
                const active = useDocumentsStore.getState().getActive();
                const rt = active ? docRegistry.get(active.id) : undefined;
                if (!active || !rt) return [];
                const box = {
                  x: rect.minX,
                  y: rect.minY,
                  width: rect.maxX - rect.minX,
                  height: rect.maxY - rect.minY,
                };
                const cap = limit && limit > 0 ? Math.min(active.pageCount, limit) : active.pageCount;
                const out: string[] = [];
                for (let i = 0; i < cap; i++) {
                  out.push(await rt.renderer.getPageTextInRegion(i, box));
                }
                return out;
              }}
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
          )}
        </Suspense>
        <Suspense fallback={null}>
          {scheduleExtractorOpen && (
            <ScheduleExtractorDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              activePage={useDocumentsStore.getState().getActive()?.currentPage ?? 0}
              pageCount={useDocumentsStore.getState().getActive()?.pageCount ?? 0}
              region={scheduleRegion}
              onPickRegion={() => {
                setScheduleExtractorOpen(false);
                useSceneStore.getState().setActiveTool("scheduleregion");
                setNotice("Drag a rectangle around a schedule table on the active sheet.");
              }}
              onClearRegion={() => setScheduleRegion(null)}
              onCreateMarkups={(markups) => {
                const active = useDocumentsStore.getState().getActive();
                if (!active) return;
                const sc = sceneOf(useSceneStore.getState(), active.id);
                const tagged = markups.map((m) => ({ ...m, layerId: sc.activeLayerId }));
                history.execute(new AddMarkupsCommand(active.id, tagged, "Schedule Takeoff"));
                useSceneStore.getState().setSelection(active.id, tagged.map((m) => m.id));
                setNotice(`Added ${tagged.length} takeoff markup${tagged.length === 1 ? "" : "s"} from schedule.`);
              }}
              readPageData={async (pageIndex) => {
                const active = useDocumentsStore.getState().getActive();
                const rt = active ? docRegistry.get(active.id) : undefined;
                if (!active || !rt) return { runs: [], subpaths: [] };
                const runs = await rt.renderer.getPageTextRuns(pageIndex);
                const subpathsRes = rt.renderer.getPageSubpaths ? await rt.renderer.getPageSubpaths(pageIndex) : { subpaths: [], truncated: false };
                const pageLabel = resolvePageLabel(active.id, pageIndex, rt.pageLabels);
                return { runs, subpaths: subpathsRes.subpaths, pageLabel };
              }}
              onClose={() => setScheduleExtractorOpen(false)}
              onDone={(msg) => setNotice(msg)}
              onError={(msg) => setError(msg)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {optimize && (
            <OptimizeDialog
              open
              mode={optimize.mode}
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
          )}
          {legendOpen && (
            <LegendDialog
              open
              config={useLegendStore.getState().ofDoc(activeDocIdReactive)}
              onClose={() => setLegendOpen(false)}
              onApply={(cfg) => {
                if (activeDocIdReactive) useLegendStore.getState().setDoc(activeDocIdReactive, cfg);
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {overlayOpen && (
            <OverlayPagesDialog
              open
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
                const { buildOverlayPdf } = await import("../engine/pages/overlay");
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
          )}
          {compareOpen && (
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
              open
              documents={openDocuments}
              activeDocId={activeDocIdReactive}
              author={signatureName || "user"}
              prefill={comparePrefill}
              onClose={() => {
                setCompareOpen(false);
                setComparePrefill(null);
              }}
              // One command for the whole run, so a comparison is one Ctrl+Z — not
              // one per cloud, which on a busy revision is hundreds of undo steps.
              onApply={(docId, marks) => history.execute(new AddMarkupsCommand(docId, marks))}
            />
          )}
          {offlineQueueOpen && (
            <LazyOfflineQueueModal open onClose={() => setOfflineQueueOpen(false)} />
          )}
          {onboardingOpen && (
            <OnboardingTourDialog open onClose={() => setOnboardingOpen(false)} />
          )}
          {sheetJumpOpen && (
            <SheetJumpDialog open onClose={() => setSheetJumpOpen(false)} />
          )}
          {summaryOpen && (
            <SummaryReportDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? ""}
              markupCount={activeScene.markups.length}
              selectedCount={activeScene.selection.length}
              onClose={() => setSummaryOpen(false)}
              onGenerate={(o) => void generateSummary(o)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {securityOpen && (
            <SecurityDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              isEncrypted={!!(activeDocIdReactive && docRegistry.get(activeDocIdReactive)?.renderer.encrypted)}
              hasMarkups={(activeDocIdReactive ? (useSceneStore.getState().scenes[activeDocIdReactive]?.markups.length ?? 0) : 0) > 0}
              onClose={() => setSecurityOpen(false)}
              onBatchProtect={() => openBatch("security")}
              onRemoveSecurity={async (ownerPassword) => {
                const rt = activeDocIdReactive ? docRegistry.get(activeDocIdReactive) : null;
                if (!rt || !activeDocIdReactive) return;
                const { decryptPdfBytes } = await import("../engine/security/decryptPdf");
                const res = await decryptPdfBytes(rt.pdfBytes.slice(0), ownerPassword, { requireOwner: true });
                const base = (useDocumentsStore.getState().getActive()?.name ?? "document").replace(/\.pdf$/i, "");
                const target = await pickSavePdf(`${base} unlocked.pdf`);
                if (!target) return;
                await writeFileBytes(target, res.bytes);
              }}
              onProtect={({ ownerPassword, userPassword, permissions, includeMarkups }) => {
                void (async () => {
                  try {
                    const rt = activeDocIdReactive ? docRegistry.get(activeDocIdReactive) : null;
                    if (!rt || !activeDocIdReactive) return;
                    const { isEncryptedPdf, describeWriteFailure } = await import("../engine/documents/encryption");
                    const rawAb = rt.pdfBytes.slice(0);
                    if (await isEncryptedPdf(rawAb)) {
                      setError(describeWriteFailure(new Error("Document is encrypted.")));
                      return;
                    }
                    let sourceBytes: ArrayBuffer | Uint8Array = rawAb;
                    if (includeMarkups) {
                      const { exportAnnotatedPdf } = await import("../engine/export/exportPdf");
                      const baked = await exportOptionsFor(activeDocIdReactive, rt, () => {});
                      sourceBytes = await exportAnnotatedPdf(rawAb, baked.markups, baked.options);
                    }
                    /**
                     * ⚠⚠ **ENCRYPTION IS THE LAST THING THAT TOUCHES THESE BYTES,
                     * and that is the whole reason Protect writes a COPY.** Anything
                     * that mutates the document afterwards adds plaintext to a file
                     * claiming to be encrypted, and objects inside an `ObjStm` must
                     * not be individually encrypted while `optimize.ts` defaults
                     * object streams to true. `encryptPdfBytes` forces
                     * `useObjectStreams: false`; taking the runtime's (or just-baked)
                     * bytes straight here means nothing runs after it.
                     */
                    const { encryptPdfBytes } = await import("../engine/security/encryptPdf");
                    const out = await encryptPdfBytes(sourceBytes, {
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
          )}
          {watermarkOpen && (
            <WatermarkDialog
              open
              initial={useWatermarkStore.getState().ofDoc(activeDocIdReactive)}
              onClose={() => setWatermarkOpen(false)}
              onApply={(cfg) => {
                if (!activeDocIdReactive) return;
                if (cfg) useWatermarkStore.getState().setDoc(activeDocIdReactive, cfg);
                else useWatermarkStore.getState().clearDoc(activeDocIdReactive);
              }}
            />
          )}
          {headerOpen && (
            <HeaderFooterDialog
              open
              initial={useHeaderFooterStore.getState().ofDoc(activeDocIdReactive)}
              sample={headerCtxFor(activeDocIdReactive ?? "")(activeCurrentPage)}
              onClose={() => setHeaderOpen(false)}
              onApply={(cfg) => {
                if (!activeDocIdReactive) return;
                if (cfg) useHeaderFooterStore.getState().setDoc(activeDocIdReactive, cfg);
                else useHeaderFooterStore.getState().clearDoc(activeDocIdReactive);
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {printOpen && (
            <PrintDialog
              open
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
          )}
          {printSetOpen && (
            <PrintDialog
              open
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
          )}
          {combineOpen && (
            <CombineDialog
              open
              files={[]}
              busy={combineBusy}
              error={combineError}
              onPickFiles={pickDocuments}
              onClose={() => setCombineOpen(false)}
              onCombine={(files, options) => void runCombine(files, options)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {flattenOpen && (
            <FlattenDialog
              open
              counts={flattenCounts}
              currentPage={String(activeCurrentPage + 1)}
              pageIndex={activeCurrentPage}
              selectionIds={activeSelection}
              onClose={() => setFlattenOpen(false)}
              onFlatten={(scope, allowRecovery) => void flattenMarkups(scope, allowRecovery)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {batchKind !== null && (
            <BatchDialog
              open
              kind={batchKind}
              available
              files={batchFiles}
              previewOp={previewBatchOp}
              readBytes={async (p) => new Uint8Array(await readPdfBytes(p))}
              onPickFiles={() => void pickDocuments().then((picked) => { if (picked.length) setBatchFiles(picked); })}
              replacements={slipFiles}
              onPickReplacements={() => void pickDocuments().then((picked) => { if (picked.length) setSlipFiles(picked); })}
              onRunSlip={(opts) => void runSlipSheetOp(opts)}
              onRunLink={() => void runBatchLinkOp()}
              onRunCompare={(o) => void runBatchCompareOp(o)}
              onRunOverlay={(o) => void runBatchOverlayOp(o)}
              onRunOcr={(o) => void runBatchOcrOp(o)}
              onRunSign={(o) => void runBatchSignOp(o)}
              onRunSecurity={(o) => void runBatchSecurityOp(o)}
              onClose={() => {
                setBatchKind(null);
              }}
              onCancelRun={cancelBatch}
              onRun={(op) => void runBatchOp(op)}
              headerSeed={useHeaderFooterStore.getState().ofDoc(activeDocIdReactive)}
              running={batchRunning}
              results={batchResults}
              summary={batchSummary}
              slipQuantityDeltas={slipQuantityDeltas}
            />
          )}
          {/* Automate ▸ Script… — §39.0's macro runner over many files. ⚠ Its own
              dialog rather than a twelfth `BatchKind`: a macro is a LIST of
              operations authored elsewhere, and the user has to be able to READ it
              before it runs over a folder. */}
          {macroOpen && (
            <MacroRunnerDialog
              open
              available
              files={macroFiles}
              sourceLabel={batchOps.macroSourceLabel}
              onPickFiles={() => void pickDocuments().then((picked) => { if (picked.length) setMacroFiles(picked); })}
              onPickFolder={() => void batchOps.pickMacroFolder()}
              onUseOpenSet={() => void batchOps.useOpenSetForMacro()}
              onCancel={batchOps.cancelScriptRun}
              macroText={macroText}
              onMacroText={setMacroText}
              onLoadMacro={() => {
                void pickTextFile(".json,application/json").then((t) => {
                  // ⚠ null is a CANCELLED picker, not an empty file. Writing it in
                  // would wipe a macro the user had already pasted.
                  if (t !== null) setMacroText(t);
                });
              }}
              onOpenScriptManager={() => setScriptManagerOpen(true)}
              continueOnError={macroContinue}
              onContinueOnError={setMacroContinue}
              onClose={() => setMacroOpen(false)}
              onRun={() => void runScriptBatch()}
              running={macroRunning}
              results={macroResults}
              summary={macroSummary}
            />
          )}
          {scriptManagerOpen && (
            <ScriptManagerDialog
              open
              hasDoc={!!activeDocIdReactive}
              onClose={() => setScriptManagerOpen(false)}
              onRunBatch={(json, cont) => {
                setMacroText(json);
                setMacroContinue(cont);
                openMacroRunner();
              }}
            />
          )}
          {hotFoldersOpen && (
            <HotFoldersDialog
              open
              onClose={() => setHotFoldersOpen(false)}
              onOpenScriptManager={() => setScriptManagerOpen(true)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {numberOpen && (
            <NumberPagesDialog
              open
              pageCount={activePageCount}
              initialRange={
                activeDocIdReactive
                  ? (() => {
                      const sel = selectedIndices(
                        usePageSelectionStore.getState().of(activeDocIdReactive),
                        usePageModelStore.getState().modelOf(activeDocIdReactive),
                      );
                      return sel.length > 0 ? sel.map((i) => i + 1).join(",") : undefined;
                    })()
                  : undefined
              }
              onClose={() => setNumberOpen(false)}
              onApply={numberPages}
            />
          )}
          {labelsOpen && (
            <CreatePageLabelsDialog
              open
              pageCount={activePageCount}
              hasRegion={regionSelected}
              onClose={() => setLabelsOpen(false)}
              onCreate={(source, indices) => void createPageLabels(source, indices)}
              onDrawRegion={(indices) => startLabelRegionDraw(indices)}
            />
          )}
          {multiplyOpen && (
            <MultiplyDialog
              open
              selWidth={multiplySelW}
              selHeight={multiplySelH}
              onClose={() => setMultiplyOpen(false)}
              onApply={(opts) => void conductor.dispatch("markup.multiply", opts)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {sanitizeOpen && (
            <SanitizeDialog
              open
              documentName={useDocumentsStore.getState().getActive()?.name ?? "document"}
              bytes={(() => {
                const a = useDocumentsStore.getState().getActive();
                return a ? (docRegistry.get(a.id)?.pdfBytes ?? null) : null;
              })()}
              onClose={() => setSanitizeOpen(false)}
              onSave={(out, name) => {
                void (async () => {
                  try {
                    const target = await pickSavePdf(name);
                    if (!target) return;
                    await writeFileBytes(target, out);
                    setNotice("Saved sanitized PDF copy.");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            />
          )}
          <CalibrationDialog />
        </Suspense>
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
        <Suspense fallback={null}>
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
        {/* §H1.3 & modal overlays — mounted LAST so Confirm/Prompt/Password/Approval
            never render underneath another `.modal-backdrop` dialog (e.g. Delete Digital ID). */}
        <ApprovalDialog />
        {/* ⚠⚠ Always mounted, and it replaces `window.confirm`, which PRESENTS
            NOTHING and returns truthy in this build — nine destructive actions
            shipped with no guard at all. See `state/confirmStore.ts`. */}
        <ConfirmDialog />
        <PromptDialog />
        <PasswordDialog />
        </Suspense>
        {cropDraft && (
          <div className="vp-autocount-bar" data-testid="vp-crop-bar" role="region" aria-label="Apply page crop">
            <span>
              Crop {Math.round(cropDraft.crop.x1 - cropDraft.crop.x0)}×{Math.round(cropDraft.crop.y1 - cropDraft.crop.y0)} pt
              {cropDraft.matchedLabel ? ` (${cropDraft.matchedLabel})` : ""}
            </span>
            <label className="pnl-check">
              <input
                type="checkbox"
                checked={cropDraft.scopeAll}
                onChange={(e) => setCropDraft((d) => (d ? { ...d, scopeAll: e.target.checked } : d))}
              />
              All {cropDraft.pageCount} pages
            </label>
            {cropDraft.hasExisting && (
              <button
                type="button"
                className="tool"
                onClick={() => {
                  const { docId, page, pageCount, scopeAll } = cropDraft;
                  const pages = scopeAll ? Array.from({ length: pageCount }, (_, i) => i) : [page];
                  void conductor.dispatch("page.crop", { docId, pages, rect: null });
                  setCropDraft(null);
                }}
              >
                Remove Crop
              </button>
            )}
            <button type="button" className="tool" onClick={() => setCropDraft(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const { docId, page, pageCount, scopeAll, crop } = cropDraft;
                const pages = scopeAll ? Array.from({ length: pageCount }, (_, i) => i) : [page];
                void conductor.dispatch("page.crop", { docId, pages, rect: crop });
                setCropDraft(null);
              }}
            >
              Apply Crop
            </button>
          </div>
        )}
      </div>
    </ShellContext.Provider>
  );
}
