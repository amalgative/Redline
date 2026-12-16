import { useEffect, useState, type RefObject } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useSettingsStore } from "../../state/settingsStore";
import { bus } from "../../ipc/bus";
import { detectOrientation, type DockOrientation } from "./useDockOrientation";

/** Rail thickness (px, before interface-size scale): the fixed cross-axis size. */
const RAIL_PX = 28;
const FREE_MAX = Number.MAX_SAFE_INTEGER;

export type RailOrientation = DockOrientation;

/**
 * Keeps a chrome rail (tool chest / activity bar) a fixed-thickness strip in
 * whichever dock edge it's dragged to, and reports its orientation so the panel
 * lays its buttons out along the long axis.
 *
 * Vertical (left/right): fix WIDTH, grip header on top. Horizontal (top/bottom):
 * fix HEIGHT, grip header on the left. Sizing goes through the *group* api
 * (`api.group.api`) — dockview honours an equal min/max on a group's grid axis,
 * and each rail is its own single-panel group.
 */
export function useRail(
  api: DockviewPanelApi,
  ref: RefObject<HTMLElement | null>,
  /** Lane count across the fixed axis (tool chest can be 1, 2, or 3 lanes wide/tall). */
  columns = 1,
  /** Per-lane thickness in px before `--ui-scale` (24 compact, 28 standard, 34 large). */
  buttonPx = RAIL_PX,
): RailOrientation {
  const [orientation, setOrientation] = useState<RailOrientation>("vertical");

  useEffect(() => {
    let applied: { orientation: RailOrientation; thickness: number } | null = null;
    let raf = 0;
    const apply = () => {
      const group = api.group;
      const g = group?.api;
      if (!group || !g) return;
      // Lock the rail's group against drop-into so another panel can never be
      // tabbed on top of it (which stacked the two rails into one group). Edge
      // docks still work, so rails land beside each other. Re-applied here so a
      // re-docked rail's new group is locked too.
      group.locked = true;
      const scale = useSettingsStore.getState().settings.theme.scale ?? 1;
      const thickness = Math.round(buttonPx * scale) * Math.max(1, columns);
      const next = detectOrientation(ref.current);
      // Idempotent: setSize/setConstraints re-fire onDidDimensionsChange
      // synchronously; only act when orientation or thickness truly changed.
      if (applied && applied.orientation === next && applied.thickness === thickness) return;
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
      setOrientation(next);
    };
    // After a move the DOM reparents into the new split-view on the next frame;
    // clear the guard and re-read orientation then.
    const reset = () => {
      applied = null;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    };

    // Coalesce + defer re-fits off the dockview event: setConstraints/setSize
    // synchronously inside a dimension-change handler can re-enter a splitview
    // that's mid-mutation (e.g. a sibling panel being removed) → index error. The
    // fixed constraint already holds the size until the deferred apply runs.
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    };

    apply();
    const dim = api.onDidDimensionsChange(schedule);
    const grp = api.onDidGroupChange(reset);
    const loc = api.onDidLocationChange(reset);
    // Interface-size scale changes ride the theme:changed event.
    const unsub = bus.on("theme:changed", reset);
    return () => {
      cancelAnimationFrame(raf);
      dim.dispose();
      grp.dispose();
      loc.dispose();
      unsub();
    };
    // `ref` is a stable ref object (not a reactive dep); re-run on `api` and on
    // a `columns` change (re-fits the fixed-axis thickness for 1↔2 lanes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, columns, buttonPx]);

  return orientation;
}
