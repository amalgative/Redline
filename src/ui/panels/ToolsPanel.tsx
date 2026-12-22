import { Fragment, useMemo, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useSceneStore } from "../../state/sceneStore";
import { useSettingsStore } from "../../state/settingsStore";
import type { CustomToolbar, Edge } from "../../engine/settings/schema";
import { TOOLS, TOOL_GROUPS, orderToolGroups, isEnabled, toolIdOf, type ToolDef } from "../toolList";
import {
  COMMAND_TOOL_GROUPS,
  isCommandToolGroupVisible,
  orderCommandToolGroups,
  type CommandToolbarItem,
} from "../commandToolbar";
import { useShell } from "../shell/ShellContext";
import { ToolIcon } from "../icons";
import { Tooltip } from "../common/Tooltip";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, usePanelMenu } from "./panelMenu";
import { useRail } from "./useRail";
import {
  activateHangerTool,
  applyTool,
  toolBelongsToPanel,
  useRecentToolsStore,
} from "../../engine/toolbox/toolbox";
import { useDocumentsStore } from "../../state/documentsStore";
import { LOOKING_TOOLS, useReadOnlyStore } from "../../state/readOnlyStore";
import { displayShortcutForTool, toolChords } from "../../engine/input/keymap";
import { useT } from "../useT";

const BUTTON_PX: Record<"compact" | "normal" | "large" | "xlarge" | "xxlarge", number> = {
  compact: 24,
  normal: 28,
  large: 34,
  xlarge: 42,
  xxlarge: 50,
};

const EMPTY_CUSTOM_TOOLBARS: readonly CustomToolbar[] = [];

/**
 * The tool chest — a dockable side panel of tools, grouped by purpose
 * (Navigation / Annotate / Draw / Measure) with a divider between groups.
 * A fixed-thickness chrome rail (via useRail) that reorients to a horizontal
 * strip when docked top/bottom. Reads/writes the app-global active tool. Tools
 * not yet built render disabled ("coming soon") so the taxonomy stays visible.
 */
export function ToolsPanel({ api }: { api: DockviewPanelApi }) {
  const t = useT();
  const shell = useShell();
  const activeTool = useSceneStore((s) => s.activeTool);
  const setActiveTool = useSceneStore((s) => s.setActiveTool);
  /* §63.6 — a frozen or locked Huddle document: drawing tools are disabled WITH THE REASON. */
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const readOnly = useReadOnlyStore((s) => (activeDocId ? (s.docs[activeDocId] ?? null) : null));
  const toolGroups = useSettingsStore((s) => s.settings.layout.toolGroups);
  const toolGroupOrder = useSettingsStore((s) => s.settings.layout.toolGroupOrder);
  const commandToolGroups = useSettingsStore((s) => s.settings.layout.commandToolGroups);
  const commandToolGroupOrder = useSettingsStore((s) => s.settings.layout.commandToolGroupOrder);
  const customToolbars = useSettingsStore((s) => s.settings.layout.customToolbars) ?? EMPTY_CUSTOM_TOOLBARS;
  const recentTools = useRecentToolsStore((s) => s.recents);
  const customTools = useSettingsStore((s) => s.settings.customTools);
  const [recentMenu, setRecentMenu] = useState<{ kind: "stamp" | "takeoff" | "measure" | "shape" | "markup"; x: number; y: number } | null>(null);
  const [dragGroup, setDragGroup] = useState<{ kind: "tool" | "cmd" | "custom"; id: string } | null>(null);
  const [dragOverGroup, setDragOverGroup] = useState<{ kind: "tool" | "cmd" | "custom"; id: string } | null>(null);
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
  const orderedCmdGroups = useMemo(() => orderCommandToolGroups(commandToolGroupOrder), [commandToolGroupOrder]);
  const visibleCmdGroups = useMemo(
    () => orderedCmdGroups.filter((g) => isCommandToolGroupVisible(commandToolGroups, g)),
    [orderedCmdGroups, commandToolGroups],
  );
  const visibleCustomToolbars = useMemo(
    () => customToolbars.filter((tb) => tb.visible !== false && tb.items.length > 0),
    [customToolbars],
  );
  const toolById = useMemo(() => new Map(TOOLS.map((t) => [t.id, t])), []);
  const cmdById = useMemo(() => {
    const m = new Map<string, CommandToolbarItem>();
    for (const g of COMMAND_TOOL_GROUPS) for (const it of g.items) m.set(it.id, it);
    return m;
  }, []);
  const hasSel = useSceneStore((s) => (activeDocId ? (s.scenes[activeDocId]?.selection.length ?? 0) > 0 : false));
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

  const toggleCmdGroup = (id: string, currentlyVisible: boolean) =>
    update((s) => ({
      ...s,
      layout: {
        ...s.layout,
        commandToolGroups: { ...s.layout.commandToolGroups, [id]: !currentlyVisible },
      },
    }));

  const dropToolGroup = (targetId: string) => {
    if (!dragGroup || dragGroup.kind !== "tool" || dragGroup.id === targetId) return;
    const ids = orderedGroups.map((g) => g.id);
    const from = ids.indexOf(dragGroup.id);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, dragGroup.id);
    update((s) => ({ ...s, layout: { ...s.layout, toolGroupOrder: ids } }));
    setDragGroup(null);
    setDragOverGroup(null);
  };

  const dropCmdGroup = (targetId: string) => {
    if (!dragGroup || dragGroup.kind !== "cmd" || dragGroup.id === targetId) return;
    const ids = orderedCmdGroups.map((g) => g.id);
    const from = ids.indexOf(dragGroup.id);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, dragGroup.id);
    update((s) => ({ ...s, layout: { ...s.layout, commandToolGroupOrder: ids } }));
    setDragGroup(null);
    setDragOverGroup(null);
  };

  const dropCustomGroup = (targetId: string) => {
    if (!dragGroup || dragGroup.kind !== "custom" || dragGroup.id === targetId) return;
    const next = [...customToolbars];
    const from = next.findIndex((tb) => tb.id === dragGroup.id);
    const to = next.findIndex((tb) => tb.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    update((s) => ({ ...s, layout: { ...s.layout, customToolbars: next } }));
    setDragGroup(null);
    setDragOverGroup(null);
  };

  const toggleCustomToolbar = (id: string, currentlyVisible: boolean) =>
    update((s) => ({
      ...s,
      layout: {
        ...s.layout,
        customToolbars: (s.layout.customToolbars ?? []).map((tb) =>
          tb.id === id ? { ...tb, visible: !currentlyVisible } : tb,
        ),
      },
    }));

  const setButtonSize = (sz: "compact" | "normal" | "large" | "xlarge" | "xxlarge") =>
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
        { label: "Extra Large", checked: buttonSize === "xlarge", onClick: () => setButtonSize("xlarge") },
        { label: "Jumbo", checked: buttonSize === "xxlarge", onClick: () => setButtonSize("xxlarge") },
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
      label: "Command Toolbars",
      separatorBefore: true,
      onClick: () => {},
      submenu: [
        ...orderedCmdGroups.map((g) => {
          const vis = isCommandToolGroupVisible(commandToolGroups, g);
          return {
            label: g.label,
            checked: vis,
            onClick: () => toggleCmdGroup(g.id, vis),
          };
        }),
        ...customToolbars.map((tb, idx) => ({
          label: tb.label,
          checked: tb.visible !== false,
          separatorBefore: idx === 0,
          onClick: () => toggleCustomToolbar(tb.id, tb.visible !== false),
        })),
      ],
    },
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
    buttonSize === "compact"
      ? "tools-panel--compact"
      : buttonSize === "large"
        ? "tools-panel--large"
        : buttonSize === "xlarge"
          ? "tools-panel--xlarge"
          : buttonSize === "xxlarge"
            ? "tools-panel--xxlarge"
            : "",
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
          <div
            className={`tool-group-drag${dragGroup?.kind === "tool" && dragGroup.id === group.id ? " dragging" : ""}${dragOverGroup?.kind === "tool" && dragOverGroup.id === group.id ? " drag-over" : ""}`}
            draggable
            data-group-id={group.id}
            onDragStart={(e) => {
              setDragGroup({ kind: "tool", id: group.id });
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              if (dragGroup?.kind === "tool" && dragGroup.id !== group.id) {
                e.preventDefault();
                setDragOverGroup({ kind: "tool", id: group.id });
              }
            }}
            onDragLeave={() => {
              if (dragOverGroup?.kind === "tool" && dragOverGroup.id === group.id) setDragOverGroup(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              dropToolGroup(group.id);
            }}
            onDragEnd={() => {
              setDragGroup(null);
              setDragOverGroup(null);
            }}
          >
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
                <span style={{ display: "block", width: 210, whiteSpace: "normal", lineHeight: 1.35 }}>
                  <strong>{t.label}</strong>
                  {key ? ` (${key})` : ""}
                  <span style={{ display: "block", marginTop: 3, opacity: 0.78 }}>{t.hint}</span>
                </span>
              ) : (
                `${t.label}${key ? ` (${key})` : ""}`
              );
              const btn = (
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
              const flyoutSpec =
                t.id === "stamp"
                  ? { kind: "stamp" as const, testId: "tool-recent-stamp", label: "Recent stamps" }
                  : t.id === "takeoff"
                    ? { kind: "takeoff" as const, testId: "tool-recent-takeoff", label: "Recent takeoff tools" }
                    : t.id === "length"
                      ? { kind: "measure" as const, testId: "tool-flyout-measure", label: "Measure family flyout" }
                      : t.id === "rectangle"
                        ? { kind: "shape" as const, testId: "tool-flyout-shape", label: "Shape family flyout" }
                        : t.id === "callout"
                          ? { kind: "markup" as const, testId: "tool-flyout-markup", label: "Markup family flyout" }
                          : null;
              if (flyoutSpec) {
                return (
                  <span key={t.id} className="tool-slot-split">
                    {btn}
                    <button
                      type="button"
                      className="tool-slot-caret"
                      data-testid={flyoutSpec.testId}
                      aria-label={flyoutSpec.label}
                      title={flyoutSpec.label}
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        setRecentMenu({ kind: flyoutSpec.kind, x: r.left, y: r.bottom });
                      }}
                    >
                      ▾
                    </button>
                  </span>
                );
              }
              return btn;
            })}
          </div>
        </Fragment>
      ))}
      {visibleCmdGroups.map((group) => (
        <Fragment key={group.id}>
          <div className="tool-sep" aria-hidden="true" />
          <div
            className={`tool-group-drag${dragGroup?.kind === "cmd" && dragGroup.id === group.id ? " dragging" : ""}${dragOverGroup?.kind === "cmd" && dragOverGroup.id === group.id ? " drag-over" : ""}`}
            draggable
            data-group-id={group.id}
            onDragStart={(e) => {
              setDragGroup({ kind: "cmd", id: group.id });
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              if (dragGroup?.kind === "cmd" && dragGroup.id !== group.id) {
                e.preventDefault();
                setDragOverGroup({ kind: "cmd", id: group.id });
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              dropCmdGroup(group.id);
            }}
            onDragEnd={() => {
              setDragGroup(null);
              setDragOverGroup(null);
            }}
          >
            {group.items.map((item) => {
              const disabled = (item.requiresDoc && !activeDocId) || (item.requiresSel && !hasSel);
              return (
                <Tooltip key={item.id} content={item.title}>
                  <button
                    type="button"
                    className="tool-btn tool-btn--cmd"
                    aria-label={item.label}
                    aria-disabled={disabled}
                    disabled={disabled}
                    onClick={() => item.run(shell)}
                  >
                    {item.shortLabel}
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </Fragment>
      ))}
      {visibleCustomToolbars.map((tb) => (
        <Fragment key={tb.id}>
          <div className="tool-sep" aria-hidden="true" />
          <div
            className={`tool-group-drag${dragGroup?.kind === "custom" && dragGroup.id === tb.id ? " dragging" : ""}${dragOverGroup?.kind === "custom" && dragOverGroup.id === tb.id ? " drag-over" : ""}`}
            draggable
            data-testid="custom-toolbar-group"
            data-group-id={tb.id}
            title={tb.label}
            onDragStart={(e) => {
              setDragGroup({ kind: "custom", id: tb.id });
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              if (dragGroup?.kind === "custom" && dragGroup.id !== tb.id) {
                e.preventDefault();
                setDragOverGroup({ kind: "custom", id: tb.id });
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              dropCustomGroup(tb.id);
            }}
            onDragEnd={() => {
              setDragGroup(null);
              setDragOverGroup(null);
            }}
          >
            {tb.items.map((refId, idx) => {
              if (refId.startsWith("tool:")) {
                const td = toolById.get(refId.slice(5));
                if (!td) return null;
                const enabled = isEnabled(td) && (!readOnly || LOOKING_TOOLS.has(toolIdOf(td)));
                const active = activeTool === td.id;
                return (
                  <Tooltip key={`${refId}:${idx}`} content={`${td.label} (${tb.label})`}>
                    <button
                      type="button"
                      className={`tool-btn${active ? " active" : ""}`}
                      onClick={() => enabled && activate(td)}
                      aria-disabled={!enabled}
                      aria-pressed={active}
                      aria-label={td.label}
                    >
                      <ToolIcon tool={td.id} />
                    </button>
                  </Tooltip>
                );
              }
              if (refId.startsWith("cmd:")) {
                const ci = cmdById.get(refId.slice(4));
                if (!ci) return null;
                const disabled = (ci.requiresDoc && !activeDocId) || (ci.requiresSel && !hasSel);
                return (
                  <Tooltip key={`${refId}:${idx}`} content={ci.title}>
                    <button
                      type="button"
                      className="tool-btn tool-btn--cmd"
                      aria-label={ci.label}
                      aria-disabled={disabled}
                      disabled={disabled}
                      onClick={() => ci.run(shell)}
                    >
                      {ci.shortLabel}
                    </button>
                  </Tooltip>
                );
              }
              return null;
            })}
          </div>
        </Fragment>
      ))}
      {recentMenu && (
        <ContextMenu
          x={recentMenu.x}
          y={recentMenu.y}
          items={(() => {
            if (recentMenu.kind === "measure" || recentMenu.kind === "shape" || recentMenu.kind === "markup") {
              const groupId =
                recentMenu.kind === "measure"
                  ? "measure"
                  : recentMenu.kind === "shape"
                    ? "draw"
                    : "annotate";
              const grp = TOOL_GROUPS.find((g) => g.id === groupId);
              const familyTools = grp?.tools ?? [];
              const matchingBases =
                recentMenu.kind === "measure"
                  ? new Set(["length", "multilength", "perimeter", "area", "count"])
                  : recentMenu.kind === "shape"
                    ? new Set(["line", "arrow", "polyline", "rectangle", "ellipse", "polygon"])
                    : new Set(["text"]);
              const rec = recentTools
                .filter((ct) => matchingBases.has(ct.baseTool))
                .slice(0, 5);
              const rows: ContextMenuItem[] = familyTools.map((td) => ({
                label: td.label,
                checked: activeTool === td.id,
                onClick: () => activate(td),
              }));
              if (rec.length > 0) {
                rec.forEach((ct, i) => {
                  rows.push({
                    label: `Recent: ${ct.name}`,
                    separatorBefore: i === 0,
                    onClick: () => applyTool(ct),
                  });
                });
              }
              return rows;
            }
            const panel = recentMenu.kind === "stamp" ? "stampCollection" : "toolbox";
            const rec = recentTools.filter((ct) => toolBelongsToPanel(ct, panel)).slice(0, 8);
            const fallback =
              rec.length > 0
                ? rec
                : customTools.filter((ct) => toolBelongsToPanel(ct, panel)).slice(0, 8);
            const rows: ContextMenuItem[] = fallback.length
              ? fallback.map((ct) => ({
                  label: ct.name,
                  onClick: () => {
                    if (ct.baseTool === "group") {
                      useSceneStore.getState().setActiveStampGroup(ct);
                      useRecentToolsStore.getState().push(ct);
                    } else {
                      applyTool(ct);
                    }
                  },
                }))
              : [{ label: recentMenu.kind === "stamp" ? "No recent stamps yet" : "No recent takeoff tools yet", disabled: true, onClick: () => {} }];
            rows.push({
              label: recentMenu.kind === "stamp" ? "Open Stamp Collection…" : "Open Takeoff Hanger…",
              separatorBefore: true,
              onClick: () => shell.togglePanel(recentMenu.kind === "stamp" ? "stamp-collection" : "toolbox"),
            });
            return rows;
          })()}
          onClose={() => setRecentMenu(null)}
        />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={menuItems} onClose={bgMenu.close} />
    </div>
  );
}
