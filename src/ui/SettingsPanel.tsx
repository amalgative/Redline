import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import { applySettingsSearch, queryTerms, SUB_ATTR } from "./settingsSearch";
import { Toggle } from "./common/Toggle";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { BACKGROUND_CHECK_HINT, DESKTOP_ONLY_COLLAB } from "./huddles/huddlesModel";
import { HuddleCacheSettings } from "./huddles/HuddleCacheSettings";
const ServerAccountSection = lazy(() =>
  import("./settings/ServerAccountSection").then((m) => ({ default: m.ServerAccountSection })),
);
import { ACTIVITY_PANELS, isPanelVisible } from "./panels/activityPanels";
import { LicensePanel } from "../licensing/ui/LicensePanel";
import { LANGUAGE_OPTIONS, type LanguageSetting, type MessageKey } from "../engine/i18n/runtime";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";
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
import { discoveredPkiRelayUrl, useServerAuthStore } from "../state/serverAuthStore";
import { usePwaStore } from "../state/pwaStore";
import { bus } from "../ipc/bus";
import { hasTauri } from "../ipc/commands";
import { toggleSnapKind } from "../engine/settings/snapToggle";
const DocusignSettings = lazy(() =>
  import("./settings/DocusignSettings").then((m) => ({ default: m.DocusignSettings })),
);
import { ProfilesSettings } from "./settings/ProfilesSettings";
import { StatusesSettings, ColumnsSettings } from "./settings/StatusesAndColumnsSettings";
const AssembliesSettings = lazy(() =>
  import("./settings/AssembliesSettings").then((m) => ({ default: m.AssembliesSettings })),
);
import { ThemeSettings } from "./settings/ThemeSettings";
import { resolveTheme, THEME_PRESETS } from "../theme/themes";
import { StampsSettings } from "./settings/StampsSettings";
import {
  ActivityBarSettingsTab,
  LayoutSettingsTab,
  StatusBarSettingsTab,
  ToolbarSettingsTab,
} from "./settings/LayoutAndBarsSettings";
const AiSettingsTab = lazy(() =>
  import("./settings/AiAndMcpSettings").then((m) => ({ default: m.AiSettingsTab })),
);
const McpSettingsTab = lazy(() =>
  import("./settings/AiAndMcpSettings").then((m) => ({ default: m.McpSettingsTab })),
);
const StorageSettingsTab = lazy(() =>
  import("./settings/StorageSettingsTab").then((m) => ({ default: m.StorageSettingsTab })),
);
import {
  pickOpenJson,
  pickSaveJson,
  readTextFile,
  writeTextFile,
} from "../ipc/commands";
import { Select } from "./common/Select";
import { ScalesSettings } from "./settings/ScalesSettings";
const ShortcutsSettings = lazy(() =>
  import("./settings/ShortcutsSettings").then((m) => ({ default: m.ShortcutsSettings })),
);
import { SYMBOL_GROUPS } from "../engine/symbols/symbols";
import { TAKEOFF_GROUPS } from "../engine/toolbox/takeoffCatalog";
import { orderByKeys, setMaxRecents, toolBelongsToPanel } from "../engine/toolbox/toolbox";
import { confirmAction } from "../state/confirmStore";
import { lineStyleChoices, lineStyleChoiceValue } from "./lineStyleChoices";
import { hatchChoices, hatchChoiceValue } from "./hatchChoices";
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
  { group: "Tools", subs: ["Takeoff Hanger", "Stamp Collection", "Stamps", "Statuses", "Columns", "Assemblies", "Signature"] },
  { group: "Connections", subs: ["AI", "MCP", "Collaboration", "Server"] },
  { group: "Advanced", subs: ["Storage", "Developer"] },
];

export function SettingsPanel({
  open,
  onClose,
  initialSection,
}: {
  open: boolean;
  onClose: () => void;
  initialSection?: { group: string; sub?: string } | null;
}) {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const setSettings = useSettingsStore((s) => s.setSettings);
  const serverInfos = useServerAuthStore((s) => s.infos);
  const serverSessions = useServerAuthStore((s) => s.sessions);
  const pwaCanInstall = usePwaStore((s) => s.canInstall);
  const pwaInstalled = usePwaStore((s) => s.installed);
  const pwaOffline = usePwaStore((s) => s.isOffline);
  const autoPkiRelay = useMemo(
    () => (Object.keys(serverInfos).length || Object.keys(serverSessions).length ? discoveredPkiRelayUrl() : null),
    [serverInfos, serverSessions],
  );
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
  const subLabel = (name: string) => tr((`settings.sub.${name}`) as MessageKey);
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
        {tr((`settings.group.${groupOf(name)}`) as MessageKey)} ▸ {subLabel(name)}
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
    if (open) {
      if (initialSection && typeof initialSection.group === "string") {
        const grp = SETTINGS_GROUPS.find((x) => x.group === initialSection.group);
        if (grp) {
          setGroup(grp.group);
          setSub(
            initialSection.sub && grp.subs.includes(initialSection.sub)
              ? initialSection.sub
              : grp.subs[0],
          );
        }
      }
      setTimeout(() => searchRef.current?.focus(), 0);
    } else {
      setQuery("");
      setImportError(null);
    }
  }, [open, initialSection]);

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

  // Esc reverts and closes Settings unless the search box (cleared first) or a nested dialog handles it.
  useModalEscape(open, () => {
    const snap = snapshotRef.current;
    if (snap) {
      useSettingsStore.getState().setSettings(snap.settings);
    }
    onClose();
  });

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
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("settings.title")}</strong>
          <span className="spacer" />
          {searching && hits !== null && hits > 0 && (
            <span className="hint">
              {hits} {hits === 1 ? "section" : "sections"}
            </span>
          )}
          <span className="act-reorder">
            <input
              ref={searchRef}
              type="text"
              className="settings-search"
              placeholder={tr("settings.search")}
              aria-label={tr("settings.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // The first Escape clears the search; only an empty box lets it reach the dialog.
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="tool"
                aria-label="Clear search"
                title="Clear search"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
              >
                ✕
              </button>
            )}
          </span>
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
                {tr(`settings.group.${grp.group}` as MessageKey)}
              </button>
            ))}
          </nav>

          <div className="modal-body" ref={bodyRef}>
            {searching && hits === 0 && (
              <p className="hint" data-settings-nohits>
                {tr("settings.noMatches", { query: query.trim() })}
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
                      {subLabel(name)}
                    </button>
                  );
                })}
              </nav>
            )}
            {tabHeading("General")}
            {is("General") && (
              <section>
                <label className="frow">
                  <span>{tr("settings.language")}</span>
                  <div data-testid="settings-language-select">
                    <Select<LanguageSetting>
                      value={settings.behavior.language ?? "auto"}
                      ariaLabel={tr("settings.language")}
                      options={[...LANGUAGE_OPTIONS]}
                      onChange={(v) => setBehavior({ language: v })}
                    />
                  </div>
                </label>
                <p className="hint">{tr("settings.languageHint")}</p>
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
                  Shows a hoverable comment badge on markups with replies (view-only, not saved in the PDF).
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
                  With plain-wheel zoom off, plain wheel pans and Ctrl/Cmd+wheel zooms.
                </p>
                <label className="frow">
                  <span>Field / Tablet touch mode</span>
                  <input
                    type="checkbox"
                    checked={settings.behavior.fieldMode}
                    onChange={(e) => setBehavior({ fieldMode: e.target.checked })}
                  />
                </label>
                <p className="hint">
                  Enlarges touch hit targets to 40px+ and pins a floating quick action bar for pinch/stylus markup in the field.
                </p>
                <label className="frow">
                  <span>Stylus-only drawing (finger pans)</span>
                  <input
                    type="checkbox"
                    checked={settings.behavior.stylusOnlyDraw}
                    onChange={(e) => setBehavior({ stylusOnlyDraw: e.target.checked })}
                  />
                </label>
                <p className="hint">
                  When on, single-finger touch drags pan the sheet while Apple Pencil / stylus draws with the active tool.
                </p>
                {!hasTauri() && (
                  <>
                    <div className="frow">
                      <span>Web App (PWA)</span>
                      {pwaInstalled ? (
                        <span className="hint" data-testid="settings-pwa-installed">
                          Installed (standalone window){pwaOffline ? " · Offline" : ""}
                        </span>
                      ) : pwaCanInstall ? (
                        <button
                          type="button"
                          className="btn"
                          data-testid="settings-install-pwa"
                          onClick={() => void usePwaStore.getState().promptInstall()}
                        >
                          Install as App
                        </button>
                      ) : (
                        <span className="hint">Installable from browser address bar or menu</span>
                      )}
                    </div>
                    <p className="hint">
                      Works offline after first load and registers as a system handler for PDF and image files.
                    </p>
                  </>
                )}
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
                  Auto-saves open `.amed` documents on this interval (0 = manual save only). Settings save immediately.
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

            {tabHeading("Assemblies")}
            {is("Assemblies") && <Suspense fallback={null}><AssembliesSettings /></Suspense>}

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
            {is("AI") && <Suspense fallback={null}><AiSettingsTab open={open} /></Suspense>}

            {tabHeading("MCP")}
            {is("MCP") && <Suspense fallback={null}><McpSettingsTab /></Suspense>}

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
                  Defaults for measurements and takeoffs. Fraction precision applies to Feet + inches; decimal places apply to decimal and metric formats.
                </p>
              </section>
            )}

            {tabHeading("Drawing")}
            {is("Drawing") && (
              <section>
                <p className="hint">Default style for new drawing markups (shapes, lines, pen).</p>
                <div className="frow"><span>Stroke color</span>
                  <ColorField text={colorFieldText} allowNone={false} ariaLabel="Drawing stroke color" value={g.strokeColor} onChange={(v) => v && setGlobal({ strokeColor: v })} /></div>
                <label className="frow"><span>Stroke width (pt)</span>
                  <input type="number" min={0.25} step={0.25} value={g.strokeWidth} onChange={(e) => setGlobal({ strokeWidth: Number(e.target.value) })} /></label>
                <label className="frow"><span>Line style</span>
                  <Select<string>
                    value={lineStyleChoiceValue(g, ["line"], settings.lineStyleSets)}
                    ariaLabel="Line style"
                    onChange={(v) => {
                      const choice = lineStyleChoices(g, ["line"], settings.lineStyleSets, { forDefault: true }).find((c) => c.value === v);
                      if (!choice || choice.value === "custom:kept") return;
                      setGlobal({
                        ...(choice.patch.lineStyle !== undefined ? { lineStyle: choice.patch.lineStyle } : {}),
                        dashArray: choice.patch.dashArray,
                        customLine: choice.patch.customLine,
                      });
                    }}
                    options={lineStyleChoices(g, ["line"], settings.lineStyleSets, { forDefault: true }).map(({ value, label }) => ({ value, label }))}
                  /></label>
                <label className="frow"><span>Stroke opacity</span>
                  <input type="range" min={0} max={1} step={0.05} value={g.strokeOpacity} onChange={(e) => setGlobal({ strokeOpacity: Number(e.target.value) })} /></label>
                <label className="frow"><span>Fill</span>
                  <input type="checkbox" checked={g.fillColor !== null} onChange={(e) => setGlobal({ fillColor: e.target.checked ? "#ffff00" : null })} /></label>
                {g.fillColor !== null && (
                  <>
                    <div className="frow"><span>Fill color</span>
                      <ColorField text={colorFieldText} allowNone={false} ariaLabel="Drawing fill color" value={g.fillColor} onChange={(v) => v && setGlobal({ fillColor: v })} /></div>
                    <label className="frow"><span>Hatch</span>
                      <Select<string>
                        value={hatchChoiceValue(g, settings.hatchPatternSets)}
                        ariaLabel="Hatch"
                        onChange={(v) => {
                          const choice = hatchChoices(g, settings.hatchPatternSets).find((c) => c.value === v);
                          if (!choice || choice.value === "custom:kept") return;
                          setGlobal({ hatch: choice.hatch, customHatch: choice.customHatch });
                        }}
                        options={hatchChoices(g, settings.hatchPatternSets).map(({ value, label }) => ({ value, label }))}
                      /></label>
                    {(g.hatch || g.customHatch) && (
                      <label className="frow"><span>Hatch scale</span>
                        <input type="range" min={0.25} max={4} step={0.25} value={g.hatchScale ?? 1}
                          onChange={(e) => setGlobal({ hatchScale: Number(e.target.value) })} /></label>
                    )}
                  </>
                )}
              </section>
            )}

            {tabHeading("Measurement")}
            {is("Measurement") && (
              <section>
                <h4>Measurement tools</h4>
                <p className="hint">
                  Defaults for measurement markups (unset fields inherit Drawing defaults).
                </p>
                <div className="frow"><span>Stroke color</span>
                  <ColorField text={colorFieldText} allowNone={false} ariaLabel="Measurement stroke color" value={em.strokeColor} onChange={(v) => v && setMeasure({ strokeColor: v })} /></div>
                <label className="frow"><span>Stroke width (pt)</span>
                  <input type="number" min={0.25} step={0.25} value={em.strokeWidth} onChange={(e) => setMeasure({ strokeWidth: Number(e.target.value) })} /></label>
                <label className="frow"><span>Line style</span>
                  <Select<string>
                    value={lineStyleChoiceValue(em, ["length"], settings.lineStyleSets)}
                    ariaLabel="Measurement line style"
                    onChange={(v) => {
                      const choice = lineStyleChoices(em, ["length"], settings.lineStyleSets, { forDefault: true }).find((c) => c.value === v);
                      if (!choice || choice.value === "custom:kept") return;
                      setMeasure({
                        ...(choice.patch.lineStyle !== undefined ? { lineStyle: choice.patch.lineStyle } : {}),
                        dashArray: choice.patch.dashArray,
                        customLine: choice.patch.customLine,
                      });
                    }}
                    options={lineStyleChoices(em, ["length"], settings.lineStyleSets, { forDefault: true }).map(({ value, label }) => ({ value, label }))}
                  /></label>
                <label className="frow"><span>Stroke opacity</span>
                  <input type="range" min={0} max={1} step={0.05} value={em.strokeOpacity} onChange={(e) => setMeasure({ strokeOpacity: Number(e.target.value) })} /></label>
                <label className="frow"><span>Fill (area)</span>
                  <input type="checkbox" checked={em.fillColor !== null} onChange={(e) => setMeasure({ fillColor: e.target.checked ? "#1e88e5" : null })} /></label>
                {em.fillColor !== null && (
                  <>
                    <div className="frow"><span>Fill color</span>
                      <ColorField text={colorFieldText} allowNone={false} ariaLabel="Measurement fill color" value={em.fillColor} onChange={(v) => v && setMeasure({ fillColor: v })} /></div>
                    <label className="frow"><span>Hatch</span>
                      <Select<string>
                        value={hatchChoiceValue(em, settings.hatchPatternSets)}
                        ariaLabel="Measurement hatch"
                        onChange={(v) => {
                          const choice = hatchChoices(em, settings.hatchPatternSets).find((c) => c.value === v);
                          if (!choice || choice.value === "custom:kept") return;
                          setMeasure({ hatch: choice.hatch, customHatch: choice.customHatch });
                        }}
                        options={hatchChoices(em, settings.hatchPatternSets).map(({ value, label }) => ({ value, label }))}
                      /></label>
                    {(em.hatch || em.customHatch) && (
                      <label className="frow"><span>Hatch scale</span>
                        <input type="range" min={0.25} max={4} step={0.25} value={em.hatchScale ?? 1}
                          onChange={(e) => setMeasure({ hatchScale: Number(e.target.value) })} /></label>
                    )}
                  </>
                )}
              </section>
            )}

            {tabHeading("Scales")}
            {is("Scales") && <ScalesSettings />}

            {tabHeading("Selection")}
            {is("Selection") && (
              <section>
                <h4>Selection &amp; grab handles</h4>
                <p className="hint">
                  Adjust the half-size (radius) and color of selection outlines and corner/vertex grab squares.
                </p>
                <div className="frow">
                  <span>Grab box size (px)</span>
                  <div className="pnl-actions">
                    {[3, 4, 6, 8, 10].map((px) => (
                      <button
                        key={px}
                        type="button"
                        className={`tool${(settings.theme.gripSize ?? 4) === px ? " active" : ""}`}
                        onClick={() => update((s) => ({ ...s, theme: { ...s.theme, gripSize: px } }))}
                      >
                        {px}px
                      </button>
                    ))}
                    <input
                      type="number"
                      min={2}
                      max={14}
                      step={1}
                      aria-label="Grab box size"
                      value={settings.theme.gripSize ?? 4}
                      onChange={(e) =>
                        update((s) => ({ ...s, theme: { ...s.theme, gripSize: Number(e.target.value) } }))
                      }
                    />
                  </div>
                </div>
                <div className="frow">
                  <span>Selection highlight &amp; grab box color</span>
                  <ColorField
                    text={colorFieldText}
                    allowNone={false}
                    ariaLabel="Selection highlight and grab box color"
                    value={resolveTheme(settings.theme).grip}
                    onChange={(hex) => {
                      if (!hex) return;
                      update((s) => {
                        const base = s.theme.preset === "custom" ? s.theme.colors : THEME_PRESETS[s.theme.preset];
                        return {
                          ...s,
                          theme: {
                            ...s.theme,
                            preset: "custom" as const,
                            colors: { ...base, selection: hex, grip: hex },
                          },
                        };
                      });
                    }}
                  />
                </div>

                <h4>Marquee (rubber-band) select</h4>
                <p className="hint">
                  Drag on empty space with Select: left→right selects fully enclosed markups (window); right→left selects touched markups (crossing).
                </p>
                <div className="frow"><span>Window box color (fully enclosed)</span>
                  <ColorField text={colorFieldText} allowNone={false} ariaLabel="Window box color" value={settings.behavior.marqueeWindowColor}
                    onChange={(v) => v && setBehavior({ marqueeWindowColor: v })} /></div>
                <div className="frow"><span>Crossing box color (anything touched)</span>
                  <ColorField text={colorFieldText} allowNone={false} ariaLabel="Crossing box color" value={settings.behavior.marqueeCrossingColor}
                    onChange={(v) => v && setBehavior({ marqueeCrossingColor: v })} /></div>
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
                  View-only grid measured in paper units; snapping works even when the grid is hidden.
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
                  Hold <strong>Alt</strong> while dragging to bypass snapping temporarily; markup points take priority over the grid.
                </p>
                <label className="frow"><span>Snap to grid</span>
                  <input type="checkbox" checked={settings.behavior.snapToGrid}
                    onChange={() => setBehavior(toggleSnapKind(settings.behavior, "grid"))} /></label>
                <label className="frow"><span>Snap to markups (ends · midpoints · centers · corners)</span>
                  <input type="checkbox" checked={settings.behavior.snapToMarkup}
                    onChange={() => setBehavior(toggleSnapKind(settings.behavior, "markup"))} /></label>
                <label className="frow"><span>Snap to PDF content (the drawing's own line ends and corners)</span>
                  <input type="checkbox" checked={settings.behavior.snapToContent}
                    onChange={() => setBehavior(toggleSnapKind(settings.behavior, "content"))} /></label>
                <p className="hint">
                  Vector PDF points are extracted and cached on first snap (scanned images have none).
                </p>
                <label className="frow"><span>Snap distance (screen pixels)</span>
                  <input type="number" min={2} max={40} step={1}
                    value={settings.behavior.snapTolerance}
                    onChange={(e) => setBehavior({ snapTolerance: Math.max(2, Number(e.target.value) || 10) })} /></label>
                <p className="hint">
                  Measured in screen pixels so snap tolerance feels consistent at any zoom level.
                </p>

              </section>
            )}

            {tabHeading("Sketch to Scale")}
            {is("Sketch to Scale") && (
              <section>
                <p className="hint">
                  Type exact dimensions mid-draw (e.g. <strong>12'-6"</strong>, <strong>400mm</strong>, angle <strong>@45</strong>, offset <strong>@10,5</strong>, or <strong>12'-6" @30</strong>); press Enter to commit or Esc to cancel.
                </p>
                <h4>Ortho</h4>
                <p className="hint">
                  Locks typed segments to 90° steps; hold <strong>Shift</strong> to toggle ortho temporarily for a single segment.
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
                <div className="frow"><span>Color</span>
                  <ColorField text={colorFieldText} allowNone={false} ariaLabel="Text color" value={t.color} onChange={(v) => v && setText({ color: v })} /></div>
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
                  Single-click text boxes grow automatically; dragged boxes wrap unless “Fit boxes to text” is enabled.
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
                <div className="frow"><span>Color</span>
                  <ColorField text={colorFieldText} allowNone={false} ariaLabel="Dimension color" value={d.color} onChange={(v) => v && setDim({ color: v })} /></div>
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
                  Verify signatures against your trusted list plus OS root certificates when enabled. Since OS roots target web servers rather than document-signing CAs, the Signatures panel always reports which store vouched.
                </p>
                <label className="frow" style={{ marginTop: 8 }}>
                  <span>PKI CORS relay URL (web)</span>
                  <input
                    type="url"
                    placeholder="https://pki-relay.example.com"
                    value={settings.pkiRelayUrl}
                    onChange={(e) => update((st) => ({ ...st, pkiRelayUrl: e.target.value }))}
                  />
                </label>
                <p className="hint" style={{ paddingTop: 4 }}>
                  Optional stateless CORS relay for browser OCSP, CRL, AIA caIssuers, and RFC 3161 TSA requests (only hashes, cert IDs, and public CA certificates transit; verification runs locally).
                </p>
                {!settings.pkiRelayUrl.trim() && autoPkiRelay ? (
                  <p className="hint" style={{ paddingTop: 4 }} data-testid="settings-auto-pki-relay">
                    Auto-detected server relay: {autoPkiRelay}{" "}
                    <button
                      type="button"
                      className="tool"
                      onClick={() => update((st) => ({ ...st, pkiRelayUrl: autoPkiRelay }))}
                    >
                      Use
                    </button>
                  </p>
                ) : null}
                <div className="frow">
                  <span>Digital IDs &amp; trusted certificates</span>
                  <button
                    type="button"
                    className="tool"
                    data-testid="settings-manage-ids-btn"
                    onClick={() => bus.emit("digitalIds:manage", {})}
                  >
                    Manage Digital IDs &amp; Trusted Certs (.cer)…
                  </button>
                </div>
                <Suspense fallback={null}><DocusignSettings /></Suspense>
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
            {is("Shortcuts") && <Suspense fallback={null}><ShortcutsSettings /></Suspense>}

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
                  A desktop-first AEC PDF markup editor. Build and license details are under License and Help ▸ About.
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
                  Live multi-user PDF markups on your firm’s server. Join or start a Huddle from the Huddles panel.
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
                  Huddles and Plan Rooms live on a server your firm runs. Start or join one from the Collaboration panel.
                </p>
                <Suspense fallback={null}><ServerAccountSection /></Suspense>
              </section>
            )}

            {tabHeading("Storage")}
            {is("Storage") && <Suspense fallback={null}><StorageSettingsTab /></Suspense>}

            {tabHeading("Developer")}
            {is("Developer") && (
              <section>
                <h4>Diagnostics</h4>
                <p className="hint">
                  Advanced reset and diagnostic controls.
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
          <button className="tool" onClick={cancel}>{tr("settings.cancel")}</button>
          <button className="btn" onClick={onClose}>{tr("settings.done")}</button>
        </footer>
      </div>
    </div>
  );
}
