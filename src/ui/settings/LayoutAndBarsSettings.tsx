import { type Edge, type LayoutSettings } from "../../engine/settings/schema";
import { useSettingsStore } from "../../state/settingsStore";
import { Select } from "../common/Select";
import { PanelIcon } from "../icons";
import {
  isActivityPanelVisible,
  isPanelEnabled,
  orderActivityPanels,
} from "../panels/activityPanels";
import { orderToolGroups } from "../toolList";
import { COMMAND_TOOL_GROUPS, isCommandToolGroupVisible } from "../commandToolbar";

const EDGE_OPTIONS: { value: Edge; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "top", label: "Top" },
  { value: "bottom", label: "Bottom" },
];

const STARTUP_OPTIONS: { value: "none" | "pages" | "bookmarks" | "layers"; label: string }[] = [
  { value: "none", label: "None" },
  { value: "pages", label: "Pages" },
  { value: "bookmarks", label: "Bookmarks" },
  { value: "layers", label: "Layers" },
];

function useLayoutActions() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const setLayout = (p: Partial<LayoutSettings>) =>
    update((s) => ({ ...s, layout: { ...s.layout, ...p } }));
  return { settings, setLayout };
}

/** Dock positions and quick-settings bar visibility. */
export function LayoutSettingsTab() {
  const { settings, setLayout } = useLayoutActions();
  return (
    <section>
      <h4>Interface element locations</h4>
      <label className="frow"><span>Activity bar</span>
        <Select<Edge> value={settings.layout.activityBar} ariaLabel="Activity bar position"
          onChange={(v) => setLayout({ activityBar: v })} options={EDGE_OPTIONS} /></label>
      <label className="frow"><span>Panels (Pages / Bookmarks / Layers)</span>
        <Select<Edge> value={settings.layout.drawers} ariaLabel="Panels position"
          onChange={(v) => setLayout({ drawers: v })} options={EDGE_OPTIONS} /></label>
      <label className="frow"><span>Tool bar</span>
        <Select<Edge> value={settings.layout.toolbar} ariaLabel="Tool bar position"
          onChange={(v) => setLayout({ toolbar: v })} options={EDGE_OPTIONS} /></label>
      <label className="frow"><span>Quick settings bar</span>
        <Select<"top" | "bottom" | "left" | "right" | "off"> value={settings.layout.quickSettings} ariaLabel="Quick settings bar"
          onChange={(v) => setLayout({ quickSettings: v })}
          options={[
            { value: "top", label: "Top" },
            { value: "bottom", label: "Bottom" },
            { value: "left", label: "Left" },
            { value: "right", label: "Right" },
            { value: "off", label: "Off" },
          ]} /></label>
      <label className="frow"><span>Always show quick settings bar</span>
        <input type="checkbox" checked={settings.layout.quickSettingsAlways}
          onChange={(e) => setLayout({ quickSettingsAlways: e.target.checked })} /></label>
      <label className="frow"><span>Reserve its space when hidden (no layout jump)</span>
        <input type="checkbox" checked={settings.layout.quickSettingsReserveSpace}
          onChange={(e) => setLayout({ quickSettingsReserveSpace: e.target.checked })} /></label>
      <p className="hint">
        Controls where interface rails, panels, and the context-sensitive quick settings bar dock. Changes apply live.
      </p>
    </section>
  );
}

/** Toggle visibility of individual status bar widgets. */
export function StatusBarSettingsTab() {
  const { settings, setLayout } = useLayoutActions();
  return (
    <section>
      <h4>Status bar elements</h4>
      {(
        [
          ["markupList", "Markups list toggle"],
          ["viewport", "Viewport controls (page view · 1:1 · fit)"],
          ["cursorMode", "Cursor mode (Select · Pan · Text · Lasso · Zoom)"],
          ["layout", "Layout & new view"],
          ["pages", "Page navigation"],
          ["zoom", "Zoom"],
          ["snap", "Snapping on / off"],
          ["scale", "Scale"],
          ["pageSize", "Page size (8.5 × 11\", etc.)"],
          ["cursorLocation", "Cursor location (x, y)"],
          ["fileName", "Current file name"],
        ] as const
      ).map(([key, label]) => (
        <label className="frow" key={key}>
          <span>{label}</span>
          <input
            type="checkbox"
            checked={settings.layout.statusBar[key]}
            aria-label={`Show ${label} in the status bar`}
            onChange={(e) =>
              setLayout({ statusBar: { ...settings.layout.statusBar, [key]: e.target.checked } })
            }
          />
        </label>
      ))}
      <p className="hint">
        Show or hide status bar widgets. Page navigation stays centered; changes apply live.
      </p>
    </section>
  );
}

/** Toolbar layout, button sizing, group order, and per-tool visibility. */
export function ToolbarSettingsTab() {
  const { settings, setLayout } = useLayoutActions();
  const orderedGroups = orderToolGroups(settings.layout.toolGroupOrder);
  const hiddenSet = new Set(settings.layout.hiddenTools ?? []);
  const hasHidden =
    hiddenSet.size > 0 || Object.values(settings.layout.toolGroups).some((v) => v === false);

  const moveToolGroup = (id: string, dir: -1 | 1) => {
    const ids = orderedGroups.map((g) => g.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setLayout({ toolGroupOrder: ids });
  };

  const toggleHiddenTool = (toolId: string, visible: boolean) => {
    const next = new Set(hiddenSet);
    if (visible) next.delete(toolId);
    else next.add(toolId);
    setLayout({ hiddenTools: [...next] });
  };

  const showAllTools = () => setLayout({ toolGroups: {}, hiddenTools: [] });

  const resetToolbar = () =>
    setLayout({
      toolbar: "right",
      toolbarColumns: 1,
      toolbarButtonSize: "normal",
      toolGroups: {},
      toolGroupOrder: [],
      hiddenTools: [],
    });

  return (
    <section>
      <label className="frow"><span>Dock position</span>
        <Select<Edge> value={settings.layout.toolbar} ariaLabel="Tool bar dock position"
          onChange={(v) => setLayout({ toolbar: v })} options={EDGE_OPTIONS} /></label>
      <label className="frow"><span>Columns / Rows</span>
        <Select<"1" | "2" | "3"> value={String(settings.layout.toolbarColumns) as "1" | "2" | "3"} ariaLabel="Tool bar columns"
          onChange={(v) => setLayout({ toolbarColumns: v === "3" ? 3 : v === "2" ? 2 : 1 })}
          options={[
            { value: "1", label: "1 (single)" },
            { value: "2", label: "2 (wide)" },
            { value: "3", label: "3 (compact grid)" },
          ]} /></label>
      <label className="frow"><span>Button size</span>
        <Select<"compact" | "normal" | "large" | "xlarge" | "xxlarge">
          value={settings.layout.toolbarButtonSize}
          ariaLabel="Tool bar button size"
          onChange={(v) => setLayout({ toolbarButtonSize: v })}
          options={[
            { value: "compact", label: "Compact" },
            { value: "normal", label: "Standard" },
            { value: "large", label: "Large" },
            { value: "xlarge", label: "Extra Large" },
            { value: "xxlarge", label: "Jumbo" },
          ]}
        /></label>
      <div className="btn-row" style={{ marginBottom: 10 }}>
        <button type="button" className="tool" disabled={!hasHidden} onClick={showAllTools}>
          Show All Tools
        </button>
        <button type="button" className="tool" onClick={resetToolbar}>
          Reset Toolbar Layout
        </button>
      </div>

      <h4>Toolbar groups</h4>
      {orderedGroups.map((g, i, arr) => (
        <div className="frow" key={g.id}>
          <span>{g.label}</span>
          <span className="act-reorder">
            <button type="button" className="act-move" aria-label={`Move ${g.label} up`}
              disabled={i === 0} onClick={() => moveToolGroup(g.id, -1)}>↑</button>
            <button type="button" className="act-move" aria-label={`Move ${g.label} down`}
              disabled={i === arr.length - 1} onClick={() => moveToolGroup(g.id, 1)}>↓</button>
            <input
              type="checkbox"
              aria-label={`Show ${g.label} on the toolbar`}
              checked={settings.layout.toolGroups[g.id] !== false}
              onChange={(e) =>
                setLayout({
                  toolGroups: { ...settings.layout.toolGroups, [g.id]: e.target.checked },
                })
              }
            />
          </span>
        </div>
      ))}
      <p className="hint">Show, hide, and reorder each tool group on the toolbar.</p>

      <h4>Command toolbars</h4>
      {COMMAND_TOOL_GROUPS.map((g) => (
        <label className="frow" key={g.id}>
          <span>{g.label}</span>
          <input
            type="checkbox"
            aria-label={`Show ${g.label} on the toolbar`}
            checked={isCommandToolGroupVisible(settings.layout.commandToolGroups, g)}
            onChange={(e) =>
              setLayout({
                commandToolGroups: {
                  ...(settings.layout.commandToolGroups ?? {}),
                  [g.id]: e.target.checked,
                },
              })
            }
          />
        </label>
      ))}
      <p className="hint">Show extra toolbar sets for Edit, Document, View, and Review commands.</p>

      <h4>Individual tools</h4>
      {orderedGroups.map((g) => (
        <div key={g.id} style={{ marginBottom: 8 }}>
          <div className="hint" style={{ marginBottom: 4 }}>{g.label}</div>
          {g.tools.map((tool) => (
            <label className="frow" key={tool.id}>
              <span>{tool.label}</span>
              <input
                type="checkbox"
                aria-label={`Show ${tool.label} tool`}
                checked={!hiddenSet.has(tool.id)}
                onChange={(e) => toggleHiddenTool(tool.id, e.target.checked)}
              />
            </label>
          ))}
        </div>
      ))}
    </section>
  );
}

/** Activity bar startup drawer and panel visibility/order. */
export function ActivityBarSettingsTab() {
  const { settings, setLayout } = useLayoutActions();
  const moveActivityPanel = (id: string, dir: -1 | 1) => {
    const ids = orderActivityPanels(settings.layout.activityPanelOrder).map((p) => p.id);
    const i = ids.indexOf(id as (typeof ids)[number]);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setLayout({ activityPanelOrder: ids });
  };

  return (
    <section>
      <label className="frow"><span>Open on startup</span>
        <Select<"none" | "pages" | "bookmarks" | "layers">
          value={settings.layout.startupPanel} ariaLabel="Panel to open on startup"
          onChange={(v) => setLayout({ startupPanel: v })} options={STARTUP_OPTIONS} /></label>
      <p className="hint">Which drawer opens automatically when the app launches.</p>

      <label className="frow"><span>Columns</span>
        <Select<"1" | "2" | "3">
          value={String(settings.layout.activityBarColumns) as "1" | "2" | "3"}
          ariaLabel="Activity bar columns"
          onChange={(v) => setLayout({ activityBarColumns: v === "3" ? 3 : v === "2" ? 2 : 1 })}
          options={[
            { value: "1", label: "1 (single)" },
            { value: "2", label: "2 (wide)" },
            { value: "3", label: "3 (compact grid)" },
          ]}
        />
      </label>
      <label className="frow"><span>Button size</span>
        <Select<"compact" | "normal" | "large" | "xlarge" | "xxlarge">
          value={settings.layout.activityBarButtonSize}
          ariaLabel="Activity bar button size"
          onChange={(v) => setLayout({ activityBarButtonSize: v })}
          options={[
            { value: "compact", label: "Compact" },
            { value: "normal", label: "Standard" },
            { value: "large", label: "Large" },
            { value: "xlarge", label: "Extra Large" },
            { value: "xxlarge", label: "Jumbo" },
          ]}
        />
      </label>

      <h4>Panels</h4>
      {orderActivityPanels(settings.layout.activityPanelOrder).map((p, i, arr) => (
        <div className="frow" key={p.id}>
          <span className="act-panel-name">
            <PanelIcon id={p.id} />
            {p.label}
            {!isPanelEnabled(p) && <span className="hint"> — {p.reason}</span>}
          </span>
          <span className="act-reorder">
            <button type="button" className="act-move" aria-label={`Move ${p.label} up`}
              disabled={i === 0} onClick={() => moveActivityPanel(p.id, -1)}>↑</button>
            <button type="button" className="act-move" aria-label={`Move ${p.label} down`}
              disabled={i === arr.length - 1} onClick={() => moveActivityPanel(p.id, 1)}>↓</button>
            <input
              type="checkbox"
              aria-label={`Show ${p.label} on the activity bar`}
              checked={isActivityPanelVisible(settings.layout.activityPanels, p.id)}
              onChange={(e) =>
                setLayout({
                  activityPanels: {
                    ...settings.layout.activityPanels,
                    [p.id]: e.target.checked,
                  },
                })
              }
            />
          </span>
        </div>
      ))}
      <p className="hint">
        Show, hide, and reorder activity bar panels. Hidden panels remain under Window ▸ Panels.
      </p>
    </section>
  );
}
