import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Select } from "../common/Select";
import { ColorField } from "../common/ColorField";
import { useColorFieldText } from "../colorFieldText";
import { useT } from "../useT";
import type { DockviewPanelApi } from "dockview-react";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { docRegistry } from "../../engine/documents/registry";
import type { OptionalContentGroup } from "../../engine/render/PdfRenderer";
import { type Layer } from "../../engine/scene/layer";
import {
  AssignMarkupsToLayerCommand,
  DeleteLayerCommand,
  ReorderLayersCommand,
  UpdateLayerCommand,
} from "../../engine/commands/layerCommands";
import { CompositeCommand, history } from "../../engine/commands/history";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { bus } from "../../ipc/bus";
import { useDockOrientation } from "./useDockOrientation";
import { conductor } from "../../engine/conductor/conductor";
import { PanelMenu, actionItem, usePanelMenu } from "./panelMenu";
import { pickSaveAnyFile, writeFileBytes } from "../../ipc/commands";
import {
  BUILTIN_LAYER_PRESETS,
  resolvePresetOcgVisibility,
  serializeLayerPresetsJson,
  useLayerPresetStore,
  type LayerPreset,
} from "../../state/layerPresetStore";

/** Eye (visible) / eye-off (hidden) glyph. */
function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <path
        d="M1 8s2.5-4.5 7-4.5S15 8 15 8s-2.5 4.5-7 4.5S1 8 1 8Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      {off && <path d="M2.5 2.5l11 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />}
    </svg>
  );
}

/** Padlock: closed (locked) / open (unlocked). */
function LockIcon({ locked }: { locked: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <rect x="3.5" y="7" width="9" height="6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path
        d={locked ? "M5.5 7V5a2.5 2.5 0 0 1 5 0v2" : "M5.5 7V5a2.5 2.5 0 0 1 5 0"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  );
}

/** Printer glyph; a slash when the layer is set to NOT print. */
function PrintIcon({ off }: { off: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <path d="M4 6.5V2.5h8v4" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <rect x="2" y="6.5" width="12" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <rect x="4.5" y="10" width="7" height="3.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
      {off && <path d="M2.5 2.5l11 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />}
    </svg>
  );
}

/**
 * Layers panel — the active document's markup layers plus (read-mostly) the
 * PDF's own baked-in Optional Content Groups. Chrome only: reads the scene store
 * and dispatches through the command engine (structural layer edits are
 * undoable); the active-layer choice is view state (setActiveLayer). Flat for
 * now (spec §layers wants a nested OCG tree later). OCG toggles go through the
 * renderer and invalidate the page raster so the canvas re-renders.
 */
export function LayersPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined)) ?? EMPTY_SCENE;
  const { layers, activeLayerId, markups, selection } = scene;

  // Markup count per layer (for the row badge).
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const mk of markups) if (mk.layerId) m.set(mk.layerId, (m.get(mk.layerId) ?? 0) + 1);
    return m;
  }, [markups]);

  // Inline-rename state & filter.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [filter, setFilter] = useState("");
  const customPresets = useLayerPresetStore((s) => s.presets);
  const saveLayerPreset = useLayerPresetStore((s) => s.savePreset);
  const importLayerPresetsJson = useLayerPresetStore((s) => s.importPresetsJson);
  const allPresets = useMemo<LayerPreset[]>(
    () => [...BUILTIN_LAYER_PRESETS, ...customPresets],
    [customPresets],
  );
  const [presetId, setPresetId] = useState<string>(BUILTIN_LAYER_PRESETS[0]!.id);
  const [presetNote, setPresetNote] = useState<string | null>(null);
  const presetFileRef = useRef<HTMLInputElement>(null);
  /** Row context menu: viewport position + the layer it was opened on. */
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);

  // PDF Optional Content Groups (baked-in layers). undefined = not yet fetched.
  const rt = activeDocId ? docRegistry.get(activeDocId) : undefined;
  const [ocgs, setOcgs] = useState<OptionalContentGroup[] | null | undefined>(undefined);
  /**
   * ⚠ The OCG list comes from the FILE, so it is stale the moment anything
   * replaces the document's bytes — the same shape that left File Properties
   * and Forms showing the old document after a conductor action. Weaker here
   * (no shipped action edits optional content, so nothing reproduced in the
   * browser) but it is one line and the alternative is rediscovering it.
   */
  const [ocgKey, reloadOcgs] = useReducer((n: number) => n + 1, 0);
  useEffect(
    () => bus.on("document:bytesChanged", (e) => { if (e.docId === activeDocId) reloadOcgs(); }),
    [activeDocId],
  );
  useEffect(() => {
    setOcgs(undefined);
    if (!rt) return;
    let cancelled = false;
    rt.renderer
      .getOptionalContentGroups()
      .then((g) => !cancelled && setOcgs(g))
      .catch(() => !cancelled && setOcgs(null));
    return () => {
      cancelled = true;
    };
  }, [rt, ocgKey]);

  /**
   * The BACKGROUND menu — the space below the rows, and the whole body while the
   * list is empty.
   *
   * ⚠ Declared before any early return so opening the first document or closing
   * the last one never changes the hook count between renders.
   */
  const bgMenu = usePanelMenu();

  if (!activeDocId) {
    return (
      <div ref={wrapRef} className={`lyr-wrap lyr-wrap--${orientation} lyr-empty`}>
        No document open
      </div>
    );
  }

  const docId = activeDocId;

  /**
   * ⚠ Through the conductor (convention rule 5) rather than `new
   * AddLayerCommand(...)` inline — which is what this was, and it was the panel's
   * only remaining inline command. `layer.create` builds the same layer with the
   * same `makeLayer` and executes the same command, so the change is a seam, not
   * a behaviour; what it buys is that the `+` button, the background menu and an
   * AI client all add a layer one way.
   */
  const addLayer = () =>
    void conductor.dispatch("layer.create", { docId, name: `Layer ${layers.length + 1}` });
  const toggleVisible = (l: Layer) =>
    history.execute(new UpdateLayerCommand(docId, l.id, { visible: !l.visible }));
  const setAllVisible = (visible: boolean) => {
    const cmds = layers
      .filter((l) => l.visible !== visible)
      .map((l) => new UpdateLayerCommand(docId, l.id, { visible }));
    if (cmds.length) history.execute(new CompositeCommand(visible ? "Show all layers" : "Hide all layers", cmds));
  };
  const toggleLocked = (l: Layer) =>
    history.execute(new UpdateLayerCommand(docId, l.id, { locked: !l.locked }));
  const togglePrintable = (l: Layer) =>
    history.execute(new UpdateLayerCommand(docId, l.id, { printable: !l.printable }));
  const setColor = (l: Layer, colorHint: string) => {
    if ((l.colorHint ?? "") !== colorHint)
      history.execute(new UpdateLayerCommand(docId, l.id, { colorHint }));
  };
  const setActive = (l: Layer) => useSceneStore.getState().setActiveLayer(docId, l.id);
  const assignSelection = (l: Layer) => {
    if (selection.length) history.execute(new AssignMarkupsToLayerCommand(docId, selection, l.id));
  };
  const removeLayer = (l: Layer) => {
    const reassignTo = layers.find((x) => x.id !== l.id)?.id ?? null;
    history.execute(new DeleteLayerCommand(docId, l.id, reassignTo));
  };
  const move = (index: number, dir: -1 | 1) => {
    const next = index + dir;
    if (next < 0 || next >= layers.length) return;
    const arr = layers.slice();
    [arr[index], arr[next]] = [arr[next], arr[index]];
    history.execute(new ReorderLayersCommand(docId, arr));
  };

  /**
   * Row menu — the ROADMAP's right-click convention, Bookmarks is the worked
   * example. Baseline order: primary action · CRUD · move · panel-specific.
   *
   * ⚠ Every item calls the SAME handler the row's own control calls. A menu that
   * rebuilt the verb would drift into doing something subtly different under the
   * same name, which is rule 6 read sideways.
   *
   * ⚠ Acts on the layer the menu was OPENED on, captured in `menu.id` — not on
   * the active layer. Right-clicking a row you had not activated must not
   * silently rename a different one.
   */
  const rowMenuItems = (l: Layer, i: number): ContextMenuItem[] => [
    { label: "Make active", onClick: () => setActive(l), disabled: l.id === activeLayerId },
    { label: "New layer", separatorBefore: true, onClick: addLayer },
    { label: "Rename…", onClick: () => startRename(l) },
    // ⚠ Disabled on the LAST layer: `removeLayer` reassigns orphaned markups to
    // another layer, and with none left there is nowhere to put them.
    { label: "Delete", onClick: () => removeLayer(l), disabled: layers.length < 2 },
    { label: "Move up", separatorBefore: true, onClick: () => move(i, -1), disabled: i === 0 },
    { label: "Move down", onClick: () => move(i, 1), disabled: i === layers.length - 1 },
    { label: l.visible ? "Hide" : "Show", separatorBefore: true, onClick: () => toggleVisible(l) },
    { label: l.locked ? "Unlock" : "Lock", onClick: () => toggleLocked(l) },
    { label: l.printable ? "Do not print" : "Print", onClick: () => togglePrintable(l) },
    {
      label: `Assign selection${selection.length ? ` (${selection.length})` : ""}`,
      separatorBefore: true,
      onClick: () => assignSelection(l),
      disabled: !selection.length,
    },
  ];

  const startRename = (l: Layer) => {
    setEditingId(l.id);
    setDraft(l.name);
  };
  const commitRename = () => {
    if (editingId) {
      const name = draft.trim();
      const cur = layers.find((l) => l.id === editingId);
      if (name && cur && name !== cur.name) {
        history.execute(new UpdateLayerCommand(docId, editingId, { name }));
      }
    }
    setEditingId(null);
  };

  const toggleOcg = (g: OptionalContentGroup) => {
    if (!rt) return;
    const next = !g.visible;
    setOcgs((prev) => prev?.map((x) => (x.id === g.id ? { ...x, visible: next } : x)) ?? prev);
    void rt.renderer.setOptionalContentVisibility(g.id, next).then(() => {
      bus.emit("raster:invalidated", { docId });
    });
  };

  const applyLayerPreset = async (id: string) => {
    const preset = allPresets.find((p) => p.id === id);
    if (!preset) return;
    let changedOcg = 0;
    if (rt && ocgs && ocgs.length > 0) {
      const updates = resolvePresetOcgVisibility(preset, ocgs);
      if (updates.length > 0) {
        const map = new Map(updates.map((u) => [u.id, u.visible]));
        setOcgs((prev) => prev?.map((g) => (map.has(g.id) ? { ...g, visible: map.get(g.id)! } : g)) ?? prev);
        for (const u of updates) {
          await rt.renderer.setOptionalContentVisibility(u.id, u.visible);
        }
        bus.emit("raster:invalidated", { docId });
        changedOcg = updates.length;
      }
    }
    if (preset.markupLayerVisibility && docId) {
      const cmds = layers
        .filter((l) => preset.markupLayerVisibility![l.name] !== undefined && preset.markupLayerVisibility![l.name] !== l.visible)
        .map((l) => new UpdateLayerCommand(docId, l.id, { visible: preset.markupLayerVisibility![l.name]! }));
      if (cmds.length > 0) history.execute(new CompositeCommand(`Apply layer preset "${preset.name}"`, cmds));
    }
    setPresetNote(`Applied "${preset.name}"${changedOcg ? ` (${changedOcg} PDF layers)` : ""}.`);
  };

  const saveCurrentAsPreset = () => {
    const ocgVisibility: Record<string, boolean> = {};
    for (const g of ocgs ?? []) ocgVisibility[g.name] = g.visible;
    const markupLayerVisibility: Record<string, boolean> = {};
    for (const l of layers) markupLayerVisibility[l.name] = l.visible;
    const saved = saveLayerPreset({
      name: `Preset ${customPresets.length + 1}`,
      ocgVisibility,
      markupLayerVisibility,
    });
    setPresetId(saved.id);
    setPresetNote(`Saved "${saved.name}".`);
  };

  const bgItems: ContextMenuItem[] = [
    actionItem("layer.create", () => ({ docId, name: `Layer ${layers.length + 1}` }), {
      label: "New layer",
      disabled: !docId,
      title: docId ? undefined : "Open a document first",
    }),
  ];

  const q = filter.trim().toLowerCase();
  const shownLayers = q ? layers.filter((l) => l.name.toLowerCase().includes(q)) : layers;
  const shownOcgs = ocgs ? (q ? ocgs.filter((g) => g.name.toLowerCase().includes(q)) : ocgs) : ocgs;
  const anyVisible = layers.some((l) => l.visible);
  const anyHidden = layers.some((l) => !l.visible);

  return (
    <div ref={wrapRef} className={`lyr-wrap lyr-wrap--${orientation}`}>
      <div className="lyr-head">
        <span className="lyr-title">Layers</span>
        {layers.length > 0 && (
          <>
            <button
              className="lyr-act"
              onClick={() => setAllVisible(true)}
              disabled={!anyHidden}
              title="Show all layers"
              aria-label="Show all layers"
            >
              Show
            </button>
            <button
              className="lyr-act"
              onClick={() => setAllVisible(false)}
              disabled={!anyVisible}
              title="Hide all layers"
              aria-label="Hide all layers"
            >
              Hide
            </button>
          </>
        )}
        <button className="lyr-add" onClick={addLayer} title="Add layer" aria-label="Add layer">
          +
        </button>
      </div>
      <div className="pnl-search-opts" data-testid="layers-presets-bar">
        <div className="pnl-toolbar">
          <span data-testid="layers-preset-select">
            <Select
              className="pnl-inp"
              ariaLabel="Layer preset"
              value={presetId}
              onChange={(v) => setPresetId(v)}
              options={allPresets.map((p) => ({ value: p.id, label: p.name }))}
            />
          </span>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            data-testid="layers-preset-apply"
            onClick={() => void applyLayerPreset(presetId)}
          >
            {tr("layers.apply")}
          </button>
        </div>
        <div className="pnl-toolbar">
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            data-testid="layers-preset-save"
            onClick={saveCurrentAsPreset}
          >
            {tr("layers.save")}
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            data-testid="layers-preset-export"
            disabled={customPresets.length === 0}
            onClick={() => {
              void (async () => {
                const out = await pickSaveAnyFile("layer-presets.amlayers.json");
                if (!out) return;
                await writeFileBytes(out, new TextEncoder().encode(serializeLayerPresetsJson(customPresets)), "application/json");
                setPresetNote(`Exported ${customPresets.length} preset(s).`);
              })();
            }}
          >
            {tr("layers.export")}
          </button>
          <input
            ref={presetFileRef}
            type="file"
            accept=".json,.amlayers.json"
            className="pnl-hidden-file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              void f.text().then((txt) => {
                const imported = importLayerPresetsJson(txt);
                setPresetNote(
                  imported ? `Imported ${imported.length} preset(s).` : "Invalid .amlayers.json file.",
                );
              });
            }}
          />
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            data-testid="layers-preset-import"
            onClick={() => presetFileRef.current?.click()}
          >
            {tr("layers.import")}
          </button>
        </div>
        {presetNote && <div className="pnl-note" role="status" aria-live="polite">{presetNote}</div>}
      </div>
      {(layers.length + (ocgs?.length ?? 0)) >= 4 && (
        <div className="pnl-toolbar">
          <input
            type="text"
            className="pnl-input"
            placeholder={tr("layers.filterPlaceholder")}
            aria-label="Filter layers"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <button className="lyr-act" onClick={() => setFilter("")} title="Clear filter" aria-label="Clear filter">
              ×
            </button>
          )}
        </div>
      )}

      <div className="lyr-scroll" onContextMenu={bgMenu.open}>
        {layers.length === 0 && <div className="lyr-hint">No markup layers. Click + to add.</div>}
        {layers.length > 0 && shownLayers.length === 0 && !shownOcgs?.length && (
          <div className="lyr-hint">No layers match “{filter.trim()}”.</div>
        )}
        {shownLayers.map((l) => {
          const active = l.id === activeLayerId;
          return (
            <div
              key={l.id}
              className={`lyr-row${active ? " active" : ""}`}
              style={l.colorHint ? { borderLeftColor: l.colorHint } : undefined}
              // ⚠ Record WHICH row, then open. Every item acts on `l`, so the
              // menu cannot act on a different layer than the one clicked —
              // the Bookmarks panel selects the row first for the same reason.
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, id: l.id });
              }}
            >
              <button
                className={`lyr-icn${l.visible ? "" : " off"}`}
                onClick={() => toggleVisible(l)}
                aria-pressed={!l.visible}
                aria-label={l.visible ? "Hide layer" : "Show layer"}
                title={l.visible ? "Hide layer" : "Show layer"}
              >
                <EyeIcon off={!l.visible} />
              </button>
              <button
                className={`lyr-icn${l.locked ? " on" : ""}`}
                onClick={() => toggleLocked(l)}
                aria-pressed={l.locked}
                aria-label={l.locked ? "Unlock layer" : "Lock layer"}
                title={l.locked ? "Unlock layer" : "Lock layer"}
              >
                <LockIcon locked={l.locked} />
              </button>
              <ColorField
                text={colorFieldText}
                allowNone={false}
                ariaLabel={`${l.name} color`}
                value={l.colorHint ?? "#8a8f98"}
                onChange={(v) => v && setColor(l, v)}
              />
              {editingId === l.id ? (
                <input
                  className="lyr-name-edit"
                  value={draft}
                  autoFocus
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    else if (e.key === "Escape") setEditingId(null);
                  }}
                />
              ) : (
                <span
                  className="lyr-name"
                  onClick={() => setActive(l)}
                  onDoubleClick={() => startRename(l)}
                  title={`${l.name}${active ? " (active)" : " — click to set active, double-click to rename"}`}
                >
                  {l.name}
                </span>
              )}
              {!l.printable && (
                <button
                  className="lyr-icn off"
                  onClick={() => togglePrintable(l)}
                  title="Does not print — click to enable printing"
                  aria-label="Enable layer printing"
                >
                  <PrintIcon off />
                </button>
              )}
              <span className="lyr-count" title="Markups on this layer">
                {counts.get(l.id) ?? 0}
              </span>
              <button
                className="lyr-act"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ x: r.left, y: r.bottom, id: l.id });
                }}
                title="Layer actions"
                aria-label={`Actions for ${l.name}`}
              >
                ⋯
              </button>
            </div>
          );
        })}

        {shownOcgs && shownOcgs.length > 0 && (
          <>
            <div className="lyr-section">PDF Layers</div>
            {shownOcgs.map((g) => (
              <div key={g.id} className="lyr-row">
                <button
                  className={`lyr-icn${g.visible ? "" : " off"}`}
                  onClick={() => toggleOcg(g)}
                  aria-pressed={!g.visible}
                  aria-label={g.visible ? "Hide PDF layer" : "Show PDF layer"}
                  title={g.visible ? "Hide layer" : "Show layer"}
                >
                  <EyeIcon off={!g.visible} />
                </button>
                <span className="lyr-name lyr-name--ocg" title={g.name}>
                  {g.name}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
      {menu && (() => {
        // ⚠ Resolve the layer FROM the id at render time. Holding the object
        // would go stale the moment an item mutated it (rename, visibility),
        // and a delete would leave the menu acting on a layer that is gone.
        const i = layers.findIndex((x) => x.id === menu.id);
        if (i < 0) return null;
        return (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            items={rowMenuItems(layers[i], i)}
            onClose={() => setMenu(null)}
          />
        );
      })()}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
