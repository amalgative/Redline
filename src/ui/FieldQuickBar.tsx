import { useEffect, useState } from "react";
import { AddMarkupCommand, ModifyMarkupsCommand } from "../engine/commands/markupCommands";
import { history } from "../engine/commands/history";
import { redoActive, undoActive } from "../engine/commands/undoRouting";
import { docRegistry } from "../engine/documents/registry";
import { FLAG_DEFAULT_COLOR } from "../engine/flags/flags";
import { newId, type FlagMarkup, type MarkupAudio, type MarkupPhoto, type MarkupVideo } from "../engine/scene/markup";
import {
  MAX_VOICE_NOTE_SECONDS,
  addAudioToMarkup,
  formatAudioDuration,
} from "../engine/scene/markupAudio";
import { addPhotoToMarkup } from "../engine/scene/markupPhotos";
import { addVideoToMarkup } from "../engine/scene/markupVideo";
import { saveOfflineFieldPack } from "../engine/pwa/offlineFieldPack";
import { currentAuthor } from "../state/authorStore";
import { useDocumentsStore } from "../state/documentsStore";
import { useLayoutStore } from "../state/layoutStore";
import { usePwaStore } from "../state/pwaStore";
import { sceneOf, useSceneStore } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";
import { hasTauri } from "../ipc/commands";
import { bus } from "../ipc/bus";
import { useT } from "./useT";
import { revealOnPage } from "../engine/viewport/revealOnPage";
import { nextFieldDockPosition } from "../engine/viewport/touchGestures";
import { retryHuddleSync, useHuddleStore } from "./huddleSession";
import { retryPlanroomSync, usePlanroomStore } from "./planroomSession";
import { CameraCaptureButton, VideoCaptureButton, useVoiceRecorder } from "./MediaCaptureControls";
import { VoicePunchDialog } from "./VoicePunchDialog";

const FIELD_TOOLS = [
  ["select", "Select"],
  ["pan", "Pan"],
  ["pen", "Pen"],
  ["note", "Note"],
  ["callout", "Callout"],
  ["flag", "Flag"],
] as const;

/**
 * Touch-friendly field-walk toolbar rendered at the bottom of the workspace when
 * Field Mode is enabled, with direct camera capture and voice-note recording.
 */
export function FieldQuickBar({
  onNotice,
  onError,
}: {
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const tr = useT();
  const activeTool = useSceneStore((s) => s.activeTool);
  const activeDoc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);
  const markupsCollapsed = useLayoutStore((s) => s.markupsCollapsed);
  const stylusOnlyDraw = useSettingsStore((s) => s.settings.behavior.stylusOnlyDraw);
  const pwaOffline = usePwaStore((s) => s.isOffline);
  const pwaCanInstall = usePwaStore((s) => s.canInstall);
  const pwaUpdateAvailable = usePwaStore((s) => s.updateAvailable);
  const planroomRooms = usePlanroomStore((s) => s.rooms);
  const huddleRooms = useHuddleStore((s) => s.rooms);
  const queuedTotal =
    Object.values(planroomRooms).reduce((n, r) => n + (r.queuedCount ?? 0), 0) +
    Object.values(huddleRooms).reduce((n, r) => n + (r.queuedCount ?? 0), 0);
  const [liveStatus, setLiveStatus] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const dockPos = useLayoutStore((s) => s.fieldDockPos);
  const [voicePunchOpen, setVoicePunchOpen] = useState(false);

  useEffect(() => {
    const onOnline = () => {
      if (queuedTotal <= 0) return;
      retryPlanroomSync();
      retryHuddleSync();
      const msg = `Back online — syncing ${queuedTotal} queued field edit${queuedTotal === 1 ? "" : "s"}.`;
      setLiveStatus(msg);
      onNotice(msg);
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [queuedTotal, onNotice]);

  const attachMediaToTarget = async (
    kind: "photo" | "voice" | "video",
    patchFn: <T extends { photos?: MarkupPhoto[]; audioNotes?: MarkupAudio[]; videos?: MarkupVideo[] }>(item: T) => T,
  ) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) {
      onError("Open a document first.");
      return;
    }
    const kindWord = kind === "photo" ? "Photo" : kind === "voice" ? "Voice note" : "Video clip";
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const selId = sc.selection.length === 1 ? sc.selection[0] : null;
    const selected = selId ? sc.markups.find((m) => m.id === selId) : undefined;
    if (selected) {
      history.execute(new ModifyMarkupsCommand(doc.id, [selected], [patchFn(selected)]));
      const msg = `${kindWord} attached to ${selected.subject || selected.type}.`;
      setLiveStatus(msg);
      onNotice(msg);
      return;
    }

    const sz = await docRegistry.get(doc.id)?.renderer.pageSize(doc.currentPage).catch(() => null);
    const x = (sz?.width ?? 612) * 0.5;
    const y = (sz?.height ?? 792) * 0.5;
    const defaults = useSceneStore.getState().activeFlagDefaults;
    const shortLabel = kind === "photo" ? "Photo" : kind === "voice" ? "Voice" : "Video";
    const baseFlag: FlagMarkup = {
      id: newId(),
      type: "flag",
      page: doc.currentPage,
      layerId: sc.activeLayerId,
      author: currentAuthor(),
      createdAt: Date.now(),
      subject: "Field Flag",
      strokeColor: defaults.color ?? FLAG_DEFAULT_COLOR,
      fillColor: defaults.color ?? FLAG_DEFAULT_COLOR,
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillOpacity: 1,
      lineStyle: "solid",
      x,
      y,
      width: 22,
      height: 14,
      label: defaults.label || `Field ${shortLabel}`,
    };
    const nextFlag = patchFn(baseFlag);
    history.execute(new AddMarkupCommand(doc.id, nextFlag));
    useSceneStore.getState().setSelection(doc.id, [nextFlag.id]);
    const msg = `Created field flag with ${kindWord.toLowerCase()} on p.${doc.currentPage + 1}.`;
    setLiveStatus(msg);
    onNotice(msg);
  };

  const voice = useVoiceRecorder((clip) => {
    void attachMediaToTarget("voice", (m) => addAudioToMarkup(m, clip));
  });

  const currentPage = activeDoc?.currentPage ?? 0;
  const pageCount = activeDoc?.pageCount ?? 0;

  const barClass = [
    "field-bar",
    collapsed ? "field-bar--collapsed" : "",
    dockPos === "left" ? "field-bar--left" : dockPos === "right" ? "field-bar--right" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <div
        className={barClass}
        role="toolbar"
        aria-label="Field quick actions"
        data-testid="field-quick-bar"
        data-dock={dockPos}
      >
        <button
          type="button"
          className="tool"
          data-testid="field-quickbar-toggle"
          aria-expanded={!collapsed}
          title={collapsed ? "Expand field toolbar" : "Collapse field toolbar"}
          onClick={() => setCollapsed((v) => !v)}
        >
          {collapsed ? tr("fieldbar.title") : tr("fieldbar.hide")}
        </button>
        <button
          type="button"
          className="tool"
          data-testid="field-bar-dock-btn"
          title={`Move field bar (currently ${dockPos})`}
          aria-label={`Dock position: ${dockPos}. Click to move.`}
          onClick={() => useLayoutStore.getState().setFieldDockPos(nextFieldDockPosition(dockPos))}
        >
          Dock: {dockPos}
        </button>
        {!collapsed && activeDoc && pageCount > 0 && (
          <>
            <span className="field-bar-sep" aria-hidden="true" />
            <span className="field-bar-page">
            <button
              type="button"
              className="tool"
              aria-label="Previous page"
              disabled={currentPage <= 0}
              onClick={() => useDocumentsStore.getState().setCurrentPage(activeDoc.id, Math.max(0, currentPage - 1))}
            >
              ‹
            </button>
            <span className="hint">
              {currentPage + 1}/{pageCount}
            </span>
            <button
              type="button"
              className="tool"
              aria-label="Next page"
              disabled={currentPage >= pageCount - 1}
              onClick={() =>
                useDocumentsStore.getState().setCurrentPage(activeDoc.id, Math.min(pageCount - 1, currentPage + 1))
              }
            >
              ›
            </button>
            </span>
          </>
        )}
        {!collapsed && (
          <>
            <span className="field-bar-sep" aria-hidden="true" />
            {FIELD_TOOLS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`tool${activeTool === id ? " sel" : ""}`}
                aria-pressed={activeTool === id}
                onClick={() => useSceneStore.getState().setActiveTool(id)}
              >
                {label}
              </button>
            ))}
            <span className="field-bar-sep" aria-hidden="true" />
            <CameraCaptureButton
              label="📷 Photo"
              title="Capture photo onto selected markup (or drop a field flag)"
              onCaptured={(ph) => void attachMediaToTarget("photo", (m) => addPhotoToMarkup(m, ph))}
              onError={(msg) => onError(msg)}
            />
            <button
              type="button"
              className={`tool${voice.recording ? " sel" : ""}`}
              aria-pressed={voice.recording}
              disabled={voice.busy}
              title={
                voice.recording
                  ? "Stop recording voice note"
                  : "Record voice note onto selected markup (or drop a field flag)"
              }
              onClick={() => {
                if (voice.recording) voice.stop();
                else void voice.start();
              }}
            >
              {voice.recording
                ? `■ ${formatAudioDuration(voice.elapsedSec)}/${formatAudioDuration(MAX_VOICE_NOTE_SECONDS)}`
                : voice.busy
                  ? "Saving…"
                  : "🎙 Voice"}
            </button>
            <button
              type="button"
              className="tool"
              data-testid="field-voice-punch-btn"
              disabled={!activeDoc}
              title="Dictate or type a punch item to drop a pin"
              onClick={() => setVoicePunchOpen(true)}
            >
              Voice Punch
            </button>
            <VideoCaptureButton
              label="🎥 Video"
              title="Capture or attach video clip onto selected markup (or drop a field flag)"
              onCaptured={(clip) => void attachMediaToTarget("video", (m) => addVideoToMarkup(m, clip))}
              onError={(msg) => onError(msg)}
            />
            <span className="field-bar-sep" aria-hidden="true" />
            <button type="button" className="tool" onClick={() => undoActive()}>
              Undo
            </button>
            <button type="button" className="tool" onClick={() => redoActive()}>
              Redo
            </button>
            <button
              type="button"
              className={`tool${stylusOnlyDraw ? " sel" : ""}`}
              aria-pressed={stylusOnlyDraw}
              title="Stylus-only drawing (finger pans)"
              onClick={() =>
                useSettingsStore
                  .getState()
                  .update((s) => ({ ...s, behavior: { ...s.behavior, stylusOnlyDraw: !s.behavior.stylusOnlyDraw } }))
              }
            >
              {stylusOnlyDraw ? "Stylus Lock: On" : "Stylus Lock"}
            </button>
            <button
              type="button"
              className="tool"
              data-testid="field-zoom-fit"
              disabled={!activeDoc}
              title="Fit active sheet in viewport"
              onClick={() => {
                if (!activeDoc) return;
                revealOnPage({
                  docId: activeDoc.id,
                  page: activeDoc.currentPage,
                  mode: "fitPage",
                });
              }}
            >
              Fit Page
            </button>
            <button
              type="button"
              className={`tool${!markupsCollapsed ? " sel" : ""}`}
              aria-pressed={!markupsCollapsed}
              title="Toggle Markups List bottom sheet"
              onClick={() => useLayoutStore.getState().setMarkupsCollapsed(!markupsCollapsed)}
            >
              Markups
            </button>
            <button
              type="button"
              className="tool"
              title="Open Pages sidebar panel"
              onClick={() => bus.emit("panel:open", { id: "pages" })}
            >
              Panels
            </button>
            <button
              type="button"
              className="tool"
              data-testid="field-save-offline-btn"
              disabled={!activeDoc}
              title="Pin the active drawing set to IndexedDB for offline field walk use"
              onClick={() => {
                void (async () => {
                  const d = useDocumentsStore.getState().getActive();
                  const rt = d ? docRegistry.get(d.id) : undefined;
                  if (!d || !rt) {
                    onError("Open a document first.");
                    return;
                  }
                  try {
                    const markups = sceneOf(useSceneStore.getState(), d.id).markups;
                    const punchCount = markups.filter((m) => !!m.punch).length;
                    const pack = await saveOfflineFieldPack({
                      id: d.path || d.id,
                      name: d.name,
                      pageCount: d.pageCount,
                      bytes: rt.pdfBytes,
                      markupsJson: JSON.stringify(markups),
                      punchCount,
                    });
                    const msg = `Pinned ${pack.name} (${pack.pageCount} pages${punchCount ? `, ${punchCount} punch` : ""}) for offline field use.`;
                    setLiveStatus(msg);
                    onNotice(msg);
                  } catch (e) {
                    onError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            >
              Save Offline
            </button>
          </>
        )}
        {voice.error && (
          <span style={{ color: "var(--danger)", fontSize: 11 }}>{voice.error}</span>
        )}
        {pwaOffline && <span className="field-badge-offline">Offline</span>}
        {queuedTotal > 0 && (
          <button
            type="button"
            className="tool"
            data-testid="field-sync-queue"
            onClick={() => {
              bus.emit("offlineQueue:open", undefined);
              onNotice(`Inspecting ${queuedTotal} queued change${queuedTotal === 1 ? "" : "s"}…`);
            }}
          >
            {`Sync (${queuedTotal})`}
          </button>
        )}
        {!hasTauri() && pwaCanInstall && (
          <button type="button" className="btn" onClick={() => void usePwaStore.getState().promptInstall()}>
            Install App
          </button>
        )}
        {!hasTauri() && pwaUpdateAvailable && (
          <button
            type="button"
            className="btn"
            data-testid="field-pwa-update"
            onClick={() => usePwaStore.getState().applyUpdate()}
          >
            Update Ready
          </button>
        )}
      </div>
      <span role="status" className="sr-only">
        {liveStatus}
      </span>
      <VoicePunchDialog
        open={voicePunchOpen}
        onCreated={(msg) => {
          setLiveStatus(msg);
          onNotice(msg);
        }}
        onError={onError}
        onClose={() => setVoicePunchOpen(false)}
      />
    </>
  );
}
