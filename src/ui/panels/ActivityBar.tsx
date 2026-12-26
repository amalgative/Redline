import { Fragment, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useShell, type PanelId } from "../shell/ShellContext";
import type { Edge } from "../../engine/settings/schema";
import { PanelIcon } from "../icons";
import { Tooltip } from "../common/Tooltip";
import type { ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, usePanelMenu } from "./panelMenu";
import { useRail } from "./useRail";
import { resolveRailColumns, type RailColumnsSetting } from "./railFit";
import { isPanelEnabled, orderActivityPanels, isActivityPanelVisible } from "./activityPanels";
import { useSettingsStore } from "../../state/settingsStore";
import { bus } from "../../ipc/bus";
import { getUnreadMentionsForRooms, useMentionInboxStore } from "../../state/mentionInboxStore";
import { translatePanelTitleRuntime as translatePanelTitle } from "../../engine/i18n/runtime";
import { useLocale, useT } from "../useT";

const BUTTON_PX: Record<"compact" | "normal" | "large" | "xlarge" | "xxlarge", number> = {
  compact: 24,
  normal: 28,
  large: 34,
  xlarge: 42,
  xxlarge: 50,
};

/**
 * The activity bar — a vertical rail of panel launchers, a chrome dockview panel
 * that mirrors the tool chest (same fixed width, grip "grab bar", button style,
 * right-click customization menu, and a Window toggle). Each icon toggles a
 * left-drawer panel open/closed; the active panel's icon stays highlighted.
 */
export function ActivityBar({ api }: { api: DockviewPanelApi }) {
  const shell = useShell();
  const locale = useLocale();
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  // This panel renders inside the dock, so App's re-renders don't reach it —
  // re-read panel-open state whenever the dock layout changes.
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => bus.on("layout:changed", bump), []);
  // Custom order + per-panel visibility + lane/button sizing from Settings ▸ Interface ▸ Activity Bar.
  const order = useSettingsStore((s) => s.settings.layout.activityPanelOrder);
  const vis = useSettingsStore((s) => s.settings.layout.activityPanels);
  const columns = useSettingsStore((s) => s.settings.layout.activityBarColumns);
  const buttonSize = useSettingsStore((s) => s.settings.layout.activityBarButtonSize);
  const activityBarEdge = useSettingsStore((s) => s.settings.layout.activityBar);
  const uiScale = useSettingsStore((s) => s.settings.theme.scale ?? 1);
  const update = useSettingsStore((s) => s.update);
  const [availPx, setAvailPx] = useState(0);
  const bgMenu = usePanelMenu();
  const [huddleUnread, setHuddleUnread] = useState(0);
  const [planroomUnread, setPlanroomUnread] = useState(0);
  const [huddleChat, setHuddleChat] = useState<Parameters<typeof getUnreadMentionsForRooms>[0]>([]);
  const [planroomChat, setPlanroomChat] = useState<Parameters<typeof getUnreadMentionsForRooms>[1]>([]);
  const [huddleSelf, setHuddleSelf] = useState("");
  const [planroomSelf, setPlanroomSelf] = useState("");
  useEffect(() => {
    let active = true;
    const unsubs: (() => void)[] = [];
    void Promise.all([import("../huddleSession"), import("../planroomSession")]).then(
      ([{ useHuddleStore }, { usePlanroomStore }]) => {
        if (!active) return;
        const syncHuddle = () => {
          const s = useHuddleStore.getState();
          setHuddleUnread(s.chatUnread);
          setHuddleChat(s.chat);
          setHuddleSelf(s.selfIdentity);
        };
        const syncPlanroom = () => {
          const s = usePlanroomStore.getState();
          setPlanroomUnread(s.chatUnread);
          setPlanroomChat(s.chat);
          setPlanroomSelf(s.selfIdentity);
        };
        syncHuddle();
        syncPlanroom();
        unsubs.push(useHuddleStore.subscribe(syncHuddle), usePlanroomStore.subscribe(syncPlanroom));
      },
    );
    return () => {
      active = false;
      for (const u of unsubs) u();
    };
  }, []);
  const seenMentionIds = useMentionInboxStore((s) => s.seenIds);
  const cloudMentions = useMentionInboxStore((s) => s.cloudMentions);
  const unreadMentions = useMemo(
    () =>
      getUnreadMentionsForRooms(huddleChat, planroomChat, huddleSelf, planroomSelf, seenMentionIds, {
        cloudMentions,
      }).unreadCount,
    [huddleChat, planroomChat, huddleSelf, planroomSelf, seenMentionIds, cloudMentions],
  );

  const ordered = useMemo(() => orderActivityPanels(order), [order]);
  const items = useMemo(
    () => ordered.filter((p) => isActivityPanelVisible(vis, p.id)),
    [ordered, vis],
  );
  const groupSizes = useMemo(() => {
    if (!items.length) return [];
    if (order.length > 0) return [items.length];
    const sizes: number[] = [];
    for (let i = 0; i < items.length; i++) {
      if (i === 0 || items[i - 1]!.group !== items[i]!.group) sizes.push(1);
      else sizes[sizes.length - 1] = sizes[sizes.length - 1]! + 1;
    }
    return sizes;
  }, [items, order.length]);
  const lanePx = BUTTON_PX[buttonSize] ?? 28;
  const effectiveColumns = useMemo(
    () =>
      resolveRailColumns(columns, {
        availPx,
        groupSizes,
        buttonPx: Math.max(16, lanePx - 4) * uiScale,
      }),
    [columns, availPx, groupSizes, lanePx, uiScale],
  );
  const { orientation, availPx: measuredAvailPx } = useRail(api, ref, effectiveColumns, lanePx);
  useEffect(() => {
    setAvailPx((prev) => (Math.abs(prev - measuredAvailPx) < 1 ? prev : measuredAvailPx));
  }, [measuredAvailPx]);

  const laneLabel = orientation === "horizontal" ? "Row" : "Column";
  const hasHidden = ordered.some((p) => !isActivityPanelVisible(vis, p.id));

  const togglePanelVis = (id: string) =>
    update((s) => ({
      ...s,
      layout: {
        ...s.layout,
        activityPanels: {
          ...s.layout.activityPanels,
          [id]: !isActivityPanelVisible(s.layout.activityPanels, id),
        },
      },
    }));

  const setColumns = (n: RailColumnsSetting) =>
    update((s) => ({ ...s, layout: { ...s.layout, activityBarColumns: n } }));

  const setButtonSize = (sz: "compact" | "normal" | "large" | "xlarge" | "xxlarge") =>
    update((s) => ({ ...s, layout: { ...s.layout, activityBarButtonSize: sz } }));

  const setDockEdge = (edge: Edge) =>
    update((s) => ({ ...s, layout: { ...s.layout, activityBar: edge } }));

  const showAllPanels = () =>
    update((s) => ({ ...s, layout: { ...s.layout, activityPanels: {} } }));

  const resetActivityBarLayout = () =>
    update((s) => ({
      ...s,
      layout: {
        ...s.layout,
        activityBarColumns: "auto",
        activityBarButtonSize: "normal",
        activityPanels: {},
        activityPanelOrder: [],
      },
    }));

  const panelToggleItems: ContextMenuItem[] = ordered.map((p) => ({
    label: translatePanelTitle(locale, p.id, p.label),
    checked: isActivityPanelVisible(vis, p.id),
    disabled: !isPanelEnabled(p),
    title: !isPanelEnabled(p) ? p.reason : undefined,
    onClick: () => togglePanelVis(p.id),
  }));

  const menuItems: ContextMenuItem[] = [
    {
      label: "Auto (Fit)",
      checked: columns === "auto",
      onClick: () => setColumns("auto"),
    },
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
        checked: activityBarEdge === edge,
        onClick: () => setDockEdge(edge),
      })),
    },
    {
      label: t("bar.panels"),
      separatorBefore: true,
      onClick: () => {},
      submenu: panelToggleItems,
    },
    {
      label: t("bar.showAllPanels"),
      separatorBefore: true,
      disabled: !hasHidden,
      title: hasHidden ? undefined : "All panels are already visible",
      onClick: showAllPanels,
    },
    {
      label: t("bar.resetActivityBar"),
      onClick: resetActivityBarLayout,
    },
  ];

  const panelClasses = [
    "tools-panel",
    `tools-panel--${orientation}`,
    effectiveColumns >= 2 ? "tools-panel--multi" : "",
    effectiveColumns === 2 ? "tools-panel--cols2" : "",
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

  const [rovingIdx, setRovingIdx] = useState(0);
  const [dragPanelId, setDragPanelId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const dropPanel = (targetId: string) => {
    if (!dragPanelId || dragPanelId === targetId) return;
    const ids: string[] = ordered.map((p) => p.id);
    const from = ids.indexOf(dragPanelId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, dragPanelId);
    update((s) => ({ ...s, layout: { ...s.layout, activityPanelOrder: ids } }));
    setDragPanelId(null);
    setDragOverId(null);
  };

  const onToolbarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button.tool-btn") ?? [])];
    if (!buttons.length) return;
    const prevKeys = orientation === "horizontal" ? ["ArrowLeft"] : ["ArrowUp"];
    const nextKeys = orientation === "horizontal" ? ["ArrowRight"] : ["ArrowDown"];
    const cur = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const activeIdx = cur >= 0 ? cur : Math.min(rovingIdx, buttons.length - 1);
    let next = -1;
    if (nextKeys.includes(e.key)) next = (activeIdx + 1) % buttons.length;
    else if (prevKeys.includes(e.key)) next = (activeIdx - 1 + buttons.length) % buttons.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    if (next >= 0 && buttons[next]) {
      e.preventDefault();
      setRovingIdx(next);
      buttons[next]!.focus();
    }
  };

  return (
    <div
      ref={ref}
      className={panelClasses}
      data-testid="activity-bar"
      data-lanes={effectiveColumns}
      role="toolbar"
      aria-label={t("bar.panels")}
      aria-orientation={orientation}
      onKeyDown={onToolbarKeyDown}
      onContextMenu={bgMenu.open}
    >
      {items.map((it, idx) => {
        // Only enabled items have a working drawer, so their id is a PanelId.
        const open = isPanelEnabled(it) && shell.isPanelOpen(it.id as PanelId);
        const unread = it.id === "collaboration" ? huddleUnread + planroomUnread : 0;
        const mentionCount = it.id === "collaboration" ? unreadMentions : 0;
        const showBadge = !open && unread > 0;
        const showMentionBadge = !open && mentionCount > 0;
        const label = translatePanelTitle(locale, it.id, it.label);
        const ariaLabel = showMentionBadge
          ? `${label} (${mentionCount} mentions, ${unread} unread)`
          : showBadge
            ? `${label} (${unread} unread)`
            : label;
        const prev = idx > 0 ? items[idx - 1] : null;
        const showSep = order.length === 0 && prev !== null && prev.group !== it.group;
        return (
          <Fragment key={it.id}>
            {showSep && <div className="tool-sep" aria-hidden="true" />}
            <Tooltip content={isPanelEnabled(it) ? label : `${label} — ${it.reason}`}>
              <button
                className={`tool-btn${open ? " active" : ""}${dragPanelId === it.id ? " dragging" : ""}${dragOverId === it.id ? " drag-over" : ""}`}
                draggable
                onDragStart={(e) => {
                  setDragPanelId(it.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragPanelId && dragPanelId !== it.id) setDragOverId(it.id);
                }}
                onDragLeave={() => {
                  if (dragOverId === it.id) setDragOverId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  dropPanel(it.id);
                }}
                onDragEnd={() => {
                  setDragPanelId(null);
                  setDragOverId(null);
                }}
                tabIndex={idx === Math.min(rovingIdx, items.length - 1) ? 0 : -1}
                onFocus={() => setRovingIdx(idx)}
                onClick={() => isPanelEnabled(it) && shell.togglePanel(it.id as PanelId)}
                aria-disabled={!isPanelEnabled(it)}
                aria-pressed={open}
                aria-label={ariaLabel}
              >
                <PanelIcon id={it.id} />
                {showMentionBadge ? (
                  <span className="tool-btn-badge tool-btn-badge--mention" data-testid={`${it.id}-mention-badge`}>
                    @{mentionCount > 99 ? "99+" : mentionCount}
                  </span>
                ) : showBadge ? (
                  <span className="tool-btn-badge" data-testid={`${it.id}-unread-badge`}>
                    {unread > 99 ? "99+" : unread}
                  </span>
                ) : null}
              </button>
            </Tooltip>
          </Fragment>
        );
      })}
      <PanelMenu anchor={bgMenu.anchor} items={menuItems} onClose={bgMenu.close} />
    </div>
  );
}
