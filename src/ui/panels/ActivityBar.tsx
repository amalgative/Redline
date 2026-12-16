import { useEffect, useMemo, useReducer, useRef } from "react";
import { isPanelEnabled } from "./activityPanels";
import type { DockviewPanelApi } from "dockview-react";
import { useShell, type PanelId } from "../shell/ShellContext";
import { PanelIcon } from "../icons";
import { Tooltip } from "../common/Tooltip";
import { useRail } from "./useRail";
import { orderActivityPanels, isActivityPanelVisible } from "./activityPanels";
import { useSettingsStore } from "../../state/settingsStore";
import { bus } from "../../ipc/bus";
import { useHuddleStore } from "../huddleSession";
import { usePlanroomStore } from "../planroomSession";

/**
 * The activity bar — a vertical rail of panel launchers, a chrome dockview panel
 * that mirrors the tool chest (same fixed width, grip "grab bar", button style,
 * and a Window toggle). Each icon toggles a left-drawer panel open/closed; the
 * active panel's icon stays highlighted. Chrome only: drives the dockview panels
 * through the shell. The item list lives in `activityPanels.ts` (shared with the
 * Window ▸ Activity Bar menu); `enabled: false` items render disabled and carry
 * their own REASON in the tooltip — "coming soon" told the user nothing and made
 * a stub look like a broken button.
 */

export function ActivityBar({ api }: { api: DockviewPanelApi }) {
  const shell = useShell();
  const ref = useRef<HTMLDivElement>(null);
  const orientation = useRail(api, ref);
  // This panel renders inside the dock, so App's re-renders don't reach it —
  // re-read panel-open state whenever the dock layout changes.
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => bus.on("layout:changed", bump), []);
  // Custom order + per-panel visibility from Settings ▸ Layout ▸ Activity Bar.
  const order = useSettingsStore((s) => s.settings.layout.activityPanelOrder);
  const vis = useSettingsStore((s) => s.settings.layout.activityPanels);
  const huddleUnread = useHuddleStore((s) => s.chatUnread);
  const planroomUnread = usePlanroomStore((s) => s.chatUnread);
  const items = useMemo(
    () => orderActivityPanels(order).filter((p) => isActivityPanelVisible(vis, p.id)),
    [order, vis],
  );
  return (
    <div
      ref={ref}
      className={`tools-panel tools-panel--${orientation}`}
      role="toolbar"
      aria-label="Panels"
      aria-orientation={orientation}
    >
      {items.map((it) => {
        // Only enabled items have a working drawer, so their id is a PanelId.
        const open = isPanelEnabled(it) && shell.isPanelOpen(it.id as PanelId);
        const unread = it.id === "collaboration" ? huddleUnread : it.id === "planroom" ? planroomUnread : 0;
        const showBadge = !open && unread > 0;
        const ariaLabel = showBadge ? `${it.label} (${unread} unread)` : it.label;
        return (
          <Tooltip key={it.id} content={isPanelEnabled(it) ? it.label : `${it.label} — ${it.reason}`}>
            <button
              className={`tool-btn${open ? " active" : ""}`}
              onClick={() => isPanelEnabled(it) && shell.togglePanel(it.id as PanelId)}
              aria-disabled={!isPanelEnabled(it)}
              aria-pressed={open}
              aria-label={ariaLabel}
            >
              <PanelIcon id={it.id} />
              {showBadge ? (
                <span className="tool-btn-badge" data-testid={`${it.id}-unread-badge`}>
                  {unread > 99 ? "99+" : unread}
                </span>
              ) : null}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
