import { cssFontFamily } from "../engine/fonts/cssFamily";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { CanvasStack, type StackSheet } from "../engine/render/CanvasStack";
import type { RegionRaster, RenderedPage, TextLayerHandle } from "../engine/render/PdfRenderer";
import { drawGrips, drawGroupGrips, drawMarkup, drawNoteBubble, drawSelection, hasWash } from "../engine/render/MarkupRenderer";
import {
  compactSpans, lineFontSize, measureRuns, resolvedRunsOf, resolveSpanStyle, wrapSpans,
  type ResolvedTextStyle, type TextSpan,
} from "../engine/scene/textSpan";
import { SUBJECT } from "../engine/tools/tools";
import { snapPoint, snapTranslation, type SnapGuide, type SnapKind } from "../engine/geometry/snap";
import { PointIndex } from "../engine/geometry/contentPoints";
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
  sourceDims,
  type PageRotation,
} from "../engine/viewport/pageRotation";
import { hitTestMarkup, type Point } from "../engine/geometry/hitTest";
import { groupSiblingIds, isCompositeGroup, lengthDimLabelAnchor, markupBounds, resolveConnectors, measureLabelAnchor, newId, reorderForZ, type CalloutMarkup, type Markup, type TextMarkup, type ZOrderOp } from "../engine/scene/markup";
import { REPLY_BADGE, hitReplyBadge, replyBadgeLabel, replyBadgeRect, replyPreview } from "../engine/scene/replyIndicator";
import { placeEditedTextBox } from "../engine/scene/textBox";
import { effectiveHidden, effectiveLocked, layerMap } from "../engine/scene/layer";
import {
  appendArrowBranch,
  appendCalloutLeader,
  arrowBendPoint,
  calloutBendPoint,
  insertArrowBend,
  insertCalloutBend,
  canArcVertex,
  insertPolyVertex,
  nearestArrowBend,
  nearestCalloutBend,
  nearestPolyVertex,
  removeArrowBend,
  removeArrowBranchNear,
  removeCalloutBend,
  removeCalloutLeaderNear,
  removePolyVertex,
  togglePolyVertexArc,
} from "../engine/scene/transform";
import { ContextMenu, type ContextMenuItem } from "./common/ContextMenu";
import { conductor } from "../engine/conductor/conductor";
import { formatLength, lengthUnitLabel } from "../engine/measure/format";
import { measureLabelText } from "../engine/measure/labelText";
import { convertLength, type RealUnit } from "../engine/measure/units";
import { useCalibrationStore } from "../state/calibrationStore";
import {
  drawCrosshair,
  drawGrid,
  drawRulers,
  drawScreenDim,
  drawSnapGuide,
  drawSnapIndicator,
  type AidTheme,
  type RulerModel,
  drawLegend,
} from "../engine/render/viewportAids";
import { getTool } from "../engine/tools/tools";
import { effectiveOrtho, NO_SCALE_REASON, parsePrecisionInput, projectNextPoint } from "../engine/measure/precisionInput";
import { defaultOrigin, originRefusal, type PageOrigin } from "../engine/measure/pageOrigin";
import { regionAt, resolveCalibration } from "../engine/measure/calibration";
import { DEFAULT_LEGEND_BOX, resolveLegend } from "../engine/measure/legendMarkup";
import { SetOriginCommand } from "../engine/commands/originCommands";
import { UNIT_SYMBOL } from "../engine/measure/units";
import { displayLengthUnit } from "../engine/measure/format";
import type { ToolContext } from "../engine/tools/Tool";
import type { ScrollMode, SpreadWidth } from "../engine/viewport/pageLayout";
import {
  followerPage,
  followerViewport,
  type ViewSyncMode,
} from "../engine/viewport/viewSync";
import { docRegistry, sourceRendererFor } from "../engine/documents/registry";
import { LOUPE_SIZE_PX, loupeRegion, loupeRenderScale } from "../engine/render/loupe";
import { resolvePageEntry } from "../state/pageModelStore";
import { makeBlankPage } from "../engine/render/blankPage";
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
  ReorderMarkupsCommand,
} from "../engine/commands/markupCommands";
import { sceneOf, useSceneStore, type ToolId } from "../state/sceneStore";
import { useDocumentsStore } from "../state/documentsStore";
import { buildLegend } from "../engine/measure/legend";
import { useSettingsStore } from "../state/settingsStore";
import { drawPeers } from "./collabCursors";
import { reportPresence, useCollabStore } from "./useCollabSession";
import { huddlePeersFor, reportPresenceFor, useHuddleStore } from "./huddleSession";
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
import { useLayoutStore } from "../state/layoutStore";
import { bus, type AppEvents } from "../ipc/bus";
import { currentAuthor } from "../state/authorStore";
import { decideCaret } from "./textCaretSnap";
import { readSignatureWidgets } from "../engine/sign/signatures";
import { applyMatrix, userToCanonical } from "../engine/export/pageTransform";

/** A "view:revealRect" request plus the zoom in force when it was made (what an
 *  "Inherit Zoom" flag jump restores after the page load re-fits the sheet). */
type RevealRequest = AppEvents["view:revealRect"] & { scale: number };

const HIT_TOL_PX = 6;
/** Per-click zoom factor for the Zoom tool (Alt-click zooms out by 1/step). */
const ZOOM_TOOL_STEP = 1.4;

// Sharp re-render (deblur): after a zoom/pan settles, re-rasterize the VISIBLE
// slice of the page at ~vp.scale × devicePixelRatio instead of upscaling the
// 72-DPI bitmap. Because only the visible slice is rendered, cost stays bounded
// by the viewport size at any zoom on any sheet size.
const SHARP_DEBOUNCE_MS = 140; // wait for the gesture to settle before re-rendering
// Region pixel count is inherently ~viewport-sized (the slice shrinks in points
// as zoom grows), so this cap only guards pathological zoom, not normal memory.
const MAX_RENDER_SCALE = 96; // device-px/point ceiling (~4800% stays pixel-perfect)
const SHARP_TOLERANCE = 0.2; // skip a re-render when within 20% of the target density
// Render this multiple of the visible rect so panning stays covered without a new
// render (cheap: heavy-sheet render cost is op-bound, not pixel-bound), capped so
// the region raster's larger side stays within MAX_REGION_DIM device px.
/**
 * How much PAPER, in points, to rasterize beyond the visible window in a
 * continuous column. Roughly a third of a letter sheet: enough that an ordinary
 * scroll meets a page that is already drawn, small enough that a 300-page set
 * never has more than a few rasters live.
 */
const OVERSCAN_PT = 260;
const REGION_MARGIN = 2;
const MAX_REGION_DIM = 4096;

/** On-canvas usage hints for multi-step tools whose gesture isn't obvious —
 *  shown as a subtle banner while the tool is active (before the editor opens). */
const TOOL_HINTS: Record<string, string> = {
  callout: "Click the arrow target · click to add bends · double-click or Enter to place the text box",
  arrow: "Click the arrowhead target · click to add bends · double-click or Enter for the tail · or drag from the head",
  zoom: "Click to zoom in · Ctrl/Alt-click to zoom out · drag a box to zoom to it",
  // §45.2 — three gestures, none of them guessable.
  editparagraph: "Click a line of the drawing's text to pick its paragraph · Shift-click adds or removes a line · click the paragraph again, or press Enter, to edit it",
};

/**
 * §138 — the hint that makes Sketch to Scale FINDABLE.
 *
 * ⚠⚠⚠ **THE FEATURE SHIPPED WITH NO SURFACE AT ALL**, and the Command Register
 * is what said so: it reported Sketch to Scale **Absent** on the day it shipped,
 * correctly by its own definition — *"nothing in the product refers to it at
 * all"*. No menu item, no registry action, no tool row, only a keystroke. A user
 * who had not read the handoff could not find it.
 *
 * ⚠ Shown for **every tool that offers the seam**, derived from
 * `precisionCommit` rather than from a list of ids — the same rule the feature
 * itself follows, so a tool that gains precision input gains the hint with it
 * and nothing has to be remembered.
 */
const PRECISION_HINT = `Type a length while drawing to place it exactly — 12'-6", 400mm, @45`;

/** Shorten a picked phrase for a menu label, on a word boundary where possible. */
function ellipsize(s: string, max = 32): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

/** Navigation tools drive the viewport (pan/zoom) or a DOM overlay (textselect)
 *  rather than mutating the scene, so the canvas pointer handlers skip the
 *  markup tool registry for them. */
type NavTool = "pan" | "zoom" | "textselect";
const isNavTool = (t: ToolId): t is NavTool =>
  t === "pan" || t === "zoom" || t === "textselect";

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
 * A text drag whose press found NO run near enough to anchor on (see
 * `textCaretAt`). It is still the app's drag — the browser must not extend a
 * selection from where it was pressed, because between runs that position is a
 * DOM index (`textCaretSnap.ts`) — and it anchors on the first run the pointer
 * reaches.
 */
const TEXT_DRAG_PENDING = { pending: true } as const;
type TextDragAnchor = { node: Node; offset: number } | typeof TEXT_DRAG_PENDING;

/** CSS cursor for the active tool over the page (nav tools get affordances). */
const cursorForTool = (t: ToolId): string =>
  t === "pan"
    ? "grab"
    : t === "zoom"
      ? "zoom-in"
      : t === "textselect" || isTextMarkTool(t)
        ? "text"
        : t === "labelregion" || t === "regionscale" || t === "setscale"
          ? "crosshair"
          : "default";

interface EditorState {
  left: number; // screen (fixed) px
  top: number;
  widthPx: number;
  fontPx: number;
  fontFamily: string;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: "left" | "center" | "right";
  lineHeight: number;
  content: string;
  /** Text-box inner padding in screen px (2 canonical pt × zoom) so the editor's
   *  glyphs align with where the committed text renders. */
  pad: number;
  /** true = the box auto-sizes to content (grows as you type); false = keep the
   *  fixed dragged size (`boxHeight`). Text mode only. */
  autoSize: boolean;
  /** Fixed box height (canonical) for a click-dragged / kept-size text box. */
  boxHeight?: number;
  markupId: string | null; // set when editing an existing text markup
  anchor: Point; // canonical top-left of the box
  /** "text" edits a text markup; "dimnote" edits a Length Dimension's label note;
   *  "dimtext" edits a manual Dimension's user text; "callout" edits a callout's
   *  text box (creating one when `markupId` is null, using `calloutTip`). */
  mode: "text" | "dimnote" | "dimtext" | "callout" | "note";
  /** Callout create mode: the pending leader (box-side → tip, canonical) for the
   *  new callout. */
  calloutLeader?: Point[];
  /** Callout create mode: `anchor` is the box CENTRE (canonical), not the
   *  top-left — the box stays centred on the double-click point (via a CSS
   *  translate) so the leader ends there and text spans symmetrically. */
  boxCenter?: boolean;
  /** Callout mode: the max box width (screen px) the text wraps at. `widthPx`
   *  hugs the text as you type up to this cap; beyond it the text wraps. */
  maxWidthPx?: number;
}

/** Callout editing box width (screen px) that HUGS the typed text up to a wrap
 *  cap — so the live box matches the committed fit-to-text box. */
function calloutHugWidthPx(
  content: string,
  fontPx: number,
  s: { italic: boolean; bold: boolean; fontFamily: string; lineHeight: number },
  capPx: number,
  scale: number,
): number {
  const nat = measureTextBox(content || " ", fontPx / scale, s, capPx / scale);
  // A few px of slack so a line that fits at the cap isn't wrapped early by
  // sub-pixel rounding between canvas measurement and the textarea's own layout.
  return Math.min(capPx, nat.width * scale + 4);
}

/** Fit a text box (canonical width/height) to typed content, WRAPPING at
 *  `maxWidthPt` — shared by the Text and Callout commit paths so both size their
 *  boxes identically to what the editor showed. Short content hugs its natural
 *  width; content that overflows `maxWidthPt` wraps and the box grows taller.
 *
 *  ⚠⚠ **PER-RUN AWARE since `engine/scene/textSpan.ts`.** Measuring a box whose
 *  runs are not all one size at the BOX's font under-sizes it and the tall run is
 *  clipped — the same defect `export/textLayout.ts` exists to prevent, on the
 *  other side of the seam. ⚠ With no `spans` every run resolves to the box style
 *  and this measures exactly what it always did. */
function measureTextBox(
  content: string,
  fontPt: number,
  s: {
    italic: boolean; bold: boolean; fontFamily: string; lineHeight: number;
    textColor?: string; underline?: boolean; spans?: TextSpan[];
  },
  maxWidthPt: number,
): { width: number; height: number } {
  const pad = 4;
  const meas = document.createElement("canvas").getContext("2d");
  const paras = content.split("\n");
  if (!meas) return { width: maxWidthPt, height: paras.length * fontPt * s.lineHeight + pad };
  const box = {
    content,
    fontFamily: s.fontFamily,
    fontSize: fontPt,
    bold: s.bold,
    italic: s.italic,
    underline: s.underline ?? false,
    textColor: s.textColor,
    spans: s.spans,
  };
  const measure = (t: string, st: ResolvedTextStyle): number => {
    meas.font = `${st.italic ? "italic " : ""}${st.bold ? "bold " : ""}${st.fontSize}px ${cssFontFamily(st.fontFamily)}`;
    return meas.measureText(t).width;
  };
  const blank = resolveSpanStyle(box);
  const inner = Math.max(1, maxWidthPt - pad);
  const wrapped = wrapSpans(resolvedRunsOf(box), measure, inner);
  // No paragraph needed wrapping → hug the widest line; else use the full width.
  const wrappedMore = wrapped.length > paras.length;
  let maxW = 20;
  for (const ln of wrapped) {
    // ⚠ A blank line still measures a space, as it always has — dropping it to
    // zero would let an empty first paragraph shrink the box.
    maxW = Math.max(maxW, ln.runs.length ? measureRuns(ln.runs, measure) : measure(" ", blank));
  }
  const width = wrappedMore ? maxWidthPt : Math.min(maxWidthPt, maxW + pad);
  // ⚠ Summed per line, not `wrapped.length * fontPt * lineHeight`: a line
  // carrying a bigger run is taller. Identical when nothing overrides the size.
  const height =
    wrapped.reduce((h, ln) => h + lineFontSize(ln, fontPt) * s.lineHeight, 0) + pad;
  return { width, height };
}

/**
 * A document-bound canvas viewport. Renders the markups of the document `docId`
 * and drives that document's tools. Multiple viewports may be mounted at once
 * (tiling) — each is bound to a document and reads/writes only that document's
 * scene. Global keyboard/view commands act only when this viewport's document
 * is the active one.
 */
export function Viewport({ docId }: { docId: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<CanvasStack | null>(null);
  const pageRef = useRef<RenderedPage | null>(null);
  // Last sharp visible-region raster (deep-zoom deblur) + the page it belongs to.
  const sharpRegionRef = useRef<RegionRaster | null>(null);
  const sharpRegionPageRef = useRef(-1);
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
  /** Pages whose base raster is being rendered right now (one per page, not one
   *  per viewport — a column has several legitimately in flight). */
  const rasterInFlightRef = useRef<Set<number>>(new Set());
  /** `paintRaster` before it exists — an async raster lands after this render. */
  const paintRasterRef = useRef<() => void>(() => {});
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
  // Reactive active tool — drives the page cursor affordance (nav tools).
  const activeTool = useSceneStore((s) => s.activeTool);
  // Format Painter armed → a "copy" cursor over the page, whatever the tool.
  const formatArmed = useSceneStore((s) => s.formatBrush != null);
  // Dark-sheets (invert page colours) — a view-only toggle applied to the raster
  // canvas so markups keep their true colours.
  const invertPages = useSettingsStore((s) => s.settings.behavior.invertPageColors);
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
  const snapHitRef = useRef<{ point: Point; kind: SnapKind; guide?: SnapGuide } | null>(null);
  // Snap-to-content index for the CURRENT page, built lazily the first time
  // content snapping actually needs it (extraction walks the whole content
  // stream, so it must never sit on the pointer path). Keyed by page index so
  // turning the page rebuilds it.
  const contentIndexRef = useRef<{ page: number; index: PointIndex; truncated: boolean } | null>(null);
  const contentPendingRef = useRef(false);
  // Throttle aid repaints to one per animation frame during pointer-move.
  const aidRafRef = useRef<number | null>(null);
  // Theme colors for the aids, refreshed from CSS vars on mount + theme change.
  const aidThemeRef = useRef<AidTheme>({
    panel: "#16181d",
    elev: "#1c1f26",
    border: "#2a2e37",
    text: "#9aa0ab",
    accent: "#00a2ff",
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
  const [precision, setPrecision] = useState<
    {
      left: number;
      top: number;
      text: string;
      shift: boolean;
      /**
       * §43.1 — set when the field opened with NO shape in progress, to type a FIRST
       * point from the origin. The point the cursor was over: the scale and the
       * origin are resolved THERE, since there is no anchor to resolve them at.
       */
      startAt?: Point;
    } | null
  >(null);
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
  const modRef = useRef({ alt: false, shift: false });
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

  // Latest docId available to once-mounted listeners.
  const docIdRef = useRef(docId);
  docIdRef.current = docId;
  const isActive = () => useDocumentsStore.getState().activeDocId === docIdRef.current;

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
    Array<{ fieldName: string; page: number; required: boolean; x: number; y: number; width: number; height: number }>
  >([]);
  const hoverSigFieldRef = useRef<string | null>(null);
  /** §543 — the markup whose reply badge the cursor is over, if any. */
  const hoverReplyRef = useRef<string | null>(null);
  const [hoverReply, setHoverReply] = useState<{ id: string; x: number; y: number } | null>(null);
  // Mirrored into state purely so the cursor style re-renders.
  const [hoverLink, setHoverLink] = useState<string | null>(null);
  const [hoverSigField, setHoverSigField] = useState<string | null>(null);
  /** Where the pointer went down, to tell a click from a drag when following a link. */
  const downScreenRef = useRef<{ x: number; y: number } | null>(null);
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
    for (let i = markups.length - 1; i >= 0; i--) {
      const m = markups[i];
      // Layer- or markup-hidden markups aren't selectable/grabbable on the canvas.
      if (m.page === pg && !effectiveHidden(m, lm) && hitTestMarkup(m, p, tol, (id) => markups.find((x) => x.id === id))) return m;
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
  function sheetsToDraw(): StackSheet[] {
    const layout = pageStack();
    const rt = docRegistry.get(docIdRef.current);
    const out: StackSheet[] = [];
    for (const pg of pagesInView(layout)) {
      const box = pageBox(layout, pg);
      // ⚠ In single mode the ONE raster is `pageRef`, which may be a page the
      // registry has not cached yet (a blank sheet is synthesized straight into
      // it). Reading the registry only would blank the pane on those.
      const raster = (pg === shownPageRef.current ? pageRef.current : null) ?? rt?.pages.get(pg);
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
      const raster = (pg === shownPageRef.current ? pageRef.current : null) ?? rt?.pages.get(pg);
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
    if (!rt) return;
    const layout = pageStack();
    /**
     * ⚠⚠ **`boxes.length`, not the mode.** This used to read `mode !==
     * "continuous"` with the note "single mode's one raster is `load`'s job" —
     * true while `single` meant exactly one page. §485 Side-by-Side is `single`
     * mode with TWO boxes, and `load` fetches only the active page, so the
     * facing page would have stayed blank forever with no error anywhere.
     * ⚠ The condition the comment always MEANT is "does this layout hold more
     * than one page", and that is what it now asks.
     */
    if (layout.boxes.length <= 1) return;
    for (const pg of pagesInView(layout)) {
      if (rt.pages.has(pg) || rasterInFlightRef.current.has(pg)) continue;
      const entry = resolvePageEntry(docIdRef.current, pg);
      if (entry?.blank) {
        rt.pages.set(pg, makeBlankPage(entry.blank.width, entry.blank.height, window.devicePixelRatio || 1));
        paintRasterRef.current();
        continue;
      }
      const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
      rasterInFlightRef.current.add(pg);
      void renderer
        .renderPage(entry?.sourceIndex ?? pg, window.devicePixelRatio || 1, effectiveRotation(entry?.rotate), {
          crop: entry?.crop,
        })
        .then((r) => {
          rasterInFlightRef.current.delete(pg);
          // ⚠ The document may have closed, or its page model changed, while
          // this was in flight — `rt` is then the wrong runtime to cache into.
          if (docRegistry.get(docIdRef.current) !== rt) return;
          rt.pages.set(pg, r);
          // Repaint even if this page has since scrolled away: the raster is
          // cached either way, and the paint is one clear + N blits.
          paintRasterRef.current();
          drawMarkupsRef.current();
        })
        .catch(() => {
          rasterInFlightRef.current.delete(pg);
        });
    }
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
    const docs = useDocumentsStore.getState();
    if ((docs.documents.find((d) => d.id === docIdRef.current)?.currentPage ?? 0) === pg) return;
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
    if (scrollMode() !== "continuous") return;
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
        commit(fitWidth(page.width, page.height, w, h));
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
    return {
      vp: vpRef.current,
      pageHeight: pageOrient().sh,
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
        snapHitRef.current = res.kind && res.at ? { point: res.at, kind: res.kind } : null;
        return { dx: res.dx, dy: res.dy };
      },
      captureRegion: (rect) => {
        const stack = stackRef.current;
        if (!stack) return null;
        const vp = vpRef.current;
        const ph = pageOrient().sh;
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

  // Open the DOM textarea overlay for new or existing text.
  function openTextEditor(opts: { x: number; y: number; markupId?: string; width?: number; height?: number }): void {
    const page = pageRef.current;
    const container = containerRef.current;
    if (!page || !container) return;
    const vp = vpRef.current;
    const rect = container.getBoundingClientRect();
    const screen = canonToScreen(opts.x, opts.y);

    const t = useSettingsStore.getState().settings.text;
    let s = {
      fontFamily: t.fontFamily,
      fontSizePt: t.fontSize,
      color: t.color,
      bold: t.bold,
      italic: t.italic,
      underline: t.underline,
      align: t.align,
      lineHeight: t.lineHeight,
    };
    let content = "";
    // A click-dragged box sets the width (text wraps to it); else a default.
    let widthPx = opts.width && opts.width > 4 ? opts.width * vp.scale : 240;
    // A dragged box (has a height) is fixed-size; a plain click auto-sizes.
    let autoSize = !(opts.height && opts.height > 4);
    let boxHeight = opts.height && opts.height > 4 ? opts.height : undefined;
    // A note reuses this editor for its BODY text — same textarea, different
    // commit path (mode "note" writes `content` back onto the note markup).
    let mode: "text" | "note" = "text";
    if (opts.markupId) {
      const note = scene().markups.find((x) => x.id === opts.markupId);
      if (note && note.type === "note") {
        mode = "note";
        content = note.content;
        widthPx = 220;
        autoSize = true;
        boxHeight = undefined;
      }
    }
    if (opts.markupId) {
      const m = scene().markups.find((x) => x.id === opts.markupId);
      if (m && m.type === "text") {
        s = {
          fontFamily: m.fontFamily,
          fontSizePt: m.fontSize,
          color: m.textColor,
          bold: m.bold,
          italic: m.italic,
          underline: m.underline,
          align: m.align,
          lineHeight: m.lineHeight,
        };
        content = m.content;
        widthPx = Math.max(80, m.width * vp.scale);
        autoSize = m.autoSize ?? true;
        boxHeight = m.height;
      }
    }
    editorActiveRef.current = true;
    justOpenedRef.current = true;
    setEditor({
      left: rect.left + screen.x,
      top: rect.top + screen.y,
      widthPx,
      fontPx: s.fontSizePt * vp.scale,
      fontFamily: s.fontFamily,
      color: s.color,
      bold: s.bold,
      italic: s.italic,
      underline: s.underline,
      align: s.align,
      lineHeight: s.lineHeight,
      content,
      pad: 2 * vp.scale,
      autoSize,
      boxHeight,
      markupId: opts.markupId ?? null,
      anchor: { x: opts.x, y: opts.y },
      mode,
    });
  }

  // Open the inline note editor over a measurement's value label (double-click)
  // to edit its `labelComment` — Length, Multi-Length, Perimeter, Area and Length
  // Dimension. Reuses the same portaled <textarea> as the text tool.
  function openDimNoteEditor(markupId: string): void {
    const page = pageRef.current;
    const container = containerRef.current;
    if (!page || !container) return;
    const m = scene().markups.find((x) => x.id === markupId);
    const anchor = m && measureLabelAnchor(m);
    if (!m || !anchor) return;
    const vp = vpRef.current;
    const rect = container.getBoundingClientRect();
    const screen = canonToScreen(anchor.x, anchor.y);
    const fontPx = (m.labelSize ?? 11) * Math.max(vp.scale, 0.6);
    const widthPx = 160;
    editorActiveRef.current = true;
    justOpenedRef.current = true;
    setEditor({
      // Centre the box roughly on the label chip.
      left: rect.left + screen.x - widthPx / 2,
      top: rect.top + screen.y - fontPx,
      widthPx,
      fontPx,
      fontFamily: "sans-serif",
      color: m.labelColor ?? "#111111",
      bold: false,
      italic: false,
      underline: false,
      align: "center",
      lineHeight: 1.2,
      content: m.labelComment ?? "",
      pad: 2 * Math.max(vp.scale, 0.6),
      autoSize: true,
      markupId,
      anchor,
      mode: "dimnote",
    });
  }

  // Open the inline editor over a manual Dimension's label to edit its user text.
  function openDimTextEditor(markupId: string): void {
    const page = pageRef.current;
    const container = containerRef.current;
    if (!page || !container) return;
    const m = scene().markups.find((x) => x.id === markupId);
    if (!m || m.type !== "lengthdim") return;
    const vp = vpRef.current;
    const rect = container.getBoundingClientRect();
    const anchor = lengthDimLabelAnchor(m);
    const screen = canonToScreen(anchor.x, anchor.y);
    const fontPx = (m.labelSize ?? 11) * Math.max(vp.scale, 0.6);
    const widthPx = 160;
    editorActiveRef.current = true;
    justOpenedRef.current = true;
    setEditor({
      left: rect.left + screen.x - widthPx / 2,
      top: rect.top + screen.y - fontPx,
      widthPx,
      fontPx,
      fontFamily: "sans-serif",
      color: m.labelColor ?? "#111111",
      bold: false,
      italic: false,
      underline: false,
      align: "center",
      lineHeight: 1.2,
      content: m.manualText ?? "",
      pad: 2 * Math.max(vp.scale, 0.6),
      autoSize: true,
      markupId,
      anchor,
      mode: "dimtext",
    });
  }

  // Open the DOM textarea overlay for a callout's text box — creating a new
  // callout (with `tip` as its leader target) or editing an existing one. Reuses
  // the same portaled <textarea> + dockview-blur guard as the text tool.
  function openCalloutEditor(opts: { boxAnchor?: Point; leader?: Point[]; markupId?: string }): void {
    const page = pageRef.current;
    const container = containerRef.current;
    if (!page || !container) return;
    const vp = vpRef.current;
    const rect = container.getBoundingClientRect();
    const t = useSettingsStore.getState().settings.text;
    let s = {
      fontFamily: t.fontFamily,
      fontSizePt: t.fontSize,
      color: t.color,
      bold: t.bold,
      italic: t.italic,
      underline: t.underline,
      align: t.align,
      lineHeight: t.lineHeight,
    };
    let content = "";
    // `capPx` is the wrap cap; the box hugs the text up to it. `widthPx` is the
    // live hugged width.
    let capPx = 240;
    // The callout editor is CENTRE-anchored: `anchor` is the box centre. A new
    // callout centres on the double-click point (so the leader ends there and the
    // text spans symmetrically); a new one also defaults to centre-aligned text.
    let anchor = opts.boxAnchor ?? { x: 0, y: 0 };
    let leader = opts.leader;
    if (opts.markupId) {
      const m = scene().markups.find((x) => x.id === opts.markupId);
      if (!m || m.type !== "callout") return;
      s = {
        fontFamily: m.fontFamily,
        fontSizePt: m.fontSize,
        color: m.textColor,
        bold: m.bold,
        italic: m.italic,
        underline: m.underline,
        align: m.align,
        lineHeight: m.lineHeight,
      };
      content = m.content;
      capPx = Math.max(80, m.width * vp.scale);
      anchor = { x: m.x + m.width / 2, y: m.y + m.height / 2 }; // box centre
      leader = undefined;
    } else {
      s.align = "center";
    }
    const widthPx = calloutHugWidthPx(content, s.fontSizePt * vp.scale, s, capPx, vp.scale);
    const screen = canonToScreen(anchor.x, anchor.y);
    editorActiveRef.current = true;
    justOpenedRef.current = true;
    setEditor({
      left: rect.left + screen.x,
      top: rect.top + screen.y,
      widthPx,
      maxWidthPx: capPx,
      fontPx: s.fontSizePt * vp.scale,
      fontFamily: s.fontFamily,
      color: s.color,
      bold: s.bold,
      italic: s.italic,
      underline: s.underline,
      align: s.align,
      lineHeight: s.lineHeight,
      content,
      pad: 2 * vp.scale,
      autoSize: true,
      markupId: opts.markupId ?? null,
      anchor,
      mode: "callout",
      calloutLeader: leader,
      boxCenter: true,
    });
  }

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
            ? resolveLegend(m, markups, (p) => (docCal ? resolveCalibration(docCal, p) : undefined), units)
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

  /** Ruler units per canonical PDF point along the page's X / Y axes, plus the
   *  short unit caption.
   *
   *  "auto" is scale-aware: a calibrated page reads in real drawing units,
   *  otherwise raw points ("pt"). An explicit unit is a PAPER measurement taken
   *  straight off the page geometry (1 pt = 1/72 in) and deliberately ignores
   *  calibration — that's what makes it useful for checking sheet layout. */
  function rulerScale(): { perPointX: number; perPointY: number; label: string } {
    const page = pageRef.current;
    const settings = useSettingsStore.getState().settings;
    const u = settings.units;
    const ru = settings.behavior.rulerUnit;
    if (ru !== "auto") {
      const per = ru === "pt" ? 1 : ru === "in" ? 1 / 72 : ru === "mm" ? 25.4 / 72 : 2.54 / 72;
      return { perPointX: per, perPointY: per, label: ru };
    }
    const cal =
      page && u.system !== "pixel"
        ? useCalibrationStore
            .getState()
            .resolve(docIdRef.current, pageIndexRef.current, { x: page.width / 2, y: page.height / 2 })
        : undefined;
    if (!cal) return { perPointX: 1, perPointY: 1, label: "pt" };
    const target: RealUnit = u.system === "metric" ? u.metricUnit : u.imperialUnit === "inches" ? "inch" : "foot";
    return {
      perPointX: convertLength(cal.scaleX, cal.unit, target),
      perPointY: convertLength(cal.scaleY, cal.unit, target),
      label: lengthUnitLabel(u),
    };
  }

  /** Draw the enabled view aids (dim veil, crosshair, rulers) on the interaction
   *  ctx in screen-px space. Order matters: the veil covers the whole viewport,
   *  so the crosshair and rulers paint over it and stay legible. */
  function drawViewportAids(ctx: CanvasRenderingContext2D): void {
    const behavior = useSettingsStore.getState().settings.behavior;
    const snapHit = snapHitRef.current;
    if (
      !behavior.screenDim && !behavior.showCrosshair && !behavior.showRulers &&
      !behavior.showGrid && !snapHit
    ) return;
    const stack = stackRef.current;
    if (!stack) return;
    const { w, h } = stack.cssSize;
    const rect = pageScreenRect();

    drawScreenDim(ctx, w, h, behavior.screenDim);

    // Grid sits under the other aids so the crosshair/rulers stay readable.
    if (behavior.showGrid && rect) {
      drawGrid(ctx, rect, behavior.gridSpacing * vpRef.current.scale, aidThemeRef.current.border);
    }
    // Where the last snap latched on — cleared when a gesture ends.
    if (snapHit) {
      /**
       * ⚠ §533's guideline is drawn FIRST, so the indicator sits on top of it
       * rather than being crossed out by it. Both points are mapped through
       * `canonToScreen`, so the line is correct on a rotated sheet and on any
       * page of the column without a second mapping to keep in step.
       */
      if (snapHit.guide) {
        const ga = canonToScreen(snapHit.guide.a.x, snapHit.guide.a.y);
        const gb = canonToScreen(snapHit.guide.b.x, snapHit.guide.b.y);
        drawSnapGuide(ctx, ga, gb, w, h, behavior.crosshairColor);
      }
      const sp = canonToScreen(snapHit.point.x, snapHit.point.y);
      drawSnapIndicator(ctx, sp.x, sp.y, snapHit.kind, behavior.crosshairColor);
    }

    // Crosshair follows the cursor; hidden while panning / box-zoom / editing.
    const cur = cursorScreenRef.current;
    if (behavior.showCrosshair && cur && !panning.current && !zoomBoxRef.current && !editorActiveRef.current) {
      drawCrosshair(ctx, cur.x, cur.y, w, h, behavior.crosshairColor);
    }

    if (behavior.showRulers) {
      const { rotate } = pageOrient();
      const swap = rotate === 90 || rotate === 270;
      const sc = rulerScale();
      const perPointH = swap ? sc.perPointY : sc.perPointX;
      const perPointV = swap ? sc.perPointX : sc.perPointY;
      const scale = vpRef.current.scale || 1;
      const model: RulerModel = {
        width: w,
        height: h,
        originX: rect ? rect.x : 0,
        originY: rect ? rect.y : 0,
        unitsPerPxH: perPointH / scale,
        unitsPerPxV: perPointV / scale,
        unitLabel: sc.label,
        theme: aidThemeRef.current,
        cursor: cur,
      };
      drawRulers(ctx, model);
    }

    // §141 — the live takeoff summary, last so it sits over the other aids.
    // ⚠ Rebuilt from the scene on every paint rather than cached: that is what
    // makes it "dynamic", and a legend that lagged an edit would be worse than
    // none, because it would look authoritative while being wrong.
    if (behavior.showLegend) {
      const scene = sceneOf(useSceneStore.getState(), docIdRef.current);
      const cal = useCalibrationStore.getState().resolve(docIdRef.current, pageIndexRef.current);
      const pageMarkups = scene.markups.filter((m) => m.page === pageIndexRef.current);
      const legend = buildLegend(pageMarkups, cal, useSettingsStore.getState().settings.units);
      drawLegend(ctx, legend.rows, legend.hiddenRows, {
        view: { x: 0, y: 0, w, h },
        title: `Page ${pageIndexRef.current + 1} — ${pageMarkups.length} markups`,
        fg: aidThemeRef.current.text,
        bg: aidThemeRef.current.panel,
        border: aidThemeRef.current.border,
      });
    }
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
    const list = sigFieldsRef.current;
    if (!list.length) return;
    const shown = new Set(sheetsToDraw().map((sh) => sh.box.page));
    const hovered = hoverSigFieldRef.current;
    ctx.save();
    for (const f of list) {
      if (!shown.has(f.page)) continue;
      const a = canonToScreen(f.x, f.y, f.page);
      const b = canonToScreen(f.x + f.width, f.y + f.height, f.page);
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const w = Math.abs(b.x - a.x);
      const h = Math.abs(b.y - a.y);
      if (w < 2 || h < 2) continue;
      const on = hovered === f.fieldName;
      ctx.fillStyle = on ? "rgba(37, 99, 235, 0.16)" : "rgba(37, 99, 235, 0.07)";
      ctx.strokeStyle = on ? "#1d4ed8" : "rgba(37, 99, 235, 0.72)";
      ctx.lineWidth = on ? 2 : 1.25;
      ctx.setLineDash(on ? [] : [5, 3]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      if (w >= 48 && h >= 16) {
        ctx.setLineDash([]);
        ctx.font = "600 10px system-ui, sans-serif";
        ctx.textBaseline = "middle";
        const label = f.required ? `Sign (req): ${f.fieldName}` : `Sign: ${f.fieldName}`;
        const padX = 5;
        const maxLabelW = Math.max(20, w - 8);
        const text = ctx.measureText(label).width <= maxLabelW ? label : "Click to sign";
        const textW = Math.min(maxLabelW, ctx.measureText(text).width + padX * 2);
        const pillH = 15;
        const pillY = Math.min(y + 3, y + h - pillH);
        ctx.fillStyle = on ? "#1d4ed8" : "rgba(37, 99, 235, 0.88)";
        ctx.fillRect(x + 3, pillY, textW, pillH);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(text, x + 3 + padX, pillY + pillH / 2, maxLabelW - padX);
      }
    }
    ctx.restore();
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

  /**
   * §543 — every reply badge on this page, with the markup it belongs to.
   *
   * ⚠ One computation, used by the draw AND by the hit test. Two would be the
   * duplication class this repo has paid for seven times, in the shape it is
   * least visible: a badge drawn where the cursor is not.
   */
  function replyBadges(): { m: Markup; rect: { x: number; y: number; w: number; h: number } }[] {
    if (!useSettingsStore.getState().settings.behavior.alwaysShowReplyIndicators) return [];
    const shown = new Set(sheetsToDraw().map((sh) => sh.box.page));
    const out: { m: Markup; rect: { x: number; y: number; w: number; h: number } }[] = [];
    for (const m of useSceneStore.getState().scenes[docIdRef.current]?.markups ?? []) {
      // ⚠ `hidden` markups are hidden. A badge floating over nothing would be a
      // ghost the user cannot click through to anything visible.
      if (!shown.has(m.page) || m.hidden || !m.replies?.length) continue;
      const b = markupBounds(m);
      const p1 = canonToScreen(b.minX, b.minY, m.page);
      const p2 = canonToScreen(b.maxX, b.maxY, m.page);
      // ⚠ min/max rather than assuming p1 < p2 — rotation flips them, and the
      // badge would fly off the far corner of a rotated sheet.
      const sb = {
        minX: Math.min(p1.x, p2.x), minY: Math.min(p1.y, p2.y),
        maxX: Math.max(p1.x, p2.x), maxY: Math.max(p1.y, p2.y),
      };
      out.push({ m, rect: replyBadgeRect(sb, m.replies.length) });
    }
    return out;
  }

  /**
   * §543 *Always Show Reply Indicators* — a count badge on any markup carrying a
   * thread, so a consultant's comment is visible on the SHEET.
   *
   * ⚠⚠ Without it a reply is only findable by opening the Markups List and
   * scrolling to the right row, which is how a review round trip stays one-way
   * in practice even once the thread imports correctly.
   *
   * ⚠ Interaction layer, screen space — beside the hyperlink outlines above.
   * It never reaches an export, which is what makes screen space right here.
   */
  function drawReplyIndicators(ctx: CanvasRenderingContext2D): void {
    const badges = replyBadges();
    if (!badges.length) return;
    const hovered = hoverReplyRef.current;
    ctx.save();
    ctx.font = `600 ${REPLY_BADGE.fontPx}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const { m, rect } of badges) {
      const on = m.id === hovered;
      const r = rect.h / 2;
      ctx.beginPath();
      // A pill: round at both ends, wider when the count needs the room.
      ctx.moveTo(rect.x + r, rect.y);
      ctx.lineTo(rect.x + rect.w - r, rect.y);
      ctx.arc(rect.x + rect.w - r, rect.y + r, r, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(rect.x + r, rect.y + rect.h);
      ctx.arc(rect.x + r, rect.y + r, r, Math.PI / 2, -Math.PI / 2);
      ctx.closePath();
      ctx.fillStyle = on ? "#00a2ff" : "rgba(0,162,255,0.85)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.fillText(replyBadgeLabel(m.replies!.length), rect.x + rect.w / 2, rect.y + r + 0.5);
    }
    ctx.restore();
  }

  /**
   * Text-search hits on this page (Feature_list.md §1360). Drawn on the
   * interaction layer in SCREEN space — via `canonToScreen`, so rotation is
   * handled — which keeps them out of the markup layer and therefore out of the
   * PDF bake: a highlight is a view aid, not an annotation. The active hit is
   * drawn stronger so stepping through results is legible.
   */
  function drawSearchHits(ctx: CanvasRenderingContext2D): void {
    const { results, activeId } = useSearchStore.getState();
    if (!results.length) return;
    const docId = docIdRef.current;
    const shown = new Set(sheetsToDraw().map((sh) => sh.box.page));
    ctx.save();
    for (const hit of results) {
      if (hit.docId !== docId || !shown.has(hit.page)) continue;
      const active = hit.id === activeId;
      ctx.fillStyle = active ? "rgba(255,163,0,0.55)" : "rgba(255,225,0,0.32)";
      ctx.strokeStyle = active ? "#ff8a00" : "rgba(200,160,0,0.55)";
      ctx.lineWidth = active ? 1.5 : 1;
      for (const r of hit.rects) {
        const a = canonToScreen(r.minX, r.minY, hit.page);
        const b = canonToScreen(r.maxX, r.maxY, hit.page);
        const x = Math.min(a.x, b.x);
        const y = Math.min(a.y, b.y);
        const w = Math.max(2, Math.abs(b.x - a.x));
        const h = Math.max(2, Math.abs(b.y - a.y));
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      }
    }
    ctx.restore();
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
        ctx.strokeStyle = "#00a2ff";
        ctx.fillStyle = "rgba(0,162,255,0.10)";
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 3]);
        ctx.fillRect(x, y, Math.abs(zb.cur.x - zb.start.x), Math.abs(zb.cur.y - zb.start.y));
        ctx.strokeRect(x, y, Math.abs(zb.cur.x - zb.start.x), Math.abs(zb.cur.y - zb.start.y));
        ctx.restore();
      }
      // Search hits sit under the other aids (so rulers/crosshair stay legible)
      // but over the ghosts. Screen-px space, outside the rotation transform.
      drawSignatureFields(ctx);
      drawHyperlinks(ctx);
      drawSearchHits(ctx);
      drawReplyIndicators(ctx);
      // View-only aids on top of the ghosts (screen-px space, outside rotation).
      drawViewportAids(ctx);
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
      const peers = [...useCollabStore.getState().peers, ...huddlePeersFor(docIdRef.current)];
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

  // Paint the raster layer: the full-page base bitmap + the current sharp region
  // overlay (only when it belongs to the page on screen).
  const paintRaster = useCallback(() => {
    const stack = stackRef.current;
    if (!stack) return;
    const sharp = sharpRegionRef.current;
    // ⚠ The region carries the page it was rendered FOR, and `drawStack` draws
    // it only on that sheet. In a column the old "is it the current page?" test
    // is not enough on its own — the current page is one of several on screen.
    const region = sharp ? { page: sharpRegionPageRef.current, raster: sharp } : undefined;
    stack.drawStack(sheetsToPaint(), vpRef.current, region);
    ensureRasters();
  }, []);
  paintRasterRef.current = paintRaster;

  // Debounced sharp re-render (deep-zoom deblur): once the viewport settles,
  // re-rasterize just the VISIBLE slice of the page at ~vp.scale × dpr. Rendering
  // the whole page at deep zoom is impossible for a large sheet, but the visible
  // slice's pixel size stays bounded by the viewport, so this is crisp at any
  // zoom on any sheet size. The overlay is anchored to the page in point space
  // (drawn under the current viewport), so coordinates/markups are untouched.
  // Guarded against overlapping renders and superseded results (seq).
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
      const page = pageRef.current;
      const rt = docRegistry.get(docId);
      const stack = stackRef.current;
      if (!page || !rt || !stack) return;
      const dpr = window.devicePixelRatio || 1;
      // ⚠ The ACTIVE page's own origin, not the viewport's. Measuring the
      // visible slice against the viewport would, for any sheet below the
      // first, clamp to a rect that is off the top of that page — and sharpen a
      // strip the reader is not looking at.
      const activeBox = pageBox(pageStack(), pageIndexRef.current);
      const vp = activeBox ? anchoredVp(activeBox) : vpRef.current;
      const { w: cssW, h: cssH } = stack.cssSize;
      // Visible page rect in top-down points: point = (screen − offset) / scale.
      const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, v));
      const x0 = clamp((0 - vp.offsetX) / vp.scale, page.width);
      const x1 = clamp((cssW - vp.offsetX) / vp.scale, page.width);
      const y0 = clamp((0 - vp.offsetY) / vp.scale, page.height);
      const y1 = clamp((cssH - vp.offsetY) / vp.scale, page.height);
      if (x1 - x0 < 1 || y1 - y0 < 1) return; // page off-screen / degenerate
      const target = Math.min(MAX_RENDER_SCALE, Math.max(1, vp.scale * dpr));
      // If the cached base bitmap is already at (or above) the on-screen density,
      // no overlay is needed — drop any stale region and skip the heavy re-render.
      // This keeps fit/moderate zoom fast (the common case); the region cost is
      // paid only when actually zoomed in past the base resolution.
      const baseScale = page.renderScale ?? 1;
      if (target <= baseScale * (1 + SHARP_TOLERANCE)) {
        if (sharpRegionRef.current) {
          sharpRegionRef.current = null;
          paintRaster();
        }
        return;
      }
      // Skip if the current region already covers the view at ~the same density.
      const cur = sharpRegionPageRef.current === pageIndexRef.current ? sharpRegionRef.current : null;
      const EPS = 0.5;
      if (
        cur &&
        Math.abs(cur.renderScale - target) / target < SHARP_TOLERANCE &&
        cur.x <= x0 + EPS &&
        cur.y <= y0 + EPS &&
        cur.x + cur.w >= x1 - EPS &&
        cur.y + cur.h >= y1 - EPS
      )
        return;
      // Render a margin BEYOND the visible rect so panning/small zoom changes stay
      // covered without a re-render. On heavy sheets the render cost is dominated by
      // the page's op list, not the raster size, so a bigger region is nearly free —
      // and it's capped to MAX_REGION_DIM px so memory stays bounded.
      const visW = x1 - x0;
      const visH = y1 - y0;
      const budget = MAX_REGION_DIM / target; // max region side in points at this density
      const rw = Math.min(page.width, Math.max(visW, Math.min(visW * REGION_MARGIN, budget)));
      const rh = Math.min(page.height, Math.max(visH, Math.min(visH * REGION_MARGIN, budget)));
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      const region = {
        x: Math.min(Math.max(cx - rw / 2, 0), Math.max(0, page.width - rw)),
        y: Math.min(Math.max(cy - rh / 2, 0), Math.max(0, page.height - rh)),
        w: rw,
        h: rh,
      };
      const idx = pageIndexRef.current;
      const entry = resolvePageEntry(docId, idx);
      if (entry?.blank) return; // a blank sheet has no detail to sharpen
      const src = entry?.sourceIndex ?? idx;
      const rot = effectiveRotation(entry?.rotate);
      const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
      const seq = ++sharpSeq.current;
      sharpInFlight.current = true;
      void renderer
        .renderPageRegion(src, target, region, rot, entry?.crop)
        .then((r) => {
          sharpInFlight.current = false;
          // Ignore if the page changed or a newer sharp render superseded this one.
          if (seq !== sharpSeq.current || pageIndexRef.current !== idx) return;
          sharpRegionRef.current = r;
          sharpRegionPageRef.current = idx;
          paintRaster();
        })
        .catch(() => {
          sharpInFlight.current = false;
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

  const scheduleLoupe = useCallback(
    (sx: number, sy: number) => {
      const page = pageRef.current;
      const rt = docRegistry.get(docId);
      if (!page || !rt) return setLoupeAt(null);
      const activeBox = pageBox(pageStack(), pageIndexRef.current);
      const vp = activeBox ? anchoredVp(activeBox) : vpRef.current;
      // Top-down page points, the space `renderPageRegion` wants — the same
      // conversion the sharp path uses, not `screenToPdf`'s canonical y-up.
      const px = (sx - vp.offsetX) / vp.scale;
      const py = (sy - vp.offsetY) / vp.scale;
      // ⚠ Off the sheet hides the lens rather than clamping to the nearest
      // corner: a lens showing a corner the cursor is not near is worse than no
      // lens, because it looks like it is working.
      if (px < 0 || py < 0 || px > page.width || py > page.height) return setLoupeAt(null);

      setLoupeAt({ left: sx + 18, top: sy + 18 });

      const region = loupeRegion(px, py, vp.scale, { width: page.width, height: page.height });
      const idx = pageIndexRef.current;
      const entry = resolvePageEntry(docId, idx);
      if (entry?.blank) return setLoupeAt(null);
      const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
      const seq = ++loupeSeq.current;
      void renderer
        .renderPageRegion(
          entry?.sourceIndex ?? idx,
          loupeRenderScale(vp.scale),
          region,
          effectiveRotation(entry?.rotate),
          entry?.crop,
        )
        .then((r) => {
          if (seq !== loupeSeq.current) return; // superseded by a later move
          const c = loupeCanvasRef.current;
          const ctx = c?.getContext("2d");
          if (!c || !ctx) return;
          ctx.clearRect(0, 0, c.width, c.height);
          ctx.drawImage(r.bitmap, 0, 0, c.width, c.height);
        })
        .catch(() => {
          /* a page that will not render leaves the previous frame; not fatal */
        });
    },
    [docId],
  );

  // Leaving the tool must clear the lens, or it hangs on screen over a tool
  // that no longer has one.
  useEffect(() => {
    if (activeTool !== "loupe") setLoupeAt(null);
  }, [activeTool]);

  const commit = useCallback(
    (vp: ViewportState) => {
      vpRef.current = vp;
      paintRaster();
      drawMarkupsRef.current();
      drawGhostRef.current();
      syncTextLayers(vp);
      scheduleSharp();
      syncDominantPage();
      if (isActive()) {
        setViewport(vp);
        bus.emit("viewport:changed", vp);
      }
      /**
       * §509/§511 — announce, unless this move WAS a sync. ⚠ Without that
       * guard the follower's own commit re-broadcasts and the two panes ping
       * each other indefinitely.
       */
      if (!applyingSyncRef.current && syncModeRef.current !== "off") {
        const box = pageBox(pageStack(), pageIndexRef.current);
        const st = stackRef.current;
        if (box && st) {
          bus.emit("viewsync:leader", {
            paneId: paneIdRef.current,
            docId: docIdRef.current,
            page: pageIndexRef.current,
            viewport: vp,
            sheet: { width: box.width, height: box.height },
            surface: { width: st.cssSize.w, height: st.cssSize.h },
          });
        }
      }
    },
    [setViewport, scheduleSharp, paintRaster],
  );

  /**
   * Has this document's first raster been fitted yet? See {@link showPage} —
   * cleared by the self-load effect, which re-runs when the document changes.
   */
  const didFitRef = useRef(false);

  const showPage = useCallback(
    (page: RenderedPage) => {
      pageRef.current = page;
      shownPageRef.current = pageIndexRef.current;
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
      if (didFitRef.current) {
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

  // Cancel a pending sharp re-render on unmount (avoid a late setstate/draw).
  useEffect(() => () => {
    if (sharpTimer.current) clearTimeout(sharpTimer.current);
  }, []);

  // Mount canvas stack, resize observer, scene subscription.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const stack = new CanvasStack(container);
    stackRef.current = stack;
    stack.setInvert(useSettingsStore.getState().settings.behavior.invertPageColors);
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
      syncTextLayers(vpRef.current);
      scheduleSharp(); // viewport size changed → refresh the sharp region
    });
    ro.observe(container);
    const unsub = useSceneStore.subscribe(() => {
      // Cancel any in-progress shape when the active tool changes.
      const at = useSceneStore.getState().activeTool;
      if (at !== prevToolRef.current) {
        getTool(prevToolRef.current).cancel();
        prevToolRef.current = at;
        drawGhostRef.current();
      }
      drawMarkupsRef.current();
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

    return () => {
      unsub();
      unsubCal();
      unsubSpaces();
      unsubStitch();
      unsubParagraph();
      ro.disconnect();
      stack.destroy();
      stackRef.current = null;
      dropTextLayers();
    };
  }, []);

  // Dark-sheets: re-apply the raster invert filter whenever the toggle changes,
  // and repaint the markup layer so its content ink re-inverts to stay legible.
  useEffect(() => {
    stackRef.current?.setInvert(invertPages);
    drawMarkupsRef.current();
  }, [invertPages]);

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
        accent: v("--accent", "#00a2ff"),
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
  }, [showRulers, rulerUnit, showCrosshair, crosshairColor, screenDim, showReplyIndicators]);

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
      }),
    [],
  );

  // Repaint when the search results (or which hit is active) change, so hit
  // highlights appear/step/clear without waiting for another gesture.
  useEffect(
    () =>
      useSearchStore.subscribe((s, prev) => {
        if (s.results !== prev.results || s.activeId !== prev.activeId) drawGhostRef.current();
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
      stackSizesRef.current = null;
      layoutCacheRef.current = null;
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
        const sizes: PageSize[] = [];
        for (let i = 0; i < count; i++) {
          const entry = resolvePageEntry(docId, i);
          const rotate = effectiveRotation(entry?.rotate);
          if (entry?.blank) {
            const { width, height } = entry.blank;
            const turned = rotate === 90 || rotate === 270;
            sizes.push({ width: turned ? height : width, height: turned ? width : height, rotate });
            continue;
          }
          const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
          const size = await renderer
            .pageSize(entry?.sourceIndex ?? i, rotate, entry?.crop)
            .catch(() => null);
          // ⚠ A single failure abandons the whole set rather than substituting a
          // guess. One wrong size displaces every page below it, and the reader
          // has no way to tell that from a badly-made PDF.
          if (cancelled || seq !== version || !size) return;
          sizes.push({ width: size.width, height: size.height, rotate });
        }
        if (cancelled || seq !== version) return;
        stackSizesRef.current = { docId, version: seq, sizes };
        layoutCacheRef.current = null;
        // The column has just appeared under a viewport fitted to one page —
        // put the page the user was on back under them before painting it.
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
  useEffect(() => {
    syncModeRef.current = viewSyncSetting;
  }, [viewSyncSetting]);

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
      const box = pageBox(pageStack(), pageIndexRef.current);
      if (!st || !box) return;
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docIdRef.current);
      const target = {
        pageCount: doc?.pageCount ?? 0,
        sheet: { width: box.width, height: box.height },
        surface: { width: st.cssSize.w, height: st.cssSize.h },
      };
      const nextPage = followerPage(mode, msg, target);
      const nextVp = followerViewport(mode, msg, target);
      applyingSyncRef.current = true;
      try {
        // ⚠ The page first: turning a sheet re-fits, which would otherwise
        // discard the viewport this just computed.
        if (nextPage != null && nextPage !== pageIndexRef.current) {
          useDocumentsStore.getState().setCurrentPage(docIdRef.current, nextPage);
        }
        if (nextVp) commit(nextVp);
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
      if (cached) {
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
      // Base raster at device-pixel density (renderPage caps huge sheets), so
      // fit/moderate zoom is crisp without a region overlay; deep zoom layers one on.
      void renderer
        .renderPage(src, window.devicePixelRatio || 1, rot, { crop: entry?.crop })
        .then((p) => {
          if (cancelled || pageIndexRef.current !== idx) return;
          rt.pages.set(idx, p);
          showPage(p);
        });
    };
    const pageOf = () =>
      useDocumentsStore.getState().documents.find((d) => d.id === docId)?.currentPage ?? 0;
    load(pageOf());
    lastStorePageRef.current = pageOf();
    const unsub = useDocumentsStore.subscribe(() => {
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
      docRegistry.get(docId)?.pages.clear();
      sharpRegionRef.current = null; // its bitmap reflects the old OCG state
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
          if (w.signed || !w.rect) continue;
          const rw = Math.abs(w.rect[2] - w.rect[0]);
          const rh = Math.abs(w.rect[3] - w.rect[1]);
          if (rw <= 1 || rh <= 1) continue;
          let geom = geomCache.get(w.page);
          if (!geom) {
            geom = (await rt.renderer.pageGeometry?.(w.page)) ?? { box: { x0: 0, y0: 0, x1: 0, y1: 0 }, rotate: 0 };
            geomCache.set(w.page, geom);
          }
          const m = userToCanonical(geom.box, geom.rotate);
          const a = applyMatrix(m, w.rect[0], w.rect[1]);
          const b = applyMatrix(m, w.rect[2], w.rect[3]);
          mapped.push({
            fieldName: w.fieldName,
            page: w.page,
            required: w.required,
            x: Math.min(a.x, b.x),
            y: Math.min(a.y, b.y),
            width: Math.abs(b.x - a.x),
            height: Math.abs(b.y - a.y),
          });
        }
        if (cancelled) return;
        sigFieldsRef.current = mapped;
        drawGhostRef.current();
      } catch {
        sigFieldsRef.current = [];
      }
    };
    void loadSigWidgets();
    const unsubBytes = bus.on("document:bytesChanged", ({ docId: id }) => {
      if (id === docId) void loadSigWidgets();
    });
    const unsubSigsChanged = bus.on("signatures:changed", ({ docId: id }) => {
      if (id === docId) void loadSigWidgets();
    });
    const unsubFieldPlaced = bus.on("forms:fieldPlaced", ({ docId: id, error }) => {
      if (id === docId && !error) void loadSigWidgets();
    });
    // The page-order model changed (reorder/insert/delete/rotate): a logical
    // index now maps to a different source/rotation, so every cached raster is
    // stale — drop them all and re-render the (clamped) current page.
    const unsubPages = bus.on("pages:changed", ({ docId: id }) => {
      if (id !== docId) return;
      docRegistry.get(docId)?.pages.clear();
      sharpRegionRef.current = null;
      // A logical index now maps to different source geometry.
      contentIndexRef.current = null;
      load(pageOf());
    });
    return () => {
      cancelled = true;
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
      // Ctrl/Cmd always zooms; a plain wheel zooms too when the user opts in.
      const zoom = e.ctrlKey || e.metaKey || behavior.wheelZoomNoModifier;
      if (zoom) {
        const factor = Math.exp(-e.deltaY * 0.0025 * behavior.wheelZoomSpeed);
        commit(zoomAt(vpRef.current, e.clientX - rect.left, e.clientY - rect.top, factor));
      } else {
        const panned = pan(vpRef.current, -e.deltaX, -e.deltaY);
        /**
         * ⚠⚠ **A column's wheel is a SCROLL, and a scroll stops at the ends.**
         * Unclamped, twelve notches on a 21-sheet set left the viewport
         * completely empty — and it STAYED empty through +10 s, further
         * notches, and scrolling all the way back, because the way back is
         * just as unbounded and the reader cannot see how far out they are.
         * Only Fit page recovered it. See `clampPan`.
         *
         * ⚠ Single mode is deliberately left alone: there the wheel is a PAN,
         * and panning a drawing into space is ordinary CAD behaviour.
         */
        const layout = pageStack();
        const stack = stackRef.current;
        commit(
          layout.mode === "continuous" && stack
            ? clampPan(panned, layout, { width: stack.cssSize.w, height: stack.cssSize.h })
            : panned,
        );
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [commit]);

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
      if (isTyping(e.target) || !isActive() || fileDialogShowing()) return;
      if (e.code === "Space") spaceHeld.current = true;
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
          const scr = pdfToScreen(vpRef.current, pageOrient().sh, anchor.x, anchor.y);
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
              const p = pageRef.current;
              commit(fitPage(p.width, p.height, stack.cssSize.w, stack.cssSize.h));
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
            // Offset: duplicate the selection by a fixed cascade offset.
            if (scene().selection.length) {
              e.preventDefault();
              void conductor.dispatch("markup.duplicate", { docId: id });
            }
            break;
          case "g":
            // Group (⌘G) / Ungroup (⌘⇧G) the selection.
            e.preventDefault();
            void conductor.dispatch(e.shiftKey ? "markup.ungroup" : "markup.group", { docId: id });
            break;
          case "a":
            // Select all markups on the current page (not while selecting text).
            if (useSceneStore.getState().activeTool !== "textselect") {
              e.preventDefault();
              void conductor.dispatch("selection.all", { docId: id });
            }
            break;
        }
        return;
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
          const minOffY = Math.min(0, H - layout.height * vp.scale);
          commit({ ...next, offsetY: Math.max(minOffY, Math.min(0, next.offsetY)) });
        }
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        const ids = scene().selection;
        if (ids.length) history.execute(new DeleteMarkupsCommand(id, ids));
        return;
      }
      if (e.key === "Escape") {
        // Disarm the Format Painter brush, drop back to Select, and clear selection.
        useSceneStore.getState().setFormatBrush(null);
        useSceneStore.getState().setActiveTool("select");
        useSceneStore.getState().setSelection(id, []);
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
        contentIndexRef.current = { page: pg, index: new PointIndex(res.points), truncated: res.truncated };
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

  const snapForTool = (p: Point, e?: { altKey: boolean }, tool?: string): Point => {
    const b = useSettingsStore.getState().settings.behavior;
    if (tool === "select" || e?.altKey || (!b.snapToGrid && !b.snapToMarkup && !b.snapToContent)) {
      snapHitRef.current = null;
      return p;
    }
    const scale = vpRef.current.scale || 1;
    const pg = pageIndexRef.current;
    const sel = new Set(scene().selection);
    const lm = layerMap(scene().layers);
    // Never snap to what is being dragged, or to anything hidden/locked.
    const candidates = b.snapToMarkup
      ? scene().markups.filter(
          (m) => m.page === pg && !sel.has(m.id) && !effectiveHidden(m, lm) && !effectiveLocked(m, lm),
        )
      : [];
    const tolerance = b.snapTolerance / scale;
    const res = snapPoint(
      p,
      {
        grid: b.snapToGrid,
        markup: b.snapToMarkup,
        content: b.snapToContent,
        spacing: b.gridSpacing,
        tolerance,
      },
      candidates,
      b.snapToContent ? contentPointsNear(p, tolerance) : [],
    );
    const hit = res.snapped && res.kind ? { point: res.point, kind: res.kind, guide: res.guide } : null;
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
    return res.point;
  };

  const activateSelf = () => {
    if (!isActive()) useDocumentsStore.getState().setActiveDoc(docIdRef.current);
  };

  /** ⚠ Touching the sheet points `Ctrl+Z` back at the DOCUMENT. Without this a
   *  user who edited a tool and then went back to drawing would find undo still
   *  aimed at their tool library — and once that stack emptied, aimed at
   *  nothing. See `state/undoScopeStore.ts`. */
  const claimDocumentUndo = claimUndoScope("document");

  const onPointerDown = (e: ReactPointerEvent) => {
    downScreenRef.current = { x: e.clientX, y: e.clientY };
    gestureRef.current = true;
    // ⚠⚠ BEFORE anything reads `pageIndexRef` — which is every branch below,
    // through `docPoint` and `makeToolCtx`. A press that retargeted afterwards
    // would place its markup on whichever sheet the last hover left behind.
    retargetFromPointer(e.clientX, e.clientY);
    claimDocumentUndo();
    activateSelf();
    if (editor) return; // let the textarea blur (commit); don't start a new action
    if (e.button === 1 || spaceHeld.current) {
      e.preventDefault();
      panning.current = { x: e.clientX, y: e.clientY };
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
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
        // (in, or OUT when Ctrl/Alt is held). Resolved in onPointerUp.
        e.preventDefault();
        const rect = (e.currentTarget as Element).getBoundingClientRect();
        const p = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        zoomBoxRef.current = { start: p, cur: p, out: e.altKey || e.ctrlKey || e.metaKey };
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
    modRef.current = { alt: e.altKey, shift: e.shiftKey };
    getTool(tool).onPointerDown(snapForTool(pt, e, tool), makeToolCtx());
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
    // Hyperlink & signature-field hover: highlight the region and switch to a pointer
    if (useSceneStore.getState().activeTool === "select") {
      const hp = docPoint(e);
      const over = hp ? hyperlinkAt(hp)?.id ?? null : null;
      const overSig = !over && hp ? sigFieldAt(hp)?.fieldName ?? null : null;
      if (over !== hoverLinkRef.current || overSig !== hoverSigFieldRef.current) {
        hoverLinkRef.current = over;
        hoverSigFieldRef.current = overSig;
        setHoverLink(over);
        setHoverSigField(overSig);
        drawGhostRef.current();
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
    if (aids.showCrosshair || aids.showRulers) requestAidRepaint();
    if (panning.current) {
      const dx = e.clientX - panning.current.x;
      const dy = e.clientY - panning.current.y;
      panning.current = { x: e.clientX, y: e.clientY };
      commit(pan(vpRef.current, dx, dy));
      return;
    }
    if (zoomBoxRef.current) {
      const rect = (e.currentTarget as Element).getBoundingClientRect();
      zoomBoxRef.current.cur = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      drawGhostRef.current();
      return;
    }
    const pt = docPoint(e);
    cursorCanonRef.current = pt;
    bus.emit("cursor:moved", pt ? { x: pt.x, y: pt.y } : null);
    /* §H12 — tell the room where we are. ⚠ Every move, deliberately: the
       throttling is `collabPresence`'s job and it suppresses rather than
       coalescing, so a second filter here would only make the cursor step.
       ⚠ A no-op with no session — `reportPresence` is a call on a null sender. */
    if (pt) {
      lastCanonRef.current = { x: pt.x, y: pt.y };
      reportPresence({ page: pageIndexRef.current, cursor: { x: pt.x, y: pt.y } });
      reportPresenceFor(docIdRef.current, { page: pageIndexRef.current, cursor: { x: pt.x, y: pt.y } });
    }
    const tool = useSceneStore.getState().activeTool;
    if (isNavTool(tool) || isTextMarkTool(tool)) return; // text layer / nav: no ghost
    // Keep modifiers live during a drag (e.g. Shift = move a callout with its leaders).
    modRef.current = { alt: e.altKey, shift: e.shiftKey };
    if (pt) getTool(tool).onPointerMove(snapForTool(pt, e, tool), makeToolCtx());
  };

  const onPointerUp = (e: ReactPointerEvent) => {
    textDragRef.current = null;
    textDragButtonRef.current = false;
    // ⚠ Captured and cleared FIRST, above every early return below, or a
    // gesture that exits through one of them stays "in progress" and the next
    // pointerleave synthesises an up for it.
    const hadGesture = gestureRef.current;
    gestureRef.current = false;
    if (editor) return;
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
          const err = runAction(docIdRef.current, link.action, {
            openFile: () => {},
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
          bus.emit("sign:open", { targetField: sigField.fieldName });
          return;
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
      const w = Math.abs(box.cur.x - box.start.x);
      const h = Math.abs(box.cur.y - box.start.y);
      const el = containerRef.current;
      const page = pageRef.current;
      if (w > 8 && h > 8 && el && page) {
        // Box-zoom: fit the dragged rectangle to the viewport.
        const cont = el.getBoundingClientRect();
        const bx = Math.min(box.start.x, box.cur.x);
        const by = Math.min(box.start.y, box.cur.y);
        const centerCanon = screenToPdf(vpRef.current, page.height, bx + w / 2, by + h / 2);
        const factor = Math.min(cont.width / w, cont.height / h);
        const newScale = clampScale(vpRef.current.scale * factor);
        commit({
          scale: newScale,
          offsetX: cont.width / 2 - centerCanon.x * newScale,
          offsetY: cont.height / 2 - (page.height - centerCanon.y) * newScale,
        });
      } else {
        // No drag → point zoom in (or out with Ctrl/Alt) at the cursor.
        const f = box.out ? 1 / ZOOM_TOOL_STEP : ZOOM_TOOL_STEP;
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
    snapHitRef.current = null; // gesture over — drop the indicator
  };

  // Right-click a markup → a small context menu: edit text, add/remove leaders,
  // bends, and poly vertices. The geometry lives in scene/transform; each action
  // is one undoable ModifyMarkupsCommand.
  const onContextMenu = (e: ReactMouseEvent) => {
    const el = containerRef.current;
    const page = pageRef.current;
    if (!el || !page) return;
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

    const hit = hitTestTop(pt);
    // Right-clicking one of several already-selected markups keeps the multi-
    // selection and offers Align / Distribute (they act on the whole selection).
    const sel = scene().selection;
    const multi = !!hit && sel.length >= 2 && sel.includes(hit.id);
    const items = hit ? contextItemsFor(hit, pt) : [];
    if (multi) items.unshift(...alignMenuItems(sel.length));
    // Empty space: offer Paste (at the cursor) + Paste in Place when the clipboard
    // has content, then the insert-at-cursor verbs (convention rule 2).
    if (!hit && hasClipboard()) {
      items.push({ label: "Paste here", onClick: () => pasteAt(pt) });
      items.push({ label: "Paste in Place", onClick: () => pasteInPlace() });
    }
    if (!hit) items.push(...insertHereItems(pt, items.length > 0));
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

  /** Align / distribute items for a multi-selection right-click (act on the whole
   *  selection via the conductor, so they stay undoable + scriptable). */
  function alignMenuItems(count: number): ContextMenuItem[] {
    const align = (mode: string) => () => void conductor.dispatch("markup.align", { docId: docIdRef.current, mode });
    const dist = (axis: string) => () => void conductor.dispatch("markup.distribute", { docId: docIdRef.current, axis });
    const items: ContextMenuItem[] = [
      { label: "Align Left", onClick: align("left") },
      { label: "Align Right", onClick: align("right") },
      { label: "Align Top", onClick: align("top") },
      { label: "Align Bottom", onClick: align("bottom") },
      { label: "Align Center", onClick: align("centerX") },
      { label: "Align Middle", onClick: align("centerY") },
    ];
    if (count >= 3) {
      items.push({ label: "Distribute Horizontally", separatorBefore: true, onClick: dist("horizontal") });
      items.push({ label: "Distribute Vertically", onClick: dist("vertical") });
    }
    items.push({ label: "Align Width", separatorBefore: true, onClick: align("sizeW") });
    items.push({ label: "Align Height", onClick: align("sizeH") });
    items.push({ label: "Align Size", onClick: align("sizeWH") });
    items.push({
      label: "Group",
      separatorBefore: true,
      onClick: () => void conductor.dispatch("markup.group", { docId: docIdRef.current }),
    });
    return items;
  }

  /**
   * The insert-at-cursor verbs for empty sheet (convention rule 2: "new tools
   * that place things should offer their insert-at-cursor here").
   *
   * ⚠⚠ EACH ONE DRIVES THE TOOL ITSELF rather than building a markup. A menu
   * that constructed its own Note would be a SECOND definition of what placing
   * one means — a second copy of the size, the subject, the resolved style, the
   * Recent-Tools recording — and the two would drift the first time either
   * changed. `Tool` takes canonical `Point`s, not DOM events (the property the
   * HANDOFF calls out as what makes tools testable), so the same down/up the
   * Viewport sends on a click works from here.
   *
   * ⚠ Both halves are sent even for the tools that only act on one of them:
   * Note and Flag place on UP, Insert Image on DOWN, and Stamp needs the pair.
   * Sending both is what makes this one list rather than five special cases.
   *
   * ⚠ `getTool(id)` FALLS BACK TO SELECT SILENTLY (HANDOFF trap 12), so an id
   * that stops existing would quietly turn "Add note here" into a click that
   * selects nothing. Each entry is checked against the tool it resolved to, and
   * a mismatch drops the item rather than shipping a dead one.
   */
  function insertHereItems(pt: Point, needsSeparator: boolean): ContextMenuItem[] {
    const PLACERS: { id: string; label: string }[] = [
      { id: "note", label: "Add note here" },
      { id: "count", label: "Add count here" },
      { id: "flag", label: "Add flag here" },
      { id: "stamp", label: "Place stamp here" },
      { id: "image", label: "Insert image here…" },
    ];
    const out: ContextMenuItem[] = [];
    for (const p of PLACERS) {
      const tool = getTool(p.id);
      if (tool.id !== p.id) continue;
      out.push({
        label: p.label,
        separatorBefore: needsSeparator && out.length === 0,
        onClick: () => {
          const ctx = makeToolCtx();
          tool.onPointerDown(pt, ctx);
          tool.onPointerUp(pt, ctx);
        },
      });
    }
    return out;
  }

  /** Build the context-menu items for the markup under the cursor (canonical pt). */
  function contextItemsFor(hit: Markup, pt: Point): ContextMenuItem[] {
    const id = docIdRef.current;
    /**
     * ⚠⚠ A LOCKED MARKUP USED TO RETURN NOTHING AT ALL, which made the lock a
     * one-way door on the canvas: right-clicking it produced the native browser
     * menu, so the only way back was the Markups List's own row menu or the
     * Layers panel. Locking is meant to protect a markup from edits, not to hide
     * the verb that undoes it.
     *
     * So a locked markup now gets the two verbs that are not edits — Unlock and
     * Properties — and nothing else. ⚠ Layer-locking is reported rather than
     * silently unlockable: `effectiveLocked` is true for both, but unsetting
     * `locked` on a markup whose LAYER is locked changes a flag and leaves it
     * exactly as immovable, which reads as a broken menu item. The layer is
     * named instead, because that is where the user has to go.
     */
    if (effectiveLocked(hit, layerMap(scene().layers))) {
      const layer = hit.layerId == null ? null : layerMap(scene().layers).get(hit.layerId);
      const byLayer = !hit.locked && !!layer?.locked;
      return [
        byLayer
          ? { label: `Locked by layer “${layer?.name ?? "?"}”`, onClick: () => {}, disabled: true }
          : {
              label: "Unlock",
              onClick: () => void conductor.dispatch("markup.lock", { docId: id, ids: [hit.id], unlock: true }),
            },
        { label: "Properties", separatorBefore: true, onClick: () => bus.emit("panel:open", { id: "properties" }) },
      ];
    }
    const snapTol = 12 / vpRef.current.scale; // "near a break point" for leader origin
    const modify = (before: Markup, after: Markup) =>
      history.execute(new ModifyMarkupsCommand(id, [before], [after]));
    const items: ContextMenuItem[] = [];

    if (hit.type === "text") {
      const tx = hit;
      items.push({ label: "Edit text", onClick: () => openTextEditor({ x: tx.x, y: tx.y + tx.height, markupId: tx.id }) });
      items.push({
        label: "Fit box to text",
        onClick: () => {
          const { width, height } = measureTextBox(tx.content, tx.fontSize, tx, tx.width);
          modify(tx, { ...tx, width, height, y: tx.y + tx.height - height, autoSize: true });
        },
      });
    } else if (hit.type === "callout") {
      const co = hit;
      items.push({ label: "Edit text", onClick: () => openCalloutEditor({ markupId: co.id }) });
      // Right-clicking near a break point makes the new leader start FROM it.
      items.push({
        label: "Add leader",
        separatorBefore: true,
        onClick: () => {
          const near = nearestCalloutBend(co, pt, snapTol);
          const origin = near ? calloutBendPoint(co, near) : null;
          const target = origin ? { x: origin.x + 40, y: origin.y - 24 } : undefined;
          modify(co, appendCalloutLeader(co, target, origin));
        },
      });
      items.push({ label: "Add break point here", onClick: () => modify(co, insertCalloutBend(co, pt)) });
      // Remove options appear whenever there's something to remove (nearest to the
      // click), not only when the cursor is right on a bend.
      const bend = nearestCalloutBend(co, pt, Infinity);
      if (bend) items.push({ label: "Remove break point", separatorBefore: true, onClick: () => modify(co, removeCalloutBend(co, bend)) });
      if (co.leaders.length > 1) items.push({ label: "Remove leader", separatorBefore: !bend, onClick: () => modify(co, removeCalloutLeaderNear(co, pt)) });
    } else if (hit.type === "arrow") {
      const ar = hit;
      items.push({
        label: "Add leader",
        onClick: () => {
          const near = nearestArrowBend(ar, pt, snapTol);
          const origin = near ? arrowBendPoint(ar, near) : null;
          const target = origin ? { x: origin.x + 40, y: origin.y - 24 } : undefined;
          modify(ar, appendArrowBranch(ar, target, origin));
        },
      });
      items.push({ label: "Add break point here", onClick: () => modify(ar, insertArrowBend(ar, pt)) });
      const bend = nearestArrowBend(ar, pt, Infinity);
      if (bend) items.push({ label: "Remove break point", separatorBefore: true, onClick: () => modify(ar, removeArrowBend(ar, bend)) });
      if ((ar.branches?.length ?? 0) > 0) items.push({ label: "Remove leader", separatorBefore: !bend, onClick: () => modify(ar, removeArrowBranchNear(ar, pt)) });
    } else if (hit.type === "polyline" || hit.type === "polygon" || hit.type === "polylength" || hit.type === "area") {
      items.push({ label: "Add point here", onClick: () => modify(hit, insertPolyVertex(hit, pt)) });
      const vi = nearestPolyVertex(hit, pt, Infinity);
      if (vi !== null) items.push({ label: "Remove point", separatorBefore: true, onClick: () => modify(hit, removePolyVertex(hit, vi)) });
      /**
       * §722 Convert Control Point — toggle the nearest vertex between a corner
       * and an arc.
       *
       * ⚠ Offered only when `canArcVertex` agrees, which is the SAME predicate
       * the toggle itself uses. An open chain's endpoints have no third point
       * to fit a circle through, so the item is absent there rather than
       * present-and-inert — a control that refuses silently is
       * indistinguishable from a broken one (`runFlagAction`, B8).
       *
       * ⚠ The label says what it WILL do, not what the vertex currently is.
       * A menu reading "Convert to arc" that produces a corner passes every
       * check made afterwards — the F5 bookmark-structure lesson.
       */
      if (vi !== null && canArcVertex(hit, vi)) {
        const isArc = !!(hit.points[vi] as { arc?: boolean }).arc;
        items.push({
          label: isArc ? "Convert point to corner" : "Convert point to arc",
          onClick: () => modify(hit, togglePolyVertexArc(hit, vi)),
        });
      }
    } else if (hit.type === "note") {
      items.push({
        label: hit.content ? "Edit note text" : "Add note text",
        onClick: () => openTextEditor({ x: hit.x, y: hit.y + hit.height, markupId: hit.id }),
      });
    } else if (hit.type === "lengthdim") {
      // ⚠ Both editors already existed and neither was reachable from here: a
      // manual dimension's text opens on placement and on double-click, and the
      // note editor only on double-click. Every other type that carries text
      // offers "Edit …" on right-click (text, callout, note), so a Dimension was
      // the one place where the verb existed and the menu did not say so.
      const dim = hit;
      if (dim.manual) {
        items.push({
          label: dim.manualText ? "Edit label text" : "Add label text",
          onClick: () => openDimTextEditor(dim.id),
        });
      }
      items.push({
        // A measured dimension's value is computed, so the only text it owns is
        // the note beside it — which is why this is not "Edit label" for both.
        label: dim.labelComment ? "Edit note" : "Add note",
        onClick: () => openDimNoteEditor(dim.id),
      });
    } else if (hit.type === "flag") {
      items.push({
        label: hit.label ? "Rename flag" : "Label flag",
        onClick: () => {
          const next = window.prompt("Flag label", hit.label ?? "");
          if (next !== null) modify(hit, { ...hit, label: next.trim() || undefined });
        },
      });
    } else if (hit.type === "legend") {
      // §141 — what it totals, its title and how many rows: the legend's own settings.
      items.push({ label: "Legend Settings…", onClick: () => bus.emit("legend:edit", { docId: id, id: hit.id }) });
    } else if (hit.type === "image") {
      // Capture-to-clipboard: a snapshot is only half-useful if it can't leave
      // the app. Copies the bitmap itself, not the markup (that's Copy below).
      items.push({
        label: "Copy image to clipboard",
        onClick: () => void conductor.dispatch("markup.copyImage", { docId: id, id: hit.id }),
      });
    }

    // Flip (mirror across the selection center) — dispatched without ids so it
    // flips the whole selection when multi-selected, or just this markup.
    const flip = (axis: string) => () => void conductor.dispatch("markup.flip", { docId: id, axis });
    items.push({ label: "Flip Horizontal", separatorBefore: items.length > 0, onClick: flip("horizontal") });
    items.push({ label: "Flip Vertical", onClick: flip("vertical") });

    // Clipboard (acts on the right-clicked markup — it was just selected).
    items.push({ label: "Copy", separatorBefore: true, onClick: () => copySelection() });
    items.push({ label: "Cut", onClick: () => cutSelection() });
    items.push({ label: "Duplicate", onClick: () => void conductor.dispatch("markup.duplicate", { docId: id, ids: [hit.id] }) });
    items.push({ label: "Delete", onClick: () => history.execute(new DeleteMarkupsCommand(id, [hit.id])) });
    items.push({ label: "Hide", onClick: () => void conductor.dispatch("markup.hide", { docId: id, ids: [hit.id] }) });
    if (hit.groupId) {
      items.push({ label: "Ungroup", separatorBefore: true, onClick: () => void conductor.dispatch("markup.ungroup", { docId: id, ids: [hit.id] }) });
    }

    // Format Painter: copy this markup's appearance, or paint the copied one onto it.
    items.push({ label: "Copy Format", separatorBefore: true, onClick: () => void conductor.dispatch("markup.copyFormat", { docId: id, id: hit.id }) });
    if (useSceneStore.getState().formatBrush) {
      items.push({ label: "Paste Format", onClick: () => void conductor.dispatch("markup.applyFormat", { docId: id, ids: [hit.id] }) });
    }

    // Z-order (all markups): later in the array draws on top.
    const reorder = (op: ZOrderOp) => {
      const sc = scene();
      history.execute(new ReorderMarkupsCommand(id, sc.markups, reorderForZ(sc.markups, hit.id, op)));
    };
    items.push({ label: "Bring to Front", separatorBefore: true, onClick: () => reorder("front") });
    items.push({ label: "Bring Forward", onClick: () => reorder("forward") });
    items.push({ label: "Send Backward", onClick: () => reorder("backward") });
    items.push({ label: "Send to Back", onClick: () => reorder("back") });
    // ⚠ The last two of the documented baseline (ROADMAP "Standard markup
    // context menu": …Hide · Lock · — · <type verbs> · — · Properties), and both
    // were missing from every markup type. Lock in particular existed only in
    // the Markups List, so the canvas could not protect what it had just drawn.
    items.push({
      label: "Lock",
      separatorBefore: true,
      onClick: () => void conductor.dispatch("markup.lock", { docId: id, ids: selectedIdsFor(hit) }),
    });
    items.push({
      label: "Properties",
      separatorBefore: true,
      onClick: () => bus.emit("panel:open", { id: "properties" }),
    });
    return items;
  }

  /**
   * The ids a markup verb should act on: the whole selection when the markup
   * right-clicked is part of it, else just that markup.
   *
   * ⚠ Convention rule 4 (selection-count aware). The Markups List's row menu
   * already works this way; the canvas menu mostly acts on `hit.id` alone
   * because a fresh right-click collapses the selection to the hit — but a
   * right-click INSIDE an existing multi-selection keeps the group, and acting
   * on one of five there is the worse surprise.
   */
  function selectedIdsFor(hit: Markup): string[] {
    const sel = scene().selection;
    return sel.length > 1 && sel.includes(hit.id) ? sel : [hit.id];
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
    if (hoverLinkRef.current !== null || hoverSigFieldRef.current !== null) {
      hoverLinkRef.current = null;
      hoverSigFieldRef.current = null;
      setHoverLink(null);
      setHoverSigField(null);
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
  return (
    <>
      <div className="viewport-wrap">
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
          style={{ cursor: hoverLink || hoverSigField ? "pointer" : formatArmed ? "copy" : cursorForTool(activeTool) }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerLeave}
          onContextMenu={onContextMenu}
        />
        {/**
          * The loupe's lens. ⚠ Inline styles with CSS variables, the same shape
          * the precision field below uses — no new class name, so no rule in
          * `theme/tokens.css` and therefore no second commit in `amalgative_draft`,
          * which shares that file byte-for-byte.
          *
          * ⚠ `data-loupe` is what the probe finds it by. A class name would be
          * styling that a redesign may rename; this attribute exists to be
          * queried and says so.
          */}
        {activeTool === "loupe" && loupeAt && (
          <canvas
            ref={loupeCanvasRef}
            data-loupe="1"
            width={Math.round(LOUPE_SIZE_PX * (window.devicePixelRatio || 1))}
            height={Math.round(LOUPE_SIZE_PX * (window.devicePixelRatio || 1))}
            style={{
              position: "absolute",
              left: loupeAt.left,
              top: loupeAt.top,
              width: LOUPE_SIZE_PX,
              height: LOUPE_SIZE_PX,
              zIndex: 25,
              borderRadius: "50%",
              border: "2px solid var(--border)",
              boxShadow: "0 2px 8px rgba(0,0,0,0.35)",
              background: "var(--bg-elev)",
              // ⚠ The lens must never eat the pointer it is following.
              pointerEvents: "none",
            }}
          />
        )}
        {(originNotice || toolHint) && !editor && !precision && (
          <div className="tool-hint">{originNotice ?? toolHint}</div>
        )}
        {precision && (() => {
          /*
           * §138 Sketch to Scale — the field the owner ruled for (2026-09-01).
           *
           * ⚠⚠ **INLINE STYLES, DELIBERATELY.** `classNames.test.ts` requires
           * every rendered class to resolve to a rule, and it exists because a
           * dialog once shipped with EIGHT invented names and rendered unstyled.
           * Inline styles built from defined tokens cannot invent anything.
           *
           * ⚠ It reads the settings/calibration stores at RENDER, not at open:
           * the unit shown must be the unit `parseDistance` will actually use,
           * and reading it once at open would show a stale one after a change.
           */
          const settings = useSettingsStore.getState().settings;
          const pg = pageIndexRef.current;
          const anchorTool = getTool(useSceneStore.getState().activeTool);
          const anchor = anchorTool.precisionAnchor?.() ?? null;
          /* §43.1 — with no shape yet, the scale and the origin are looked up where the
             pointer was when the field opened. ⚠ Never both: an anchor, once there is
             one, is where the next point is measured from. */
          const lookupAt = anchor ?? precision.startAt ?? null;
          const cal = lookupAt
            ? useCalibrationStore.getState().resolve(docIdRef.current, pg, lookupAt)
            : null;
          const originInfo = lookupAt
            ? useCalibrationStore.getState().resolveOrigin(docIdRef.current, pg, lookupAt)
            : null;
          const unit = cal?.unit ?? displayLengthUnit(settings.units);
          const parsed = parsePrecisionInput(precision.text, unit);
          /*
           * §43.0's ortho, as the owner ruled it: a persistent mode that Shift
           * INVERTS for one segment. ⚠ Read live so the line below tells the
           * truth while the key is down, not what was true when the field
           * opened.
           */
          const ortho = effectiveOrtho(orthoSetting, precision.shift);
          /**
           * ⚠⚠⚠ **THE PROJECTION RUNS AT RENDER, AND THAT IS THE FIX, NOT AN
           * OPTIMISATION.** The echo used to be built from the PARSE alone, and
           * the parse is not what gets drawn:
           *   · with ortho on, `12' @45` draws at 90° while the echo said 45°;
           *   · a distance with no angle said *"along the current direction"*
           *     and drew due EAST, because no direction was ever passed;
           *   · every refusal the PROJECTION makes — an uncalibrated sheet,
           *     `d=12'`, `@45` with no length — showed nothing at all. Enter
           *     did nothing, silently, with the field still open and its
           *     cheerful echo unchanged.
           * `projectNextPoint` is pure, so asking it what will actually happen
           * costs a call and removes three ways for the field to state
           * something the tool is about to contradict.
           */
          const projected =
            parsed.ok && lookupAt && cal
              ? projectNextPoint(anchor, parsed.input, cal, unit, {
                  ortho,
                  currentAngleDeg: anchorTool.precisionDirection?.() ?? undefined,
                  origin: originInfo?.origin ?? null,
                })
              : null;
          /** The origin's rotation: typed angles are read against ITS +X (§43.1.2). */
          const rot = originInfo?.origin.angleDeg ?? 0;
          const typedAngle = parsed.ok && parsed.input.kind === "polar" ? parsed.input.angleDeg : null;
          /*
           * ⚠⚠ THE ECHO IS NOT DECORATION — it is the other half of two
           * decisions the parser cannot enforce on its own. A BARE number means
           * whatever unit is shown here, and `@10,5` (offset) is one keystroke
           * from `@10.5` (angle), which anyone writing decimals with a comma
           * types by accident. Both are invisible without this line.
           */
          /*
           * ⚠⚠ THE `!anchor` BRANCH IS NOT DEFENSIVE PADDING — WITHOUT IT THE
           * FIELD BLAMES THE WRONG THING. `cal` is resolved AT the anchor, so a
           * gesture that ended while the field was open leaves both null and the
           * next branch reports "this sheet has no scale" about a perfectly
           * calibrated sheet. `commit` returns silently in that state, so this
           * line is the only thing the user gets.
           */
          const bad = !parsed.ok
            ? parsed.reason
            : !lookupAt
              ? "That drawing is no longer in progress — press Escape and start again."
              : !cal
                ? NO_SCALE_REASON
                : projected && !projected.ok
                  ? projected.reason
                  : null;
          /** What the segment about to be drawn IS, in the user's own units. */
          const describe = (): string => {
            if (!parsed.ok) return "";
            if (parsed.input.kind === "offset") {
              return `offset ${parsed.input.dx}, ${parsed.input.dy} ${UNIT_SYMBOL[parsed.input.unit]}`;
            }
            if (parsed.input.kind === "absolute") {
              /* ⚠⚠ THE DECIMAL-COMMA RULE (§43.1.2): "10,5" meaning ten and a half is a
                 POINT here, and this line is the only place the user can see which was
                 understood before Enter commits it. It must name it as a point. */
              const from = originInfo?.scope === "region" ? "the viewport's origin" : "the page's origin";
              return `point ${parsed.input.x}, ${parsed.input.y} ${UNIT_SYMBOL[parsed.input.unit]} from ${from}`;
            }
            if (parsed.input.kind !== "polar") return "";
            const length =
              parsed.input.distance !== null
                ? `${parsed.input.distance}${UNIT_SYMBOL[parsed.input.unit ?? unit]}`
                : "";
            if (!projected?.ok || projected.angleDeg === null) return length;
            /* ⚠ Say WHERE the angle came from whenever it is not the one typed,
               or the number reads as a misprint of it. */
            /* ⚠ Read against the origin's +X: on a rotated origin the page angle differs
               from the typed one by the rotation, and comparing them raw would blame
               ortho for every entry. With no origin `rot` is 0 and nothing changes. */
            /* ⚠ Only a ROTATED origin changes the frame. With none, the angle shown and
               the comparison are exactly §43.0's — `@270` still reads 270°, not -90°. */
            const wrap = (a: number) => ((((a % 360) + 540) % 360) - 180);
            const shown = rot ? wrap(projected.angleDeg - rot) : projected.angleDeg;
            const differs = rot
              ? typedAngle !== null && Math.abs(shown - wrap(typedAngle)) > 1e-9
              : typedAngle !== null && Math.abs(projected.angleDeg - typedAngle) > 1e-9;
            const from =
              typedAngle === null
                ? " — the way you are pointing"
                : differs
                  ? ` — ortho, not the ${typedAngle}° typed`
                  : "";
            return `${length} at ${Math.round(shown * 10) / 10}°${rot ? " from the origin's X" : ""}${from}`.trim();
          };
          const echo = bad ?? describe();

          const close = () => {
            setPrecision(null);
            drawGhostRef.current();
          };
          const commit = (shiftHeld: boolean) => {
            const tool = getTool(useSceneStore.getState().activeTool);
            const from = tool.precisionAnchor?.() ?? null;
            if (!tool.precisionCommit || !cal) return;
            /* §43.1 — no anchor: only a field opened to START a shape may commit, and
               only through precisionStart. ⚠ A gesture that ended while the field was
               open (no anchor, no startAt) still commits nothing, as before. */
            if (!from && !(precision.startAt && tool.precisionStart)) return;
            const r = projectNextPoint(from, precision.text, cal, unit, {
              ortho: effectiveOrtho(orthoSetting, shiftHeld),
              currentAngleDeg: tool.precisionDirection?.() ?? undefined,
              origin: originInfo?.origin ?? null,
            });
            /* ⚠ A refusal LEAVES THE FIELD OPEN with its reason on screen —
               which is now true, because `bad` above shows the projection's
               reason too. Closing it would discard what the user typed and tell
               them nothing: the failure this whole feature must not have. */
            if (!r.ok) return;
            if (from) tool.precisionCommit(r.point, makeToolCtx());
            else tool.precisionStart!(r.point, makeToolCtx());
            close();
          };

          return (
            <div
              style={{
                position: "absolute", left: precision.left, top: precision.top, zIndex: 30,
                background: "var(--bg-elev)", border: "1px solid var(--border)",
                borderRadius: 4, padding: "4px 6px", minWidth: 190,
                font: "12px/1.4 system-ui, sans-serif", color: "var(--text)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <input
                  ref={precisionRef}
                  autoFocus
                  value={precision.text}
                  onChange={(ev) => setPrecision((q) => (q ? { ...q, text: ev.target.value } : q))}
                  onKeyDown={(ev) => {
                    // ⚠ Stopped, or the canvas shortcut map sees every letter
                    // and switches tools out from under the field.
                    ev.stopPropagation();
                    setPrecision((q) => (q && q.shift !== ev.shiftKey ? { ...q, shift: ev.shiftKey } : q));
                    if (ev.key === "Enter") { ev.preventDefault(); commit(ev.shiftKey); }
                    else if (ev.key === "Escape") { ev.preventDefault(); close(); }
                  }}
                  /*
                   * ⚠ Shift is a MODE INVERSION here, so its release matters as
                   * much as its press — without this the line below stays stuck
                   * on whatever it said while the key was down.
                   *
                   * ⚠⚠ **AND IT DELIBERATELY DOES NOT `stopPropagation`, UNLIKE
                   * THE KEYDOWN ABOVE.** That one must stop, or the canvas
                   * shortcut map switches tools out from under the field. The
                   * window KEYUP listener does exactly one thing — clear
                   * `spaceHeld` — and unlike the keydown map it has NO
                   * `isTyping` guard, so swallowing it strands the viewport in
                   * space-pan for anyone who was holding Space when the field
                   * opened. **Symmetry would have been the bug.**
                   */
                  onKeyUp={(ev) => {
                    setPrecision((q) => (q && q.shift !== ev.shiftKey ? { ...q, shift: ev.shiftKey } : q));
                  }}
                  style={{
                    flex: 1, minWidth: 0, background: "var(--bg-panel)",
                    border: "1px solid var(--border)", borderRadius: 3,
                    color: "var(--text)", font: "inherit", padding: "2px 4px",
                  }}
                />
                {/* ⚠ The active unit, always visible: a bare number means THIS. */}
                <span style={{ color: "var(--text-dim)" }}>{UNIT_SYMBOL[unit]}</span>
              </div>
              <div style={{ color: bad ? "var(--danger)" : "var(--text-dim)", marginTop: 3 }}>{echo}</div>
              {/*
                * §138 — **THE ORTHO AFFORDANCE.** Until now ortho was a stored
                * setting with no control anywhere and nothing on screen saying
                * it was on: a mode that silently squares every typed angle is
                * indistinguishable from a projection that is wrong.
                *
                * ⚠ It lives HERE because here is the only place ortho does
                * anything — it constrains a typed segment and nothing else —
                * and because the override is Shift, which the user's hands are
                * already on. The persistent copy is Settings ▸ Grid & Snap.
                * ⚠⚠ `onMouseDown` preventDefault keeps focus in the input: a
                * toggle that emptied the field to change a mode would cost the
                * user the dimension they were halfway through typing.
                */}
              <button
                type="button"
                aria-pressed={ortho}
                title="Ortho constrains a typed segment to the nearest quarter turn. Hold Shift to invert it for one segment."
                onMouseDown={(ev) => ev.preventDefault()}
                onClick={() =>
                  useSettingsStore.getState().update((st) => ({
                    ...st,
                    sketchToScale: { ...st.sketchToScale, ortho: !st.sketchToScale.ortho },
                  }))
                }
                style={{
                  marginTop: 4, width: "100%", textAlign: "left", cursor: "pointer",
                  /* ⚠ Only tokens that EXIST in tokens.css. A `var(--x, fallback)`
                     for a token nobody defined renders the fallback for ever and
                     reads in review as a colour that is being used. */
                  background: ortho ? "var(--bg-panel)" : "transparent",
                  border: `1px solid ${ortho ? "var(--accent)" : "var(--border)"}`, borderRadius: 3,
                  color: ortho ? "var(--accent)" : "var(--text-dim)",
                  font: "inherit", padding: "1px 4px",
                }}
              >
                {ortho ? "Ortho on" : "Ortho off"}
                <span style={{ color: "var(--text-dim)" }}>
                  {precision.shift
                    ? ` · Shift held — ${orthoSetting ? "freed" : "constrained"}`
                    : ` · Shift ${orthoSetting ? "frees" : "constrains"}`}
                </span>
              </button>
            </div>
          );
        })()}
        {hoverReply && (() => {
          /**
           * §543's hover preview — the thread, over the sheet, without opening a
           * panel.
           *
           * ⚠ Resolved from the id at RENDER time. An undo, a delete, or another
           * session's change can take the markup away between the pointer move
           * that opened this and the paint that shows it.
           */
          const m = (useSceneStore.getState().scenes[docIdRef.current]?.markups ?? [])
            .find((x) => x.id === hoverReply.id);
          if (!m?.replies?.length) return null;
          const { lines, more } = replyPreview(m);
          return (
            <div
              className="reply-preview"
              /**
               * ⚠ `onPointerEnter` keeps the card up while the pointer is ON it.
               * Without it the card vanishes the moment you move toward the row
               * you meant to click — the classic hover-menu failure.
               */
              onPointerEnter={() => { hoverReplyRef.current = m.id; }}
              onPointerLeave={() => { hoverReplyRef.current = null; setHoverReply(null); drawGhostRef.current(); }}
              onClick={() => {
                /**
                 * §543's second half: jump to the Markups List.
                 *
                 * ⚠⚠ The list is a bottom SHEET, not a dockview panel, so
                 * `bus.emit("panel:open", …)` does not reach it — `TOGGLEABLE`
                 * in `App.tsx` has no `markups` id and an unknown id is a
                 * deliberate no-op there. The first version of this line emitted
                 * an event that did not exist at all and typechecked clean,
                 * because `tsconfig.test.json` never looks at this file.
                 *
                 * ⚠ `setMarkupsCollapsed(false)`, not `toggleMarkups()`: this
                 * must SHOW the list, and a toggle would hide it for anyone who
                 * already had it open — the majority case for someone reading
                 * replies.
                 */
                if (docIdRef.current) useSceneStore.getState().setSelection(docIdRef.current, [m.id]);
                useLayoutStore.getState().setMarkupsCollapsed(false);
                hoverReplyRef.current = null;
                setHoverReply(null);
              }}
              style={{
                position: "absolute",
                left: hoverReply.x,
                top: hoverReply.y + 4,
                zIndex: 6,
                maxWidth: 280,
                padding: "0.45em 0.6em",
                borderRadius: 4,
                background: "var(--bg-elev, #222)",
                color: "var(--text, #eee)",
                border: "1px solid var(--border, #444)",
                boxShadow: "0 2px 8px rgba(0,0,0,0.35)",
                font: "12px system-ui, sans-serif",
                cursor: "pointer",
                pointerEvents: "auto",
              }}
            >
              {more > 0 && (
                <div style={{ opacity: 0.6, marginBottom: "0.3em" }}>
                  +{more} earlier {more === 1 ? "reply" : "replies"}
                </div>
              )}
              {/* ⚠ Indented per DEPTH, as Revu's own tooltip does — measured
                  2026-08-20. A flat card would say a reply answering another
                  reply answered the markup. */}
              {lines.map((l, i) => (
                <div
                  key={i}
                  style={{
                    marginBottom: i === lines.length - 1 ? 0 : "0.3em",
                    paddingLeft: `${l.depth * 1.1}em`,
                  }}
                >
                  <strong>{l.author}</strong>
                  {": "}
                  {l.text}
                </div>
              ))}
              <div style={{ opacity: 0.6, marginTop: "0.35em" }}>Click to open in the Markups List</div>
            </div>
          );
        })()}
      </div>
      {ctxMenu && (
        <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={ctxMenu.items} onClose={() => setCtxMenu(null)} />
      )}
      {editor &&
        createPortal(
          <textarea
            ref={editorTextRef}
            className="text-editor-overlay"
            autoFocus
            value={editor.content}
            rows={1}
            onChange={(e) => {
              const value = e.target.value;
              setEditor((ed) => {
                if (!ed) return ed;
                // Callout boxes hug the text width (up to their cap) as you type.
                if (ed.mode === "callout") {
                  const cap = ed.maxWidthPx ?? ed.widthPx;
                  const widthPx = calloutHugWidthPx(value, ed.fontPx, ed, cap, vpRef.current.scale);
                  return { ...ed, content: value, widthPx };
                }
                return { ...ed, content: value };
              });
            }}
            onBlur={() => {
              // Ignore the transient blur from dockview grabbing panel focus when
              // the editor opens — take focus back instead of committing empty.
              if (justOpenedRef.current) {
                editorTextRef.current?.focus();
                return;
              }
              commitText();
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                e.preventDefault();
                finishTextEditor();
              } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                commitText();
              }
            }}
            style={{
              position: "fixed",
              left: editor.left,
              top: editor.top,
              // Centre-anchored callout box: left/top are the box CENTRE, so a
              // translate keeps it centred on the double-click point as it grows.
              transform: editor.boxCenter ? "translate(-50%, -50%)" : undefined,
              width: editor.widthPx,
              padding: editor.pad,
              font: `${editor.italic ? "italic " : ""}${editor.bold ? "bold " : ""}${editor.fontPx}px ${cssFontFamily(editor.fontFamily)}`,
              lineHeight: String(editor.lineHeight),
              color: editor.color,
              textAlign: editor.align,
              textDecoration: editor.underline ? "underline" : "none",
            }}
          />,
          document.body,
        )}
    </>
  );
}
