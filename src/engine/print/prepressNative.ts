/**
 * Hybrid desktop-Rust / web-JS prepress compute bridge (zero-base64 raw binary IPC).
 *
 * On Tauri desktop builds, heavy RGBA loops execute in `src-tauri/src/prepress.rs`
 * off the JS thread via raw `Uint8Array` / `ArrayBuffer` transport. On web builds
 * (`redline.amalgative.com`) or if the native invoke fails, calls fall back
 * transparently to `inkCoverage.ts`.
 */
import { invoke } from "@tauri-apps/api/core";
import { hasTauri } from "../../ipc/commands";
import {
  analyzeInkCoverage,
  analyzeTrapAndKnockoutRisks,
  renderPlatePreviewRgba,
  renderTacHeatmapOverlayRgba,
  type InkCoverageReport,
  type PlateVisibility,
  type TrapRiskReport,
} from "./inkCoverage";

function asRawBytes(rgba: Uint8ClampedArray): Uint8Array {
  return new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
}

export async function analyzeInkCoverageFast(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  limitPct = 300,
  maxSamples = 16000,
): Promise<InkCoverageReport> {
  if (hasTauri()) {
    try {
      return await invoke<InkCoverageReport>("prepress_analyze_ink", asRawBytes(rgba), {
        headers: {
          "x-width": String(width),
          "x-height": String(height),
          "x-limit-pct": String(limitPct),
          "x-max-samples": String(maxSamples),
        },
      });
    } catch {
      // Seamless fallback to identical pure-TS engine.
    }
  }
  return analyzeInkCoverage(rgba, width, height, limitPct, maxSamples);
}

export async function analyzeTrapRisksFast(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  thresholdPct = 85,
): Promise<TrapRiskReport> {
  if (hasTauri()) {
    try {
      return await invoke<TrapRiskReport>("prepress_analyze_trap", asRawBytes(rgba), {
        headers: {
          "x-width": String(width),
          "x-height": String(height),
          "x-threshold-pct": String(thresholdPct),
        },
      });
    } catch {
      // Seamless fallback to identical pure-TS engine.
    }
  }
  return analyzeTrapAndKnockoutRisks(rgba, width, height, thresholdPct);
}

export async function renderPlatePreviewFast(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  opts: { plates: PlateVisibility; overprint?: boolean; highlightTacLimit?: number | null },
): Promise<Uint8ClampedArray> {
  if (hasTauri()) {
    try {
      const buf = await invoke<ArrayBuffer>("prepress_render_plates", asRawBytes(rgba), {
        headers: {
          "x-opts": JSON.stringify({
            width,
            height,
            plates: opts.plates,
            overprint: !!opts.overprint,
            highlightTacLimit: opts.highlightTacLimit ?? null,
          }),
        },
      });
      return new Uint8ClampedArray(buf);
    } catch {
      // Seamless fallback to identical pure-TS engine.
    }
  }
  return renderPlatePreviewRgba(rgba, width, height, opts);
}

export async function renderTacHeatmapFast(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  limitPct: number,
): Promise<Uint8ClampedArray> {
  if (hasTauri()) {
    try {
      const buf = await invoke<ArrayBuffer>("prepress_render_tac_heatmap", asRawBytes(rgba), {
        headers: {
          "x-width": String(width),
          "x-height": String(height),
          "x-limit-pct": String(limitPct),
        },
      });
      return new Uint8ClampedArray(buf);
    } catch {
      // Seamless fallback to identical pure-TS engine.
    }
  }
  return renderTacHeatmapOverlayRgba(rgba, width, height, limitPct);
}
