/**
 * Desktop-only native Rust sheet-compare bridge (`src-tauri/src/compare.rs`).
 *
 * Zero-base64 raw binary IPC: packs thresholded ink masks A + B into one flat
 * `Uint8Array` and sends metadata via headers. Handles sheets up to 32 MP on
 * desktop; giant >32 MP sheets stay on the zero-copy transferable Web Worker.
 * Always falls back cleanly to JS/worker on web or error.
 */
import { invoke } from "@tauri-apps/api/core";
import { hasTauri } from "../../ipc/commands";
import type { Gray } from "../search/visualMatch";
import { DEFAULT_DIFF_OPTIONS, type DiffOptions, type DiffResult } from "./pixelDiff";

const MAX_NATIVE_PIXELS = 32_000_000;

function packInkMasks(a: Float32Array, b: Float32Array, threshold: number): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  for (let i = 0; i < a.length; i++) {
    out[i] = a[i]! < threshold ? 0 : 255;
  }
  const off = a.length;
  for (let i = 0; i < b.length; i++) {
    out[off + i] = b[i]! < threshold ? 0 : 255;
  }
  return out;
}

/** Attempt native Rust diff; returns `null` when unavailable, oversized, or errored. */
export async function tryNativeDiffRasters(
  a: Gray,
  b: Gray,
  opts: Partial<DiffOptions>,
): Promise<DiffResult | null> {
  if (!hasTauri()) return null;
  if (a.width * a.height > MAX_NATIVE_PIXELS || b.width * b.height > MAX_NATIVE_PIXELS) {
    return null;
  }
  const merged = { ...DEFAULT_DIFF_OPTIONS, ...opts };
  try {
    return await invoke<DiffResult>(
      "compare_diff_rasters",
      packInkMasks(a.data, b.data, merged.inkThreshold),
      {
        headers: {
          "x-opts": JSON.stringify({
            aWidth: a.width,
            aHeight: a.height,
            bWidth: b.width,
            bHeight: b.height,
            aLen: a.data.length,
            options: {
              inkThreshold: 128,
              tolerance: merged.tolerance,
              cell: merged.cell,
              gap: merged.gap,
              minPixels: merged.minPixels,
              maxShift: merged.maxShift,
              align: merged.align ?? null,
              maxRegions: merged.maxRegions,
            },
          }),
        },
      },
    );
  } catch {
    return null;
  }
}
