/**
 * Desktop-only native Rust Dynamic Fill bridge (`src-tauri/src/dynamic_fill.rs`).
 *
 * Zero-base64 raw binary IPC: thresholds `Gray` to a 1-byte/pixel ink mask
 * (`Uint8Array`) and runs gap dilation, flood fill, Moore tracing, Douglas-Peucker,
 * and bisector outset in Rust for sheets up to 32 MP. Falls back transparently
 * to pure-TS `dynamicFill` on web builds, oversized sheets, or IPC errors.
 */
import { invoke } from "@tauri-apps/api/core";
import { hasTauri } from "../../ipc/commands";
import type { Gray } from "../search/visualMatch";
import {
  DEFAULT_FILL_OPTIONS,
  dynamicFill,
  type FillOptions,
  type FillResult,
} from "./dynamicFill";
import {
  DEFAULT_AUTO_ROOM_OPTIONS,
  segmentFloorPlanRooms,
  type AutoRoomSegmentOptions,
  type SegmentedRoom,
} from "./autoRoomSegment";

const MAX_NATIVE_PIXELS = 32_000_000;

function grayToInkMask(data: Float32Array, threshold: number): Uint8Array {
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    bytes[i] = data[i]! < threshold ? 1 : 0;
  }
  return bytes;
}

/** Attempt native Rust Dynamic Fill; returns `null` when unavailable, oversized, or errored. */
export async function tryNativeDynamicFill(
  img: Gray,
  seed: { x: number; y: number },
  options: Partial<FillOptions> = {},
): Promise<FillResult | null> {
  if (!hasTauri() || img.width * img.height > MAX_NATIVE_PIXELS) return null;
  const inkThreshold = options.inkThreshold ?? DEFAULT_FILL_OPTIONS.inkThreshold;
  try {
    return await invoke<FillResult>(
      "measure_dynamic_fill",
      grayToInkMask(img.data, inkThreshold),
      {
        headers: {
          "x-opts": JSON.stringify({
            width: img.width,
            height: img.height,
            seedX: seed.x,
            seedY: seed.y,
            options: {
              gapClose: options.gapClose ?? null,
              // Preserve `undefined` → `null` so Rust applies `gapClose + INK_EDGE_PX`.
              outset: options.outset === undefined ? null : options.outset,
              simplify: options.simplify ?? null,
              maxFraction: options.maxFraction ?? null,
              minPixels: options.minPixels ?? null,
            },
          }),
        },
      },
    );
  } catch {
    return null;
  }
}

/** Run native Rust Dynamic Fill on desktop (≤32 MP) or fall back to pure-TS `dynamicFill`. */
export async function dynamicFillFast(
  img: Gray,
  seed: { x: number; y: number },
  options: Partial<FillOptions> = {},
): Promise<FillResult> {
  const native = await tryNativeDynamicFill(img, seed, options);
  return native ?? dynamicFill(img, seed, options);
}

/** Attempt native Rust multi-room floor-plan segmentation; returns `null` when unavailable. */
export async function tryNativeSegmentRooms(
  img: Gray,
  options: Partial<AutoRoomSegmentOptions> = {},
): Promise<SegmentedRoom[] | null> {
  if (!hasTauri() || img.width * img.height > MAX_NATIVE_PIXELS) return null;
  const inkThreshold = options.inkThreshold ?? DEFAULT_AUTO_ROOM_OPTIONS.inkThreshold;
  try {
    return await invoke<SegmentedRoom[]>(
      "measure_segment_rooms",
      grayToInkMask(img.data, inkThreshold),
      {
        headers: {
          "x-opts": JSON.stringify({
            width: img.width,
            height: img.height,
            options: {
              gapClose: options.gapClose ?? null,
              outset: options.outset === undefined ? null : options.outset,
              simplify: options.simplify ?? null,
              maxRoomFraction: options.maxRoomFraction ?? null,
              minRoomPixels: options.minRoomPixels ?? null,
              maxRooms: options.maxRooms ?? null,
              minSolidity: options.minSolidity ?? null,
            },
          }),
        },
      },
    );
  } catch {
    return null;
  }
}

/** Run native Rust room segmentation on desktop (≤32 MP) or fall back to pure-TS `segmentFloorPlanRooms`. */
export async function segmentRoomsFast(
  img: Gray,
  options: Partial<AutoRoomSegmentOptions> = {},
): Promise<SegmentedRoom[]> {
  const native = await tryNativeSegmentRooms(img, options);
  return native ?? segmentFloorPlanRooms(img, options);
}
