import { useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import { applySettingsSearch, queryTerms, SUB_ATTR } from "./settingsSearch";
import { Toggle } from "./common/Toggle";
import { BACKGROUND_CHECK_HINT, DESKTOP_ONLY_COLLAB } from "./huddles/huddlesModel";
import { HuddleCacheSettings } from "./huddles/HuddleCacheSettings";
import { ACTIVITY_PANELS, isPanelVisible } from "./panels/activityPanels";
import { LicensePanel } from "../licensing/ui/LicensePanel";
import { redlineHost } from "../licensing/redlineHost";
import { UpdatesSettings } from "../updater/ui/UpdatesSettings";
import {
  DEFAULT_SETTINGS,
  parseSettings,
  type AppSettings,
  type DimensionStyle,
  type SignatureSettings,
  type StyleDefaults,
  type TextDefaults,
  type Units,
  type UserSettings,
} from "../engine/settings/schema";
import { useSettingsStore } from "../state/settingsStore";
import { toggleSnapKind } from "../engine/settings/snapToggle";
import { DocusignSettings } from "./settings/DocusignSettings";
import { ProfilesSettings } from "./settings/ProfilesSettings";
import { StatusesSettings, ColumnsSettings } from "./settings/StatusesAndColumnsSettings";
import { ThemeSettings } from "./settings/ThemeSettings";
import { StampsSettings } from "./settings/StampsSettings";
import {
  ActivityBarSettingsTab,
  LayoutSettingsTab,
  StatusBarSettingsTab,
  ToolbarSettingsTab,
} from "./settings/LayoutAndBarsSettings";
import { AiSettingsTab, McpSettingsTab } from "./settings/AiAndMcpSettings";
import {
  pickOpenJson,
  pickSaveJson,
  readTextFile,
  writeTextFile,
} from "../ipc/commands";
import { Select } from "./common/Select";
import { ScalesSettings } from "./settings/ScalesSettings";
import { ShortcutsSettings } from "./settings/ShortcutsSettings";
import { SYMBOL_GROUPS } from "../engine/symbols/symbols";
import { TAKEOFF_GROUPS } from "../engine/toolbox/takeoffCatalog";
import { orderByKeys, setMaxRecents, toolBelongsToPanel } from "../engine/toolbox/toolbox";
import { confirmAction } from "../state/confirmStore";
import { TOOL_DEFAULT_LINE_STYLE_OPTS } from "./lineStyles";
import { FontPicker } from "./FontPicker";

/**
 * Two-level settings nav: top-level groups in the left rail, each with a strip of
 * sub-tabs. The content blocks below are keyed by sub-tab name (unique across the
 * whole tree).
 */
const SETTINGS_GROUPS: { group: string; subs: readonly string[] }[] = [
  { group: "General", subs: ["General", "Profiles", "Shortcuts", "Updates", "License", "About"] },
  { group: "Interface", subs: ["Theme", "Layout", "Toolbar", "Activity Bar", "Status Bar"] },
  { group: "Defaults", subs: ["Drawing", "Text", "Dimensions", "Units", "Measurement", "Scales", "Selection", "Grid & Snap", "Sketch to Scale"] },
  { group: "Tools", subs: ["Takeoff Hanger", "Stamp Collection", "Stamps", "Statuses", "Columns", "Signature"] },
  { group: "Connections", subs: ["AI", "MCP", "Collaboration", "Server"] },
  { group: "Advanced", subs: ["Developer"] },
];

export function SettingsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const setSettings = useSettingsStore((s) => s.setSettings);
  // Two-level nav: the active top-level group + the active sub-tab within it.
  const [group, setGroup] = useState<string>("General");
  const [sub, setSub] = useState<string>("General");
  /**
   * Search (owner, 2026-10-03). While a query is typed EVERY tab's content is rendered and
   * `settingsSearch.ts` hides the rows that do not match — see that file for why there is no
   * index of setting names. `is(name)` is what each tab's block asks instead of `sub === name`.
   */
  const [query, setQuery] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const terms = useMemo(() => queryTerms(query), [query]);
  const searching = terms.length > 0;
  const is = (name: string) => searching || sub === name;
  const groupOf = (name: string) => SETTINGS_GROUPS.find((g) => g.subs.includes(name))?.group ?? "";
  const goToSub = (name: string) => {
    setQuery("");
    setGroup(groupOf(name));
    setSub(name);
  };
  /** The heading over a tab's matches — and the way back to that tab. Nothing when not searching. */
  const tabHeading = (name: string) =>
    searching ? (
      <button type="button" className="settings-hit-sub" {...{ [SUB_ATTR]: `${groupOf(name)} ▸ ${name}` }} onClick={() => goToSub(name)} title="Open this tab">
        {groupOf(name)} ▸ {name}
      </button>
    ) : null;
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** Tabs with something showing, while searching — 0 is said in words. */
  const [hits, setHits] = useState<number | null>(null);
  // ⚠ After EVERY render, not on [terms]: a control changed from the results re-renders its
  // row, and React may add rows the last pass never saw. It only sets an attribute.
  useLayoutEffect(() => {
    const root = bodyRef.current;
    if (!root) return;
    const n = applySettingsSearch(root, terms);
    setHits((h) => (searching ? (h === n ? h : n) : null));
  });
  // The box has the keyboard when Settings opens: "type what you are looking for".
  useEffect(() => {
    if (open) setTimeout(() => searchRef.current?.focus(), 0);
    else {
      setQuery("");
      setImportError(null);
    }
  }, [open]);

  const selectGroup = (name: string) => {
    const grp = SETTINGS_GROUPS.find((x) => x.group === name);
    if (!grp) return;
    setGroup(name);
    setSub(grp.subs[0]);
  };
  /* Is the Huddles panel in this build? Not in the browser build on beta/rc/release. */
  const huddlesHere = ACTIVITY_PANELS.some((p) => p.id === "collaboration" && isPanelVisible(p));
  const rawSubs = SETTINGS_GROUPS.find((x) => x.group === group)?.subs ?? [];
  // The Tools group's sub-tabs are user-reorderable (drag), persisted to
  // layout.toolsSubOrder; every other group keeps its natural order.
  const groupSubs = group === "Tools" ? orderByKeys(rawSubs, (s) => s, settings.layout.toolsSubOrder) : rawSubs;
  const [dragSub, setDragSub] = useState<string | null>(null);
  const dropSubBefore = (target: string) => {
    if (!dragSub || dragSub === target) return;
    const order = orderByKeys(rawSubs, (s) => s, settings.layout.toolsSubOrder);
    const without = order.filter((s) => s !== dragSub);
    const at = without.indexOf(target);
    without.splice(at, 0, dragSub);
    update((s) => ({ ...s, layout: { ...s.layout, toolsSubOrder: without } }));
    setDragSub(null);
  };

  // Snapshot settings when the panel opens, so Cancel can revert.
  const snapshotRef = useRef<{ settings: UserSettings } | null>(null);
  useEffect(() => {
    if (open) {
      snapshotRef.current = { settings: useSettingsStore.getState().settings };
    }
  }, [open]);

  if (!open) return null;

  const cancel = () => {
    const snap = snapshotRef.current;
    if (snap) {
      useSettingsStore.getState().setSettings(snap.settings);
    }
    onClose();
  };

  const g = settings.toolDefaults.global;
  const t = settings.text;
  const d = settings.dimension;
  const sig = settings.signature;
  const u = settings.units;

  const setGlobal = (p: Partial<StyleDefaults>) =>
    update((s) => ({ ...s, toolDefaults: { ...s.toolDefaults, global: { ...s.toolDefaults.global, ...p } } }));
  // Effective measurement style = global merged with the `measure` override.
  const em = { ...g, ...settings.toolDefaults.measure } as StyleDefaults;
  const setMeasure = (p: Partial<StyleDefaults>) =>
    update((s) => ({ ...s, toolDefaults: { ...s.toolDefaults, measure: { ...s.toolDefaults.measure, ...p } } }));
  const setText = (p: Partial<TextDefaults>) => update((s) => ({ ...s, text: { ...s.text, ...p } }));
  const setDim = (p: Partial<DimensionStyle>) => update((s) => ({ ...s, dimension: { ...s.dimension, ...p } }));
  const setSig = (p: Partial<SignatureSettings>) => update((s) => ({ ...s, signature: { ...s.signature, ...p } }));
  const setUnits = (p: Partial<Units>) => update((s) => ({ ...s, units: { ...s.units, ...p } }));
  const setApp = (p: Partial<AppSettings>) => update((s) => ({ ...s, app: { ...s.app, ...p } }));
  const setBehavior = (p: Partial<UserSettings["behavior"]>) =>
    update((s) => ({ ...s, behavior: { ...s.behavior, ...p } }));
  type ToolPanelKey = "toolbox" | "stampCollection";
  const setToolbox = (p: Partial<UserSettings["toolbox"]>) =>
    update((s) => ({ ...s, toolbox: { ...s.toolbox, ...p } }));
  const setStampCollection = (p: Partial<UserSettings["stampCollection"]>) =>
    update((s) => ({ ...s, stampCollection: { ...s.stampCollection, ...p } }));
  const setPanelPrefs = (panel: ToolPanelKey, p: Partial<UserSettings["toolbox"]>) =>
    panel === "toolbox" ? setToolbox(p) : setStampCollection(p);
  const togglePanelSection = (panel: ToolPanelKey, key: string) =>
    update((s) => {
      const cur = s[panel].hiddenSections;
      const hidden = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
      return { ...s, [panel]: { ...s[panel], hiddenSections: hidden } };
    });
  // Reorder a panel's catalog categories (up/down over the current display order).
  const moveCategory = (panel: ToolPanelKey, cats: { key: string; label: string }[], key: string, dir: -1 | 1) => {
    const keys = orderByKeys(cats, (c) => c.key, settings[panel].categoryOrder).map((c) => c.key);
    const i = keys.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= keys.length) return;
    [keys[i], keys[j]] = [keys[j], keys[i]];
    setPanelPrefs(panel, { categoryOrder: keys });
  };
  const HANGER_CATEGORIES = [
    { key: "default", label: "Default Tools" },
    ...TAKEOFF_GROUPS.map((g) => ({ key: `tko-${g.group}`, label: g.label })),
  ];
  const STAMP_CATEGORIES = SYMBOL_GROUPS.map((g) => ({ key: `sym-${g.group}`, label: g.label }));
  const removeCustomTool = (id: string) =>
    update((s) => ({ ...s, customTools: s.customTools.filter((t) => t.id !== id) }));

  /** Settings body shared by the Takeoff Hanger + Stamp Collection subs: view /
   *  size, category show-hide + reorder, and the panel's saved-tool list. */
  const renderToolPanelSettings = (
    panel: ToolPanelKey,
    cats: { key: string; label: string }[],
    cfg: { toolWord: string; addPath: string; symbolOnly: boolean; hasRecents?: boolean },
  ) => {
    const prefs = settings[panel];
    const orderedCats = orderByKeys(cats, (c) => c.key, prefs.categoryOrder);
    const owned = settings.customTools.filter((t) =>
      toolBelongsToPanel(t, cfg.symbolOnly ? "stampCollection" : "toolbox"),
    );
    return (
      <section>
        <label className="frow"><span>Default view</span>
          <Select<"symbol" | "detail">
            value={prefs.view}
            ariaLabel={`${cfg.toolWord} view`}
            onChange={(v) => setPanelPrefs(panel, { view: v })}
            options={[
              { value: "detail", label: "Detail (named rows)" },
              { value: "symbol", label: "Symbol (swatches)" },
            ]}
          /></label>
        <label className="frow"><span>{cfg.toolWord} size</span>
          <input type="number" min={20} max={64} step={2} value={prefs.iconSize}
            onChange={(e) => setPanelPrefs(panel, { iconSize: Math.max(20, Math.min(64, Number(e.target.value) || 32)) })}
          /></label>
        {/* §1826 Maximum Recents. ⚠ Rendered for the Takeoff Hanger ONLY — it is
            the one panel with a Recent Tools set, so on Stamp Collection this
            would be a control that governs nothing the user can see. ⚠ Goes
            through `setMaxRecents`, not `setPanelPrefs`, because lowering the cap
            has to trim the list already on screen. */}
        {cfg.hasRecents && (
          <label className="frow"><span>Maximum Recents</span>
            <input type="number" min={1} max={50} step={1} value={settings.toolbox.maxRecents}
              onChange={(e) => setMaxRecents(Number(e.target.value) || 12)}
            /></label>
        )}
        <h4>Categories</h4>
        <p className="hint">Show, hide, and reorder each catalog category. My {cfg.toolWord}s always show.</p>
        {orderedCats.map((sec, i, arr) => (
          <div className="frow" key={sec.key}>
            <span>{sec.label}</span>
            <span className="act-reorder">
              <button type="button" className="act-move" aria-label={`Move ${sec.label} up`}
                disabled={i === 0} onClick={() => moveCategory(panel, cats, sec.key, -1)}>↑</button>
              <button type="button" className="act-move" aria-label={`Move ${sec.label} down`}
                disabled={i === arr.length - 1} onClick={() => moveCategory(panel, cats, sec.key, 1)}>↓</button>
              <input type="checkbox" aria-label={`Show ${sec.label}`}
                checked={!prefs.hiddenSections.includes(sec.key)}
                onChange={() => togglePanelSection(panel, sec.key)} />
            </span>
          </div>
        ))}
        <h4>My {cfg.toolWord}s</h4>
        <p className="hint">
          {owned.length
            ? `${owned.length} saved. Add more from the ${cfg.addPath}. They travel with this settings template.`
            : `No saved ${cfg.toolWord.toLowerCase()}s yet — ${cfg.addPath}. They travel with this settings template.`}
        </p>
        {owned.map((t) => (
          <label className="frow" key={t.id}>
            <span>{t.name} <span className="hint">· {t.baseTool}</span></span>
            <button className="tool danger" onClick={() => removeCustomTool(t.id)}>Remove</button>
          </label>
        ))}
      </section>
    );
  };

  const doReset = async () => {
    if (
      await confirmAction({
        message:
          "Reset ALL settings to their defaults? This replaces your customizations. You can still Cancel to undo before closing.",
        confirmLabel: "Reset",
      })
    ) {
      setSettings(DEFAULT_SETTINGS);
    }
  };

  const doExport = async () => {
    const path = await pickSaveJson("amalgative-settings.json");
    if (!path) return;
    await writeTextFile(path, JSON.stringify(useSettingsStore.getState().settings, null, 2));
  };
  const doImport = async () => {
    setImportError(null);
    const path = await pickOpenJson();
    if (!path) return;
    try {
      setSettings(parseSettings(JSON.parse(await readTextFile(path))));
    } catch (e) {
      setImportError(
        e instanceof Error ? `Could not import settings: ${e.message}` : "Could not import settings — invalid JSON file.",
      );
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>Settings template</strong>
          <input
            ref={searchRef}
            type="search"
            className="settings-search"
            placeholder="Search settings"
            aria-label="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // The first Escape clears the search; only an empty box lets it reach the dialog.
              if (e.key === "Escape" && query) {
                e.stopPropagation();
                setQuery("");
              }
            }}
          />
        </header>

        <div className="modal-main">
          <nav className="tabbar-v">
            {SETTINGS_GROUPS.map((grp) => (
              <button
                key={grp.group}
                className={`tab${group === grp.group && !searching ? " active" : ""}`}
                onClick={() => {
                  setQuery("");
                  selectGroup(grp.group);
                }}
              >
                {grp.group}
              </button>
            ))}
          </nav>

          <div className="modal-body" ref={bodyRef}>
            {searching && hits === 0 && (
              <p className="hint" data-settings-nohits>
                No setting matches “{query.trim()}”.
              </p>
            )}
            {groupSubs.length > 1 && !searching && (
              <nav className="subtabbar" role="tablist" aria-label="Settings section">
                {groupSubs.map((name) => {
                  const reorderable = group === "Tools";
                  return (
                    <button
                      key={name}
                      role="tab"
                      aria-selected={sub === name}
                      className={`subtab${sub === name ? " active" : ""}${dragSub === name ? " dragging" : ""}`}
                      onClick={() => setSub(name)}
                      draggable={reorderable}
                      onDragStart={reorderable ? () => setDragSub(name) : undefined}
                      onDragOver={reorderable ? (e) => e.preventDefault() : undefined}
                      onDrop={reorderable ? () => dropSubBefore(name) : undefined}
                      onDragEnd={reorderable ? () => setDragSub(null) : undefined}
                      title={reorderable ? "Drag to reorder" : undefined}
                    >
                      {name}
                    </button>
                  );
                })}
              </nav>
            )}
            {tabHeading("General")}
            {is("General") && (
              <section>
                <label className="frow">
                  <span>Return to Select after drawing</span>
                  <input
                    type="checkbox"
                    checked={settings.behavior.revertToSelectAfterDraw}
                    onChange={(e) => setBehavior({ revertToSelectAfterDraw: e.target.checked })}
                  />
                </label>
                {/* §543. ⚠ The FEATURE is the toggle — it is named "Always Show
                    Reply Indicators" — so shipping the badge without a way to
                    turn it off would be building half the spec line. */}
                <label className="frow">
                  <span>Always show reply indicators</span>
                  <input
                    type="checkbox"
                    checked={settings.behavior.alwaysShowReplyIndicators}
                    onChange={(e) => setBehavior({ alwaysShowReplyIndicators: e.target.checked })}
                  />
                </label>
                <p className="hint">
                  Mark markups carrying a comment thread on the sheet, with a reply count you can
                  hover to preview. View-only — never saved into the file.
                </p>
                <label className="frow">
                  <span>Mouse-wheel zoom speed ({settings.behavior.wheelZoomSpeed.toFixed(2)}×)</span>
                  <input
                    type="range"
                    min={0.25}
                    max={20}
                    step={0.25}
                    value={settings.behavior.wheelZoomSpeed}
                    onChange={(e) => setBehavior({ wheelZoomSpeed: Number(e.target.value) })}
                  />
                </label>
                <label className="frow">
                  <span>Zoom on plain wheel (no Ctrl/Cmd)</span>
                  <input
                    type="checkbox"
                    checked={settings.behavior.wheelZoomNoModifier}
                    onChange={(e) => setBehavior({ wheelZoomNoModifier: e.target.checked })}
                  />
                </label>
                <p className="hint">
                  Higher zoom speed magnifies faster per wheel notch. With “zoom on plain wheel”
                  off, the wheel pans and Ctrl/Cmd+wheel zooms.
                </p>
                <label className="frow">
                  <span>Document auto-save (seconds, 0 = off)</span>
                  <input
                    type="number"
                    min={0}
                    max={600}
                    step={1}
                    value={settings.app.autoSaveInterval}
                    onChange={(e) => setApp({ autoSaveInterval: Number(e.target.value) })}
                  />
                </label>
                <p className="hint">
                  Auto-saves the open document (.amed) on this interval; 0 disables it
                  (manual save only). Your settings always save instantly regardless.
                </p>

                <h4>Template</h4>
                <div className="frow">
                  <span>Settings file</span>
                  <span className="btn-row">
                    <button className="tool" onClick={doExport}>Export…</button>
                    <button className="tool" onClick={doImport}>Import…</button>
                  </span>
                </div>
                {importError && <p className="pnl-note err" role="alert">{importError}</p>}
                <p className="hint">Reset to defaults lives under Advanced ▸ Developer.</p>
              </section>
            )}

            {tabHeading("Profiles")}
            {is("Profiles") && <ProfilesSettings />}

            {tabHeading("Statuses")}
            {is("Statuses") && <StatusesSettings />}

            {tabHeading("Columns")}
            {is("Columns") && <ColumnsSettings />}

            {tabHeading("Theme")}
            {is("Theme") && <ThemeSettings />}

            {tabHeading("Layout")}
            {is("Layout") && <LayoutSettingsTab />}

            {tabHeading("Status Bar")}
            {is("Status Bar") && <StatusBarSettingsTab />}

            {tabHeading("Toolbar")}
            {is("Toolbar") && <ToolbarSettingsTab />}

            {tabHeading("Activity Bar")}
            {is("Activity Bar") && <ActivityBarSettingsTab />}

            {tabHeading("AI")}
            {is("AI") && <AiSettingsTab open={open} />}

            {tabHeading("MCP")}
            {is("MCP") && <McpSettingsTab />}

            {tabHeading("Units")}
            {is("Units") && (
              <section>
                <label className="frow"><span>Measurement system</span>
                  <Select<Units["system"]> value={u.system} ariaLabel="Measurement system"
                    onChange={(v) => setUnits({ system: v })}
                    options={[{ value: "imperial", label: "Imperial" }, { value: "metric", label: "Metric" }, { value: "pixel", label: "Pixel" }]} /></label>
                <label className="frow"><span>Imperial format</span>
                  <Select<Units["imperialUnit"]> value={u.imperialUnit} ariaLabel="Imperial format"
                    onChange={(v) => setUnits({ imperialUnit: v })}
                    options={[{ value: "feet-inches", label: "Feet + inches (12'-6\")" }, { value: "inches", label: "Inches" }, { value: "feet-decimal", label: "Decimal feet" }]} /></label>
                <label className="frow"><span>Metric unit</span>
                  <Select<Units["metricUnit"]> value={u.metricUnit} ariaLabel="Metric unit"
                    onChange={(v) => setUnits({ metricUnit: v })}
                    options={[{ value: "millimeter", label: "Millimeters" }, { value: "centimeter", label: "Centimeters" }, { value: "meter", label: "Meters" }, { value: "kilometer", label: "Kilometers" }]} /></label>
                <label className="frow"><span>Fraction precision</span>
                  <Select<string> value={String(u.fractionalPrecision)} ariaLabel="Fraction precision"
                    onChange={(v) => setUnits({ fractionalPrecision: Number(v) as Units["fractionalPrecision"] })}
                    options={[2, 4, 8, 16, 32, 64].map((d) => ({ value: String(d), label: `1/${d}"` }))} /></label>
                <label className="frow"><span>Decimal places</span>
                  <input type="number" min={0} max={6} value={u.decimalPlaces}
                    onChange={(e) => setUnits({ decimalPlaces: Math.max(0, Math.min(6, Number(e.target.value) || 0)) })} /></label>
                <label className="frow"><span>Show unit symbols</span>
                  <input type="checkbox" checked={u.showUnits} onChange={(e) => setUnits({ showUnits: e.target.checked })} /></label>
                <p className="hint">
                  Defaults for the measurement/takeoff engine (Phase 2). Fraction precision applies
                  to Feet + inches; decimal places to decimal &amp; metric styles.
                </p>
              </section>
            )}

            {tabHeading("Drawing")}
            {is("Drawing") && (
              <section>
                <p className="hint">Default style for new drawing markups (shapes, lines, pen).</p>
                <label className="frow"><span>Stroke color</span>
                  <input type="color" value={g.strokeColor} onChange={(e) => setGlobal({ strokeColor: e.target.value })} /></label>
                <label className="frow"><span>Stroke width (pt)</span>
                  <input type="number" min={0.25} step={0.25} value={g.strokeWidth} onChange={(e) => setGlobal({ strokeWidth: Number(e.target.value) })} /></label>
                <label className="frow"><span>Line style</span>
                  <Select<StyleDefaults["lineStyle"]> value={g.lineStyle} ariaLabel="Line style"
                    onChange={(v) => setGlobal({ lineStyle: v })}
                    options={TOOL_DEFAULT_LINE_STYLE_OPTS} /></label>
                <label className="frow"><span>Stroke opacity</span>
                  <input type="range" min={0} max={1} step={0.05} value={g.strokeOpacity} onChange={(e) => setGlobal({ strokeOpacity: Number(e.target.value) })} /></label>
                <label className="frow"><span>Fill</span>
                  <input type="checkbox" checked={g.fillColor !== null} onChange={(e) => setGlobal({ fillColor: e.target.checked ? "#ffff00" : null })} /></label>
                {g.fillColor !== null && (
                  <label className="frow"><span>Fill color</span>
                    <input type="color" value={g.fillColor} onChange={(e) => setGlobal({ fillColor: e.target.value })} /></label>
                )}
              </section>
            )}

            {tabHeading("Measurement")}
            {is("Measurement") && (
              <section>
                <h4>Measurement tools</h4>
                <p className="hint">
                  Defaults for takeoff markups (length, area, count, …) so they read distinctly
                  from annotations. Unset fields inherit the drawing defaults.
                </p>
                <label className="frow"><span>Stroke color</span>
                  <input type="color" value={em.strokeColor} onChange={(e) => setMeasure({ strokeColor: e.target.value })} /></label>
                <label className="frow"><span>Stroke width (pt)</span>
                  <input type="number" min={0.25} step={0.25} value={em.strokeWidth} onChange={(e) => setMeasure({ strokeWidth: Number(e.target.value) })} /></label>
                <label className="frow"><span>Line style</span>
                  <Select<StyleDefaults["lineStyle"]> value={em.lineStyle} ariaLabel="Measurement line style"
                    onChange={(v) => setMeasure({ lineStyle: v })}
                    options={TOOL_DEFAULT_LINE_STYLE_OPTS} /></label>
                <label className="frow"><span>Stroke opacity</span>
                  <input type="range" min={0} max={1} step={0.05} value={em.strokeOpacity} onChange={(e) => setMeasure({ strokeOpacity: Number(e.target.value) })} /></label>
                <label className="frow"><span>Fill (area)</span>
                  <input type="checkbox" checked={em.fillColor !== null} onChange={(e) => setMeasure({ fillColor: e.target.checked ? "#1e88e5" : null })} /></label>
                {em.fillColor !== null && (
                  <label className="frow"><span>Fill color</span>
                    <input type="color" value={em.fillColor} onChange={(e) => setMeasure({ fillColor: e.target.value })} /></label>
                )}
              </section>
            )}

            {tabHeading("Scales")}
            {is("Scales") && <ScalesSettings />}

            {tabHeading("Selection")}
            {is("Selection") && (
              <section>
                <h4>Marquee (rubber-band) select</h4>
                <p className="hint">
                  Drag on empty space with the Select tool to rubber-band select. By default
                  left→right selects only fully-enclosed markups (window); right→left selects
                  anything the box touches (crossing). Flip to swap those.
                </p>
                <label className="frow"><span>Window box colour (fully enclosed)</span>
                  <input type="color" value={settings.behavior.marqueeWindowColor}
                    onChange={(e) => setBehavior({ marqueeWindowColor: e.target.value })} /></label>
                <label className="frow"><span>Crossing box colour (anything touched)</span>
                  <input type="color" value={settings.behavior.marqueeCrossingColor}
                    onChange={(e) => setBehavior({ marqueeCrossingColor: e.target.value })} /></label>
                <label className="frow"><span>Flip drag direction (right→left = window)</span>
                  <input type="checkbox" checked={settings.behavior.marqueeFlip}
                    onChange={(e) => setBehavior({ marqueeFlip: e.target.checked })} /></label>
              </section>
            )}

            {tabHeading("Grid & Snap")}
            {is("Grid & Snap") && (
              <section>
                <h4>Grid</h4>
                <p className="hint">
                  The grid is a view aid drawn on the sheet — it never exports or prints.
                  Showing it and snapping to it are independent, so you can snap to an
                  invisible grid or show one purely as a visual reference. Spacing is paper
                  size, not drawing scale.
                </p>
                <label className="frow"><span>Show grid</span>
                  <input type="checkbox" checked={settings.behavior.showGrid}
                    onChange={(e) => setBehavior({ showGrid: e.target.checked })} /></label>
                <label className="frow"><span>Grid spacing</span>
                  <Select value={String(settings.behavior.gridSpacing)} ariaLabel="Grid spacing"
                    onChange={(v) => setBehavior({ gridSpacing: Number(v) })}
                    options={[
                      { value: "18", label: "1/4 in" },
                      { value: "36", label: "1/2 in" },
                      { value: "72", label: "1 in" },
                      { value: "14.17", label: "5 mm" },
                      { value: "28.35", label: "10 mm" },
                    ]} /></label>

                <h4>Snapping</h4>
                <p className="hint">
                  Snapping nudges new and moved geometry onto meaningful positions. Hold
                  <strong> Alt</strong> during a drag to ignore it for that one gesture.
                  Markup points win over the grid when both are in range.
                </p>
                <label className="frow"><span>Snap to grid</span>
                  <input type="checkbox" checked={settings.behavior.snapToGrid}
                    onChange={() => setBehavior(toggleSnapKind(settings.behavior, "grid"))} /></label>
                <label className="frow"><span>Snap to markups (ends · midpoints · centres · corners)</span>
                  <input type="checkbox" checked={settings.behavior.snapToMarkup}
                    onChange={() => setBehavior(toggleSnapKind(settings.behavior, "markup"))} /></label>
                <label className="frow"><span>Snap to PDF content (the drawing's own line ends and corners)</span>
                  <input type="checkbox" checked={settings.behavior.snapToContent}
                    onChange={() => setBehavior(toggleSnapKind(settings.behavior, "content"))} /></label>
                <p className="hint">
                  Content points are extracted from the sheet the first time you need them,
                  then cached per page — the first snap after opening a dense sheet may lag a
                  moment. A scanned (image-only) sheet has no vector geometry to offer.
                </p>
                <label className="frow"><span>Snap distance (screen pixels)</span>
                  <input type="number" min={2} max={40} step={1}
                    value={settings.behavior.snapTolerance}
                    onChange={(e) => setBehavior({ snapTolerance: Math.max(2, Number(e.target.value) || 10) })} /></label>
                <p className="hint">
                  Measured on screen, not on the sheet, so snapping behaves the same at every
                  zoom level instead of getting grabbier as you zoom out.
                </p>

              </section>
            )}

            {tabHeading("Sketch to Scale")}
            {is("Sketch to Scale") && (
              <section>
                <p className="hint">
                  Draw to exact dimensions by typing them. With a drawing tool mid-gesture, type a
                  length — <strong>12'-6"</strong>, <strong>10.5'</strong>, <strong>400mm</strong> — an
                  angle like <strong>@45</strong>, an offset like <strong>@10,5</strong>, or both
                  (<strong>12'-6" @30</strong>). A field opens beside the point you are drawing from;
                  Enter commits the exact next point and Escape closes it. The field shows the unit a
                  bare number means, and echoes what it understood before you commit.
                </p>
                <h4>Ortho</h4>
                <p className="hint">
                  Ortho constrains a typed segment to the nearest quarter turn, so a run of walls
                  stays square without aiming. Hold <strong>Shift</strong> to invert it for one
                  segment — with ortho off Shift constrains, and with ortho on Shift frees the angle,
                  so the mode is never something you have to come back here to escape. The field
                  shows which way it is set while you type, and can toggle it without losing what you
                  have typed.
                </p>
                <label className="frow"><span>Ortho (constrain typed segments to 90°)</span>
                  <input type="checkbox" checked={settings.sketchToScale.ortho}
                    onChange={(e) => update((st) => ({ ...st, sketchToScale: { ...st.sketchToScale, ortho: e.target.checked } }))} /></label>
              </section>
            )}

            {tabHeading("Text")}
            {is("Text") && (
              <section>
                <label className="frow"><span>Font</span>
                  {/* §62.2 — the same picker as Properties, over the computer's fonts. */}
                  <FontPicker value={t.fontFamily} onChange={(v) => setText({ fontFamily: v })} /></label>
                <label className="frow"><span>Size (pt)</span>
                  <input type="number" min={4} step={1} value={t.fontSize} onChange={(e) => setText({ fontSize: Number(e.target.value) })} /></label>
                <label className="frow"><span>Color</span>
                  <input type="color" value={t.color} onChange={(e) => setText({ color: e.target.value })} /></label>
                <label className="frow"><span>Bold</span>
                  <input type="checkbox" checked={t.bold} onChange={(e) => setText({ bold: e.target.checked })} /></label>
                <label className="frow"><span>Italic</span>
                  <input type="checkbox" checked={t.italic} onChange={(e) => setText({ italic: e.target.checked })} /></label>
                <label className="frow"><span>Underline</span>
                  <input type="checkbox" checked={t.underline} onChange={(e) => setText({ underline: e.target.checked })} /></label>
                <label className="frow"><span>Align</span>
                  <Select<TextDefaults["align"]> value={t.align} ariaLabel="Text align"
                    onChange={(v) => setText({ align: v })}
                    options={[{ value: "left", label: "Left" }, { value: "center", label: "Center" }, { value: "right", label: "Right" }]} /></label>
                <label className="frow"><span>Fit boxes to text</span>
                  <input type="checkbox" checked={t.fitToText} onChange={(e) => setText({ fitToText: e.target.checked })} /></label>
                <p className="hint">
                  A single click makes a box that grows to fit what you type. Click-drag draws a
                  fixed-size box that keeps its dimensions (text wraps to its width). Turn on
                  "Fit boxes to text" to make every box — including dragged ones — auto-size instead.
                </p>
              </section>
            )}

            {tabHeading("Dimensions")}
            {is("Dimensions") && (
              <section>
                <label className="frow"><span>Type</span>
                  <Select<DimensionStyle["dimensionType"]> value={d.dimensionType} ariaLabel="Dimension type"
                    onChange={(v) => setDim({ dimensionType: v })}
                    options={[{ value: "linear", label: "Linear" }, { value: "aligned", label: "Aligned" }, { value: "angular", label: "Angular" }, { value: "radial", label: "Radial" }, { value: "diameter", label: "Diameter" }]} /></label>
                <label className="frow"><span>Color</span>
                  <input type="color" value={d.color} onChange={(e) => setDim({ color: e.target.value })} /></label>
                <label className="frow"><span>Line width (pt)</span>
                  <input type="number" min={0.25} step={0.25} value={d.lineWidth} onChange={(e) => setDim({ lineWidth: Number(e.target.value) })} /></label>
                <label className="frow"><span>Terminator</span>
                  <Select<DimensionStyle["arrowStyle"]> value={d.arrowStyle} ariaLabel="Terminator"
                    onChange={(v) => setDim({ arrowStyle: v })}
                    options={[{ value: "arrow", label: "Arrow" }, { value: "tick", label: "Tick" }, { value: "dot", label: "Dot" }]} /></label>
                <label className="frow"><span>Units</span>
                  <Select<DimensionStyle["unitSystem"]> value={d.unitSystem} ariaLabel="Dimension units"
                    onChange={(v) => setDim({ unitSystem: v })}
                    options={[{ value: "auto", label: "Auto (global)" }, { value: "imperial", label: "Imperial" }, { value: "metric", label: "Metric" }, { value: "pixel", label: "Pixel" }]} /></label>
                {d.unitSystem === "imperial" && (
                  <label className="frow"><span>Imperial format</span>
                    <Select<DimensionStyle["imperialUnit"]> value={d.imperialUnit} ariaLabel="Imperial format"
                      onChange={(v) => setDim({ imperialUnit: v })}
                      options={[{ value: "feet-inches", label: "Feet + inches" }, { value: "inches", label: "Inches" }, { value: "feet-decimal", label: "Decimal feet" }]} /></label>
                )}
                {d.unitSystem === "metric" && (
                  <label className="frow"><span>Metric unit</span>
                    <Select<DimensionStyle["metricUnit"]> value={d.metricUnit} ariaLabel="Metric unit"
                      onChange={(v) => setDim({ metricUnit: v })}
                      options={[{ value: "millimeter", label: "Millimeters" }, { value: "centimeter", label: "Centimeters" }, { value: "meter", label: "Meters" }, { value: "kilometer", label: "Kilometers" }]} /></label>
                )}
                <label className="frow"><span>Precision (decimals)</span>
                  <input type="number" min={0} max={8} step={1} value={d.precision} onChange={(e) => setDim({ precision: Number(e.target.value) })} /></label>
                <label className="frow"><span>Show units</span>
                  <input type="checkbox" checked={d.showUnits} onChange={(e) => setDim({ showUnits: e.target.checked })} /></label>
              </section>
            )}

            {tabHeading("Signature")}
            {is("Signature") && (
              <section>
                <label className="frow"><span>Name</span>
                  <input type="text" value={sig.name} onChange={(e) => setSig({ name: e.target.value })} placeholder="Jane Doe" /></label>
                <label className="frow"><span>Title</span>
                  <input type="text" value={sig.title} onChange={(e) => setSig({ title: e.target.value })} placeholder="PE, Project Manager" /></label>
                {/*
                  §H6.6 — the second trust source, and ⚠⚠ THE FEATURE IS THE
                  TOGGLE. `settings.trustSystemRoots` shipped read-by-the-panel
                  and unreachable: the setting existed, the verdict changed with
                  it, and no user could touch it. That is the shape
                  `passwordStore.ts` records at the top of its own file — an
                  engine side finished and reachable only from a test, with
                  every gate reporting the capability healthy.

                  ⚠ The sentence is not decoration either. A firm that only
                  accepts certificates it has vetted needs to know this is ON,
                  and everybody needs to know WHAT the OS store vouches for: a
                  TLS root program audited for web servers, which is why Adobe
                  keeps a separate list for documents.
                */}
                <label className="frow">
                  <span>Also trust this computer’s root certificates</span>
                  <input
                    type="checkbox"
                    checked={settings.trustSystemRoots}
                    onChange={(e) => update((st) => ({ ...st, trustSystemRoots: e.target.checked }))}
                  />
                </label>
                <p className="hint" style={{ paddingTop: 4 }}>
                  Signatures are checked against the certificates you have trusted. With this on,
                  the operating system’s root certificates count too — that is how a drawing signed
                  with a commercial certificate is recognised. ⚠ Those roots are a web-server trust
                  list, not a document-signing one, so the Signatures panel always says which source
                  vouched for a signature.
                </p>
                <DocusignSettings />
              </section>
            )}

            {tabHeading("Takeoff Hanger")}
            {is("Takeoff Hanger") &&
              renderToolPanelSettings("toolbox", HANGER_CATEGORIES, {
                toolWord: "Tool",
                addPath: "Takeoff Hanger panel (select a markup ▸ Add selected to My Tools)",
                symbolOnly: false,
                hasRecents: true,
              })}

            {tabHeading("Stamp Collection")}
            {is("Stamp Collection") &&
              renderToolPanelSettings("stampCollection", STAMP_CATEGORIES, {
                toolWord: "Stamp",
                addPath: "Stamp Collection panel (select a placed stamp ▸ Add selected as stamp)",
                symbolOnly: true,
              })}

            {tabHeading("Stamps")}
            {is("Stamps") && <StampsSettings />}

            {tabHeading("Shortcuts")}
            {is("Shortcuts") && <ShortcutsSettings />}

            {/*
              ⚠ Was a "coming soon" placeholder with a disabled checkbox and button until
              the updater port (2026-09-14). The current version is part of the vendored
              read-out now ("Installed"), still DERIVED from redlineHost.build.
            */}
            {tabHeading("Updates")}
            {is("Updates") && <UpdatesSettings />}

            {tabHeading("License")}
            {is("License") && <LicensePanel host={redlineHost} />}
            {tabHeading("About")}
            {is("About") && (
              <section>
                {/*
                  ⚠ DERIVED, not typed. This file was the ONLY one in the UI that hardcoded
                  the product name — 13 other sites use the seam (`host.build.product`) across
                  LicenseGate, HelpDialogs, LicensePanel and MenuBar. These two survived the
                  Editor → Redline rename only because a human hand-edited them, which is luck
                  rather than a property. Same file, same habit as the hardcoded version two
                  panels up.
                */}
                <h4>{redlineHost.build.product}</h4>
                <p className="hint">
                  A desktop-first AEC PDF markup editor. ⚠ The build identity, expiry and accepted agreement are under
                  License, and under Help ▸ About — they live in one component so the two surfaces cannot disagree.
                </p>
              </section>
            )}

            {/* ⚠ The browser build hides the Huddles panel (`desktopOnly`), so these two tabs say
                where Huddles ARE rather than pointing at a panel that is not there. */}
            {tabHeading("Collaboration")}
            {(is("Collaboration") || is("Server")) && !huddlesHere && (
              <section data-testid="settings-collab-desktop-only">
                <p className="hint">{DESKTOP_ONLY_COLLAB}</p>
              </section>
            )}

            {is("Collaboration") && huddlesHere && (
              <section>
                <p className="hint">
                  Live review is a Huddle — several PDFs marked up together on a server your firm
                  runs. Start or join one from the Huddles panel; the Server tab has its one setting.
                </p>
                <HuddleCacheSettings />
              </section>
            )}

            {tabHeading("Server")}
            {is("Server") && huddlesHere && (
              <section data-testid="settings-collab">
                {/* H1.9 — the saved-rooms editor is gone from here and from the panel (§63.5:
                    the Huddles panel replaces it). What is left to configure is the one
                    switch, the SAME setting the panel shows, with the same words. */}
                <div data-testid="settings-collab-enabled">
                  <Toggle
                    label="Check my Huddles in the background"
                    checked={settings.collab.backgroundCheck}
                    onChange={(v) => update((s) => ({ ...s, collab: { ...s.collab, backgroundCheck: v } }))}
                  />
                  <p className="hint">{BACKGROUND_CHECK_HINT}</p>
                </div>
                <p className="hint">
                  Huddles live on a server your firm runs. Start or join one from the Huddles panel.
                </p>
              </section>
            )}

            {tabHeading("Developer")}
            {is("Developer") && (
              <section>
                <h4>Diagnostics</h4>
                <p className="hint">
                  Advanced / developer options — conductor + MCP diagnostics and data-folder tools
                  land here.
                </p>
                <div className="frow">
                  <span>Restore defaults</span>
                  <button className="tool danger" onClick={() => void doReset()}>Reset to defaults…</button>
                </div>
              </section>
            )}
          </div>
        </div>

        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={cancel}>Cancel</button>
          <button className="btn" onClick={onClose}>Done</button>
        </footer>
      </div>
    </div>
  );
}
