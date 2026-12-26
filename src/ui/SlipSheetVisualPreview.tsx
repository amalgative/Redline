import { useEffect, useRef, useState } from "react";
import type { SlipSheetDiffMode } from "../engine/compare/slipSheetPreview";
import { useT } from "./useT";

export interface SlipSheetVisualPreviewProps {
  oldBytes: Uint8Array | null;
  newBytes: Uint8Array | null;
  oldPage?: number;
  newPage?: number;
  oldLabel?: string;
  newLabel?: string;
  testIdPrefix?: string;
  maxDim?: number;
  initialMode?: SlipSheetDiffMode;
}

interface RasterPairCache {
  oldBytes: Uint8Array;
  newBytes: Uint8Array;
  oldPage: number;
  newPage: number;
  oldGray: import("../engine/search/visualMatch").Gray;
  newGray: import("../engine/search/visualMatch").Gray;
}

/**
 * Shared Overlay / Side-by-Side / Swipe visual diff preview canvas for both
 * Plan Room Check-In and local Batch Slip-Sheet. Caches rasterized grayscale pages
 * so dragging the swipe slider or switching modes repaints synchronously with zero lag.
 */
export function SlipSheetVisualPreview({
  oldBytes,
  newBytes,
  oldPage = 0,
  newPage = 0,
  oldLabel = "Current",
  newLabel = "Revised",
  testIdPrefix = "slipsheet",
  maxDim = 520,
  initialMode = "overlay",
}: SlipSheetVisualPreviewProps) {
  const t = useT();
  const [mode, setMode] = useState<SlipSheetDiffMode>(initialMode);
  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);
  const [swipePct, setSwipePct] = useState(50);
  const [busy, setBusy] = useState(false);
  const [stats, setStats] = useState<string | null>(null);
  const [cachedVersion, setCachedVersion] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<RasterPairCache | null>(null);

  // Rasterize both PDF pages once per (bytes, pageIndex) pair.
  useEffect(() => {
    if (!oldBytes || !newBytes) {
      cacheRef.current = null;
      setStats(null);
      return;
    }
    const existing = cacheRef.current;
    if (
      existing &&
      existing.oldBytes === oldBytes &&
      existing.newBytes === newBytes &&
      existing.oldPage === oldPage &&
      existing.newPage === newPage
    ) {
      return;
    }
    let cancelled = false;
    setBusy(true);
    setStats(null);
    void (async () => {
      let oldSrc: import("../engine/compare/rasterSource").PageRasterSource | null = null;
      let newSrc: import("../engine/compare/rasterSource").PageRasterSource | null = null;
      try {
        const { bytesSource } = await import("../engine/compare/rasterSource");
        oldSrc = await bytesSource(oldBytes);
        newSrc = await bytesSource(newBytes);
        if (cancelled) return;
        const [oldGray, newGray] = await Promise.all([
          oldSrc.rasterPage(oldPage),
          newSrc.rasterPage(newPage),
        ]);
        if (cancelled || !oldGray || !newGray) return;
        cacheRef.current = {
          oldBytes,
          newBytes,
          oldPage,
          newPage,
          oldGray: oldGray.gray,
          newGray: newGray.gray,
        };
        setCachedVersion((v) => v + 1);
      } catch (e) {
        if (!cancelled) setStats(e instanceof Error ? e.message : String(e));
      } finally {
        oldSrc?.dispose();
        newSrc?.dispose();
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [oldBytes, newBytes, oldPage, newPage]);

  // Repaint synchronously whenever mode, swipe curtain, or cached grayscale pair changes.
  useEffect(() => {
    const cached = cacheRef.current;
    if (!cached) return;
    let cancelled = false;
    void (async () => {
      const { composeSwipeDiffRgba, composeVisualDiffRgba } = await import(
        "../engine/compare/slipSheetPreview"
      );
      if (cancelled) return;
      const diff =
        mode === "swipe"
          ? composeSwipeDiffRgba(cached.oldGray, cached.newGray, swipePct / 100, { maxDim })
          : composeVisualDiffRgba(cached.oldGray, cached.newGray, { mode, maxDim, autoAlign: true });
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = diff.width;
        canvas.height = diff.height;
        const ctx = canvas.getContext("2d");
        ctx?.putImageData(new ImageData(diff.rgba, diff.width, diff.height), 0, 0);
      }
      setStats(
        `${oldLabel} → ${newLabel} · ${diff.changedPct.toFixed(1)}% ink delta (+${diff.addedPixels} / -${diff.removedPixels})`,
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [cachedVersion, mode, swipePct, maxDim, oldLabel, newLabel]);

  return (
    <div className="slipsheet-preview-body" data-testid={`${testIdPrefix}-preview-body`}>
      <div className="pnl-row-wrap">
        <button
          type="button"
          className="tool"
          data-testid={`${testIdPrefix}-mode-btn`}
          disabled={busy}
          onClick={() =>
            setMode((m) => (m === "overlay" ? "sideBySide" : m === "sideBySide" ? "swipe" : "overlay"))
          }
        >
          {mode === "overlay"
            ? t("ssprev.overlay")
            : mode === "sideBySide"
              ? t("ssprev.sideBySide")
              : t("ssprev.swipe")}
        </button>
        {mode === "swipe" && (
          <label className="pnl-row-wrap">
            <span className="hint">{t("ssprev.beforeAfter", { pct: swipePct })}</span>
            <input
              type="range"
              min={5}
              max={95}
              value={swipePct}
              aria-label={t("ssprev.swipeAria")}
              data-testid={`${testIdPrefix}-swipe-slider`}
              onChange={(e) => setSwipePct(Number(e.target.value))}
            />
          </label>
        )}
      </div>
      {busy ? <p className="hint">{t("ssprev.rendering")}</p> : null}
      {stats ? <p className="hint">{stats}</p> : null}
      <canvas ref={canvasRef} className="slipsheet-preview-canvas" />
    </div>
  );
}
