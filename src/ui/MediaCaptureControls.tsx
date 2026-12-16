import { useEffect, useRef, useState } from "react";
import type { MarkupAudio, MarkupPhoto } from "../engine/scene/markup";
import {
  MAX_VOICE_NOTE_SECONDS,
  blobToDataUrl,
  formatAudioDuration,
  pickSupportedAudioMime,
} from "../engine/scene/markupAudio";
import { compressPhotoBlob } from "../engine/scene/markupPhotos";

/**
 * One-tap camera capture input (`capture="environment"`) that falls back cleanly
 * to standard file selection on desktops without mobile cameras.
 */
export function CameraCaptureButton({
  label = "📷 Capture Photo",
  className = "tool",
  disabled,
  title = "Take a site photo with device camera",
  onCaptured,
  onError,
}: {
  label?: string;
  className?: string;
  disabled?: boolean;
  title?: string;
  onCaptured: (photo: MarkupPhoto) => void;
  onError?: (msg: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: "none" }}
        onChange={async (e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          if (!files.length) return;
          setBusy(true);
          try {
            for (const f of files) {
              const photo = await compressPhotoBlob(f);
              onCaptured(photo);
            }
          } catch (err) {
            onError?.(err instanceof Error ? err.message : "Could not capture photo.");
          } finally {
            setBusy(false);
          }
        }}
      />
      <button
        type="button"
        className={className}
        disabled={disabled || busy}
        title={title}
        onClick={() => inputRef.current?.click()}
      >
        {busy ? "Saving…" : label}
      </button>
    </>
  );
}

/**
 * Self-contained voice-note recorder hook helper so Field Quick Bar, FlagsPanel,
 * and VoiceNotesSection share identical MediaRecorder lifecycle & 60s limit.
 */
export function useVoiceRecorder(onRecorded: (clip: MarkupAudio) => void) {
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const recRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const cancelledRef = useRef<boolean>(false);

  const cleanupMedia = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    recRef.current = null;
  };

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => {
      const sec = Math.floor((Date.now() - startedAtRef.current) / 1000);
      setElapsedSec(sec);
      if (sec >= MAX_VOICE_NOTE_SECONDS && recRef.current?.state === "recording") {
        recRef.current.stop();
      }
    }, 250);
    return () => clearInterval(t);
  }, [recording]);

  useEffect(() => () => cleanupMedia(), []);

  const start = async () => {
    setError(null);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError("Audio recording is unavailable in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickSupportedAudioMime();
      const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      streamRef.current = stream;
      recRef.current = mr;
      chunksRef.current = [];
      cancelledRef.current = false;
      startedAtRef.current = Date.now();
      setElapsedSec(0);

      mr.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      mr.onstop = async () => {
        const wasCancelled = cancelledRef.current;
        const duration = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
        const blobType = mr.mimeType || mime || "audio/webm";
        const parts = [...chunksRef.current];
        cleanupMedia();
        setRecording(false);
        setElapsedSec(0);
        if (wasCancelled || parts.length === 0) return;
        setBusy(true);
        try {
          const clip = await blobToDataUrl(new Blob(parts, { type: blobType }), duration);
          onRecorded(clip);
        } catch (err) {
          setError(err instanceof Error ? err.message : "Failed to save voice note.");
        } finally {
          setBusy(false);
        }
      };

      mr.start(250);
      setRecording(true);
    } catch (err) {
      cleanupMedia();
      setError(err instanceof Error ? err.message : "Microphone access was denied.");
    }
  };

  const stop = () => {
    if (recRef.current?.state === "recording") recRef.current.stop();
  };

  const cancel = () => {
    cancelledRef.current = true;
    if (recRef.current?.state === "recording") recRef.current.stop();
    else {
      cleanupMedia();
      setRecording(false);
      setElapsedSec(0);
    }
  };

  return { recording, busy, elapsedSec, error, clearError: () => setError(null), start, stop, cancel };
}

/** Voice-note attachments section with record/stop, duration timer, inline playback, and remove. */
export function VoiceNotesSection({
  audioNotes,
  onAdd,
  onRemove,
  onRename,
  disabled,
}: {
  audioNotes: readonly MarkupAudio[] | undefined;
  onAdd: (clip: MarkupAudio) => void;
  onRemove: (audioId: string) => void;
  onRename: (audioId: string, label: string) => void;
  disabled?: boolean;
}) {
  const { recording, busy, elapsedSec, error, clearError, start, stop, cancel } = useVoiceRecorder(onAdd);
  const clips = audioNotes ?? [];

  return (
    <section className="pnl-section">
      <div className="pnl-subhead">
        <span>Voice Notes</span>
        {clips.length > 0 && <span className="pnl-count">{clips.length}</span>}
      </div>
      <div className="pnl-actions">
        {!recording ? (
          <button
            type="button"
            className="tool"
            disabled={disabled || busy}
            aria-pressed={false}
            onClick={() => void start()}
            title="Record a voice note (max 60s)"
          >
            {busy ? "Saving…" : "🎙 Record Voice Note"}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="tool sel"
              aria-pressed={true}
              onClick={stop}
              title="Stop and attach voice note"
            >
              ■ Stop ({formatAudioDuration(elapsedSec)} / {formatAudioDuration(MAX_VOICE_NOTE_SECONDS)})
            </button>
            <button type="button" className="tool" onClick={cancel}>
              Cancel
            </button>
          </>
        )}
      </div>
      {error && (
        <p className="pnl-note err" onClick={clearError}>
          {error}
        </p>
      )}
      {clips.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
          {clips.map((clip) => (
            <div
              key={clip.id}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                padding: 6,
                border: "1px solid var(--border)",
                borderRadius: 4,
                background: "var(--bg-elev)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <input
                  type="text"
                  className="pnl-photo-cap"
                  defaultValue={clip.label ?? ""}
                  placeholder={`Voice note (${formatAudioDuration(clip.durationSec)})`}
                  aria-label="Voice note label"
                  style={{ flex: 1 }}
                  onBlur={(e) => {
                    if (e.target.value.trim() !== (clip.label ?? "")) {
                      onRename(clip.id, e.target.value);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                />
                <span className="pnl-unit">{formatAudioDuration(clip.durationSec)}</span>
                <button
                  type="button"
                  className="tool danger"
                  aria-label="Remove voice note"
                  title="Remove voice note"
                  onClick={() => onRemove(clip.id)}
                >
                  ×
                </button>
              </div>
              <audio controls preload="metadata" src={clip.src} style={{ width: "100%", height: 28 }} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
