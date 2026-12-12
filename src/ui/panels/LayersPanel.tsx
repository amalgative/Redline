import { useEffect, useMemo, useReducer, useRef, useState } from "react";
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
import { history } from "../../engine/commands/history";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { bus } from "../../ipc/bus";
import { useDockOrientation } from "./useDockOrientation";
import { conductor } from "../../engine/conductor/conductor";
import { PanelMenu, actionItem, usePanelMenu } from "./panelMenu";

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

  // Inline-rename state.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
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

  /**
   * The BACKGROUND menu — the space below the rows, and the whole body while the
   * list is empty.
   *
   * ⚠ One item, deliberately. Everything else this panel does needs a layer to
   * do it to, and a background menu padded with rows that are always disabled
   * teaches a drafter that right-clicking here is not worth doing.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    actionItem("layer.create", () => ({ docId, name: `Layer ${layers.length + 1}` }), {
      label: "New layer",
      disabled: !docId,
      title: docId ? undefined : "Open a document first",
    }),
  ];

  return (
    <div ref={wrapRef} className={`lyr-wrap lyr-wrap--${orientation}`}>
      <div className="lyr-head">
        <span className="lyr-title">Layers</span>
        <button className="lyr-add" onClick={addLayer} title="Add layer" aria-label="Add layer">
          +
        </button>
      </div>

      <div className="lyr-scroll" onContextMenu={bgMenu.open}>
        {layers.length === 0 && <div className="lyr-hint">No layers — click + to add one.</div>}
        {layers.map((l, i) => {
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
                title={l.visible ? "Visible — click to hide" : "Hidden — click to show"}
              >
                <EyeIcon off={!l.visible} />
              </button>
              <button
                className={`lyr-icn${l.locked ? " on" : ""}`}
                onClick={() => toggleLocked(l)}
                aria-pressed={l.locked}
                aria-label={l.locked ? "Unlock layer" : "Lock layer"}
                title={l.locked ? "Locked — click to unlock" : "Unlocked — click to lock"}
              >
                <LockIcon locked={l.locked} />
              </button>
              <button
                className={`lyr-icn${l.printable ? "" : " off"}`}
                onClick={() => togglePrintable(l)}
                aria-pressed={!l.printable}
                aria-label={l.printable ? "Set layer to not print" : "Set layer to print"}
                title={l.printable ? "Prints — click for no-print" : "No-print — click to print"}
              >
                <PrintIcon off={!l.printable} />
              </button>
              <input
                type="radio"
                className="lyr-radio"
                name={`active-layer-${docId}`}
                checked={active}
                onChange={() => setActive(l)}
                title="Make active (new markups land here)"
                aria-label={`Make ${l.name} the active layer`}
              />
              <input
                type="color"
                className="lyr-swatch"
                value={l.colorHint ?? "#8a8f98"}
                onChange={(e) => setColor(l, e.target.value)}
                title="Layer color (grouping hint)"
                aria-label={`${l.name} color`}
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
                  onDoubleClick={() => startRename(l)}
                  title={`${l.name} (double-click to rename)`}
                >
                  {l.name}
                </span>
              )}
              <span className="lyr-count" title="Markups on this layer">
                {counts.get(l.id) ?? 0}
              </span>
              {selection.length > 0 && !active && (
                <button
                  className="lyr-act"
                  onClick={() => assignSelection(l)}
                  title={`Move ${selection.length} selected markup(s) here`}
                  aria-label="Assign selection to this layer"
                >
                  ⇐
                </button>
              )}
              <button
                className="lyr-act"
                onClick={() => move(i, -1)}
                disabled={i === 0}
                title="Move up"
                aria-label="Move layer up"
              >
                ↑
              </button>
              <button
                className="lyr-act"
                onClick={() => move(i, 1)}
                disabled={i === layers.length - 1}
                title="Move down"
                aria-label="Move layer down"
              >
                ↓
              </button>
              <button
                className="lyr-act lyr-del"
                onClick={() => removeLayer(l)}
                title="Delete layer (markups move to another layer)"
                aria-label="Delete layer"
              >
                ✕
              </button>
            </div>
          );
        })}

        {ocgs && ocgs.length > 0 && (
          <>
            <div className="lyr-section">PDF Layers</div>
            {ocgs.map((g) => (
              <div key={g.id} className="lyr-row">
                <button
                  className={`lyr-icn${g.visible ? "" : " off"}`}
                  onClick={() => toggleOcg(g)}
                  aria-pressed={!g.visible}
                  aria-label={g.visible ? "Hide PDF layer" : "Show PDF layer"}
                  title={g.visible ? "Visible — click to hide" : "Hidden — click to show"}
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
