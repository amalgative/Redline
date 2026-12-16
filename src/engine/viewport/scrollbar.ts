import type { PageLayout } from "./pageLayout";
import { clampPan, type ViewportState } from "./ViewportTransform";

const MIN_THUMB_PX = 28;

export interface ScrollbarMetrics {
  visible: boolean;
  thumbTop: number;
  thumbHeight: number;
  maxScrollPx: number;
  currentScrollPx: number;
}

/**
 * Compute vertical virtual-scrollbar thumb geometry for continuous mode from the
 * clamped scroll range `[minOffsetY, maxOffsetY]`.
 */
export function computeScrollbar(
  layout: PageLayout,
  vp: ViewportState,
  surface: { width: number; height: number },
): ScrollbarMetrics {
  const trackH = Math.max(0, surface.height);
  const contentH = layout.height * vp.scale;
  const maxScrollPx = Math.max(0, contentH - trackH);
  if (layout.mode !== "continuous" || trackH <= 0 || maxScrollPx <= 1) {
    return { visible: false, thumbTop: 0, thumbHeight: trackH, maxScrollPx: 0, currentScrollPx: 0 };
  }
  const clamped = clampPan(vp, layout, surface);
  const currentScrollPx = Math.max(0, Math.min(maxScrollPx, -clamped.offsetY));
  const rawThumbH = (trackH / contentH) * trackH;
  const thumbHeight = Math.max(MIN_THUMB_PX, Math.min(trackH, rawThumbH));
  const travel = Math.max(0, trackH - thumbHeight);
  const ratio = maxScrollPx > 0 ? currentScrollPx / maxScrollPx : 0;
  return {
    visible: true,
    thumbTop: ratio * travel,
    thumbHeight,
    maxScrollPx,
    currentScrollPx,
  };
}

/**
 * Map a normalized scrollbar ratio `[0, 1]` back to the clamped `offsetY` in stack coordinates.
 */
export function offsetYForScrollbarRatio(
  layout: PageLayout,
  vp: ViewportState,
  surfaceHeight: number,
  ratio: number,
): number {
  const r = Math.max(0, Math.min(1, ratio));
  const maxScrollPx = Math.max(0, layout.height * vp.scale - surfaceHeight);
  return -r * maxScrollPx;
}
