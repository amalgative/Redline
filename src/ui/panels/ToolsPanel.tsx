import { Fragment, useMemo, useRef } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useSceneStore } from "../../state/sceneStore";
import { useSettingsStore } from "../../state/settingsStore";
import { orderToolGroups, isEnabled, toolIdOf, type ToolDef } from "../toolList";
import { ToolIcon } from "../icons";
import { Tooltip } from "../common/Tooltip";
import { useRail } from "./useRail";
import { activateHangerTool } from "../../engine/toolbox/toolbox";
import { useDocumentsStore } from "../../state/documentsStore";
import { LOOKING_TOOLS, useReadOnlyStore } from "../../state/readOnlyStore";
import { displayShortcutForTool, toolChords } from "../../engine/input/keymap";
/**
 * The tool chest — a dockable side panel of tools, grouped by purpose
 * (Navigation / Annotate / Draw / Measure) with a divider between groups.
 * A fixed-thickness chrome rail (via useRail) that reorients to a horizontal
 * strip when docked top/bottom. Reads/writes the app-global active tool. Tools
 * not yet built render disabled ("coming soon") so the taxonomy stays visible.
 */
export function ToolsPanel({ api }: { api: DockviewPanelApi }) {
  const activeTool = useSceneStore((s) => s.activeTool);
  const setActiveTool = useSceneStore((s) => s.setActiveTool);
  /* §63.6 — a frozen or locked Huddle document: drawing tools are disabled WITH THE REASON. */
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const readOnly = useReadOnlyStore((s) => (activeDocId ? (s.docs[activeDocId] ?? null) : null));
  const toolGroups = useSettingsStore((s) => s.settings.layout.toolGroups);
  const toolGroupOrder = useSettingsStore((s) => s.settings.layout.toolGroupOrder);
  const columns = useSettingsStore((s) => s.settings.layout.toolbarColumns);
  const shortcuts = useSettingsStore((s) => s.settings.shortcuts);
  const extraShortcuts = useSettingsStore((s) => s.settings.extraShortcuts);
  const baseChords = useMemo(() => toolChords(), []);
  const ref = useRef<HTMLDivElement>(null);
  const orientation = useRail(api, ref, columns);
  // Order groups per Settings, then show a group unless the user hid it there
  // (absent → visible).
  const groups = useMemo(
    () => orderToolGroups(toolGroupOrder).filter((g) => toolGroups[g.id] !== false),
    [toolGroups, toolGroupOrder],
  );
  // The Takeoff tool is a re-entry affordance (re-fires the last Hanger tool),
  // not a real ToolId — so it dispatches instead of setting the active tool.
  const activate = (t: ToolDef) => {
    if (t.id === "takeoff") activateHangerTool();
    else setActiveTool(toolIdOf(t));
  };
  return (
    <div
      ref={ref}
      className={`tools-panel tools-panel--${orientation}${columns === 2 ? " tools-panel--cols2" : ""}`}
      role="toolbar"
      aria-label="Tools"
    >
      {groups.map((group, gi) => (
        <Fragment key={group.id}>
          {gi > 0 && <div className="tool-sep" aria-hidden="true" />}
          {group.tools.map((t) => {
            const frozen = readOnly !== null && !LOOKING_TOOLS.has(toolIdOf(t));
            const enabled = isEnabled(t) && !frozen;
            const active = enabled && activeTool === toolIdOf(t);
            const key = displayShortcutForTool(t.id, baseChords, shortcuts, extraShortcuts);
            const tip = frozen ? (
              `${t.label} — ${readOnly.message}`
            ) : !enabled ? (
              `${t.label} (unavailable)`
            ) : t.hint ? (
              // Definite width so the tooltip doesn't collapse to one word per line
              // when the tool rail sits against the window's right edge.
              <span style={{ display: "block", width: 210, whiteSpace: "normal", lineHeight: 1.35 }}>
                <strong>{t.label}</strong>
                {key ? ` (${key})` : ""}
                <span style={{ display: "block", marginTop: 3, opacity: 0.78 }}>{t.hint}</span>
              </span>
            ) : (
              `${t.label}${key ? ` (${key})` : ""}`
            );
            return (
              <Tooltip key={t.id} content={tip}>
                <button
                  className={`tool-btn${active ? " active" : ""}`}
                  onClick={() => enabled && activate(t)}
                  aria-disabled={!enabled}
                  aria-pressed={active}
                  aria-label={t.label}
                >
                  <ToolIcon tool={t.id} />
                </button>
              </Tooltip>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}
