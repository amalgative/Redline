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
import { useLayoutStore } from "../../state/layoutStore";
import { useSceneStore } from "../../state/sceneStore";
import { useSettingsStore } from "../../state/settingsStore";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { FormFieldEditor, type ActiveFormEditor } from "./FormFieldEditor";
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
  const insertInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [keepAspect, setKeepAspect] = useState(true);

  const liveDocId = docIdRef.current;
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
      {hoverReply && (() => {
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
      {selectedPunch && selectedPunch.punch && (() => {
        const b = markupBounds(selectedPunch);
        const sz = liveDocId ? docRegistry.get(liveDocId)?.pageSizes.get(selectedPunch.page) : undefined;
        const screenPt = pdfToScreen(vpRef.current, sz?.height ?? 792, b.maxX, b.maxY);
        const left = Math.max(12, Math.round(screenPt.x) + 14);
        const top = Math.max(12, Math.round(screenPt.y) - 12);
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
