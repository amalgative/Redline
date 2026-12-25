import { useRef, useState } from "react";
import { useT } from "../useT";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import { useDockOrientation } from "./useDockOrientation";
import { useSettingsStore } from "../../state/settingsStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSceneStore } from "../../state/sceneStore";
import type { CustomTool } from "../../engine/settings/schema";
import {
  applyTool,
  useRecentToolsStore,
  deleteMyTool,
  moveMyTool,
  renameMyTool,
  revealToolNames,
  saveMarkupAsStamp,
  saveMarkupsAsStamp,
  setToolSection,
  addMyToolsSection,
  renameMyToolsSection,
  deleteMyToolsSection,
  orderByKeys,
  SYMBOL_TOOLS,
  toolBelongsToPanel,
  importToolSet,
} from "../../engine/toolbox/toolbox";
import { parseToolChestBundle, serializeToolChestBundle } from "../../engine/toolbox/toolsetFormat";
import { saveTextViaPicker } from "../../ipc/commands";
import { getSymbol, SYMBOL_GROUPS } from "../../engine/symbols/symbols";
import { hasStampTokens, previewStampLabel } from "../../engine/symbols/stampVars";
import { AnyToolSwatch, SymbolSwatch, UNDO_HINT } from "./toolboxParts";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { CustomStampDialog } from "../CustomStampDialog";
import { confirmAction } from "../../state/confirmStore";
import { claimUndoScope } from "../../state/undoScopeStore";

const claimSettingsUndo = claimUndoScope("settings");

/** Which set a row belongs to — My Stamps are editable; library rows read-only. */
type StampSet = "my" | "library";

/**
 * Stamp Collection panel — the symbol/stamp library (`SYMBOL_GROUPS`) plus the
 * user's personal collection (**My Stamps**, persisted symbol presets) with
 * custom sections. Toolbar: new section · "+ Add selected as stamp" (captures a
 * placed symbol). Clicking a stamp arms the Stamp tool with that glyph; the rail
 * **Stamp** tool re-places the last one.
 */
export function StampCollectionPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);

  const allMyTools = useSettingsStore((s) => s.settings.customTools);
  const view = useSettingsStore((s) => s.settings.stampCollection.view);
  const iconSize = useSettingsStore((s) => s.settings.stampCollection.iconSize);
  const hiddenSections = useSettingsStore((s) => s.settings.stampCollection.hiddenSections);
  const mySections = useSettingsStore((s) => s.settings.stampCollection.sections);
  const categoryOrder = useSettingsStore((s) => s.settings.stampCollection.categoryOrder);

  // ⚠ Through the shared rule, never a local filter — three hand-rolled copies
  // of this question disagreed about composite stamps, and section rename/delete
  // (which routes through `toolBelongsToPanel`) orphaned them.
  const myStamps = allMyTools.filter((t) => toolBelongsToPanel(t, "stampCollection"));

  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined));
  const activeTool = useSceneStore((s) => s.activeTool);
  const activeSymbolId = useSceneStore((s) => s.activeSymbolId);
  const activeStampGroup = useSceneStore((s) => s.activeStampGroup);
  const activeSymbolLabel = useSceneStore((s) => s.activeSymbolLabel);
  const activeSymbolAutoIncrement = useSceneStore((s) => s.activeSymbolAutoIncrement);
  const selectedMarkups = scene ? scene.markups.filter((m) => scene.selection.includes(m.id)) : [];
  // Any non-empty selection can be saved: a lone symbol stays a symbol stamp;
  // anything else (multi-select, or a single non-symbol) becomes a composite group.
  const capturable = selectedMarkups.length >= 1;
  const activeDef = activeTool === "stamp" && activeSymbolId && !activeStampGroup ? getSymbol(activeSymbolId) : undefined;
  const activeToolObj = activeDef ? SYMBOL_TOOLS.find((t) => t.symbolId === activeDef.id) : undefined;

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [editingSection, setEditingSection] = useState<string | null>(null);
  const [newSectionOpen, setNewSectionOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [importNotice, setImportNotice] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const importFileRef = useRef<HTMLInputElement>(null);

  const exportStampsAmtc = async (sectionFilter?: string) => {
    const sets: { name: string; panel: "stampCollection"; tools: CustomTool[] }[] = [];
    if (sectionFilter) {
      const list = myStamps.filter((t) => t.section === sectionFilter);
      if (list.length) sets.push({ name: sectionFilter, panel: "stampCollection", tools: list });
    } else {
      const base = myStamps.filter((t) => !t.section || !mySections.includes(t.section));
      if (base.length) sets.push({ name: "My Stamps", panel: "stampCollection", tools: base });
      for (const sec of mySections) {
        const list = myStamps.filter((t) => t.section === sec);
        if (list.length) sets.push({ name: sec, panel: "stampCollection", tools: list });
      }
    }
    if (sets.length === 0) {
      setImportNotice({ kind: "warn", text: "Create or save at least one custom stamp before exporting." });
      return;
    }
    const slug = (sectionFilter || "redline-stamps").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") || "stamps";
    await saveTextViaPicker(`${slug}.amtc`, "amtc", serializeToolChestBundle(sectionFilter || "Redline Stamps", sets), "application/json");
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    const text = await file.text().catch(() => null);
    if (text === null) {
      setImportNotice({ kind: "warn", text: `Could not read “${file.name}”.` });
      return;
    }
    const parsed = parseToolChestBundle(text, file.name, { preferredPanel: "stampCollection" });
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
    setImportNotice({
      kind: parsed.refused.length > 0 || added === 0 ? "warn" : "ok",
      text: added > 0
        ? `Imported ${added} stamp${added === 1 ? "" : "s"} / tool${added === 1 ? "" : "s"} into ${sectionsAdded.map((s) => `“${s}”`).join(", ")} (${UNDO_HINT}).`
        : "No valid stamps were found in that file.",
    });
  };

  const setView = (v: "symbol" | "detail") =>
    useSettingsStore.getState().update((s) => ({ ...s, stampCollection: { ...s.stampCollection, view: v } }));
  const setIconSize = (n: number) =>
    useSettingsStore.getState().update((s) => ({ ...s, stampCollection: { ...s.stampCollection, iconSize: n } }));

  const addSelectionAsStamp = () => {
    if (selectedMarkups.length === 1 && selectedMarkups[0].type === "symbol") saveMarkupAsStamp(selectedMarkups[0]);
    else if (selectedMarkups.length) saveMarkupsAsStamp(selectedMarkups);
  };
  // Placing a stamp: a group arms the composite placer; a symbol arms the glyph.
  const placeStamp = (t: CustomTool) => {
    if (t.baseTool === "group") {
      useSceneStore.getState().setActiveStampGroup(t);
      useRecentToolsStore.getState().push(t);
    } else {
      applyTool(t);
    }
  };

  const openPanelMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const items: ContextMenuItem[] = [
      { label: view === "symbol" ? "✓ Symbol view" : "Symbol view", onClick: () => setView("symbol") },
      { label: view === "detail" ? "✓ Detail view" : "Detail view", onClick: () => setView("detail") },
      { label: "Add selection as stamp", separatorBefore: true, disabled: !capturable, onClick: addSelectionAsStamp },
      { label: "Import Stamps / Tool Chest (.amtc, .json, .btx)…", separatorBefore: true, onClick: () => importFileRef.current?.click() },
      { label: "Export Stamps (.amtc)…", onClick: () => void exportStampsAmtc() },
    ];
    setMenu({ x: r.left, y: r.bottom, items });
  };

  /**
   * Delete a saved stamp — behind a confirmation, because nothing else guards it.
   *
   * ⚠⚠ **Defect 34.** Deleting a My Stamp was one click with no dialog (✅ measured
   * on `:97`: 24 frames across the click, mean screen brightness flat at 0.3514 in
   * every one, so nothing was ever presented) and there was **no undo for
   * settings** — worse, the `Ctrl+Z` a user reached for next travelled past this
   * into the DOCUMENT history: it removed two markups from the sheet instead
   * (Markups List 4 → 2). A composite stamp is not cheap to recreate either; it
   * captured a selection that may no longer exist.
   *
   * ⚠ **Both halves are built now, and they are different guards.** The confirm
   * is the owner's call of 2026-08-13; the settings undo stack
   * (`engine/settings/settingsHistory.ts`) is his call of 2026-08-14, and it is
   * why {@link UNDO_HINT} replaced the "This cannot be undone." this dialog used
   * to say. The confirm still earns its place — undo does not help a user who
   * did not notice.
   *
   * ⚠ This is NOT one of defect 24's nine sites. Those had written
   * `if (!window.confirm(…)) return;` and lost the guard to the platform; this one
   * never had a guard at all.
   */
  const deleteStamp = async (tool: CustomTool) => {
    const ok = await confirmAction({
      message: `Delete “${tool.name}”? (${UNDO_HINT})`,
      confirmLabel: "Delete",
    });
    if (ok) deleteMyTool(tool.id);
  };

  const openStampMenu = (
    e: React.MouseEvent,
    tool: CustomTool,
    set: StampSet,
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
      ...(tool.section ? [{ label: "Move to My Stamps (ungrouped)", onClick: () => setToolSection(tool.id, undefined) } as ContextMenuItem] : []),
    ];
    // ⚠ Up/Down move one slot in THIS section's rendered list — see defect 33 in
    // `moveMyTool`. The bound and the swap must read the same list, or a greyed
    // item is just the defect in a different costume.
    const sibIds = siblings.map((t) => t.id);
    const items: ContextMenuItem[] =
      set === "my"
        ? [
            { label: "Place", onClick: () => placeStamp(tool) },
            // ⚠ Defect 32: the name row only exists in Detail view, so renaming
            // shows it. `revealToolNames` carries the reasoning.
            { label: "Rename", separatorBefore: true, onClick: () => { revealToolNames("stampCollection"); setEditing(tool.id); } },
            { label: "Move Up", disabled: index === 0, onClick: () => moveMyTool(tool.id, -1, sibIds) },
            { label: "Move Down", disabled: index === siblings.length - 1, onClick: () => moveMyTool(tool.id, 1, sibIds) },
            ...moveTargets,
            { label: "Delete", separatorBefore: true, onClick: () => deleteStamp(tool) },
          ]
        : [{ label: "Place", onClick: () => placeStamp(tool) }];
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const renderStamp = (tool: CustomTool, set: StampSet, index: number, siblings: readonly CustomTool[]) => {
    const isEditing = editing === tool.id;
    const isArmed =
      activeTool === "stamp" &&
      ((tool.baseTool === "group" && activeStampGroup?.id === tool.id) ||
        (tool.baseTool === "symbol" && !activeStampGroup && activeSymbolId === tool.symbolId));
    return (
      <div key={tool.id} className={`tbx-tool tbx-tool--${view}${isArmed ? " sel" : ""}`} onContextMenu={(e) => openStampMenu(e, tool, set, index, siblings)}>
        <button className="tbx-tool-btn" onClick={() => placeStamp(tool)} title={`Place ${tool.name}`}>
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

  const openSectionMenu = (e: React.MouseEvent, name: string, count: number) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "Rename", onClick: () => setEditingSection(name) },
        { label: "Export section (.amtc)…", disabled: count === 0, onClick: () => void exportStampsAmtc(name) },
        {
          label: "Delete section",
          separatorBefore: true,
          onClick: () => {
            if (count > 0) {
              void confirmAction({
                message: `Delete section “${name}”? (${UNDO_HINT})`,
                confirmLabel: "Delete",
              }).then((ok) => ok && deleteMyToolsSection(name, "stampCollection"));
            } else {
              deleteMyToolsSection(name, "stampCollection");
            }
          },
        },
      ],
    });
  };

  const q = filter.trim().toLowerCase();

  const section = (
    key: string,
    title: string,
    tools: readonly CustomTool[],
    set: StampSet,
    empty: string,
    sectionName?: string,
  ) => {
    if (hiddenSections.includes(key)) return null;
    const shownTools = q ? tools.filter((t) => t.name.toLowerCase().includes(q)) : tools;
    if (q && shownTools.length === 0) return null;
    const isCollapsed = q ? false : collapsed[key];
    const isEditing = sectionName != null && editingSection === sectionName;
    return (
      <section className="tbx-set" key={key}>
        <button
          className="tbx-set-head"
          onClick={() => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}
          onContextMenu={sectionName != null ? (e) => openSectionMenu(e, sectionName, tools.length) : undefined}
        >
          <span className={`tbx-caret${isCollapsed ? " collapsed" : ""}`}>▾</span>
          {isEditing ? (
            <input
              className="tbx-rename tbx-set-title"
              autoFocus
              defaultValue={sectionName}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                renameMyToolsSection(sectionName!, e.target.value, "stampCollection");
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
        {!isCollapsed &&
          (shownTools.length === 0 ? (
            <p className="pnl-note tbx-empty">{empty}</p>
          ) : (
            <div className={`tbx-grid tbx-grid--${view}`}>{shownTools.map((t, i) => renderStamp(t, set, i, shownTools))}</div>
          ))}
      </section>
    );
  };

  // Library categories (the symbol registry, grouped), in the user's saved order.
  const catalog = orderByKeys(
    SYMBOL_GROUPS.map((g) => ({
      key: `sym-${g.group}`,
      title: g.label,
      tools: SYMBOL_TOOLS.filter((t) => getSymbol(t.symbolId ?? "")?.group === g.group),
    })),
    (c) => c.key,
    categoryOrder,
  );

  const allSectionMeta = [
    { key: "my", title: "My Stamps" },
    ...mySections.map((name) => ({ key: `mysec-${name}`, title: name })),
    ...catalog.map((c) => ({ key: c.key, title: c.title })),
  ];

  const setHidden = (key: string, hidden: boolean) =>
    useSettingsStore.getState().update((st) => ({
      ...st,
      stampCollection: {
        ...st.stampCollection,
        hiddenSections: hidden
          ? [...new Set([...st.stampCollection.hiddenSections, key])]
          : st.stampCollection.hiddenSections.filter((k) => k !== key),
      },
    }));

  const openSectionsMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const anyHidden = allSectionMeta.some((s) => hiddenSections.includes(s.key));
    setMenu({
      x: r.left,
      y: r.bottom,
      items: [
        ...allSectionMeta.map((s): ContextMenuItem => {
          const hidden = hiddenSections.includes(s.key);
          return {
            label: `${hidden ? "\u00a0\u00a0" : "✓ "}${s.title}`,
            title: hidden ? `Show “${s.title}”` : `Hide “${s.title}”`,
            onClick: () => setHidden(s.key, !hidden),
          };
        }),
        {
          label: "Show all sections",
          separatorBefore: true,
          disabled: !anyHidden,
          onClick: () =>
            useSettingsStore.getState().update((st) => ({
              ...st,
              stampCollection: { ...st.stampCollection, hiddenSections: [] },
            })),
        },
      ],
    });
  };

  return (
    // ⚠ Touching this panel aims `Ctrl+Z` at the SETTINGS stack. Capture phase,
    // because the rename input stops propagation. `state/undoScopeStore.ts` has
    // the rest — the context-menu verbs are covered by the other half of the
    // rule, since the menu is a portal and its clicks land on neither surface.
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`} onPointerDownCapture={claimSettingsUndo}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.stamp-collection" /></span>
        <button className="pnl-head-btn" onClick={openSectionsMenu} aria-label="Stamp sections" aria-haspopup="menu" title="Sections — show or hide">
          ☰
        </button>
        <button className="pnl-head-btn" onClick={openPanelMenu} aria-label="Stamp Collection menu" aria-haspopup="menu" title="Stamp Collection menu">
          ⋮
        </button>
      </div>

      <div className="pnl-body pnl-scroll">
        {activeDef && activeToolObj && (
          <div className="stp-active-bar">
            <div className="stp-active-top">
              <SymbolSwatch
                tool={activeToolObj}
                size={32}
                labelOverride={activeSymbolLabel ?? activeDef.defaultLabel}
              />
              <div className="stp-active-meta">
                <span className="stp-active-title">{activeDef.name}</span>
                <span className="pnl-note">
                  {activeDef.hasLabel ? "Edit before placing on sheet" : "Click sheet to place stamp"}
                </span>
              </div>
              <button
                type="button"
                className="tool"
                onClick={() => useSceneStore.getState().setActiveTool("select")}
                title="Exit stamp placement mode"
              >
                Done
              </button>
            </div>
            {activeDef.hasLabel && (
              <div className="stp-active-edit">
                <input
                  type="text"
                  className="pnl-inp"
                  value={activeSymbolLabel ?? activeDef.defaultLabel ?? ""}
                  placeholder={activeDef.labelHint ?? "Stamp text…"}
                  aria-label={`${activeDef.name} label`}
                  onChange={(e) => useSceneStore.getState().setActiveSymbolLabel(e.target.value)}
                />
                <div className="stp-active-row">
                  {hasStampTokens(activeSymbolLabel ?? activeDef.defaultLabel) ? (
                    <span className="pnl-note">
                      Next: {previewStampLabel(activeSymbolLabel ?? activeDef.defaultLabel)}
                    </span>
                  ) : (
                    <label className="pnl-check" title="Automatically advance numbers or letters after each placement">
                      <input
                        type="checkbox"
                        checked={activeSymbolAutoIncrement}
                        onChange={(e) => useSceneStore.getState().setActiveSymbolAutoIncrement(e.target.checked)}
                      />
                      Auto-increment
                    </label>
                  )}
                  <button
                    type="button"
                    className="tool"
                    onClick={() => useSceneStore.getState().setActiveSymbolLabel(activeDef.defaultLabel ?? "")}
                    title={`Reset to default (${activeDef.defaultLabel ?? ""})`}
                  >
                    Reset
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        <div className="pnl-toolbar">
          <input
            type="text"
            className="pnl-search-input"
            placeholder={tr("stamps.filterPlaceholder")}
            aria-label="Filter stamps"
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
          <button className="tbx-add-btn" onClick={() => setCreateOpen(true)} title="Build a custom text, dynamic, image, or PDF stamp">
            + Create Stamp…
          </button>
          <button className="tbx-add-btn" onClick={addSelectionAsStamp} disabled={!capturable} title={capturable ? "Save selected markup(s) to My Stamps" : "Select one or more markups to save as a stamp"}>
            + Save Selection
          </button>
          {newSectionOpen ? (
            <input
              className="tbx-newsec"
              autoFocus
              placeholder="Section name…"
              onBlur={(e) => {
                addMyToolsSection(e.target.value, "stampCollection");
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
        {section("my", "My Stamps", myStamps.filter((t) => !t.section || !mySections.includes(t.section)), "my", "No custom stamps. Select markup(s) on the page to save as a stamp.")}
        {mySections.map((name) =>
          section(`mysec-${name}`, name, myStamps.filter((t) => t.section === name), "my", `Empty. Right-click a stamp to move it here.`, name),
        )}
        {catalog.map((c) => section(c.key, c.title, c.tools, "library", ""))}
      </div>

      <div className="tbx-foot">
        <span className="tbx-foot-label">Size</span>
        <input className="tbx-size" type="range" min={20} max={64} step={2} value={iconSize} onChange={(e) => setIconSize(Number(e.target.value))} aria-label="Stamp size" />
      </div>

      {importNotice && (
        <div className="pnl-section" style={{ display: "flex", alignItems: "flex-start", gap: 6 }}>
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
        data-testid="stamps-import-input"
        accept=".amtc,.json,.btx,application/json,application/xml,text/xml"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.currentTarget.files?.[0] ?? null;
          e.currentTarget.value = "";
          void handleImportFile(f);
        }}
      />

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      <CustomStampDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </div>
  );
}
