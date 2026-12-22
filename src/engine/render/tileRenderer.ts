export type RenderBackendKind = "webgpu" | "offscreen-2d" | "canvas-2d";

export interface RenderCapabilities {
  offscreenCanvas: boolean;
  webgl2: boolean;
  webgpu: boolean;
  recommended: RenderBackendKind;
  summary: string;
}

export interface TileRect {
  col: number;
  row: number;
  x: number;
  y: number;
  w: number;
  h: number;
  key: string;
}

/** Probe browser rendering capabilities safely (never throws in Node or restricted webviews). */
export function detectRenderCapabilities(): RenderCapabilities {
  const g = globalThis as unknown as {
    OffscreenCanvas?: unknown;
    WebGL2RenderingContext?: unknown;
    navigator?: { gpu?: unknown };
  };
  const offscreenCanvas = typeof g.OffscreenCanvas === "function";
  const webgl2 = typeof g.WebGL2RenderingContext === "function";
  const webgpu = Boolean(g.navigator && typeof g.navigator === "object" && g.navigator.gpu);

  const recommended: RenderBackendKind = offscreenCanvas ? "offscreen-2d" : "canvas-2d";
  const summary = webgpu
    ? "OffscreenCanvas 2D active (WebGPU adapter API detected for future vector compositor)"
    : offscreenCanvas
      ? "OffscreenCanvas 2D active (hardware-accelerated raster fallback)"
      : "Standard HTML Canvas 2D (compatible fallback)";

  return { offscreenCanvas, webgl2, webgpu, recommended, summary };
}

/**
 * Partition the visible region of a sheet into bounded tiles sorted center-first
 * so focal drawing details sharpen before perimeter tiles during deep zoom.
 */
export function planVisibleTiles(opts: {
  pageWidth: number;
  pageHeight: number;
  visibleRect: { x: number; y: number; w: number; h: number };
  tileSizePt?: number;
  maxTiles?: number;
}): TileRect[] {
  const tileSize = Math.max(64, opts.tileSizePt ?? 512);
  const maxTiles = Math.max(1, Math.floor(opts.maxTiles ?? 64));
  const pageW = Math.max(0, opts.pageWidth);
  const pageH = Math.max(0, opts.pageHeight);
  if (pageW === 0 || pageH === 0) return [];

  const vx0 = Math.max(0, opts.visibleRect.x);
  const vy0 = Math.max(0, opts.visibleRect.y);
  const vx1 = Math.min(pageW, opts.visibleRect.x + Math.max(0, opts.visibleRect.w));
  const vy1 = Math.min(pageH, opts.visibleRect.y + Math.max(0, opts.visibleRect.h));
  if (vx1 <= vx0 || vy1 <= vy0) return [];

  const minCol = Math.floor(vx0 / tileSize);
  const maxCol = Math.floor((vx1 - 0.001) / tileSize);
  const minRow = Math.floor(vy0 / tileSize);
  const maxRow = Math.floor((vy1 - 0.001) / tileSize);
  const centerX = (vx0 + vx1) / 2;
  const centerY = (vy0 + vy1) / 2;

  const tiles: (TileRect & { distSq: number })[] = [];
  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      const x = col * tileSize;
      const y = row * tileSize;
      const w = Math.min(tileSize, pageW - x);
      const h = Math.min(tileSize, pageH - y);
      if (w <= 0 || h <= 0) continue;
      const tx = x + w / 2;
      const ty = y + h / 2;
      const dx = tx - centerX;
      const dy = ty - centerY;
      tiles.push({
        col,
        row,
        x,
        y,
        w,
        h,
        key: `${col}:${row}:${tileSize}`,
        distSq: dx * dx + dy * dy,
      });
    }
  }

  tiles.sort((a, b) => a.distSq - b.distSq);
  return tiles.slice(0, maxTiles).map(({ distSq: _d, ...rest }) => rest);
}

export const MAX_TILE_DIM = 4096;
export const MAX_TILE_PIXELS = 16 * 1024 * 1024; // 64 MB RGBA ceiling

export interface TileTelemetrySnapshot {
  renders: number;
  offscreenHits: number;
  canvas2dFallbacks: number;
  aborts: number;
  clampedCount: number;
  peakBytes: number;
  avgMs: number;
  p95Ms: number;
  lastBackend: RenderBackendKind | null;
}

const MAX_DURATION_SAMPLES = 64;
const telemetryState = {
  renders: 0,
  offscreenHits: 0,
  canvas2dFallbacks: 0,
  aborts: 0,
  clampedCount: 0,
  peakBytes: 0,
  lastBackend: null as RenderBackendKind | null,
  durationsMs: [] as number[],
};

/** Record one tile/region render outcome into the rolling GPU telemetry window. */
export function recordTileRender(sample: {
  backend: RenderBackendKind;
  durationMs: number;
  width: number;
  height: number;
  fallback?: boolean;
  aborted?: boolean;
  clamped?: boolean;
}): void {
  telemetryState.renders++;
  telemetryState.lastBackend = sample.backend;
  if (sample.backend === "offscreen-2d" && !sample.fallback) telemetryState.offscreenHits++;
  if (sample.fallback) telemetryState.canvas2dFallbacks++;
  if (sample.aborted) telemetryState.aborts++;
  if (sample.clamped) telemetryState.clampedCount++;
  const bytes = Math.max(0, Math.ceil(sample.width) * Math.ceil(sample.height) * 4);
  if (bytes > telemetryState.peakBytes) telemetryState.peakBytes = bytes;
  if (Number.isFinite(sample.durationMs) && sample.durationMs >= 0) {
    telemetryState.durationsMs.push(sample.durationMs);
    if (telemetryState.durationsMs.length > MAX_DURATION_SAMPLES) {
      telemetryState.durationsMs.shift();
    }
  }
}

export function getTileTelemetry(): TileTelemetrySnapshot {
  const ds = telemetryState.durationsMs;
  let avgMs = 0;
  let p95Ms = 0;
  if (ds.length > 0) {
    avgMs = ds.reduce((a, b) => a + b, 0) / ds.length;
    const sorted = [...ds].sort((a, b) => a - b);
    p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
  }
  return {
    renders: telemetryState.renders,
    offscreenHits: telemetryState.offscreenHits,
    canvas2dFallbacks: telemetryState.canvas2dFallbacks,
    aborts: telemetryState.aborts,
    clampedCount: telemetryState.clampedCount,
    peakBytes: telemetryState.peakBytes,
    avgMs,
    p95Ms,
    lastBackend: telemetryState.lastBackend,
  };
}

export function resetTileTelemetry(): void {
  telemetryState.renders = 0;
  telemetryState.offscreenHits = 0;
  telemetryState.canvas2dFallbacks = 0;
  telemetryState.aborts = 0;
  telemetryState.clampedCount = 0;
  telemetryState.peakBytes = 0;
  telemetryState.lastBackend = null;
  telemetryState.durationsMs = [];
}

/**
 * Clamp requested pixel surface dimensions to safe GPU texture/VRAM ceilings
 * while preserving aspect ratio (prevents blank canvases on ARCH-E sheets at deep zoom).
 */
export function clampRenderSurface(
  width: number,
  height: number,
  maxDim = MAX_TILE_DIM,
  maxPixels = MAX_TILE_PIXELS,
): { width: number; height: number; scale: number; clamped: boolean } {
  const rawW = Math.max(1, Math.ceil(width));
  const rawH = Math.max(1, Math.ceil(height));
  let scale = 1;
  if (rawW > maxDim || rawH > maxDim) {
    scale = Math.min(scale, maxDim / Math.max(rawW, rawH));
  }
  const area = rawW * rawH * scale * scale;
  if (area > maxPixels) {
    scale = Math.min(scale, Math.sqrt(maxPixels / (rawW * rawH)));
  }
  if (scale >= 1) {
    return { width: rawW, height: rawH, scale: 1, clamped: false };
  }
  return {
    width: Math.max(1, Math.floor(rawW * scale)),
    height: Math.max(1, Math.floor(rawH * scale)),
    scale,
    clamped: true,
  };
}

/** Allocate an OffscreenCanvas surface when enabled and available, else standard HTMLCanvasElement. */
export function createRenderSurface(
  width: number,
  height: number,
  preferOffscreen: boolean,
): {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  backend: "offscreen-2d" | "canvas-2d";
  clamped: boolean;
} {
  const fit = clampRenderSurface(width, height);
  const safeW = fit.width;
  const safeH = fit.height;
  if (preferOffscreen && typeof OffscreenCanvas === "function") {
    try {
      const canvas = new OffscreenCanvas(safeW, safeH);
      const ctx = canvas.getContext("2d");
      if (ctx) return { canvas, ctx, backend: "offscreen-2d", clamped: fit.clamped };
    } catch {
      /* fall through to HTMLCanvasElement */
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = safeW;
  canvas.height = safeH;
  return { canvas, ctx: canvas.getContext("2d"), backend: "canvas-2d", clamped: fit.clamped };
}
