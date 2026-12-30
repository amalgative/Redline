import { useEffect, useRef, useState } from "react";
import { docRegistry, sourceRendererFor } from "../../engine/documents/registry";
import { SheetPrefetchCache, sheetPrefetchCache } from "../../engine/render/sheetPrefetchCache";
import { useLinksStore } from "../../state/linksStore";
import { resolvePageEntry, resolvePageLabel } from "../../state/pageModelStore";

export interface DetailPeekTarget {
  targetPage: number;
  title?: string;
  detailCode?: string;
  placeName?: string;
}

export interface DetailPeekOverlayProps {
  docId: string;
  peek: DetailPeekTarget;
  anchorX: number;
  anchorY: number;
  backRefCount?: number;
  onJump: (page: number) => void;
  onClose: () => void;
}

const PREVIEW_W = 220;
const PREVIEW_H = 152;

/**
 * Floating Hover Detail Peek popover (Tracks 2 & 5): previews the target sheet
 * — or zooms directly to a matching named `Place` region when present — for
 * both explicit `jumpPage` hyperlinks and implicit Drawing Knowledge Graph
 * callout bubbles (`3/A-501`). Lazy-loaded so it adds ~0 bytes to `index-*.js`.
 */
export function DetailPeekOverlay({
  docId,
  peek,
  anchorX,
  anchorY,
  backRefCount = 0,
  onJump,
  onClose,
}: DetailPeekOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [matchedPlace, setMatchedPlace] = useState<string | null>(null);

  const targetPage = peek.targetPage;
  const targetLabel =
    targetPage >= 0 ? resolvePageLabel(docId, targetPage, docRegistry.get(docId)?.pageLabels) : "";

  useEffect(() => {
    if (targetPage < 0) {
      setStatus("error");
      return;
    }
    let cancelled = false;
    setStatus("loading");

    // Check for a matching named Place on `targetPage` to zoom directly to the detail.
    const places = useLinksStore.getState().ofDoc(docId).places.filter((pl) => pl.page === targetPage);
    const want = (peek.placeName || peek.detailCode || "").trim().toLowerCase();
    const hitPlace =
      want
        ? places.find((pl) => {
            const nm = pl.name.trim().toLowerCase();
            return nm === want || nm.startsWith(`${want}/`) || nm.startsWith(`${want} `) || nm.includes(`detail ${want}`);
          }) ?? null
        : null;
    setMatchedPlace(hitPlace?.name ?? null);

    void (async () => {
      const rt = docRegistry.get(docId);
      if (!rt) {
        if (!cancelled) setStatus("error");
        return;
      }
      const entry = resolvePageEntry(docId, targetPage);
      if (entry?.blank) {
        if (!cancelled) setStatus("error");
        return;
      }
      const cacheKey = SheetPrefetchCache.key(docId, targetPage, 1, entry?.rotate ?? 0, "");
      let cached = sheetPrefetchCache.get(cacheKey);
      let bmp: CanvasImageSource | null = cached?.bitmap ?? null;
      let pageW = cached?.width ?? 612;
      let pageH = cached?.height ?? 792;

      if (!bmp) {
        const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
        try {
          const rendered = await renderer.renderPage(
            entry?.sourceIndex ?? targetPage,
            1,
            entry?.rotate ?? 0,
            { cleanup: false },
          );
          if (cancelled) return;
          bmp = rendered.bitmap;
          pageW = rendered.width;
          pageH = rendered.height;
          const bytes = Math.max(1, Math.round(rendered.width) * Math.round(rendered.height) * 4);
          sheetPrefetchCache.set(cacheKey, {
            bitmap: rendered.bitmap,
            width: rendered.width,
            height: rendered.height,
            bytes,
          });
        } catch {
          if (!cancelled) setStatus("error");
          return;
        }
      }

      if (cancelled || !bmp || !canvasRef.current) return;
      const canvas = canvasRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, PREVIEW_W, PREVIEW_H);

      const bw =
        typeof (bmp as { width?: unknown }).width === "number"
          ? (bmp as { width: number }).width
          : PREVIEW_W;
      const bh =
        typeof (bmp as { height?: unknown }).height === "number"
          ? (bmp as { height: number }).height
          : PREVIEW_H;

      try {
        if (hitPlace && pageW > 0 && pageH > 0) {
          // 2.2x regional zoom centered on the named Place anchor (Y-up -> Y-down).
          const px = (hitPlace.x / pageW) * bw;
          const py = ((pageH - hitPlace.y) / pageH) * bh;
          const sw = Math.max(40, bw / 2.2);
          const sh = Math.max(40, (sw * PREVIEW_H) / PREVIEW_W);
          const sx = Math.max(0, Math.min(bw - sw, px - sw / 2));
          const sy = Math.max(0, Math.min(bh - sh, py - sh / 2));
          ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, PREVIEW_W, PREVIEW_H);
        } else {
          const scale = Math.min(PREVIEW_W / Math.max(1, bw), PREVIEW_H / Math.max(1, bh));
          const dw = bw * scale;
          const dh = bh * scale;
          const dx = (PREVIEW_W - dw) / 2;
          const dy = (PREVIEW_H - dh) / 2;
          ctx.drawImage(bmp, dx, dy, dw, dh);
        }
        setStatus("ready");
      } catch {
        setStatus("error");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [docId, targetPage, peek.placeName, peek.detailCode]);

  if (targetPage < 0) return null;

  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 720;
  const left = Math.max(10, Math.min(vw - (PREVIEW_W + 26), anchorX + 14));
  const top = Math.max(10, Math.min(vh - (PREVIEW_H + 64), anchorY + 14));

  return (
    <div
      data-testid="detail-peek-popover"
      role="dialog"
      aria-label={peek.title || targetLabel}
      style={{
        position: "fixed",
        left,
        top,
        width: PREVIEW_W + 16,
        zIndex: 1200,
        background: "var(--bg-surface, #1e2024)",
        border: "1px solid var(--border-strong, #3a3f4b)",
        borderRadius: 6,
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
        padding: 8,
        pointerEvents: "auto",
      }}
      onMouseLeave={onClose}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          marginBottom: 6,
          fontSize: 11,
          fontWeight: 600,
          color: "var(--fg-primary, #f3f4f6)",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {peek.title?.trim() || targetLabel}
        </span>
        <span style={{ fontSize: 10, opacity: 0.75, flexShrink: 0 }}>
          {targetLabel}
          {backRefCount > 0 ? ` · ${backRefCount} ref${backRefCount === 1 ? "" : "s"}` : ""}
        </span>
      </div>
      <div
        style={{
          position: "relative",
          width: PREVIEW_W,
          height: PREVIEW_H,
          borderRadius: 4,
          overflow: "hidden",
          border: "1px solid var(--border-subtle, #2d313a)",
          background: "#ffffff",
          cursor: "pointer",
        }}
        onClick={() => onJump(targetPage)}
      >
        <canvas ref={canvasRef} width={PREVIEW_W} height={PREVIEW_H} style={{ display: "block" }} />
        {status === "loading" && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 11,
              color: "#334155",
              background: "rgba(255,255,255,0.85)",
            }}
          >
            Previewing {targetLabel}…
          </div>
        )}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginTop: 6,
          fontSize: 10,
          color: "var(--fg-muted, #9ca3af)",
        }}
      >
        <span>{matchedPlace ? `Place: ${matchedPlace}` : "Click preview to jump"}</span>
        <button
          type="button"
          className="pnl-btn2 pnl-btn2--sm"
          onClick={() => onJump(targetPage)}
        >
          Open {targetLabel}
        </button>
      </div>
    </div>
  );
}
