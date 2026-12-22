import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import {
  decodeImageFileForPdf,
  runDeletePageImage,
  runInsertPageImage,
  runReplacePageImage,
} from "../../engine/edit/editImageRun";
import { cssFontFamily } from "../../engine/fonts/cssFamily";
import type { Point } from "../../engine/geometry/hitTest";
import { displayLengthUnit } from "../../engine/measure/format";
import { effectiveOrtho, NO_SCALE_REASON, parsePrecisionInput, projectNextPoint } from "../../engine/measure/precisionInput";
import { UNIT_SYMBOL } from "../../engine/measure/units";
import { LOUPE_SIZE_PX } from "../../engine/render/loupe";
import { replyPreview } from "../../engine/scene/replyIndicator";
import type { ToolContext } from "../../engine/tools/Tool";
import { getTool } from "../../engine/tools/tools";
import { pdfToScreen, type ViewportState } from "../../engine/viewport/ViewportTransform";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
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
} from "../../engine/edit/editVectorRun";
import { useFormsUiStore } from "../../state/formsUiStore";
import { orderByRow } from "../../engine/forms/forms";
import { validateFormFields } from "../../engine/forms/formValidation";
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
}

export interface ViewportOverlaysProps {
  docIdRef: MutableRefObject<string>;
  pageIndexRef: MutableRefObject<number>;
  formFieldsRef?: MutableRefObject<FormField[]>;
  formFields?: FormField[];
  onOpenFormField?: (field: FormField) => void;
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
  formFields = [],
  onOpenFormField,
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
  const editImageState = useEditImageStore();
  const editVectorState = useEditVectorStore();
  const editFieldsMode = useFormsUiStore((s) => s.editFieldsMode);
  const selectedFieldIds = useFormsUiStore((s) => s.selectedIds);
  const selectedFormId = useFormsUiStore((s) => (s.selected?.docId === docIdRef.current ? s.selected.id : null));
  const [dismissedFormNavDocs, setDismissedFormNavDocs] = useState<Set<string>>(() => new Set());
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
  const [vecOpacity, setVecOpacity] = useState(100);
  const [vecDash, setVecDash] = useState<"solid" | "dashed" | "dotted">("solid");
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
          aria-label="Embedded image tools"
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
              <label className="pnl-check" title="Fit replacement image within the existing frame while keeping its aspect ratio">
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
            aria-label="Form Designer tools"
            className="vp-float-bar"
            data-testid="form-designer-bar"
          >
            <span>
              Forms: <strong>{selectedFieldIds.length}</strong> sel
            </span>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("left")} title="Align Left">L</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("centerH")} title="Align Center Horizontally">CH</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("right")} title="Align Right">R</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("top")} title="Align Top">T</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("centerV")} title="Align Middle Vertically">CV</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doAlign("bottom")} title="Align Bottom">B</button>
            <button type="button" className="tool" disabled={selTargets.length < 3} onClick={() => doDist("h")} title="Distribute Horizontally">DH</button>
            <button type="button" className="tool" disabled={selTargets.length < 3} onClick={() => doDist("v")} title="Distribute Vertically">DV</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doMatch("width")} title="Match Width">MW</button>
            <button type="button" className="tool" disabled={selTargets.length < 2} onClick={() => doMatch("height")} title="Match Height">MH</button>
            <button
              type="button"
              className={`tool${snapToGuides ? " sel" : ""}`}
              aria-pressed={snapToGuides}
              onClick={() => setSnapToGuides(!snapToGuides)}
              title="Snap dragging/resizing to sibling guides"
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
          aria-label="Insert text placement"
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
          aria-label="PDF vector editing tools"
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
                <label className="pnl-check">
                  Stroke
                  <input
                    type="color"
                    aria-label="Vector stroke color"
                    value={vecStroke}
                    onChange={(e) => setVecStroke(e.target.value)}
                  />
                </label>
              )}
              {(selVectors.length > 1 || selVector.hasFill) && (
                <label className="pnl-check">
                  Fill
                  <input
                    type="color"
                    aria-label="Vector fill color"
                    value={vecFill}
                    onChange={(e) => setVecFill(e.target.value)}
                  />
                </label>
              )}
              <label className="pnl-check">
                W
                <input
                  type="number"
                  min={0.25}
                  max={24}
                  step={0.25}
                  className="pnl-inp dlg-num-xs"
                  aria-label="Vector line width"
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
                  aria-label="Vector opacity percent"
                  data-testid="edit-vectors-opacity"
                  value={vecOpacity}
                  onChange={(e) => setVecOpacity(Math.max(5, Math.min(100, Number(e.target.value) || 100)))}
                />
              </label>
              <select
                className="pnl-inp"
                aria-label="Vector dash pattern"
                data-testid="edit-vectors-dash"
                value={vecDash}
                onChange={(e) => setVecDash(e.target.value as "solid" | "dashed" | "dotted")}
              >
                <option value="solid">Solid</option>
                <option value="dashed">Dashed</option>
                <option value="dotted">Dotted</option>
              </select>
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
                title="Duplicate vector(s) offset (+12, -12 pt) · Ctrl/Cmd+D"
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
                title="Toggle anchor vertex/node editing mode"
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
                    title="Split segment midpoint"
                  >
                    Split Seg
                  </button>
                  <button
                    type="button"
                    className="tool"
                    data-testid="edit-vectors-snap-node"
                    disabled={editVectorState.busy}
                    onClick={() => void runSnapVectorNodes(docIdRef.current, editableSelVectors[0]!, editVectorState.snapGridPt)}
                    title="Snap anchor node to grid"
                  >
                    Snap Node
                  </button>
                </>
              )}
              {editableSelVectors.length >= 2 && (
                <>
                  <button type="button" className="tool" data-testid="edit-vectors-align-left" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "left")} title="Align left edges">⇤</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "centerH")} title="Align horizontal centers">↔</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "right")} title="Align right edges">⇥</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "top")} title="Align top edges">⤒</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "centerV")} title="Align vertical centers">↕</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runAlignPageVectors(docIdRef.current, editableSelVectors, "bottom")} title="Align bottom edges">⤓</button>
                </>
              )}
              {editableSelVectors.length >= 3 && (
                <>
                  <button type="button" className="tool" data-testid="edit-vectors-dist-h" disabled={editVectorState.busy} onClick={() => void runDistributePageVectors(docIdRef.current, editableSelVectors, "h")} title="Distribute horizontally">Dist H</button>
                  <button type="button" className="tool" disabled={editVectorState.busy} onClick={() => void runDistributePageVectors(docIdRef.current, editableSelVectors, "v")} title="Distribute vertically">Dist V</button>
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
              aria-label="Visual auto-count review"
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
                title="Check only high-confidence matches"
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
      {!anyModalOpen &&
        !editFieldsMode &&
        activeTool !== "editimage" &&
        activeTool !== "editvectors" &&
        activeTool !== "inserttext" &&
        !dismissedFormNavDocs.has(liveDocId) &&
        (() => {
          const pages = [...new Set(formFields.map((f) => f.page))].sort((a, b) => a - b);
          const fillable = pages.flatMap((pg) =>
            orderByRow(
              formFields.filter(
                (f) => f.page === pg && !f.hidden && !f.readOnly && f.type !== "signature" && f.type !== "button",
              ),
            ),
          );
          if (!fillable.length) return null;
          const validation = validateFormFields(formFields);
          const curIdx = selectedFormId ? fillable.findIndex((f) => f.id === selectedFormId) : -1;
          const idx = curIdx >= 0 ? curIdx : 0;
          const active = fillable[idx]!;
          const goToField = (target: FormField, openEditor: boolean) => {
            useFormsUiStore.getState().setSelectedField(liveDocId, target.id);
            const samePage = target.page === pageIndexRef.current;
            revealOnPage({
              docId: liveDocId,
              page: target.page,
              rect: { minX: target.x, minY: target.y, maxX: target.x + target.width, maxY: target.y + target.height },
              mode: "center",
            });
            if (openEditor && onOpenFormField) {
              if (samePage) onOpenFormField(target);
              else window.setTimeout(() => onOpenFormField(target), 120);
            }
          };
          return (
            <div className="vp-float-bar" data-testid="vp-form-nav-bar" role="region" aria-label="Form field navigation">
              <span className="hint">
                Form Fields · {idx + 1} / {fillable.length}
                {active.name ? ` · ${active.name}` : ""}
              </span>
              {validation.totalRequired > 0 && (
                <span className="hint" data-testid="vp-form-req-count">
                  {validation.missingRequired.length === 0
                    ? "All required filled"
                    : `${validation.missingRequired.length} req left`}
                </span>
              )}
              <button
                type="button"
                className="tool"
                data-testid="vp-form-prev"
                onClick={() => goToField(fillable[(idx - 1 + fillable.length) % fillable.length]!, false)}
              >
                ← Prev
              </button>
              <button
                type="button"
                className="tool"
                data-testid="vp-form-next"
                onClick={() => goToField(fillable[(idx + 1) % fillable.length]!, false)}
              >
                Next →
              </button>
              {validation.missingRequired.length > 0 && (
                <button
                  type="button"
                  className="tool"
                  data-testid="vp-form-next-req"
                  onClick={() => goToField(validation.missingRequired[0]!, true)}
                >
                  Next Req
                </button>
              )}
              {validation.totalRequired > 0 && (
                <button
                  type="button"
                  className="tool"
                  data-testid="vp-form-validate"
                  onClick={() => {
                    const ui = useFormsUiStore.getState();
                    ui.clearDocWarnings(liveDocId);
                    for (const mf of validation.missingRequired) {
                      ui.setFieldWarning(liveDocId, mf.name, { kind: "required", message: "Required field is empty" });
                    }
                    ui.triggerRequiredPulse();
                    if (validation.missingRequired[0]) goToField(validation.missingRequired[0], false);
                  }}
                >
                  Check
                </button>
              )}
              <button
                type="button"
                className="btn"
                data-testid="vp-form-edit"
                onClick={() => goToField(active, true)}
              >
                Fill
              </button>
              <button
                type="button"
                className="tool"
                aria-label="Hide form field bar"
                onClick={() =>
                  setDismissedFormNavDocs((prev) => {
                    const next = new Set(prev);
                    next.add(liveDocId);
                    return next;
                  })
                }
              >
                ×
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
            aria-label="Teammates viewing this Plan Room sheet"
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
                placeholder="@10<45 · 12'-6&quot; · @x,y"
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
      {!anyModalOpen && hoverReply && (() => {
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
                aria-label="Close punch card"
                onClick={() => liveDocId && useSceneStore.getState().setSelection(liveDocId, [])}
              >
                ×
              </button>
            </div>
            {selectedPunch.subject && <div className="hint">{selectedPunch.subject}</div>}
            <div className="pnl-btnrow">
              <select
                className="pnl-inp"
                data-testid="punch-card-status"
                aria-label="Punch item status"
                value={pm.punchStatus ?? "open"}
                onChange={(e) => patchPunch({ punchStatus: e.target.value as PunchStatus })}
              >
                {PUNCH_STATUSES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
              <select
                className="pnl-inp"
                data-testid="punch-card-priority"
                aria-label="Punch item priority"
                value={pm.priority ?? "medium"}
                onChange={(e) => patchPunch({ priority: e.target.value as PunchPriority })}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <input
              className="pnl-inp"
              type="text"
              placeholder="Assignee"
              aria-label="Punch item assignee"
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
    </>
  );
}
