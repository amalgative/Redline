import { useRef, useState } from "react";
import { useT } from "../useT";
import { Select } from "../common/Select";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import { useDockOrientation } from "./useDockOrientation";
import { useSettingsStore } from "../../state/settingsStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSceneStore } from "../../state/sceneStore";
import type { CustomTool } from "../../engine/settings/schema";
import {
  applyTool,
  addToMyTools,
  canCaptureTool,
  deleteMyTool,
  moveMyTool,
  renameMyTool,
  revealToolNames,
  saveMarkupAsTool,
  setToolSection,
  addMyToolsSection,
  renameMyToolsSection,
  deleteMyToolsSection,
  addToFavorites,
  removeFromFavorites,
  FAVORITES_SECTION,
  orderByKeys,
  useRecentToolsStore,
  DEFAULT_TOOLS,
  toolBelongsToPanel,
  setMaxRecents,
  toolSetLegendSubjects,
  importToolSet,
} from "../../engine/toolbox/toolbox";
import { buildDisciplinePackBundle, DISCIPLINE_PACKS, installDisciplinePack } from "../../engine/toolbox/disciplinePacks";
import { parseToolChestBundle, serializeToolChestBundle, serializeToolSet } from "../../engine/toolbox/toolsetFormat";
import { saveTextViaPicker } from "../../ipc/commands";
import { bus } from "../../ipc/bus";
import { TAKEOFF_GROUPS } from "../../engine/toolbox/takeoffCatalog";
import { AnyToolSwatch, UNDO_HINT } from "./toolboxParts";
import { CustomTakeoffToolDialog } from "../CustomTakeoffToolDialog";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { confirmAction } from "../../state/confirmStore";
import { claimUndoScope } from "../../state/undoScopeStore";

const claimSettingsUndo = claimUndoScope("settings");

/** §1826 Maximum Recents — the one-click values offered in the properties menu.
 *  Any value 1-50 is reachable from Settings ▸ Panels ▸ Takeoff Hanger. */
const RECENTS_PRESETS = [6, 12, 25, 50] as const;

/** Which tool set a row belongs to — governs its row context menu + editability. */
type ToolSet = "my" | "default" | "recent";

/**
 * Takeoff Hanger panel — saved measurement/shape presets. **Recent Tools**
 * (session), **My Tools** (persisted, custom sections) + a read-only **Default
 * Tools** set and the estimator **Takeoff** catalog (`TAKEOFF_GROUPS`). Symbols
 * live in the separate Stamp Collection panel. Click a tool to activate its base
 * tool with the saved appearance; the rail **Takeoff** tool re-fires the last one.
 */
export function TakeoffHangerPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);

  const allMyTools = useSettingsStore((s) => s.settings.customTools);
  const view = useSettingsStore((s) => s.settings.toolbox.view);
  const iconSize = useSettingsStore((s) => s.settings.toolbox.iconSize);
  const hiddenSections = useSettingsStore((s) => s.settings.toolbox.hiddenSections);
  const mySections = useSettingsStore((s) => s.settings.toolbox.sections);
  const categoryOrder = useSettingsStore((s) => s.settings.toolbox.categoryOrder);
  const allRecents = useRecentToolsStore((s) => s.recents);
  const clearRecents = useRecentToolsStore((s) => s.clear);
  const maxRecents = useSettingsStore((s) => s.settings.toolbox.maxRecents);

  // ⚠ The shared rule, not a local filter — see `toolBelongsToPanel`. Stamps
  // (library symbols AND composite groups) belong to the Stamp Collection; a
  // composite used to be listed in both panels.
  const myTools = allMyTools.filter((t) => toolBelongsToPanel(t, "toolbox"));
  const recents = allRecents.filter((t) => toolBelongsToPanel(t, "toolbox"));

  // Selected single markup (for "Add to My Tools").
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined));
  const selectedMarkup =
    scene && scene.selection.length === 1
      ? scene.markups.find((m) => m.id === scene.selection[0])
      : undefined;
  const capturable = canCaptureTool(selectedMarkup);

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [editingSection, setEditingSection] = useState<string | null>(null);
  const [newSectionOpen, setNewSectionOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingTool, setEditingTool] = useState<CustomTool | null>(null);
  const [importNotice, setImportNotice] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const [packId, setPackId] = useState<string>(DISCIPLINE_PACKS[0]!.id);
  const importFileRef = useRef<HTMLInputElement>(null);

  const exportSet = async (title: string, tools: readonly CustomTool[]) => {
    const slug = title.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") || "toolset";
    await saveTextViaPicker(`${slug}.redlinetoolset.json`, "json", serializeToolSet(title, tools), "application/json");
  };

  const exportToolChestAmtc = async () => {
    const sets: { name: string; panel: "toolbox" | "stampCollection"; tools: CustomTool[] }[] = [];
    const customHangers = myTools.filter((t) => !t.section || !mySections.includes(t.section));
    if (customHangers.length) sets.push({ name: "My Tools", panel: "toolbox", tools: customHangers });
    for (const sec of mySections) {
      const list = myTools.filter((t) => t.section === sec);
      if (list.length) sets.push({ name: sec, panel: "toolbox", tools: list });
    }
    const allStamps = useSettingsStore.getState().settings.customTools.filter((t) => toolBelongsToPanel(t, "stampCollection"));
    const stampSecs = useSettingsStore.getState().settings.stampCollection.sections;
    const baseStamps = allStamps.filter((t) => !t.section || !stampSecs.includes(t.section));
    if (baseStamps.length) sets.push({ name: "My Stamps", panel: "stampCollection", tools: baseStamps });
    for (const sec of stampSecs) {
      const list = allStamps.filter((t) => t.section === sec);
      if (list.length) sets.push({ name: sec, panel: "stampCollection", tools: list });
    }
    if (sets.length === 0) {
      setImportNotice({ kind: "warn", text: "Create at least one custom Takeoff Hanger tool or Stamp before exporting." });
      return;
    }
    await saveTextViaPicker("redline-library.amtc", "amtc", serializeToolChestBundle("Redline Tool Chest", sets), "application/json");
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    const text = await file.text().catch(() => null);
    if (text === null) {
      setImportNotice({ kind: "warn", text: `Could not read “${file.name}”.` });
      return;
    }
    const parsed = parseToolChestBundle(text, file.name, { preferredPanel: "toolbox" });
    if (parsed.fileRefusal) {
      setImportNotice({ kind: "warn", text: parsed.fileRefusal });
      return;
    }
    let added = 0;
    const sectionsAdded: string[] = [];
    for (const ts of parsed.toolSets) {
      const res = importToolSet(ts.name, ts.tools, ts.panel);
      if (res.added > 0) {
        added += res.added;
        sectionsAdded.push(res.section);
      }
    }
    const parts: string[] = [];
    if (added > 0) {
      parts.push(`Imported ${added} item${added === 1 ? "" : "s"} into ${sectionsAdded.map((s) => `“${s}”`).join(", ")} (${UNDO_HINT}).`);
    } else {
      parts.push("No valid tools were found to import.");
    }
    if (parsed.refused.length > 0) {
      const sample = parsed.refused.slice(0, 2).map((r) => `${r.name}: ${r.reason}`).join("; ");
      parts.push(`${parsed.refused.length} refused (${sample}${parsed.refused.length > 2 ? "; …" : ""}).`);
    }
    setImportNotice({
      kind: parsed.refused.length > 0 || added === 0 ? "warn" : "ok",
      text: parts.join(" "),
    });
  };

  const setView = (v: "symbol" | "detail") =>
    useSettingsStore.getState().update((s) => ({ ...s, toolbox: { ...s.toolbox, view: v } }));
  const setIconSize = (n: number) =>
    useSettingsStore.getState().update((s) => ({ ...s, toolbox: { ...s.toolbox, iconSize: n } }));

  const addSelectionToMyTools = () => {
    if (selectedMarkup) saveMarkupAsTool(selectedMarkup);
  };

  const openPanelMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const items: ContextMenuItem[] = [
      { label: view === "symbol" ? "✓ Symbol view" : "Symbol view", onClick: () => setView("symbol") },
      { label: view === "detail" ? "✓ Detail view" : "Detail view", onClick: () => setView("detail") },
      {
        label: "New custom tool…",
        separatorBefore: true,
        onClick: () => {
          setEditingTool(null);
          setCreateOpen(true);
        },
      },
      { label: "Add selected markup to My Tools", disabled: !capturable, onClick: addSelectionToMyTools },
      { label: "Import Tool Chest / Set (.amtc, .json, .btx)…", onClick: () => importFileRef.current?.click() },
      { label: "Export Tool Chest (.amtc)…", onClick: () => void exportToolChestAmtc() },
      { label: "Clear Recent Tools", disabled: recents.length === 0, onClick: clearRecents },
      // §1826 Maximum Recents, where the spec puts it — the Recent Tools
      // properties menu. ⚠ Presets rather than a field because this menu has no
      // way to take a typed value and the app has no text prompt (only
      // `confirmAction`, which is a boolean). The exact number is in Settings ▸
      // Panels ▸ Takeoff Hanger; these are the four worth one click.
      ...RECENTS_PRESETS.map((n, i): ContextMenuItem => ({
        label: `${maxRecents === n ? "✓ " : ""}Maximum Recents: ${n}`,
        separatorBefore: i === 0,
        onClick: () => setMaxRecents(n),
      })),
    ];
    setMenu({ x: r.left, y: r.bottom, items });
  };

  /** Delete a saved tool — behind a confirmation. See `deleteStamp` in
   *  `StampCollectionPanel` for the measurement: defect 34, no dialog and no
   *  undo, and the Ctrl+Z that followed edited the DOCUMENT instead. */
  const deleteTool = async (tool: CustomTool) => {
    const ok = await confirmAction({
      message: `Delete “${tool.name}”? (${UNDO_HINT})`,
      confirmLabel: "Delete",
    });
    if (ok) deleteMyTool(tool.id);
  };

  const openToolMenu = (
    e: React.MouseEvent,
    tool: CustomTool,
    set: ToolSet,
    index: number,
    siblings: readonly CustomTool[],
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const moveTargets: ContextMenuItem[] = [
      ...mySections
        .filter((name) => name !== tool.section)
        .map((name, i): ContextMenuItem => ({
          label: `Move to “${name}”`,
          separatorBefore: i === 0,
          onClick: () => setToolSection(tool.id, name),
        })),
      ...(tool.section ? [{ label: "Move to My Tools (ungrouped)", onClick: () => setToolSection(tool.id, undefined) } as ContextMenuItem] : []),
    ];
    const sibIds = siblings.map((t) => t.id);
    const inFav = tool.section === FAVORITES_SECTION;
    const favItem: ContextMenuItem = inFav
      ? { label: "Remove from Favorites", onClick: () => removeFromFavorites(tool.id) }
      : { label: "Add to Favorites", onClick: () => addToFavorites(tool) };
    const items: ContextMenuItem[] =
      set === "my"
        ? [
            { label: "Apply", onClick: () => applyTool(tool) },
            {
              label: "Edit…",
              onClick: () => {
                setEditingTool(tool);
                setCreateOpen(true);
              },
            },
            { ...favItem, separatorBefore: true },
            // ⚠ Defect 32: the name row only exists in Detail view, so renaming
            // shows it. `toolbox.view` defaults to "detail", which is the only
            // reason this panel never showed the defect — the code is identical.
            { label: "Rename", onClick: () => { revealToolNames("toolbox"); setEditing(tool.id); } },
            // ⚠ One slot in THIS section's rendered list — defect 33 in `moveMyTool`.
            { label: "Move Up", disabled: index === 0, onClick: () => moveMyTool(tool.id, -1, sibIds) },
            { label: "Move Down", disabled: index === siblings.length - 1, onClick: () => moveMyTool(tool.id, 1, sibIds) },
            ...moveTargets,
            { label: "Delete", separatorBefore: true, onClick: () => deleteTool(tool) },
          ]
        : [
            { label: "Apply", onClick: () => applyTool(tool) },
            { label: "Add to Favorites", separatorBefore: true, onClick: () => addToFavorites(tool) },
            { label: "Add to My Tools", onClick: () => addToMyTools(tool) },
          ];
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const renderTool = (tool: CustomTool, set: ToolSet, index: number, siblings: readonly CustomTool[]) => {
    const isEditing = editing === tool.id;
    return (
      <div key={tool.id} className={`tbx-tool tbx-tool--${view}`} onContextMenu={(e) => openToolMenu(e, tool, set, index, siblings)}>
        <button className="tbx-tool-btn" onClick={() => applyTool(tool)} title={`Apply ${tool.name}`}>
          <AnyToolSwatch tool={tool} size={iconSize} />
          {view === "detail" &&
            (isEditing ? (
              <input
                className="tbx-rename"
                autoFocus
                defaultValue={tool.name}
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  renameMyTool(tool.id, e.target.value.trim() || tool.name);
                  setEditing(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") setEditing(null);
                }}
              />
            ) : (
              <span className="tbx-tool-name">{tool.name}</span>
            ))}
        </button>
      </div>
    );
  };

  /**
   * A tool set's own properties menu (§1816).
   *
   * ⚠⚠ **It used to be wired only for USER SECTIONS**, so Recent Tools, My Tools
   * and every catalog category had no set-level menu at all — right-clicking
   * them answered nothing. Hide belongs on all of them, so the menu is now on
   * every set head and the section-only items are the conditional part.
   *
   * ⚠ Hide is offered ONLY because §1794's Tool Chest menu can bring the set
   * back. A Hide without that is a one-way door out of the panel, and the panel
   * is where a user would look for the way in.
   */
  const openSectionMenu = (e: React.MouseEvent, key: string, title: string, name: string | undefined, tools: readonly CustomTool[]) => {
    e.preventDefault();
    e.stopPropagation();
    const items: ContextMenuItem[] = [];
    /*
     * §1814 — "Legend: Creates a Markups Legend specific to the tools in the tool set." A legend
     * MARKUP on this sheet counting what this set's tools tagged, matched by subject on every
     * page. ⚠ Its subjects are a SNAPSHOT (`toolSetLegendSubjects`): the legend must read the
     * same on a colleague's machine, which has no copy of this tool set.
     * ⚠ Only tools that TAG a subject count (`toolPresetSubject`); a set with none offers the
     * item disabled and says why, rather than placing a legend that can never list anything.
     */
    const subjects = toolSetLegendSubjects(tools);
    items.push({
      label: "Legend",
      disabled: subjects.length === 0,
      title:
        subjects.length === 0
          ? "No tools in this set have a Subject to list in a legend."
          : `Place legend for “${title}” (${subjects.length} subjects)`,
      onClick: () => bus.emit("legend:place", { scope: "toolset", toolSubjects: subjects, toolSetName: title }),
    });
    if (name != null) {
      items.push(
        { label: "Rename", onClick: () => setEditingSection(name) },
        { label: "Delete section", onClick: () => deleteMyToolsSection(name, "toolbox") },
      );
    }
    items.push({
      label: "Export tool set…",
      separatorBefore: true,
      disabled: tools.length === 0,
      title: tools.length === 0 ? "No tools in this set to export" : `Export “${title}” as portable JSON`,
      onClick: () => { void exportSet(title, tools); },
    });
    items.push({
      label: "Hide this tool set",
      title: `Hide “${title}” (restore from Tool sets menu)`,
      onClick: () => setHidden(key, true),
    });
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const q = filter.trim().toLowerCase();

  const section = (
    key: string,
    title: string,
    tools: readonly CustomTool[],
    set: ToolSet,
    empty: string,
    sectionName?: string,
  ) => {
    if (hiddenSections.includes(key)) return null;
    const shownTools = q
      ? tools.filter((t) => t.name.toLowerCase().includes(q) || (t.subject ?? "").toLowerCase().includes(q))
      : tools;
    if (q && shownTools.length === 0) return null;
    const isCollapsed = q ? false : collapsed[key];
    const isEditing = sectionName != null && editingSection === sectionName;
    return (
      <section className="tbx-set" key={key}>
        <div className="frow" style={{ alignItems: "center", gap: 4 }}>
          <button
            className="tbx-set-head"
            style={{ flex: 1 }}
            onClick={() => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}
            onContextMenu={(e) => openSectionMenu(e, key, title, sectionName, tools)}
          >
            <span className={`tbx-caret${isCollapsed ? " collapsed" : ""}`}>▾</span>
            {isEditing ? (
              <input
                className="tbx-rename tbx-set-title"
                autoFocus
                defaultValue={sectionName}
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  renameMyToolsSection(sectionName!, e.target.value, "toolbox");
                  setEditingSection(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") setEditingSection(null);
                }}
              />
            ) : (
              <span className="tbx-set-title">{title}</span>
            )}
            <span className="pnl-count">{shownTools.length}</span>
          </button>
          <button
            type="button"
            className="tool"
            aria-label={`Actions for ${title}`}
            title="Set actions (Legend, Hide, Rename)"
            onClick={(e) => openSectionMenu(e, key, title, sectionName, tools)}
          >
            ⋯
          </button>
        </div>
        {!isCollapsed &&
          (shownTools.length === 0 ? (
            <p className="pnl-note tbx-empty">{empty}</p>
          ) : (
            <div className={`tbx-grid tbx-grid--${view}`}>{shownTools.map((t, i) => renderTool(t, set, i, shownTools))}</div>
          ))}
      </section>
    );
  };

  // Read-only catalog categories (Default Tools + the Takeoff catalog), in the
  // user's saved order.
  const catalog = orderByKeys(
    [
      { key: "default", title: "Default Tools", tools: DEFAULT_TOOLS },
      ...TAKEOFF_GROUPS.map((g) => ({ key: `tko-${g.group}`, title: g.label, tools: g.tools })),
    ],
    (c) => c.key,
    categoryOrder,
  );

  /**
   * ⚠⚠ **Every tool set this panel has, in display order — ONE list.**
   *
   * The panel used to spell its sets out at the render site and nowhere else.
   * §1794's Tool Chest menu has to offer exactly the same sets, and writing them
   * out a second time there is how `LINE_STYLES` became six places in four
   * shapes and how `PAGE_TEMPLATES` and `MEDIA` drifted apart in membership
   * (rules 7 and 36). A set added below appears in the menu without anyone
   * remembering to add it — which is the property that matters, because a set
   * missing from the menu can be HIDDEN with no way to bring it back.
   */
  const toolSets = [
    { key: "recent", title: "Recent Tools", tools: recents, set: "recent" as ToolSet, empty: "Recently used tools appear here.", sectionName: undefined as string | undefined },
    { key: "my", title: "My Tools", tools: myTools.filter((t) => !t.section || !mySections.includes(t.section)), set: "my" as ToolSet, empty: "No saved tools. Select a markup to save it.", sectionName: undefined as string | undefined },
    ...mySections.map((name) => ({
      key: `mysec-${name}`,
      title: name,
      tools: myTools.filter((t) => t.section === name),
      set: "my" as ToolSet,
      empty: `Empty. Right-click a tool to move it here.`,
      sectionName: name as string | undefined,
    })),
    ...catalog.map((c) => ({ key: c.key, title: c.title, tools: c.tools, set: "default" as ToolSet, empty: "", sectionName: undefined as string | undefined })),
  ];

  const setHidden = (key: string, hidden: boolean) =>
    useSettingsStore.getState().update((st) => ({
      ...st,
      toolbox: {
        ...st.toolbox,
        hiddenSections: hidden
          ? [...new Set([...st.toolbox.hiddenSections, key])]
          : st.toolbox.hiddenSections.filter((k) => k !== key),
      },
    }));

  /**
   * §1794 **the Tool Chest menu** — every tool set, with a tick when it is
   * shown. Selecting one toggles it.
   *
   * ⚠⚠ **This is what makes Hide safe, and it had to exist first.** §1816 says
   * a hidden set is brought back *"from the Tool Chest menu at the top of the
   * Tool Chest panel"* — so the way back lives in the panel HEADER, not inside
   * a set's own context menu. Put it anywhere that a hidden set owns and hiding
   * the last visible set leaves a panel with nothing in it and no way out but
   * the Settings dialog.
   */
  const openSetsMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const anyHidden = toolSets.some((t) => hiddenSections.includes(t.key));
    const items: ContextMenuItem[] = [
      ...toolSets.map((t): ContextMenuItem => {
        const hidden = hiddenSections.includes(t.key);
        return {
          label: `${hidden ? "\u00a0\u00a0" : "✓ "}${t.title}`,
          title: hidden ? `Show “${t.title}” in the panel` : `Hide “${t.title}” from the panel`,
          onClick: () => setHidden(t.key, !hidden),
        };
      }),
      {
        label: "Show all tool sets",
        separatorBefore: true,
        disabled: !anyHidden,
        title: anyHidden ? undefined : "Nothing is hidden",
        onClick: () =>
          useSettingsStore.getState().update((st) => ({ ...st, toolbox: { ...st.toolbox, hiddenSections: [] } })),
      },
    ];
    setMenu({ x: r.left, y: r.bottom, items });
  };

  return (
    // ⚠ Touching this panel aims `Ctrl+Z` at the SETTINGS stack — the same
    // claim the Stamp Collection makes, and `state/undoScopeStore.ts` explains it.
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`} onPointerDownCapture={claimSettingsUndo}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.toolbox" /></span>
        <button className="pnl-head-btn" onClick={openSetsMenu} aria-label="Tool sets" aria-haspopup="menu" title="Tool sets — show or hide">
          ☰
        </button>
        <button className="pnl-head-btn" onClick={openPanelMenu} aria-label="Takeoff Hanger menu" aria-haspopup="menu" title="Takeoff Hanger menu">
          ⋮
        </button>
      </div>

      <div className="pnl-body pnl-scroll">
        <div className="pnl-toolbar">
          <input
            type="text"
            className="pnl-search-input"
            placeholder={tr("takeoff.filterPlaceholder")}
            aria-label="Filter tools"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <button type="button" className="tool" onClick={() => setFilter("")} aria-label="Clear filter" title="Clear">
              ×
            </button>
          )}
        </div>
        <div className="tbx-actions">
          <button
            type="button"
            className="tbx-add-btn"
            data-testid="tbx-new-tool"
            onClick={() => {
              setEditingTool(null);
              setCreateOpen(true);
            }}
            title="Create a custom takeoff or drawing tool"
          >
            + New Tool…
          </button>
          <button className="tbx-add-btn" onClick={addSelectionToMyTools} disabled={!capturable} title={capturable ? "Save selected markup as a tool" : "Select a markup to save as a tool"}>
            + Save Selected
          </button>
          {newSectionOpen ? (
            <input
              className="tbx-newsec"
              autoFocus
              placeholder="Section name…"
              onBlur={(e) => {
                addMyToolsSection(e.target.value, "toolbox");
                setNewSectionOpen(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setNewSectionOpen(false);
              }}
            />
          ) : (
            <button className="tbx-add-btn tbx-newsec-btn" onClick={() => setNewSectionOpen(true)}>
              + New section
            </button>
          )}
        </div>
        <div className="pnl-section" data-testid="tko-discipline-pack-bar">
          <div className="pnl-row-wrap">
            <span data-testid="tko-discipline-pack-select" className="dlg-grow" style={{ display: "inline-flex" }}>
              <Select
                className="pnl-inp dlg-grow"
                ariaLabel="AEC discipline tool pack"
                value={packId}
                onChange={setPackId}
                options={DISCIPLINE_PACKS.map((p) => ({ value: p.id, label: p.name }))}
              />
            </span>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="tko-install-pack-btn"
              onClick={() => {
                const cur = useSettingsStore.getState().settings.customTools;
                const res = installDisciplinePack(packId, cur);
                if (!res) return;
                if (res.added.length === 0) {
                  setImportNotice({ kind: "ok", text: `“${res.packName}” is already installed (${res.skipped} tools present).` });
                  return;
                }
                useSettingsStore.getState().update((s) => ({ ...s, customTools: res.nextTools }));
                setImportNotice({
                  kind: "ok",
                  text: `Installed ${res.added.length} tool${res.added.length === 1 ? "" : "s"} from “${res.packName}”${res.skipped ? ` (${res.skipped} already present)` : ""}.`,
                });
              }}
            >
              Install Pack
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              title="Download this discipline pack as a portable .amtc bundle"
              onClick={() => {
                const bundle = buildDisciplinePackBundle(packId);
                if (!bundle) return;
                const blob = new Blob([JSON.stringify(bundle, null, 2) + "\n"], { type: "application/json" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `${packId}-pack.amtc`;
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              .amtc
            </button>
          </div>
        </div>
        {importNotice && (
          <div className="pnl-row-wrap">
            <p className={`pnl-note${importNotice.kind === "warn" ? " pnl-note--warn" : ""}`} style={{ flex: 1, margin: 0 }}>
              {importNotice.text}
            </p>
            <button type="button" className="tool" onClick={() => setImportNotice(null)} aria-label="Dismiss import message" title="Dismiss">
              ×
            </button>
          </div>
        )}
        <input
          ref={importFileRef}
          type="file"
          accept=".amtc,.json,.btx,application/json,application/xml,text/xml"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0] ?? null;
            e.currentTarget.value = "";
            void handleImportFile(f);
          }}
        />
        {toolSets.map((t) => section(t.key, t.title, t.tools, t.set, t.empty, t.sectionName))}
        {toolSets.every((t) => hiddenSections.includes(t.key)) && (
          <div className="pnl-section">
            <p className="pnl-note">All tool sets are hidden.</p>
            <div className="pnl-btnrow">
              <button
                type="button"
                className="tool"
                onClick={() =>
                  useSettingsStore.getState().update((st) => ({ ...st, toolbox: { ...st.toolbox, hiddenSections: [] } }))
                }
              >
                Show all
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="tbx-foot">
        <span className="tbx-foot-label">Size</span>
        <input className="tbx-size" type="range" min={20} max={64} step={2} value={iconSize} onChange={(e) => setIconSize(Number(e.target.value))} aria-label="Tool size" />
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      <CustomTakeoffToolDialog
        open={createOpen}
        editing={editingTool}
        onClose={() => {
          setCreateOpen(false);
          setEditingTool(null);
        }}
      />
    </div>
  );
}
