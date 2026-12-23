import { useEffect, useState, type RefObject } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useSettingsStore } from "../../state/settingsStore";
import { bus } from "../../ipc/bus";
import { detectOrientation, type DockOrientation } from "./useDockOrientation";

/** Rail thickness (px, before interface-size scale): the fixed cross-axis size. */
const RAIL_PX = 28;
const FREE_MAX = Number.MAX_SAFE_INTEGER;

export type RailOrientation = DockOrientation;

export interface RailMetrics {
  orientation: RailOrientation;
  /** Available main-axis length in CSS pixels (height for vertical, width for horizontal). */
  availPx: number;
}

/**
 * Keeps a chrome rail (tool chest / activity bar) a fixed-thickness strip in
 * whichever dock edge it's dragged to, reports its orientation and main-axis
 * length (for auto-fitting lanes), and updates `data-overflow-start` /
 * `data-overflow-end` attributes when the rail scrolls.
 */
export function useRail(
  api: DockviewPanelApi,
  ref: RefObject<HTMLElement | null>,
  /** Lane count across the fixed axis (1, 2, or 3 lanes wide/tall). */
  columns = 1,
  /** Per-lane thickness in px before `--ui-scale` (24 compact, 28 standard, 34 large). */
  buttonPx = RAIL_PX,
): RailMetrics {
  const [metrics, setMetrics] = useState<RailMetrics>({ orientation: "vertical", availPx: 0 });

  useEffect(() => {
    let applied: { orientation: RailOrientation; thickness: number } | null = null;
    let raf = 0;

    const syncOverflow = (el: HTMLElement | null, orientation: RailOrientation) => {
      if (!el) return;
      const start = orientation === "horizontal" ? el.scrollLeft > 2 : el.scrollTop > 2;
      const end =
        orientation === "horizontal"
          ? el.scrollLeft + el.clientWidth < el.scrollWidth - 2
          : el.scrollTop + el.clientHeight < el.scrollHeight - 2;
      el.dataset.overflowStart = start ? "true" : "false";
      el.dataset.overflowEnd = end ? "true" : "false";
    };

    const apply = () => {
      const group = api.group;
      const g = group?.api;
      if (!group || !g) return;
      group.locked = true;
      const scale = useSettingsStore.getState().settings.theme.scale ?? 1;
      const thickness = Math.round(buttonPx * scale) * Math.max(1, columns);
      const el = ref.current;
      const next = detectOrientation(el);
      const availPx = el ? (next === "horizontal" ? el.clientWidth : el.clientHeight) : 0;

      if (!applied || applied.orientation !== next || applied.thickness !== thickness) {
        applied = { orientation: next, thickness };
        if (next === "horizontal") {
          g.setConstraints({ minimumHeight: thickness, maximumHeight: thickness, minimumWidth: 0, maximumWidth: FREE_MAX });
          g.setSize({ height: thickness });
          g.setHeaderPosition("left");
        } else {
          g.setConstraints({ minimumWidth: thickness, maximumWidth: thickness, minimumHeight: 0, maximumHeight: FREE_MAX });
          g.setSize({ width: thickness });
          g.setHeaderPosition("top");
        }
      }

      setMetrics((prev) =>
        prev.orientation === next && Math.abs(prev.availPx - availPx) < 1
          ? prev
          : { orientation: next, availPx },
      );
      syncOverflow(el, next);
    };

    const reset = () => {
      applied = null;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    };

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    };

    const onScroll = () => {
      const el = ref.current;
      if (!el) return;
      syncOverflow(el, applied?.orientation ?? detectOrientation(el));
    };

    apply();
    const dim = api.onDidDimensionsChange(schedule);
    const grp = api.onDidGroupChange(reset);
    const loc = api.onDidLocationChange(reset);
    const unsub = bus.on("theme:changed", reset);
    const el = ref.current;
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(schedule) : null;
    if (ro && el) ro.observe(el);
    el?.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      cancelAnimationFrame(raf);
      dim.dispose();
      grp.dispose();
      loc.dispose();
      unsub();
      ro?.disconnect();
      el?.removeEventListener("scroll", onScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, columns, buttonPx]);

  return metrics;
}
