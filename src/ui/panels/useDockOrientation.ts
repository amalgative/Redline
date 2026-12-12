import { useEffect, useState, type RefObject } from "react";
import type { DockviewPanelApi } from "dockview-react";

/** A horizontal strip must span at least this fraction of the dock's width. */
const HORIZONTAL_MIN_WIDTH_FRAC = 0.6;

export type DockOrientation = "vertical" | "horizontal";

/**
 * A dockview panel's orientation from the split-view that holds its group — NOT
 * a width/height comparison (that self-locks: pinning one axis makes the other
 * longer, re-confirming the wrong orientation). Docked left/right its split-view
 * lays children in a row (VERTICAL rail); docked top/bottom they stack in a
 * column (HORIZONTAL strip) — but only if it spans most of the dock width, so
 * panels stacked in a narrow side column stay vertical.
 */
export function detectOrientation(el: HTMLElement | null): DockOrientation {
  let sv = el?.parentElement ?? null;
  while (sv && !sv.classList.contains("dv-split-view-container")) sv = sv.parentElement;
  if (!sv || !sv.classList.contains("dv-vertical")) return "vertical";
  const groupEl = el?.closest(".dv-groupview") as HTMLElement | null;
  const dockEl = (el?.closest(".dockroot") ?? el?.closest(".dv-dockview")) as HTMLElement | null;
  if (!groupEl || !dockEl) return "horizontal";
  const gw = groupEl.getBoundingClientRect().width;
  const dw = dockEl.getBoundingClientRect().width;
  return dw > 0 && gw >= HORIZONTAL_MIN_WIDTH_FRAC * dw ? "horizontal" : "vertical";
}

/**
 * Tracks a resizable dockview panel's orientation and moves its grip "grab bar"
 * header to the left when it's a horizontal (top/bottom) strip, so a panel's own
 * chrome can flow vertically down the left edge. Unlike useRail this does NOT pin
 * the size — for drawers (e.g. Pages) that stay user-resizable.
 */
export function useDockOrientation(
  api: DockviewPanelApi,
  ref: RefObject<HTMLElement | null>,
): DockOrientation {
  const [orientation, setOrientation] = useState<DockOrientation>("vertical");

  useEffect(() => {
    let applied: DockOrientation | null = null;
    let raf = 0;
    const apply = () => {
      const g = api.group?.api;
      if (!g) return;
      const next = detectOrientation(ref.current);
      if (applied === next) return;
      applied = next;
      g.setHeaderPosition(next === "horizontal" ? "left" : "top");
      setOrientation(next);
    };
    // After a move the DOM reparents into the new split-view next frame.
    const reset = () => {
      applied = null;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    };

    // Defer re-fits off the dockview event so setHeaderPosition can't re-enter a
    // splitview that's mid-mutation (a sibling being removed) → index error.
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    };

    apply();
    const dim = api.onDidDimensionsChange(schedule);
    const grp = api.onDidGroupChange(reset);
    const loc = api.onDidLocationChange(reset);
    return () => {
      cancelAnimationFrame(raf);
      dim.dispose();
      grp.dispose();
      loc.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  return orientation;
}
