import { useEffect, useRef, useState } from "react";
import type { MarkupAudio, MarkupPhoto, MarkupVideo } from "../engine/scene/markup";
import {
  MAX_VOICE_NOTE_SECONDS,
  blobToDataUrl,
  formatAudioDuration,
  pickSupportedAudioMime,
} from "../engine/scene/markupAudio";
import {
  MAX_VIDEO_CLIP_SECONDS,
  formatVideoDuration,
  pickSupportedVideoMime,
  videoBlobToDataUrl,
} from "../engine/scene/markupVideo";
import { compressPhotoBlob } from "../engine/scene/markupPhotos";
import { useT } from "./useT";

/**
 * One-tap camera capture input (`capture="environment"`) that falls back cleanly
 * to standard file selection on desktops without mobile cameras.
 */
export function CameraCaptureButton({
  label,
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
  const t = useT();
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
        {busy ? t("media.saving") : (label ?? t("media.capturePhoto"))}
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
  const t = useT();
  const { recording, busy, elapsedSec, error, clearError, start, stop, cancel } = useVoiceRecorder(onAdd);
  const clips = audioNotes ?? [];

  return (
    <section className="pnl-section">
      <div className="pnl-subhead">
        <span>{t("media.voiceNotes")}</span>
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
            {busy ? t("media.saving") : t("media.recordVoice")}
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
              {t("media.stop")} ({formatAudioDuration(elapsedSec)} / {formatAudioDuration(MAX_VOICE_NOTE_SECONDS)})
            </button>
            <button type="button" className="tool" onClick={cancel}>
              {t("media.cancel")}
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
        <div className="pnl-media-stack">
          {clips.map((clip) => (
            <div key={clip.id} className="pnl-media-card">
              <div className="pnl-media-head">
                <input
                  type="text"
                  className="pnl-photo-cap"
                  defaultValue={clip.label ?? ""}
                  placeholder={`Voice note (${formatAudioDuration(clip.durationSec)})`}
                  aria-label="Voice note label"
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

/** One-tap camera video capture (`capture="environment"`) or local video file attach. */
export function VideoCaptureButton({
  label,
  className = "tool",
  disabled,
  title = "Capture or attach a field video clip (max 10 MB)",
  onCaptured,
  onError,
}: {
  label?: string;
  className?: string;
  disabled?: boolean;
  title?: string;
  onCaptured: (clip: MarkupVideo) => void;
  onError?: (msg: string) => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="video/*"
        capture="environment"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          void videoBlobToDataUrl(file, 0)
            .then((clip) => onCaptured(clip))
            .catch((err) => onError?.(err instanceof Error ? err.message : "Could not attach video clip."))
            .finally(() => setBusy(false));
        }}
      />
      <button
        type="button"
        className={className}
        disabled={disabled || busy}
        title={title}
        onClick={() => inputRef.current?.click()}
      >
        {busy ? t("media.encoding") : (label ?? t("media.captureVideo"))}
      </button>
    </>
  );
}

/** Shared hook wrapping `MediaRecorder` video recording lifecycle with auto-stop and cleanup. */
export function useVideoRecorder(onRecorded: (clip: MarkupVideo) => void) {
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);

  const cleanupMedia = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const tr of streamRef.current.getTracks()) tr.stop();
      streamRef.current = null;
    }
    recRef.current = null;
  };

  useEffect(() => () => cleanupMedia(), []);

  const stop = () => {
    if (recRef.current && recRef.current.state === "recording") recRef.current.stop();
  };

  const start = async () => {
    if (recording || busy) return;
    setError(null);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError("Camera video recording is unavailable in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      streamRef.current = stream;
      const mimeType = pickSupportedVideoMime();
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recRef.current = rec;
      chunksRef.current = [];
      startedAtRef.current = Date.now();
      setElapsedSec(0);
      setRecording(true);

      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onerror = () => {
        cleanupMedia();
        setRecording(false);
        setError("Video recording failed.");
      };
      rec.onstop = () => {
        const dur = Math.max(1, (Date.now() - startedAtRef.current) / 1000);
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || mimeType || "video/webm" });
        chunksRef.current = [];
        cleanupMedia();
        setRecording(false);
        setElapsedSec(0);
        if (blob.size === 0) return;
        setBusy(true);
        void videoBlobToDataUrl(blob, dur)
          .then((clip) => onRecorded(clip))
          .catch((err) => setError(err instanceof Error ? err.message : "Could not save video clip."))
          .finally(() => setBusy(false));
      };

      rec.start();
      timerRef.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setElapsedSec(sec);
        if (sec >= MAX_VIDEO_CLIP_SECONDS) stop();
      }, 250);
    } catch (e) {
      cleanupMedia();
      setRecording(false);
      setError(e instanceof Error ? e.message : "Camera/microphone permission denied.");
    }
  };

  const cancel = () => {
    chunksRef.current = [];
    if (recRef.current?.state === "recording") recRef.current.stop();
    else {
      cleanupMedia();
      setRecording(false);
      setElapsedSec(0);
    }
  };

  return { recording, busy, elapsedSec, error, clearError: () => setError(null), start, stop, cancel };
}

/** Field video clip attachments section with camera record/upload, poster preview, and playback. */
export function VideoClipsSection({
  videos,
  onAdd,
  onRemove,
  onRename,
  disabled,
}: {
  videos: readonly MarkupVideo[] | undefined;
  onAdd: (clip: MarkupVideo) => void;
  onRemove: (videoId: string) => void;
  onRename: (videoId: string, label: string) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const { recording, busy, elapsedSec, error, clearError, start, stop, cancel } = useVideoRecorder(onAdd);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const clips = videos ?? [];

  return (
    <section className="pnl-section">
      <div className="pnl-subhead">
        <span>{t("media.videoClips")}</span>
        {clips.length > 0 && <span className="pnl-count">{clips.length}</span>}
      </div>
      <div className="pnl-actions">
        <VideoCaptureButton
          label={t("media.attachVideo")}
          disabled={disabled || recording || busy}
          onCaptured={(clip) => {
            setUploadErr(null);
            onAdd(clip);
          }}
          onError={(msg) => setUploadErr(msg)}
        />
        {!recording ? (
          <button
            type="button"
            className="tool"
            disabled={disabled || busy}
            aria-pressed={false}
            onClick={() => void start()}
            title={`Record live video clip (max ${MAX_VIDEO_CLIP_SECONDS}s)`}
          >
            {busy ? t("media.saving") : t("media.recordVideo")}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="tool sel"
              aria-pressed={true}
              onClick={stop}
              title="Stop and attach video clip"
            >
              {t("media.stop")} ({formatVideoDuration(elapsedSec)} / {formatVideoDuration(MAX_VIDEO_CLIP_SECONDS)})
            </button>
            <button type="button" className="tool" onClick={cancel}>
              {t("media.cancel")}
            </button>
          </>
        )}
      </div>
      {(error || uploadErr) && (
        <p
          className="pnl-note err"
          onClick={() => {
            clearError();
            setUploadErr(null);
          }}
        >
          {error ?? uploadErr}
        </p>
      )}
      {clips.length > 0 && (
        <div className="pnl-media-stack">
          {clips.map((clip) => (
            <div key={clip.id} className="pnl-media-card">
              <div className="pnl-media-head">
                <input
                  type="text"
                  className="pnl-photo-cap"
                  defaultValue={clip.label ?? ""}
                  placeholder={`Video clip (${formatVideoDuration(clip.durationSec)})`}
                  aria-label="Video clip label"
                  onBlur={(e) => {
                    if (e.target.value.trim() !== (clip.label ?? "")) {
                      onRename(clip.id, e.target.value);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                />
                <span className="pnl-unit">{formatVideoDuration(clip.durationSec)}</span>
                <button
                  type="button"
                  className="tool danger"
                  aria-label="Remove video clip"
                  title="Remove video clip"
                  onClick={() => onRemove(clip.id)}
                >
                  ×
                </button>
              </div>
              <video
                className="pnl-video-player"
                controls
                preload="metadata"
                poster={clip.posterSrc}
                src={clip.src}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
