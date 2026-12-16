import { newId, type MarkupAudio } from "./markup";

export const MAX_VOICE_NOTE_SECONDS = 60;
export const MAX_VOICE_NOTE_BYTES = 2 * 1024 * 1024;

export interface AudioOwner {
  audioNotes?: MarkupAudio[];
}

export function addAudioToMarkup<T extends AudioOwner>(owner: T, clip: MarkupAudio): T {
  const prev = owner.audioNotes ?? [];
  return { ...owner, audioNotes: [...prev, clip] };
}

export function removeAudioFromMarkup<T extends AudioOwner>(owner: T, audioId: string): T {
  const prev = owner.audioNotes;
  if (!prev?.length) return owner;
  const next = prev.filter((a) => a.id !== audioId);
  if (next.length === 0) {
    const copy = { ...owner };
    delete copy.audioNotes;
    return copy;
  }
  return { ...owner, audioNotes: next };
}

export function updateAudioLabel<T extends AudioOwner>(owner: T, audioId: string, label: string): T {
  const prev = owner.audioNotes;
  if (!prev?.length) return owner;
  const trimmed = label.trim();
  const next = prev.map((a) => {
    if (a.id !== audioId) return a;
    if (!trimmed) {
      const copy = { ...a };
      delete copy.label;
      return copy;
    }
    return { ...a, label: trimmed };
  });
  return { ...owner, audioNotes: next };
}

export function formatAudioDuration(sec: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "audio/webm";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ];
  return candidates.find((c) => MediaRecorder.isTypeSupported(c)) ?? "";
}

export async function blobToDataUrl(blob: Blob, durationSec: number): Promise<MarkupAudio> {
  if (blob.size > MAX_VOICE_NOTE_BYTES) {
    throw new Error("Voice note exceeds 2 MB size limit.");
  }
  const src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read voice note audio."));
    };
    reader.onerror = () => reject(new Error("Could not read voice note audio."));
    reader.readAsDataURL(blob);
  });
  return {
    id: newId(),
    src,
    mimeType: blob.type || "audio/webm",
    durationSec: Math.max(0, Math.round(durationSec)),
    recordedAt: Date.now(),
  };
}
