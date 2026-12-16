import { getCurrentWindow } from "@tauri-apps/api/window";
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
  return isPopoutWindowLabel(getCurrentWindow().label);
}
