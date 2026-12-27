import { hasTauri } from "../../ipc/commands";

export interface PopoutMeta {
  name: string;
  path: string | null;
  amedPath: string | null;
  currentPage: number;
  markupsRaw: string | null;
}

export interface PopoutTransfer {
  meta: PopoutMeta;
  pdfBase64: string;
}

export interface PopoutWindowInfo {
  label: string;
  title: string;
}

export interface PopoutBounds {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

const POPOUT_BOUNDS_KEY = "amalgative-popout-bounds-v1";

/** Load remembered multi-monitor pop-out window bounds from localStorage. */
export function loadPopoutBounds(): PopoutBounds | null {
  try {
    const raw = localStorage.getItem(POPOUT_BOUNDS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Record<string, unknown>;
    const width = typeof p.width === "number" && Number.isFinite(p.width) ? Math.max(640, p.width) : undefined;
    const height = typeof p.height === "number" && Number.isFinite(p.height) ? Math.max(480, p.height) : undefined;
    const x = typeof p.x === "number" && Number.isFinite(p.x) ? p.x : undefined;
    const y = typeof p.y === "number" && Number.isFinite(p.y) ? p.y : undefined;
    if (width === undefined && height === undefined && x === undefined && y === undefined) return null;
    return { x, y, width, height };
  } catch {
    return null;
  }
}

/** Persist pop-out window bounds for future detached document windows. */
export function savePopoutBounds(bounds: PopoutBounds): void {
  try {
    localStorage.setItem(POPOUT_BOUNDS_KEY, JSON.stringify(bounds));
  } catch {
    // ignore quota errors
  }
}

export function isPopoutWindowLabel(label: string | null | undefined): boolean {
  return typeof label === "string" && label.startsWith("popout-") && label.length > 7;
}

export function popoutWindowTitle(docName: string | null | undefined): string {
  const trimmed = docName?.trim();
  return trimmed ? `${trimmed} — Amalgative Redline` : "Amalgative Redline";
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** True when running inside a Tauri desktop detached pop-out window (`popout-*`). */
export function isPopoutWindow(): boolean {
  if (!hasTauri()) return false;
  const internals = (
    window as unknown as {
      __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } };
    }
  ).__TAURI_INTERNALS__;
  return isPopoutWindowLabel(internals?.metadata?.currentWindow?.label);
}
