import { useEffect, useRef, useState } from "react";
import { Select } from "./common/Select";
import { useT } from "./useT";
import { useSettingsStore } from "../state/settingsStore";
import { Toggle } from "./common/Toggle";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { useModalEscape } from "./useModalEscape";
import type { BookmarkStructure, StructureNode } from "../engine/bookmarks/structures";
import {
  addChild,
  addSibling,
  canMove,
  isEmptyStructure,
  moveNode,
  newStructure,
  removeNode,
  removeStructure,
  renameNode,
  setNodeDynamic,
  updateStructure,
} from "../engine/bookmarks/structureEdit";

/**
 * Manage / Edit Bookmark Structures (Feature_list.md §1477-1532).
 *
 * The structures list, and the Edit Structure controls for the selected one:
 * Title, Leaf Color, per-object **Dynamic**, Add, Add Child, Modify, and the
 * up / down / delete buttons.
 *
 * ⚠ **Import / Export are NOT here.** §1477 stores structures as shareable XML,
 * and nobody in this project has seen the file Revu writes — promising a round
 * trip against a format we have never opened is the 14.6 cloud-pitch mistake
 * (rule 18). `docs/TODO.md` F5 costs it.
 *
 * ⚠⚠ **Relative vs Full Path (§1496) is NOT a separate decision** — it is part
 * of that same import/export item, and this file used to claim it "cites a spec
 * section outside the swept range". Both halves of that were wrong. The concept
 * is explained in this very file at §1641, and every mention inside §1477-1532
 * is about **the path to the Structure FILE** — "the default save location for
 * this Structure", "the Full Path to the Structure file", and §1490's *"To use
 * a shared Structure ▸ Existing"*. A path is only meaningful once a Structure
 * is a file on disk; ours live in `settings`. ⚠ §1530's looser wording
 * ("bookmarks created using the Structure use a Relative Path") describes the
 * same stored path, not a property of each bookmark. **Nothing to decide until
 * import/export exists.**
 *
 * ⚠⚠ Every edit writes straight through `settings.update`. The tree operations
 * are pure and id-addressed — see `engine/bookmarks/structureEdit.ts` for why
 * they are not `bookmarks.ts`'s path-addressed ones.
 */

interface Props {
  open: boolean;
  onClose: () => void;
}

export function ManageStructuresDialog({ open, onClose }: Props) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const structures = useSettingsStore((s) => s.settings.bookmarkStructures);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  useModalEscape(open && editing === null, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  /**
   * ⚠ Rule 47 — a mounted-once dialog takes its caller's intent in an EFFECT.
   * This one has no caller intent beyond "open", but the SELECTION still has to
   * be re-seeded: reopening with a stale id from a structure that has since been
   * deleted would show an empty editor and no way to tell why.
   */
  useEffect(() => {
    if (!open) return;
    setSelectedId((cur) => (cur && structures.some((s) => s.id === cur) ? cur : structures[0]?.id ?? null));
    setSelectedNode(null);
    setEditing(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const selected = structures.find((s) => s.id === selectedId) ?? null;

  const write = (next: BookmarkStructure[]) =>
    useSettingsStore.getState().update((s) => ({ ...s, bookmarkStructures: next }));

  const editTree = (fn: (nodes: StructureNode[]) => StructureNode[]) => {
    if (!selected) return;
    write(updateStructure(structures, selected.id, (s) => ({ ...s, nodes: fn(s.nodes) })));
  };

  const rows: { node: StructureNode; depth: number }[] = [];
  const walk = (ns: readonly StructureNode[], depth: number) => {
    for (const nd of ns) {
      rows.push({ node: nd, depth });
      walk(nd.children, depth + 1);
    }
  };
  if (selected) walk(selected.nodes, 0);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal dlg-modal--sm"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.structures.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>{tr("dlg.structures.title")}</strong></header>
        <div className="modal-body">
          <label className="frow">
            <span>Structure</span>
            <span className="act-reorder">
              <Select
                ariaLabel="Structure"
                value={selectedId ?? ""}
                onChange={(v) => { setSelectedId(v); setSelectedNode(null); }}
                options={structures.map((s) => ({ value: s.id, label: s.title }))}
              />
              <button className="tool" aria-label="Add structure"
                onClick={() => { const s = newStructure(); write([...structures, s]); setSelectedId(s.id); }}>
                + New
              </button>
              <button className="tool" aria-label="Delete structure" disabled={!selected}
                title={selected ? `Delete “${selected.title}” and every object in it` : undefined}
                onClick={() => {
                  if (!selected) return;
                  write(removeStructure(structures, selected.id));
                  setSelectedId(null);
                }}>
                Delete
              </button>
            </span>
          </label>

          {selected && (
            <>
              <label className="frow">
                <span>Title</span>
                <input type="text" aria-label="Structure title" value={selected.title}
                  onChange={(e) => write(updateStructure(structures, selected.id, (s) => ({ ...s, title: e.target.value })))} />
              </label>
              {/**
                * §1516 Leaf Color — applied to the LEAF of each bookmark this
                * Structure creates.
                *
                * ⚠⚠ The toggle exists because `<input type="color">` **cannot
                * express "no colour"** — an empty value renders as black, and
                * black is a colour a user might mean. Without the toggle there
                * would be no way back to "let the panel decide" once a colour
                * had been picked. ⚠ Off is the default: this app's chrome is
                * dark, so an unasked-for dark colour would make the label
                * invisible against the panel.
                */}
              <label className="frow">
                <span>Leaf color</span>
                <span className="act-reorder">
                  <Toggle
                    label="Color bookmark names"
                    checked={!!selected.leafColor}
                    ariaLabel="Color bookmark names"
                    title="Off: bookmarks use the panel's own text color"
                    inline
                    onChange={(v) =>
                      write(updateStructure(structures, selected.id, (s) => ({
                        ...s,
                        // ⚠ Seeded from the panel's text colour, not black, so
                        // turning it on never produces an invisible label.
                        leafColor: v ? "#e6e8ec" : "",
                      })))
                    }
                  />
                  {selected.leafColor ? (
                    <ColorField
                      text={colorFieldText}
                      allowNone={false}
                      ariaLabel="Leaf color"
                      value={selected.leafColor}
                      onChange={(v) =>
                        v && write(updateStructure(structures, selected.id, (s) => ({ ...s, leafColor: v })))
                      }
                    />
                  ) : (
                    <button
                      type="button"
                      className="colorfield colorfield--none"
                      aria-label="Leaf color"
                      disabled
                    />
                  )}
                </span>
              </label>

              <div className="pnl-toolbar">
                <button className="tool" aria-label="Add object"
                  onClick={() => editTree((ns) => addSibling(ns, selectedNode))}>Add</button>
                <button className="tool" aria-label="Add child object" disabled={!selectedNode}
                  onClick={() => selectedNode && editTree((ns) => addChild(ns, selectedNode))}>Add Child</button>
                <button className="tool" aria-label="Modify object" disabled={!selectedNode}
                  onClick={() => setEditing(selectedNode)}>Modify</button>
                <button className="tool" aria-label="Move object up"
                  disabled={!selectedNode || !selected || !canMove(selected.nodes, selectedNode, -1)}
                  onClick={() => selectedNode && editTree((ns) => moveNode(ns, selectedNode, -1))}>↑</button>
                <button className="tool" aria-label="Move object down"
                  disabled={!selectedNode || !selected || !canMove(selected.nodes, selectedNode, 1)}
                  onClick={() => selectedNode && editTree((ns) => moveNode(ns, selectedNode, 1))}>↓</button>
                <button className="tool" aria-label="Delete object" disabled={!selectedNode}
                  title="Deletes the object and everything under it"
                  onClick={() => { if (selectedNode) { editTree((ns) => removeNode(ns, selectedNode)); setSelectedNode(null); } }}>
                  Delete
                </button>
              </div>

              <div className="struct-tree" role="tree" aria-label="Structure objects">
                {isEmptyStructure(selected) ? (
                  /* ⚠ The state a user lands in the instant they press New, and
                     the one where "is this broken?" is the natural question. */
                  <p className="pnl-note">No objects yet. <strong>Add</strong> creates one.</p>
                ) : (
                  rows.map(({ node, depth }) => (
                    <div
                      key={node.id}
                      role="treeitem"
                      aria-level={depth + 1}
                      aria-selected={node.id === selectedNode}
                      data-node-id={node.id}
                      className={`struct-row${node.id === selectedNode ? " selected" : ""}`}
                      style={{ paddingLeft: `${depth * 16 + 8}px`, display: "flex", gap: "0.5rem", alignItems: "center" }}
                      onClick={() => setSelectedNode(node.id)}
                    >
                      {editing === node.id ? (
                        <input
                          className="tbx-rename"
                          autoFocus
                          defaultValue={node.name}
                          aria-label="Object name"
                          onClick={(e) => e.stopPropagation()}
                          onBlur={(e) => { editTree((ns) => renameNode(ns, node.id, e.target.value)); setEditing(null); }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.currentTarget.blur();
                            if (e.key === "Escape") setEditing(null);
                          }}
                        />
                      ) : (
                        <span onDoubleClick={() => setEditing(node.id)}>{node.name}</span>
                      )}
                      <span className="spacer" />
                      {/* §1518 — per OBJECT, and the default is static. */}
                      <Toggle
                        label="Dynamic"
                        checked={node.dynamic}
                        ariaLabel={`Dynamic: ${node.name}`}
                        title="The number advances each time a bookmark is created from this object"
                        inline
                        onChange={(v) => editTree((ns) => setNodeDynamic(ns, node.id, v))}
                      />
                    </div>
                  ))
                )}
              </div>
              <p className="hint">
                A <strong>dynamic</strong> object's trailing number advances to one more than the
                highest already used — <code>G-000</code>, <code>G-001</code>, <code>G-003</code> is
                followed by <code>G-004</code>, not <code>G-002</code>.
              </p>
            </>
          )}
          {!structures.length && <p className="pnl-note">No structures. <strong>+ New</strong> creates one.</p>}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="btn" onClick={onClose}>Done</button>
        </footer>
      </div>
    </div>
  );
}
