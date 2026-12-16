import { newId, type MarkupVideo } from "./markup";

export const MAX_VIDEO_CLIP_SECONDS = 30;
export const MAX_VIDEO_CLIP_BYTES = 10 * 1024 * 1024;

export interface VideoOwner {
  videos?: MarkupVideo[];
}

export function addVideoToMarkup<T extends VideoOwner>(owner: T, clip: MarkupVideo): T {
  const prev = owner.videos ?? [];
  return { ...owner, videos: [...prev, clip] };
}

export function removeVideoFromMarkup<T extends VideoOwner>(owner: T, videoId: string): T {
  const prev = owner.videos;
  if (!prev?.length) return owner;
  const next = prev.filter((v) => v.id !== videoId);
  if (next.length === 0) {
    const copy = { ...owner };
    delete copy.videos;
    return copy;
  }
  return { ...owner, videos: next };
}

export function updateVideoLabel<T extends VideoOwner>(owner: T, videoId: string, label: string): T {
  const prev = owner.videos;
  if (!prev?.length) return owner;
  const trimmed = label.trim();
  const next = prev.map((v) => {
    if (v.id !== videoId) return v;
    if (!trimmed) {
      const copy = { ...v };
      delete copy.label;
      return copy;
    }
    return { ...v, label: trimmed };
  });
  return { ...owner, videos: next };
}

export function formatVideoDuration(sec: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export function pickSupportedVideoMime(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "video/webm";
  }
  const candidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
    "video/mp4",
  ];
  return candidates.find((c) => MediaRecorder.isTypeSupported(c)) ?? "";
}

async function extractVideoPoster(
  src: string,
  fallbackDurationSec: number,
): Promise<{ durationSec: number; width?: number; height?: number; posterSrc?: string }> {
  if (typeof document === "undefined") {
    return { durationSec: Math.max(0, Math.round(fallbackDurationSec)) };
  }
  return await new Promise((resolve) => {
    const vid = document.createElement("video");
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "metadata";
    let settled = false;
    const done = (out: { durationSec: number; width?: number; height?: number; posterSrc?: string }) => {
      if (settled) return;
      settled = true;
      vid.removeAttribute("src");
      vid.load();
      resolve(out);
    };
    const timer = window.setTimeout(
      () => done({ durationSec: Math.max(0, Math.round(fallbackDurationSec)) }),
      2000,
    );
    vid.onloadeddata = () => {
      window.clearTimeout(timer);
      const durationSec = Number.isFinite(vid.duration) && vid.duration > 0
        ? Math.round(vid.duration)
        : Math.max(0, Math.round(fallbackDurationSec));
      const width = vid.videoWidth || undefined;
      const height = vid.videoHeight || undefined;
      let posterSrc: string | undefined;
      if (width && height) {
        try {
          const maxSide = 320;
          const scale = Math.min(1, maxSide / Math.max(width, height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
            posterSrc = canvas.toDataURL("image/jpeg", 0.75);
          }
        } catch {
          posterSrc = undefined;
        }
      }
      done({ durationSec, width, height, posterSrc });
    };
    vid.onerror = () => {
      window.clearTimeout(timer);
      done({ durationSec: Math.max(0, Math.round(fallbackDurationSec)) });
    };
    vid.src = src;
  });
}

export async function videoBlobToDataUrl(blob: Blob, durationSec: number): Promise<MarkupVideo> {
  if (blob.size > MAX_VIDEO_CLIP_BYTES) {
    throw new Error("Video clip exceeds 10 MB size limit.");
  }
  const src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read video clip."));
    };
    reader.onerror = () => reject(new Error("Could not read video clip."));
    reader.readAsDataURL(blob);
  });
  const meta = await extractVideoPoster(src, durationSec);
  return {
    id: newId(),
    src,
    mimeType: blob.type || "video/webm",
    durationSec: meta.durationSec,
    recordedAt: Date.now(),
    ...(meta.width ? { width: meta.width } : {}),
    ...(meta.height ? { height: meta.height } : {}),
    ...(meta.posterSrc ? { posterSrc: meta.posterSrc } : {}),
  };
}
