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

/**
 * Attempt native Rust batch multi-template visual match on one page raster.
 * Shares the coarse pyramid and runs templates in parallel across Rust threads.
 */
export async function tryNativeMatchTemplatesBatch(
  image: Gray,
  templates: readonly Gray[],
  opts: MatchOptions,
): Promise<Match[][] | null> {
  if (!hasTauri()) return null;
  if (templates.length === 0) return [];
  if (image.width * image.height > MAX_NATIVE_PIXELS) return null;
  if (image.width <= 0 || image.height <= 0) return templates.map(() => []);
  try {
    const imgBytes = new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength);
    let totalBytes = imgBytes.length;
    const tplSpecs: { width: number; height: number; byteLen: number }[] = [];
    for (const t of templates) {
      totalBytes += t.data.byteLength;
      tplSpecs.push({ width: t.width, height: t.height, byteLen: t.data.byteLength });
    }
    const payload = new Uint8Array(totalBytes);
    payload.set(imgBytes, 0);
    let offset = imgBytes.length;
    for (const t of templates) {
      const tb = new Uint8Array(t.data.buffer, t.data.byteOffset, t.data.byteLength);
      payload.set(tb, offset);
      offset += tb.length;
    }
    return await invoke<Match[][]>("search_visual_match_batch", payload, {
      headers: {
        "x-opts": JSON.stringify({
          imgWidth: image.width,
          imgHeight: image.height,
          imgByteLen: imgBytes.length,
          templates: tplSpecs,
          options: {
            sensitivity: opts.sensitivity,
            rotations: opts.rotations,
            coarse: opts.coarse ?? null,
            limit: opts.limit ?? null,
            maxCandidates: opts.maxCandidates ?? null,
          },
        }),
      },
    });
  } catch {
    return null;
  }
}
