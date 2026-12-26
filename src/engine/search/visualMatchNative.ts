/**
 * Desktop-only native Rust visual template-matching bridge (`src-tauri/src/visual_match.rs`).
 *
 * Zero-base64 raw binary IPC: packs little-endian `f32` bytes for image +
 * template into one flat `Uint8Array` for sheets up to 32 MP. Always falls back
 * cleanly to JS/worker on web builds, oversized sheets, or IPC errors.
 */
import { invoke } from "@tauri-apps/api/core";
import { hasTauri } from "../../ipc/commands";
import type { Gray, Match, MatchOptions } from "./visualMatch";

const MAX_NATIVE_PIXELS = 32_000_000;

function packPair(image: Float32Array, template: Float32Array): Uint8Array {
  const imgBytes = new Uint8Array(image.buffer, image.byteOffset, image.byteLength);
  const tplBytes = new Uint8Array(template.buffer, template.byteOffset, template.byteLength);
  const out = new Uint8Array(imgBytes.length + tplBytes.length);
  out.set(imgBytes, 0);
  out.set(tplBytes, imgBytes.length);
  return out;
}

/** Attempt native Rust visual match; returns `null` when unavailable, oversized, or errored. */
export async function tryNativeMatchTemplate(
  image: Gray,
  template: Gray,
  opts: MatchOptions,
): Promise<Match[] | null> {
  if (!hasTauri()) return null;
  if (image.width * image.height > MAX_NATIVE_PIXELS) return null;
  if (template.width <= 0 || template.height <= 0 || image.width <= 0 || image.height <= 0) {
    return [];
  }
  try {
    return await invoke<Match[]>(
      "search_visual_match",
      packPair(image.data, template.data),
      {
        headers: {
          "x-opts": JSON.stringify({
            imgWidth: image.width,
            imgHeight: image.height,
            tplWidth: template.width,
            tplHeight: template.height,
            imgByteLen: image.data.byteLength,
            options: {
              sensitivity: opts.sensitivity,
              rotations: opts.rotations,
              coarse: opts.coarse ?? null,
              limit: opts.limit ?? null,
              maxCandidates: opts.maxCandidates ?? null,
            },
          }),
        },
      },
    );
  } catch {
    return null;
  }
}
