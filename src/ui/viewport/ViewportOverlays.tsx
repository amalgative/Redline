import { lazy, Suspense, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { useLinksStore } from "../../state/linksStore";

const LazyDetailPeekOverlay = lazy(() =>
  import("./DetailPeekOverlay").then((m) => ({ default: m.DetailPeekOverlay })),
);
import { Select } from "../common/Select";
import { ColorField } from "../common/ColorField";
import { useColorFieldText } from "../colorFieldText";
import {
  decodeImageFileForPdf,
  runDeletePageImage,
  runInsertPageImage,
  runReplacePageImage,
} from "../../engine/edit/editImageRunLazy";
import { cssFontFamily } from "../../engine/fonts/cssFamily";
import type { Point } from "../../engine/geometry/hitTest";
import { displayLengthUnit } from "../../engine/measure/format";
import { effectiveOrtho, NO_SCALE_REASON, parsePrecisionInput, projectNextPoint } from "../../engine/measure/precisionInput";
import { UNIT_SYMBOL } from "../../engine/measure/units";
import { LOUPE_SIZE_PX } from "../../engine/render/loupe";
import { replyPreview } from "../../engine/scene/replyIndicator";
import { addReply } from "../../engine/scene/replyThread";
import { newId } from "../../engine/scene/markup";
import { currentAuthor } from "../../state/authorStore";
import type { ToolContext } from "../../engine/tools/Tool";
import { getTool } from "../../engine/tools/tools";
import { pdfToScreen, type ViewportState } from "../../engine/viewport/ViewportTransform";
import { history } from "../../engine/commands/history";
import { ModifyMarkupsCommand } from "../../engine/commands/markupCommands";
import { pairBeforeAfterPhotos, PUNCH_STATUSES } from "../../engine/flags/punchList";
import { markupBounds, type PunchPriority, type PunchStatus } from "../../engine/scene/markup";
import { addPhotoToMarkup } from "../../engine/scene/markupPhotos";
import { CameraCaptureButton } from "../MediaCaptureControls";
import { bus } from "../../ipc/bus";
import { docRegistry } from "../../engine/documents/registry";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useEditImageStore } from "../../state/editImageStore";
import { useEditVectorStore } from "../../state/editVectorStore";
import {
  runAlignPageVectors,
  runDeletePageVectors,
  runDistributePageVectors,
  runDuplicatePageVectors,
  runSnapVectorNodes,
  runSplitSelectedVector,
  runStylePageVectors,
  undoVectorEdit,
} from "../../engine/edit/editVectorRunLazy";
import { useFormsUiStore } from "../../state/formsUiStore";
import { replaceDocumentBytes } from "../../engine/documents/registry";
import {
  computeFormAlignRects,
  computeFormDistributeRects,
  computeFormMatchSizeRects,
  type FormAlignMode,
  type FormDistributeAxis,
  type FormMatchSizeDim,
} from "../../engine/forms/formDesign";
import { moveResizeFormFields } from "../../engine/forms/formWrite";
import { useSearchStore } from "../../state/searchStore";
import { usePlanroomStore } from "../planroomSession";
import { useHuddleStore } from "../huddleSession";
import { useT } from "../useT";
import { useLayoutStore } from "../../state/layoutStore";
import { useSceneStore } from "../../state/sceneStore";
import { useSettingsStore } from "../../state/settingsStore";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { FormFieldEditor, type ActiveFormEditor } from "./FormFieldEditor";
import { useAnyModalOpen } from "../useModalEscape";
import type { FormField } from "../../engine/forms/forms";
import type { EditorState } from "./useViewportEditors";
import { calloutHugWidthPx } from "./viewportHelpers";

export interface PrecisionState {
  left: number;
  top: number;
  text: string;
  shift: boolean;
  startAt?: Point;
}

export interface HoverReplyState {
  id: string;
  x: number;
  y: number;
  implicitTarget?: { targetPage: number; title?: string; detailCode?: string };
}

export interface ViewportOverlaysProps {
  docIdRef: MutableRefObject<string>;
  pageIndexRef: MutableRefObject<number>;
  formFieldsRef?: MutableRefObject<FormField[]>;
  vpRef: MutableRefObject<ViewportState>;
  loupeCanvasRef: RefObject<HTMLCanvasElement | null>;
  precisionRef: RefObject<HTMLInputElement | null>;
  editorTextRef: RefObject<HTMLTextAreaElement | null>;
  justOpenedRef: MutableRefObject<boolean>;
  hoverReplyRef: MutableRefObject<string | null>;
  drawGhostRef: MutableRefObject<() => void>;
  activeTool: string;
  loupeAt: { left: number; top: number } | null;
  originNotice: string | null;
  toolHint: string | undefined;
  precision: PrecisionState | null;
  setPrecision: Dispatch<SetStateAction<PrecisionState | null>>;
  orthoSetting: boolean;
  makeToolCtx: () => ToolContext;
  hoverReply: HoverReplyState | null;
  setHoverReply: Dispatch<SetStateAction<HoverReplyState | null>>;
  pinnedReply?: HoverReplyState | null;
  setPinnedReply?: Dispatch<SetStateAction<HoverReplyState | null>>;
  hoverLinkPeek?: HoverReplyState | null;
  setHoverLinkPeek?: Dispatch<SetStateAction<HoverReplyState | null>>;
  ctxMenu: { x: number; y: number; items: ContextMenuItem[] } | null;
  setCtxMenu: Dispatch<SetStateAction<{ x: number; y: number; items: ContextMenuItem[] } | null>>;
  editor: EditorState | null;
  setEditor: Dispatch<SetStateAction<EditorState | null>>;
  commitText: () => void;
  finishTextEditor: () => void;
  formEditor: ActiveFormEditor | null;
  onCommitFormField: (field: FormField, value: string, tabDelta?: -1 | 0 | 1) => void;
  onCancelFormField: () => void;
}

/**
 * Floating DOM overlays rendered around the Viewport canvas: loupe lens,
 * origin/tool hint bar, precision coordinate input HUD, reply hover card,
 * canvas context menu, and portaled inline textarea editor.
 */
export function ViewportOverlays({
  docIdRef,
  pageIndexRef,
  formFieldsRef,
  vpRef,
  loupeCanvasRef,
  precisionRef,
  editorTextRef,
  justOpenedRef,
  hoverReplyRef,
  drawGhostRef,
  activeTool,
  loupeAt,
  originNotice,
  toolHint,
  precision,
  setPrecision,
  orthoSetting,
  makeToolCtx,
  hoverReply,
  setHoverReply,
  pinnedReply,
  setPinnedReply,
  hoverLinkPeek,
  setHoverLinkPeek,
  ctxMenu,
  setCtxMenu,
  editor,
  setEditor,
  commitText,
  finishTextEditor,
  formEditor,
  onCommitFormField,
  onCancelFormField,
}: ViewportOverlaysProps) {
  const tr = useT();
  const editImageState = useEditImageStore();
  const editVectorState = useEditVectorStore();
  const editFieldsMode = useFormsUiStore((s) => s.editFieldsMode);
  const selectedFieldIds = useFormsUiStore((s) => s.selectedIds);
  const snapToGuides = useFormsUiStore((s) => s.snapToGuides);
  const setSnapToGuides = useFormsUiStore((s) => s.setSnapToGuides);
  const setEditFieldsMode = useFormsUiStore((s) => s.setEditFieldsMode);
  const searchMode = useSearchStore((s) => s.mode);
  const visualResults = useSearchStore((s) => s.visualResults);
  const visualMinScore = useSearchStore((s) => s.visualMinScore);
  const searchChecked = useSearchStore((s) => s.checked);
  const [vecStroke, setVecStroke] = useState("#0ea5e9");
  const [vecFill, setVecFill] = useState("#e0f2fe");
  const [vecWidth, setVecWidth] = useState(1.5);
  const colorFieldText = useColorFieldText();
  const [vecOpacity, setVecOpacity] = useState(100);
  const [vecDash, setVecDash] = useState<"solid" | "dashed" | "dotted">("solid");
  const [quickReplyText, setQuickReplyText] = useState("");
  const selVectors = editVectorState.vectors.filter((v) => editVectorState.selectedIds.includes(v.id));
  const editableSelVectors = selVectors.filter((v) => !v.shared);
  const selVector = selVectors[0] ?? null;
  useEffect(() => {
    if (!selVector) return;
    if (selVector.strokeHex) setVecStroke(selVector.strokeHex);
    if (selVector.fillHex) setVecFill(selVector.fillHex);
    setVecWidth(Math.max(0.25, Math.round(selVector.lineWidth * 100) / 100));
    setVecOpacity(Math.round((selVector.opacity ?? 1) * 100));
    if (selVector.dashPattern && selVector.dashPattern.length > 0) {
      setVecDash((selVector.dashPattern[0] ?? 0) <= 2.5 ? "dotted" : "dashed");
    } else {
      setVecDash("solid");
    }
  }, [selVector]);
  const planroomRooms = usePlanroomStore((s) => s.rooms);
  const huddleRooms = useHuddleStore((s) => s.rooms);
  const insertInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [keepAspect, setKeepAspect] = useState(true);

  const liveDocId = docIdRef.current;
  const anyModalOpen = useAnyModalOpen();
  const liveScene = useSceneStore((s) => (liveDocId ? s.scenes[liveDocId] : undefined));
  const selectedPunch = (() => {
    if (activeTool !== "select" || editor || formEditor || ctxMenu || !liveScene) return null;
    if (liveScene.selection.length !== 1) return null;
    const m = liveScene.markups.find((x) => x.id === liveScene.selection[0]);
    return m && m.punch ? m : null;
  })();

  useEffect(() => {
    const offInsert = bus.on("edit:insertImage", ({ docId }) => {
      if (docId !== docIdRef.current) return;
      insertInputRef.current?.click();
    });
    const offReplace = bus.on("edit:replaceImage", ({ docId }) => {
      if (docId !== docIdRef.current) return;
      replaceInputRef.current?.click();
    });
    return () => {
      offInsert();
      offReplace();
    };
  }, [docIdRef]);

  const selImage =
    editImageState.selectedId
      ? editImageState.images.find((im) => im.id === editImageState.selectedId) ?? null
      : null;

  const handleInsertFile = async (file: File | undefined) => {
    if (!file) return;
    const docId = docIdRef.current;
    const page = pageIndexRef.current;
    try {
      const encoded = await decodeImageFileForPdf(file);
      const sz = await docRegistry.get(docId)?.renderer.pageSize(page).catch(() => null);
      const pw = sz?.width ?? 612;
      const ph = sz?.height ?? 792;
      const wMax = Math.max(48, Math.min(240, pw * 0.4));
      const hMax = Math.max(48, Math.min(240, ph * 0.4));
      const aspect = encoded.width / Math.max(1, encoded.height);
      let w = wMax;
      let h = w / Math.max(0.05, aspect);
      if (h > hMax) {
        h = hMax;
        w = h * aspect;
      }
      const cx = pw / 2;
      const cy = ph / 2;
      const res = await runInsertPageImage(docId, page, encoded.bytes, encoded.mime, {
        x: Math.max(12, cx - w / 2),
        y: Math.max(12, cy - h / 2),
        width: w,
        height: h,
      });
      if (!res.ok) useEditImageStore.getState().setError(res.message);
      else useSceneStore.getState().setActiveTool("editimage");
    } catch (e) {
      useEditImageStore.getState().setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleReplaceFile = async (file: File | undefined) => {
    if (!file || !selImage) return;
    try {
      const encoded = await decodeImageFileForPdf(file);
      const res = await runReplacePageImage(docIdRef.current, selImage, encoded.bytes, encoded.mime, {
        preserveAspect: keepAspect,
      });
      if (!res.ok) useEditImageStore.getState().setError(res.message);
    } catch (e) {
      useEditImageStore.getState().setError(e instanceof Error ? e.message : String(e));
    }
  };

  const activeDoc = useDocumentsStore((s) => s.documents.find((d) => d.id === docIdRef.current));

  return (
    <>
      <input
        ref={insertInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          void handleInsertFile(f);
        }}
      />
      <input
        ref={replaceInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          void handleReplaceFile(f);
        }}
      />
      {activeTool === "editimage" && (
        <div
          role="toolbar"
          aria-label={tr("vpo.embeddedImgToolsAria")}
          style={{
            position: "absolute",
            top: 10,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 28,
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "5px 10px",
            background: "var(--bg-elev)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            boxShadow: "0 4px 14px rgba(0,0,0,0.32)",
            fontSize: 12,
            color: "var(--text)",
            maxWidth: "calc(100% - 24px)",
            flexWrap: "wrap",
          }}
        >
          <span>
            {editImageState.images.length} image{editImageState.images.length === 1 ? "" : "s"} on p.
            {(activeDoc?.currentPage ?? pageIndexRef.current) + 1}
          </span>
          <button
            type="button"
            className="tool"
            disabled={editImageState.busy}
            onClick={() => insertInputRef.current?.click()}
          >
            Insert Image…
          </button>
          {selImage && (
            <>
              <span style={{ color: "var(--text-dim)" }}>
                /{selImage.ref.name} ({selImage.pixelWidth}×{selImage.pixelHeight}px)
              </span>
              <button
                type="button"
                className="tool"
                disabled={editImageState.busy}
                onClick={() => replaceInputRef.current?.click()}
              >
                Replace…
              </button>
              <label className="pnl-check" title={tr("vpo.fitAspectTitle")}>
                <input
                  type="checkbox"
                  checked={keepAspect}
                  disabled={editImageState.busy}
                  onChange={(e) => setKeepAspect(e.target.checked)}
                />
                <span>Keep aspect</span>
              </label>
              <button
                type="button"
                className="tool danger"
                disabled={editImageState.busy}
                onClick={() => void runDeletePageImage(docIdRef.current, selImage)}
              >
                Delete
              </button>
            </>
          )}
          {editImageState.error && (
            <span role="status" style={{ color: "var(--danger)" }}>{editImageState.error}</span>
          )}
          <button
            type="button"
            className="tool"
            onClick={() => useSceneStore.getState().setActiveTool("select")}
          >
            Done
          </button>
        </div>
      )}
      {editFieldsMode && (() => {
        const liveDocIdForForms = docIdRef.current;
        const pageFields = (formFieldsRef?.current ?? []).filter(
          (f) => f.page === pageIndexRef.current && !f.hidden,
        );
        const selTargets =
          selectedFieldIds.length >= 2
            ? pageFields.filter((f) => selectedFieldIds.includes(f.id))
            : pageFields;
        const applyBatch = (map: Map<string, { x: number; y: number; width: number; height: number }>) => {
          const rt = docRegistry.get(liveDocIdForForms);
          if (!rt || map.size === 0) return;
          const updates = [...map.entries()].flatMap(([fid, box]) => {
            const match = selTargets.find((f) => f.id === fid);
            return match?.name
              ? [{ name: match.name, page: match.page, x: box.x, y: box.y, width: box.width, height: box.height, widgetIndex: match.widgetIndex }]
              : [];
          });
          if (!updates.length) return;
          void (async () => {
            const out = await moveResizeFormFields(new Uint8Array(rt.pdfBytes).buffer, updates);
            await replaceDocumentBytes(liveDocIdForForms, new Uint8Array(out).buffer);
          })();
        };
        const doAlign = (mode: FormAlignMode) => applyBatch(computeFormAlignRects(selTargets, mode));
        const doDist = (axis: FormDistributeAxis) => applyBatch(computeFormDistributeRects(selTargets, axis));
        const doMatch = (dim: FormMatchSizeDim) => applyBatch(computeFormMatchSizeRects(selTargets, dim));
        return (
          <div
            role="toolbar"
            aria-label={tr("vpo.formDesignerToolsAria")}
            className="vp-float-bar"
            data-testid="form-designer-bar"
          >
            <span>
              Forms: <strong>{selectedFieldIds.length}</strong> sel
            </span>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("left")} title={tr("vpo.alignLeftTitle")}>L</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("centerH")} title={tr("vpo.alignCenterHTitle")}>CH</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("right")} title={tr("vpo.alignRightTitle")}>R</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("top")} title={tr("vpo.alignTopTitle")}>T</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("centerV")} title={tr("vpo.alignMiddleVTitle")}>CV</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("bottom")} title={tr("vpo.alignBottomTitle")}>B</button>
            <button type="button" className="tool" disabled={selTargets.length < 3} onClick={() => doDist("h")} title={tr("vpo.distHTitle")}>DH</button>
            <button type="button" className="tool" disabled={selTargets.length < 3} onClick={() => doDist("v")} title={tr("vpo.distVTitle")}>DV</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doMatch("width")} title={tr("vpo.matchWidthTitle")}>MW</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doMatch("height")} title={tr("vpo.matchHeightTitle")}>MH</button>
            <button
              type="button"
              className={`tool${snapToGuides ? " sel" : ""}`}
              aria-pressed={snapToGuides}
              onClick={() => setSnapToGuides(!snapToGuides)}
              title={tr("vpo.snapGuidesTitle")}
            >
              Snap
            </button>
            <button type="button" className="tool" onClick={() => setEditFieldsMode(false)}>Done</button>
          </div>
        );
      })()}
      {activeTool === "inserttext" && (
        <div
          role="toolbar"
          aria-label={tr("vpo.insertTextPlacementAria")}
          className="vp-float-bar"
          data-testid="insert-text-bar"
        >
          <span>Click anywhere on the sheet to place the text block.</span>
          <button
            type="button"
            className="tool"
            onClick={() => useSceneStore.getState().setActiveTool("select")}
          >
            Cancel
          </button>
        </div>
      )}
      {activeTool === "editvectors" && (
        <div
          role="toolbar"
          aria-label={tr("vpo.vectorToolsAria")}
          className="vp-float-bar"
          data-testid="edit-vectors-bar"
        >
          <span>
            {editVectorState.vectors.length} vector{editVectorState.vectors.length === 1 ? "" : "s"} on p.{" "}
            {pageIndexRef.current + 1}
          </span>
          {selVector && (
            <>
              <span className="hint">
                {selVectors.length > 1
                  ? `${selVectors.length} selected`
                  : `${selVector.paintOp} · ${selVector.segmentCount} seg`}
              </span>
              {selVectors.length === 1 && selVector.form && (
                <span className="form-resp-pill" title={selVector.shared ? "Inside shared Form XObject (read-only)" : "Inside Form XObject"}>
                  {selVector.shared ? "Shared Form" : "Form"}
                </span>
              )}
              {(selVectors.length > 1 || selVector.hasStroke) && (
                <span className="pnl-check">
                  Stroke
                  <ColorField
                    text={colorFieldText}
                    allowNone={false}
                    ariaLabel="Vector stroke color"
                    value={vecStroke}
                    onChange={(v) => v && setVecStroke(v)}
                  />
                </span>
              )}
              {(selVectors.length > 1 || selVector.hasFill) && (
                <span className="pnl-check">
                  Fill
                  <ColorField
                    text={colorFieldText}
                    allowNone={false}
                    ariaLabel="Vector fill color"
                    value={vecFill}
                    onChange={(v) => v && setVecFill(v)}
                  />
                </span>
              )}
              <label className="pnl-check">
                W
                <input
                  type="number"
                  min={0.25}
                  max={24}
                  step={0.25}
                  className="pnl-inp dlg-num-xs"
                  aria-label={tr("vpo.vectorLineWidthAria")}
                  value={vecWidth}
                  onChange={(e) => setVecWidth(Math.max(0.25, Number(e.target.value) || 1))}
                />
              </label>
              <label className="pnl-check">
                %
                <input
                  type="number"
                  min={5}
                  max={100}
                  step={5}
                  className="pnl-inp dlg-num-xs"
                  aria-label={tr("vpo.vectorOpacityAria")}
                  data-testid="edit-vectors-opacity"
                  value={vecOpacity}
                  onChange={(e) => setVecOpacity(Math.max(5, Math.min(100, Number(e.target.value) || 100)))}
                />
              </label>
              <span data-testid="edit-vectors-dash">
                <Select<"solid" | "dashed" | "dotted">
                  className="pnl-inp"
                  ariaLabel="Vector dash pattern"
                  value={vecDash}
                  onChange={(v) => setVecDash(v)}
                  options={[
                    { value: "solid", label: "Solid" },
                    { value: "dashed", label: "Dashed" },
                    { value: "dotted", label: "Dotted" },
                  ]}
                />
              </span>
              <button
                type="button"
                className="btn"
                data-testid="edit-vectors-apply"
                disabled={editVectorState.busy || editableSelVectors.length === 0}
                onClick={() => {
                  const dashPattern =
                    vecDash === "dashed" ? [6, 4] : vecDash === "dotted" ? [1.5, 3] : [];
                  void runStylePageVectors(docIdRef.current, editableSelVectors, {
                    ...(selVectors.length > 1 || selVector.hasStroke ? { strokeHex: vecStroke } : {}),
                    ...(selVectors.length > 1 || selVector.hasFill ? { fillHex: vecFill } : {}),
                    lineWidth: vecWidth,
                    opacity: Math.max(0.05, Math.min(1, vecOpacity / 100)),
                    dashPattern,
                  });
                }}
              >
                Apply
              </button>
              <button
                type="button"
                className="tool"
                data-testid="edit-vectors-duplicate"
                disabled={editVectorState.busy || editableSelVectors.length === 0}
                onClick={() => void runDuplicatePageVectors(docIdRef.current, editableSelVectors)}
                title={tr("vpo.dupVectorTitle")}
              >
                Duplicate
              </button>
              <button
                type="button"
                className="tool"
                data-testid="edit-vectors-delete"
                disabled={editVectorState.busy || editableSelVectors.length === 0}
                onClick={() => void runDeletePageVectors(docIdRef.current, editableSelVectors)}
              >
                Delete
              </button>
              <button
                type="button"
                className={`tool${editVectorState.nodeEditMode ? " sel" : ""}`}
                data-testid="edit-vectors-nodes"
                disabled={editVectorState.busy || editableSelVectors.length !== 1}
                onClick={() => editVectorState.setNodeEditMode(!editVectorState.nodeEditMode)}
                title={tr("vpo.toggleNodesTitle")}
              >
                Nodes
              </button>
              <button
                type="button"
                className={`tool${editVectorState.snapToGrid ? " sel" : ""}`}
                data-testid="edit-vectors-snap"
                onClick={() => editVectorState.setSnapToGrid(!editVectorState.snapToGrid)}
                title={`Snap to ${editVectorState.snapGridPt}pt grid & guides`}
              >
                Snap ({editVectorState.snapGridPt}pt)
              </button>
              {editVectorState.nodeEditMode && editableSelVectors.length === 1 && (
                <>
                  <button
                    type="button"
                    className="tool"
                    data-testid="edit-vectors-split-seg"
                    disabled={editVectorState.busy}
                    onClick={() => void runSplitSelectedVector(docIdRef.current, editableSelVectors[0]!)}
                    title={tr("vpo.splitSegTitle")}
                  >
                    Split Seg
                  </button>
                  <button
                    type="button"
                    className="tool"
                    data-testid="edit-vectors-snap-node"
                    disabled={editVectorState.busy}
                    onClick={() => void runSnapVectorNodes(docIdRef.current, editableSelVectors[0]!, editVectorState.snapGridPt)}
                    title={tr("vpo.snapNodeGridTitle")}
                  >
                    Snap Node
                  </button>
                </>
              )}
              {editableSelVectors.length >= 2 && (
                <>
                  <button type="button" className="tool" data-testid="edit-vectors-align-left" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "left")} title={tr("vpo.alignLeftEdgesTitle")}>⇤</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "centerH")} title={tr("vpo.alignCenterHLowTitle")}>↔</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "right")} title={tr("vpo.alignRightEdgesTitle")}>⇥</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "top")} title={tr("vpo.alignTopEdgesTitle")}>⤒</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "centerV")} title={tr("vpo.alignCenterVLowTitle")}>↕</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "bottom")} title={tr("vpo.alignBottomEdgesTitle")}>⤓</button>
                </>
              )}
              {editableSelVectors.length >= 3 && (
                <>
                  <button type="button" className="tool" data-testid="edit-vectors-dist-h" disabled={editVectorState.busy} onClick={() => void runDistributePageVectors(docIdRef.current, editableSelVectors, "h")} title={tr("vpo.distHLowTitle")}>Dist H</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runDistributePageVectors(docIdRef.current, editableSelVectors, "v")} title={tr("vpo.distVLowTitle")}>Dist V</button>
                </>
              )}
            </>
          )}
          {editVectorState.recoveryOf(docIdRef.current) && (
            <button
              type="button"
              className="tool"
              disabled={editVectorState.busy}
              onClick={() => void undoVectorEdit(docIdRef.current)}
            >
              Undo
            </button>
          )}
          {editVectorState.error && <span className="error">{editVectorState.error}</span>}
          <button
            type="button"
            className="tool"
            onClick={() => useSceneStore.getState().setActiveTool("select")}
          >
            Done
          </button>
        </div>
      )}
      {searchMode === "visual" &&
        activeTool !== "editimage" &&
        activeTool !== "editvectors" &&
        activeTool !== "inserttext" &&
        (() => {
          const visible = visualResults.filter(
            (h) => h.docId === liveDocId && h.score >= visualMinScore,
          );
          if (visible.length === 0) return null;
          const selectedCount = visible.filter((h) => searchChecked.has(h.id)).length;
          return (
            <div
              role="toolbar"
              aria-label={tr("vpo.autoCountReviewAria")}
              className="vp-float-bar vp-autocount-bar"
              data-testid="vp-autocount-bar"
            >
              <span>
                Auto-Count: <strong>{selectedCount}</strong> / {visible.length} selected
              </span>
              <span className="hint" data-testid="vp-autocount-space-count">
                Click boxes on sheet to toggle
              </span>
              <button
                type="button"
                className="tool"
                onClick={() =>
                  useSearchStore.getState().setCheckedIds(new Set(visible.map((h) => h.id)))
                }
              >
                All
              </button>
              <button
                type="button"
                className="tool"
                data-testid="vp-autocount-high-only"
                onClick={() => {
                  const cutoff = Math.min(0.92, Math.max(0.85, visualMinScore + 0.1));
                  useSearchStore
                    .getState()
                    .setCheckedIds(new Set(visible.filter((h) => h.score >= cutoff).map((h) => h.id)));
                }}
                title={tr("vpo.highConfTitle")}
              >
                High Only
              </button>
              <button
                type="button"
                className="tool"
                onClick={() => useSearchStore.getState().setCheckedIds(new Set())}
              >
                Clear
              </button>
              <button
                type="button"
                className="btn"
                data-testid="vp-autocount-commit"
                disabled={selectedCount === 0}
                onClick={() => bus.emit("search:applyAutoCount", undefined)}
              >
                Commit Counts ({selectedCount})
              </button>
              <button
                type="button"
                className="tool"
                onClick={() => useSearchStore.getState().reset()}
              >
                Dismiss
              </button>
            </div>
          );
        })()}
      {(() => {
        const hasHuddleForDoc = Object.values(huddleRooms).some(
          (r) => r.localDocId === liveDocId && r.peers.length > 0,
        );
        if (hasHuddleForDoc) return null;
        const prRoom = Object.values(planroomRooms).find((r) => r.localDocId === liveDocId);
        if (!prRoom || prRoom.peers.length === 0) return null;
        return (
          <div
            className="vp-presence-strip"
            data-testid="vp-planroom-presence"
            aria-label={tr("vpo.planroomPeersAria")}
          >
            {prRoom.peers.map((peer) => (
              <button
                key={peer.clientId}
                type="button"
                className="pr-peer-chip"
                title={
                  peer.page !== undefined
                    ? `${peer.name} is on page ${peer.page + 1} — click to jump`
                    : `${peer.name} is viewing this file`
                }
                onClick={() => {
                  if (peer.page !== undefined && liveDocId) {
                    useDocumentsStore.getState().setCurrentPage(liveDocId, peer.page);
                  }
                }}
              >
                <span className="pr-peer-dot" style={{ background: peer.color }} />
                <span>{peer.name}</span>
                {peer.page !== undefined && <span className="hint">p.{peer.page + 1}</span>}
              </button>
            ))}
          </div>
        );
      })()}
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
            pointerEvents: "none",
          }}
        />
      )}
      {(originNotice || toolHint) && !editor && !precision && (
        <div className="tool-hint">{originNotice ?? toolHint}</div>
      )}
      {precision && (() => {
        const settings = useSettingsStore.getState().settings;
        const pg = pageIndexRef.current;
        const anchorTool = getTool(useSceneStore.getState().activeTool);
        const anchor = anchorTool.precisionAnchor?.() ?? null;
        const lookupAt = anchor ?? precision.startAt ?? null;
        const cal = lookupAt
          ? useCalibrationStore.getState().resolve(docIdRef.current, pg, lookupAt)
          : null;
        const originInfo = lookupAt
          ? useCalibrationStore.getState().resolveOrigin(docIdRef.current, pg, lookupAt)
          : null;
        const unit = cal?.unit ?? displayLengthUnit(settings.units);
        const parsed = parsePrecisionInput(precision.text, unit);
        const ortho = effectiveOrtho(orthoSetting, precision.shift);
        const projected =
          parsed.ok && lookupAt && cal
            ? projectNextPoint(anchor, parsed.input, cal, unit, {
                ortho,
                currentAngleDeg: anchorTool.precisionDirection?.() ?? undefined,
                origin: originInfo?.origin ?? null,
              })
            : null;
        const rot = originInfo?.origin.angleDeg ?? 0;
        const typedAngle = parsed.ok && parsed.input.kind === "polar" ? parsed.input.angleDeg : null;
        const bad = !parsed.ok
          ? parsed.reason
          : !lookupAt
            ? "That drawing is no longer in progress — press Escape and start again."
            : !cal
              ? NO_SCALE_REASON
              : projected && !projected.ok
                ? projected.reason
                : null;
        const describe = (): string => {
          if (!parsed.ok) return "";
          if (parsed.input.kind === "offset") {
            return `offset ${parsed.input.dx}, ${parsed.input.dy} ${UNIT_SYMBOL[parsed.input.unit]}`;
          }
          if (parsed.input.kind === "absolute") {
            const from = originInfo?.scope === "region" ? "the viewport's origin" : "the page's origin";
            return `point ${parsed.input.x}, ${parsed.input.y} ${UNIT_SYMBOL[parsed.input.unit]} from ${from}`;
          }
          if (parsed.input.kind !== "polar") return "";
          const length =
            parsed.input.distance !== null
              ? `${parsed.input.distance}${UNIT_SYMBOL[parsed.input.unit ?? unit]}`
              : "";
          if (!projected?.ok || projected.angleDeg === null) return length;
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
          if (!from && !(precision.startAt && tool.precisionStart)) return;
          const r = projectNextPoint(from, precision.text, cal, unit, {
            ortho: effectiveOrtho(orthoSetting, shiftHeld),
            currentAngleDeg: tool.precisionDirection?.() ?? undefined,
            origin: originInfo?.origin ?? null,
          });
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
                data-testid="vp-precision-input"
                placeholder={tr("vpo.precisionPlaceholder")}
                value={precision.text}
                onChange={(ev) => setPrecision((q) => (q ? { ...q, text: ev.target.value } : q))}
                onKeyDown={(ev) => {
                  ev.stopPropagation();
                  setPrecision((q) => (q && q.shift !== ev.shiftKey ? { ...q, shift: ev.shiftKey } : q));
                  if (ev.key === "Enter") { ev.preventDefault(); commit(ev.shiftKey); }
                  else if (ev.key === "Escape") { ev.preventDefault(); close(); }
                }}
                onKeyUp={(ev) => {
                  setPrecision((q) => (q && q.shift !== ev.shiftKey ? { ...q, shift: ev.shiftKey } : q));
                }}
                style={{
                  flex: 1, minWidth: 0, background: "var(--bg-panel)",
                  border: "1px solid var(--border)", borderRadius: 3,
                  color: "var(--text)", font: "inherit", padding: "2px 4px",
                }}
              />
              <span style={{ color: "var(--text-dim)" }}>{UNIT_SYMBOL[unit]}</span>
            </div>
            <div style={{ color: bad ? "var(--danger)" : "var(--text-dim)", marginTop: 3 }}>{echo}</div>
            <button
              type="button"
              aria-pressed={ortho}
              title={tr("vpo.orthoTooltip")}
              onMouseDown={(ev) => ev.preventDefault()}
              onClick={() =>
                useSettingsStore.getState().update((st) => ({
                  ...st,
                  sketchToScale: { ...st.sketchToScale, ortho: !st.sketchToScale.ortho },
                }))
              }
              style={{
                marginTop: 4, width: "100%", textAlign: "left", cursor: "pointer",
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
      {!anyModalOpen && !pinnedReply && hoverReply && (() => {
        const m = (useSceneStore.getState().scenes[docIdRef.current]?.markups ?? [])
          .find((x) => x.id === hoverReply.id);
        if (!m?.replies?.length) return null;
        const { lines, more } = replyPreview(m);
        return (
          <div
            className="reply-preview"
            onPointerEnter={() => { hoverReplyRef.current = m.id; }}
            onPointerLeave={() => { hoverReplyRef.current = null; setHoverReply(null); drawGhostRef.current(); }}
            onClick={() => {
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
      {!anyModalOpen && pinnedReply && (() => {
        const docId = docIdRef.current;
        const m = (useSceneStore.getState().scenes[docId]?.markups ?? [])
          .find((x) => x.id === pinnedReply.id);
        if (!m) return null;
        const { lines, more } = replyPreview(m);
        const submitReply = () => {
          const text = quickReplyText.trim();
          if (!text || !docId) return;
          const nextReplies = addReply(m, {
            id: newId(),
            author: currentAuthor() || "Reviewer",
            text,
            at: Date.now(),
          });
          history.execute(new ModifyMarkupsCommand(docId, [m], [{ ...m, replies: nextReplies }]));
          setQuickReplyText("");
        };
        const setQuickStatus = (status: string) => {
          if (!docId) return;
          history.execute(new ModifyMarkupsCommand(docId, [m], [{ ...m, status }]));
        };
        return (
          <div
            className="vp-reply-popover"
            data-testid="vp-reply-popover"
            role="dialog"
            aria-label={tr("vpo.markupRepliesAria")}
            style={{ left: pinnedReply.x, top: pinnedReply.y }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dlg-row-inline">
              <strong className="dlg-grow">{m.subject || m.type}</strong>
              <button
                type="button"
                className="tool"
                aria-label={tr("vpo.closeRepliesAria")}
                onClick={() => setPinnedReply?.(null)}
              >
                ×
              </button>
            </div>
            {more > 0 && <div className="hint">+{more} earlier {more === 1 ? "reply" : "replies"}</div>}
            {lines.map((l, i) => (
              <div key={i} className="pnl-note">
                <strong>{l.author}:</strong> {l.text}
              </div>
            ))}
            <div className="pnl-toolbar">
              <input
                type="text"
                className="pnl-search-input"
                placeholder={tr("vpo.writeReplyPlaceholder")}
                aria-label={tr("vpo.writeReplyAria")}
                value={quickReplyText}
                onChange={(e) => setQuickReplyText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submitReply();
                  else if (e.key === "Escape") setPinnedReply?.(null);
                }}
              />
              <button type="button" className="pnl-btn pnl-btn--sm" onClick={submitReply}>
                Reply
              </button>
            </div>
            <div className="pnl-toolbar">
              {(["Accepted", "Completed", "For Pickup"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`tool${m.status === st ? " sel" : ""}`}
                  onClick={() => setQuickStatus(st)}
                >
                  {st}
                </button>
              ))}
              <button
                type="button"
                className="pnl-linkbtn"
                onClick={() => {
                  if (docId) useSceneStore.getState().setSelection(docId, [m.id]);
                  useLayoutStore.getState().setMarkupsCollapsed(false);
                  setPinnedReply?.(null);
                }}
              >
                List
              </button>
            </div>
          </div>
        );
      })()}
      {!anyModalOpen && selectedPunch && selectedPunch.punch && (() => {
        const b = markupBounds(selectedPunch);
        const sz = liveDocId ? docRegistry.get(liveDocId)?.pageSizes.get(selectedPunch.page) : undefined;
        const screenPt = pdfToScreen(vpRef.current, sz?.height ?? 792, b.maxX, b.maxY);
        const maxW = typeof window !== "undefined" ? Math.max(340, window.innerWidth - 320) : 900;
        const maxH = typeof window !== "undefined" ? Math.max(260, window.innerHeight - 240) : 600;
        const left = Math.max(12, Math.min(maxW, Math.round(screenPt.x) + 14));
        const top = Math.max(12, Math.min(maxH, Math.round(screenPt.y) - 12));
        const pm = selectedPunch.punch;
        const pair = pairBeforeAfterPhotos(selectedPunch.photos);
        const patchPunch = (patch: Partial<NonNullable<typeof selectedPunch.punch>>) => {
          if (!liveDocId) return;
          const next = { ...selectedPunch, punch: { ...pm, ...patch } };
          history.execute(new ModifyMarkupsCommand(liveDocId, [selectedPunch], [next]));
        };
        return (
          <div
            className="punch-card"
            data-testid="viewport-punch-card"
            style={{ left, top }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="punch-card-head">
              <strong>{pm.number || "Punch Item"}</strong>
              <span className="hint">{pm.trade || "General"}{pm.dueDate ? ` · Due ${pm.dueDate}` : ""}</span>
              <button
                type="button"
                className="tool"
                aria-label={tr("vpo.closePunchAria")}
                onClick={() => liveDocId && useSceneStore.getState().setSelection(liveDocId, [])}
              >
                ×
              </button>
            </div>
            {selectedPunch.subject && <div className="hint">{selectedPunch.subject}</div>}
            <div className="pnl-btnrow">
              <span data-testid="punch-card-status">
                <Select<PunchStatus>
                  className="pnl-inp"
                  ariaLabel="Punch item status"
                  value={pm.punchStatus ?? "open"}
                  onChange={(v) => patchPunch({ punchStatus: v })}
                  options={PUNCH_STATUSES.map((s) => ({ value: s.id, label: s.label }))}
                />
              </span>
              <span data-testid="punch-card-priority">
                <Select<PunchPriority>
                  className="pnl-inp"
                  ariaLabel="Punch item priority"
                  value={pm.priority ?? "medium"}
                  onChange={(v) => patchPunch({ priority: v })}
                  options={[
                    { value: "low", label: "Low" },
                    { value: "medium", label: "Medium" },
                    { value: "high", label: "High" },
                    { value: "critical", label: "Critical" },
                  ]}
                />
              </span>
            </div>
            <input
              className="pnl-inp"
              type="text"
              placeholder={tr("vpo.assigneePlaceholder")}
              aria-label={tr("vpo.assigneeAria")}
              value={pm.assignee ?? ""}
              onChange={(e) => patchPunch({ assignee: e.target.value })}
            />
            {(pair.before || pair.after) && (
              <div className="punch-card-photos">
                {pair.before ? (
                  <img src={pair.before.src} alt="Before inspection" className="punch-card-thumb" />
                ) : (
                  <span className="hint">No Before photo</span>
                )}
                {pair.after ? (
                  <img src={pair.after.src} alt="After verification" className="punch-card-thumb" />
                ) : (
                  <span className="hint">No After photo</span>
                )}
              </div>
            )}
            <div className="pnl-btnrow">
              <CameraCaptureButton
                label={pair.before ? "📷 Before ✓" : "📷 Before"}
                onCaptured={(ph) => {
                  if (!liveDocId) return;
                  const tagged = { ...ph, phase: "before" as const, caption: ph.caption || `${pm.number || "Punch"} before` };
                  const next = addPhotoToMarkup(selectedPunch, tagged);
                  history.execute(new ModifyMarkupsCommand(liveDocId, [selectedPunch], [next]));
                }}
              />
              <CameraCaptureButton
                label={pair.after ? "📷 After ✓" : "📷 After"}
                onCaptured={(ph) => {
                  if (!liveDocId) return;
                  const tagged = { ...ph, phase: "after" as const, caption: ph.caption || `${pm.number || "Punch"} after` };
                  const next = addPhotoToMarkup(selectedPunch, tagged);
                  history.execute(new ModifyMarkupsCommand(liveDocId, [selectedPunch], [next]));
                }}
              />
              <button
                type="button"
                className="tool"
                onClick={() => bus.emit("panel:open", { id: "flags" })}
              >
                Flags Panel
              </button>
            </div>
          </div>
        );
      })()}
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
                if (ed.mode === "callout") {
                  const cap = ed.maxWidthPx ?? ed.widthPx;
                  const widthPx = calloutHugWidthPx(value, ed.fontPx, ed, cap, vpRef.current.scale);
                  return { ...ed, content: value, widthPx };
                }
                return { ...ed, content: value };
              });
            }}
            onBlur={() => {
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
      <FormFieldEditor
        active={formEditor}
        onCommit={onCommitFormField}
        onCancel={onCancelFormField}
      />
      {hoverLinkPeek && (() => {
        const dId = docIdRef.current;
        const allLinks = useLinksStore.getState().ofDoc(dId).hyperlinks;
        let peekTarget: { targetPage: number; title?: string; detailCode?: string; placeName?: string } | null = null;
        if (hoverLinkPeek.implicitTarget) {
          peekTarget = hoverLinkPeek.implicitTarget;
        } else {
          const lk = allLinks.find((h) => h.id === hoverLinkPeek.id && h.action.kind === "jumpPage");
          if (lk && lk.action.kind === "jumpPage" && typeof lk.action.page === "number") {
            peekTarget = {
              targetPage: lk.action.page,
              ...(lk.title ? { title: lk.title } : {}),
            };
          }
        }
        if (!peekTarget) return null;
        const targetPg = peekTarget.targetPage;
        const backRefCount = allLinks.filter(
          (h) => h.action.kind === "jumpPage" && h.action.page === targetPg && h.page !== targetPg,
        ).length;
        return (
          <Suspense fallback={null}>
            <LazyDetailPeekOverlay
              docId={dId}
              peek={peekTarget}
              anchorX={hoverLinkPeek.x}
              anchorY={hoverLinkPeek.y}
              backRefCount={backRefCount}
              onJump={(pg) => {
                setHoverLinkPeek?.(null);
                useDocumentsStore.getState().setCurrentPage(dId, pg);
              }}
              onClose={() => setHoverLinkPeek?.(null)}
            />
          </Suspense>
        );
      })()}
    </>
  );
}
