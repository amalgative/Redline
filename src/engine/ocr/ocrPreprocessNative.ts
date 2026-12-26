/**
 * Desktop-only native Rust OCR preprocessing bridge (`src-tauri/src/ocr_preprocess.rs`).
 *
 * Zero-base64 raw binary IPC: sends raw RGBA `Uint8Array` views and receives
 * raw `ArrayBuffer` replies for scans up to 32 MP. Falls back seamlessly to
 * Web Worker / pure-TS on web builds, oversized scans, or IPC errors.
 */
import { invoke } from "@tauri-apps/api/core";
import { hasTauri } from "../../ipc/commands";
import type { Bitmap } from "./deskew";
import type { DespeckleResult } from "./despeckle";

const MAX_NATIVE_PIXELS = 32_000_000;

function asRawBytes(data: Uint8ClampedArray): Uint8Array {
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export async function tryNativeDetectSkew(image: Bitmap): Promise<number | null> {
  if (!hasTauri() || image.width * image.height > MAX_NATIVE_PIXELS) return null;
  try {
    return await invoke<number>("ocr_detect_skew", asRawBytes(image.data), {
      headers: {
        "x-width": String(image.width),
        "x-height": String(image.height),
      },
    });
  } catch {
    return null;
  }
}

export async function tryNativeDeskew(image: Bitmap, angle: number): Promise<Bitmap | null> {
  if (!hasTauri() || image.width * image.height > MAX_NATIVE_PIXELS) return null;
  try {
    const buf = await invoke<ArrayBuffer>("ocr_deskew", asRawBytes(image.data), {
      headers: {
        "x-width": String(image.width),
        "x-height": String(image.height),
        "x-angle": String(angle),
      },
    });
    return { data: new Uint8ClampedArray(buf), width: image.width, height: image.height };
  } catch {
    return null;
  }
}

export async function tryNativeDespeckle(
  image: Bitmap,
  maxSize?: number,
  darkThreshold?: number,
): Promise<DespeckleResult | null> {
  if (!hasTauri() || image.width * image.height > MAX_NATIVE_PIXELS) return null;
  try {
    const headers: Record<string, string> = {
      "x-width": String(image.width),
      "x-height": String(image.height),
    };
    if (maxSize !== undefined) headers["x-max-size"] = String(maxSize);
    if (darkThreshold !== undefined) headers["x-dark-threshold"] = String(darkThreshold);
    const buf = await invoke<ArrayBuffer>("ocr_despeckle", asRawBytes(image.data), { headers });
    if (buf.byteLength < 8) return null;
    const hdr = new DataView(buf, 0, 8);
    const removed = hdr.getUint32(0, true);
    const pixelsErased = hdr.getUint32(4, true);
    const rgba = new Uint8ClampedArray(buf.slice(8));
    return {
      image: { data: rgba, width: image.width, height: image.height },
      removed,
      pixelsErased,
    };
  } catch {
    return null;
  }
}
