import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { CanvasStack, type StackSheet } from "../engine/render/CanvasStack";
import type { RegionRaster, RenderedPage, TextLayerHandle } from "../engine/render/PdfRenderer";
import { drawGrips, drawGroupGrips, drawMarkup, drawNoteBubble, drawSelection, hasWash } from "../engine/render/MarkupRenderer";
import { compactSpans } from "../engine/scene/textSpan";
import { SUBJECT } from "../engine/tools/tools";
import { snapObjectTracking, snapPoint, snapPolarOrOrtho, snapTranslation, type SnapGuide, type SnapKind } from "../engine/geometry/snap";
import { effectiveOrtho } from "../engine/measure/precisionInput";
import { groupStampMarkups } from "../engine/tools/shared";
import { consumeTokensIn } from "../engine/symbols/stampVars";
import type { CustomTool } from "../engine/settings/schema";
const PromptedStampDialog = lazy(() =>
  import("./PromptedStampDialog").then((m) => ({ default: m.PromptedStampDialog })),
);
import { snapFormRectToGuides } from "../engine/forms/formDesign";
import { PointIndex, SegmentIndex, type ContentSegment } from "../engine/geometry/contentPoints";
import {
  layoutOneSheet, layoutPages,
  pageBox,
  visiblePages,
  dominantPage,
  scrollToPage,
  type PageBox,
  type PageLayout,
  type PageSize,
} from "../engine/viewport/pageLayout";
import {
  pageRotationAffine,
  pageToScreen,
  screenToPage,
  screenToPageUnclamped,
  visibleWindow,
} from "../engine/viewport/stackTransform";
import { groupBounds } from "../engine/scene/align";
import { nudgeDelta, nudgeDirectionFromKey, nudgeMarkups } from "../engine/scene/nudge";
import { useReadOnlyStore } from "../state/readOnlyStore";
import { useModel3DStore } from "../state/model3dStore";
import {
  clampScale,
  fitPage,
  fitWidth,
  pan,
  clampPan,
  pdfToScreen,
  screenToPdf,
  zoomAt,
  zoomTo,
  type ViewportState,
} from "../engine/viewport/ViewportTransform";
import { fileDialogShowing } from "./common/fileDialogRequest";
import {
  applyAffine,
  invertAffine,
  rotationAffine,
  sourceDims,
  type PageRotation,
} from "../engine/viewport/pageRotation";
import { hitTestMarkup, type Point } from "../engine/geometry/hitTest";
import { groupSiblingIds, isCompositeGroup, resolveConnectors, newId, type CalloutMarkup, type Markup, type TextMarkup } from "../engine/scene/markup";
import { hitReplyBadge } from "../engine/scene/replyIndicator";
import { placeEditedTextBox } from "../engine/scene/textBox";
import { effectiveHidden, effectiveLocked, layerMap } from "../engine/scene/layer";
import type { ContextMenuItem } from "./common/ContextMenu";
import {
  alignMenuItems,
  buildMarkupContextItems,
  insertHereItems,
} from "./viewport/viewportContextMenu";
import { conductor } from "../engine/conductor/conductor";
import { formatArea, formatLength } from "../engine/measure/format";
import { measureLabelText } from "../engine/measure/labelText";
import { resolveAssemblies } from "../engine/measure/assemblies";
import { SheetAutoDetectBanner } from "./viewport/SheetAutoDetectBanner";
import { useCalibrationStore } from "../state/calibrationStore";
import { type AidTheme } from "../engine/render/viewportAids";
import {
  computePinchStep,
  detectDoubleTap,
  isLikelyPalm,
  recordMultiTouchMove,
  recordMultiTouchStart,
  resolveMultiFingerTap,
  shouldTreatTouchAsPan,
  trackPointerDown,
  trackPointerMove,
  trackPointerUp,
  type ActivePointer,
  type MultiTouchSession,
  type TapSample,
} from "../engine/viewport/touchGestures";
import {
  computeReplyBadges,
  hitTestReadingBlockBadge,
  hitTestReadingBlockBody,
  hitTestVisualSearchHit,
  paintEditableImages,
  paintEditableVectors,
  paintPunchPinIndicators,
  paintReadingOrder,
  paintReplyIndicators,
  paintSearchHits,
  paintSignatureFields,
  paintViewportAids,
  type ReadingOrderDragState,
} from "./viewport/viewportCanvasOverlays";
import { loadReadingOrderForPage } from "../engine/a11y/speechController";
import { useReadAloudStore } from "../state/readAloudStore";
import {
  runDeletePageImage,
  runTransformPageImage,
  scanDocumentImages,
} from "../engine/edit/editImageRunLazy";
import type { PageImageItem } from "../engine/edit/pageImages";
import { useEditImageStore } from "../state/editImageStore";
import {
  runDeletePageVectors,
  runDuplicatePageVectors,
  runMovePageVectors,
  runTransformPageVector,
  scanDocumentVectors,
} from "../engine/edit/editVectorRunLazy";
import type { PageVectorBox, PageVectorObject } from "../engine/edit/pageVectors";
import { useEditVectorStore } from "../state/editVectorStore";
import { pointInPolygon } from "../engine/spaces/spaces";
import { getTool } from "../engine/tools/tools";
import { defaultOrigin, originRefusal, type PageOrigin } from "../engine/measure/pageOrigin";
import { regionAt, resolveCalibration } from "../engine/measure/calibration";
import { DEFAULT_LEGEND_BOX, resolveLegend } from "../engine/measure/legendMarkup";
import { SetOriginCommand } from "../engine/commands/originCommands";
import type { ToolContext } from "../engine/tools/Tool";
import type { ScrollMode, SpreadWidth } from "../engine/viewport/pageLayout";
import {
  computeRelativePageOffset,
  followerViewport,
  fromPageLocalViewport,
  resolveFollowerPage,
  toPageLocalViewport,
  type ViewSyncMode,
} from "../engine/viewport/viewSync";
import { useViewSyncStore } from "../state/viewSyncStore";
import { RasterQueue } from "../engine/viewport/rasterQueue";
import { normalizeWheelDelta } from "../engine/viewport/wheelDelta";
import { computeScrollbar, offsetYForScrollbarRatio } from "../engine/viewport/scrollbar";
import { PageRasterCache } from "../engine/documents/pageCache";
import { docRegistry, ensurePageLabels, replaceDocumentBytes, sourceRendererFor } from "../engine/documents/registry";
import { drawHeaderFooterCanvas, drawWatermarkCanvas } from "../engine/render/decorationsCanvas";
import { headerCtxFor } from "../engine/export/exportContext";
import { useHeaderFooterStore } from "../state/headerFooterStore";
import { useWatermarkStore } from "../state/watermarkStore";
import { loupeRegion, loupeRenderScale } from "../engine/render/loupe";
import { resolvePageEntry, resolvePageLabel, SELF_SOURCE, usePageModelStore } from "../state/pageModelStore";
import { makeBlankPage } from "../engine/render/blankPage";
import { useShell } from "./shell/ShellContext";
import { openLinkedFile } from "./shell/openLinkedFile";
import { onImageLoaded } from "../engine/render/imageStore";
import { pickImage, readClipboardImage } from "../ipc/commands";
import { copySelection, cutSelection, hasClipboard, paste, pasteAt, pasteInPlace } from "../engine/clipboard";
import { recordRecentFromMarkup } from "../engine/toolbox/toolbox";
import { history } from "../engine/commands/history";
import { undoActive, redoActive } from "../engine/commands/undoRouting";
import { claimUndoScope } from "../state/undoScopeStore";
import { askStripWarning, needsStripWarning } from "../state/stripWarnStore";
import {
  AddMarkupCommand,
  AddMarkupsCommand,
  DeleteMarkupsCommand,
  ModifyMarkupsCommand,
} from "../engine/commands/markupCommands";
import { sceneOf, useSceneStore, type ToolId } from "../state/sceneStore";
import { useDocumentsStore } from "../state/documentsStore";
import { useSettingsStore } from "../state/settingsStore";
import { drawPeers } from "./collabCursors";
import { reportPresence, useCollabStore } from "./useCollabSession";
import { huddlePeersFor, reportPresenceFor, useHuddleStore } from "./huddleSession";
import { planroomPeersFor, reportPlanroomPresenceFor, usePlanroomStore } from "./planroomSession";
import { launchExternal } from "./launchExternal";
import { redlineHost } from "../licensing/redlineHost";
import { chordFromEvent, chordIndex, toolChords } from "../engine/input/keymap";
import { useSearchStore } from "../state/searchStore";
import { placesOf as linksOf, useLinksStore } from "../state/linksStore";
import { spacesOf, useSpacesStore } from "../state/spacesStore";
import { drawSpaceZones } from "../engine/render/spaceZone";
import { drawStitchOverlay } from "../engine/render/stitchOverlay";
import { stitchOf, useStitchStore } from "../state/stitchStore";
import { useEditParagraphStore } from "../state/editParagraphStore";
import type { Hyperlink } from "../engine/links/links";
import { runAction } from "../engine/flags/runFlagAction";
import { resolveToolStyle } from "../engine/settings/schema";
import { useAppStore } from "../state/store";
import { renderTacHeatmapOverlayRgba, renderTrapOverlayRgba } from "../engine/print/inkCoverage";
import { bus, type AppEvents } from "../ipc/bus";
import {
  calloutHugWidthPx,
  computeZoomBoxFactor,
  cursorForTool,
  ellipsize,
  HIT_TOL_PX,
  isNavTool,
  isZoomOutModifier,
  MAX_REGION_DIM,
  MAX_RENDER_SCALE,
  measureTextBox,
  OVERSCAN_PT,
  PRECISION_HINT,
  REGION_MARGIN,
  SHARP_DEBOUNCE_MS,
  SHARP_TOLERANCE,
  TEXT_DRAG_PENDING,
  TOOL_HINTS,
  ZOOM_TOOL_STEP,
  type TextDragAnchor,
} from "./viewport/viewportHelpers";
import { createViewportEditors, type EditorState } from "./viewport/useViewportEditors";
import { ViewportOverlays, type PrecisionState } from "./viewport/ViewportOverlays";
import type { ActiveFormEditor } from "./viewport/FormFieldEditor";
import {
  applyFormDrag,
  cursorForFormHandle,
  hitFormField,
  hitFormHandle,
  paintFormFields,
  type FormHandle,
  type FormRect,
} from "./viewport/formFieldInteraction";
import { nextFormNavField } from "../engine/forms/formValidation";
import { revealOnPage } from "../engine/viewport/revealOnPage";
import { scanFormFields } from "../engine/forms/formScan";
import { readFieldActions } from "../engine/forms/formCalc";
import { readButtonActionJs, readDocumentScripts } from "../engine/forms/docScripts";
import type { FormField } from "../engine/forms/forms";
import { disarmFieldPlacement } from "../engine/forms/fieldPlacement";
import { disarmSignPlacement } from "../engine/sign/signPlacement";
import { useFormsUiStore } from "../state/formsUiStore";
import { currentAuthor } from "../state/authorStore";
import { decideCaret } from "./textCaretSnap";
import { readSignatureWidgets } from "../engine/sign/signatures";
import { applyMatrix, userToCanonical } from "../engine/export/pageTransform";

/** A "view:revealRect" request plus the zoom in force when it was made (what an
 *  "Inherit Zoom" flag jump restores after the page load re-fits the sheet). */
type RevealRequest = AppEvents["view:revealRect"] & { scale: number };

/**
 * Tools that build markups out of a TEXT SELECTION rather than a drag.
 *
 * ⚠⚠ **One predicate, six call sites.** `highlight` was special-cased by name in
 * each of them — the cursor, the text-layer `active` class, the selection
 * listener, the pointer-down skip, the ghost skip and the commit. Adding
 * `redactselect` by repeating `|| t === "redactselect"` six times is how the
 * seventh site gets missed, and a missed site here is a tool that arms, shows a
 * text cursor and then silently does nothing (HANDOFF trap 12's shape).
 * ▶ `textMarkWiring.test.ts` asserts no site tests `"highlight"` on its own.
 */
export const isTextMarkTool = (t: string): boolean => t === "highlight" || t === "redactselect";

/**
 * A document-bound canvas viewport. Renders the markups of the document `docId`
 * and drives that document's tools. Multiple viewports may be mounted at once
 * (tiling) — each is bound to a document and reads/writes only that document's
 * scene. Global keyboard/view commands act only when this viewport's document
 * is the active one.
 */
export function Viewport({
  docId,
  panelApi,
}: {
  docId: string;
  panelApi?: IDockviewPanelProps["api"];
}) {
  const shell = useShell();
  const containerRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<CanvasStack | null>(null);
  const pageRef = useRef<RenderedPage | null>(null);
  // Last sharp visible-region rasters (deep-zoom deblur), keyed by 0-based page.
  const sharpRegionsRef = useRef<Map<number, RegionRaster>>(new Map());
  const pageIndexRef = useRef(0); // 0-based page currently shown by this pane
  /**
   * §509/§511 — this pane's identity, and the re-entry guard.
   *
   * ⚠⚠ **`isActive()` cannot be the leader test.** It asks whether this pane's
   * DOCUMENT is active, so two panes of the same document are both "active",
   * both emit, and each applies the other's state forever. The leader is the
   * pane that committed a change **not caused by sync**, which is what
   * `applyingSyncRef` distinguishes.
   */
  const paneIdRef = useRef(`pane:${Math.random().toString(36).slice(2)}`);
  const applyingSyncRef = useRef(false);
  /** ⚠ A ref, read on the hot commit path — a subscription there would be one
   *  commit stale and would broadcast under the previous mode. */
  const syncModeRef = useRef<ViewSyncMode>("off");
  const syncOffsetsRef = useRef<Record<string, number>>({});
  const syncAlignByLabelRef = useRef(false);
  const [syncCursor, setSyncCursor] = useState<{ x: number; y: number } | null>(null);
  const vpRef = useRef<ViewportState>({ scale: 1, offsetX: 0, offsetY: 0 });
  const spaceHeld = useRef(false);
  /**
   * Presented sizes for EVERY page, plus a version that changes whenever they
   * are re-fetched.
   *
   * ⚠⚠ **All of them or none.** A column laid out from a partial set puts every
   * page below the first gap in the wrong place, and then quietly moves them
   * when the rest arrive — so continuous mode stays on the single-page layout
   * until this is complete, rather than showing a stack that shuffles.
   */
  const stackSizesRef = useRef<{ docId: string; version: number; sizes: PageSize[] } | null>(null);
  const layoutCacheRef = useRef<{ key: string; layout: PageLayout } | null>(null);
  const rasterQueueRef = useRef<RasterQueue>(new RasterQueue(3));
  /** `paintRaster` before it exists — an async raster lands after this render. */
  const paintRasterRef = useRef<() => void>(() => {});
  const pendingSyncVpRef = useRef<ViewportState | null>(null);
  const loadPageRef = useRef<((idx: number) => void) | null>(null);
  const interactiveRafRef = useRef<number | null>(null);
  const interactiveVpRef = useRef<ViewportState | null>(null);
  const sharpAbortRef = useRef<AbortController | null>(null);
  const pageLoadAbortRef = useRef<AbortController | null>(null);
  const readingOrderDragRef = useRef<ReadingOrderDragState | null>(null);
  const scrollbarRef = useRef<HTMLDivElement>(null);
  const scrollbarThumbRef = useRef<HTMLDivElement>(null);
  const scrollbarDragRef = useRef<{ grabOffset: number } | null>(null);
  /** The last `currentPage` this pane saw in the store, so a hover-driven active
   *  page cannot be mistaken for the user navigating. */
  const lastStorePageRef = useRef(-1);
  const panning = useRef<{ x: number; y: number } | null>(null);
  /**
   * Where a text drag began, as a caret position — Text Select, Highlight and
   * Select Redact. See `textCaretAt` for why the app extends the selection itself.
   */
  const textDragRef = useRef<TextDragAnchor | null>(null);
  /** Where the app last put that drag's focus — what `reassert` restores when
   *  the browser's own drag-select moves it (see the window listeners). */
  const textDragFocusRef = useRef<{ node: Node; offset: number } | null>(null);
  /**
   * The primary button is down for that drag — tracked HERE, from pointerdown to
   * the window's pointerup, never read off `e.buttons`: a cancelled pointer reports
   * `buttons=0` while the user's finger is still on the button (measured on
   * Chromium 1228, 2026-09-16).
   */
  const textDragButtonRef = useRef(false);
  /** The CURRENT `commitTextMarks`, for the window listener installed once. */
  const commitTextMarksRef = useRef<(kind: "highlight" | "redaction") => void>(() => {});
  // Zoom tool drag-box (container px). Present = a box-zoom is in progress.
  const zoomBoxRef = useRef<{ start: { x: number; y: number }; cur: { x: number; y: number }; out: boolean } | null>(null);
  const [zoomOutMod, setZoomOutMod] = useState(false);
  const prevToolRef = useRef<string>("select");
  // Text Select tool: a pdf.js text-layer overlay (positioned DOM spans) laid
  // out at scale 1 and CSS-transformed to track the viewport. Selection + copy
  // are native; pointer-events/user-select turn on only for the textselect tool.
  /**
   * One selectable-text overlay PER VISIBLE PAGE, keyed by page index.
   *
   * ⚠⚠ There used to be exactly one, on the active page, and a text selection
   * therefore could not be dragged across a page boundary — the reader could
   * see two sheets and select on only one of them. A host per sheet is what a
   * DOM selection needs in order to span two, because a `Range` can cross
   * sibling elements but nothing can make one host cover two pages: pdf.js lays
   * its spans out in ONE page's coordinate space.
   *
   * ⚠ Each host carries its page in `dataset.page`. That is the only way back
   * from a selected span to the sheet it belongs to, and every markup this
   * selection produces needs it.
   */
  const textHostsRef = useRef<Map<number, { host: HTMLDivElement; handle: TextLayerHandle | null }>>(new Map());
  const setViewport = useAppStore((s) => s.setViewport);
  const isActiveDoc = useDocumentsStore((s) => s.activeDocId === docId);
  // Reactive active tool — drives the page cursor affordance (nav tools).
  const activeTool = useSceneStore((s) => s.activeTool);
  // Format Painter armed → a "copy" cursor over the page, whatever the tool.
  const formatArmed = useSceneStore((s) => s.formatBrush != null);
  // Dark-sheets (invert page colours) — a view-only toggle applied to the raster
  // canvas so markups keep their true colours.
  const invertPages = useSettingsStore((s) => s.settings.behavior.invertPageColors);
  const outputPreview = useSettingsStore((s) => s.settings.behavior.outputPreview ?? "none");
  const viewRotation = useSettingsStore((s) => s.settings.behavior.viewRotation);
  const noLineWeights = useSettingsStore((s) => s.settings.behavior.disableLineWeights);
  const showSpaces = useSettingsStore((s) => s.settings.behavior.showSpaces);
  const snapContent = useSettingsStore((s) => s.settings.behavior.snapToContent);
  /* §138 — subscribed, not read once: the precision field carries a control for
     this, so a toggle must repaint the field that toggled it. */
  const orthoSetting = useSettingsStore((s) => s.settings.sketchToScale.ortho);
  const pageViewMode = useSettingsStore((s) => s.settings.behavior.pageViewMode);
  /** §485 — subscribed (not read from the store) because effects depend on it. */
  const sideBySide = useSettingsStore((s) => s.settings.behavior.pageSideBySide);
  const showCoverPage = useSettingsStore((s) => s.settings.behavior.pageShowCoverPage);
  // Reactive current page, so the content index re-warms when the sheet changes.
  const currentPageIdx = useDocumentsStore(
    (s) => s.documents.find((doc) => doc.id === docId)?.currentPage ?? 0,
  );
  // View-only viewport aids (drawn on the interaction layer): rulers, crosshair,
  // and the screen-dim veil. Kept as selectors so a change re-renders + repaints.
  const showRulers = useSettingsStore((s) => s.settings.behavior.showRulers);
  const rulerUnit = useSettingsStore((s) => s.settings.behavior.rulerUnit);
  const showCrosshair = useSettingsStore((s) => s.settings.behavior.showCrosshair);
  const showLegend = useSettingsStore((s) => s.settings.behavior.showLegend);
  const showGrid = useSettingsStore((s) => s.settings.behavior.showGrid);
  const crosshairColor = useSettingsStore((s) => s.settings.behavior.crosshairColor);
  const screenDim = useSettingsStore((s) => s.settings.behavior.screenDim);
  /** §543 — read as a HOOK, not via `getState()`, so flipping it repaints. */
  const showReplyIndicators = useSettingsStore((s) => s.settings.behavior.alwaysShowReplyIndicators);
  // Live cursor position (canvas-local px) for the crosshair + ruler markers.
  const cursorScreenRef = useRef<{ x: number; y: number } | null>(null);
  /** §H12 — the last pointer position in CANONICAL page points, for presence.
   *  ⚠ Not `cursorScreenRef`, which is canvas pixels: a peer's cursor has to
   *  land on the same part of the drawing on a machine at a different zoom. */
  const lastCanonRef = useRef<{ x: number; y: number } | null>(null);
  // Where the last snap latched on (canonical + kind), for the on-canvas
  // indicator. Null when the pointer is free or a gesture has ended.
  /** The last snap, for the on-canvas indicator — and, for a §533 guideline, the
   *  LINE it latched onto, because the spec says the app shows it as well. */
  /** Signature of the last snap, so an unchanged one does not queue a frame. */
  const lastSnapSigRef = useRef("");
  const snapHitRef = useRef<{ point: Point; kind: SnapKind; guide?: SnapGuide; guides?: SnapGuide[] } | null>(null);
  // Snap-to-content index for the CURRENT page, built lazily the first time
  // content snapping actually needs it (extraction walks the whole content
  // stream, so it must never sit on the pointer path). Keyed by page index so
  // turning the page rebuilds it.
  const contentIndexRef = useRef<{ page: number; index: PointIndex; segIndex?: SegmentIndex; truncated: boolean } | null>(null);
  const liveDrawStartRef = useRef<Point | null>(null);
  const contentPendingRef = useRef(false);
  // Throttle aid repaints to one per animation frame during pointer-move.
  const aidRafRef = useRef<number | null>(null);
  // Theme colors for the aids, refreshed from CSS vars on mount + theme change.
  const aidThemeRef = useRef<AidTheme>({
    panel: "#16181d",
    elev: "#1c1f26",
    border: "#2a2e37",
    text: "#9aa0ab",
    accent: "#ef4a4a",
  });
  const [editor, setEditor] = useState<EditorState | null>(null);
  /**
   * §138 Sketch to Scale — the precision field, open only while a tool that
   * offers it is mid-draw. `left`/`top` are SCREEN px, fixed when it opens: a
   * field that chased the cursor would move under the fingers typing into it.
   *
   * ⚠ `shift` is tracked because Shift INVERTS ortho for one segment, and the
   * field says which way it is about to go. It is display state only — the
   * commit reads `ev.shiftKey` from the Enter itself, which cannot be stale.
   */
  const [precision, setPrecision] = useState<PrecisionState | null>(null);
  /** The last canonical point the pointer was over — where a typed first point is looked up. */
  /**
   * ⚠ CANONICAL, despite what the old name (`cursorPdfRef`) said — `docPoint` returns
   * `screenToCanon(…)`. Renamed 2026-09-18 with `PageOrigin.point`'s comment, which had
   * the same slip: the two are identical on an unrotated page and differ on a rotated
   * one, and §43.1 stores an origin from exactly this value.
   */
  const cursorCanonRef = useRef<Point | null>(null);
  /** §43.1 — why Set Origin refused, shown in the hint line until the next attempt. */
  const [originNotice, setOriginNotice] = useState<string | null>(null);
  const [promptedStamp, setPromptedStamp] = useState<{ at: Point; tool: CustomTool } | null>(null);
  /* A refusal is about the attempt that produced it; another tool makes it stale. */
  useEffect(() => setOriginNotice(null), [activeTool]);
  const precisionRef = useRef<HTMLInputElement | null>(null);
  // Right-click context menu (callout/arrow leader editing). Client-px anchor.
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const editorActiveRef = useRef(false);
  const editorTextRef = useRef<HTMLTextAreaElement>(null);
  // True briefly after the editor opens: dockview grabs panel focus on the
  // opening click, which would otherwise blur the just-mounted textarea and
  // commit it empty. While set, an immediate blur re-focuses instead of commits.
  const justOpenedRef = useRef(false);
  // Modifier keys for the in-flight pointer event, read by tools via ToolContext
  // (Alt = insert a bend on a selected arrow/callout).
  const modRef = useRef({ alt: false, shift: false, ctrl: false });
  // The markup currently open in the inline editor — its own text/label is
  // suppressed on the canvas so it doesn't draw under the transparent editor.
  const editingIdRef = useRef<string | null>(null);

  // When the text editor opens, take focus AFTER the opening click's focus churn
  // settles (dockview focuses its panel container on pointerdown/up), then release
  // the just-opened guard so a genuine later blur commits. Keyed on identity of a
  // freshly-opened editor, not on `content`, so typing doesn't re-run it.
  const editorId = editor ? `${editor.markupId ?? "new"}:${editor.anchor.x},${editor.anchor.y}` : null;
  useEffect(() => {
    if (!editorId) return;
    const raf = requestAnimationFrame(() => {
      const el = editorTextRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
      justOpenedRef.current = false;
    });
    return () => cancelAnimationFrame(raf);
  }, [editorId]);

  // Suppress the edited markup's own text/label on the canvas while its inline
  // editor is open (so nothing draws under the transparent editor), and repaint
  // when that opens or closes. Keyed on the markup id + editor presence — not
  // content — so keystrokes don't trigger repaints.
  const editingMarkupId = editor?.markupId ?? null;
  useEffect(() => {
    editingIdRef.current = editingMarkupId;
    drawMarkupsRef.current();
    return () => {
      editingIdRef.current = null;
    };
  }, [editingMarkupId]);

  // Auto-grow the editor's height to fit wrapped content (its width is fixed, so
  // long text wraps and the box gets taller — matching the committed box). A
  // fixed (dragged) box instead keeps the height the user drew.
  useEffect(() => {
    const el = editorTextRef.current;
    if (!el) return;
    if (editor && !editor.autoSize && editor.boxHeight) {
      el.style.height = `${editor.boxHeight * vpRef.current.scale}px`;
    } else {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    }
    // Keep a new callout's leader (drawn on the interaction layer) pinned to the
    // box edge as the box grows/moves while typing — and clear it when the editor
    // closes. This effect only runs while an editor is open or just closed, so an
    // unconditional ghost repaint is safe (the plain text editor's tool ghost is
    // empty, so it just clears the layer).
    drawGhostRef.current();
  }, [editor?.content, editor?.widthPx, editor?.fontPx, editor?.autoSize, editor?.boxHeight, editor?.mode]);

  // Latest docId & per-pane focus available to once-mounted listeners.
  const docIdRef = useRef(docId);
  docIdRef.current = docId;
  const isPaneActiveRef = useRef(panelApi ? panelApi.isActive : useDocumentsStore.getState().activeDocId === docId);
  const isActive = () => {
    const st = useDocumentsStore.getState();
    if (panelApi) {
      return st.activePaneId
        ? st.activePaneId === panelApi.id
        : (isPaneActiveRef.current || st.activeDocId === docIdRef.current);
    }
    return st.activeDocId === docIdRef.current;
  };
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  // Redraw indirection so once-mounted listeners always hit the latest closures.
  const drawMarkupsRef = useRef<() => void>(() => {});
  const drawGhostRef = useRef<() => void>(() => {});
  const revealRef = useRef<(req: RevealRequest) => void>(() => {});
  /** A reveal aimed at a page this pane hasn't finished loading — applied by
   *  `showPage` once that page's raster is up (so callers can set the page and
   *  emit "view:revealRect" in the same tick). */
  const pendingRevealRef = useRef<RevealRequest | null>(null);
  /**
   * Which page `pageRef`'s raster IS — set when a raster is shown, never when the page index
   * merely changes.
   *
   * ⚠⚠ `pageIndexRef` moves the moment a caller sets the page; the raster follows a render
   * later. Between the two, "the page number matches and there is a raster" is TRUE of the
   * PREVIOUS page's raster — and a reveal applied then is centred against the old sheet's
   * geometry and kept when the new one loads. On a page the same size nothing shows; on a
   * different-size sheet the view lands somewhere else entirely and the thing asked for is
   * off-screen. (Found 2026-10-03: Go to markup from page 1 to page 4 of the sample showed
   * page 4's top-left corner and no markup. It had been true of Search hits and Links for as
   * long as they have set the page before asking.)
   */
  const shownPageRef = useRef<number | null>(null);
  /** Hyperlink currently under the cursor — drives the highlight + pointer. */
  const hoverLinkRef = useRef<string | null>(null);
  /** Unsigned signature fields (canonical coords) on the active PDF, for click-to-sign overlays. */
  const sigFieldsRef = useRef<
    Array<{ fieldName: string; page: number; required: boolean; signed?: boolean; x: number; y: number; width: number; height: number }>
  >([]);
  const hoverSigFieldRef = useRef<string | null>(null);
  /** Interactive form fields (canonical coords) on visible/all pages, for click-to-fill and Edit Fields mode. */
  const formFieldsRef = useRef<FormField[]>([]);
  const openActionDocsRef = useRef<Set<string>>(new Set());
  const docScriptsRef = useRef<string[]>([]);
  const hoverFormFieldRef = useRef<string | null>(null);
  const [formCursor, setFormCursor] = useState<string | null>(null);
  const [formEditor, setFormEditor] = useState<ActiveFormEditor | null>(null);
  const formDragRef = useRef<{
    field: FormField;
    handle: FormHandle;
    startPt: Point;
    orig: FormRect;
    rect: FormRect;
  } | null>(null);
  const imgDragRef = useRef<{
    item: PageImageItem;
    handle: FormHandle;
    startPt: Point;
    orig: FormRect;
    rect: FormRect;
  } | null>(null);
  const vecDragRef = useRef<{
    items: PageVectorObject[];
    handle: FormHandle | "body" | "marquee";
    additive?: boolean;
    baseSelectedIds?: string[];
    startPt: Point;
    curPt: Point;
    orig: FormRect;
    rect: FormRect;
    dx: number;
    dy: number;
  } | null>(null);
  /** §543 — the markup whose reply badge the cursor is over, if any. */
  const hoverReplyRef = useRef<string | null>(null);
  const [hoverReply, setHoverReply] = useState<{ id: string; x: number; y: number } | null>(null);
  const [pinnedReply, setPinnedReply] = useState<{ id: string; x: number; y: number } | null>(null);
  // Mirrored into state purely so the cursor style re-renders.
  const [hoverLink, setHoverLink] = useState<string | null>(null);
  const [hoverLinkPeek, setHoverLinkPeek] = useState<{
    id: string;
    x: number;
    y: number;
    implicitTarget?: { targetPage: number; title?: string; detailCode?: string };
  } | null>(null);
  const hoverPeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aiOverlayRef = useRef<{
    proposals: readonly { id: string; name: string; page: number; polygon: readonly Point[]; selected: boolean }[];
    hoveredRoomId: string | null;
    graphEdges: readonly { fromPage: number; toPage: number; calloutText: string; detailCode?: string; rect?: { x: number; y: number; width: number; height: number } }[];
    vectorTraceArmed: boolean;
    hoveredVectorTrace: {
      page: number;
      points: readonly Point[];
      isClosed: boolean;
      recommendedKind: "polylength" | "area";
      label: string;
    } | null;
    slipSheetOverlayEnabled: boolean;
    slipSheetResnapItems: readonly {
      markupId: string;
      label: string;
      page: number;
      type: "area" | "polylength" | "length";
      deltaLabel: string;
      updatedMarkup: Markup;
    }[];
  }>({
    proposals: [],
    hoveredRoomId: null,
    graphEdges: [],
    vectorTraceArmed: false,
    hoveredVectorTrace: null,
    slipSheetOverlayEnabled: true,
    slipSheetResnapItems: [],
  });
  const slipSheetHitRectsRef = useRef<{ markupId: string; x: number; y: number; w: number; h: number }[]>([]);
  const [hoverSigField, setHoverSigField] = useState<string | null>(null);
  /** Where the pointer went down, to tell a click from a drag when following a link. */
  const downScreenRef = useRef<{ x: number; y: number } | null>(null);
  const activePointersRef = useRef<Map<number, ActivePointer>>(new Map());
  const multiTouchRef = useRef<MultiTouchSession>({
    maxFingers: 0,
    startedAt: 0,
    maxDriftPx: 0,
    origins: new Map(),
  });
  const touchPanIdsRef = useRef<Set<number>>(new Set());
  const pinchActiveRef = useRef(false);
  const postPinchSuppressRef = useRef(false);
  const lastTouchTapRef = useRef<TapSample | null>(null);
  const penEraserRestoreRef = useRef<ToolId | null>(null);
  const lastPenMsRef = useRef(0);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };
  /**
   * ⚠⚠⚠ **Is a pointer gesture actually IN PROGRESS on this canvas?**
   *
   * `onPointerLeave` synthesises a pointer-UP so a drag that runs off the canvas
   * still finishes. That is right for a drag and **wrong for a tool that places
   * on the up alone** — `NoteTool.onPointerUp` commits a markup with no
   * corresponding down, so **merely moving the mouse off the canvas placed a
   * note and opened its editor.** Measured 2026-09-03: rows 0 → 1 with *no click
   * at all*, and the editor overlay then sat over the menu bar intercepting
   * every subsequent click.
   *
   * ⚠ `downScreenRef` cannot answer this — it is set on every down and **never
   * cleared**, so after the first press in the session it is always truthy.
   *
   * ⚠⚠ Found by the click-site sweep, not by anyone reading this file:
   * `probe-occlusion` only failed once its menu clicks became REAL mouse
   * movements. A synthetic `element.click()` never crosses the canvas boundary,
   * so it never fired `pointerleave` — **the instrument was incapable of
   * producing the gesture that triggers the defect.**
   */
  const gestureRef = useRef(false);

  const scene = () => sceneOf(useSceneStore.getState(), docIdRef.current);

  function hitTestTop(p: Point): Markup | null {
    const sc = scene();
    // Grab the line where it is DRAWN, not where its stored endpoints are.
    const markups = resolveConnectors(sc.markups);
    const lm = layerMap(sc.layers);
    const tol = HIT_TOL_PX / vpRef.current.scale;
    const pg = pageIndexRef.current;
    const needResolve = markups.some((m) => m.page === pg && m.type === "callout" && m.leaderAttach?.some(Boolean));
    const resolve = needResolve
      ? (() => {
          const byId = new Map(markups.map((x) => [x.id, x]));
          return (id: string) => byId.get(id);
        })()
      : undefined;
    for (let i = markups.length - 1; i >= 0; i--) {
      const m = markups[i];
      // Layer- or markup-hidden markups aren't selectable/grabbable on the canvas.
      if (m.page === pg && !effectiveHidden(m, lm) && hitTestMarkup(m, p, tol, resolve)) return m;
    }
    return null;
  }

  /**
   * A page's baked rotation (page model) plus the VIEW-only Rotate View turn.
   * Both are quarter-turns, so they simply add mod 360 — and because the sum is
   * fed to the same `pageOrient` chokepoint, Rotate View reuses the whole
   * existing rotation path (raster, text layer, markup affine, input inverse)
   * without a second mechanism. It never reaches the page model, so export and
   * print are unaffected.
   */
  /**
   * How this pane arranges pages.
   *
   * ⚠ Read through a function rather than the `pageViewMode` subscription
   * above, because the imperative draw path runs outside React's render and
   * would otherwise read a value one commit stale — for one frame the layout
   * and the raster would disagree about how many pages there are.
   */
  function scrollMode(): ScrollMode {
    return useSettingsStore.getState().settings.behavior.pageViewMode;
  }

  /**
   * §485 pages per row, and §489's cover.
   *
   * ⚠ Read the same way as `scrollMode` — from the store, not a subscription —
   * for the reason its docstring gives: a subscribed value would be one commit
   * stale for a frame, and the layout and the raster would disagree about how
   * many pages there are.
   */
  function spreadOpts(): { spread: SpreadWidth; coverPage: boolean } {
    const b = useSettingsStore.getState().settings.behavior;
    return { spread: b.pageSideBySide ? 2 : 1, coverPage: b.pageShowCoverPage };
  }

  function effectiveRotation(pageRotate: number | undefined): PageRotation {
    const view = useSettingsStore.getState().settings.behavior.viewRotation;
    return (((pageRotate ?? 0) + view + 360) % 360) as PageRotation;
  }

  // Current logical page's rotation + its SOURCE (unrotated) dims. Markups live in
  // source coordinates; the raster/text layer are already rotated by the renderer.
  // The viewport composes a rotation affine (pageRotation.ts) on the markup /
  // interaction canvases and its inverse on input — the ONE place rotation touches
  // coordinates. `sourceHeight` == page.height when unrotated, so callers can pass
  // it unconditionally.
  function pageOrient(): { rotate: PageRotation; sw: number; sh: number } {
    const page = pageRef.current;
    const rotate = effectiveRotation(resolvePageEntry(docIdRef.current, pageIndexRef.current)?.rotate);
    if (!page) return { rotate: 0, sw: 0, sh: 0 };
    const { sw, sh } = sourceDims(page.width, page.height, rotate);
    return { rotate, sw, sh };
  }

  /**
   * The page stack this pane is showing.
   *
   * ⚠⚠ **`single` today, and that is the whole point of it existing.** The two
   * helpers below used to call `screenToPdf` / `pdfToScreen` with a bare page
   * height, which is why this viewport can only ever show one page — the
   * mapping had nowhere to say WHICH page a point is on. Routing them through
   * `pageLayout` changes nothing while the layout holds one page (proved
   * exactly, over a grid, in `viewport/stackTransform.test.ts`) and is the
   * hinge continuous scroll turns on.
   *
   * ⚠⚠ **Built from the PRESENTED sheet plus its rotation** — the raster's own
   * width and height, which the renderer has already turned. That question was
   * left open here ("either rotation moves into the layout as presented sizes,
   * or the affine becomes per-page") and the answer turned out to be **both**:
   * a `PageBox` now carries the presented footprint *and* the source dims, and
   * `pageRotationAffine` anchors on the box. Passing `pageOrient`'s SOURCE dims
   * instead — what this did — reserves a portrait slot for a landscape sheet,
   * which is invisible while the stack holds one page and is how a rotated page
   * would have been drawn 180 pt outside its slot in the column.
   */
  function pageStack(): PageLayout {
    const sizes = stackSizesRef.current;
    const continuous = scrollMode() === "continuous" && sizes?.docId === docIdRef.current;
    const page = pageRef.current;
    const { rotate } = pageOrient();
    /**
     * ⚠⚠ **Memoized, because this is on the hot path and did not used to be.**
     * `canonToScreen` calls it once per markup, per badge, per search hit, per
     * frame; in single mode that allocated one box and nobody noticed. A
     * continuous layout is O(pages) — a 300-sheet bid set laid out per markup
     * per frame is the whole feature's performance, spent on an answer that
     * changes only when the sizes, the mode, the zoomless page identity or the
     * active raster's own dims change. All four are in the key.
     */
    /**
     * ⚠⚠ **The spread and the cover are IN THE KEY.** They change the box list
     * without changing anything else the key already held, so leaving them out
     * would serve the previous arrangement from cache until something unrelated
     * moved — a View-menu toggle that appears to do nothing until you scroll.
     */
    const sp = spreadOpts();
    const spKey = `${sp.spread}${sp.coverPage ? "c" : ""}`;
    /**
     * ⚠⚠ The sheet on screen is the page whose RASTER is showing — not the page the document
     * has just been told to go to. `pageIndexRef` moves the instant a caller sets the page;
     * the raster arrives a render later, and `page` above (its size) is still the old one's.
     * Numbering the sheet by the new index in that window pairs the OLD picture with the NEW
     * page's markups and overlays. Numbered by what is shown, the old page stays whole —
     * picture, markups, position — until `showPage` swaps all three at once.
     * (`shownPageRef` is null only before the first raster; then the index is all there is.)
     */
    const shown = shownPageRef.current ?? pageIndexRef.current;
    const key = continuous
      ? `c:${docIdRef.current}:${sizes!.version}:${spKey}`
      : `s:${docIdRef.current}:${shown}:${page?.width ?? 0}x${page?.height ?? 0}:${rotate}:${spKey}`;
    const hit = layoutCacheRef.current;
    if (hit && hit.key === key) return hit.layout;
    /**
     * ⚠ Side-by-Side in SINGLE mode needs every page's size, not just the
     * current one — it lays out two. When the stack sizes have not arrived yet
     * it falls back to the one-page list, which is the same degradation
     * continuous mode already accepts on its first frame.
     */
    const haveSizes = sizes?.docId === docIdRef.current;
    const layout = continuous
      ? layoutPages(sizes!.sizes, { mode: "continuous", ...sp })
      : sp.spread === 2 && haveSizes
        ? layoutPages(sizes!.sizes, { mode: "single", page: shown, ...sp })
        : // ⚠⚠ NOT `layoutPages([oneSize], { page })`: that indexes a list of one, clamps the
          // page to 0, and every page of every document then drew page 1's picture and page
          // 1's markups — `layoutOneSheet` says how it shipped for four releases.
          layoutOneSheet({ width: page?.width ?? 0, height: page?.height ?? 0, rotate }, shown);
    layoutCacheRef.current = { key, layout };
    return layout;
  }

  /**
   * The pages to draw this frame, with the raster each will draw with.
   *
   * ⚠⚠ **A page with no raster yet is NOT in this list, and neither are its
   * markups.** Both draw passes take the same list, so a sheet is either fully
   * present or fully absent — markups floating on the background while their
   * paper is still rasterizing would read as a rendering fault, and it is the
   * state a fast scroll spends most of its time in.
   *
   * ⚠ Pure. Fetching what is missing is {@link ensureRasters}, called from the
   * raster paint only — three draw passes each firing renders for the same
   * absent page is how a scroll turns into a render storm.
   */
  const isLiveRaster = (p: RenderedPage | null | undefined): p is RenderedPage =>
    !!p &&
    ((p.bitmap as { width?: number }).width ?? 1) > 0 &&
    ((p.bitmap as { height?: number }).height ?? 1) > 0;

  function sheetsToDraw(): StackSheet[] {
    const layout = pageStack();
    const rt = docRegistry.get(docIdRef.current);
    const out: StackSheet[] = [];
    for (const pg of pagesInView(layout)) {
      const box = pageBox(layout, pg);
      // ⚠ In single mode the ONE raster is `pageRef`, which may be a page the
      // registry has not cached yet (a blank sheet is synthesized straight into
      // it). Prefer a live cache entry first so split panes sharing `rt.pages`
      // never read a zeroed bitmap evicted/replaced by another pane.
      const cached = rt?.pages.get(pg);
      const own = pg === shownPageRef.current ? pageRef.current : null;
      const raster = isLiveRaster(cached) ? cached : isLiveRaster(own) ? own : undefined;
      if (box && raster) out.push({ box, page: raster });
    }
    return out;
  }

  /**
   * Every visible sheet, rastered or not — the PAINT list.
   *
   * ⚠⚠ **Deliberately not `sheetsToDraw`, and the difference is the point.**
   * Five other callers ask that function "which sheets are on screen" and use
   * the answer for text-layer hosts, markup drawing and raster pruning. A sheet
   * with no bitmap is not somewhere a markup or a text overlay can go, and it
   * must not be pruned as though it were resident — so widening the shared list
   * would have quietly changed four features to fix one.
   *
   * ⚠ What this adds is only that a sheet still rendering gets its box painted
   * rather than skipped. Without it a fast scroll shows bare app background
   * where paper belongs: measured at 100% of the raster canvas on a 21-sheet
   * set. See `StackSheet.page`.
   */
  function sheetsToPaint(): StackSheet[] {
    const layout = pageStack();
    const rt = docRegistry.get(docIdRef.current);
    const out: StackSheet[] = [];
    for (const pg of pagesInView(layout)) {
      const box = pageBox(layout, pg);
      if (!box) continue;
      const cached = rt?.pages.get(pg);
      const own = pg === shownPageRef.current ? pageRef.current : null;
      const raster = isLiveRaster(cached) ? cached : isLiveRaster(own) ? own : undefined;
      out.push(raster ? { box, page: raster } : { box });
    }
    return out;
  }

  /**
   * Which pages the viewport is over, in page order.
   *
   * ⚠ `OVERSCAN_PT` is in POINTS, so it rasterizes a fixed amount of PAPER
   * ahead rather than a fixed number of screen pixels — at 400% zoom a
   * pixel-based margin is a sliver of a sheet, and at 25% it is four pages
   * nobody is about to look at.
   */
  function pagesInView(layout: PageLayout): number[] {
    if (layout.mode !== "continuous") return layout.boxes.map((b) => b.page);
    const stack = stackRef.current;
    if (!stack) return [];
    return visiblePages(layout, visibleWindow(vpRef.current, stack.cssSize.h), OVERSCAN_PT);
  }

  /**
   * Start a render for any visible page whose raster is missing.
   *
   * ⚠⚠ **The completion checks CURRENT visibility, not the page it started
   * for.** "Is this still the page on screen?" is the single-page form of the
   * question and it is wrong in a column, where three pages are legitimately in
   * flight at once; it would drop two of every three renders and leave the
   * sheets blank. The seq/cancel discipline that replaces it is per-page.
   */
  function ensureRasters(): void {
    const rt = docRegistry.get(docIdRef.current);
    const stack = stackRef.current;
    if (!rt) return;
    const layout = pageStack();
    const overscan = pagesInView(layout);
    if (rt.pages instanceof PageRasterCache) {
      rt.pages.setPinned(paneIdRef.current, overscan.length ? overscan : [pageIndexRef.current]);
    }
    if (layout.boxes.length <= 1) {
      rasterQueueRef.current.cancelAll();
      return;
    }
    const onScreen =
      layout.mode === "continuous" && stack
        ? visiblePages(layout, visibleWindow(vpRef.current, stack.cssSize.h), 0)
        : layout.boxes.map((b) => b.page);
    const onScreenSet = new Set(onScreen);
    const prioritized = [...onScreen, ...overscan.filter((p) => !onScreenSet.has(p))];

    let addedBlank = false;
    const needed: number[] = [];
    for (const pg of prioritized) {
      if (isLiveRaster(rt.pages.get(pg))) continue;
      const entry = resolvePageEntry(docIdRef.current, pg);
      if (entry?.blank) {
        rt.pages.set(pg, makeBlankPage(entry.blank.width, entry.blank.height, window.devicePixelRatio || 1));
        addedBlank = true;
        continue;
      }
      needed.push(pg);
    }
    if (addedBlank) {
      paintRasterRef.current();
    }

    rasterQueueRef.current.sync(needed, async (pg, signal) => {
      if (docRegistry.get(docIdRef.current) !== rt || isLiveRaster(rt.pages.get(pg))) return;
      const entry = resolvePageEntry(docIdRef.current, pg);
      if (entry?.blank) return;
      const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
      try {
        const r = await renderer.renderPage(
          entry?.sourceIndex ?? pg,
          window.devicePixelRatio || 1,
          effectiveRotation(entry?.rotate),
          { crop: entry?.crop, signal },
        );
        if (signal.aborted || docRegistry.get(docIdRef.current) !== rt) return;
        rt.pages.set(pg, r);
        if (pg === pageIndexRef.current) {
          pageRef.current = r;
          shownPageRef.current = pg;
        }
        paintRasterRef.current();
        drawMarkupsRef.current();
        const pending = pendingRevealRef.current;
        if (pending && pending.page === pg) {
          pendingRevealRef.current = null;
          setActivePage(pg);
          revealRef.current(pending);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    });
  }

  /**
   * The page a canonical coordinate question is ABOUT.
   *
   * ⚠⚠ In single mode the layout holds exactly one box, and asking about any
   * other page has always silently meant "the page on screen" — 20-odd callers
   * pass `pageIndexRef.current` and get it back. Keeping that fallback is what
   * lets those callers stay unchanged: in a continuous layout every page is
   * present, so the fallback is unreachable and the answer is the page asked
   * for. A `??` that throws instead would turn a mode switch into a crash on
   * the first stale index.
   */
  function askedPage(layout: PageLayout, pg: number): number {
    return pageBox(layout, pg) ? pg : layout.boxes[0]?.page ?? pg;
  }

  /**
   * The viewport as a sheet further down the column sees it.
   *
   * ⚠⚠ **This one substitution is the whole per-page conversion.** Every drawing
   * helper in this file — `pdfToScreen`, `drawMarkup`, `drawSelection`,
   * `drawGrips`, `drawSpaceZones` — takes a `ViewportState` and a page height and
   * assumes the page sits at the viewport's origin, which was true when there
   * was one. Shifting the origin by the page's box makes every one of them
   * correct for any sheet, unchanged. It is the same substitution
   * `pageRotationAffine` performs for the rotation.
   */
  function anchoredVp(box: PageBox): ViewportState {
    const vp = vpRef.current;
    return { scale: vp.scale, offsetX: vp.offsetX + box.x * vp.scale, offsetY: vp.offsetY + box.y * vp.scale };
  }

  /**
   * The viewport that puts a page at the top of the pane, keeping the zoom.
   *
   * ⚠ Centres horizontally on THAT page's box rather than on the stack, so a
   * landscape sheet in a portrait set arrives centred instead of hanging off
   * one side — the same reason `layoutPages` centres rather than left-aligns.
   * Returns null outside continuous mode, where "go to page 4" is a raster swap
   * and not a scroll.
   */
  function scrollToPageVp(pg: number): ViewportState | null {
    const layout = pageStack();
    const stack = stackRef.current;
    if (layout.mode !== "continuous" || !stack) return null;
    const box = pageBox(layout, pg);
    if (!box) return null;
    const vp = vpRef.current;
    return {
      scale: vp.scale,
      offsetX: stack.cssSize.w / 2 - (box.x + box.width / 2) * vp.scale,
      offsetY: -scrollToPage(layout, pg) * vp.scale,
    };
  }

  /**
   * Fit the ACTIVE page, in the stack's coordinates.
   *
   * ⚠⚠ **`fitPage` and `fitWidth` place a page at the stack's ORIGIN, because
   * for a single page that is where it is.** In a column it is not: page 1 of a
   * set whose widest sheet is landscape sits 90 pt to the right, and page 4 sits
   * three sheets down. Committing their answer unshifted scrolls the column to
   * a place that contains no page — measured on `sample.pdf`, where Fit Page in
   * continuous mode left one 287 px sliver in the bottom-right corner of an
   * otherwise empty pane.
   *
   * ⚠ The scale is untouched — only the offsets move, by the page's own box.
   * That is the same substitution `anchoredVp` performs, read backwards.
   */
  function fitActivePage(
    fitter: (pw: number, ph: number, vw: number, vh: number) => ViewportState,
  ): ViewportState | null {
    const stack = stackRef.current;
    if (!stack) return null;
    const layout = pageStack();
    const box = pageBox(layout, pageIndexRef.current);
    const p = pageRef.current;
    if (!box || !p) return p ? fitter(p.width, p.height, stack.cssSize.w, stack.cssSize.h) : null;
    /**
     * ⚠⚠ **In a spread, Fit Page fits the ROW — otherwise it clips the facing
     * page.** Fitting `box` alone is right for one page per row and wrong the
     * moment there are two: the first build of §485 fitted page 1 and left page
     * 2 hanging off the right edge of the window at 81%, which looks like a
     * layout bug and is really the zoom being computed for half the content.
     * ⚠ Caught by LOOKING at a screenshot; every check in `probe-sidebyside`
     * passed, because ink that is off-screen right still lands on the canvas.
     */
    const target = layout.spread === 2 ? rowBounds(layout, box) : box;
    const f = fitter(target.width, target.height, stack.cssSize.w, stack.cssSize.h);
    return { scale: f.scale, offsetX: f.offsetX - target.x * f.scale, offsetY: f.offsetY - target.y * f.scale };
  }

  /**
   * The union of every box sharing `box`'s row — what a spread must be fitted
   * to. Rows are identified by overlapping vertical bands, which is what
   * `layoutSpreads` builds and does not depend on how many pages are in one.
   */
  function rowBounds(
    layout: PageLayout,
    box: { x: number; y: number; width: number; height: number },
  ): { x: number; y: number; width: number; height: number } {
    const row = layout.boxes.filter((b) => b.y < box.y + box.height && box.y < b.y + b.height);
    if (!row.length) return box;
    const x0 = Math.min(...row.map((b) => b.x));
    const y0 = Math.min(...row.map((b) => b.y));
    const x1 = Math.max(...row.map((b) => b.x + b.width));
    const y1 = Math.max(...row.map((b) => b.y + b.height));
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }

  /** Scroll the column to the page this pane is on, if it is a column. */
  function scrollToActivePage(): void {
    const vp = scrollToPageVp(pageIndexRef.current);
    if (vp) vpRef.current = vp;
  }

  /**
   * Which sheet the pane is "on" after a scroll, published to the chrome.
   *
   * ⚠⚠ **Most-COVERED, not first-visible.** `dominantPage`'s own note says why:
   * one pixel past the bottom of page 3 would announce page 4 while the reader
   * is still on 3, and the page number in the status bar would flicker on every
   * small scroll. This is the caller that note was written for.
   *
   * ⚠ This write comes straight back through the documents subscription as
   * "the user asked for page N". That subscription refuses to scroll when N is
   * already the page on show, which is what stops a scroll fighting itself —
   * see it for why the check is about STATE rather than a flag held across the
   * write.
   */
  function syncDominantPage(): void {
    const layout = pageStack();
    const stack = stackRef.current;
    if (layout.mode !== "continuous" || !stack) return;
    const pg = dominantPage(layout, visibleWindow(vpRef.current, stack.cssSize.h));
    if (pg == null || pg === pageIndexRef.current) return;
    setActivePage(pg);
    if (!isActive()) return;
    const docs = useDocumentsStore.getState();
    if ((docs.documents.find((d) => d.id === docIdRef.current)?.currentPage ?? 0) === pg) return;
    lastStorePageRef.current = pg;
    docs.setCurrentPage(docIdRef.current, pg);
  }

  /**
   * Point this pane's per-page state at another sheet.
   *
   * ⚠⚠ **`pageIndexRef` has changed meaning and this is where it changed.** It
   * was "the page this pane shows" — true by construction, one raster, one text
   * layer. It is now **the ACTIVE page**: the sheet under the pointer during a
   * gesture, the most-covered one otherwise. Everything that reads it (a new
   * markup's `page`, the rulers' calibration, the sharp-region overlay, the
   * text layer) wants exactly that, which is why ~20 call sites needed no edit.
   */
  function setActivePage(pg: number): void {
    if (pageIndexRef.current === pg) return;
    pageIndexRef.current = pg;
    layoutCacheRef.current = null; // the key carries the page in single mode
    const raster = docRegistry.get(docIdRef.current)?.pages.get(pg);
    // ⚠ The raster and the page it IS move together — `shownPageRef`'s whole rule. This is the
    // continuous column's own raster swap (the other is `showPage`); leaving it out made
    // Continuous Side-by-Side draw page 2 without page 1 on one scroll frame in fourteen,
    // which `probe-sidebyside` caught.
    if (raster) {
      pageRef.current = raster;
      shownPageRef.current = pg;
    }
    // The content-snap index is one page's geometry — keeping it would latch
    // the next snap onto the previous sheet's lines.
    contentIndexRef.current = null;
    // ⚠ No text-layer work here any more. The overlays follow what is VISIBLE,
    // not what is active — that is the whole point of there being several — and
    // rebuilding on every hover across a page boundary would re-render a text
    // layer per mouse crossing.
  }

  /**
   * Retarget the active page from a pointer position.
   *
   * ⚠ A point in the GAP leaves the active page alone rather than picking a
   * neighbour. `screenToPage` refuses there deliberately, and "nearest sheet"
   * is exactly the answer that puts a markup on a page nobody aimed at.
   */
  function retargetFromPointer(clientX: number, clientY: number): void {
    if (pageStack().boxes.length <= 1) return;
    const el = containerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const hit = screenToPage(vpRef.current, pageStack(), clientX - r.left, clientY - r.top);
    if (hit) setActivePage(hit.page);
  }

  /** Screen (CSS px, viewport-relative) → canonical source coords, rotation-aware. */
  function screenToCanon(sx: number, sy: number, page?: number): Point {
    const layout = pageStack();
    const pg = askedPage(layout, page ?? pageIndexRef.current);
    /**
     * ⚠⚠ The UNCLAMPED map, deliberately. This feeds drags: a markup pulled
     * past the paper's edge, or a rubber-band dragged into the margin, must
     * keep producing coordinates. `screenToPage` refuses off-page — right for
     * hit-testing, and it would freeze every drag at the boundary here.
     */
    /**
     * ⚠ The affine comes from the LAYOUT rather than from a second reading of
     * the page's rotation. It is exactly the one this line used to build —
     * pinned to the bit for a page at the stack's origin in
     * `stackTransform.test.ts` — and it is the only version that stays correct
     * for a page further down a column, where the turn is about the sheet and
     * not about the viewport.
     */
    const aff = pageRotationAffine(vpRef.current, layout, pg);
    const u = aff ? invertAffine(aff, sx, sy) : { x: sx, y: sy };
    return screenToPageUnclamped(vpRef.current, layout, pg, u.x, u.y)!;
  }

  /** Canonical source coords → screen (CSS px), rotation-aware (for DOM overlays). */
  function canonToScreen(x: number, y: number, page?: number): { x: number; y: number } {
    const layout = pageStack();
    const pg = askedPage(layout, page ?? pageIndexRef.current);
    const s = pageToScreen(vpRef.current, layout, pg, x, y)!;
    const aff = pageRotationAffine(vpRef.current, layout, pg); // see `screenToCanon`
    return aff ? applyAffine(aff, s.x, s.y) : s;
  }

  /**
   * Bring a canonical rectangle into view. Works off the rect's four corners
   * mapped through `canonToScreen`, so page rotation needs no special case: the
   * screen-space bounding box of those corners is what we zoom/pan onto.
   * `fit` scales the rect up to fill the pane (Snapshot View, flag actions);
   * `center` keeps the zoom and only pans (search hits — jumping between hits
   * shouldn't keep re-zooming).
   */
  function revealRect(
    rect: { minX: number; minY: number; maxX: number; maxY: number },
    mode: "fit" | "center",
  ): void {
    const stack = stackRef.current;
    if (!stack || !pageRef.current) return;
    const { w, h } = stack.cssSize;
    const pts = [
      canonToScreen(rect.minX, rect.minY),
      canonToScreen(rect.maxX, rect.minY),
      canonToScreen(rect.maxX, rect.maxY),
      canonToScreen(rect.minX, rect.maxY),
    ];
    const sx0 = Math.min(...pts.map((p) => p.x));
    const sx1 = Math.max(...pts.map((p) => p.x));
    const sy0 = Math.min(...pts.map((p) => p.y));
    const sy1 = Math.max(...pts.map((p) => p.y));
    const cx = (sx0 + sx1) / 2;
    const cy = (sy0 + sy1) / 2;
    let next = vpRef.current;
    if (mode === "fit") {
      const margin = 48;
      const factor = Math.min((w - margin) / Math.max(1, sx1 - sx0), (h - margin) / Math.max(1, sy1 - sy0));
      // Anchored at the rect's centre, so that point stays put through the zoom
      // and the pan below is a plain centre-to-centre correction.
      next = zoomAt(next, cx, cy, factor);
    }
    commit(pan(next, w / 2 - cx, h / 2 - cy));
  }

  /** Apply a queued/immediate navigation request (see the "view:revealRect" bus
   *  event). The page-level zoom modes are a flag's Jump to Page Scale setting;
   *  `inherit` restores the zoom captured when the jump was requested, since a
   *  page change otherwise re-fits the sheet. */
  function applyReveal(req: RevealRequest): void {
    if (req.page !== pageIndexRef.current) setActivePage(req.page);
    const stack = stackRef.current;
    const page = pageRef.current;
    if (!stack || !page) return;
    const { w, h } = stack.cssSize;
    switch (req.mode) {
      case "fit":
      case "center":
        if (req.rect) revealRect(req.rect, req.mode);
        break;
      case "fitPage":
        commit(fitActivePage(fitPage) ?? fitPage(page.width, page.height, w, h));
        break;
      case "fitWidth":
        commit(fitActivePage(fitWidth) ?? fitWidth(page.width, page.height, w, h));
        break;
      case "actualSize":
        commit(zoomTo(vpRef.current, w / 2, h / 2, 1));
        break;
      case "inherit":
        commit(zoomTo(vpRef.current, w / 2, h / 2, req.scale));
        break;
    }
  }

  function makeToolCtx(): ToolContext {
    const id = docIdRef.current;
    const activeBox = pageBox(pageStack(), pageIndexRef.current);
    return {
      vp: activeBox ? anchoredVp(activeBox) : vpRef.current,
      pageHeight: activeBox?.sourceHeight ?? pageOrient().sh,
      page: pageIndexRef.current,
      docId: id,
      activeLayerId: scene().activeLayerId,
      modifiers: modRef.current,
      commitMarkup: (m) => {
        /**
         * ⚠⚠ **A PROTECTED DOCUMENT IS ASKED ABOUT ONCE, BEFORE THE FIRST
         * MARKUP IS COMMITTED.** Editing it means the next save writes an
         * UNENCRYPTED file, and stripping cannot recover what is already inside
         * — `getEmbeddedMarkups` returns null on an encrypted file, so the
         * originals are in there and unreadable by us.
         *
         * ⚠⚠⚠ **The normal path stays exactly synchronous.** `commitMarkup` is
         * `(m: Markup) => void` and every tool depends on that; `needsStripWarning`
         * is a sync check that is false for unencrypted documents and false again
         * once this document has been asked. The deferral below happens **once,
         * per protected document** — never on the fifty markups after it.
         *
         * ⚠ `confirmStore` resolves an unanswered request FALSE, so a dialog that
         * is dropped or torn down refuses rather than committing. That is the
         * safe direction here and it is why this is a confirm and not a banner:
         * the user needs a way to back out before the edit exists.
         *
         * ⚠ It keys off `renderer.encrypted`, NOT `passwordProtected` — a
         * permissions-only file is encrypted and never prompts for a password,
         * so the older flag is false for the shape this feature mostly produces.
         * See `PdfJsRenderer.encrypted`.
         */
        const proceed = () => {
        history.execute(new AddMarkupCommand(id, m));
        // Record the just-drawn tool (shape or measurement, with its takeoff
        // tagging) into Recent Tools so it resurfaces in the Takeoff Hanger.
        recordRecentFromMarkup(m);
        // A manual dimension opens its inline text editor right after placement.
        if (m.type === "lengthdim" && m.manual) {
          openDimTextEditor(m.id);
          return;
        }
        // Repeatable tools (Count) stay active so you can keep dropping markers.
        const tool = useSceneStore.getState().activeTool;
        if (
          useSettingsStore.getState().settings.behavior.revertToSelectAfterDraw &&
          !getTool(tool).repeatable
        ) {
          useSceneStore.getState().setActiveTool("select");
        }
        };
        if (needsStripWarning(id, docRegistry.get(id)?.renderer.encrypted ?? false)) {
          void askStripWarning(id).then((ok) => { if (ok) proceed(); });
          return;
        }
        proceed();
      },
      commitMarkups: (ms) => {
        if (!ms.length) return;
        history.execute(new AddMarkupsCommand(id, ms));
        const tool = useSceneStore.getState().activeTool;
        if (
          useSettingsStore.getState().settings.behavior.revertToSelectAfterDraw &&
          !getTool(tool).repeatable
        ) {
          useSceneStore.getState().setActiveTool("select");
        }
      },
      hitTest: (p) => hitTestTop(p),
      setSelection: (ids) => useSceneStore.getState().setSelection(id, ids),
      getSelectedMarkups: () => {
        const sc = scene();
        const sel = new Set(sc.selection);
        return sc.markups.filter((m) => sel.has(m.id));
      },
      pageMarkups: () => {
        const sc = scene();
        const lm = layerMap(sc.layers);
        const pg = pageIndexRef.current;
        return sc.markups.filter((m) => m.page === pg && !effectiveHidden(m, lm));
      },
      isLocked: (m) => effectiveLocked(m, layerMap(scene().layers)),
      replaceMarkup: (m) => useSceneStore.getState().replaceMarkup(id, m),
      pushModify: (before, after) =>
        history.execute(new ModifyMarkupsCommand(id, before, after)),
      // §556 Eraser — one command for the whole sweep, so one undo puts it back.
      deleteMarkups: (ids) => {
        if (ids.length) history.execute(new DeleteMarkupsCommand(id, ids));
      },
      requestRedrawGhost: () => drawGhostRef.current(),
      beginText: (opts) => {
        // Editing an existing callout routes to the callout editor (keeps leaders).
        if (opts.markupId) {
          const mk = scene().markups.find((x) => x.id === opts.markupId);
          if (mk && mk.type === "callout") {
            openCalloutEditor({ markupId: opts.markupId });
            return;
          }
        }
        openTextEditor(opts);
      },
      beginDimNote: (opts) => {
        // A manual dimension edits its primary text; a measured one edits its note.
        const mk = scene().markups.find((x) => x.id === opts.markupId);
        if (mk && mk.type === "lengthdim" && mk.manual) openDimTextEditor(opts.markupId);
        else openDimNoteEditor(opts.markupId);
      },
      beginCallout: (opts) => openCalloutEditor({ boxAnchor: opts.boxAnchor, leader: opts.leader }),
      beginPromptedStamp: (opts) => setPromptedStamp(opts),
      setOrigin: ({ point, toward }) => {
        const docId = docIdRef.current;
        if (!docId) return;
        const pg = pageIndexRef.current;
        const store = useCalibrationStore.getState();
        let angleDeg: number;
        if (toward) {
          angleDeg = (Math.atan2(toward.y - point.y, toward.x - point.x) * 180) / Math.PI;
        } else {
          /*
           * ⚠⚠ "ALONG THE SHEET AS DISPLAYED" IS NOT CANONICAL +x ON A ROTATED PAGE.
           * The canonical direction whose SCREEN image points right is solved from
           * the page's own rotation-aware map, so the origin reads as the user sees
           * the sheet — §43.1.1. On an unrotated page this is exactly 0°.
           */
          const o = canonToScreen(point.x, point.y);
          const ex = canonToScreen(point.x + 1, point.y);
          const ey = canonToScreen(point.x, point.y + 1);
          const a = Math.atan2(-(ex.y - o.y), ey.y - o.y);
          const rightward = Math.cos(a) * (ex.x - o.x) + Math.sin(a) * (ey.x - o.x);
          angleDeg = ((rightward < 0 ? a + Math.PI : a) * 180) / Math.PI;
        }
        angleDeg = ((angleDeg % 360) + 360) % 360;
        if (Math.abs(angleDeg - Math.round(angleDeg)) < 1e-9) angleDeg = Math.round(angleDeg) % 360;
        const origin: PageOrigin = { point, angleDeg };
        const cal = store.resolve(docId, pg, point);
        const why = originRefusal(origin, cal ?? { scaleX: 0, scaleY: 0, isAnisotropic: false, unit: "foot" });
        if (why) {
          setOriginNotice(why);
          return;
        }
        setOriginNotice(null);
        const region = regionAt(store.ofDoc(docId), pg, point);
        // ⚠ No explicit repaint: the calibration-store subscription redraws the marker.
        history.execute(new SetOriginCommand(docId, region ? { regionId: region.id } : { page: pg }, origin));
      },
      beginCalibrate: ({ a, b, regionRect }) =>
        bus.emit("calibrate:request", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          points: [a, b],
          regionRect,
        }),
      beginLabelRegion: (rect) =>
        bus.emit("pageLabels:regionPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginTitleBlockRegion: (rect) =>
        bus.emit("a11y:titleBlockPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginScheduleRegion: (rect) =>
        bus.emit("schedule:regionPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginAiRegion: (rect) =>
        bus.emit("ai:regionPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginCutout: (opts) =>
        bus.emit("cutout:picked", { docId: docIdRef.current, ...opts }),
      beginRegistrationPoint: (point) =>
        bus.emit("registration:pointPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          point,
        }),
      beginDynamicFill: (point) =>
        bus.emit("fill:pointPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          point,
        }),
      beginMatchline: ({ a, b }) =>
        bus.emit("stitch:matchlinePicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          a,
          b,
        }),
      beginStitchRegion: (rect) =>
        bus.emit("stitch:regionPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginSpacePolygon: (points) =>
        bus.emit("spaces:areaPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          points,
        }),
      beginSpace: (rect) =>
        bus.emit("spaces:areaPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginHyperlink: (rect) =>
        bus.emit("links:areaPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginVisualRegion: (rect) =>
        bus.emit("search:visualRegion", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginFormField: (rect) =>
        bus.emit("forms:fieldPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginEraseRegion: (rect) =>
        bus.emit("edit:erasePicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginEditText: (point) =>
        bus.emit("edit:textPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          point: { x: point.x, y: point.y },
        }),
      beginEditParagraph: (point, shift) =>
        bus.emit("edit:paragraphPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          point: { x: point.x, y: point.y },
          shift,
        }),
      beginInsertText: (point) =>
        bus.emit("edit:insertTextPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          point: { x: point.x, y: point.y },
        }),
      beginCropPage: (rect) =>
        bus.emit("pages:cropPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      beginSnapshotRegion: (rect) =>
        bus.emit("flags:snapshotPicked", {
          docId: docIdRef.current,
          page: pageIndexRef.current,
          rect,
        }),
      pickImage: () => pickImage(),
      // Snapping for MOVE gestures. The Select tool asks for its translation to
      // be adjusted rather than receiving a snapped pointer, so its hit-testing
      // still reads the true cursor. Markups being moved are excluded as
      // targets — geometry must not snap to itself.
      snapDelta: (movers, dx, dy) => {
        const b = useSettingsStore.getState().settings.behavior;
        if (!b.snapToGrid && !b.snapToMarkup && !b.snapToContent) {
          snapHitRef.current = null;
          return { dx, dy };
        }
        const moving = new Set(movers.map((m) => m.id));
        const pg = pageIndexRef.current;
        const lm = layerMap(scene().layers);
        const candidates = b.snapToMarkup
          ? scene().markups.filter(
              (m) => m.page === pg && !moving.has(m.id) && !effectiveHidden(m, lm) && !effectiveLocked(m, lm),
            )
          : [];
        const tolerance = b.snapTolerance / (vpRef.current.scale || 1);
        // A drag can carry geometry anywhere on the sheet, so gather content
        // points around the moved bounds rather than a single cursor position.
        let content: Point[] = [];
        if (b.snapToContent && movers.length) {
          const gb = groupBounds(movers as Markup[]);
          if (gb) {
            const c = { x: (gb.minX + gb.maxX) / 2 + dx, y: (gb.minY + gb.maxY) / 2 + dy };
            const reach = Math.hypot(gb.maxX - gb.minX, gb.maxY - gb.minY) / 2 + tolerance;
            content = contentPointsNear(c, reach);
          }
        }
        const res = snapTranslation(
          movers,
          dx,
          dy,
          {
            grid: b.snapToGrid,
            markup: b.snapToMarkup,
            content: b.snapToContent,
            spacing: b.gridSpacing,
            tolerance,
          },
          candidates,
          content,
        );
        snapHitRef.current = res.kind && res.at ? { point: res.at, kind: res.kind, guide: res.guide } : null;
        return { dx: res.dx, dy: res.dy };
      },
      captureRegion: (rect) => {
        const stack = stackRef.current;
        if (!stack) return null;
        const activeBox = pageBox(pageStack(), pageIndexRef.current);
        const vp = activeBox ? anchoredVp(activeBox) : vpRef.current;
        const ph = activeBox?.sourceHeight ?? pageOrient().sh;
        // Canonical rect → screen box (maxY is the top edge in canonical Y-up).
        const c1 = pdfToScreen(vp, ph, rect.minX, rect.maxY);
        const c2 = pdfToScreen(vp, ph, rect.maxX, rect.minY);
        const sx = Math.min(c1.x, c2.x);
        const sy = Math.min(c1.y, c2.y);
        const sw = Math.abs(c2.x - c1.x);
        const sh = Math.abs(c2.y - c1.y);
        if (sw < 2 || sh < 2) return null;
        const dpr = window.devicePixelRatio || 1;
        const out = document.createElement("canvas");
        out.width = Math.max(1, Math.round(sw * dpr));
        out.height = Math.max(1, Math.round(sh * dpr));
        const octx = out.getContext("2d");
        if (!octx) return null;
        // Composite the page raster + the wash + the markup layer for a true
        // visual snapshot (the interaction/ghost layer is excluded).
        octx.drawImage(stack.raster, sx * dpr, sy * dpr, sw * dpr, sh * dpr, 0, 0, out.width, out.height);
        // ⚠ `multiply`, matching the wash layer's CSS blend mode. A plain
        // drawImage here would paste the wash as an OPAQUE block — the very
        // defect the separate layer exists to fix, reintroduced in the snapshot
        // while the screen looked right.
        octx.save();
        octx.globalCompositeOperation = "multiply";
        octx.drawImage(stack.wash, sx * dpr, sy * dpr, sw * dpr, sh * dpr, 0, 0, out.width, out.height);
        octx.restore();
        octx.drawImage(stack.markup, sx * dpr, sy * dpr, sw * dpr, sh * dpr, 0, 0, out.width, out.height);
        return out.toDataURL("image/png");
      },
    };
  }

  const { openTextEditor, openDimNoteEditor, openDimTextEditor, openCalloutEditor } = createViewportEditors({
    pageRef,
    containerRef,
    vpRef,
    editorActiveRef,
    justOpenedRef,
    canonToScreen,
    scene,
    setEditor,
  });

  function drawMarkupsLayer(): void {
    const stack = stackRef.current;
    if (!stack) return;
    /**
     * ⚠⚠ **The same list the raster drew**, so markups and paper always agree
     * about which sheets exist this frame. Both passes below loop it; every
     * `pageIndexRef.current` they used to read has become the loop's page, and
     * every `vpRef.current` has become that page's ANCHORED viewport.
     */
    const layout = pageStack();
    const sheets = sheetsToDraw();
    /**
     * ⚠⚠ The highlight WASH first, on its own layer. A canvas `multiply` needs
     * a destination to multiply with, and the markup layer's is transparent —
     * so a highlight painted there came out flatly OPAQUE and hid the words it
     * highlighted. The wash layer carries `mix-blend-mode: multiply`, which
     * composites against the raster beneath. See `CanvasStack`'s constructor for
     * why this is a layer and not one line of CSS on the markup layer.
     *
     * ⚠ Deliberately not folded into the pass below. It needs page rotation,
     * the crop clip and the hidden-layer rule and nothing else — no connectors,
     * counts, measurement labels or selection chrome — so sharing that loop
     * would mean threading a pass flag through all of it to skip almost all of
     * it. Highlights carry no connector and no label.
     */
    stack.withLayer("wash", (ctx) => {
      const sc = scene();
      const lm = layerMap(sc.layers);
      const behavior = useSettingsStore.getState().settings.behavior;
      for (const { box } of sheets) {
        const pg = box.page;
        const sw = box.sourceWidth;
        const sh = box.sourceHeight;
        const pvp = anchoredVp(box);
        const aff = pageRotationAffine(vpRef.current, layout, pg);
        // ⚠ save/restore per sheet. `ctx.transform` and `ctx.clip` both
        // ACCUMULATE — without this, page 3's rotation would compose onto page
        // 2's and a cropped sheet would clip every sheet drawn after it.
        ctx.save();
        if (aff) ctx.transform(aff.a, aff.b, aff.c, aff.d, aff.e, aff.f);
        if (resolvePageEntry(docIdRef.current, pg)?.crop) {
          const tl = pdfToScreen(pvp, sh, 0, sh);
          const br = pdfToScreen(pvp, sh, sw, 0);
          ctx.beginPath();
          ctx.rect(Math.min(tl.x, br.x), Math.min(tl.y, br.y), Math.abs(br.x - tl.x), Math.abs(br.y - tl.y));
          ctx.clip();
        }
        for (const m of sc.markups) {
          if (m.page !== pg || effectiveHidden(m, lm) || !hasWash(m)) continue;
          drawMarkup(ctx, m, pvp, sh, {
            pass: "wash",
            invert: behavior.invertPageColors,
            hairline: behavior.disableLineWeights,
          });
        }
        ctx.restore();
      }
    });
    stack.withLayer("markup", (ctx) => {
      const sc = scene();
      // Connector endpoints resolve ONCE here, so everything below — content,
      // selection chrome, grips — draws the line where it actually connects.
      //
      // ⚠ Once for the whole FRAME, not once per sheet: a connector may point at
      // a markup on another page, and resolving per page would resolve it
      // against a partial scene.
      const markups = resolveConnectors(sc.markups);
      const { selection } = sc;
      const lm = layerMap(sc.layers);
      const sel = new Set(selection);
      // Dark Sheets: smart-invert markup CONTENT ink so near-black stays legible
      // on the inverted raster. Selection/grip chrome (below) is drawn without it.
      const invert = useSettingsStore.getState().settings.behavior.invertPageColors;
      const hairline = useSettingsStore.getState().settings.behavior.disableLineWeights;
      for (const { box } of sheets) {
      const pg = box.page;
      // Rotate this sheet to match its own rotation — markups stay in source
      // coords (pageHeight = mh), the affine spins them into display space.
      const sw = box.sourceWidth;
      const mh = box.sourceHeight;
      const pvp = anchoredVp(box);
      const aff = pageRotationAffine(vpRef.current, layout, pg);
      const docIdNow = docIdRef.current;
      const wm = docIdNow ? useWatermarkStore.getState().ofDoc(docIdNow) : null;
      const hf = docIdNow ? useHeaderFooterStore.getState().ofDoc(docIdNow) : null;
      if (wm?.behind) {
        drawWatermarkCanvas(ctx, wm, pg, pvp, box.width, box.height, { invert });
      }
      ctx.save(); // see the wash pass — transform and clip both accumulate
      if (aff) ctx.transform(aff.a, aff.b, aff.c, aff.d, aff.e, aff.f);

      // Spaces (§137) — the named rooms/zones, shaded in their own colour.
      // ⚠ FIRST in this layer, so the zone sits UNDER every markup: it is a
      // backdrop for takeoff-by-room, not something to read through. Defect 25
      // — `Space.color` had a palette, a docstring and no reader at all; this
      // call is the reader. `engine/render/spaceZone.ts` says why it is canvas
      // only and never baked.
      if (useSettingsStore.getState().settings.behavior.showSpaces) {
        drawSpaceZones(ctx, spacesOf(docIdRef.current).spaces, pg, pvp, { pageHeight: mh });
      }

      // Stitching regions and matchlines (§1742-1785). ⚠ UNDER the markups, like the
      // zones: a region's wash must never sit over something a person drew. They were
      // not drawn on the sheet at all until 2026-10-02 — `render/stitchOverlay.ts`.
      if (useStitchStore.getState().showOnSheet) {
        drawStitchOverlay(ctx, stitchOf(docIdRef.current), pg, pvp, { pageHeight: mh });
      }

      // §45.2 — the paragraph the Edit Paragraph tool has picked: a wash over each chosen
      // line of the SHEET's own text. Never a markup — not in the scene, never saved.
      const para = useEditParagraphStore.getState().selection;
      if (para && para.docId === docIdRef.current && para.page === pg) {
        ctx.save();
        for (const l of para.lines) {
          const tl = pdfToScreen(pvp, mh, l.box.minX, l.box.maxY);
          const br = pdfToScreen(pvp, mh, l.box.maxX, l.box.minY);
          const [x, y, w, h] = [Math.min(tl.x, br.x), Math.min(tl.y, br.y), Math.abs(br.x - tl.x), Math.abs(br.y - tl.y)];
          ctx.globalAlpha = 0.28;
          ctx.fillStyle = "#00a2ff";
          ctx.fillRect(x, y, w, h);
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = "#00a2ff";
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 0.5, y + 0.5, w, h);
        }
        ctx.restore();
      if (hf && docIdNow) {
        drawHeaderFooterCanvas(ctx, hf, headerCtxFor(docIdNow)(pg), pvp, box.width, box.height, { invert });
      }
      if (wm && !wm.behind) {
        drawWatermarkCanvas(ctx, wm, pg, pvp, box.width, box.height, { invert });
      }
      }

      // Calibration regions (Viewports): faint dashed rect + a scale-label chip.
      const regions = useCalibrationStore.getState().regionsOnPage(docIdRef.current, pg);
      if (regions.length) {
        const units = useSettingsStore.getState().settings.units;
        ctx.save();
        ctx.font = "11px sans-serif";
        for (const r of regions) {
          const tl = pdfToScreen(pvp, mh, r.rect.minX, r.rect.maxY);
          const br = pdfToScreen(pvp, mh, r.rect.maxX, r.rect.minY);
          ctx.strokeStyle = "#00a2ff";
          ctx.globalAlpha = 0.5;
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1;
          ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
          const cal = r.calibration;
          const label = cal.isAnisotropic
            ? `H 1" = ${formatLength(72 * cal.scaleX, cal, units)} · V 1" = ${formatLength(72 * cal.scaleY, cal, units)}`
            : `1" = ${formatLength(72 * cal.scaleX, cal, units)}`;
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = "#00a2ff";
          ctx.fillRect(tl.x, tl.y, tw + 6, 15);
          ctx.fillStyle = "#001018";
          ctx.fillText(label, tl.x + 3, tl.y + 11);
        }
        ctx.restore();
      if (hf && docIdNow) {
        drawHeaderFooterCanvas(ctx, hf, headerCtxFor(docIdNow)(pg), pvp, box.width, box.height, { invert });
      }
      if (wm && !wm.behind) {
        drawWatermarkCanvas(ctx, wm, pg, pvp, box.width, box.height, { invert });
      }
      }

      /*
       * §43.1.1 — origins: the page's, and each Viewport's. Drawn like the region
       * rectangles above, on screen only — this layer is not what print or export
       * write, so an origin can never be baked into a saved sheet.
       * ⚠ The axes are drawn along the origin's OWN angle, so a rotated origin
       * shows the frame every typed coordinate is using.
       */
      {
        const dcO = docIdRef.current ? useCalibrationStore.getState().ofDoc(docIdRef.current) : null;
        const marks: Array<{ o: PageOrigin; tag: string }> = [];
        const pageOrigin = dcO?.origins?.[pg];
        if (pageOrigin) marks.push({ o: pageOrigin, tag: "0,0" });
        for (const r of regions) if (r.origin) marks.push({ o: r.origin, tag: "0,0 viewport" });
        if (marks.length) {
          ctx.save();
          ctx.font = "10px sans-serif";
          ctx.lineWidth = 1.5;
          for (const { o, tag } of marks) {
            const s0 = pdfToScreen(pvp, mh, o.point.x, o.point.y);
            const t = (o.angleDeg * Math.PI) / 180;
            const L = 28 / pvp.scale; // a fixed on-screen length, in canonical points
            const xEnd = pdfToScreen(pvp, mh, o.point.x + Math.cos(t) * L, o.point.y + Math.sin(t) * L);
            const yEnd = pdfToScreen(pvp, mh, o.point.x - Math.sin(t) * L, o.point.y + Math.cos(t) * L);
            ctx.strokeStyle = "#ff3b30";
            ctx.fillStyle = "#ff3b30";
            ctx.beginPath();
            ctx.moveTo(s0.x, s0.y);
            ctx.lineTo(xEnd.x, xEnd.y);
            ctx.stroke();
            ctx.fillText("X", xEnd.x + 3, xEnd.y + 3);
            ctx.strokeStyle = "#34c759";
            ctx.fillStyle = "#34c759";
            ctx.beginPath();
            ctx.moveTo(s0.x, s0.y);
            ctx.lineTo(yEnd.x, yEnd.y);
            ctx.stroke();
            ctx.fillText("Y", yEnd.x + 3, yEnd.y - 3);
            ctx.strokeStyle = "#00a2ff";
            ctx.beginPath();
            ctx.arc(s0.x, s0.y, 4, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fillStyle = "#00a2ff";
            ctx.fillText(tag, s0.x + 6, s0.y + 12);
          }
          ctx.restore();
        }
      }
      // Layer- or markup-hidden markups aren't drawn (view toggle composes over layer).
      const units = useSettingsStore.getState().settings.units;
      const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
      const docCal = docIdRef.current ? useCalibrationStore.getState().ofDoc(docIdRef.current) : null;
      // Count markers show a per-subject running ordinal (1,2,3… like Bluebeam).
      const countSeq = new Map<string, number>();
      const editingId = editingIdRef.current;
      // One lookup per draw, shared by every markup: an attached callout leader
      // derives its tip from its target's live bounds.
      const byId = new Map(markups.map((m) => [m.id, m]));
      const resolveMarkup = (id: string) => byId.get(id);

      // On a CROPPED page, clip markup CONTENT to the sheet.
      //
      // The raster is the cropped region, but markups keep their canonical
      // coordinates — so anything that fell outside the crop would otherwise
      // keep painting over the empty canvas beyond the page edge, which reads as
      // a rendering fault rather than as "that markup is outside the crop".
      //
      // ⚠ Only when cropped. Clipping unconditionally would hide the overhang of
      // any markup deliberately dragged off the sheet, which is allowed and
      // long-standing behaviour.
      //
      // ⚠ Content only — `ctx.restore()` lands before the selection pass, so
      // grips and selection chrome stay reachable for a markup that straddles
      // the crop edge and would otherwise be hard to grab back.
      const cropped = !!resolvePageEntry(docIdRef.current, pg)?.crop;
      if (cropped) {
        const tl = pdfToScreen(pvp, mh, 0, mh);
        const br = pdfToScreen(pvp, mh, sw, 0);
        ctx.save();
        ctx.beginPath();
        ctx.rect(
          Math.min(tl.x, br.x),
          Math.min(tl.y, br.y),
          Math.abs(br.x - tl.x),
          Math.abs(br.y - tl.y),
        );
        ctx.clip();
      }

      for (const m of markups) {
        if (m.page !== pg || effectiveHidden(m, lm)) continue;
        // The markup open in the inline editor: hide its text/label so nothing
        // draws under the transparent editor.
        const hideText = m.id === editingId;
        let countIndex: number | undefined;
        if (m.type === "count") {
          const n = (countSeq.get(m.subject) ?? 0) + 1;
          countSeq.set(m.subject, n);
          countIndex = n;
        }
        // Measurement markups recompute their label from the live calibration at
        // their anchor (region-aware) — never a stored value, so it can't go stale.
        // ⚠ The four rules that decide the text (manual dimension, optional
        // total, opt-in segments, the region cascade) live in `measureLabelText`
        // because the flatten bake has to reach the same answer.
        const labelText = measureLabelText(m, docCal, units);
        let measureLabel = labelText?.value;
        const segmentLabels = labelText?.segments;
        // While editing a measurement's note/text inline, suppress its label too.
        if (hideText) measureLabel = undefined;
        // ⚠ `pass: "ink"` — everything EXCEPT a highlight's wash, which the wash
        // layer above already drew. Without it the wash is painted twice: once
        // blended against the page, and once flatly opaque on top of it, which
        // looks exactly like the bug the wash layer was added to fix.
        // §141 — a placed legend's rows, from the WHOLE document's markups (its scope decides
        // which count), each measured at its own page's scale. Live every paint, never stored.
        const legend =
          m.type === "legend"
            ? resolveLegend(m, markups, (p) => (docCal ? resolveCalibration(docCal, p) : undefined), units, assemblies)
            : undefined;
        drawMarkup(ctx, m, pvp, mh, { pass: "ink", measureLabel, segmentLabels, countIndex, hideText, invert, hairline, resolveMarkup, legend });
      }
      if (cropped) ctx.restore();

      for (const m of markups) {
        if (m.page === pg && !effectiveHidden(m, lm) && sel.has(m.id)) {
          drawSelection(ctx, m, pvp, mh);
          // A note's body shows only while it's selected — that's what keeps a
          // sticky note from covering the drawing it annotates.
          drawNoteBubble(ctx, m, pvp, mh);
        }
      }
      // Grips only for a single, UNLOCKED, visible selection (locked markups can't
      // be moved/resized, so showing grips would falsely imply they're editable) —
      // and to keep multi-select uncluttered. Lock/hide compose over the layer.
      if (selection.length === 1) {
        const only = markups.find((m) => m.id === selection[0]);
        // A grouped markup gets the GROUP's grips instead of its own (below) —
        // EXCEPT a composite's part (a Cloud+ cloud or its callout), which Revu
        // lets you resize on its own. Without this the cloud is grouped, so it
        // shows no grips, so it can never be resized.
        const ownGrips = only && (!only.groupId || isCompositeGroup(markups, only.groupId));
        if (only && ownGrips && only.page === pg && !effectiveLocked(only, lm) && !effectiveHidden(only, lm))
          drawGrips(ctx, only, pvp, mh);
      }

      // A whole group selected → one box with eight handles, the way a stamp
      // behaves in Revu. Requires the ENTIRE group: a partial selection isn't a
      // group any more, and scaling it would tear the stamp apart.
      const selMarkups = markups.filter((m) => sel.has(m.id) && m.page === pg);
      const gid = selMarkups[0]?.groupId;
      if (
        gid &&
        selMarkups.length > 1 &&
        selMarkups.every((m) => m.groupId === gid && !effectiveLocked(m, lm) && !effectiveHidden(m, lm)) &&
        markups.filter((m) => m.groupId === gid && m.page === pg).length === selMarkups.length
      ) {
        const gb = groupBounds(selMarkups);
        if (gb) drawGroupGrips(ctx, gb, pvp, mh);
      }
      ctx.restore();
      if (hf && docIdNow) {
        drawHeaderFooterCanvas(ctx, hf, headerCtxFor(docIdNow)(pg), pvp, box.width, box.height, { invert });
      }
      if (wm && !wm.behind) {
        drawWatermarkCanvas(ctx, wm, pg, pvp, box.width, box.height, { invert });
      }
      }
    });
  }

  // While a NEW callout's text editor is open, the tool's own ghost is cleared
  // (the leader is "placed"), so build a stand-in callout from the live editor
  // box + stored leader and draw JUST its leader (box/text come from the DOM
  // editor). Tracks the box as it grows (see the editor-content effect). Returns
  // null unless we're mid-creation of a callout.
  function calloutGhostMarkup(): CalloutMarkup | null {
    if (!editor || editor.mode !== "callout" || editor.markupId) return null;
    const leader = editor.calloutLeader;
    if (!leader || leader.length === 0) return null;
    const el = editorTextRef.current;
    const page = pageRef.current;
    if (!el || !page) return null;
    const vp = vpRef.current;
    const box = el.getBoundingClientRect();
    const wCanon = box.width / vp.scale;
    const hCanon = box.height / vp.scale;
    const settings = useSettingsStore.getState().settings;
    const style = resolveToolStyle(settings, "callout");
    return {
      id: "__callout_ghost__",
      page: pageIndexRef.current,
      layerId: scene().activeLayerId,
      ...style,
      // Match the boxless default so only the leader draws.
      noStroke: true,
      fillColor: null,
      author: "",
      createdAt: 0,
      subject: "Callout",
      type: "callout",
      // Centre-anchored: box min-corner is offset by half-size from the anchor.
      x: editor.boxCenter ? editor.anchor.x - wCanon / 2 : editor.anchor.x,
      y: editor.boxCenter ? editor.anchor.y - hCanon / 2 : editor.anchor.y - hCanon,
      width: wCanon,
      height: hCanon,
      content: "",
      fontFamily: editor.fontFamily,
      fontSize: editor.fontPx / vp.scale,
      textColor: editor.color,
      bold: editor.bold,
      italic: editor.italic,
      underline: editor.underline,
      align: editor.align,
      lineHeight: editor.lineHeight,
      leaders: [leader],
    };
  }

  /** The current page's screen-space AABB (CSS px), rotation-aware, or null. */
  function pageScreenRect(): { x: number; y: number; w: number; h: number } | null {
    const page = pageRef.current;
    if (!page) return null;
    const cs = [
      canonToScreen(0, 0),
      canonToScreen(page.width, 0),
      canonToScreen(0, page.height),
      canonToScreen(page.width, page.height),
    ];
    const xs = cs.map((p) => p.x);
    const ys = cs.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  /** Draw the enabled view aids (dim veil, grid, snap, crosshair, rulers, legend). */
  function drawViewportAids(ctx: CanvasRenderingContext2D): void {
    const page = pageRef.current;
    paintViewportAids({
      ctx,
      docId: docIdRef.current,
      pageIndex: pageIndexRef.current,
      pageWidth: page?.width ?? null,
      pageHeight: page?.height ?? null,
      scale: vpRef.current.scale,
      cssSize: stackRef.current?.cssSize ?? null,
      screenRect: pageScreenRect(),
      pageRotate: pageOrient().rotate,
      aidTheme: aidThemeRef.current,
      snapHit: snapHitRef.current,
      cursorScreen: cursorScreenRef.current,
      hideCrosshair: Boolean(panning.current || zoomBoxRef.current || editorActiveRef.current),
      canonToScreen,
    });
  }

  /** The hyperlink whose rectangle contains a canonical point, if any. Later
   *  links win, so a link drawn on top of another is the one you get. */
  function hyperlinkAt(p: Point): Hyperlink | undefined {
    const list = linksOf(docIdRef.current).hyperlinks;
    const page = pageIndexRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const h = list[i];
      if (h.page !== page) continue;
      if (p.x >= h.x && p.x <= h.x + h.width && p.y >= h.y && p.y <= h.y + h.height) return h;
    }
    return undefined;
  }

  function sigFieldAt(p: Point) {
    const list = sigFieldsRef.current;
    const page = pageIndexRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const f = list[i];
      if (f.page !== page) continue;
      if (p.x >= f.x && p.x <= f.x + f.width && p.y >= f.y && p.y <= f.y + f.height) return f;
    }
    return undefined;
  }

  /**
   * Unsigned signature widgets on visible pages — clickable sign-here boxes
   * drawn on the interaction layer so users see where to click and sign.
   */
  function drawSignatureFields(ctx: CanvasRenderingContext2D): void {
    paintSignatureFields(
      ctx,
      sigFieldsRef.current,
      new Set(sheetsToDraw().map((sh) => sh.box.page)),
      hoverSigFieldRef.current,
      canonToScreen,
    );
  }

  /**
   * Hyperlink regions on this page, drawn on the interaction layer.
   *
   * A link is invisible in the PDF by design, but an INVISIBLE clickable region
   * is undiscoverable — you'd have to already know it was there. A faint outline
   * that brightens on hover makes it findable without printing (the interaction
   * layer never bakes into an export).
   */
  function drawHyperlinks(ctx: CanvasRenderingContext2D): void {
    const list = linksOf(docIdRef.current).hyperlinks;
    if (!list.length) return;
    // ⚠ Every sheet on screen, not just the active one — a link outline that
    // appeared only on the page the cursor happens to be over would read as the
    // outlines flickering on and off as you scroll.
    const shown = new Set(sheetsToDraw().map((sh) => sh.box.page));
    const hovered = hoverLinkRef.current;
    /**
     * ## ⚠⚠⚠ ONLY THE HOVERED LINK IS OUTLINED
     *
     * This drew a dashed box and a wash over **every** hyperlink on every
     * visible sheet, always. On a document whose links are ordinary body text —
     * a transcript, a spec with cross-references — that is a box around every
     * blue phrase on the page, and it is not what the FILE asks for: the links
     * The owner reported carry `/Border [0 0 0]`, which is a PDF saying *draw no
     * border*. Measured on his file, 2026-09-08: six `/Link` annotations, every
     * one of them zero-width.
     *
     * ▶ The outline is an authoring affordance, so it appears on the link under
     * the cursor — where it answers "what am I about to click" — and the pointer
     * cursor still says a link is there. The Links panel lists them all for
     * anyone who needs to find them without hovering.
     * ⚠ If they should be visible always, that is a VIEW TOGGLE and belongs
     * beside `showLegend`/`showSpaces`; it is not the default.
     */
    // ⚠ A plain `return`, matching the `!list.length` guard above it. An early
    // `ctx.restore()` here would pop the CALLER's canvas state — this function
    // has not saved anything yet at this point, and the first version of this
    // edit did exactly that.
    if (!hovered) return;
    ctx.save();
    for (const h of list) {
      if (!shown.has(h.page) || h.id !== hovered) continue;
      const a = canonToScreen(h.x, h.y, h.page);
      const b = canonToScreen(h.x + h.width, h.y + h.height, h.page);
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const w = Math.abs(b.x - a.x);
      const hh = Math.abs(b.y - a.y);
      const on = h.id === hovered;
      ctx.strokeStyle = on ? "#00a2ff" : "rgba(0,162,255,0.45)";
      ctx.fillStyle = on ? "rgba(0,162,255,0.14)" : "rgba(0,162,255,0.05)";
      ctx.lineWidth = on ? 2 : 1;
      ctx.setLineDash(on ? [] : [4, 3]);
      ctx.fillRect(x, y, w, hh);
      ctx.strokeRect(x, y, w, hh);
    }
    ctx.restore();
  }

  /** §543 — every reply badge on visible pages, shared by draw and hit-test. */
  function replyBadges(): { m: Markup; rect: { x: number; y: number; w: number; h: number } }[] {
    return computeReplyBadges(
      docIdRef.current,
      new Set(sheetsToDraw().map((sh) => sh.box.page)),
      canonToScreen,
    );
  }

  /** §543 reply indicator pills drawn on the interaction layer in screen space. */
  function drawReplyIndicators(ctx: CanvasRenderingContext2D): void {
    paintReplyIndicators(ctx, replyBadges(), hoverReplyRef.current);
  }

  /** Text-search result highlights drawn in screen space on the interaction layer. */
  function drawSearchHits(ctx: CanvasRenderingContext2D): void {
    paintSearchHits(
      ctx,
      docIdRef.current,
      new Set(sheetsToDraw().map((sh) => sh.box.page)),
      canonToScreen,
    );
  }

  function drawGhostLayer(): void {
    const stack = stackRef.current;
    const page = pageRef.current;
    if (!stack) return;
    stack.withLayer("interaction", (ctx) => {
      if (!page) return;
      // Tool + callout ghosts are page-space → rotate them with the page (the tool
      // ctx already reports the source height). The zoom box below is screen-space,
      // so it draws OUTSIDE the rotation.
      // ⚠ The ACTIVE sheet only, and correctly so: a ghost is the tool's
      // in-progress shape, and a gesture belongs to one page.
      const layout = pageStack();
      const box = pageBox(layout, pageIndexRef.current);
      const sh = box?.sourceHeight ?? pageOrient().sh;
      const gvp = box ? anchoredVp(box) : vpRef.current;
      const aff = pageRotationAffine(vpRef.current, layout, pageIndexRef.current);
      ctx.save();
      if (aff) ctx.transform(aff.a, aff.b, aff.c, aff.d, aff.e, aff.f);
      getTool(useSceneStore.getState().activeTool).drawGhost(ctx, makeToolCtx());
      const cg = calloutGhostMarkup();
      if (cg) {
        const invert = useSettingsStore.getState().settings.behavior.invertPageColors;
        const hairline = useSettingsStore.getState().settings.behavior.disableLineWeights;
        drawMarkup(ctx, cg, gvp, sh, { hideText: true, invert, hairline });
      }
      ctx.restore();
      // Zoom-tool drag box (screen px): a dashed rectangle showing the zoom target.
      const zb = zoomBoxRef.current;
      if (zb) {
        const x = Math.min(zb.start.x, zb.cur.x);
        const y = Math.min(zb.start.y, zb.cur.y);
        ctx.save();
        ctx.strokeStyle = zb.out ? "#e5484d" : "#00a2ff";
        ctx.fillStyle = zb.out ? "rgba(229,72,77,0.10)" : "rgba(0,162,255,0.10)";
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 3]);
        ctx.fillRect(x, y, Math.abs(zb.cur.x - zb.start.x), Math.abs(zb.cur.y - zb.start.y));
        ctx.strokeRect(x, y, Math.abs(zb.cur.x - zb.start.x), Math.abs(zb.cur.y - zb.start.y));
        ctx.restore();
      }
      // Search hits sit under the other aids (so rulers/crosshair stay legible)
      // but over the ghosts. Screen-px space, outside the rotation transform.
      const formsUi = useFormsUiStore.getState();
      paintFormFields(
        ctx,
        formFieldsRef.current,
        new Set(sheetsToDraw().map((sh) => sh.box.page)),
        {
          highlight: formsUi.highlightFields,
          editMode: formsUi.editFieldsMode,
          showTabOrder: formsUi.showTabOrder,
          hoveredId: hoverFormFieldRef.current,
          selectedId: formsUi.selected?.docId === docIdRef.current ? formsUi.selected.id : null,
          selectedIds: formsUi.selected?.docId === docIdRef.current ? formsUi.selectedIds : [],
          guides: formsUi.activeGuides,
          warnings: formsUi.fieldWarnings[docIdRef.current],
          uiPatches: formsUi.fieldUiPatches[docIdRef.current],
          pulseRequired: formsUi.requiredPulseTick > 0,
          drag: formDragRef.current ? { fieldId: formDragRef.current.field.id, rect: formDragRef.current.rect } : null,
          canonToScreen,
        },
      );
      paintEditableImages(ctx, docIdRef.current, new Set(sheetsToDraw().map((sh) => sh.box.page)), canonToScreen);
      paintEditableVectors(ctx, docIdRef.current, new Set(sheetsToDraw().map((sh) => sh.box.page)), canonToScreen);
      paintReadingOrder(
        ctx,
        docIdRef.current,
        new Set(sheetsToDraw().map((sh) => sh.box.page)),
        canonToScreen,
        readingOrderDragRef.current,
      );
      drawSignatureFields(ctx);
      drawHyperlinks(ctx);
      // Track 2: Live Auto-Room candidate ghost overlay on canvas while reviewing proposals.
      const aiOv = aiOverlayRef.current;
      if (aiOv.proposals.length > 0) {
        const curPg = pageIndexRef.current;
        for (const rm of aiOv.proposals) {
          if (rm.page !== curPg || rm.polygon.length < 3) continue;
          const isHov = aiOv.hoveredRoomId === rm.id;
          ctx.save();
          ctx.beginPath();
          let sxSum = 0;
          let sySum = 0;
          rm.polygon.forEach((pt, idx) => {
            const sp = canonToScreen(pt.x, pt.y, curPg);
            sxSum += sp.x;
            sySum += sp.y;
            if (idx === 0) ctx.moveTo(sp.x, sp.y);
            else ctx.lineTo(sp.x, sp.y);
          });
          ctx.closePath();
          ctx.fillStyle = isHov
            ? "rgba(37, 99, 235, 0.24)"
            : rm.selected
              ? "rgba(14, 165, 233, 0.10)"
              : "rgba(148, 163, 184, 0.06)";
          ctx.fill();
          ctx.strokeStyle = isHov ? "#2563eb" : rm.selected ? "#0ea5e9" : "#94a3b8";
          ctx.lineWidth = isHov ? 2.5 : 1.5;
          if (!isHov) ctx.setLineDash([5, 3]);
          ctx.stroke();
          if (isHov || rm.selected) {
            const cx = sxSum / rm.polygon.length;
            const cy = sySum / rm.polygon.length;
            ctx.setLineDash([]);
            ctx.font = "600 11px system-ui, sans-serif";
            const tw = ctx.measureText(rm.name).width;
            ctx.fillStyle = isHov ? "rgba(37, 99, 235, 0.92)" : "rgba(15, 23, 42, 0.78)";
            ctx.fillRect(cx - tw / 2 - 5, cy - 9, tw + 10, 18);
            ctx.fillStyle = "#ffffff";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(rm.name, cx, cy);
          }
          ctx.restore();
        }
      }
      // Track 2 (Leapfrog v3): Live glowing cyan hover preview for armed Vector Auto-Trace pick mode.
      const hvTrace = aiOv.vectorTraceArmed ? aiOv.hoveredVectorTrace : null;
      if (hvTrace && hvTrace.page === pageIndexRef.current && hvTrace.points.length >= 2) {
        const curPg = pageIndexRef.current;
        ctx.save();
        ctx.beginPath();
        let sxSum = 0;
        let sySum = 0;
        hvTrace.points.forEach((pt, idx) => {
          const sp = canonToScreen(pt.x, pt.y, curPg);
          sxSum += sp.x;
          sySum += sp.y;
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        if (hvTrace.recommendedKind === "area" && hvTrace.points.length >= 3) {
          ctx.closePath();
          ctx.fillStyle = "rgba(6, 182, 212, 0.14)";
          ctx.fill();
        }
        ctx.strokeStyle = "rgba(6, 182, 212, 0.32)";
        ctx.lineWidth = 7;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
        ctx.strokeStyle = "#06b6d4";
        ctx.lineWidth = 2.5;
        ctx.stroke();
        const cx = sxSum / hvTrace.points.length;
        const cy = sySum / hvTrace.points.length;
        const badge = `${hvTrace.recommendedKind === "area" ? "Area" : "Run"}: ${hvTrace.label}`;
        ctx.font = "600 11px system-ui, sans-serif";
        const tw = ctx.measureText(badge).width;
        ctx.fillStyle = "rgba(8, 145, 178, 0.94)";
        ctx.fillRect(cx - tw / 2 - 6, cy - 10, tw + 12, 20);
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(badge, cx, cy);
        ctx.restore();
      }
      // Track 3 (Wave 17): On-canvas Slip-Sheet Visual Diff Overlay & Clickable Re-Snap Drift Badges.
      slipSheetHitRectsRef.current = [];
      if (aiOv.slipSheetOverlayEnabled && aiOv.slipSheetResnapItems.length > 0) {
        const curPg = pageIndexRef.current;
        for (const item of aiOv.slipSheetResnapItems) {
          if (item.page !== curPg) continue;
          const m = item.updatedMarkup;
          const pts: Point[] =
            m.type === "length"
              ? [{ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 }]
              : "points" in m && Array.isArray(m.points)
                ? m.points
                : [];
          if (pts.length < 2) continue;
          ctx.save();
          ctx.beginPath();
          let sxSum = 0;
          let sySum = 0;
          pts.forEach((pt, idx) => {
            const sp = canonToScreen(pt.x, pt.y, curPg);
            sxSum += sp.x;
            sySum += sp.y;
            if (idx === 0) ctx.moveTo(sp.x, sp.y);
            else ctx.lineTo(sp.x, sp.y);
          });
          if (m.type === "area" && pts.length >= 3) {
            ctx.closePath();
            ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
            ctx.fill();
          }
          ctx.strokeStyle = "#10b981";
          ctx.lineWidth = 2.2;
          ctx.setLineDash([6, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
          const cx = sxSum / pts.length;
          const cy = sySum / pts.length;
          const pillText = `${item.label}: ${item.deltaLabel} · Re-Snap`;
          ctx.font = "600 11px system-ui, sans-serif";
          const tw = ctx.measureText(pillText).width;
          const bx = cx - tw / 2 - 7;
          const by = cy - 10;
          const bw = tw + 14;
          const bh = 20;
          ctx.fillStyle = "rgba(217, 119, 6, 0.94)";
          ctx.fillRect(bx, by, bw, bh);
          ctx.strokeStyle = "#fef3c7";
          ctx.lineWidth = 1;
          ctx.strokeRect(bx, by, bw, bh);
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(pillText, cx, cy);
          ctx.restore();
          slipSheetHitRectsRef.current.push({ markupId: item.markupId, x: bx, y: by, w: bw, h: bh });
        }
      }
      drawSearchHits(ctx);
      drawReplyIndicators(ctx);
      paintPunchPinIndicators(
        ctx,
        docIdRef.current,
        new Set(sheetsToDraw().map((sh) => sh.box.page)),
        canonToScreen,
      );
      // Live 60fps measurement HUD pill while dragging draw/measure tools (hidden when typed precision HUD is open).
      const liveStart = liveDrawStartRef.current;
      const liveCur = cursorCanonRef.current;
      const liveTool = useSceneStore.getState().activeTool;
      if (liveStart && liveCur && !precisionRef.current && !zoomBoxRef.current && !panning.current) {
        const dx = liveCur.x - liveStart.x;
        const dy = liveCur.y - liveStart.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 2) {
          const cal = useCalibrationStore.getState().resolve(docIdRef.current, pageIndexRef.current, liveStart);
          const units = useSettingsStore.getState().settings.units;
          const isAreaTool = liveTool === "rectangle" || liveTool === "ellipse" || liveTool === "area";
          const label = cal
            ? isAreaTool
              ? `${formatLength(Math.abs(dx), cal, units)} × ${formatLength(Math.abs(dy), cal, units)} · ${formatArea(Math.abs(dx * dy), cal, units)}`
              : `L ${formatLength(dist, cal, units)} · ΔX ${formatLength(Math.abs(dx), cal, units)} · ΔY ${formatLength(Math.abs(dy), cal, units)} · ${((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(1)}°`
            : isAreaTool
              ? `${Math.abs(dx).toFixed(1)} × ${Math.abs(dy).toFixed(1)} pt`
              : `L ${dist.toFixed(1)} pt · ΔX ${Math.abs(dx).toFixed(1)} · ΔY ${Math.abs(dy).toFixed(1)} · ${((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(1)}°`;
          const sp = canonToScreen(liveCur.x, liveCur.y, pageIndexRef.current);
          ctx.save();
          ctx.font = "600 11px system-ui, -apple-system, sans-serif";
          const tw = ctx.measureText(label).width;
          const pw = tw + 14;
          const ph = 20;
          const px = Math.min(Math.max(6, sp.x + 14), Math.max(6, ctx.canvas.width - pw - 6));
          const py = Math.min(Math.max(6, sp.y - 28), Math.max(6, ctx.canvas.height - ph - 6));
          ctx.fillStyle = "rgba(18, 22, 28, 0.88)";
          ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(px, py, pw, ph, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#f3f4f6";
          ctx.textBaseline = "middle";
          ctx.fillText(label, px + 7, py + ph / 2);
          ctx.restore();
        }
      }
      // View-only aids on top of the ghosts (screen-px space, outside rotation).
      drawViewportAids(ctx);
      // Live Prepress TAC heatmap & trap/knockout edge overlays (single downsample pass).
      const { tacOverlay, trapOverlay } = useAppStore.getState();
      if ((tacOverlay.enabled || trapOverlay.enabled) && stack.raster.width > 0 && stack.raster.height > 0) {
        const srcW = stack.raster.width;
        const srcH = stack.raster.height;
        const maxEdge = 384;
        const ds = Math.min(1, maxEdge / Math.max(srcW, srcH));
        const dw = Math.max(1, Math.round(srcW * ds));
        const dh = Math.max(1, Math.round(srcH * ds));
        const tmp = document.createElement("canvas");
        tmp.width = dw;
        tmp.height = dh;
        const tctx = tmp.getContext("2d", { willReadFrequently: true });
        if (tctx) {
          tctx.drawImage(stack.raster, 0, 0, dw, dh);
          const img = tctx.getImageData(0, 0, dw, dh);
          const combined = tacOverlay.enabled
            ? new Uint8ClampedArray(renderTacHeatmapOverlayRgba(img.data, dw, dh, tacOverlay.limitPct))
            : new Uint8ClampedArray(dw * dh * 4);
          if (trapOverlay.enabled) {
            const trap = renderTrapOverlayRgba(img.data, dw, dh, trapOverlay.thresholdPct);
            for (let off = 0; off < combined.length; off += 4) {
              const ta = (trap[off + 3] ?? 0) / 255;
              if (ta > 0) {
                const ba = (combined[off + 3] ?? 0) / 255;
                const outA = ta + ba * (1 - ta);
                combined[off] = Math.round(((trap[off] ?? 0) * ta + (combined[off] ?? 0) * ba * (1 - ta)) / outA);
                combined[off + 1] = Math.round(((trap[off + 1] ?? 0) * ta + (combined[off + 1] ?? 0) * ba * (1 - ta)) / outA);
                combined[off + 2] = Math.round(((trap[off + 2] ?? 0) * ta + (combined[off + 2] ?? 0) * ba * (1 - ta)) / outA);
                combined[off + 3] = Math.round(outA * 255);
              }
            }
          }
          tctx.putImageData(new ImageData(combined, dw, dh), 0, 0);
          ctx.save();
          ctx.drawImage(tmp, 0, 0, ctx.canvas.width / (window.devicePixelRatio || 1), ctx.canvas.height / (window.devicePixelRatio || 1));
          ctx.restore();
        }
      }
      /**
       * §H12 — other people, ON TOP OF EVERYTHING, and on the INTERACTION layer.
       *
       * ⚠⚠⚠ Not the markup layer: that one is what an export bakes into the
       * PDF, so a colleague's name and pointer would ship inside the drawing.
       * A cursor is a claim about *right now* (§H12.3, "ephemeral by design"),
       * which is the same reason search hits live here.
       *
       * ⚠ Last, so a cursor is never under a ruler or a snap marker. The thing
       * that moves is the thing a person tracks, and losing it behind a static
       * aid reads as the cursor having gone.
       */
      /* ⚠ The single-room session's peers AND, for a Huddle document, its room's — before
         2026-09-23 only the former was drawn, so nobody in a Huddle saw anybody's cursor. */
      const collabState = useCollabStore.getState();
      const peers = [
        ...(collabState.docId === docIdRef.current ? collabState.peers : []),
        ...huddlePeersFor(docIdRef.current),
        ...planroomPeersFor(docIdRef.current),
      ];
      if (peers.length > 0 && stack) {
        drawPeers(ctx, peers, {
          toScreen: (x, y, pg) => canonToScreen(x, y, pg),
          markups: useSceneStore.getState().scenes[docIdRef.current]?.markups ?? [],
          pages: sheetsToDraw().map((sh) => sh.box.page),
          view: stack.cssSize,
        });
      }
    });
  }

  useEffect(
    () => useAppStore.subscribe((state, prev) => {
      if (state.tacOverlay !== prev.tacOverlay || state.trapOverlay !== prev.trapOverlay) {
        drawGhostRef.current();
      }
    }),
    [],
  );

  drawMarkupsRef.current = drawMarkupsLayer;
  drawGhostRef.current = drawGhostLayer;
  revealRef.current = applyReveal;

  /**
   * Put every visible sheet's text overlay over its own raster, and take down
   * the overlays for sheets that are no longer drawn.
   *
   * Each host is laid out at scale 1 in its page's display space, so a
   * translate+scale lands it exactly on that page's raster — the translate is
   * the page's box origin, the same substitution `anchoredVp` makes for canvas
   * drawing.
   *
   * ⚠ Pruning is not tidiness. A pdf.js text layer is hundreds of absolutely
   * positioned spans; keeping one per page of a 300-sheet set would put a
   * six-figure number of nodes in the document, and every one of them is
   * selectable — so a Select All would reach text on sheets nobody can see.
   */
  const syncTextLayers = (vp: ViewportState) => {
    const container = containerRef.current;
    if (!container) return;
    const layout = pageStack();
    const wanted = new Set(sheetsToDraw().map((sh) => sh.box.page));
    for (const [pg, entry] of [...textHostsRef.current]) {
      if (wanted.has(pg)) continue;
      entry.handle?.cancel();
      entry.host.remove();
      textHostsRef.current.delete(pg);
    }
    for (const pg of wanted) {
      const box = pageBox(layout, pg);
      if (!box) continue;
      const host = ensureTextHost(pg);
      host.style.width = `${box.width}px`;
      host.style.height = `${box.height}px`;
      const ox = vp.offsetX + box.x * vp.scale;
      const oy = vp.offsetY + box.y * vp.scale;
      host.style.transform = `translate(${ox}px, ${oy}px) scale(${vp.scale})`;
    }
  };

  /**
   * The overlay for one page, creating and populating it on first sight.
   *
   * ⚠ The render is keyed by the host that asked for it: if that host has been
   * pruned (the page scrolled away) by the time pdf.js answers, the result is
   * dropped. The single-page version asked "is this still the page on screen?",
   * which in a column is the wrong question — several pages are legitimately
   * pending at once and that test would throw away all but one.
   */
  function ensureTextHost(pg: number): HTMLDivElement {
    const existing = textHostsRef.current.get(pg);
    if (existing) return existing.host;
    const host = document.createElement("div");
    host.className = "text-layer";
    host.dataset.page = String(pg);
    /*
   * ⚠⚠ **BOTH NAMES. pdf.js RENAMED THIS AND NOTHING COULD HAVE TOLD US.**
   *
   * 4.10.38 positions text spans with `var(--scale-factor)` — 13 uses, none of
   * the other name. 6.3.289 uses `var(--total-scale-factor)` — 10 uses, and
   * **zero** of the old one. Measured 2026-09-06 in both installed builds.
   *
   * The spans are laid out as `calc(<n>px * var(--total-scale-factor))`. An
   * UNDEFINED custom property makes the whole `calc()` invalid, so every span
   * computes to no size — and a DOM `Range` cannot span elements that occupy no
   * space. Text selection stops crossing the page gap.
   *
   * ⚠⚠⚠ **This is a STRING IN A CSS PROPERTY.** `tsc` cannot see it, no unit
   * test renders, and the audit weighs bytes. Two probes found it — and the
   * tell was that `probe-textdrag`'s CLEAN CONTROL drag failed too, which is
   * what separates this from the known selected-markup defect it sits beside.
   *
   * ⚠ Both are set because the value is identical and the cost is one line; the
   * old name keeps a 4.x checkout working if anyone bisects across the port.
   */
  host.style.setProperty("--scale-factor", "1");
  host.style.setProperty("--total-scale-factor", "1");
    // The tool decides whether the overlay takes the pointer at all; a host
    // created mid-gesture must arrive in the same state as its siblings.
    const tool = useSceneStore.getState().activeTool;
    host.classList.toggle("active", tool === "textselect" || isTextMarkTool(tool));
    containerRef.current?.appendChild(host);
    const record = { host, handle: null as TextLayerHandle | null };
    textHostsRef.current.set(pg, record);

    const rt = docRegistry.get(docIdRef.current);
    const entry = resolvePageEntry(docIdRef.current, pg);
    if (!rt || entry?.blank) return host; // a blank sheet has no selectable text
    const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
    void renderer
      .renderTextLayer(entry?.sourceIndex ?? pg, host, effectiveRotation(entry?.rotate))
      /*
       * ⚠⚠ THE CATCH IS BEFORE THE `.then`, AND THE POSITION IS THE WHOLE POINT.
       * Chained AFTER it — as this was until 2026-09-01 — the same handler
       * swallows two completely different things: the render failing, and a
       * **programming error inside the `.then` body**. A bug in
       * `syncTextLayers` would have stopped every text layer working with **no
       * error anywhere**, which is this file's own worst class.
       *
       * ⚠ MEASURED against the probe harness, which listens only to
       * Playwright's `pageerror` and asserts none fired in all 41 probes:
       *
       *   uncaught throw (the control) ............ pageerror YES
       *   unhandled Promise.reject ................ pageerror YES
       *   throw in `.then` with NO trailing catch . pageerror YES
       *   throw in `.then` WITH a trailing catch .. pageerror NO
       *
       * So this ordering costs nothing and moves a handler bug from invisible
       * to "every probe goes red".
       *
       * ⚠⚠ WHY THE RENDER FAILURE ITSELF STAYS SILENT, which is a decision and
       * not an oversight: what rejects here is `getPage` or `getTextContent` on
       * a page that will not parse. The consequence is that TEXT SELECTION does
       * not work on that one page — not lost data, not a wrong number — and a
       * banner per unparseable page in a 700-sheet set is the kind of warning
       * people learn to dismiss. ⚠ The sibling swallow in `PdfJsRenderer`'s
       * `renderTextLayer` covers a DIFFERENT case (a render cancelled because
       * the page changed) and says so at its own line; this one had said
       * nothing at all, which is how a decision nobody took looks exactly like
       * one somebody did.
       */
      .catch(() => null)
      .then((handle) => {
        if (!handle) return;
        if (textHostsRef.current.get(pg) !== record) {
          handle.cancel();
          return;
        }
        record.handle = handle;
        syncTextLayers(vpRef.current);
      });
    return host;
  }

  /**
   * Take every text overlay down, so the next sync rebuilds them.
   *
   * ⚠ Called when what the overlays SHOW changes rather than where they sit — a
   * page-model edit, a Rotate View, a document swap. Repositioning a stale host
   * is worse than having none: the spans are still the old sheet's, so the text
   * a click selects is text that is no longer on the page under it.
   */
  const dropTextLayers = () => {
    for (const { host, handle } of textHostsRef.current.values()) {
      handle?.cancel();
      host.remove();
    }
    textHostsRef.current.clear();
  };

  /** The page a text-layer node belongs to, from its host's own record. */
  function textPageOf(node: Node | null): number | null {
    const el = node ? (node.nodeType === 1 ? (node as Element) : node.parentElement) : null;
    const host = el?.closest?.(".text-layer") as HTMLElement | null | undefined;
    const pg = host?.dataset.page;
    return pg == null ? null : Number(pg);
  }

  const paintRaster = useCallback(() => {
    const stack = stackRef.current;
    if (!stack) return;
    const regions = Array.from(sharpRegionsRef.current.entries()).map(([page, raster]) => ({ page, raster }));
    stack.drawStack(sheetsToPaint(), vpRef.current, regions);
    ensureRasters();
  }, []);
  paintRasterRef.current = paintRaster;

  const releaseRegionBitmap = (r: RegionRaster | undefined) => {
    const bmp = r?.bitmap as HTMLCanvasElement | ImageBitmap | undefined;
    if (!bmp) return;
    if (typeof (bmp as ImageBitmap).close === "function") {
      try { (bmp as ImageBitmap).close(); } catch { /* ignore */ }
    } else if ("getContext" in bmp) {
      bmp.width = 0;
      bmp.height = 0;
    }
  };
  const clearSharpRegions = () => {
    for (const r of sharpRegionsRef.current.values()) releaseRegionBitmap(r);
    sharpRegionsRef.current.clear();
  };

  const sharpTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sharpSeq = useRef(0);
  const sharpInFlight = useRef(false);
  const scheduleSharp = useCallback(() => {
    if (sharpTimer.current) clearTimeout(sharpTimer.current);
    const run = () => {
      if (sharpInFlight.current) {
        sharpTimer.current = setTimeout(run, 80); // retry once the current render frees
        return;
      }
      const rt = docRegistry.get(docId);
      const stack = stackRef.current;
      if (!rt || !stack) return;
      const dpr = window.devicePixelRatio || 1;
      const layout = pageStack();
      const { w: cssW, h: cssH } = stack.cssSize;
      const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, v));
      const EPS = 0.5;

      const onScreenPages =
        layout.mode === "continuous"
          ? visiblePages(layout, visibleWindow(vpRef.current, cssH), 0)
          : layout.boxes.map((b) => b.page);
      const candidatePages: number[] = [];
      if (onScreenPages.includes(pageIndexRef.current)) candidatePages.push(pageIndexRef.current);
      for (const pg of onScreenPages) {
        if (!candidatePages.includes(pg) && candidatePages.length < 2) candidatePages.push(pg);
      }

      let dropped = false;
      for (const cachedPg of Array.from(sharpRegionsRef.current.keys())) {
        if (!candidatePages.includes(cachedPg)) {
          releaseRegionBitmap(sharpRegionsRef.current.get(cachedPg));
          sharpRegionsRef.current.delete(cachedPg);
          dropped = true;
        }
      }

      let nextJob: {
        idx: number;
        target: number;
        region: { x: number; y: number; w: number; h: number };
      } | null = null;

      for (const idx of candidatePages) {
        const box = pageBox(layout, idx);
        const cached = rt.pages.get(idx);
        const own = idx === shownPageRef.current ? pageRef.current : null;
        const page = isLiveRaster(cached) ? cached : isLiveRaster(own) ? own : undefined;
        if (!page) continue;
        const pageW = box ? box.width : page.width;
        const pageH = box ? box.height : page.height;
        const vp = box ? anchoredVp(box) : vpRef.current;
        const x0 = clamp((0 - vp.offsetX) / vp.scale, pageW);
        const x1 = clamp((cssW - vp.offsetX) / vp.scale, pageW);
        const y0 = clamp((0 - vp.offsetY) / vp.scale, pageH);
        const y1 = clamp((cssH - vp.offsetY) / vp.scale, pageH);
        if (x1 - x0 < 1 || y1 - y0 < 1) continue;
        const target = Math.min(MAX_RENDER_SCALE, Math.max(1, vp.scale * dpr));
        const baseScale = page.renderScale ?? 1;
        if (target <= baseScale * (1 + SHARP_TOLERANCE)) {
          const old = sharpRegionsRef.current.get(idx);
          if (sharpRegionsRef.current.delete(idx)) {
            releaseRegionBitmap(old);
            dropped = true;
          }
          continue;
        }
        const cur = sharpRegionsRef.current.get(idx);
        if (
          cur &&
          Math.abs(cur.renderScale - target) / target < SHARP_TOLERANCE &&
          cur.x <= x0 + EPS &&
          cur.y <= y0 + EPS &&
          cur.x + cur.w >= x1 - EPS &&
          cur.y + cur.h >= y1 - EPS
        ) {
          continue;
        }
        const visW = x1 - x0;
        const visH = y1 - y0;
        const effectiveTarget = Math.min(target, MAX_REGION_DIM / Math.max(visW, visH, 1));
        const budget = MAX_REGION_DIM / Math.max(effectiveTarget, 0.1);
        const rw = Math.min(pageW, Math.max(visW, Math.min(visW * REGION_MARGIN, budget)));
        const rh = Math.min(pageH, Math.max(visH, Math.min(visH * REGION_MARGIN, budget)));
        const cx = (x0 + x1) / 2;
        const cy = (y0 + y1) / 2;
        nextJob = {
          idx,
          target: effectiveTarget,
          region: {
            x: Math.min(Math.max(cx - rw / 2, 0), Math.max(0, pageW - rw)),
            y: Math.min(Math.max(cy - rh / 2, 0), Math.max(0, pageH - rh)),
            w: rw,
            h: rh,
          },
        };
        break;
      }

      if (dropped && !nextJob) {
        paintRaster();
        return;
      }
      if (!nextJob) return;
      const { idx, target, region } = nextJob;
      const entry = resolvePageEntry(docId, idx);
      if (entry?.blank) return; // a blank sheet has no detail to sharpen
      const src = entry?.sourceIndex ?? idx;
      const rot = effectiveRotation(entry?.rotate);
      const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
      if ("preferOffscreen" in renderer) {
        (renderer as { preferOffscreen: boolean }).preferOffscreen = Boolean(
          useSettingsStore.getState().settings.behavior.offscreenTileRender,
        );
      }
      const seq = ++sharpSeq.current;
      sharpAbortRef.current?.abort();
      const ac = new AbortController();
      sharpAbortRef.current = ac;
      sharpInFlight.current = true;
      void renderer
        .renderPageRegion(src, target, region, rot, entry?.crop, ac.signal)
        .then((r) => {
          sharpInFlight.current = false;
          if (sharpAbortRef.current === ac) sharpAbortRef.current = null;
          if (ac.signal.aborted || seq !== sharpSeq.current || docRegistry.get(docIdRef.current) !== rt) {
            releaseRegionBitmap(r);
            return;
          }
          releaseRegionBitmap(sharpRegionsRef.current.get(idx));
          sharpRegionsRef.current.set(idx, r);
          paintRaster();
          if (candidatePages.length > 1) {
            sharpTimer.current = setTimeout(run, 20);
          }
        })
        .catch(() => {
          sharpInFlight.current = false;
          if (sharpAbortRef.current === ac) sharpAbortRef.current = null;
        });
    };
    sharpTimer.current = setTimeout(run, SHARP_DEBOUNCE_MS);
  }, [docId, paintRaster]);

  /**
   * ── The LOUPE: a lens that follows the cursor ────────────────────────────
   *
   * The owner's ruling, 2026-09-07: a floating lens following the cursor, at a FIXED
   * magnification. The geometry is in `engine/render/loupe.ts` where a test can
   * reach it — this file is 4,875 lines and draws to a canvas, so a rectangle
   * computed in here is a rectangle no instrument can see.
   *
   * ⚠ It reuses `renderPageRegion`, the SAME call the deep-zoom deblur above
   * uses, rather than a second render path: it already renders an arbitrary
   * sub-rectangle at an arbitrary scale and already handles the cropped-page
   * origin shift. A parallel path would be a second chance to disagree about
   * where a region is.
   *
   * ⚠ `seq` guards a superseded render exactly as the sharp path does. The
   * cursor moves faster than a raster returns, and without it a slow render
   * lands after a fast one and the lens shows where the pointer USED to be.
   */
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeSeq = useRef(0);
  const [loupeAt, setLoupeAt] = useState<{ left: number; top: number } | null>(null);

  const drawLoupeScene = useCallback(
    (
      c: HTMLCanvasElement,
      ctx: CanvasRenderingContext2D,
      bitmap: CanvasImageSource | null,
      idx: number,
      region: { x: number; y: number; w: number; h: number },
      dispW: number,
      dispH: number,
      rot: PageRotation,
    ) => {
      ctx.clearRect(0, 0, c.width, c.height);
      if (bitmap) {
        ctx.drawImage(bitmap, 0, 0, c.width, c.height);
      } else {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, c.width, c.height);
      }

      const lScale = region.w > 0 ? c.width / region.w : 1;
      const loupeVp: ViewportState = {
        scale: lScale,
        offsetX: -region.x * lScale,
        offsetY: -region.y * lScale,
      };
      const sc = scene();
      const markups = resolveConnectors(sc.markups);
      const lm = layerMap(sc.layers);
      const behavior = useSettingsStore.getState().settings.behavior;
      const invert = behavior.invertPageColors;
      const hairline = behavior.disableLineWeights;
      const units = useSettingsStore.getState().settings.units;
      const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
      const docCal = useCalibrationStore.getState().ofDoc(docId);
      const wm = useWatermarkStore.getState().ofDoc(docId);
      const hf = useHeaderFooterStore.getState().ofDoc(docId);
      const { sw, sh } = sourceDims(dispW, dispH, rot);
      const aff = rotationAffine(loupeVp, rot, sw, sh);
      const byId = new Map(markups.map((m) => [m.id, m]));
      const resolveMarkup = (id: string) => byId.get(id);

      if (wm?.behind) {
        drawWatermarkCanvas(ctx, wm, idx, loupeVp, dispW, dispH, { invert });
      }

      // Highlight wash pass multiplied over the raster inside the lens.
      ctx.save();
      if (aff) ctx.transform(aff.a, aff.b, aff.c, aff.d, aff.e, aff.f);
      ctx.globalCompositeOperation = "multiply";
      for (const m of markups) {
        if (m.page !== idx || effectiveHidden(m, lm) || !hasWash(m)) continue;
        drawMarkup(ctx, m, loupeVp, sh, { pass: "wash", invert, hairline });
      }
      ctx.restore();

      // Ink pass for visible vector markups on the page.
      ctx.save();
      if (aff) ctx.transform(aff.a, aff.b, aff.c, aff.d, aff.e, aff.f);
      const countSeq = new Map<string, number>();
      for (const m of markups) {
        if (m.page !== idx || effectiveHidden(m, lm)) continue;
        let countIndex: number | undefined;
        if (m.type === "count") {
          const n = (countSeq.get(m.subject) ?? 0) + 1;
          countSeq.set(m.subject, n);
          countIndex = n;
        }
        const labelText = measureLabelText(m, docCal, units);
        const legend =
          m.type === "legend"
            ? resolveLegend(m, markups, (p) => (docCal ? resolveCalibration(docCal, p) : undefined), units, assemblies)
            : undefined;
        drawMarkup(ctx, m, loupeVp, sh, {
          pass: "ink",
          measureLabel: labelText?.value,
          segmentLabels: labelText?.segments,
          countIndex,
          invert,
          hairline,
          resolveMarkup,
          legend,
        });
      }
      ctx.restore();

      if (hf) {
        drawHeaderFooterCanvas(ctx, hf, headerCtxFor(docId)(idx), loupeVp, dispW, dispH, { invert });
      }
      if (wm && !wm.behind) {
        drawWatermarkCanvas(ctx, wm, idx, loupeVp, dispW, dispH, { invert });
      }
    },
    [docId],
  );

  const scheduleLoupe = useCallback(
    (sx: number, sy: number) => {
      const page = pageRef.current;
      const rt = docRegistry.get(docId);
      if (!page || !rt) return setLoupeAt(null);
      const activeBox = pageBox(pageStack(), pageIndexRef.current);
      const vp = activeBox ? anchoredVp(activeBox) : vpRef.current;
      const dispW = activeBox ? activeBox.width : page.width;
      const dispH = activeBox ? activeBox.height : page.height;
      // Top-down page points, the space `renderPageRegion` wants — the same
      // conversion the sharp path uses, not `screenToPdf`'s canonical y-up.
      const px = (sx - vp.offsetX) / vp.scale;
      const py = (sy - vp.offsetY) / vp.scale;
      // ⚠ Off the sheet hides the lens rather than clamping to the nearest
      // corner: a lens showing a corner the cursor is not near is worse than no
      // lens, because it looks like it is working.
      if (px < 0 || py < 0 || px > dispW || py > dispH) return setLoupeAt(null);

      setLoupeAt({ left: sx + 18, top: sy + 18 });

      const region = loupeRegion(px, py, vp.scale, { width: dispW, height: dispH });
      const idx = pageIndexRef.current;
      const entry = resolvePageEntry(docId, idx);
      const rot = activeBox?.rotate ?? effectiveRotation(entry?.rotate);
      const seq = ++loupeSeq.current;
      if (entry?.blank) {
        requestAnimationFrame(() => {
          if (seq !== loupeSeq.current) return;
          const c = loupeCanvasRef.current;
          const ctx = c?.getContext("2d");
          if (!c || !ctx) return;
          drawLoupeScene(c, ctx, null, idx, region, dispW, dispH, rot);
        });
        return;
      }
      const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
      void renderer
        .renderPageRegion(
          entry?.sourceIndex ?? idx,
          loupeRenderScale(vp.scale),
          region,
          rot,
          entry?.crop,
        )
        .then((r) => {
          if (seq !== loupeSeq.current) return; // superseded by a later move
          const c = loupeCanvasRef.current;
          const ctx = c?.getContext("2d");
          if (!c || !ctx) return;
          drawLoupeScene(c, ctx, r.bitmap, idx, region, dispW, dispH, rot);
        })
        .catch(() => {
          /* a page that will not render leaves the previous frame; not fatal */
        });
    },
    [docId, drawLoupeScene],
  );

  // Leaving the tool must clear the lens, or it hangs on screen over a tool
  // that no longer has one.
  useEffect(() => {
    if (activeTool !== "loupe") setLoupeAt(null);
  }, [activeTool]);

  const updateScrollbarDom = useCallback((layout: PageLayout, vp: ViewportState) => {
    const bar = scrollbarRef.current;
    const thumb = scrollbarThumbRef.current;
    const stack = stackRef.current;
    if (!bar || !thumb || !stack) return;
    const metrics = computeScrollbar(layout, vp, { width: stack.cssSize.w, height: stack.cssSize.h });
    bar.style.display = metrics.visible ? "block" : "none";
    if (metrics.visible) {
      thumb.style.height = `${metrics.thumbHeight}px`;
      thumb.style.transform = `translateY(${metrics.thumbTop}px)`;
    }
  }, []);

  const commit = useCallback(
    (vp: ViewportState) => {
      if (interactiveRafRef.current != null) {
        cancelAnimationFrame(interactiveRafRef.current);
        interactiveRafRef.current = null;
        interactiveVpRef.current = null;
      }
      vpRef.current = vp;
      paintRaster();
      drawMarkupsRef.current();
      drawGhostRef.current();
      syncTextLayers(vp);
      scheduleSharp();
      syncDominantPage();
      updateScrollbarDom(pageStack(), vp);
      if (isActive()) {
        setViewport(vp);
        bus.emit("viewport:changed", vp);
      }
      if (!applyingSyncRef.current && syncModeRef.current !== "off") {
        const box = pageBox(pageStack(), pageIndexRef.current);
        const st = stackRef.current;
        if (box && st) {
          bus.emit("viewsync:leader", {
            paneId: paneIdRef.current,
            docId: docIdRef.current,
            page: pageIndexRef.current,
            viewport: toPageLocalViewport(vp, box),
            sheet: { width: box.width, height: box.height },
            surface: { width: st.cssSize.w, height: st.cssSize.h },
          });
        }
      }
    },
    [setViewport, scheduleSharp, paintRaster, updateScrollbarDom],
  );

  const scheduleInteractiveCommit = useCallback(
    (vp: ViewportState) => {
      interactiveVpRef.current = vp;
      if (interactiveRafRef.current != null) return;
      interactiveRafRef.current = requestAnimationFrame(() => {
        interactiveRafRef.current = null;
        const next = interactiveVpRef.current;
        interactiveVpRef.current = null;
        if (next) commit(next);
      });
    },
    [commit],
  );

  useEffect(() => {
    if (!panelApi) return;
    isPaneActiveRef.current = panelApi.isActive;
    if (panelApi.isActive) {
      useDocumentsStore.getState().setActivePane(panelApi.id);
      lastStorePageRef.current = pageIndexRef.current;
      useDocumentsStore.getState().setCurrentPage(docIdRef.current, pageIndexRef.current);
      setViewport(vpRef.current);
      bus.emit("viewport:changed", vpRef.current);
    }
    const disp = panelApi.onDidActiveChange((ev) => {
      isPaneActiveRef.current = ev.isActive;
      if (ev.isActive) {
        useDocumentsStore.getState().setActivePane(panelApi.id);
        lastStorePageRef.current = pageIndexRef.current;
        useDocumentsStore.getState().setCurrentPage(docIdRef.current, pageIndexRef.current);
        setViewport(vpRef.current);
        bus.emit("viewport:changed", vpRef.current);
      }
    });
    return () => disp.dispose();
  }, [panelApi, setViewport]);

  useEffect(() => {
    if (!isActiveDoc) return;
    setViewport(vpRef.current);
    bus.emit("viewport:changed", vpRef.current);
  }, [isActiveDoc, setViewport]);

  /**
   * Has this document's first raster been fitted yet? See {@link showPage} —
   * cleared by the self-load effect, which re-runs when the document changes.
   */
  const didFitRef = useRef(false);

  const showPage = useCallback(
    (page: RenderedPage) => {
      pageRef.current = page;
      shownPageRef.current = pageIndexRef.current;
      if (useSceneStore.getState().activeTool === "editimage") {
        const eis = useEditImageStore.getState();
        if (eis.docId !== docIdRef.current || eis.page !== pageIndexRef.current) {
          void scanDocumentImages(docIdRef.current, pageIndexRef.current);
        }
      }
      if (useSceneStore.getState().activeTool === "editvectors") {
        const evs = useEditVectorStore.getState();
        if (evs.docId !== docIdRef.current || evs.page !== pageIndexRef.current) {
          void scanDocumentVectors(docIdRef.current, pageIndexRef.current);
        }
      }
      if (useReadAloudStore.getState().readingOrderVisible) {
        void loadReadingOrderForPage(docIdRef.current, pageIndexRef.current);
      }
      const stack = stackRef.current;
      if (!stack) return;
      const { w, h } = stack.cssSize;
      /**
       * ⚠ A page STEP no longer exists — the column already holds the next
       * sheet, so nothing has to keep a zoom across a raster swap. What is left
       * is the single-mode fit. In continuous mode this runs once, for the first
       * raster, before the sizes resolve; `scrollToActivePage` puts the reader
       * back on their page when they do.
       *
       * ## ⚠⚠ ONCE PER DOCUMENT, AND THE GUARD IS THE WHOLE POINT
       *
       * "This runs once, for the first raster" was the INTENT, and nothing
       * enforced it. Every re-render came through here and refitted, so any
       * operation that re-rasterises the page threw the reader's zoom and scroll
       * away. Reported against Apply Redactions (2026-09-08): purge at 158% and
       * the canvas lands at 49%, nowhere near the line you were working on.
       *
       * ⚠ The chain is worth writing down, because Apply Redactions is only the
       * MESSENGER: `replaceDocumentBytes` → `invalidatePageCaches` →
       * `pages:changed` → `load()` → here. `raster:invalidated` (a PDF-layer
       * toggle) and a page-order change take the same route, so a layer toggle
       * discarded the zoom too — nobody had reported that one yet.
       *
       * ▶ So it fits only when it has not yet fitted THIS document; otherwise it
       * repaints where the reader already is. `didFitRef` is cleared by the load
       * effect below, whose dependency is the document identity.
       *
       * ⚠ A fit the reader ASKED for is not this: View ▸ Fit Page / Fit Width
       * and the status-bar buttons commit their own fit and are unaffected.
       */
      const syncedVp = pendingSyncVpRef.current;
      if (syncedVp) {
        pendingSyncVpRef.current = null;
        applyingSyncRef.current = true;
        try {
          commit(syncedVp);
        } finally {
          applyingSyncRef.current = false;
        }
      } else if (didFitRef.current) {
        commit(vpRef.current); // repaint the new raster under the current view
      } else {
        didFitRef.current = true;
        commit(fitActivePage(fitPage) ?? fitPage(page.width, page.height, w, h));
      }
      syncTextLayers(vpRef.current); // the first raster may add a sheet
      // A queued flag jump / search hit for THIS page — now that the raster is
      // up and the fit above has run, it can be revealed on top of it.
      const pending = pendingRevealRef.current;
      if (pending && pending.page === pageIndexRef.current) {
        pendingRevealRef.current = null;
        revealRef.current(pending);
      }
    },
    [commit],
  );

  // Flag jumps + search hits: navigate within a page, queueing until that page
  // is loaded when it isn't the one on screen. The zoom is captured HERE (at
  // request time) so an "Inherit Zoom" jump can restore it after the load re-fits.
  useEffect(
    () =>
      bus.on("view:revealRect", (p) => {
        if (p.docId !== docIdRef.current) return;
        const req: RevealRequest = { ...p, scale: vpRef.current.scale };
        // ⚠ Only when the RASTER on screen is that page's — see `shownPageRef`. Otherwise it
        // waits for `showPage`, which applies it on the right sheet.
        if (p.page === pageIndexRef.current && shownPageRef.current === p.page && pageRef.current) revealRef.current(req);
        else pendingRevealRef.current = req;
      }),
    [],
  );

  // Cancel a pending sharp re-render / interactive rAF on unmount (avoid a late setstate/draw).
  useEffect(() => () => {
    if (sharpTimer.current) clearTimeout(sharpTimer.current);
    if (interactiveRafRef.current != null) cancelAnimationFrame(interactiveRafRef.current);
  }, []);

  // Mount canvas stack, resize observer, scene subscription.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const stack = new CanvasStack(container);
    stackRef.current = stack;
    stack.setPageFilter(
      useSettingsStore.getState().settings.behavior.invertPageColors,
      useSettingsStore.getState().settings.behavior.outputPreview ?? "none",
    );
    paintRaster();
    drawMarkupsRef.current();

    // Text-select overlays are created per visible page by `syncTextLayers`,
    // appended above the canvases imperatively (like the canvases) so React does
    // not fight over the container's children.

    const ro = new ResizeObserver(() => {
      stack.resize();
      paintRaster();
      drawMarkupsRef.current();
      drawGhostRef.current();
      updateScrollbarDom(pageStack(), vpRef.current);
      syncTextLayers(vpRef.current);
      scheduleSharp(); // viewport size changed → refresh the sharp region
    });
    ro.observe(container);
    const unsub = useSceneStore.subscribe(() => {
      // Cancel any in-progress shape when the active tool changes.
      const at = useSceneStore.getState().activeTool;
      if (at !== prevToolRef.current) {
        if (prevToolRef.current === "formfield") {
          disarmFieldPlacement();
          disarmSignPlacement();
        }
        getTool(prevToolRef.current).cancel();
        if (prevToolRef.current === "editimage" && at !== "editimage") {
          useEditImageStore.getState().clearActive();
        }
        if (prevToolRef.current === "editvectors" && at !== "editvectors") {
          useEditVectorStore.getState().clearActive();
        }
        prevToolRef.current = at;
        if (at === "editimage") {
          void scanDocumentImages(docIdRef.current, pageIndexRef.current);
        }
        if (at === "editvectors") {
          void scanDocumentVectors(docIdRef.current, pageIndexRef.current);
        }
        if (at !== "select") setFormEditor(null);
        drawGhostRef.current();
      }
      drawMarkupsRef.current();
    });
    const unsubEditImage = useEditImageStore.subscribe(() => drawGhostRef.current());
    const unsubEditVector = useEditVectorStore.subscribe(() => drawGhostRef.current());
    const unsubReadAloud = useReadAloudStore.subscribe(() => {
      if (useReadAloudStore.getState().readingOrderVisible) {
        void loadReadingOrderForPage(docIdRef.current, pageIndexRef.current);
      }
      drawGhostRef.current();
    });
    const unsubFormsUi = useFormsUiStore.subscribe((st) => {
      if (st.editFieldsMode) setFormEditor(null);
      drawGhostRef.current();
    });
    // Calibration regions (Viewports) are drawn on the markup layer — repaint
    // when they change.
    const unsubCal = useCalibrationStore.subscribe(() => {
      drawMarkupsRef.current();
      drawGhostRef.current(); // rulers are ticked in calibrated units
    });
    // ⚠⚠ Spaces are drawn on the markup layer too, so they need their own
    // subscription — the scene store never hears about them. Without this the
    // zone renderer works perfectly and a user drawing a Space sees nothing
    // until some unrelated edit repaints, which is defect 26's shape exactly
    // (an effect subscribed to one store while five others changed silently).
    const unsubSpaces = useSpacesStore.subscribe(() => drawMarkupsRef.current());
    // ⚠ Without this a region just dragged, or a colour just changed in the panel, would
    // appear only on the next unrelated repaint.
    const unsubStitch = useStitchStore.subscribe(() => drawMarkupsRef.current());
    const unsubParagraph = useEditParagraphStore.subscribe(() => drawMarkupsRef.current());
    const unsubHeaders = useHeaderFooterStore.subscribe(() => drawMarkupsRef.current());
    const unsubWatermark = useWatermarkStore.subscribe(() => drawMarkupsRef.current());

    return () => {
      unsub();
      unsubFormsUi();
      unsubCal();
      unsubSpaces();
      unsubStitch();
      unsubParagraph();
      unsubHeaders();
      unsubWatermark();
      unsubEditImage();
      unsubEditVector();
      unsubReadAloud();
      ro.disconnect();
      stack.destroy();
      stackRef.current = null;
      dropTextLayers();
    };
  }, []);

  // Dark-sheets + Output Preview: re-apply raster filter whenever toggles change,
  // and repaint the markup layer so its content ink re-inverts to stay legible.
  useEffect(() => {
    stackRef.current?.setPageFilter(invertPages, outputPreview);
    drawMarkupsRef.current();
  }, [invertPages, outputPreview]);

  // Rotate View: a turn changes the raster, the text layer AND the markup
  // affine, which is exactly what a cached raster can no longer satisfy — so
  // reuse the existing invalidation path rather than inventing a second one.
  useEffect(() => {
    if (!docId) return;
    bus.emit("raster:invalidated", { docId });
  }, [viewRotation, docId]);

  // Line weights are a pure repaint — geometry is unchanged, so the raster
  // cache stays valid and only the markup layer needs redrawing.
  // ⚠ View ▸ Show Spaces is the same shape: the zones live on the markup layer,
  // so toggling it must repaint or the menu item ticks and nothing changes.
  useEffect(() => {
    drawMarkupsRef.current();
  }, [noLineWeights, showSpaces]);

  // Warm the content-snap index as soon as snapping to content is switched on
  // (and whenever the page changes with it on). Building it lazily on the first
  // gesture meant that gesture silently didn't snap, which reads as the feature
  // being broken. A throwaway query at the origin is enough to trigger the
  // background build.
  useEffect(() => {
    if (!snapContent || !docId) return;
    contentPointsNear({ x: 0, y: 0 }, 1);
  }, [snapContent, docId, currentPageIdx]);

  // Viewport aids paint on canvas, which can't read CSS vars in its hot path —
  // snapshot the theme colors on mount + whenever the theme changes, then repaint.
  useEffect(() => {
    const refresh = () => {
      const cs = getComputedStyle(document.documentElement);
      const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
      aidThemeRef.current = {
        panel: v("--bg-panel", "#16181d"),
        elev: v("--bg-elev", "#1c1f26"),
        border: v("--border", "#2a2e37"),
        text: v("--text-dim", "#9aa0ab"),
        accent: v("--accent", "#ef4a4a"),
      };
      drawGhostRef.current();
    };
    refresh();
    return bus.on("theme:changed", refresh);
  }, []);

  /*
   * §141 / §1814 — place a LEGEND markup, centred on the sheet as a pasted image is, selected so
   * it can be dragged and resized at once. Its rows are never stored (`measure/legendMarkup.ts`).
   */
  useEffect(
    () =>
      bus.on("legend:place", ({ scope, toolSubjects, toolSetName }) => {
        const docId = docIdRef.current;
        if (!docId) return;
        const { sw, sh } = pageOrient();
        const width = Math.min(DEFAULT_LEGEND_BOX.width, sw * 0.6);
        const height = Math.min(DEFAULT_LEGEND_BOX.height, sh * 0.6);
        const settings = useSettingsStore.getState().settings;
        const style = resolveToolStyle(settings, "rectangle");
        const m: Markup = {
          id: newId(),
          page: pageIndexRef.current,
          layerId: scene().activeLayerId,
          ...style,
          // A legend's frame: a thin neutral line, whatever the rectangle tool is set to.
          strokeColor: "#555555",
          strokeWidth: 0.5,
          strokeOpacity: 1,
          fillColor: null,
          lineStyle: "solid",
          customLine: undefined,
          customHatch: undefined,
          author: currentAuthor(),
          createdAt: Date.now(),
          subject: "Legend",
          type: "legend",
          x: sw / 2 - width / 2,
          y: sh / 2 - height / 2,
          width,
          height,
          scope,
          title: scope === "toolset" && toolSetName ? `${toolSetName} legend` : "Legend",
          measurementsOnly: scope === "toolset",
          maxRows: 20,
          ...(scope === "toolset" ? { toolSubjects: [...(toolSubjects ?? [])], toolSetName: toolSetName ?? "" } : {}),
        } as Markup;
        history.execute(new AddMarkupCommand(docId, m));
        useSceneStore.getState().setSelection(docId, [m.id]);
        useSceneStore.getState().setActiveTool("select");
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /**
   * Repaint the interaction layer when any aid toggle / dimmer intensity changes.
   *
   * ⚠ `showReplyIndicators` belongs here for the same reason as its neighbours:
   * `drawReplyIndicators` reads the flag through `getState()` at paint time,
   * which is correct, but nothing else asks for a paint when the flag alone
   * changes.
   *
   * ⚠⚠ **It is NOT currently load-bearing, and that was checked rather than
   * assumed.** `probe-replyindicator.mjs` passes with this dependency removed,
   * because closing the Settings modal happens to force a repaint on its way
   * out. The line stays because that is an ACCIDENT of the modal — a toggle
   * reached any other way (a menu item, a shortcut, a macro) would leave the
   * badge on screen after its own setting was turned off. ⚠ Do not delete it on
   * the strength of a green probe; the probe cannot see this one.
   */
  useEffect(() => {
    drawGhostRef.current();
  }, [showRulers, rulerUnit, showCrosshair, crosshairColor, screenDim, showReplyIndicators, showLegend, showGrid]);

  /**
   * Repaint when a THREAD changes, so a reply posted in the Markups List marks
   * its markup on the sheet at once.
   *
   * ⚠ The scene store's own repaint covers geometry; a reply changes neither the
   * markup's bounds nor its style, so without this the badge count is stale
   * until the next pan — right after the one action most likely to change it.
   */
  useEffect(
    () =>
      useSceneStore.subscribe((s, prev) => {
        const now = s.scenes[docIdRef.current]?.markups;
        if (now !== prev.scenes[docIdRef.current]?.markups) drawGhostRef.current();
      }),
    [],
  );

  // Repaint when hyperlinks change, so a newly drawn one appears immediately.
  useEffect(
    () =>
      useLinksStore.subscribe((s, prev) => {
        if (s.byDoc !== prev.byDoc) drawGhostRef.current();
      }),
    [],
  );

  /**
   * Repaint when a peer moves.
   *
   * ⚠⚠ **`peers` is REPLACED on every presence frame, never mutated** —
   * `rosterFrom` builds a fresh array because the wire carries the whole roster
   * and absence is departure. So an identity check is the right one here, and
   * it fires about ten times a second while somebody is moving, which is the
   * rate `PRESENCE_MIN_INTERVAL_MS` exists to cap.
   */
  useEffect(
    () =>
      useCollabStore.subscribe((s, prev) => {
        if (s.peers !== prev.peers) drawGhostRef.current();
      }),
    [],
  );
  /* …and a Huddle room's peers, which live in the Huddle store — `rooms` is replaced on
     every presence frame too, so the identity check is the same one. */
  useEffect(
    () =>
      useHuddleStore.subscribe((s, prev) => {
        if (s.rooms !== prev.rooms) drawGhostRef.current();
      }),
    [],
  );
  /* …and Plan Room file-room peers so live cursors/selections repaint immediately. */
  useEffect(
    () =>
      usePlanroomStore.subscribe((s, prev) => {
        if (s.rooms !== prev.rooms) drawGhostRef.current();
      }),
    [],
  );

  /**
   * Tell the room what we have selected.
   *
   * ⚠⚠ **A SEPARATE SUBSCRIPTION FROM THE CURSOR, AND NOT ON POINTER MOVE.**
   * A selection changes on click, on Escape, on Select All, on a delete and on
   * an undo — most of which move no pointer at all. Folding it into
   * `onPointerMove` would have meant a colleague's highlight appearing only
   * once they happened to wiggle the mouse.
   *
   * ⚠ It sends the CURSOR too. `reportPresence` merges over the base presence,
   * not over the last one sent, so a selection-only report would blank the
   * cursor field and make the peer's pointer vanish until their next move.
   */
  useEffect(
    () =>
      useSceneStore.subscribe((s, prev) => {
        const now = s.scenes[docIdRef.current]?.selection;
        if (now === prev.scenes[docIdRef.current]?.selection) return;
        const c = lastCanonRef.current;
        const p = {
          page: pageIndexRef.current,
          selection: now ?? [],
          ...(c ? { cursor: { x: c.x, y: c.y } } : {}),
        };
        reportPresence(p);
        reportPresenceFor(docIdRef.current, p);
        reportPlanroomPresenceFor(docIdRef.current, p);
      }),
    [],
  );

  // Repaint when search results, visual hits/template/checks, or active hit change.
  useEffect(
    () =>
      useSearchStore.subscribe((s, prev) => {
        if (
          s.results !== prev.results ||
          s.visualResults !== prev.visualResults ||
          s.template !== prev.template ||
          s.checked !== prev.checked ||
          s.activeId !== prev.activeId ||
          s.mode !== prev.mode ||
          s.visualMinScore !== prev.visualMinScore ||
          s.hoveredVisualId !== prev.hoveredVisualId
        ) {
          drawGhostRef.current();
        }
      }),
    [],
  );

  // The overlay only captures the pointer (for text selection) under the Text
  // Select tool; otherwise it's click-through so drawing/pan/zoom work.
  useEffect(() => {
    // Text Select AND the text Highlight tool both drive the pdf.js text layer
    // (Highlight turns the text selection into highlight boxes on release).
    const on = activeTool === "textselect" || isTextMarkTool(activeTool);
    for (const { host } of textHostsRef.current.values()) host.classList.toggle("active", on);
  }, [activeTool]);

  /**
   * Every page's PRESENTED size, for the continuous column.
   *
   * ⚠⚠ **`pageSize` is cheap — no rasterization — which is the only reason
   * asking for all of them up front is reasonable.** A 300-sheet set is 300
   * `getPage` calls once per document, against 300 rasters that would not fit
   * in memory. The alternative, laying out from the sizes that happen to be
   * cached, was rejected in `stackSizesRef`'s own note: it shuffles the column
   * under the reader.
   *
   * ⚠ Kept OUT of `DocRuntime.pageSizes`. That cache is the Pages panel's and
   * holds each page at ITS rotation; these carry Rotate View as well, so the
   * same page has two legitimate answers and one map cannot hold both. Two
   * caches of the same call is cheaper than a wrong thumbnail.
   *
   * ⚠ Re-runs on a Rotate View change and on any page-model change (reorder,
   * insert, delete, rotate, crop) — each of those moves at least one box.
   */
  /**
   * §489 Show Cover Page changes the BOX LIST without changing any page size,
   * so nothing else invalidates the memo.
   *
   * ⚠⚠ Without this the toggle appears to do nothing until an unrelated change
   * (a scroll, a rotate, a document edit) happens to drop the cache — the exact
   * "menu item that silently no-ops" this tier keeps paying for. `commit`
   * repaints with the viewport unchanged.
   */
  useEffect(() => {
    layoutCacheRef.current = null;
    commit(vpRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCoverPage]);

  useEffect(() => {
    /**
     * ⚠⚠ **Every-page sizes are needed by any layout with more than ONE page,
     * not by continuous alone.** This read `pageViewMode !== "continuous"` and
     * cleared the cache — correct while `single` meant one page. §485
     * Side-by-Side is `single` mode laying out two, so it found no sizes, fell
     * back to the one-page list, and rendered a single sheet **with the menu
     * item checked and no error anywhere**. Caught by `probe-sidebyside.mjs`
     * measuring where the second page's ink was, not by any unit test: the
     * layout module was right, its caller simply never gave it the sizes.
     */
    if (pageViewMode !== "continuous" && !sideBySide) {
      const hadStack = stackSizesRef.current !== null || layoutCacheRef.current !== null;
      stackSizesRef.current = null;
      layoutCacheRef.current = null;
      if (hadStack) {
        const v = fitActivePage(fitPage);
        commit(v ?? vpRef.current);
      }
      return;
    }
    let cancelled = false;
    let version = 0;
    const fetchAll = () => {
      const rt = docRegistry.get(docId);
      const count = useDocumentsStore.getState().documents.find((d) => d.id === docId)?.pageCount ?? 0;
      if (!rt || count <= 0) return;
      const seq = ++version;
      void (async () => {
        const sizes: PageSize[] = new Array(count);
        const BATCH = 16;
        for (let start = 0; start < count; start += BATCH) {
          const end = Math.min(count, start + BATCH);
          const batch = await Promise.all(
            Array.from({ length: end - start }, async (_, offset) => {
              const i = start + offset;
              const entry = resolvePageEntry(docId, i);
              const rotate = effectiveRotation(entry?.rotate);
              if (entry?.blank) {
                const { width, height } = entry.blank;
                const turned = rotate === 90 || rotate === 270;
                return { width: turned ? height : width, height: turned ? width : height, rotate };
              }
              if (rotate === 0 && !entry?.crop) {
                const cachedSize = rt.pageSizes.get(i);
                if (cachedSize) return { width: cachedSize.width, height: cachedSize.height, rotate };
              }
              const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
              const size = await renderer
                .pageSize(entry?.sourceIndex ?? i, rotate, entry?.crop)
                .catch(() => null);
              if (!size) return null;
              if (rotate === 0 && !entry?.crop) {
                rt.pageSizes.set(i, { width: size.width, height: size.height });
              }
              return { width: size.width, height: size.height, rotate };
            }),
          );
          if (cancelled || seq !== version || batch.some((s) => s === null)) return;
          for (let offset = 0; offset < batch.length; offset++) {
            sizes[start + offset] = batch[offset]!;
          }
        }
        if (cancelled || seq !== version) return;
        stackSizesRef.current = { docId, version: seq, sizes };
        layoutCacheRef.current = null;
        scrollToActivePage();
        commit(vpRef.current);
      })();
    };
    fetchAll();
    const unsubPages = bus.on("pages:changed", ({ docId: id }) => {
      if (id !== docId) return;
      stackSizesRef.current = null;
      layoutCacheRef.current = null;
      fetchAll();
    });
    const unsubDocs = useDocumentsStore.subscribe(() => {
      const count = useDocumentsStore.getState().documents.find((d) => d.id === docId)?.pageCount ?? 0;
      if (count > 0 && stackSizesRef.current?.sizes.length !== count) fetchAll();
    });
    return () => {
      cancelled = true;
      unsubPages();
      unsubDocs();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, pageViewMode, sideBySide, viewRotation]);

  /**
   * Keep the sync mode ref fed from settings.
   *
   * ⚠ Subscribed here and READ from a ref on the commit path: the commit runs
   * per frame and must see the mode as of now, while this effect is the only
   * thing that needs to re-run when the menu changes it.
   */
  const viewSyncSetting = useSettingsStore((st) => st.settings.behavior.viewSync);
  const viewSyncOffsets = useViewSyncStore((st) => st.offsets);
  const viewSyncAlignByLabel = useViewSyncStore((st) => st.alignByLabel);
  useEffect(() => {
    syncModeRef.current = viewSyncSetting;
    syncOffsetsRef.current = viewSyncOffsets;
    syncAlignByLabelRef.current = viewSyncAlignByLabel;
    if (viewSyncSetting === "off") {
      setSyncCursor(null);
      return;
    }
    if (viewSyncAlignByLabel) {
      void ensurePageLabels(docIdRef.current);
    }
    if (isActive()) {
      const box = pageBox(pageStack(), pageIndexRef.current);
      const st = stackRef.current;
      if (box && st) {
        bus.emit("viewsync:leader", {
          paneId: paneIdRef.current,
          docId: docIdRef.current,
          page: pageIndexRef.current,
          viewport: toPageLocalViewport(vpRef.current, box),
          sheet: { width: box.width, height: box.height },
          surface: { width: st.cssSize.w, height: st.cssSize.h },
        });
      }
    }
  }, [viewSyncSetting, viewSyncOffsets, viewSyncAlignByLabel]);

  useEffect(() => {
    return bus.on("viewsync:cursor", (msg) => {
      const mode = syncModeRef.current;
      if (mode === "off" || msg.paneId === paneIdRef.current) return;
      if ("clear" in msg) {
        setSyncCursor(null);
        return;
      }
      const layout = pageStack();
      const relOffset = computeRelativePageOffset(
        syncOffsetsRef.current[msg.docId] ?? 0,
        syncOffsetsRef.current[docIdRef.current] ?? 0,
      );
      const alignByLabel = syncAlignByLabelRef.current;
      let targetPage = pageIndexRef.current;
      if (mode === "document") {
        const pageCount = Math.max(1, layout.boxes.length);
        const sourceLabel = alignByLabel
          ? resolvePageLabel(msg.docId, msg.page, docRegistry.get(msg.docId)?.pageLabels)
          : null;
        const targetLabels = alignByLabel
          ? Array.from({ length: pageCount }, (_, i) =>
              resolvePageLabel(docIdRef.current, i, docRegistry.get(docIdRef.current)?.pageLabels),
            )
          : null;
        targetPage =
          resolveFollowerPage({
            mode,
            source: {
              page: msg.page,
              viewport: vpRef.current,
              sheet: { width: 1, height: 1 },
              surface: { width: 1, height: 1 },
            },
            target: {
              pageCount,
              sheet: { width: 1, height: 1 },
              surface: { width: 1, height: 1 },
            },
            pageOffset: relOffset,
            alignByLabel,
            sourceLabel,
            targetLabels,
          }) ?? pageIndexRef.current;
      }
      const box = pageBox(layout, targetPage);
      if (!box) {
        setSyncCursor(null);
        return;
      }
      const screen = pageToScreen(vpRef.current, layout, targetPage, msg.fx * box.width, msg.fy * box.height);
      setSyncCursor(screen ? { x: screen.x, y: screen.y } : null);
    });
  }, []);

  /**
   * §509/§511 — follow the leader pane.
   *
   * ⚠⚠ Ignores its OWN broadcast by pane id. Ignoring by `docId` instead would
   * be wrong in both directions: two panes of one document must still follow
   * each other's VIEW, and a pane must never follow itself.
   *
   * ⚠ `applyingSyncRef` is held across the apply so the resulting commit does
   * not re-broadcast — see `commit`.
   */
  useEffect(() => {
    return bus.on("viewsync:leader", (msg) => {
      const mode = syncModeRef.current;
      if (mode === "off" || msg.paneId === paneIdRef.current) return;
      const st = stackRef.current;
      const layout = pageStack();
      if (!st) return;
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docIdRef.current);
      const pageCount = doc?.pageCount ?? layout.boxes.length;
      const currentBox = pageBox(layout, pageIndexRef.current);
      if (!currentBox) return;
      const relOffset = computeRelativePageOffset(
        syncOffsetsRef.current[msg.docId] ?? 0,
        syncOffsetsRef.current[docIdRef.current] ?? 0,
      );
      const alignByLabel = syncAlignByLabelRef.current;
      const sourceLabel = alignByLabel
        ? resolvePageLabel(msg.docId, msg.page, docRegistry.get(msg.docId)?.pageLabels)
        : null;
      const targetLabels = alignByLabel
        ? Array.from({ length: pageCount }, (_, i) =>
            resolvePageLabel(docIdRef.current, i, docRegistry.get(docIdRef.current)?.pageLabels),
          )
        : null;
      const destPage =
        resolveFollowerPage({
          mode,
          source: msg,
          target: {
            pageCount,
            sheet: { width: currentBox.width, height: currentBox.height },
            surface: { width: st.cssSize.w, height: st.cssSize.h },
          },
          pageOffset: relOffset,
          alignByLabel,
          sourceLabel,
          targetLabels,
        }) ?? pageIndexRef.current;
      const destBox = pageBox(layout, destPage) ?? currentBox;
      const target = {
        pageCount,
        sheet: { width: destBox.width, height: destBox.height },
        surface: { width: st.cssSize.w, height: st.cssSize.h },
      };
      const localVp = followerViewport(mode, msg, target);
      if (!localVp) return;
      const rawStackedVp = fromPageLocalViewport(localVp, destBox);
      const nextVp =
        layout.mode === "continuous"
          ? clampPan(rawStackedVp, layout, { width: st.cssSize.w, height: st.cssSize.h })
          : rawStackedVp;
      applyingSyncRef.current = true;
      try {
        if (destPage !== pageIndexRef.current) {
          if (layout.mode === "continuous") {
            setActivePage(destPage);
            if (isActive()) {
              lastStorePageRef.current = destPage;
              useDocumentsStore.getState().setCurrentPage(docIdRef.current, destPage);
            }
            commit(nextVp);
          } else {
            pendingSyncVpRef.current = nextVp;
            if (isActive()) {
              lastStorePageRef.current = destPage;
              useDocumentsStore.getState().setCurrentPage(docIdRef.current, destPage);
            }
            loadPageRef.current?.(destPage);
          }
        } else {
          commit(nextVp);
        }
      } finally {
        applyingSyncRef.current = false;
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commit]);

  // Follow mode: mirror the Huddle presenter's zoom/pan viewport without counting it as a user gesture.
  useEffect(() => {
    return bus.on("viewport:applyPresenter", (msg) => {
      if (msg.docId !== docIdRef.current) return;
      const st = stackRef.current;
      const layout = pageStack();
      if (!st) return;
      const box = pageBox(layout, msg.page);
      let nextVp: ViewportState | null = null;
      if (msg.fit === "page" && box) {
        const target = layout.spread === 2 ? rowBounds(layout, box) : box;
        const f = fitPage(target.width, target.height, st.cssSize.w, st.cssSize.h);
        nextVp = { scale: f.scale, offsetX: f.offsetX - target.x * f.scale, offsetY: f.offsetY - target.y * f.scale };
      } else if (msg.fit === "width" && box) {
        const target = layout.spread === 2 ? rowBounds(layout, box) : box;
        const f = fitWidth(target.width, target.height, st.cssSize.w, st.cssSize.h);
        nextVp = { scale: f.scale, offsetX: f.offsetX - target.x * f.scale, offsetY: f.offsetY - target.y * f.scale };
      } else if (typeof msg.zoom === "number" && Number.isFinite(msg.zoom)) {
        const scale = clampScale(msg.zoom);
        const offsetX = typeof msg.x === "number" && Number.isFinite(msg.x) ? msg.x : vpRef.current.offsetX;
        const offsetY = typeof msg.y === "number" && Number.isFinite(msg.y) ? msg.y : vpRef.current.offsetY;
        const raw: ViewportState = { scale, offsetX, offsetY };
        nextVp = layout.mode === "continuous" ? clampPan(raw, layout, { width: st.cssSize.w, height: st.cssSize.h }) : raw;
      }
      if (!nextVp) return;
      applyingSyncRef.current = true;
      try {
        if (msg.page !== pageIndexRef.current && layout.mode !== "continuous") {
          pendingSyncVpRef.current = nextVp;
          if (isActive()) {
            lastStorePageRef.current = msg.page;
            useDocumentsStore.getState().setCurrentPage(docIdRef.current, msg.page);
          }
          loadPageRef.current?.(msg.page);
        } else {
          if (msg.page !== pageIndexRef.current && layout.mode === "continuous") {
            setActivePage(msg.page);
            if (isActive()) {
              lastStorePageRef.current = msg.page;
              useDocumentsStore.getState().setCurrentPage(docIdRef.current, msg.page);
            }
          }
          commit(nextVp);
        }
      } finally {
        applyingSyncRef.current = false;
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commit]);

  // Self-load: render this document's current page from the registry (cached
  // raster if available) and fit it. Also re-renders when the document navigates
  // to another page (documentsStore.currentPage).
  useEffect(() => {
    let cancelled = false;
    // ⚠ A DIFFERENT document (or a remount) gets its one fit — see `showPage`.
    didFitRef.current = false;
    const load = (idx: number) => {
      const rt = docRegistry.get(docId);
      if (!rt) {
        pageRef.current = null;
        shownPageRef.current = null;
        pageIndexRef.current = idx;
        stackRef.current?.drawStack([], vpRef.current);
        drawMarkupsRef.current();
        return;
      }
      pageIndexRef.current = idx;
      // Resolve the LOGICAL page index → its source page + rotation via the
      // page-order model (reorder/insert/delete/rotate live there, not in the
      // source PDF). Rasters are cached by logical index and cleared wholesale on
      // a page-model change (bus "pages:changed"), so the key stays simple.
      const entry = resolvePageEntry(docId, idx);
      const cached = rt.pages.get(idx);
      if (isLiveRaster(cached)) {
        showPage(cached);
        return;
      }
      if (entry?.blank) {
        // An inserted blank sheet has no source page — synth a white raster.
        const p = makeBlankPage(entry.blank.width, entry.blank.height, window.devicePixelRatio || 1);
        if (cancelled || pageIndexRef.current !== idx) return;
        rt.pages.set(idx, p);
        showPage(p);
        return;
      }
      const src = entry?.sourceIndex ?? idx;
      const rot = effectiveRotation(entry?.rotate);
      const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
      pageLoadAbortRef.current?.abort();
      const ac = new AbortController();
      pageLoadAbortRef.current = ac;
      // Base raster at device-pixel density (renderPage caps huge sheets), so
      // fit/moderate zoom is crisp without a region overlay; deep zoom layers one on.
      void renderer
        .renderPage(src, window.devicePixelRatio || 1, rot, { crop: entry?.crop, signal: ac.signal })
        .then((p) => {
          if (pageLoadAbortRef.current === ac) pageLoadAbortRef.current = null;
          if (cancelled || ac.signal.aborted || pageIndexRef.current !== idx) return;
          const existing = rt.pages.get(idx);
          if (isLiveRaster(existing)) {
            showPage(existing);
            return;
          }
          rt.pages.set(idx, p);
          showPage(p);
        })
        .catch((err) => {
          if (pageLoadAbortRef.current === ac) pageLoadAbortRef.current = null;
          if (err instanceof DOMException && err.name === "AbortError") return;
        });
    };
    loadPageRef.current = load;
    const pageOf = () =>
      useDocumentsStore.getState().documents.find((d) => d.id === docId)?.currentPage ?? 0;
    load(pageOf());
    lastStorePageRef.current = pageOf();
    const unsub = useDocumentsStore.subscribe(() => {
      if (panelApi && !isActiveRef.current()) return;
      const idx = pageOf();
      if (scrollMode() === "continuous") {
        /**
         * ⚠⚠ In a column, "go to page 4" is a SCROLL, not a raster swap — and
         * this is the branch that stops `load` re-fitting the viewport to one
         * page on every unrelated store change. The active page drifts with the
         * pointer here, so the trigger has to be the STORE's value changing;
         * comparing against `pageIndexRef` would fire on a hover.
         */
        if (idx === lastStorePageRef.current) return;
        lastStorePageRef.current = idx;
        setActivePage(idx);
        /**
         * ⚠⚠ **"Go to page N" is a no-op when N is already the page you are
         * looking at**, and that state test is what makes this safe — not a
         * flag held across the write.
         *
         * This pane PUBLISHES the dominant page as the reader scrolls, so every
         * scroll comes straight back here as "the user asked for page N". The
         * first version guarded it with a boolean set around `setCurrentPage`,
         * which is a bet that the store notifies synchronously. Measured: a
         * cursor-anchored zoom into page 2 was **re-scrolled to page 2's top the
         * moment page 2 became dominant** — the anchor held, and then something
         * else moved the column 555 px. A guard about timing cannot see that; a
         * guard about state cannot miss it.
         */
        const st = stackRef.current;
        const layout = pageStack();
        const showing =
          st && layout.mode === "continuous"
            ? dominantPage(layout, visibleWindow(vpRef.current, st.cssSize.h))
            : null;
        if (showing === idx) return;
        const vp = scrollToPageVp(idx);
        if (vp) commit(vp);
        return;
      }
      lastStorePageRef.current = idx;
      if (idx !== pageIndexRef.current) load(idx);
    });
    // The content-snap index belongs to one page's geometry, so any page change
    // must drop it or snapping would latch onto the previous sheet's lines.
    const unsubContent = useDocumentsStore.subscribe(() => {
      const idx = pageOf();
      if (contentIndexRef.current && contentIndexRef.current.page !== idx) {
        contentIndexRef.current = null;
      }
    });
    // A PDF layer (OCG) toggle makes cached rasters stale — drop this doc's
    // rendered-page cache and re-render the visible page with the new config.
    const unsubRaster = bus.on("raster:invalidated", ({ docId: id }) => {
      if (id !== docId) return;
      rasterQueueRef.current.cancelAll();
      docRegistry.get(docId)?.pages.clear();
      sharpAbortRef.current?.abort();
      clearSharpRegions(); // bitmaps reflect the old OCG state
      load(pageOf());
    });
    const loadSigWidgets = async () => {
      const rt = docRegistry.get(docId);
      if (!rt) {
        sigFieldsRef.current = [];
        return;
      }
      try {
        const widgets = await readSignatureWidgets(rt.pdfBytes.slice(0));
        if (cancelled) return;
        const geomCache = new Map<number, { box: { x0: number; y0: number; x1: number; y1: number }; rotate: 0 | 90 | 180 | 270 }>();
        const mapped: typeof sigFieldsRef.current = [];
        for (const w of widgets) {
          if (!w.rect) continue;
          const rw = Math.abs(w.rect[2] - w.rect[0]);
          const rh = Math.abs(w.rect[3] - w.rect[1]);
          if (rw <= 1 || rh <= 1) continue;
          const model = usePageModelStore.getState().modelOf(docId);
          const logicalPages = model.length
            ? model
                .map((ent, idx) => (ent.source === SELF_SOURCE && !ent.blank && ent.sourceIndex === w.page ? idx : -1))
                .filter((idx) => idx >= 0)
            : [w.page];
          if (!logicalPages.length) continue;
          let geom = geomCache.get(w.page);
          if (!geom) {
            geom = (await rt.renderer.pageGeometry?.(w.page)) ?? { box: { x0: 0, y0: 0, x1: 0, y1: 0 }, rotate: 0 };
            geomCache.set(w.page, geom);
          }
          const m = userToCanonical(geom.box, geom.rotate);
          const a = applyMatrix(m, w.rect[0], w.rect[1]);
          const b = applyMatrix(m, w.rect[2], w.rect[3]);
          for (const logicalPage of logicalPages) {
            mapped.push({
              fieldName: w.fieldName,
              page: logicalPage,
              required: w.required,
              signed: w.signed,
              x: Math.min(a.x, b.x),
              y: Math.min(a.y, b.y),
              width: Math.abs(b.x - a.x),
              height: Math.abs(b.y - a.y),
            });
          }
        }
        if (cancelled) return;
        sigFieldsRef.current = mapped;
        drawGhostRef.current();
      } catch {
        sigFieldsRef.current = [];
      }
    };
    const loadFormFields = async () => {
      const rt = docRegistry.get(docId);
      if (!rt) {
        formFieldsRef.current = [];
        useFormsUiStore.getState().setDocFields(docId, []);
        return;
      }
      try {
        const prev = formFieldsRef.current;
        const count = usePageModelStore.getState().countOf(docId) || rt.renderer.pageCount();
        const pages = Array.from({ length: count }, (_, i) => i);
        const [scannedRaw, actions, buttonJsMap, docScripts] = await Promise.all([
          scanFormFields(docId, pages),
          readFieldActions(rt.pdfBytes.slice(0)),
          readButtonActionJs(rt.pdfBytes.slice(0)),
          readDocumentScripts(rt.pdfBytes.slice(0)),
        ]);
        const scanned = scannedRaw.map((field) => {
          const spec = actions.get(field.name);
          const bJs = field.type === "button" ? buttonJsMap[field.name] : undefined;
          return spec || bJs
            ? {
                ...field,
                ...(spec?.format ? { format: spec.format } : {}),
                ...(spec?.calc ? { calc: spec.calc } : {}),
                ...(spec?.keystrokeJs ? { keystrokeJs: spec.keystrokeJs } : {}),
                ...(spec?.formatJs ? { formatJs: spec.formatJs } : {}),
                ...(spec?.validateJs ? { validateJs: spec.validateJs } : {}),
                ...(spec?.calculateJs ? { calculateJs: spec.calculateJs } : {}),
                ...(bJs ? { buttonJs: bJs } : {}),
              }
            : field;
        });
        if (cancelled) return;
        docScriptsRef.current = docScripts.map((d) => d.script);
        const curSel = useFormsUiStore.getState().selected;
        if (curSel?.docId === docId && !scanned.some((f) => f.id === curSel.id)) {
          const old = prev.find((f) => f.id === curSel.id);
          const match = old && scanned.find((f) => f.name === old.name && (f.widgetIndex ?? 0) === (old.widgetIndex ?? 0));
          useFormsUiStore.getState().setSelectedField(docId, match?.id ?? null);
        }
        formFieldsRef.current = scanned;
        useFormsUiStore.getState().setDocFields(docId, scanned);
        drawGhostRef.current();
      } catch {
        formFieldsRef.current = [];
        useFormsUiStore.getState().setDocFields(docId, []);
      }
    };
    void loadSigWidgets();
    void loadFormFields();
    if (!openActionDocsRef.current.has(docId)) {
      openActionDocsRef.current.add(docId);
      const openRt = docRegistry.get(docId);
      if (openRt) {
        void import("../engine/forms/docScripts")
          .then(({ runDocTriggerJs }) => runDocTriggerJs(openRt.pdfBytes.slice(0), "OpenAction"))
          .then(async (res) => {
            if (!cancelled && res.ran) {
              if (res.applied.length > 0) {
                await replaceDocumentBytes(docId, res.bytes);
              }
              if (res.alerts.length > 0) {
                useAppStore.getState().setNotice?.(res.alerts.join(" · "));
              }
            }
          })
          .catch(() => { /* ignore non-critical open-action failure */ });
      }
    }
    const unsubBytes = bus.on("document:bytesChanged", ({ docId: id }) => {
      if (id === docId) {
        void loadSigWidgets();
        void loadFormFields();
        useReadAloudStore.getState().clearDocBlocks(docId);
        if (useReadAloudStore.getState().readingOrderVisible) {
          void loadReadingOrderForPage(docId, pageIndexRef.current);
        }
        if (useSceneStore.getState().activeTool === "editimage") {
          void scanDocumentImages(docId, pageIndexRef.current);
        }
        if (useSceneStore.getState().activeTool === "editvectors") {
          void scanDocumentVectors(docId, pageIndexRef.current);
        }
      }
    });
    const unsubSigsChanged = bus.on("signatures:changed", ({ docId: id }) => {
      if (id === docId) {
        void loadSigWidgets();
        void loadFormFields();
      }
    });
    const unsubFieldPlaced = bus.on("forms:fieldPlaced", ({ docId: id, error }) => {
      if (id === docId && !error) {
        void loadSigWidgets();
        void loadFormFields();
      }
    });
    // The page-order model changed (reorder/insert/delete/rotate): a logical
    // index now maps to a different source/rotation, so every cached raster is
    // stale — drop them all and re-render the (clamped) current page.
    const unsubPages = bus.on("pages:changed", ({ docId: id }) => {
      if (id !== docId) return;
      rasterQueueRef.current.cancelAll();
      docRegistry.get(docId)?.pages.clear();
      sharpAbortRef.current?.abort();
      clearSharpRegions();
      // A logical index now maps to different source geometry.
      contentIndexRef.current = null;
      void loadFormFields();
      useReadAloudStore.getState().clearDocBlocks(docId);
      if (useSceneStore.getState().activeTool === "editimage") {
        void scanDocumentImages(docId, pageOf());
      }
      if (useSceneStore.getState().activeTool === "editvectors") {
        void scanDocumentVectors(docId, pageOf());
      }
      load(pageOf());
    });
    return () => {
      cancelled = true;
      loadPageRef.current = null;
      rasterQueueRef.current.cancelAll();
      sharpAbortRef.current?.abort();
      pageLoadAbortRef.current?.abort();
      clearSharpRegions();
      const curRt = docRegistry.get(docId);
      if (curRt?.pages instanceof PageRasterCache) curRt.pages.unpinPane(paneIdRef.current);
      unsub();
      unsubRaster();
      unsubPages();
      unsubContent();
      unsubBytes();
      unsubSigsChanged();
      unsubFieldPlaced();
    };
  }, [docId, showPage]);

  // Wheel: Ctrl/Cmd => cursor-anchored zoom; else pan. Native, non-passive.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const behavior = useSettingsStore.getState().settings.behavior;
      const baseVp = interactiveVpRef.current ?? vpRef.current;
      const { dx, dy } = normalizeWheelDelta(e.deltaX, e.deltaY, e.deltaMode, rect.height);
      // Ctrl/Cmd always zooms; a plain wheel zooms too when the user opts in.
      const zoom = e.ctrlKey || e.metaKey || behavior.wheelZoomNoModifier;
      if (zoom) {
        const factor = Math.exp(-dy * 0.0025 * behavior.wheelZoomSpeed);
        scheduleInteractiveCommit(zoomAt(baseVp, e.clientX - rect.left, e.clientY - rect.top, factor));
        bus.emit("viewport:userGesture", { docId: docIdRef.current, kind: "zoom" });
      } else {
        const panned = pan(baseVp, -dx, -dy);
        const layout = pageStack();
        const stack = stackRef.current;
        scheduleInteractiveCommit(
          layout.mode === "continuous" && stack
            ? clampPan(panned, layout, { width: stack.cssSize.w, height: stack.cssSize.h })
            : panned,
        );
        bus.emit("viewport:userGesture", { docId: docIdRef.current, kind: "pan" });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [scheduleInteractiveCommit]);

  // Menu/chrome-driven viewport commands (View menu) — only for the active doc.
  useEffect(() => {
    return bus.on("view:command", (cmd) => {
      if (!isActive()) return;
      const stack = stackRef.current;
      if (!stack) return;
      const { w, h } = stack.cssSize;
      switch (cmd) {
        case "fit": {
          const v = fitActivePage(fitPage);
          if (v) commit(v);
          break;
        }
        case "fitWidth": {
          const v = fitActivePage(fitWidth);
          if (v) commit(v);
          break;
        }
        case "actualSize":
          if (pageRef.current) {
            const cur = vpRef.current;
            commit(zoomAt(cur, w / 2, h / 2, 1 / cur.scale));
          }
          break;
        case "zoomIn":
          commit(zoomAt(vpRef.current, w / 2, h / 2, 1.2));
          break;
        case "zoomOut":
          commit(zoomAt(vpRef.current, w / 2, h / 2, 1 / 1.2));
          break;
      }
    });
  }, [commit]);

  /*
   * §43.1.6 — the Measurements panel's Origin actions.
   *
   * They live HERE because the page box (its `/Rotate`, its source dims) is in the
   * layout this component builds, and "the lower left of the sheet" is a fact about
   * the rotated sheet the user is LOOKING AT — canonical space is unrotated, so on a
   * turned page the two name different corners and the arithmetic downstream stays
   * perfectly self-consistent about the wrong one.
   *
   * ⚠ The refusal is `originRefusal` — the SAME function and the same words the Set
   * Origin tool refuses with, in the same hint line. Two spellings of "this sheet has
   * no scale" is how one of them stops matching the check.
   *
   * ⚠⚠ Behind a REF, not captured by the effect. `pageStack()` reads this render's
   * scroll mode, orientation and spread; a `[]`-dep effect would hold the FIRST
   * render's, and would answer with the layout the document had when it opened —
   * which on a page rotated since is a corner that was right once. Same pattern as
   * `revealRef` / `drawMarkupsRef` above, for the same reason.
   */
  const originActionRef = useRef<(kind: "default" | "clear", p: { docId: string; page: number; regionId?: string }) => void>(
    () => {},
  );
  originActionRef.current = (kind, { docId, page, regionId }) => {
    if (docId !== docIdRef.current) return;
    const target = regionId ? { regionId } : { page };
    if (kind === "clear") {
      setOriginNotice(null);
      history.execute(new SetOriginCommand(docId, target, null));
      return;
    }
    const store = useCalibrationStore.getState();
    const region = regionId ? store.ofDoc(docId).regions.find((r) => r.id === regionId) : undefined;
    if (regionId && !region) return;
    const box = pageStack().boxes.find((b) => b.page === page);
    if (!box) return;
    /* ⚠ A Viewport's default is the corner of ITS OWN rect, at ITS OWN scale — never
       the page's. Mixing one level's origin with another's scale is exactly the
       coordinate §43.1.1 calls "neither". */
    const rect = region ? region.rect : { minX: 0, minY: 0, maxX: box.sourceWidth, maxY: box.sourceHeight };
    const cal = region ? region.calibration : store.resolve(docId, page);
    const origin = defaultOrigin(rect, box.rotate);
    const why = originRefusal(origin, cal ?? { scaleX: 0, scaleY: 0, isAnisotropic: false, unit: "foot" });
    if (why) {
      setOriginNotice(why);
      return;
    }
    setOriginNotice(null);
    history.execute(new SetOriginCommand(docId, target, origin));
  };
  useEffect(() => {
    const unsubDefault = bus.on("origin:setDefault", (p) => originActionRef.current("default", p));
    const unsubClear = bus.on("origin:clear", (p) => originActionRef.current("clear", p));
    return () => {
      unsubDefault();
      unsubClear();
    };
  }, []);

  // Repaint markups when the theme changes (selection color).
  useEffect(() => bus.on("theme:changed", () => drawMarkupsRef.current()), []);
  // Repaint once an image markup's bitmap finishes decoding.
  useEffect(() => onImageLoaded(() => drawMarkupsRef.current()), []);

  // Absolute zoom from the status-bar slider (active pane only).
  useEffect(() => {
    return bus.on("view:setZoom", (target) => {
      if (!isActive()) return;
      // Ignore a malformed payload so a bad zoom value can never poison the
      // viewport transform (which would surface as NaN in the zoom UI).
      if (typeof target !== "number" || !Number.isFinite(target)) return;
      const stack = stackRef.current;
      if (!stack) return;
      commit(zoomTo(vpRef.current, stack.cssSize.w / 2, stack.cssSize.h / 2, target));
    });
  }, [commit]);

  // Keyboard: pan(space), zoom, undo/redo, delete, tool activation (keymap.md).
  // Guarded so only the active document's viewport responds.
  useEffect(() => {
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);

    // Paste a clipboard image as an image markup, centred on the current page
    // (capped longest side; resize after). One undoable AddMarkupCommand.
    const pasteImageMarkup = (img: { src: string; w: number; h: number }) => {
      const docId = docIdRef.current;
      if (!docId) return;
      const cap = 240;
      const scale = Math.min(1, cap / Math.max(img.w, img.h)) || 1;
      const width = Math.max(8, img.w * scale);
      const height = Math.max(8, img.h * scale);
      const { sw, sh } = pageOrient();
      const settings = useSettingsStore.getState().settings;
      const m: Markup = {
        id: newId(),
        page: pageIndexRef.current,
        layerId: scene().activeLayerId,
        ...resolveToolStyle(settings, "image"),
        author: currentAuthor(),
        createdAt: Date.now(),
        subject: "Image",
        type: "image",
        src: img.src,
        x: sw / 2 - width / 2,
        y: sh / 2 - height / 2,
        width,
        height,
      };
      history.execute(new AddMarkupCommand(docId, m));
      useSceneStore.getState().setSelection(docId, [m.id]);
      useSceneStore.getState().setActiveTool("select");
    };

    const onKeyDown = (e: KeyboardEvent) => {
      /**
       * ⚠⚠ **`fileDialogShowing()` — a modal chooser owns the keyboard.**
       * `isTyping` only exempts events aimed at a text FIELD, so with a file row
       * selected instead (one click, the ordinary way to pick a file) every bare
       * letter still reached this map and switched the active tool, and Delete
       * fell into the branch above and deleted the selected markup in the
       * document *behind* the dialog. Driven: 74 markups, one Delete pressed
       * inside an open chooser, 73 left — with the canvas hidden the whole time.
       */
      const modalOpen = typeof document !== "undefined" && document.querySelector(".modal-backdrop") !== null;
      if (isTyping(e.target) || !isActive() || fileDialogShowing() || modalOpen) return;
      if (e.code === "Space") spaceHeld.current = true;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "F8" || e.key === "F10" || e.key === "F11")) {
        e.preventDefault();
        useSettingsStore.getState().update((s) => ({
          ...s,
          sketchToScale:
            e.key === "F8"
              ? { ...s.sketchToScale, ortho: !s.sketchToScale.ortho }
              : e.key === "F10"
                ? { ...s.sketchToScale, polarTracking: !s.sketchToScale.polarTracking }
                : { ...s.sketchToScale, objectTracking: !s.sketchToScale.objectTracking },
        }));
        return;
      }
      const id = docIdRef.current;

      /*
       * §138 — a digit, `@`, `d=` or `r=` typed mid-draw opens the precision
       * field. ⚠⚠ Guarded on `precisionAnchor()` returning a point, NOT on the
       * tool id: a tool that does not offer the feature returns null (or has no
       * such method) and the keystroke falls through to the shortcut map exactly
       * as before. Nothing had to be excluded by name.
       * ⚠ Before the shortcut map on purpose — `d` and `r` are tool letters, and
       * only a tool that is MID-DRAW claims them.
       */
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !precision) {
        const drawing = getTool(useSceneStore.getState().activeTool);
        const anchor = drawing.precisionAnchor?.() ?? null;
        /* ⚠ `<` and `-` join the set for §43.1: `<45` is Draft's angle override and a
           coordinate may be negative. Neither is bound in the keymap. */
        if (anchor && drawing.precisionCommit && /^[0-9@dr.'<-]$/.test(e.key)) {
          e.preventDefault();
          const scr = canonToScreen(anchor.x, anchor.y);
          setPrecision({ left: scr.x + 12, top: scr.y + 12, text: e.key, shift: e.shiftKey });
          return;
        }
        /*
         * §43.1 — NO shape in progress: a coordinate typed from the origin starts one.
         * ⚠⚠ Claimed only when ALL of these hold, so a digit over the sheet otherwise
         * still means what it meant: the armed tool can start from a typed point, the
         * pointer is over the page, and an origin is in force THERE (a region's inside
         * a Viewport, else the page's). Only the keys an absolute entry can begin with.
         */
        const at = cursorCanonRef.current;
        if (!anchor && at && drawing.precisionStart && drawing.precisionCommit && /^[0-9.-]$/.test(e.key)) {
          const origin = useCalibrationStore.getState().resolveOrigin(id, pageIndexRef.current, at);
          if (origin) {
            e.preventDefault();
            const scr = canonToScreen(at.x, at.y);
            setPrecision({ left: scr.x + 12, top: scr.y + 12, text: e.key, shift: e.shiftKey, startAt: at });
            return;
          }
        }
      }

      if (e.ctrlKey || e.metaKey) {
        const stack = stackRef.current;
        switch (e.key.toLowerCase()) {
          // ⚠ Routed, not `history.undo()`. The scope is whichever surface was
          // last changed or last touched — see `state/undoScopeStore.ts`.
          case "z":
            e.preventDefault();
            if (e.shiftKey) redoActive();
            else undoActive();
            break;
          case "y":
            e.preventDefault();
            redoActive();
            break;
          case "0":
            if (stack && pageRef.current) {
              e.preventDefault();
              commit(
                fitActivePage(fitPage) ?? fitPage(pageRef.current.width, pageRef.current.height, stack.cssSize.w, stack.cssSize.h),
              );
            }
            break;
          case "=":
          case "+":
            if (stack) {
              e.preventDefault();
              commit(zoomAt(vpRef.current, stack.cssSize.w / 2, stack.cssSize.h / 2, 1.2));
            }
            break;
          case "-":
            if (stack) {
              e.preventDefault();
              commit(zoomAt(vpRef.current, stack.cssSize.w / 2, stack.cssSize.h / 2, 1 / 1.2));
            }
            break;
          case "c": {
            const at = useSceneStore.getState().activeTool;
            const textSel = window.getSelection()?.toString() ?? "";
            if (at === "textselect" && textSel) {
              // Copy the selected PDF text. The text overlay is transparent and
              // sits above the canvas, so native copy is unreliable — write it
              // explicitly (keydown is a user gesture, localhost is secure).
              e.preventDefault();
              void navigator.clipboard?.writeText(textSel);
            } else if (scene().selection.length) {
              e.preventDefault();
              copySelection();
            }
            break;
          }
          case "x":
            // Text Select is read-only — don't cut markups while selecting text.
            if (useSceneStore.getState().activeTool !== "textselect" && scene().selection.length) {
              e.preventDefault();
              cutSelection();
            }
            break;
          case "v":
            e.preventDefault();
            // Shift = Paste in Place (original coords, no cascade). Otherwise prefer
            // a system-clipboard image (Bluebeam-style paste-image), falling back to
            // the markup clipboard when there's no image.
            if (e.shiftKey) {
              pasteInPlace();
            } else {
              void readClipboardImage().then((img) => {
                if (img) pasteImageMarkup(img);
                else paste();
              });
            }
            break;
          case "d":
            if (useSceneStore.getState().activeTool === "editvectors") {
              const st = useEditVectorStore.getState();
              const targets = st.vectors.filter((v) => st.selectedIds.includes(v.id) && !v.shared);
              if (targets.length > 0 && st.docId === id) {
                e.preventDefault();
                void runDuplicatePageVectors(id, targets);
              }
              break;
            }
            // Offset: duplicate the selection by a fixed cascade offset.
            if (scene().selection.length) {
              e.preventDefault();
              void conductor.dispatch("markup.duplicate", { docId: id });
            } else {
              // When nothing is duplicated, Ctrl/Cmd+D acts as Deselect for form fields / text selection.
              const hasFormSel = useFormsUiStore.getState().selected?.docId === id;
              const hasTextSel = !!window.getSelection()?.toString();
              if (hasFormSel || hasTextSel) {
                e.preventDefault();
                useFormsUiStore.getState().setSelectedField(id, null);
                setFormEditor(null);
                window.getSelection()?.removeAllRanges();
                drawGhostRef.current();
              }
            }
            break;
          case "g":
            // Group (⌘G) / Ungroup (⌘⇧G) the selection.
            e.preventDefault();
            void conductor.dispatch(e.shiftKey ? "markup.ungroup" : "markup.group", { docId: id });
            break;
          case "a":
            if (e.shiftKey) {
              // Deselect (⌘⇧A): markups, form fields, vector/image edits, and text selection.
              e.preventDefault();
              getTool(useSceneStore.getState().activeTool).cancel?.();
              useSceneStore.getState().setSelection(id, []);
              useFormsUiStore.getState().setSelectedField(id, null);
              setFormEditor(null);
              useEditVectorStore.getState().setSelectedIds([]);
              useEditImageStore.getState().setSelectedId(null);
              window.getSelection()?.removeAllRanges();
              drawGhostRef.current();
              break;
            }
            if (useSceneStore.getState().activeTool === "editvectors") {
              const st = useEditVectorStore.getState();
              if (st.docId === id && st.vectors.length > 0) {
                e.preventDefault();
                st.setSelectedIds(st.vectors.map((v) => v.id));
                drawGhostRef.current();
              }
              break;
            }
            // Select all markups on the current page (not while selecting text).
            if (useSceneStore.getState().activeTool !== "textselect") {
              e.preventDefault();
              void conductor.dispatch("selection.all", { docId: id });
            }
            break;
        }
        return;
      }

      const dir = nudgeDirectionFromKey(e.key);
      if (dir && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (useSceneStore.getState().activeTool === "editvectors") {
          const st = useEditVectorStore.getState();
          const targets = st.vectors.filter((v) => st.selectedIds.includes(v.id) && !v.shared);
          if (targets.length > 0 && st.docId === id) {
            e.preventDefault();
            const step = e.shiftKey ? 10 : 1;
            const { dx, dy } = nudgeDelta(dir, step, pageOrient().rotate);
            void runMovePageVectors(id, targets, dx, dy);
            return;
          }
        }
        const sc = scene();
        const readOnly = useReadOnlyStore.getState().docs[id];
        if (sc.selection.length > 0 && !readOnly) {
          const step = e.shiftKey ? 10 : 1;
          const { dx, dy } = nudgeDelta(dir, step, pageOrient().rotate);
          const { before, after } = nudgeMarkups(sc.markups, sc.selection, sc.layers, dx, dy);
          if (before.length > 0) {
            e.preventDefault();
            history.execute(new ModifyMarkupsCommand(id, before, after));
            return;
          }
        }
      }

      /**
       * Continuous mode: Up/Down (and Page Up/Down) scroll the COLUMN.
       *
       * ⚠⚠ This used to step a page at the sheet's edge, because there was only
       * ever one sheet to scroll within — `continuousNavRef` existed to carry
       * "keep the zoom, roll onto the next page's top" through the raster swap
       * that followed. In a real column the next page is already there, so the
       * whole mechanism is one clamped pan and the page number follows from
       * `dominantPage`.
       *
       * ⚠ Clamped to the STACK's extent, not to one page, and only downward
       * when the stack is taller than the pane — otherwise a short document
       * would be dragged to a "fully-down" offset above its own top.
       */
      const arrowNav = e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "PageDown" || e.key === "PageUp";
      if (arrowNav && scrollMode() === "continuous") {
        const stack = stackRef.current;
        const layout = pageStack();
        if (stack && layout.boxes.length) {
          e.preventDefault();
          const H = stack.cssSize.h;
          const vp = vpRef.current;
          const down = e.key === "ArrowDown" || e.key === "PageDown";
          const step = (e.key === "PageDown" || e.key === "PageUp" ? 0.9 : 0.3) * H;
          const next = pan(vp, 0, down ? -step : step);
          commit(clampPan(next, layout, { width: stack.cssSize.w, height: stack.cssSize.h }));
        }
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        if (useSceneStore.getState().activeTool === "editimage") {
          const st = useEditImageStore.getState();
          const selImg = st.selectedId ? st.images.find((im) => im.id === st.selectedId) : undefined;
          if (selImg && st.docId === id) {
            void runDeletePageImage(id, selImg);
          }
          return;
        }
        if (useSceneStore.getState().activeTool === "editvectors") {
          const st = useEditVectorStore.getState();
          const targets = st.vectors.filter((v) => st.selectedIds.includes(v.id) && !v.shared);
          if (targets.length > 0 && st.docId === id) {
            void runDeletePageVectors(id, targets);
          }
          return;
        }
        const ids = scene().selection;
        if (ids.length) history.execute(new DeleteMarkupsCommand(id, ids));
        return;
      }
      if (e.key === "Escape") {
        // Cancel active gesture/marquee, disarm Format Painter & Vector Trace, revert to Select, and clear all selections.
        if (aiOverlayRef.current.vectorTraceArmed) {
          void import("../state/aiPanelStore").then(({ useAiPanelStore }) => {
            useAiPanelStore.getState().setVectorTraceArmed(false);
          });
        }
        getTool(useSceneStore.getState().activeTool).cancel?.();
        useSceneStore.getState().setFormatBrush(null);
        useSceneStore.getState().setActiveTool("select");
        useSceneStore.getState().setSelection(id, []);
        useFormsUiStore.getState().setSelectedField(id, null);
        setFormEditor(null);
        useEditVectorStore.getState().setSelectedIds([]);
        useEditImageStore.getState().setSelectedId(null);
        window.getSelection()?.removeAllRanges();
        drawGhostRef.current();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        getTool(useSceneStore.getState().activeTool).complete?.(makeToolCtx());
        return;
      }
      /**
       * ## ⚠⚠⚠ TOOL ACTIVATION, RESOLVED FROM THE ONE KEYMAP
       *
       * Two hard-coded `Record<string, ToolId>` maps used to live here — a
       * bare-letter one and a Shift one — **a second copy of `toolList`'s own
       * `key:` field**, which is what every tooltip shows. Diffed 2026-09-08:
       *
       *     stamp   toolList = "M"   here = (nothing)
       *
       * **The Stamp tool advertised a shortcut that did nothing**, and no test
       * could see it: each copy was perfectly self-consistent and nothing
       * compared them. `keymap.md` calls itself the *"single source of truth for
       * keyboard shortcuts"* and no code had ever read it.
       *
       * ▶ `toolChords()` derives from `TOOL_GROUPS`, so a tool's key is declared
       * once — in the place that displays it — and `settings.shortcuts` can
       * override it. `keymap.test.ts` asserts no second copy comes back.
       *
       * ⚠ The Shift/bare split that `keymap.md` describes is not lost: it now
       * lives in the chords themselves (`Shift+L` vs `L`), which is where it was
       * always meant to be, rather than in two branches of a handler.
       */
      const chord = chordFromEvent(e);
      /**
       * ⚠ `chordIndex`, not `idForChord(effectiveChords(…))`: the latter is
       * `id → chord` and so can only reach the ONE key a tool ships with. The
       * user's added shortcuts (`settings.extraShortcuts`) are many-to-one by
       * nature, and this is the direction that can express them.
       */
      const st = useSettingsStore.getState().settings;
      const bound = chord
        ? (chordIndex(toolChords(), st.shortcuts, st.extraShortcuts).get(chord) ?? null)
        : null;
      if (bound) {
        // ⚠ `preventDefault` only when something is actually bound. Swallowing
        // every bare letter would break typing into any focused control that has
        // not already returned above.
        e.preventDefault();
        useSceneStore.getState().setActiveTool(bound as ToolId);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") spaceHeld.current = false;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [commit]);

  const docPoint = (e: ReactPointerEvent): Point | null => {
    const el = containerRef.current;
    const page = pageRef.current;
    if (!el || !page) return null;
    const rect = el.getBoundingClientRect();
    return screenToCanon(e.clientX - rect.left, e.clientY - rect.top);
  };

  /**
   * Apply snapping to a point on its way to a DRAWING tool.
   *
   * Deliberately NOT applied to the Select tool: its pointer handling resolves
   * clicks, grips and bend-insertion by hit-testing the point it is given, so a
   * snapped point would make it pick the wrong markup (or miss one entirely).
   * Select-drag snapping needs the tool to snap its own translation delta and is
   * wired separately — see ctx.snap().
   *
   * Holding Alt suppresses snapping for one gesture — the CAD escape hatch for
   * placing something a grid would otherwise capture.
   */
  /**
   * Content snap points near `p` for the current page, or [] when the index
   * isn't built yet. Extraction is async and walks the whole content stream, so
   * it is kicked off in the background and this returns empty until it lands —
   * snapping simply has one fewer source for the first moment after enabling it.
   */
  const contentPointsNear = (p: Point, radius: number): Point[] => {
    const pg = pageIndexRef.current;
    const cached = contentIndexRef.current;
    if (cached && cached.page === pg) return cached.index.near(p, radius);
    if (contentPendingRef.current) return [];
    const rt = docRegistry.get(docIdRef.current);
    const entry = resolvePageEntry(docIdRef.current, pg);
    const renderer = (rt && entry ? sourceRendererFor(rt, entry) : null) || rt?.renderer;
    if (!renderer?.getPageVectorPoints || entry?.blank) return [];
    contentPendingRef.current = true;
    const src = entry?.sourceIndex ?? pg;
    void renderer
      .getPageVectorPoints(src)
      .then((res) => {
        contentIndexRef.current = {
          page: pg,
          index: new PointIndex(res.points),
          segIndex: res.segments?.length ? new SegmentIndex(res.segments) : undefined,
          truncated: res.truncated,
        };
      })
      /**
       * ⚠⚠ **DO NOT CACHE THE FAILURE.** This wrote an EMPTY index for the page,
       * so one failed content-stream parse meant snapping had no content source
       * on that sheet for the rest of the session — and `contentPendingRef`
       * being false again made it look settled rather than unattempted.
       *
       * ⚠ Leaving `contentIndexRef` null means the next `contentPointsNear`
       * tries again. Snapping still degrades to its other sources meanwhile,
       * which is the behaviour the renderer's comment was defending; what it did
       * not intend was making that degradation permanent.
       *
       * ⚠ Class B, per `docs/CATCH_SITE_AUDIT.md`: nothing WRITES from this, so
       * a swallowed failure costs a snap source rather than a file. The renderer
       * carries the `console.warn` — one message per failure, not one per mouse
       * move, which is what warning here would produce.
       */
      .catch(() => {})
      .finally(() => {
        contentPendingRef.current = false;
      });
    return [];
  };

  const snapForTool = (p: Point, e?: { altKey: boolean; shiftKey?: boolean }, tool?: string): Point => {
    const settings = useSettingsStore.getState().settings;
    const b = settings.behavior;
    const sts = settings.sketchToScale;
    const activeToolId = tool ?? useSceneStore.getState().activeTool;
    const orthoActive = effectiveOrtho(sts.ortho, !!e?.shiftKey);
    const polarActive = sts.polarTracking && !orthoActive;
    const anchor = activeToolId !== "select" && !e?.altKey ? (getTool(activeToolId).precisionAnchor?.() ?? null) : null;
    const basePt = (() => {
      if (!anchor || (!orthoActive && !polarActive)) return null;
      return snapPolarOrOrtho(p, anchor, {
        ortho: orthoActive,
        polar: polarActive,
        incrementDeg: sts.polarIncrementDeg,
      });
    })();
    const otrackActive = !!sts.objectTracking;
    if (tool === "select" || e?.altKey || (!b.snapToGrid && !b.snapToMarkup && !b.snapToContent && !otrackActive)) {
      const hit = basePt?.snapped && basePt.guide
        ? { point: basePt.point, kind: "guide" as SnapKind, guide: basePt.guide }
        : null;
      const sig = hit ? `polar:${hit.point.x},${hit.point.y}` : "";
      if (sig !== lastSnapSigRef.current) {
        lastSnapSigRef.current = sig;
        requestAidRepaint();
      }
      snapHitRef.current = hit;
      return basePt?.snapped ? basePt.point : p;
    }
    const scale = vpRef.current.scale || 1;
    const pg = pageIndexRef.current;
    const sel = new Set(scene().selection);
    const lm = layerMap(scene().layers);
    // Never snap to what is being dragged, or to anything hidden/locked.
    const candidates =
      b.snapToMarkup || otrackActive
        ? scene().markups.filter(
            (m) => m.page === pg && !sel.has(m.id) && !effectiveHidden(m, lm) && !effectiveLocked(m, lm),
          )
        : [];
    const tolerance = b.snapTolerance / scale;
    const contentSegs: ContentSegment[] =
      b.snapToContent && contentIndexRef.current?.page === pg && contentIndexRef.current.segIndex
        ? contentIndexRef.current.segIndex.near(p, tolerance * 3)
        : [];
    const res = snapPoint(
      p,
      {
        grid: b.snapToGrid,
        markup: b.snapToMarkup,
        content: b.snapToContent,
        spacing: b.gridSpacing,
        tolerance,
      },
      b.snapToMarkup ? candidates : [],
      b.snapToContent ? contentPointsNear(p, tolerance) : [],
      contentSegs,
    );
    const usePolar = !res.snapped && !!basePt?.snapped;
    const midPoint = usePolar && basePt ? basePt.point : res.point;
    const otrack =
      !res.snapped && !usePolar && otrackActive
        ? snapObjectTracking(midPoint, candidates, tolerance, {
            anchor,
            extension: true,
            perpendicular: true,
            tangent: true,
          })
        : null;
    const hit = otrack?.snapped
      ? { point: otrack.point, kind: (otrack.hitKind ?? "guide") as SnapKind, guides: otrack.guides }
      : usePolar && basePt?.guide
        ? { point: basePt.point, kind: "guide" as SnapKind, guide: basePt.guide }
        : res.snapped && res.kind
          ? { point: res.point, kind: res.kind, guide: res.guide }
          : null;
    const outPoint = otrack?.snapped ? otrack.point : midPoint;
    /**
     * ⚠⚠ **Repaint when the snap CHANGES, or §533's guideline is computed and
     * never seen.** The aid layer only redraws on hover when the crosshair or
     * the rulers are on (`requestAidRepaint`'s only other caller), and a tool's
     * own ghost redraws only once a drag is under way — so with no other aid
     * enabled the guideline would appear at the moment the user presses, which
     * is exactly too late to have guided them. The spec says the app SHOWS the
     * guideline; showing it while they are still aiming is the point.
     *
     * ⚠ Gated on the snap having actually changed, not on every move: the
     * repaint is rAF-throttled, but a pointer move that latches onto the same
     * guideline should not queue a frame for an identical picture.
     */
    const sig = hit ? `${hit.kind}:${hit.point.x},${hit.point.y}` : "";
    if (sig !== lastSnapSigRef.current) {
      lastSnapSigRef.current = sig;
      requestAidRepaint();
    }
    snapHitRef.current = hit;
    return outPoint;
  };

  const activateSelf = () => {
    if (!isActive()) useDocumentsStore.getState().setActiveDoc(docIdRef.current);
  };

  /** ⚠ Touching the sheet points `Ctrl+Z` back at the DOCUMENT. Without this a
   *  user who edited a tool and then went back to drawing would find undo still
   *  aimed at their tool library — and once that stack emptied, aimed at
   *  nothing. See `state/undoScopeStore.ts`. */
  const claimDocumentUndo = claimUndoScope("document");

  const openFormEditorFor = (f: FormField) => {
    useFormsUiStore.getState().setActiveFillField(docIdRef.current, f.id);
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const a = canonToScreen(f.x, f.y + f.height, f.page);
    const b = canonToScreen(f.x, f.y, f.page);
    const c = canonToScreen(f.x + f.width, f.y, f.page);
    const left = rect.left + Math.min(a.x, c.x);
    const top = rect.top + Math.min(a.y, b.y);
    const widthPx = Math.abs(c.x - a.x);
    const heightPx = Math.abs(b.y - a.y);
    const fontPx = Math.max(10, Math.min(18, Math.round(heightPx * 0.65)));
    const fieldsMap: Record<string, string> = {};
    for (const item of formFieldsRef.current) fieldsMap[item.name] = item.value;
    setFormEditor({ docId: docIdRef.current, field: f, left, top, widthPx, heightPx, fontPx, fieldsMap, docScripts: docScriptsRef.current });
  };

  const openFormEditorForRef = useRef(openFormEditorFor);
  openFormEditorForRef.current = openFormEditorFor;

  useEffect(() => {
    const offFocus = bus.on("forms:focusField", ({ docId, fieldId, openEditor }) => {
      if (docId !== docIdRef.current) return;
      const target = formFieldsRef.current.find((f) => f.id === fieldId);
      if (!target) return;
      const ui = useFormsUiStore.getState();
      ui.setSelectedField(docId, target.id);
      ui.setActiveFillField(docId, target.id);
      const samePage = target.page === pageIndexRef.current;
      revealOnPage({
        docId,
        page: target.page,
        rect: { minX: target.x, minY: target.y, maxX: target.x + target.width, maxY: target.y + target.height },
        mode: "center",
      });
      if (openEditor) {
        if (samePage) openFormEditorForRef.current(target);
        else window.setTimeout(() => openFormEditorForRef.current(target), 120);
      }
    });
    const offClose = bus.on("forms:closeEditor", () => {
      setFormEditor(null);
    });
    return () => {
      offFocus();
      offClose();
    };
  }, []);

  const commitFormFieldValue = async (
    f: FormField,
    value: string,
    tabDelta: -1 | 0 | 1 = 0,
  ): Promise<void> => {
    setFormEditor(null);
    const currentDocId = docIdRef.current;
    const rt = docRegistry.get(currentDocId);
    let focusField: string | undefined;
    if (rt && value !== f.value) {
      try {
        const { setFieldValues } = await import("../engine/forms/formValues");
        const res = await setFieldValues(rt.pdfBytes.slice(0), { [f.name]: value });
        if (res.skipped.length) {
          const reason = res.skipped[0].reason;
          useFormsUiStore.getState().setFieldWarning(currentDocId, f.name, { kind: "validation", message: reason });
          useAppStore.getState().setError?.(reason);
        } else {
          useFormsUiStore.getState().setFieldWarning(currentDocId, f.name, null);
          if (res.uiPatches && Object.keys(res.uiPatches).length > 0) {
            useFormsUiStore.getState().applyFieldUiPatches(currentDocId, res.uiPatches);
          }
          const buf = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
          await replaceDocumentBytes(currentDocId, buf);
          focusField = res.focusField;
          if (res.alerts?.length) {
            useAppStore.getState().setNotice?.(res.alerts.join(" · "));
          }
        }
      } catch (err) {
        useAppStore.getState().setError?.(err instanceof Error ? err.message : String(err));
      }
    }
    if (tabDelta !== 0) {
      const next = nextFormNavField(formFieldsRef.current, f, tabDelta < 0);
      if (next) {
        useFormsUiStore.getState().setSelectedField(currentDocId, next.id);
        useFormsUiStore.getState().setActiveFillField(currentDocId, next.id);
        const samePage = next.page === pageIndexRef.current;
        revealOnPage({
          docId: currentDocId,
          page: next.page,
          rect: { minX: next.x, minY: next.y, maxX: next.x + next.width, maxY: next.y + next.height },
          mode: "center",
        });
        if (samePage) openFormEditorFor(next);
        else window.setTimeout(() => openFormEditorFor(next), 120);
      }
    } else if (focusField) {
      const target = formFieldsRef.current.find(
        (x) => x.name === focusField && x.page === pageIndexRef.current && !x.hidden,
      );
      if (target) {
        useFormsUiStore.getState().setSelectedField(currentDocId, target.id);
        useFormsUiStore.getState().setActiveFillField(currentDocId, target.id);
        openFormEditorFor(target);
      }
    }
  };

  useEffect(() => {
    if (activeTool !== "zoom") {
      setZoomOutMod(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      const next = isZoomOutModifier(e);
      setZoomOutMod(next);
      if (zoomBoxRef.current && zoomBoxRef.current.out !== next) {
        zoomBoxRef.current.out = next;
        drawGhostRef.current();
      }
    };
    const onBlur = () => setZoomOutMod(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [activeTool]);

  const onPointerDown = (e: ReactPointerEvent) => {
    if (isLikelyPalm({ pointerType: e.pointerType, width: e.width, height: e.height })) return;
    if (e.button === 0 && slipSheetHitRectsRef.current.length > 0 && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const hit = slipSheetHitRectsRef.current.find(
        (b) => sx >= b.x && sx <= b.x + b.w && sy >= b.y && sy <= b.y + b.h,
      );
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        void import("../state/aiPanelStore").then(({ useAiPanelStore }) =>
          useAiPanelStore.getState().applySlipSheetResnap(hit.markupId),
        );
        return;
      }
    }
    if (e.pointerType === "pen") {
      lastPenMsRef.current = Date.now();
      const isBarrelEraser = e.button === 5 || (e.buttons & 32) === 32;
      if (isBarrelEraser) {
        const cur = useSceneStore.getState().activeTool;
        if (cur !== "eraser") {
          penEraserRestoreRef.current = cur;
          useSceneStore.getState().setActiveTool("eraser");
        }
      }
    }

    if (e.pointerType === "touch") {
      downScreenRef.current = { x: e.clientX, y: e.clientY };
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      trackPointerDown(activePointersRef.current, {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        pointerType: e.pointerType,
        width: e.width,
        height: e.height,
      });
      recordMultiTouchStart(
        multiTouchRef.current,
        e.pointerId,
        e.clientX,
        e.clientY,
        activePointersRef.current.size,
        Date.now(),
      );
      if (activePointersRef.current.size >= 2) {
        clearLongPress();
        pinchActiveRef.current = true;
        postPinchSuppressRef.current = true;
        panning.current = null;
        touchPanIdsRef.current.clear();
        gestureRef.current = false;
        getTool(useSceneStore.getState().activeTool).cancel();
        drawGhostRef.current();
        return;
      }
      if (postPinchSuppressRef.current) return;
      clearLongPress();
      const targetEl = containerRef.current;
      const cx = e.clientX;
      const cy = e.clientY;
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        if (pinchActiveRef.current || activePointersRef.current.size !== 1) return;
        getTool(useSceneStore.getState().activeTool).cancel();
        gestureRef.current = false;
        panning.current = null;
        touchPanIdsRef.current.clear();
        drawGhostRef.current();
        targetEl?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: cx, clientY: cy }),
        );
      }, 550);
      if (
        shouldTreatTouchAsPan(e.pointerType, {
          stylusOnlyDraw: Boolean(useSettingsStore.getState().settings.behavior.stylusOnlyDraw),
          lastPenMs: lastPenMsRef.current,
          nowMs: Date.now(),
          activeTool: useSceneStore.getState().activeTool,
        })
      ) {
        touchPanIdsRef.current.add(e.pointerId);
        panning.current = { x: e.clientX, y: e.clientY };
        return;
      }
    }

    downScreenRef.current = { x: e.clientX, y: e.clientY };
    gestureRef.current = true;
    // ⚠⚠ BEFORE anything reads `pageIndexRef` — which is every branch below,
    // through `docPoint` and `makeToolCtx`. A press that retargeted afterwards
    // would place its markup on whichever sheet the last hover left behind.
    retargetFromPointer(e.clientX, e.clientY);
    claimDocumentUndo();
    activateSelf();
    if (editor || formEditor) return; // let blur commit; don't start a new action
    if (e.button === 1 || spaceHeld.current) {
      e.preventDefault();
      panning.current = { x: e.clientX, y: e.clientY };
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      return;
    }
    const isPenEraserPress = e.pointerType === "pen" && (e.button === 5 || (e.buttons & 32) === 32);
    if (e.button !== 0 && !isPenEraserPress) return;
    if (pageStack().boxes.length > 1) {
      const el = containerRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        if (!screenToPage(vpRef.current, pageStack(), e.clientX - rect.left, e.clientY - rect.top)) {
          return;
        }
      }
    }
    const curToolDown = useSceneStore.getState().activeTool;
    {
      const el = containerRef.current;
      if (el) {
        const contRect = el.getBoundingClientRect();
        const pt = { x: e.clientX - contRect.left, y: e.clientY - contRect.top };
        const badgeHit = replyBadges().find(({ rect }) => hitReplyBadge(pt, rect));
        if (badgeHit) {
          e.preventDefault();
          e.stopPropagation();
          hoverReplyRef.current = null;
          setHoverReply(null);
          const CARD_W = 280;
          const CARD_H = 190;
          setPinnedReply({
            id: badgeHit.m.id,
            x: Math.max(8, Math.min(badgeHit.rect.x, contRect.width - CARD_W - 8)),
            y: Math.max(8, Math.min(badgeHit.rect.y + badgeHit.rect.h + 4, contRect.height - CARD_H - 8)),
          });
          useSceneStore.getState().setSelection(docIdRef.current, [badgeHit.m.id]);
          return;
        }
      }
    }
    if (useReadAloudStore.getState().readingOrderVisible && (curToolDown === "select" || curToolDown === "pan")) {
      const el = containerRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const hitIdx = hitTestReadingBlockBadge(
          docIdRef.current,
          pageIndexRef.current,
          e.clientX - rect.left,
          e.clientY - rect.top,
          canonToScreen,
        );
        if (hitIdx !== null) {
          readingOrderDragRef.current = {
            page: pageIndexRef.current,
            fromIndex: hitIdx,
            hoverIndex: hitIdx,
          };
          useReadAloudStore.setState({ docId: docIdRef.current, page: pageIndexRef.current, blockIndex: hitIdx });
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
          drawGhostRef.current();
          return;
        }
      }
    }
    if (e.button === 0 && aiOverlayRef.current.vectorTraceArmed) {
      const ptTrace = docPoint(e);
      if (ptTrace) {
        e.preventDefault();
        e.stopPropagation();
        const appendToSelected = e.shiftKey;
        void import("../state/aiPanelStore").then(({ useAiPanelStore }) => {
          void useAiPanelStore.getState().traceVectorAtPoint(ptTrace, { appendToSelected });
        });
        return;
      }
    }
    if (useSceneStore.getState().activeTool === "editvectors") {
      const ptVec = docPoint(e);
      const st = useEditVectorStore.getState();
      if (ptVec && st.docId === docIdRef.current && st.page === pageIndexRef.current) {
        const tol = 6 / Math.max(vpRef.current.scale, 0.25);
        const additive = e.shiftKey || e.ctrlKey || e.metaKey;
        if (!additive && st.selectedIds.length === 1) {
          const selVec = st.vectors.find((v) => v.id === st.selectedIds[0]);
          if (selVec && !selVec.shared) {
            const selRect: FormRect = {
              x: selVec.box.minX,
              y: selVec.box.minY,
              width: Math.max(1, selVec.box.maxX - selVec.box.minX),
              height: Math.max(1, selVec.box.maxY - selVec.box.minY),
            };
            const handle = hitFormHandle(selRect, ptVec, tol);
            if (handle) {
              vecDragRef.current = { items: [selVec], handle, startPt: ptVec, curPt: ptVec, orig: selRect, rect: selRect, dx: 0, dy: 0 };
              (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
              drawGhostRef.current();
              return;
            }
          }
        }
        let best: PageVectorObject | undefined;
        let bestArea = Infinity;
        for (const v of st.vectors) {
          if (
            ptVec.x >= v.box.minX - tol &&
            ptVec.x <= v.box.maxX + tol &&
            ptVec.y >= v.box.minY - tol &&
            ptVec.y <= v.box.maxY + tol
          ) {
            const area = Math.max(1, (v.box.maxX - v.box.minX) * (v.box.maxY - v.box.minY));
            if (area < bestArea) {
              bestArea = area;
              best = v;
            }
          }
        }
        if (best) {
          if (additive) {
            st.toggleSelectedId(best.id);
            drawGhostRef.current();
            return;
          }
          const dragItems = st.selectedIds.includes(best.id)
            ? st.vectors.filter((v) => st.selectedIds.includes(v.id))
            : [best];
          if (!st.selectedIds.includes(best.id)) {
            st.setSelectedId(best.id);
          }
          const orig: FormRect = {
            x: best.box.minX,
            y: best.box.minY,
            width: Math.max(1, best.box.maxX - best.box.minX),
            height: Math.max(1, best.box.maxY - best.box.minY),
          };
          vecDragRef.current = { items: dragItems, handle: "body", startPt: ptVec, curPt: ptVec, orig, rect: orig, dx: 0, dy: 0 };
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
          drawGhostRef.current();
          return;
        }
        const baseIds = additive ? [...st.selectedIds] : [];
        if (!additive) st.setSelectedIds([]);
        vecDragRef.current = {
          items: [],
          handle: "marquee",
          additive,
          baseSelectedIds: baseIds,
          startPt: ptVec,
          curPt: ptVec,
          orig: { x: ptVec.x, y: ptVec.y, width: 0, height: 0 },
          rect: { x: ptVec.x, y: ptVec.y, width: 0, height: 0 },
          dx: 0,
          dy: 0,
        };
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        drawGhostRef.current();
      }
      return;
    }
    if (
      (curToolDown === "select" || curToolDown === "pan") &&
      useSearchStore.getState().mode === "visual" &&
      useSearchStore.getState().visualResults.length > 0
    ) {
      const el = containerRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const hit = hitTestVisualSearchHit(
          docIdRef.current,
          new Set(sheetsToDraw().map((sh) => sh.box.page)),
          e.clientX - rect.left,
          e.clientY - rect.top,
          canonToScreen,
        );
        if (hit) {
          useSearchStore.getState().toggleChecked(hit.id);
          useSearchStore.getState().setActive(hit.id);
          e.preventDefault();
          e.stopPropagation();
          drawGhostRef.current();
          return;
        }
      }
    }
    if (useSceneStore.getState().activeTool === "editimage") {
      const ptImg = docPoint(e);
      const st = useEditImageStore.getState();
      if (ptImg && st.docId === docIdRef.current && st.page === pageIndexRef.current) {
        const curSel = st.selectedId ? st.images.find((im) => im.id === st.selectedId) : undefined;
        const tolPt = 8 / Math.max(vpRef.current.scale, 0.1);
        const selHandle = curSel ? hitFormHandle(curSel.rect, ptImg, tolPt) : null;
        let hitItem: PageImageItem | undefined = selHandle ? curSel : undefined;
        if (!hitItem) {
          for (let i = st.images.length - 1; i >= 0; i--) {
            const im = st.images[i]!;
            if (
              ptImg.x >= im.rect.x &&
              ptImg.x <= im.rect.x + im.rect.width &&
              ptImg.y >= im.rect.y &&
              ptImg.y <= im.rect.y + im.rect.height
            ) {
              hitItem = im;
              break;
            }
          }
        }
        if (hitItem) {
          const handle = selHandle && hitItem.id === curSel?.id ? selHandle : "body";
          st.setSelectedId(hitItem.id);
          const orig = { ...hitItem.rect };
          imgDragRef.current = { item: hitItem, handle, startPt: ptImg, orig, rect: orig };
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
          drawGhostRef.current();
          return;
        }
        st.setSelectedId(null);
        drawGhostRef.current();
      }
      return;
    }
    if (useSceneStore.getState().activeTool === "select" && useFormsUiStore.getState().editFieldsMode) {
      const fpt = docPoint(e);
      if (fpt) {
        const formsUi = useFormsUiStore.getState();
        const curSelId = formsUi.selected?.docId === docIdRef.current ? formsUi.selected.id : null;
        const curSel = curSelId
          ? formFieldsRef.current.find((f) => f.id === curSelId && f.page === pageIndexRef.current)
          : undefined;
        const tolPt = 8 / Math.max(vpRef.current.scale, 0.1);
        const selHandle = curSel ? hitFormHandle(curSel, fpt, tolPt) : null;
        const target = selHandle ? curSel : hitFormField(formFieldsRef.current, pageIndexRef.current, fpt, true);
        if (target) {
          const handle = selHandle && target.id === curSel?.id ? selHandle : "body";
          if (e.shiftKey) {
            formsUi.toggleSelectedField(docIdRef.current, target.id);
          } else if (!formsUi.selectedIds.includes(target.id)) {
            formsUi.setSelectedField(docIdRef.current, target.id);
          }
          const orig = { x: target.x, y: target.y, width: target.width, height: target.height };
          formDragRef.current = { field: target, handle, startPt: fpt, orig, rect: orig };
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
          drawGhostRef.current();
          return;
        }
      }
    }
    if (useSceneStore.getState().activeTool === "select" && !useFormsUiStore.getState().editFieldsMode) {
      const ipt = docPoint(e);
      if (ipt) {
        if (hyperlinkAt(ipt) || sigFieldAt(ipt)) {
          getTool("select").cancel?.();
          return;
        }
        if (!hitTestTop(ipt)) {
          const ff = hitFormField(formFieldsRef.current, pageIndexRef.current, ipt, false, true);
          if (ff && !ff.readOnly) {
            getTool("select").cancel?.();
            return;
          }
        }
      }
    }
    // Format Painter: when the brush is armed, a left-click paints the copied
    // appearance onto the clicked markup and STAYS armed (Bluebeam-style), whatever
    // the active tool. A click on empty space is a no-op (brush stays armed; Esc
    // disarms). Consume the click either way.
    if (useSceneStore.getState().formatBrush) {
      const bpt = docPoint(e);
      const hit = bpt ? hitTestTop(bpt) : null;
      if (hit) void conductor.dispatch("markup.applyFormat", { docId: docIdRef.current ?? undefined, ids: [hit.id] });
      return;
    }
    // Navigation tools drive the viewport, not the scene — handle them here
    // instead of delegating to the markup tool registry.
    const tool = useSceneStore.getState().activeTool;
    if (isNavTool(tool)) {
      if (tool === "pan") {
        panning.current = { x: e.clientX, y: e.clientY };
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      } else if (tool === "zoom") {
        // Begin a potential box-zoom; a release with no drag is a point zoom
        // (in, or OUT when Alt/Ctrl/Cmd/Shift is held). Resolved in onPointerUp.
        e.preventDefault();
        const rect = (e.currentTarget as Element).getBoundingClientRect();
        const p = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        const out = isZoomOutModifier(e);
        setZoomOutMod(out);
        zoomBoxRef.current = { start: p, cur: p, out };
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      }
      // textselect: selection is handled by the text-layer overlay, not the canvas.
      // ⚠ Anchored here too, so a drag at low zoom still extends (see textCaretAt).
      if (tool === "textselect" && e.button === 0) {
        textDragRef.current = textCaretAt(e.clientX, e.clientY) ?? TEXT_DRAG_PENDING;
        textDragFocusRef.current = null;
        textDragButtonRef.current = true;
      }
      return;
    }
    // Text Highlight: let the text layer own the drag-selection; we turn the
    // selection into highlight boxes on release. Don't draw or capture the pointer.
    // ⚠ The anchor is recorded so the app can extend the drag itself (textCaretAt).
    if (isTextMarkTool(tool)) {
      if (e.button === 0) {
        textDragRef.current = textCaretAt(e.clientX, e.clientY) ?? TEXT_DRAG_PENDING;
        textDragFocusRef.current = null;
        textDragButtonRef.current = true;
      }
      return;
    }
    const pt = docPoint(e);
    if (!pt) return;
    modRef.current = { alt: e.altKey, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
    const startPt = snapForTool(pt, e, tool);
    if (
      tool === "line" ||
      tool === "arrow" ||
      tool === "length" ||
      tool === "lengthdim" ||
      tool === "rectangle" ||
      tool === "ellipse" ||
      tool === "area" ||
      tool === "polylength" ||
      tool === "polygon" ||
      tool === "polyline" ||
      tool === "arc"
    ) {
      liveDrawStartRef.current = startPt;
    } else {
      liveDrawStartRef.current = null;
    }
    getTool(tool).onPointerDown(startPt, makeToolCtx());
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  // Forward moves to the tool even with no button held, so the click-click
  // rubber-band follows the cursor between the first and second click.
  /** Repaint the interaction layer (aids) at most once per animation frame. */
  function requestAidRepaint(): void {
    if (aidRafRef.current != null) return;
    aidRafRef.current = requestAnimationFrame(() => {
      aidRafRef.current = null;
      drawGhostRef.current();
    });
  }

  /**
   * The caret position under a client point, if it is inside a text layer.
   *
   * ⚠⚠⚠ **WHY THE APP EXTENDS A TEXT SELECTION ITSELF — measured 2026-09-16.**
   * A browser's native drag-select STOPS STARTING when the page's text is small on
   * screen: at a text-layer scale of 0.2335 the drag placed a caret under the
   * pointer on every move and never extended it, while at 0.2449 and above the same
   * drag selected normally (sample.pdf, Chromium; 0.157 failed, 0.348 worked). The
   * hit positions were correct at every step — only the extension was missing. No
   * script prevented anything, and laying the spans out 2× or 4× larger behind the
   * same on-screen boxes did not help, so it is the ON-SCREEN size, not the CSS
   * transform.
   * ⚠ It surfaced as a cross-sheet Highlight regression after `07e40369`, whose
   * reserved quick-properties bar made the fitted page just small enough to cross
   * that threshold. The bar was not the defect; zoomed out far enough, text
   * selection had been failing for everyone.
   * ▶ So the gesture is anchored where it began and extended to the caret under the
   * pointer on every move — the same selection the browser makes when it works, at
   * any zoom and across sheets. `caretPositionFromPoint` (standard, Firefox) with
   * `caretRangeFromPoint` (WebKit — the macOS and Linux apps — and Chromium).
   *
   * ⚠⚠⚠ **BETWEEN RUNS, THE CARET APIs ANSWER BY DOM INDEX, NOT BY POSITION —
   * and that highlighted the WRONG TEXT (2026-09-27).** Over a layer's background
   * they return the layer DIV with a child offset (Chromium 1228 and 1243 alike),
   * and the offset comes from pdf.js's in-flow `<br>`s stacked from the layer's
   * top — not from where any text is. This used to say the selection "keeps
   * extending there too"; it did, to whichever run that child index named. On a
   * Draft-plotted ARCH D sheet (103 `<br>`s), a drag along "GENERAL NOTES" that
   * began 1.5 pt under its baseline marked the title block. So a caret is now
   * accepted only when it sits in a run the pointer is AT, and a gap resolves to
   * the nearest run by distance — `textCaretSnap.ts` has the measurement and the
   * rule; `probe-highlighttarget.mjs` drives it.
   */
  const textCaretAt = (x: number, y: number): { node: Node; offset: number } | null => {
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const caretAt = (px: number, py: number): { node: Node; offset: number } | null => {
      const pos = doc.caretPositionFromPoint?.(px, py);
      if (pos) return { node: pos.offsetNode, offset: pos.offset };
      const r = doc.caretRangeFromPoint?.(px, py);
      return r ? { node: r.startContainer, offset: r.startOffset } : null;
    };
    const hit = caretAt(x, y);
    if (!hit) return null;
    const el = hit.node.nodeType === Node.TEXT_NODE ? hit.node.parentElement : (hit.node as Element);
    const host = el?.closest?.(".text-layer.active");
    if (!host) return null;
    // The layer's RUNS: spans that hold their text directly. (Wrapper spans, if
    // pdf.js ever emits marked-content groups, are not a run.)
    const runs = (Array.from(host.querySelectorAll("span")) as HTMLElement[]).filter(
      (s) => s.firstChild?.nodeType === Node.TEXT_NODE,
    );
    const rects = runs.map((s) => s.getBoundingClientRect());
    const browserRun = hit.node.nodeType === Node.TEXT_NODE ? runs.indexOf(hit.node.parentElement as HTMLElement) : -1;
    const d = decideCaret(rects, browserRun >= 0 ? browserRun : null, x, y);
    if (d.kind === "browser") return hit;
    if (d.kind === "none") return null;
    const text = runs[d.index].firstChild as Text;
    const inside = caretAt(d.x, d.y);
    if (inside && inside.node === text) return inside;
    return { node: text, offset: d.side === "start" ? 0 : text.length };
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    if (editor) return;
    if (e.pointerType === "pen") lastPenMsRef.current = Date.now();
    if (
      longPressTimerRef.current !== null &&
      downScreenRef.current &&
      Math.hypot(e.clientX - downScreenRef.current.x, e.clientY - downScreenRef.current.y) > 8
    ) {
      clearLongPress();
    }
    if (e.pointerType === "touch" && activePointersRef.current.has(e.pointerId)) {
      const before = [...activePointersRef.current.values()];
      trackPointerMove(activePointersRef.current, e.pointerId, e.clientX, e.clientY);
      recordMultiTouchMove(multiTouchRef.current, e.pointerId, e.clientX, e.clientY);
      if (pinchActiveRef.current && activePointersRef.current.size >= 2 && before.length >= 2) {
        const after = [...activePointersRef.current.values()];
        const prevA = before[0]!;
        const prevB = before[1]!;
        const nextA = after.find((p) => p.id === prevA.id) ?? prevA;
        const nextB = after.find((p) => p.id === prevB.id) ?? prevB;
        const step = computePinchStep(prevA, prevB, nextA, nextB);
        const el = containerRef.current;
        if (step && el) {
          const rect = el.getBoundingClientRect();
          const baseVp = interactiveVpRef.current ?? vpRef.current;
          const panned = pan(baseVp, step.dx, step.dy);
          const zoomed = zoomAt(panned, step.midX - rect.left, step.midY - rect.top, step.scaleFactor);
          const layout = pageStack();
          const stack = stackRef.current;
          scheduleInteractiveCommit(
            layout.mode === "continuous" && stack
              ? clampPan(zoomed, layout, { width: stack.cssSize.w, height: stack.cssSize.h })
              : zoomed,
          );
          bus.emit("viewport:userGesture", { docId: docIdRef.current, kind: "zoom" });
        }
        return;
      }
    }
    if (panning.current) {
      const dx = e.clientX - panning.current.x;
      const dy = e.clientY - panning.current.y;
      panning.current = { x: e.clientX, y: e.clientY };
      const layout = pageStack();
      const stack = stackRef.current;
      const panned = pan(interactiveVpRef.current ?? vpRef.current, dx, dy);
      scheduleInteractiveCommit(
        layout.mode === "continuous" && stack
          ? clampPan(panned, layout, { width: stack.cssSize.w, height: stack.cssSize.h })
          : panned,
      );
      bus.emit("viewport:userGesture", { docId: docIdRef.current, kind: "pan" });
      return;
    }
    /* A text drag in progress is extended by the WINDOW listeners installed with
       `textDragRef` — see the effect beside `commitTextMarks` for why not here. */
    // ⚠ Hover only (`buttons === 0`). Retargeting mid-drag would hand the rest
    // of the gesture to another sheet the moment the pointer crossed a gap —
    // a markup being dragged past a page edge must keep belonging to its page,
    // which is the whole reason `screenToPageUnclamped` exists.
    if (e.buttons === 0) retargetFromPointer(e.clientX, e.clientY);
    // Track the cursor (canvas-local px) for the crosshair + ruler markers, and
    // repaint (throttled) when a cursor-following aid is on — nav tools otherwise
    // don't redraw the ghost layer on move.
    const contRect = containerRef.current?.getBoundingClientRect();
    if (contRect) cursorScreenRef.current = { x: e.clientX - contRect.left, y: e.clientY - contRect.top };
    // The loupe follows the cursor — every move, so the lens tracks rather than
    // catching up. `seq` in `scheduleLoupe` discards superseded renders.
    if (activeTool === "loupe" && contRect) {
      scheduleLoupe(e.clientX - contRect.left, e.clientY - contRect.top);
    }
    // Hyperlink, signature-field, & form-field hover: highlight the region and update cursor
    if (useSceneStore.getState().activeTool === "editvectors" && !vecDragRef.current) {
      const ptHover = docPoint(e);
      const st = useEditVectorStore.getState();
      let nextCursor: string | null = null;
      if (ptHover && st.docId === docIdRef.current && st.page === pageIndexRef.current) {
        const tol = 6 / Math.max(vpRef.current.scale, 0.25);
        const selVec = st.selectedId ? st.vectors.find((v) => v.id === st.selectedId) : undefined;
        if (selVec && !selVec.shared) {
          const selRect: FormRect = {
            x: selVec.box.minX,
            y: selVec.box.minY,
            width: Math.max(1, selVec.box.maxX - selVec.box.minX),
            height: Math.max(1, selVec.box.maxY - selVec.box.minY),
          };
          const handle = hitFormHandle(selRect, ptHover, tol);
          if (handle) nextCursor = cursorForFormHandle(handle);
        }
        if (!nextCursor) {
          for (const v of st.vectors) {
            if (
              ptHover.x >= v.box.minX - tol &&
              ptHover.x <= v.box.maxX + tol &&
              ptHover.y >= v.box.minY - tol &&
              ptHover.y <= v.box.maxY + tol
            ) {
              nextCursor = "move";
              break;
            }
          }
        }
      }
      if (nextCursor !== formCursor) setFormCursor(nextCursor);
    }
    if (useSearchStore.getState().mode === "visual" && useSearchStore.getState().visualResults.length > 0 && contRect) {
      const hit = hitTestVisualSearchHit(
        docIdRef.current,
        new Set(sheetsToDraw().map((sh) => sh.box.page)),
        e.clientX - contRect.left,
        e.clientY - contRect.top,
        canonToScreen,
      );
      const prevHov = useSearchStore.getState().hoveredVisualId;
      if ((hit?.id ?? null) !== prevHov) {
        useSearchStore.getState().setHoveredVisualId(hit?.id ?? null);
      }
    }
    if (useSceneStore.getState().activeTool === "editimage" && !imgDragRef.current) {
      const ptHover = docPoint(e);
      const st = useEditImageStore.getState();
      let nextCursor: string | null = null;
      if (ptHover && st.docId === docIdRef.current && st.page === pageIndexRef.current) {
        const curSel = st.selectedId ? st.images.find((im) => im.id === st.selectedId) : undefined;
        const tolPt = 8 / Math.max(vpRef.current.scale, 0.1);
        const h = curSel ? hitFormHandle(curSel.rect, ptHover, tolPt) : null;
        if (h) nextCursor = cursorForFormHandle(h);
        else {
          for (let i = st.images.length - 1; i >= 0; i--) {
            const im = st.images[i]!;
            if (
              ptHover.x >= im.rect.x &&
              ptHover.x <= im.rect.x + im.rect.width &&
              ptHover.y >= im.rect.y &&
              ptHover.y <= im.rect.y + im.rect.height
            ) {
              nextCursor = "pointer";
              break;
            }
          }
        }
      }
      if (nextCursor !== formCursor) setFormCursor(nextCursor);
    }
    if (useSceneStore.getState().activeTool === "select" && !formDragRef.current) {
      const hp = docPoint(e);
      const over = hp ? hyperlinkAt(hp)?.id ?? null : null;
      const overSig = !over && hp ? sigFieldAt(hp)?.fieldName ?? null : null;
      const formsUi = useFormsUiStore.getState();
      let overForm: string | null = null;
      let nextFormCursor: string | null = null;
      if (!over && !overSig && hp) {
        if (formsUi.editFieldsMode) {
          const curSelId = formsUi.selected?.docId === docIdRef.current ? formsUi.selected.id : null;
          const curSel = curSelId
            ? formFieldsRef.current.find((f) => f.id === curSelId && f.page === pageIndexRef.current)
            : undefined;
          const tolPt = 8 / Math.max(vpRef.current.scale, 0.1);
          const h = curSel ? hitFormHandle(curSel, hp, tolPt) : null;
          if (h && curSel) {
            overForm = curSel.id;
            nextFormCursor = cursorForFormHandle(h);
          } else {
            const hf = hitFormField(formFieldsRef.current, pageIndexRef.current, hp, true);
            if (hf) {
              overForm = hf.id;
              nextFormCursor = "move";
            }
          }
        } else if (!hitTestTop(hp)) {
          const hf = hitFormField(formFieldsRef.current, pageIndexRef.current, hp, false, true);
          if (hf && !hf.readOnly) {
            overForm = hf.id;
            nextFormCursor = hf.type === "text" ? "text" : "pointer";
          }
        }
      }
      if (
        over !== hoverLinkRef.current ||
        overSig !== hoverSigFieldRef.current ||
        overForm !== hoverFormFieldRef.current ||
        nextFormCursor !== formCursor
      ) {
        hoverLinkRef.current = over;
        hoverSigFieldRef.current = overSig;
        hoverFormFieldRef.current = overForm;
        setHoverLink(over);
        setHoverSigField(overSig);
        setFormCursor(nextFormCursor);
        drawGhostRef.current();
        if (hoverPeekTimerRef.current) {
          clearTimeout(hoverPeekTimerRef.current);
          hoverPeekTimerRef.current = null;
        }
        if (over) {
          const px = e.clientX;
          const py = e.clientY;
          hoverPeekTimerRef.current = setTimeout(() => {
            hoverPeekTimerRef.current = null;
            if (hoverLinkRef.current === over) {
              setHoverLinkPeek({ id: over, x: px, y: py });
            }
          }, 260);
        } else {
          // Zero-setup implicit Drawing Knowledge Graph callout hover peek
          const edgeHit = hp
            ? aiOverlayRef.current.graphEdges.find(
                (ed) =>
                  ed.fromPage === pageIndexRef.current &&
                  ed.rect &&
                  hp.x >= ed.rect.x - 4 &&
                  hp.x <= ed.rect.x + ed.rect.width + 4 &&
                  hp.y >= ed.rect.y - 4 &&
                  hp.y <= ed.rect.y + ed.rect.height + 4,
              )
            : undefined;
          if (edgeHit) {
            const px = e.clientX;
            const py = e.clientY;
            const edgeKey = `edge:${edgeHit.fromPage}:${edgeHit.toPage}:${edgeHit.calloutText}`;
            hoverPeekTimerRef.current = setTimeout(() => {
              hoverPeekTimerRef.current = null;
              setHoverLinkPeek({
                id: edgeKey,
                x: px,
                y: py,
                implicitTarget: {
                  targetPage: edgeHit.toPage,
                  title: edgeHit.calloutText,
                  ...(edgeHit.detailCode ? { detailCode: edgeHit.detailCode } : {}),
                },
              });
            }, 260);
          } else {
            setHoverLinkPeek(null);
          }
        }
      }
    }
    /**
     * §543 — the reply badge under the cursor, in SCREEN space.
     *
     * ⚠⚠ NOT gated on the select tool, unlike the hyperlink hover above. A
     * reviewer reads comments while a markup tool is armed, and requiring them
     * to disarm first would make the indicator useless exactly when it is most
     * wanted. It is hover-only, so it takes no click away from the armed tool.
     */
    if (contRect) {
      const pt = { x: e.clientX - contRect.left, y: e.clientY - contRect.top };
      const hit = replyBadges().find(({ rect }) => hitReplyBadge(pt, rect));
      const id = hit?.m.id ?? null;
      if (id !== hoverReplyRef.current) {
        hoverReplyRef.current = id;
        /**
         * ⚠ Positioned off the BADGE, not off the cursor: a card that follows
         * the pointer cannot be moved onto, and this one has a clickable row.
         *
         * ⚠⚠ CLAMPED to the viewport. A markup near the right edge — which on a
         * drawing is most of the title block — would otherwise open its card
         * past the edge and clip the text, on the sheet region where review
         * comments are most common. Same at the bottom.
         */
        const CARD_W = 280;
        const CARD_H = 110;
        setHoverReply(
          hit
            ? {
                id: hit.m.id,
                x: Math.max(0, Math.min(hit.rect.x, contRect.width - CARD_W)),
                y: Math.max(0, Math.min(hit.rect.y + hit.rect.h, contRect.height - CARD_H)),
              }
            : null,
        );
        drawGhostRef.current();
      }
    }
    const aids = useSettingsStore.getState().settings.behavior;
    if (aiOverlayRef.current.vectorTraceArmed) {
      const ptTrace = docPoint(e);
      const curPg = pageIndexRef.current;
      void import("../state/aiPanelStore").then(({ useAiPanelStore }) => {
        void useAiPanelStore.getState().previewVectorTraceAtPoint(curPg, ptTrace);
      });
    }
    if (aids.showCrosshair || aids.showRulers) requestAidRepaint();
    if (zoomBoxRef.current) {
      const rect = (e.currentTarget as Element).getBoundingClientRect();
      zoomBoxRef.current.cur = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      zoomBoxRef.current.out = isZoomOutModifier(e);
      drawGhostRef.current();
      return;
    }
    if (vecDragRef.current) {
      const ptDrag = docPoint(e);
      if (ptDrag) {
        const drag = vecDragRef.current;
        drag.curPt = ptDrag;
        if (drag.handle === "marquee") {
          useEditVectorStore.getState().setMarqueeBox({
            minX: Math.min(drag.startPt.x, ptDrag.x),
            minY: Math.min(drag.startPt.y, ptDrag.y),
            maxX: Math.max(drag.startPt.x, ptDrag.x),
            maxY: Math.max(drag.startPt.y, ptDrag.y),
          });
        } else if (drag.handle === "body") {
          drag.dx = ptDrag.x - drag.startPt.x;
          drag.dy = ptDrag.y - drag.startPt.y;
          useEditVectorStore.getState().setPreviewDelta({ dx: drag.dx, dy: drag.dy });
        } else {
          let next = applyFormDrag(drag.orig, drag.handle, ptDrag.x - drag.startPt.x, ptDrag.y - drag.startPt.y, 4);
          if (e.shiftKey && drag.orig.height > 0 && drag.orig.width > 0) {
            const aspect = drag.orig.width / drag.orig.height;
            if (drag.handle === "nw" || drag.handle === "ne" || drag.handle === "sw" || drag.handle === "se") {
              const adjH = next.width / aspect;
              if (drag.handle === "sw" || drag.handle === "se") {
                next = { ...next, y: drag.orig.y + drag.orig.height - adjH, height: adjH };
              } else {
                next = { ...next, height: adjH };
              }
            }
          }
          drag.rect = next;
          const nextBox: PageVectorBox = {
            minX: next.x,
            minY: next.y,
            maxX: next.x + next.width,
            maxY: next.y + next.height,
          };
          useEditVectorStore.getState().setPreviewBox(nextBox);
        }
      }
      return;
    }
    if (imgDragRef.current) {
      const ptDrag = docPoint(e);
      if (ptDrag) {
        const drag = imgDragRef.current;
        let next = applyFormDrag(drag.orig, drag.handle, ptDrag.x - drag.startPt.x, ptDrag.y - drag.startPt.y, 10);
        if (e.shiftKey && drag.handle !== "body" && drag.orig.height > 0 && drag.orig.width > 0) {
          const aspect = drag.orig.width / drag.orig.height;
          if (drag.handle === "nw" || drag.handle === "ne" || drag.handle === "sw" || drag.handle === "se") {
            const adjH = next.width / aspect;
            if (drag.handle === "sw" || drag.handle === "se") {
              next = { ...next, y: drag.orig.y + drag.orig.height - adjH, height: adjH };
            } else {
              next = { ...next, height: adjH };
            }
          }
        }
        drag.rect = next;
        useEditImageStore.getState().setPreviewRect(next);
      }
      return;
    }
    if (readingOrderDragRef.current && contRect) {
      const drag = readingOrderDragRef.current;
      const hover = hitTestReadingBlockBody(
        docIdRef.current,
        drag.page,
        e.clientX - contRect.left,
        e.clientY - contRect.top,
        canonToScreen,
      );
      if (hover !== drag.hoverIndex) {
        drag.hoverIndex = hover;
        drawGhostRef.current();
      }
      return;
    }
    if (formDragRef.current) {
      const ptDrag = docPoint(e);
      if (ptDrag) {
        const drag = formDragRef.current;
        const rawRect = applyFormDrag(drag.orig, drag.handle, ptDrag.x - drag.startPt.x, ptDrag.y - drag.startPt.y);
        const formsUi = useFormsUiStore.getState();
        if (formsUi.snapToGuides) {
          const siblings = formFieldsRef.current.filter(
            (f) => f.page === drag.field.page && f.id !== drag.field.id && !f.hidden,
          );
          const snapped = snapFormRectToGuides({ id: drag.field.id, ...rawRect }, siblings, { tolerancePt: 6 });
          drag.rect = { x: snapped.rect.x, y: snapped.rect.y, width: snapped.rect.width, height: snapped.rect.height };
          const guides: { orientation: "h" | "v"; pos: number }[] = [];
          if (snapped.guideX !== undefined) guides.push({ orientation: "v", pos: snapped.guideX });
          if (snapped.guideY !== undefined) guides.push({ orientation: "h", pos: snapped.guideY });
          formsUi.setActiveGuides(guides);
        } else {
          drag.rect = rawRect;
          if (formsUi.activeGuides.length) formsUi.setActiveGuides([]);
        }
        drawGhostRef.current();
      }
      return;
    }
    const pt = docPoint(e);
    cursorCanonRef.current = pt;
    bus.emit("cursor:moved", pt ? { x: pt.x, y: pt.y } : null);
    if (syncModeRef.current !== "off") {
      if (pt) {
        const box = pageBox(pageStack(), pageIndexRef.current);
        if (box && box.width > 0 && box.height > 0) {
          bus.emit("viewsync:cursor", {
            paneId: paneIdRef.current,
            docId: docIdRef.current,
            page: pageIndexRef.current,
            fx: pt.x / box.width,
            fy: pt.y / box.height,
          });
        }
      } else {
        bus.emit("viewsync:cursor", { paneId: paneIdRef.current, clear: true });
      }
    }
    /* §H12 — tell the room where we are. ⚠ Every move, deliberately: the
       throttling is `collabPresence`'s job and it suppresses rather than
       coalescing, so a second filter here would only make the cursor step.
       ⚠ A no-op with no session — `reportPresence` is a call on a null sender. */
    if (pt) {
      lastCanonRef.current = { x: pt.x, y: pt.y };
      reportPresence({ page: pageIndexRef.current, cursor: { x: pt.x, y: pt.y } });
      reportPresenceFor(docIdRef.current, { page: pageIndexRef.current, cursor: { x: pt.x, y: pt.y } });
      reportPlanroomPresenceFor(docIdRef.current, { page: pageIndexRef.current, cursor: { x: pt.x, y: pt.y } });
    }
    const tool = useSceneStore.getState().activeTool;
    if (isNavTool(tool) || isTextMarkTool(tool)) return; // text layer / nav: no ghost
    // Keep modifiers live during a drag (e.g. Shift = move a callout with its leaders).
    modRef.current = { alt: e.altKey, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
    if (pt) getTool(tool).onPointerMove(snapForTool(pt, e, tool), makeToolCtx());
  };

  const onPointerUp = (e: ReactPointerEvent) => {
    clearLongPress();
    trackPointerUp(activePointersRef.current, e.pointerId);
    if (e.pointerType === "touch" && activePointersRef.current.size === 0) {
      const tapAction = resolveMultiFingerTap(multiTouchRef.current, Date.now());
      if (tapAction === "undo" && useSettingsStore.getState().settings.behavior.fieldMode) {
        undoActive();
      } else if (tapAction === "redo" && useSettingsStore.getState().settings.behavior.fieldMode) {
        redoActive();
      }
    }
    if (penEraserRestoreRef.current && e.pointerType === "pen") {
      const prevTool = penEraserRestoreRef.current;
      penEraserRestoreRef.current = null;
      useSceneStore.getState().setActiveTool(prevTool);
    }
    if (touchPanIdsRef.current.delete(e.pointerId)) {
      const moved = downScreenRef.current
        ? Math.hypot(e.clientX - downScreenRef.current.x, e.clientY - downScreenRef.current.y)
        : 99;
      panning.current = null;
      gestureRef.current = false;
      if (moved < 10 && !pinchActiveRef.current && activePointersRef.current.size === 0) {
        const now = Date.now();
        if (detectDoubleTap(lastTouchTapRef.current, now, e.clientX, e.clientY)) {
          lastTouchTapRef.current = null;
          const el = containerRef.current;
          const st = stackRef.current;
          const pg = pageRef.current;
          if (el && st && pg) {
            const fit = fitActivePage(fitPage) ?? fitPage(pg.width, pg.height, st.cssSize.w, st.cssSize.h);
            const curVp = vpRef.current;
            if (curVp.scale > fit.scale * 1.35) {
              commit(fit);
            } else {
              const rect = el.getBoundingClientRect();
              commit(zoomAt(curVp, e.clientX - rect.left, e.clientY - rect.top, 2));
            }
          }
        } else {
          lastTouchTapRef.current = { at: now, x: e.clientX, y: e.clientY };
        }
      }
      return;
    }
    if (pinchActiveRef.current || postPinchSuppressRef.current) {
      if (activePointersRef.current.size < 2) pinchActiveRef.current = false;
      if (activePointersRef.current.size === 0) postPinchSuppressRef.current = false;
      gestureRef.current = false;
      return;
    }
    textDragRef.current = null;
    textDragButtonRef.current = false;
    // ⚠ Captured and cleared FIRST, above every early return below, or a
    // gesture that exits through one of them stays "in progress" and the next
    // pointerleave synthesises an up for it.
    const hadGesture = gestureRef.current;
    gestureRef.current = false;
    if (readingOrderDragRef.current) {
      const drag = readingOrderDragRef.current;
      readingOrderDragRef.current = null;
      if (drag.hoverIndex !== null && drag.hoverIndex !== drag.fromIndex) {
        useReadAloudStore.getState().reorderPageBlock(docIdRef.current, drag.page, drag.fromIndex, drag.hoverIndex);
      }
      drawGhostRef.current();
      return;
    }
    if (vecDragRef.current) {
      const drag = vecDragRef.current;
      vecDragRef.current = null;
      const st = useEditVectorStore.getState();
      st.setPreviewDelta(null);
      st.setPreviewBox(null);
      st.setMarqueeBox(null);
      if (drag.handle === "marquee") {
        const minX = Math.min(drag.startPt.x, drag.curPt.x);
        const minY = Math.min(drag.startPt.y, drag.curPt.y);
        const maxX = Math.max(drag.startPt.x, drag.curPt.x);
        const maxY = Math.max(drag.startPt.y, drag.curPt.y);
        if (maxX - minX > 3 || maxY - minY > 3) {
          const hits = st.vectors
            .filter((v) => v.box.maxX >= minX && v.box.minX <= maxX && v.box.maxY >= minY && v.box.minY <= maxY)
            .map((v) => v.id);
          st.setSelectedIds([...(drag.baseSelectedIds ?? []), ...hits]);
        }
      } else if (drag.handle === "body") {
        const movable = drag.items.filter((v) => !v.shared);
        if (movable.length > 0 && (Math.abs(drag.dx) > 0.5 || Math.abs(drag.dy) > 0.5)) {
          void runMovePageVectors(docIdRef.current, movable, drag.dx, drag.dy);
        }
      } else if (drag.items.length === 1 && !drag.items[0]!.shared) {
        const moved =
          Math.abs(drag.rect.x - drag.orig.x) > 0.5 ||
          Math.abs(drag.rect.y - drag.orig.y) > 0.5 ||
          Math.abs(drag.rect.width - drag.orig.width) > 0.5 ||
          Math.abs(drag.rect.height - drag.orig.height) > 0.5;
        if (moved) {
          void runTransformPageVector(docIdRef.current, drag.items[0]!, {
            minX: drag.rect.x,
            minY: drag.rect.y,
            maxX: drag.rect.x + drag.rect.width,
            maxY: drag.rect.y + drag.rect.height,
          });
        }
      }
      drawGhostRef.current();
      return;
    }
    if (imgDragRef.current) {
      const drag = imgDragRef.current;
      imgDragRef.current = null;
      useEditImageStore.getState().setPreviewRect(null);
      const moved =
        Math.abs(drag.rect.x - drag.orig.x) > 0.5 ||
        Math.abs(drag.rect.y - drag.orig.y) > 0.5 ||
        Math.abs(drag.rect.width - drag.orig.width) > 0.5 ||
        Math.abs(drag.rect.height - drag.orig.height) > 0.5;
      if (moved) {
        void runTransformPageImage(docIdRef.current, drag.item, drag.rect);
      }
      drawGhostRef.current();
      return;
    }
    if (formDragRef.current) {
      const drag = formDragRef.current;
      formDragRef.current = null;
      useFormsUiStore.getState().setActiveGuides([]);
      const movedRect =
        Math.abs(drag.rect.x - drag.orig.x) > 0.5 ||
        Math.abs(drag.rect.y - drag.orig.y) > 0.5 ||
        Math.abs(drag.rect.width - drag.orig.width) > 0.5 ||
        Math.abs(drag.rect.height - drag.orig.height) > 0.5;
      if (movedRect && drag.field.name) {
        const currentDocId = docIdRef.current;
        const rt = docRegistry.get(currentDocId);
        const hasModel = usePageModelStore.getState().countOf(currentDocId) > 0;
        const entry = hasModel ? resolvePageEntry(currentDocId, drag.field.page) : undefined;
        if (rt && (!hasModel || (entry && !entry.blank && entry.source === SELF_SOURCE))) {
          void (async () => {
            try {
              const { moveResizeFormField } = await import("../engine/forms/formWrite");
              const out = await moveResizeFormField(rt.pdfBytes.slice(0), drag.field.name, {
                page: entry?.sourceIndex ?? drag.field.page,
                ...drag.rect,
                widgetIndex: drag.field.widgetIndex,
              });
              const buf = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
              await replaceDocumentBytes(currentDocId, buf);
            } catch (err) {
              useAppStore.getState().setError?.(err instanceof Error ? err.message : String(err));
            }
          })();
        }
      }
      drawGhostRef.current();
      return;
    }
    if (editor || formEditor) return;
    // Follow a hyperlink: a plain click (no drag) with the Select tool, on a
    // link region. Checked before the normal select/draw handling so a link
    // isn't shadowed by whatever markup happens to sit under it.
    if (!panning.current && !zoomBoxRef.current && useSceneStore.getState().activeTool === "select") {
      const p = docPoint(e);
      const moved = downScreenRef.current
        ? Math.hypot(e.clientX - downScreenRef.current.x, e.clientY - downScreenRef.current.y)
        : 0;
      if (p && moved < 4) {
        const link = hyperlinkAt(p);
        if (link) {
          getTool("select").cancel?.();
          const err = runAction(docIdRef.current, link.action, {
            openFile: (path, page) => openLinkedFile(path, page, docIdRef.current, shell.openRecent),
            /**
             * ⚠⚠ **The app's real launcher, not `window.open`.** A macOS
             * WKWebView refuses a scripted `window.open`, so a link in a PDF did
             * nothing and said nothing (the owner, 2026-09-08). `redlineHost.openExternal`
             * invokes `license_open_external` on the desktop — the same route
             * `Help ▸ Documentation…` takes — and falls back to `window.open`
             * only in the browser, where it works.
             * ⚠ Through `launchExternal`, so a rejection becomes a SENTENCE
             * rather than an unhandled promise: that helper exists because four
             * menu items had exactly this shape and failed silently.
             */
            openExternal: (url) =>
              launchExternal(url, () => redlineHost.openExternal(url), (m) =>
                useAppStore.getState().setError?.(m),
              ),
            fallbackPage: link.page,
          });
          if (err) useAppStore.getState().setError?.(err);
          return;
        }
        const sigField = sigFieldAt(p);
        if (sigField) {
          getTool("select").cancel?.();
          if (sigField.signed) bus.emit("panel:open", { id: "signatures" });
          else bus.emit("sign:open", { targetField: sigField.fieldName });
          return;
        }
        if (!useFormsUiStore.getState().editFieldsMode && !hitTestTop(p)) {
          const ff = hitFormField(formFieldsRef.current, pageIndexRef.current, p, false, true);
          if (ff && !ff.readOnly) {
            getTool("select").cancel?.();
            useFormsUiStore.getState().setSelectedField(docIdRef.current, ff.id);
            useFormsUiStore.getState().setActiveFillField(docIdRef.current, ff.id);
            if (ff.type === "button" && ff.buttonJs) {
              const currentDocId = docIdRef.current;
              const rt = docRegistry.get(currentDocId);
              if (rt) {
                void (async () => {
                  try {
                    const { executeButtonAction } = await import("../engine/forms/formValues");
                    const res = await executeButtonAction(rt.pdfBytes.slice(0), ff.name);
                    if (res.error) {
                      useAppStore.getState().setError?.(res.error);
                    } else {
                      if (res.changed) {
                        const buf = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
                        await replaceDocumentBytes(currentDocId, buf);
                      }
                      if (res.alerts.length) {
                        useAppStore.getState().setNotice?.(res.alerts.join(" · "));
                      }
                      if (res.focusField) {
                        const target = formFieldsRef.current.find(
                          (x) => x.name === res.focusField && x.page === pageIndexRef.current && !x.hidden,
                        );
                        if (target) {
                          useFormsUiStore.getState().setSelectedField(currentDocId, target.id);
                          openFormEditorFor(target);
                        }
                      }
                    }
                  } catch (err) {
                    useAppStore.getState().setError?.(err instanceof Error ? err.message : String(err));
                  }
                })();
              }
              return;
            }
            if (ff.type === "checkbox") {
              const nextVal = /^(true|yes|on|1|checked)$/i.test(ff.value.trim()) ? "false" : "true";
              void commitFormFieldValue(ff, nextVal, 0);
            } else if (ff.type === "radio") {
              const opt = ff.buttonValue ?? ff.options?.[0] ?? "";
              if (opt) void commitFormFieldValue(ff, opt, 0);
            } else {
              openFormEditorFor(ff);
            }
            return;
          } else if (e.type === "pointerup" && downScreenRef.current) {
            const curFill = useFormsUiStore.getState().activeFillField;
            if (curFill?.docId === docIdRef.current) {
              useFormsUiStore.getState().setActiveFillField(null, null);
            }
          }
        }
      }
    }
    if (panning.current) {
      panning.current = null;
      return;
    }
    if (zoomBoxRef.current) {
      const box = zoomBoxRef.current;
      zoomBoxRef.current = null;
      const out = isZoomOutModifier(e) || box.out;
      const w = Math.abs(box.cur.x - box.start.x);
      const h = Math.abs(box.cur.y - box.start.y);
      const el = containerRef.current;
      const page = pageRef.current;
      if (w > 8 && h > 8 && el && page) {
        // Box-zoom: fit the dragged rectangle to the viewport (or zoom out when mod held).
        const cont = el.getBoundingClientRect();
        const bx = Math.min(box.start.x, box.cur.x);
        const by = Math.min(box.start.y, box.cur.y);
        const centerCanon = screenToPdf(vpRef.current, page.height, bx + w / 2, by + h / 2);
        const factor = computeZoomBoxFactor(w, h, cont.width, cont.height, out);
        const newScale = clampScale(vpRef.current.scale * factor);
        commit({
          scale: newScale,
          offsetX: cont.width / 2 - centerCanon.x * newScale,
          offsetY: cont.height / 2 - (page.height - centerCanon.y) * newScale,
        });
      } else {
        // No drag → point zoom in (or out with Alt/Ctrl/Cmd/Shift) at the cursor.
        const f = out ? 1 / ZOOM_TOOL_STEP : ZOOM_TOOL_STEP;
        commit(zoomAt(vpRef.current, box.start.x, box.start.y, f));
      }
      drawGhostRef.current();
      return;
    }
    const tool = useSceneStore.getState().activeTool;
    // Text Highlight / Select Redact: turn the just-made selection into marks.
    if (isTextMarkTool(tool)) {
      commitTextMarks(tool === "redactselect" ? "redaction" : "highlight");
      return;
    }
    if (isNavTool(tool)) return;
    const pt = docPoint(e);
    /*
     * ⚠⚠ `hadGesture` — the TOOL only hears an up that a real press began.
     * `onPointerLeave` synthesises an up so a drag running off the canvas still
     * finishes, and `NoteTool`/`FlagTool` place on the up ALONE, so a bare
     * leave (mouse travelling to a menu, no press) placed a markup. Measured
     * 2026-09-03: rows 0 → 1 with no click, and the editor overlay then covered
     * the menu bar.
     *
     * ⚠⚠⚠ **THE GUARD BELONGS HERE AND NOT ON THE `onPointerLeave` CALL**, and
     * a regression is what taught me the difference. Guarding the call skipped
     * this dispatch *and every teardown above it* — `probe-snapguides` caught it
     * within one suite run: with Snap to Markup off the guideline layer still
     * painted 905 px, because a bare leave no longer cleared it. **Cleanup and
     * tool dispatch are two jobs and only one of them wanted a gesture.**
     */
    if (pt && hadGesture) getTool(tool).onPointerUp(snapForTool(pt, e, tool), makeToolCtx());
    liveDrawStartRef.current = null;
    snapHitRef.current = null; // gesture over — drop the indicator
  };

  // Right-click a markup → a small context menu: edit text, add/remove leaders,
  // bends, and poly vertices. The geometry lives in scene/transform; each action
  // is one undoable ModifyMarkupsCommand.
  const onContextMenu = (e: ReactMouseEvent) => {
    const el = containerRef.current;
    const page = pageRef.current;
    if (!el || !page) return;
    retargetFromPointer(e.clientX, e.clientY);
    const rect = el.getBoundingClientRect();
    const pt = screenToCanon(e.clientX - rect.left, e.clientY - rect.top);

    // §1344 — right-click selected PDF text to search for it. Handled before
    // markup hit-testing: while Text Select is active the text layer is what the
    // pointer is addressing, so a markup underneath is not the target.
    if (useSceneStore.getState().activeTool === "textselect") {
      const picked = (window.getSelection()?.toString() ?? "").replace(/\s+/g, " ").trim();
      if (picked) {
        e.preventDefault();
        setCtxMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            { label: `Search for “${ellipsize(picked)}”`, onClick: () => searchForText(picked) },
            { label: "Copy", onClick: () => void navigator.clipboard?.writeText(picked) },
          ],
        });
        return;
      }
    }

    if (useSceneStore.getState().activeTool === "editimage") {
      const st = useEditImageStore.getState();
      if (st.docId === docIdRef.current && st.page === pageIndexRef.current) {
        let hitImg: PageImageItem | undefined;
        for (let i = st.images.length - 1; i >= 0; i--) {
          const im = st.images[i]!;
          if (
            pt.x >= im.rect.x &&
            pt.x <= im.rect.x + im.rect.width &&
            pt.y >= im.rect.y &&
            pt.y <= im.rect.y + im.rect.height
          ) {
            hitImg = im;
            break;
          }
        }
        if (hitImg) {
          e.preventDefault();
          st.setSelectedId(hitImg.id);
          drawGhostRef.current();
          const chosen = hitImg;
          setCtxMenu({
            x: e.clientX,
            y: e.clientY,
            items: [
              {
                label: "Replace Image…",
                onClick: () => bus.emit("edit:replaceImage", { docId: docIdRef.current, page: pageIndexRef.current }),
              },
              {
                label: "Delete Image",
                onClick: () => void runDeletePageImage(docIdRef.current, chosen),
              },
            ],
          });
          return;
        }
      }
    }

    const hit = hitTestTop(pt);
    // Right-clicking one of several already-selected markups keeps the multi-
    // selection and offers Align / Distribute (they act on the whole selection).
    const sel = scene().selection;
    const multi = !!hit && sel.length >= 2 && sel.includes(hit.id);
    const items = hit
      ? buildMarkupContextItems(hit, pt, {
          docId: docIdRef.current,
          scale: vpRef.current.scale,
          scene,
          formatBrushActive: () => !!useSceneStore.getState().formatBrush,
          dispatch: (cmd, args) => void conductor.dispatch(cmd, args),
          execute: (cmd) => history.execute(cmd),
          emitPanelOpen: (panelId) => bus.emit("panel:open", { id: panelId }),
          emitLegendEdit: (dId, mId) => bus.emit("legend:edit", { docId: dId, id: mId }),
          getTool,
          makeToolCtx,
          openTextEditor,
          openCalloutEditor,
          openDimTextEditor,
          openDimNoteEditor,
          copySelection,
          cutSelection,
          bim: {
            activeElement: () => {
              const node = useModel3DStore.getState().selectedNodeByDoc[docIdRef.current];
              return node ? { id: node.id, label: node.label } : null;
            },
            inspect: (target) => {
              const dId = docIdRef.current;
              useModel3DStore.getState().setPendingFocus({
                docId: dId,
                ...(target.bimElementId ? { elementId: target.bimElementId } : {}),
                ...(target.bimPinId ? { pinId: target.bimPinId } : {}),
              });
              bus.emit("panel:open", { id: "3d-model" });
              window.setTimeout(() => {
                if (target.bimPinId) {
                  bus.emit("model3d:focusPin", { pinId: target.bimPinId, isolate: false });
                } else if (target.bimElementId) {
                  bus.emit("model3d:focusElement", { elementId: target.bimElementId, isolate: false });
                }
              }, 80);
            },
            linkToActive: (target) => {
              const dId = docIdRef.current;
              const node = useModel3DStore.getState().selectedNodeByDoc[dId];
              if (!node) return;
              history.execute(
                new ModifyMarkupsCommand(dId, [target], [{ ...target, bimElementId: node.id }]),
              );
            },
          },
        })
      : [];
    if (multi) items.unshift(...alignMenuItems(sel.length, docIdRef.current, (cmd, args) => void conductor.dispatch(cmd, args)));
    // Empty space: offer Paste (at the cursor) + Paste in Place when the clipboard
    // has content, then the insert-at-cursor verbs (convention rule 2).
    if (!hit && hasClipboard()) {
      items.push({ label: "Paste here", onClick: () => pasteAt(pt) });
      items.push({ label: "Paste in Place", onClick: () => pasteInPlace() });
    }
    if (!hit) {
      items.push(...insertHereItems(pt, items.length > 0, getTool, makeToolCtx));
      items.push({
        label: "Inspect Point in 3D Model",
        separatorBefore: true,
        onClick: () => {
          const curId = docIdRef.current;
          const curPg = pageIndexRef.current;
          const sz = curId ? docRegistry.get(curId)?.pageSizes.get(curPg) : undefined;
          const label = curId ? usePageModelStore.getState().byDoc[curId]?.[curPg]?.label : undefined;
          const hitSpace = curId
            ? spacesOf(curId).spaces.find((sp) => sp.page === curPg && pointInPolygon(pt, sp.points))
            : undefined;
          bus.emit("panel:open", { id: "3d-model" });
          window.setTimeout(() => {
            bus.emit("model3d:syncFrom2D", {
              xPt: pt.x,
              yPt: pt.y,
              pageW: sz?.width ?? 612,
              pageH: sz?.height ?? 792,
              ...(label ? { sheetLabel: label } : {}),
              ...(hitSpace ? { spaceName: hitSpace.bimRoomName ?? hitSpace.name } : {}),
            });
          }, 80);
        },
      });
    }
    if (items.length === 0) {
      setCtxMenu(null);
      return; // nothing actionable under the cursor → let the native menu through
    }
    e.preventDefault();
    // Collapse to the hit only for a fresh single-target right-click (so grips
    // show); a multi-selection right-click preserves the group. A grouped markup
    // selects its whole group (it's a unit).
    if (hit && !multi)
      useSceneStore.getState().setSelection(docIdRef.current, groupSiblingIds(scene().markups, hit.id));
    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  /**
   * §1344 — hand a text selection to the Search panel. The REQUEST goes in the
   * store (it has to survive the panel mounting a tick later); the event only
   * asks the app to open the dock, which the Viewport cannot do itself.
   */
  function searchForText(query: string): void {
    useSearchStore.getState().requestRun(query);
    bus.emit("search:run", undefined);
  }

  // Text Highlight: read the current PDF-text selection, MERGE its per-line
  // rectangles (getClientRects returns overlapping duplicates), and add one
  // translucent box per merged run (one undoable step). Handles multi-line (one
  // box per line, either drag direction) and vertical text (its line rects are
  // the tall/narrow selection boxes). Stays active so several passages can be
  // marked; Esc exits.
  /**
   * Turn the current text selection into markups — one per selected run.
   *
   * ## ⚠⚠ TWO TOOLS, ONE GEOMETRY, AND THAT IS THE WHOLE REASON FOR THE
   * PARAMETER
   *
   * Text Highlight and Select Redact differ only in what they EMIT. Everything
   * hard here is shared and already correct: per-span oriented boxes for rotated
   * or vertical text, the caret-word path, merging `getClientRects`' overlapping
   * duplicates into one box per line, and — the one that costs a document if it
   * is wrong — **carrying the page each box was measured on**, because a
   * selection can span two sheets.
   *
   * ▶ A second copy of that for redaction is precisely the defect this codebase
   * keeps finding (`actions.ts`: *"a second copy of that geometry is precisely
   * the defect this codebase keeps finding"*). So `kind` picks the markup and
   * nothing else.
   *
   * ⚠⚠ A redaction mark from here is byte-for-byte the shape `redactionMarkup`
   * builds from a drag — `type: "redaction"`, black fill, red stroke. The
   * Redaction panel collects on `m.type === "redaction"` and Apply purges every
   * one identically, so **nothing downstream can tell which gesture drew it.**
   * A "redaction" that Apply did not recognise would look redacted and not be,
   * which is the worst outcome this file can produce.
   */
  /**
   * The app-managed text drag's WINDOW listeners (see `textCaretAt`).
   *
   * ⚠⚠⚠ **`dragstart` IS CANCELLED WHILE A TEXT DRAG IS IN PROGRESS — measured on
   * Chromium 1228 (Linux), 2026-09-16.** The first extension makes a non-collapsed
   * selection under a held button, and that build then starts a NATIVE DRAG-AND-DROP
   * of the selected text: `dragstart`, `pointercancel`, the selection cleared, and
   * the remaining moves arrive as `drag` events — one caret query and silence.
   * Chromium 1243 (the Mac) never started it, so the first fix passed there and failed
   * there. A text-select gesture is never a drag of the text it is selecting.
   * ⚠ And the extension listens on the WINDOW, not the canvas: a drag that leaves
   * the canvas keeps selecting, and nothing that interrupts the canvas's pointer
   * stream can end it silently. A release anywhere ends it; if it lands off the
   * canvas, the marks are committed here because the canvas never saw the up.
   */
  useEffect(() => {
    const onDragStart = (e: DragEvent) => {
      if (textDragRef.current) e.preventDefault();
    };
    const onMove = (e: PointerEvent) => {
      const a = textDragRef.current;
      if (!a || !textDragButtonRef.current) return;
      const focus = textCaretAt(e.clientX, e.clientY);
      const sel = window.getSelection();
      if (!focus || !sel || !focus.node.isConnected) return; // keep the extent it had
      if ("pending" in a) {
        // The first run the pointer reaches is where the drag begins.
        textDragRef.current = focus;
        textDragFocusRef.current = focus;
        sel.setBaseAndExtent(focus.node, focus.offset, focus.node, focus.offset);
        return;
      }
      textDragFocusRef.current = focus;
      if (a.node.isConnected) sel.setBaseAndExtent(a.node, a.offset, focus.node, focus.offset);
    };
    /**
     * ⚠⚠⚠ **THE BROWSER'S OWN DRAG-SELECT RUNS AFTER `onMove`, AND BETWEEN RUNS IT
     * UNDID IT.** Measured 2026-09-27 (Chromium 1243, ARCH D sheet at 36 %):
     * `onMove` set "GENERAL NOTES"@0→@13 on every `pointermove`, and that
     * `mousemove`'s default action then moved the FOCUS to (layer DIV, 13) — a DOM
     * index, the title block — and the release read THAT. Above the ~0.24
     * text-scale threshold (see `textCaretAt`) native extension is live, so two
     * writers shared the selection and the browser wrote last.
     * ⚠ `preventDefault()` on `mousemove` does NOT stop it — tried and measured,
     * identical 69-mark result. Cancelling `selectstart` would, but it also kills
     * the caret a click places and a double-click's word, which Text Select uses.
     * ▶ So the app's selection is RE-ASSERTED: on every `selectionchange` while
     * the drag is live (so what is shown is what will be marked), and once more
     * at `pointerup` in the CAPTURE phase — before either commit site reads it,
     * because an input event can be dispatched ahead of a queued
     * `selectionchange`. A drag that never found a run leaves no selection.
     * Nothing is re-asserted before the first move, so a click or double-click
     * stays the browser's.
     */
    const reassert = () => {
      const a = textDragRef.current;
      if (!a || !textDragButtonRef.current) return;
      const sel = window.getSelection();
      if (!sel) return;
      if ("pending" in a) {
        if (sel.rangeCount) sel.removeAllRanges();
        return;
      }
      // ⚠ Only once the app has EXTENDED it. A press that has not moved is the
      // browser's: its click caret, and the word a double-click selects.
      const f = textDragFocusRef.current;
      if (!f) return;
      if (
        sel.anchorNode === a.node &&
        sel.anchorOffset === a.offset &&
        sel.focusNode === f.node &&
        sel.focusOffset === f.offset
      ) {
        return;
      }
      if (a.node.isConnected && f.node.isConnected) sel.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
    };
    const onUp = () => {
      if (!textDragRef.current) return; // the canvas handled the release
      textDragRef.current = null;
      textDragButtonRef.current = false;
      const tool = useSceneStore.getState().activeTool;
      if (isTextMarkTool(tool)) commitTextMarksRef.current(tool === "redactselect" ? "redaction" : "highlight");
    };
    window.addEventListener("dragstart", onDragStart, true);
    window.addEventListener("pointermove", onMove, true);
    document.addEventListener("selectionchange", reassert);
    window.addEventListener("pointerup", reassert, true);
    // ⚠ BUBBLE phase, so the canvas's own onPointerUp (React, at the root) runs first.
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("dragstart", onDragStart, true);
      window.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("selectionchange", reassert);
      window.removeEventListener("pointerup", reassert, true);
      window.removeEventListener("pointerup", onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commitTextMarks = (kind: "highlight" | "redaction") => {
    const page = pageRef.current;
    const container = containerRef.current;
    const sel = window.getSelection();
    if (!page || !container || !sel || sel.rangeCount === 0) return;
    const rect = container.getBoundingClientRect();
    const settings = useSettingsStore.getState().settings;
    const redacting = kind === "redaction";
    const hi = resolveToolStyle(settings, redacting ? "redaction" : "highlight");
    // ⚠ A redaction's colours are FIXED, not a user style: the black fill is what
    // covers the content and the red stroke is what says "this is not applied
    // yet". `redactionMarkup` hard-codes both for the drag path; the same two
    // values are hard-coded here rather than resolved, so the two gestures
    // cannot drift apart on the one property that carries the warning.
    const color = redacting ? "#000000" : (hi.fillColor ?? "#ffff00");
    const opacity = redacting ? 1 : hi.fillColor ? hi.fillOpacity : 0.4;
    const layout = pageStack();
    const marks: Markup[] = [];
    /**
     * ⚠⚠ **Every box carries the page it was measured on.** A selection can now
     * span two sheets, so "the current page" is not an answer — half the
     * highlights would land on the wrong drawing, at coordinates that are
     * perfectly plausible on it.
     */
    const mk = (pg: number, x: number, y: number, w: number, h: number, rotation?: number) =>
      marks.push({
        id: newId(),
        page: pg,
        layerId: scene().activeLayerId,
        ...hi,
        fillColor: color,
        fillOpacity: opacity,
        // ⚠ A highlight has no outline; a redaction's RED STROKE is what
        // distinguishes an unapplied mark from a black box that is already burnt
        // in, so it must survive here exactly as it does on the drag path.
        ...(redacting ? { strokeColor: "#ff3b30" } : { noStroke: true }),
        author: currentAuthor(),
        createdAt: Date.now(),
        subject: redacting ? "Redaction" : "Highlight",
        type: redacting ? "redaction" : "highlight",
        x,
        y,
        width: w,
        height: h,
        // Lock future endpoint edits to this text run's axis + length.
        anchorX: x + w / 2,
        anchorY: y + h / 2,
        maxWidth: w,
        ...(rotation ? { rotation } : {}),
      });

    // Rotation of a text-layer span (screen radians) from its transform matrix.
    const spanAngle = (span: Element): number => {
      const t = getComputedStyle(span).transform;
      if (!t || t === "none") return 0;
      const m = new DOMMatrix(t);
      return Math.atan2(m.b, m.a);
    };
    // The ORIENTED canonical box hugging a whole text-layer span (angle 0 →
    // axis-aligned). Text layer is scale-1 = canonical pts, Y-down, so a span
    // corner maps through its CSS transform + offset with one Y-flip.
    const spanBox = (
      span: HTMLElement,
      pageHeight: number,
    ): { x: number; y: number; w: number; h: number; rot?: number } | null => {
      const cs = getComputedStyle(span);
      const M = new DOMMatrix(cs.transform === "none" ? undefined : cs.transform);
      const [ox, oy] = cs.transformOrigin.split(" ").map((v) => parseFloat(v) || 0);
      const L = span.offsetLeft;
      const T = span.offsetTop;
      const W = span.offsetWidth;
      const H = span.offsetHeight;
      const toCanon = (lx: number, ly: number) => {
        const tx = ox + M.a * (lx - ox) + M.c * (ly - oy) + M.e;
        const ty = oy + M.b * (lx - ox) + M.d * (ly - oy) + M.f;
        return { x: L + tx, y: pageHeight - (T + ty) };
      };
      const c0 = toCanon(0, 0);
      const c1 = toCanon(W, 0);
      const c3 = toCanon(0, H);
      const cc = toCanon(W / 2, H / 2);
      const w = Math.hypot(c1.x - c0.x, c1.y - c0.y);
      const h = Math.hypot(c3.x - c0.x, c3.y - c0.y);
      if (w < 1 || h < 1) return null;
      const ang = Math.atan2(c1.y - c0.y, c1.x - c0.x); // canonical CCW
      return { x: cc.x - w / 2, y: cc.y - h / 2, w, h, rot: ang || undefined };
    };

    if (sel.isCollapsed) {
      // A click (no drag): highlight just the text run under the caret — precise
      // for dense text where a drag catches neighbouring words. The behaviour
      // setting picks whole-run ("line") vs the single word under the cursor.
      const n = sel.anchorNode;
      const el = n ? (n.nodeType === 1 ? (n as Element) : n.parentElement) : null;
      // ⚠ The page comes from the span's OWN host, not from the active page —
      // the caret may be on a sheet the pointer has since left.
      const caretPage = textPageOf(el);
      const caretBox = caretPage == null ? null : pageBox(layout, caretPage);
      const span = el && caretBox && el.tagName === "SPAN" ? (el as HTMLElement) : null;
      const wordMode = settings.behavior.highlightClickMode === "word";
      if (span && wordMode && n && n.nodeType === 3) {
        // Find the word around the caret offset and box it from its two caret
        // points (works at any angle — the points ride the text centre-line).
        const text = n.textContent ?? "";
        const off = sel.anchorOffset;
        const isWord = (ch: string) => /\S/.test(ch);
        let ws = off;
        let we = off;
        while (ws > 0 && isWord(text[ws - 1])) ws--;
        while (we < text.length && isWord(text[we])) we++;
        if (we > ws) {
          const caret = (o: number) => {
            const r = document.createRange();
            r.setStart(n, o);
            r.setEnd(n, o);
            const rr = r.getBoundingClientRect();
            return screenToPdf(
              anchoredVp(caretBox!),
              caretBox!.height,
              rr.left + rr.width / 2 - rect.left,
              rr.top + rr.height / 2 - rect.top,
            );
          };
          const a1 = caret(ws);
          const a2 = caret(we);
          const w = Math.hypot(a2.x - a1.x, a2.y - a1.y);
          if (w >= 1) {
            const ang = Math.atan2(a2.y - a1.y, a2.x - a1.x);
            const cxw = (a1.x + a2.x) / 2;
            const cyw = (a1.y + a2.y) / 2;
            const hgt = span.offsetHeight;
            mk(caretPage!, cxw - w / 2, cyw - hgt / 2, w, hgt, ang || undefined);
          }
        }
      } else if (span) {
        const b = spanBox(span, caretBox!.height);
        if (b) mk(caretPage!, b.x, b.y, b.w, b.h, b.rot);
      }
      sel.removeAllRanges();
      if (marks.length) history.execute(new AddMarkupsCommand(docIdRef.current, marks));
      return;
    }

    // ⚠ Every visible sheet's host, not one — a drag that crosses a page
    // boundary selects spans in two of them, and looking in only the active
    // one silently drops half the selection.
    const selSpans: { span: HTMLElement; page: number }[] = [];
    for (const [pg, { host }] of textHostsRef.current) {
      for (const span of Array.from(host.querySelectorAll("span")) as HTMLElement[]) {
        if (sel.containsNode(span, true)) selSpans.push({ span, page: pg });
      }
    }
    const rotated = selSpans.some(({ span }) => Math.abs(spanAngle(span)) > 0.02);

    if (rotated) {
      // Rotated / vertical / diagonal text: one oriented box per selected span so
      // the highlight hugs the glyphs at their angle.
      for (const { span, page: pg } of selSpans) {
        const box = pageBox(layout, pg);
        if (!box) continue;
        const b = spanBox(span, box.height);
        if (b) mk(pg, b.x, b.y, b.w, b.h, b.rot);
      }
    }
    if (!marks.length) {
      // Axis-aligned path (horizontal text, or the getBoxQuads fallback): exact
      // selection rectangles, merged so a multi-line selection yields one box per
      // line (getClientRects returns overlapping duplicates).
      type Box = { left: number; top: number; right: number; bottom: number };
      const merged: Box[] = [];
      const area = (x: Box) => (x.right - x.left) * (x.bottom - x.top);
      for (let ri = 0; ri < sel.rangeCount; ri++) {
        for (const r of Array.from(sel.getRangeAt(ri).getClientRects())) {
          if (r.width < 1 || r.height < 1) continue;
          const b: Box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
          const overlap = merged.find((m) => {
            const ix = Math.max(0, Math.min(b.right, m.right) - Math.max(b.left, m.left));
            const iy = Math.max(0, Math.min(b.bottom, m.bottom) - Math.max(b.top, m.top));
            const min = Math.min(area(b), area(m));
            return min > 0 && (ix * iy) / min > 0.4;
          });
          if (overlap) {
            overlap.left = Math.min(overlap.left, b.left);
            overlap.top = Math.min(overlap.top, b.top);
            overlap.right = Math.max(overlap.right, b.right);
            overlap.bottom = Math.max(overlap.bottom, b.bottom);
          } else {
            merged.push(b);
          }
        }
      }
      for (const b of merged) {
        /**
         * ⚠⚠ The page is resolved from the box's own CENTRE, through the map
         * that REFUSES off-page. A selection rectangle sits over the sheet whose
         * text it came from, so a refusal here means the rect is in the gap —
         * and the honest answer is to drop it rather than to attribute it to
         * whichever sheet happened to be active.
         */
        const hit = screenToPage(
          vpRef.current,
          layout,
          (b.left + b.right) / 2 - rect.left,
          (b.top + b.bottom) / 2 - rect.top,
        );
        if (!hit) continue;
        const p0 = screenToCanon(b.left - rect.left, b.top - rect.top, hit.page);
        const p1 = screenToCanon(b.right - rect.left, b.bottom - rect.top, hit.page);
        mk(hit.page, Math.min(p0.x, p1.x), Math.min(p0.y, p1.y), Math.abs(p1.x - p0.x), Math.abs(p1.y - p0.y));
      }
    }
    sel.removeAllRanges();
    if (marks.length) history.execute(new AddMarkupsCommand(docIdRef.current, marks));
  };
  commitTextMarksRef.current = commitTextMarks;

  const onPointerLeave = (e: ReactPointerEvent) => {
    /* ⚠ A TEXT drag outlives the canvas: its end is the window's pointerup. This
       handler finishes the gesture as if released, which used to cut a selection
       short (and commit its highlights) the moment the pointer crossed the canvas
       edge — or when a cancelled pointer fired `pointerleave` mid-drag. */
    if (textDragRef.current && textDragButtonRef.current) {
      bus.emit("cursor:moved", null);
      cursorScreenRef.current = null;
      return;
    }
    bus.emit("cursor:moved", null);
    if (syncModeRef.current !== "off") {
      bus.emit("viewsync:cursor", { paneId: paneIdRef.current, clear: true });
    }
    // Drop the crosshair/ruler cursor markers when the pointer leaves the canvas.
    cursorScreenRef.current = null;
    /**
     * ⚠⚠ **AND THE HYPERLINK HOVER, which only survived because it used to be
     * invisible.** The hover state is cleared in `onPointerMove`, which fires
     * only while the pointer is ON the canvas — so moving off it to a panel, or
     * out of the window, left `hoverLinkRef` pointing at the last link.
     *
     * ▶ That did not show while EVERY link was outlined all the time: one of
     * them merely stayed brighter. Now that the outline follows the cursor, a
     * stale one is a box sitting on the sheet with the cursor nowhere near it.
     * **The old behaviour was hiding this, not avoiding it** — found by
     * `probe-links.mjs`'s return-to-baseline control, which is the check that
     * exists because "more outline when hovering" is also true of a box that
     * never goes away.
     */
    if (hoverLinkRef.current !== null || hoverSigFieldRef.current !== null || hoverFormFieldRef.current !== null) {
      hoverLinkRef.current = null;
      hoverSigFieldRef.current = null;
      hoverFormFieldRef.current = null;
      setHoverLink(null);
      setHoverSigField(null);
      setFormCursor(null);
      drawGhostRef.current();
    }
    if (useSettingsStore.getState().settings.behavior.showCrosshair) drawGhostRef.current();
    /*
     * ⚠ UNCONDITIONAL, and deliberately so. `onPointerUp` carries teardown —
     * panning, the box-zoom, the guideline layer — that a leave must still run;
     * guarding this call instead of the tool dispatch below regressed exactly
     * that, and `probe-snapguides` caught it. The gesture test lives on the one
     * line that hands the up to the TOOL.
     */
    onPointerUp(e);
  };

  const finishTextEditor = () => {
    editorActiveRef.current = false;
    setEditor(null);
    if (useSettingsStore.getState().settings.behavior.revertToSelectAfterDraw) {
      useSceneStore.getState().setActiveTool("select");
    }
    drawMarkupsRef.current();
  };

  const commitText = () => {
    if (!editorActiveRef.current || !editor) return;
    const id = docIdRef.current;
    const vp = vpRef.current;

    // Dimension-note mode: write the label comment (empty clears it) via one
    // undoable step, then close. No text-markup geometry involved.
    if (editor.mode === "dimnote") {
      if (editor.markupId) {
        const old = scene().markups.find((m) => m.id === editor.markupId);
        if (old && (old.labelComment ?? "") !== editor.content) {
          history.execute(
            new ModifyMarkupsCommand(id, [old], [{ ...old, labelComment: editor.content }]),
          );
        }
      }
      finishTextEditor();
      return;
    }

    // Note mode: write the sticky note's body (empty allowed — a blank note is
    // still a valid marker) via one undoable step, then close.
    if (editor.mode === "note") {
      if (editor.markupId) {
        const old = scene().markups.find((m) => m.id === editor.markupId);
        if (old && old.type === "note" && old.content !== editor.content) {
          history.execute(new ModifyMarkupsCommand(id, [old], [{ ...old, content: editor.content }]));
        }
      }
      finishTextEditor();
      return;
    }

    // Manual-dimension text mode: write the user text (empty allowed) via one
    // undoable step, then close.
    if (editor.mode === "dimtext") {
      if (editor.markupId) {
        const old = scene().markups.find((m) => m.id === editor.markupId);
        if (old && old.type === "lengthdim" && (old.manualText ?? "") !== editor.content) {
          history.execute(
            new ModifyMarkupsCommand(id, [old], [{ ...old, manualText: editor.content }]),
          );
        }
      }
      finishTextEditor();
      return;
    }

    const fontPt = editor.fontPx / vp.scale;
    const content = editor.content;
    /**
     * The per-run typography of the markup being edited, RE-FITTED to the text
     * just typed (`engine/scene/textSpan.ts`).
     *
     * ⚠⚠ **The inline editor is a plain `<textarea>` and cannot express runs**, so
     * it neither creates nor edits them — it only has to avoid DESTROYING ones a
     * §24.0 sidebar panel put there. `compactSpans` re-fits the existing overlay
     * to the new characters (runs consume them in order, the remainder takes the
     * box style) and returns `undefined` the moment the result says nothing the
     * box style does not. ⚠ The styles can land on the wrong characters after a
     * mid-string edit here; that degradation is the documented cost of `content`
     * winning, and it beats a typed word rendering as the one it replaced.
     */
    const editing = editor.markupId
      ? scene().markups.find((m) => m.id === editor.markupId)
      : undefined;
    const editSpans =
      editing && (editing.type === "text" || editing.type === "callout")
        ? compactSpans({ ...editing, content })
        : undefined;
    /** `editor` plus that overlay — what every measurement below must size against. */
    const editorText = { ...editor, spans: editSpans, textColor: editor.color };

    // Callout mode: create/update the callout's text box (leaders preserved).
    if (editor.mode === "callout") {
      if (content.trim() === "") {
        if (editor.markupId) history.execute(new DeleteMarkupsCommand(id, [editor.markupId]));
        finishTextEditor();
        return;
      }
      // Match the live hugged editing box exactly: same slack width, height by
      // wrapping at that width.
      const capPx = editor.maxWidthPx ?? editor.widthPx;
      const width = calloutHugWidthPx(content, editor.fontPx, editorText, capPx, vp.scale) / vp.scale;
      const height = measureTextBox(content, fontPt, editorText, width).height;
      // Callout editor is centre-anchored: place the box's min-corner so the box
      // stays centred on the anchor (the double-click point).
      const x = editor.boxCenter ? editor.anchor.x - width / 2 : editor.anchor.x;
      const y = editor.boxCenter ? editor.anchor.y - height / 2 : editor.anchor.y - height;
      if (editor.markupId) {
        const old = editing;
        if (old && old.type === "callout") {
          history.execute(
            new ModifyMarkupsCommand(id, [old], [
              { ...old, content, width, height, x, y, ...(editSpans ? { spans: editSpans } : { spans: undefined }) },
            ]),
          );
        }
      } else if (editor.calloutLeader && editor.calloutLeader.length) {
        const settings = useSettingsStore.getState().settings;
        const style = resolveToolStyle(settings, "callout");
        const m: CalloutMarkup = {
          id: newId(),
          page: pageIndexRef.current,
          layerId: scene().activeLayerId,
          ...style,
          author: currentAuthor(),
          createdAt: Date.now(),
          subject: "Callout",
          type: "callout",
          // Callouts default to no box around the text (no border, no fill);
          // the leader still draws (its colour falls back to strokeColor).
          noStroke: true,
          fillColor: null,
          x,
          y,
          width,
          height,
          content,
          fontFamily: editor.fontFamily,
          fontSize: fontPt,
          textColor: editor.color,
          bold: editor.bold,
          italic: editor.italic,
          underline: editor.underline,
          align: editor.align,
          lineHeight: editor.lineHeight,
          leaders: [editor.calloutLeader],
        };
        history.execute(new AddMarkupCommand(id, m));
      }
      finishTextEditor();
      return;
    }

    if (content.trim() === "") {
      if (editor.markupId) history.execute(new DeleteMarkupsCommand(id, [editor.markupId]));
      finishTextEditor();
      return;
    }

    // Fit-to-text (a plain click, or the global option) auto-sizes the box; a kept
    // (dragged) box keeps its width + height so it stays the size you drew.
    const fit = editor.autoSize || useSettingsStore.getState().settings.text.fitToText;
    const boxW = editor.widthPx / vp.scale;
    const { width, height } = fit
      ? measureTextBox(content, fontPt, editorText, boxW)
      : { width: boxW, height: editor.boxHeight ?? measureTextBox(content, fontPt, editorText, boxW).height };
    const x = editor.anchor.x;
    const y = editor.anchor.y - height; // canonical min-corner (box extends down on screen)

    if (editor.markupId) {
      const old = editing;
      if (old && old.type === "text") {
        // Where the box lands is `engine/scene/textBox`'s decision, not this
        // function's — an imported tool-chest stamp's label lives in a FRAME
        // (`vAlign: "middle"`) that typing must not move or resize, and the
        // rule needs to be testable without a DOM. `autoSize` is preserved for
        // such a frame too: writing `true` onto it would declare a stamp's
        // geometry to be a shrink-wrap.
        const box = placeEditedTextBox(old, { width, height }, { fit });
        const framed = old.vAlign === "middle";
        history.execute(
          new ModifyMarkupsCommand(id, [old], [
            {
              ...old, content, ...box,
              autoSize: framed ? old.autoSize : editor.autoSize,
              ...(editSpans ? { spans: editSpans } : { spans: undefined }),
            },
          ]),
        );
      }
    } else {
      const settings = useSettingsStore.getState().settings;
      const m: TextMarkup = {
        id: newId(),
        page: pageIndexRef.current,
        layerId: scene().activeLayerId,
        strokeColor: editor.color,
        strokeWidth: 1,
        strokeOpacity: 1,
        fillColor: settings.text.highlight ?? null,
        fillOpacity: 1,
        lineStyle: "solid",
        author: currentAuthor(),
        createdAt: Date.now(),
        subject: SUBJECT.text,
        type: "text",
        x,
        y,
        width,
        height,
        content,
        fontFamily: editor.fontFamily,
        fontSize: fontPt,
        textColor: editor.color,
        bold: editor.bold,
        italic: editor.italic,
        underline: editor.underline,
        align: editor.align,
        lineHeight: editor.lineHeight,
        autoSize: editor.autoSize,
      };
      history.execute(new AddMarkupCommand(id, m));
    }
    finishTextEditor();
  };

  /* §138 — the base hint, plus the typed-dimension hint for any tool that takes
     one. Joined rather than replaced: the arrow's own gesture still needs
     explaining, and the two facts are independent. */
  const toolHint = [
    TOOL_HINTS[activeTool],
    typeof getTool(activeTool).precisionCommit === "function" ? PRECISION_HINT : null,
  ].filter(Boolean).join(" · ") || undefined;
  // Track 4: idle adjacent & linked-detail base-raster sheet prefetch warmup.
  useEffect(() => {
    const pCount = useDocumentsStore.getState().documents.find((d) => d.id === docId)?.pageCount ?? 0;
    if (!docId || pCount <= 1) return;
    let cancelled = false;
    const linksOnPage = useLinksStore.getState().ofDoc(docId).hyperlinks.filter(
      (h) => h.page === currentPageIdx && h.action.kind === "jumpPage",
    );
    const linkedTargets = linksOnPage
      .map((h) => (h.action.kind === "jumpPage" ? h.action.page : undefined))
      .filter((p): p is number => typeof p === "number" && p >= 0 && p < pCount);
    void import("../engine/render/sheetPrefetchCache").then((m) => {
      if (!cancelled) m.scheduleAdjacentSheetPrefetch(docId, currentPageIdx, pCount, linkedTargets);
    });
    return () => {
      cancelled = true;
      if (hoverPeekTimerRef.current) {
        clearTimeout(hoverPeekTimerRef.current);
        hoverPeekTimerRef.current = null;
      }
      setHoverLinkPeek(null);
      void import("../engine/render/sheetPrefetchCache").then((m) => m.cancelAdjacentSheetPrefetch());
    };
  }, [docId, currentPageIdx]);

  // Lazily subscribe to AI panel Auto-Room proposals & Drawing Graph edges for canvas ghost preview
  // without pulling `aiPanelStore` into the startup `index-*.js` chunk.
  useEffect(() => {
    let unsub: (() => void) | null = null;
    let alive = true;
    void import("../state/aiPanelStore").then(({ useAiPanelStore }) => {
      if (!alive) return;
      const sync = (st: ReturnType<typeof useAiPanelStore.getState>) => {
        aiOverlayRef.current = {
          proposals: st.autoRoomProposals,
          hoveredRoomId: st.hoveredAutoRoomId,
          graphEdges: st.drawingGraph?.edges ?? [],
          vectorTraceArmed: st.vectorTraceArmed,
          hoveredVectorTrace: st.hoveredVectorTrace,
          slipSheetOverlayEnabled: st.slipSheetOverlayEnabled,
          slipSheetResnapItems: st.slipSheetResnapItems,
        };
        drawGhostRef.current();
      };
      sync(useAiPanelStore.getState());
      unsub = useAiPanelStore.subscribe(sync);
    });
    return () => {
      alive = false;
      unsub?.();
    };
  }, []);

  return (
    <>
      <div className="viewport-wrap">
        <SheetAutoDetectBanner docId={docId} page={currentPageIdx} />
        <div
          ref={containerRef}
          className="viewport"
          /**
           * The document this viewport is showing.
           *
           * ⚠ A TESTABILITY AFFORDANCE, and it earns its keep. Every automated
           * check that drives a document-scoped feature needs the live `docId`,
           * and there was no way to obtain one: Vite's dev graph duplicates
           * modules, so a store read from the console is a different instance
           * (HANDOFF trap 13a), and the bus events that carry a docId are
           * emitted by modules that may hold a different copy of `bus.ts` than
           * the reader does — which is why that route worked once and then never
           * again. Five separate approaches failed in one session, and two
           * finished features went unverified for want of this one string.
           * Costs nothing at runtime; do not "clean it up".
           */
          data-doc-id={docIdRef.current ?? undefined}
          style={{
            cursor:
              hoverLink || hoverSigField
                ? "pointer"
                : formCursor
                  ? formCursor
                  : formatArmed
                    ? "copy"
                    : cursorForTool(activeTool, isTextMarkTool, zoomOutMod),
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={(e) => {
            clearLongPress();
            trackPointerUp(activePointersRef.current, e.pointerId);
            if (activePointersRef.current.size === 0) {
              resolveMultiFingerTap(multiTouchRef.current, Date.now());
            }
            touchPanIdsRef.current.delete(e.pointerId);
            if (activePointersRef.current.size < 2) pinchActiveRef.current = false;
            if (activePointersRef.current.size === 0) postPinchSuppressRef.current = false;
            if (penEraserRestoreRef.current) {
              useSceneStore.getState().setActiveTool(penEraserRestoreRef.current);
              penEraserRestoreRef.current = null;
            }
            panning.current = null;
            zoomBoxRef.current = null;
            liveDrawStartRef.current = null;
            formDragRef.current = null;
            imgDragRef.current = null;
            useEditImageStore.getState().setPreviewRect(null);
            textDragRef.current = null;
            gestureRef.current = false;
            getTool(useSceneStore.getState().activeTool).cancel();
            drawGhostRef.current();
          }}
          onPointerLeave={onPointerLeave}
          onContextMenu={onContextMenu}
        />
        <div
          ref={scrollbarRef}
          className="vp-scrollbar"
          aria-hidden="true"
          onPointerDown={(e) => {
            const bar = scrollbarRef.current;
            const thumb = scrollbarThumbRef.current;
            const stack = stackRef.current;
            if (!bar || !thumb || !stack) return;
            const layout = pageStack();
            if (layout.mode !== "continuous") return;
            const barRect = bar.getBoundingClientRect();
            const metrics = computeScrollbar(layout, vpRef.current, { width: stack.cssSize.w, height: stack.cssSize.h });
            if (!metrics.visible) return;
            const localY = e.clientY - barRect.top;
            const onThumb = localY >= metrics.thumbTop && localY <= metrics.thumbTop + metrics.thumbHeight;
            const grabOffset = onThumb ? localY - metrics.thumbTop : metrics.thumbHeight / 2;
            scrollbarDragRef.current = { grabOffset };
            bar.setPointerCapture?.(e.pointerId);
            const travel = Math.max(1, barRect.height - metrics.thumbHeight);
            const thumbTop = Math.max(0, Math.min(travel, localY - grabOffset));
            const offsetY = offsetYForScrollbarRatio(layout, vpRef.current, stack.cssSize.h, thumbTop / travel);
            scheduleInteractiveCommit(clampPan({ ...vpRef.current, offsetY }, layout, { width: stack.cssSize.w, height: stack.cssSize.h }));
          }}
          onPointerMove={(e) => {
            const drag = scrollbarDragRef.current;
            const bar = scrollbarRef.current;
            const stack = stackRef.current;
            if (!drag || !bar || !stack) return;
            const layout = pageStack();
            const metrics = computeScrollbar(layout, vpRef.current, { width: stack.cssSize.w, height: stack.cssSize.h });
            if (!metrics.visible) return;
            const barRect = bar.getBoundingClientRect();
            const travel = Math.max(1, barRect.height - metrics.thumbHeight);
            const thumbTop = Math.max(0, Math.min(travel, e.clientY - barRect.top - drag.grabOffset));
            const offsetY = offsetYForScrollbarRatio(layout, vpRef.current, stack.cssSize.h, thumbTop / travel);
            scheduleInteractiveCommit(clampPan({ ...vpRef.current, offsetY }, layout, { width: stack.cssSize.w, height: stack.cssSize.h }));
          }}
          onPointerUp={() => {
            scrollbarDragRef.current = null;
          }}
          onPointerCancel={() => {
            scrollbarDragRef.current = null;
          }}
        >
          <div ref={scrollbarThumbRef} className="vp-scrollbar-thumb" />
        </div>
        {syncCursor && (
          <div
            data-testid="viewsync-ghost-cursor"
            aria-hidden="true"
            style={{
              position: "absolute",
              left: syncCursor.x,
              top: syncCursor.y,
              width: 18,
              height: 18,
              transform: "translate(-50%, -50%)",
              borderRadius: "50%",
              border: "2px solid var(--accent)",
              background: "rgba(225, 29, 72, 0.14)",
              pointerEvents: "none",
              zIndex: 18,
            }}
          />
        )}
      </div>
      <ViewportOverlays
        docIdRef={docIdRef}
        pageIndexRef={pageIndexRef}
        formFieldsRef={formFieldsRef}
        vpRef={vpRef}
        loupeCanvasRef={loupeCanvasRef}
        precisionRef={precisionRef}
        editorTextRef={editorTextRef}
        justOpenedRef={justOpenedRef}
        hoverReplyRef={hoverReplyRef}
        drawGhostRef={drawGhostRef}
        activeTool={activeTool}
        loupeAt={loupeAt}
        originNotice={originNotice}
        toolHint={toolHint}
        precision={precision}
        setPrecision={setPrecision}
        orthoSetting={orthoSetting}
        makeToolCtx={makeToolCtx}
        hoverReply={hoverReply}
        setHoverReply={setHoverReply}
        pinnedReply={pinnedReply}
        setPinnedReply={setPinnedReply}
        hoverLinkPeek={hoverLinkPeek}
        setHoverLinkPeek={setHoverLinkPeek}
        ctxMenu={ctxMenu}
        setCtxMenu={setCtxMenu}
        editor={editor}
        setEditor={setEditor}
        commitText={commitText}
        finishTextEditor={finishTextEditor}
        formEditor={formEditor}
        onCommitFormField={(f, val, tabDelta) => void commitFormFieldValue(f, val, tabDelta)}
        onCancelFormField={() => setFormEditor(null)}
      />
      {promptedStamp !== null && (
        <Suspense fallback={null}>
          <PromptedStampDialog
            open
            tool={promptedStamp.tool}
            onClose={() => setPromptedStamp(null)}
            onConfirm={(values) => {
              const ctx = makeToolCtx();
              const ms = groupStampMarkups(ctx, promptedStamp.at, promptedStamp.tool, values);
              setPromptedStamp(null);
              if (ms.length) {
                ctx.commitMarkups(ms);
                consumeTokensIn(
                  ((promptedStamp.tool.markups ?? []) as Markup[]).map((m) => (m as Markup & { content?: string }).content),
                );
              }
              ctx.requestRedrawGhost();
            }}
          />
        </Suspense>
      )}
    </>
  );
}
