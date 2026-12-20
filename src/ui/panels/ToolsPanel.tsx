import { Fragment, useMemo, useRef } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useSceneStore } from "../../state/sceneStore";
import { useSettingsStore } from "../../state/settingsStore";
import type { Edge } from "../../engine/settings/schema";
import { orderToolGroups, isEnabled, toolIdOf, type ToolDef } from "../toolList";
import { ToolIcon } from "../icons";
import { Tooltip } from "../common/Tooltip";
import type { ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, usePanelMenu } from "./panelMenu";
import { useRail } from "./useRail";
import { activateHangerTool } from "../../engine/toolbox/toolbox";
import { useDocumentsStore } from "../../state/documentsStore";
import { LOOKING_TOOLS, useReadOnlyStore } from "../../state/readOnlyStore";
import { displayShortcutForTool, toolChords } from "../../engine/input/keymap";
import { useT } from "../useT";

const BUTTON_PX: Record<"compact" | "normal" | "large", number> = {
  compact: 24,
  normal: 28,
  large: 34,
};

/**
 * The tool chest — a dockable side panel of tools, grouped by purpose
 * (Navigation / Annotate / Draw / Measure) with a divider between groups.
 * A fixed-thickness chrome rail (via useRail) that reorients to a horizontal
 * strip when docked top/bottom. Reads/writes the app-global active tool. Tools
 * not yet built render disabled ("coming soon") so the taxonomy stays visible.
 */
export function ToolsPanel({ api }: { api: DockviewPanelApi }) {
  const t = useT();
  const activeTool = useSceneStore((s) => s.activeTool);
  const setActiveTool = useSceneStore((s) => s.setActiveTool);
  /* §63.6 — a frozen or locked Huddle document: drawing tools are disabled WITH THE REASON. */
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const readOnly = useReadOnlyStore((s) => (activeDocId ? (s.docs[activeDocId] ?? null) : null));
  const toolGroups = useSettingsStore((s) => s.settings.layout.toolGroups);
  const toolGroupOrder = useSettingsStore((s) => s.settings.layout.toolGroupOrder);
  const columns = useSettingsStore((s) => s.settings.layout.toolbarColumns);
  const buttonSize = useSettingsStore((s) => s.settings.layout.toolbarButtonSize);
  const hiddenTools = useSettingsStore((s) => s.settings.layout.hiddenTools);
  const toolbarEdge = useSettingsStore((s) => s.settings.layout.toolbar);
  const update = useSettingsStore((s) => s.update);
  const shortcuts = useSettingsStore((s) => s.settings.shortcuts);
  const extraShortcuts = useSettingsStore((s) => s.settings.extraShortcuts);
  const baseChords = useMemo(() => toolChords(), []);
  const ref = useRef<HTMLDivElement>(null);
  const orientation = useRail(api, ref, columns, BUTTON_PX[buttonSize] ?? 28);
  const bgMenu = usePanelMenu();

  const hiddenSet = useMemo(() => new Set(hiddenTools), [hiddenTools]);
  const orderedGroups = useMemo(() => orderToolGroups(toolGroupOrder), [toolGroupOrder]);
  // Order groups per Settings, then show visible groups and non-hidden tools.
  const groups = useMemo(
    () =>
      orderedGroups
        .filter((g) => toolGroups[g.id] !== false)
        .map((g) => ({ ...g, tools: g.tools.filter((t) => !hiddenSet.has(t.id)) }))
        .filter((g) => g.tools.length > 0),
    [orderedGroups, toolGroups, hiddenSet],
  );

  const laneLabel = orientation === "horizontal" ? "Row" : "Column";
  const hasHidden =
    hiddenTools.length > 0 || orderedGroups.some((g) => toolGroups[g.id] === false);

  const toggleGroup = (id: string) =>
    update((s) => ({
      ...s,
      layout: {
        ...s.layout,
        toolGroups: { ...s.layout.toolGroups, [id]: s.layout.toolGroups[id] === false },
      },
    }));

  const toggleTool = (id: string) =>
    update((s) => {
      const cur = new Set(s.layout.hiddenTools);
      if (cur.has(id)) cur.delete(id);
      else cur.add(id);
      return { ...s, layout: { ...s.layout, hiddenTools: [...cur] } };
    });

  const setColumns = (n: 1 | 2 | 3) =>
    update((s) => ({ ...s, layout: { ...s.layout, toolbarColumns: n } }));

  const setButtonSize = (sz: "compact" | "normal" | "large") =>
    update((s) => ({ ...s, layout: { ...s.layout, toolbarButtonSize: sz } }));

  const setDockEdge = (edge: Edge) =>
    update((s) => ({ ...s, layout: { ...s.layout, toolbar: edge } }));

  const showAllTools = () =>
    update((s) => ({ ...s, layout: { ...s.layout, toolGroups: {}, hiddenTools: [] } }));

  const resetToolbarLayout = () =>
    update((s) => ({
      ...s,
      layout: {
        ...s.layout,
        toolbarColumns: 1,
        toolbarButtonSize: "normal",
        toolGroups: {},
        hiddenTools: [],
      },
    }));

  const toolToggleItems: ContextMenuItem[] = [];
  orderedGroups.forEach((g, gi) => {
    g.tools.forEach((t, ti) => {
      toolToggleItems.push({
        label: t.label,
        checked: !hiddenSet.has(t.id),
        separatorBefore: gi > 0 && ti === 0,
        onClick: () => toggleTool(t.id),
      });
    });
  });

  const menuItems: ContextMenuItem[] = [
    ...([1, 2, 3] as const).map((n): ContextMenuItem => ({
      label: `${n} ${n === 1 ? laneLabel : `${laneLabel}s`}`,
      checked: columns === n,
      onClick: () => setColumns(n),
    })),
    {
      label: t("bar.buttonSize"),
      separatorBefore: true,
      onClick: () => {},
      submenu: [
        { label: "Compact", checked: buttonSize === "compact", onClick: () => setButtonSize("compact") },
        { label: "Standard", checked: buttonSize === "normal", onClick: () => setButtonSize("normal") },
        { label: "Large", checked: buttonSize === "large", onClick: () => setButtonSize("large") },
      ],
    },
    {
      label: t("bar.dockPosition"),
      onClick: () => {},
      submenu: (
        [
          ["left", "Left"],
          ["right", "Right"],
          ["top", "Top"],
          ["bottom", "Bottom"],
        ] as const
      ).map(([edge, label]) => ({
        label,
        checked: toolbarEdge === edge,
        onClick: () => setDockEdge(edge),
      })),
    },
    ...orderedGroups.map((g, idx): ContextMenuItem => ({
      label: g.label,
      checked: toolGroups[g.id] !== false,
      separatorBefore: idx === 0,
      onClick: () => toggleGroup(g.id),
    })),
    {
      label: t("bar.tools"),
      onClick: () => {},
      submenu: toolToggleItems,
    },
    {
      label: t("bar.showAllTools"),
      separatorBefore: true,
      disabled: !hasHidden,
      title: hasHidden ? undefined : "All tools are already visible",
      onClick: showAllTools,
    },
    {
      label: t("bar.resetToolbar"),
      onClick: resetToolbarLayout,
    },
  ];

  // The Takeoff tool is a re-entry affordance (re-fires the last Hanger tool),
  // not a real ToolId — so it dispatches instead of setting the active tool.
  const activate = (t: ToolDef) => {
    if (t.id === "takeoff") activateHangerTool();
    else setActiveTool(toolIdOf(t));
  };

  const panelClasses = [
    "tools-panel",
    orientation === "horizontal" ? "tools-panel--horizontal" : "tools-panel--vertical",
    columns >= 2 ? "tools-panel--multi" : "",
    columns === 2 ? "tools-panel--cols2" : "",
    buttonSize === "compact" ? "tools-panel--compact" : buttonSize === "large" ? "tools-panel--large" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const onToolbarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button.tool-btn") ?? [])];
    if (!buttons.length) return;
    const prevKeys = orientation === "horizontal" ? ["ArrowLeft"] : ["ArrowUp"];
    const nextKeys = orientation === "horizontal" ? ["ArrowRight"] : ["ArrowDown"];
    const cur = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const activeIdx = cur >= 0 ? cur : 0;
    let next = -1;
    if (nextKeys.includes(e.key)) next = (activeIdx + 1) % buttons.length;
    else if (prevKeys.includes(e.key)) next = (activeIdx - 1 + buttons.length) % buttons.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    if (next >= 0 && buttons[next]) {
      e.preventDefault();
      buttons[next]!.focus();
    }
  };

  return (
    <div
      ref={ref}
      className={panelClasses}
      role="toolbar"
      aria-label="Tools"
      aria-orientation={orientation}
      onKeyDown={onToolbarKeyDown}
      onContextMenu={bgMenu.open}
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
      <PanelMenu anchor={bgMenu.anchor} items={menuItems} onClose={bgMenu.close} />
    </div>
  );
}
