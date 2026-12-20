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

/** Allocate an OffscreenCanvas surface when enabled and available, else standard HTMLCanvasElement. */
export function createRenderSurface(
  width: number,
  height: number,
  preferOffscreen: boolean,
): {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  backend: "offscreen-2d" | "canvas-2d";
} {
  const safeW = Math.max(1, Math.ceil(width));
  const safeH = Math.max(1, Math.ceil(height));
  if (preferOffscreen && typeof OffscreenCanvas === "function") {
    try {
      const canvas = new OffscreenCanvas(safeW, safeH);
      const ctx = canvas.getContext("2d");
      if (ctx) return { canvas, ctx, backend: "offscreen-2d" };
    } catch {
      /* fall through to HTMLCanvasElement */
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = safeW;
  canvas.height = safeH;
  return { canvas, ctx: canvas.getContext("2d"), backend: "canvas-2d" };
}
