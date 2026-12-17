import { useState } from "react";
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
import { currentAuthor } from "../state/authorStore";
import { useDocumentsStore } from "../state/documentsStore";
import { usePwaStore } from "../state/pwaStore";
import { sceneOf, useSceneStore } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";
import { hasTauri } from "../ipc/commands";
import { retryHuddleSync, useHuddleStore } from "./huddleSession";
import { retryPlanroomSync, usePlanroomStore } from "./planroomSession";
import { CameraCaptureButton, VideoCaptureButton, useVoiceRecorder } from "./MediaCaptureControls";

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
  const activeTool = useSceneStore((s) => s.activeTool);
  const stylusOnlyDraw = useSettingsStore((s) => s.settings.behavior.stylusOnlyDraw);
  const pwaOffline = usePwaStore((s) => s.isOffline);
  const pwaCanInstall = usePwaStore((s) => s.canInstall);
  const planroomRooms = usePlanroomStore((s) => s.rooms);
  const huddleRooms = useHuddleStore((s) => s.rooms);
  const queuedTotal =
    Object.values(planroomRooms).reduce((n, r) => n + (r.queuedCount ?? 0), 0) +
    Object.values(huddleRooms).reduce((n, r) => n + (r.queuedCount ?? 0), 0);
  const [liveStatus, setLiveStatus] = useState("");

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

  return (
    <>
      <div className="field-bar" role="toolbar" aria-label="Field quick actions" data-testid="field-quick-bar">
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
        <VideoCaptureButton
          label="🎥 Video"
          title="Capture or attach video clip onto selected markup (or drop a field flag)"
          onCaptured={(clip) => void attachMediaToTarget("video", (m) => addVideoToMarkup(m, clip))}
          onError={(msg) => onError(msg)}
        />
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
              retryPlanroomSync();
              retryHuddleSync();
              onNotice(`Retrying sync for ${queuedTotal} queued change${queuedTotal === 1 ? "" : "s"}…`);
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
      </div>
      <span role="status" className="sr-only">
        {liveStatus}
      </span>
    </>
  );
}
