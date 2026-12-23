import type { Point } from "../../engine/geometry/hitTest";
import type { Command } from "../../engine/commands/history";
import {
  DeleteMarkupsCommand,
  ModifyMarkupsCommand,
  ReorderMarkupsCommand,
} from "../../engine/commands/markupCommands";
import { effectiveLocked, layerMap, type Layer } from "../../engine/scene/layer";
import { reorderForZ, type Markup, type ZOrderOp } from "../../engine/scene/markup";
import {
  appendArrowBranch,
  appendCalloutLeader,
  arrowBendPoint,
  calloutBendPoint,
  canArcVertex,
  insertArrowBend,
  insertCalloutBend,
  insertPolyVertex,
  nearestArrowBend,
  nearestCalloutBend,
  nearestPolyVertex,
  removeArrowBend,
  removeArrowBranchNear,
  removeCalloutBend,
  removeCalloutLeaderNear,
  removePolyVertex,
  togglePolyVertexArc,
} from "../../engine/scene/transform";
import type { Tool, ToolContext } from "../../engine/tools/Tool";
import type { ContextMenuItem } from "../common/ContextMenu";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { selectionBoundsOnPage } from "../../engine/scene/nudge";
import { promptAction } from "../../state/promptStore";
import { measureTextBox } from "./viewportHelpers";

export interface ViewportContextMenuDeps {
  docId: string;
  scale: number;
  scene: () => {
    layers: Layer[];
    markups: Markup[];
    selection: string[];
  };
  formatBrushActive: () => boolean;
  dispatch: (cmd: string, args: Record<string, unknown>) => void;
  execute: (cmd: Command) => void;
  emitPanelOpen: (id: string) => void;
  emitLegendEdit: (docId: string, id: string) => void;
  getTool: (id: string) => Tool;
  makeToolCtx: () => ToolContext;
  openTextEditor: (opts: { x: number; y: number; markupId: string }) => void;
  openCalloutEditor: (opts: { markupId: string }) => void;
  openDimTextEditor: (id: string) => void;
  openDimNoteEditor: (id: string) => void;
  copySelection: () => void;
  cutSelection: () => void;
  /** Overridable for tests; defaults to the themed prompt dialog. */
  promptFlagLabel?: (current: string) => string | null | Promise<string | null>;
  /** Optional BIM / 3D link integration callbacks. */
  bim?: {
    activeElement: () => { id: string; label: string } | null;
    inspect: (hit: Markup) => void;
    linkToActive: (hit: Markup) => void;
  };
}

/**
 * The ids a markup verb should act on: the whole selection when the markup
 * right-clicked is part of it, else just that markup.
 *
 * ⚠ Convention rule 4 (selection-count aware). The Markups List's row menu
 * already works this way; the canvas menu mostly acts on `hit.id` alone
 * because a fresh right-click collapses the selection to the hit — but a
 * right-click INSIDE an existing multi-selection keeps the group, and acting
 * on one of five there is the worse surprise.
 */
export function selectedIdsFor(selection: readonly string[], hit: Markup): string[] {
  return selection.length > 1 && selection.includes(hit.id) ? [...selection] : [hit.id];
}

/** Align / distribute items for a multi-selection right-click (act on the whole
 *  selection via the conductor, so they stay undoable + scriptable). */
export function alignMenuItems(
  count: number,
  docId: string,
  dispatch: ViewportContextMenuDeps["dispatch"],
): ContextMenuItem[] {
  const align = (mode: string) => () => dispatch("markup.align", { docId, mode });
  const dist = (axis: string) => () => dispatch("markup.distribute", { docId, axis });
  const items: ContextMenuItem[] = [
    { label: "Align Left", onClick: align("left") },
    { label: "Align Right", onClick: align("right") },
    { label: "Align Top", onClick: align("top") },
    { label: "Align Bottom", onClick: align("bottom") },
    { label: "Align Center", onClick: align("centerX") },
    { label: "Align Middle", onClick: align("centerY") },
  ];
  if (count >= 3) {
    items.push({ label: "Distribute Horizontally", separatorBefore: true, onClick: dist("horizontal") });
    items.push({ label: "Distribute Vertically", onClick: dist("vertical") });
  }
  items.push({ label: "Align Width", separatorBefore: true, onClick: align("sizeW") });
  items.push({ label: "Align Height", onClick: align("sizeH") });
  items.push({ label: "Align Size", onClick: align("sizeWH") });
  items.push({
    label: "Group",
    separatorBefore: true,
    onClick: () => dispatch("markup.group", { docId }),
  });
  return items;
}

/**
 * The insert-at-cursor verbs for empty sheet (convention rule 2: "new tools
 * that place things should offer their insert-at-cursor here").
 *
 * ⚠⚠ EACH ONE DRIVES THE TOOL ITSELF rather than building a markup. A menu
 * that constructed its own Note would be a SECOND definition of what placing
 * one means — a second copy of the size, the subject, the resolved style, the
 * Recent-Tools recording — and the two would drift the first time either
 * changed. `Tool` takes canonical `Point`s, not DOM events (the property the
 * HANDOFF calls out as what makes tools testable), so the same down/up the
 * Viewport sends on a click works from here.
 *
 * ⚠ Both halves are sent even for the tools that only act on one of them:
 * Note and Flag place on UP, Insert Image on DOWN, and Stamp needs the pair.
 * Sending both is what makes this one list rather than five special cases.
 *
 * ⚠ `getTool(id)` FALLS BACK TO SELECT SILENTLY (HANDOFF trap 12), so an id
 * that stops existing would quietly turn "Add note here" into a click that
 * selects nothing. Each entry is checked against the tool it resolved to, and
 * a mismatch drops the item rather than shipping a dead one.
 */
export function insertHereItems(
  pt: Point,
  needsSeparator: boolean,
  getTool: ViewportContextMenuDeps["getTool"],
  makeToolCtx: ViewportContextMenuDeps["makeToolCtx"],
): ContextMenuItem[] {
  const PLACERS: { id: string; label: string }[] = [
    { id: "note", label: "Add note here" },
    { id: "count", label: "Add count here" },
    { id: "flag", label: "Add flag here" },
    { id: "stamp", label: "Place stamp here" },
    { id: "image", label: "Insert image here…" },
  ];
  const out: ContextMenuItem[] = [];
  for (const p of PLACERS) {
    const tool = getTool(p.id);
    if (tool.id !== p.id) continue;
    out.push({
      label: p.label,
      separatorBefore: needsSeparator && out.length === 0,
      onClick: () => {
        const ctx = makeToolCtx();
        tool.onPointerDown(pt, ctx);
        tool.onPointerUp(pt, ctx);
      },
    });
  }
  return out;
}

/** Build the context-menu items for the markup under the cursor (canonical pt). */
export function buildMarkupContextItems(
  hit: Markup,
  pt: Point,
  deps: ViewportContextMenuDeps,
): ContextMenuItem[] {
  const {
    docId: id,
    scale,
    scene,
    formatBrushActive,
    dispatch,
    execute,
    emitPanelOpen,
    emitLegendEdit,
    openTextEditor,
    openCalloutEditor,
    openDimTextEditor,
    openDimNoteEditor,
    copySelection,
    cutSelection,
    promptFlagLabel = (current: string) =>
      promptAction({ title: "Flag Label", label: "Label", initial: current, confirmLabel: "Save" }),
  } = deps;

  /**
   * ⚠⚠ A LOCKED MARKUP USED TO RETURN NOTHING AT ALL, which made the lock a
   * one-way door on the canvas: right-clicking it produced the native browser
   * menu, so the only way back was the Markups List's own row menu or the
   * Layers panel. Locking is meant to protect a markup from edits, not to hide
   * the verb that undoes it.
   *
   * So a locked markup now gets the two verbs that are not edits — Unlock and
   * Properties — and nothing else. ⚠ Layer-locking is reported rather than
   * silently unlockable: `effectiveLocked` is true for both, but unsetting
   * `locked` on a markup whose LAYER is locked changes a flag and leaves it
   * exactly as immovable, which reads as a broken menu item. The layer is
   * named instead, because that is where the user has to go.
   */
  const layers = layerMap(scene().layers);
  if (effectiveLocked(hit, layers)) {
    const layer = hit.layerId == null ? null : layers.get(hit.layerId);
    const byLayer = !hit.locked && !!layer?.locked;
    return [
      byLayer
        ? { label: `Locked by layer “${layer?.name ?? "?"}”`, onClick: () => {}, disabled: true }
        : {
            label: "Unlock",
            onClick: () => dispatch("markup.lock", { docId: id, ids: [hit.id], unlock: true }),
          },
      { label: "Properties", separatorBefore: true, onClick: () => emitPanelOpen("properties") },
    ];
  }

  const snapTol = 12 / scale; // "near a break point" for leader origin
  const modify = (before: Markup, after: Markup) =>
    execute(new ModifyMarkupsCommand(id, [before], [after]));
  const items: ContextMenuItem[] = [];

  if (hit.type === "text") {
    const tx = hit;
    items.push({ label: "Edit text", onClick: () => openTextEditor({ x: tx.x, y: tx.y + tx.height, markupId: tx.id }) });
    items.push({
      label: "Fit box to text",
      onClick: () => {
        const { width, height } = measureTextBox(tx.content, tx.fontSize, tx, tx.width);
        modify(tx, { ...tx, width, height, y: tx.y + tx.height - height, autoSize: true });
      },
    });
  } else if (hit.type === "callout") {
    const co = hit;
    items.push({ label: "Edit text", onClick: () => openCalloutEditor({ markupId: co.id }) });
    // Right-clicking near a break point makes the new leader start FROM it.
    items.push({
      label: "Add leader",
      separatorBefore: true,
      onClick: () => {
        const near = nearestCalloutBend(co, pt, snapTol);
        const origin = near ? calloutBendPoint(co, near) : null;
        const target = origin ? { x: origin.x + 40, y: origin.y - 24 } : undefined;
        modify(co, appendCalloutLeader(co, target, origin));
      },
    });
    items.push({ label: "Add break point here", onClick: () => modify(co, insertCalloutBend(co, pt)) });
    // Remove options appear whenever there's something to remove (nearest to the
    // click), not only when the cursor is right on a bend.
    const bend = nearestCalloutBend(co, pt, Infinity);
    if (bend) items.push({ label: "Remove break point", separatorBefore: true, onClick: () => modify(co, removeCalloutBend(co, bend)) });
    if (co.leaders.length > 1) items.push({ label: "Remove leader", separatorBefore: !bend, onClick: () => modify(co, removeCalloutLeaderNear(co, pt)) });
  } else if (hit.type === "arrow") {
    const ar = hit;
    items.push({
      label: "Add leader",
      onClick: () => {
        const near = nearestArrowBend(ar, pt, snapTol);
        const origin = near ? arrowBendPoint(ar, near) : null;
        const target = origin ? { x: origin.x + 40, y: origin.y - 24 } : undefined;
        modify(ar, appendArrowBranch(ar, target, origin));
      },
    });
    items.push({ label: "Add break point here", onClick: () => modify(ar, insertArrowBend(ar, pt)) });
    const bend = nearestArrowBend(ar, pt, Infinity);
    if (bend) items.push({ label: "Remove break point", separatorBefore: true, onClick: () => modify(ar, removeArrowBend(ar, bend)) });
    if ((ar.branches?.length ?? 0) > 0) items.push({ label: "Remove leader", separatorBefore: !bend, onClick: () => modify(ar, removeArrowBranchNear(ar, pt)) });
  } else if (hit.type === "polyline" || hit.type === "polygon" || hit.type === "polylength" || hit.type === "area") {
    items.push({ label: "Add point here", onClick: () => modify(hit, insertPolyVertex(hit, pt)) });
    const vi = nearestPolyVertex(hit, pt, Infinity);
    if (vi !== null) items.push({ label: "Remove point", separatorBefore: true, onClick: () => modify(hit, removePolyVertex(hit, vi)) });
    /**
     * §722 Convert Control Point — toggle the nearest vertex between a corner
     * and an arc.
     *
     * ⚠ Offered only when `canArcVertex` agrees, which is the SAME predicate
     * the toggle itself uses. An open chain's endpoints have no third point
     * to fit a circle through, so the item is absent there rather than
     * present-and-inert — a control that refuses silently is
     * indistinguishable from a broken one (`runFlagAction`, B8).
     *
     * ⚠ The label says what it WILL do, not what the vertex currently is.
     * A menu reading "Convert to arc" that produces a corner passes every
     * check made afterwards — the F5 bookmark-structure lesson.
     */
    if (vi !== null && canArcVertex(hit, vi)) {
      const isArc = !!(hit.points[vi] as { arc?: boolean }).arc;
      items.push({
        label: isArc ? "Convert point to corner" : "Convert point to arc",
        onClick: () => modify(hit, togglePolyVertexArc(hit, vi)),
      });
    }
  } else if (hit.type === "note") {
    items.push({
      label: hit.content ? "Edit note text" : "Add note text",
      onClick: () => openTextEditor({ x: hit.x, y: hit.y + hit.height, markupId: hit.id }),
    });
  } else if (hit.type === "lengthdim") {
    // ⚠ Both editors already existed and neither was reachable from here: a
    // manual dimension's text opens on placement and on double-click, and the
    // note editor only on double-click. Every other type that carries text
    // offers "Edit …" on right-click (text, callout, note), so a Dimension was
    // the one place where the verb existed and the menu did not say so.
    const dim = hit;
    if (dim.manual) {
      items.push({
        label: dim.manualText ? "Edit label text" : "Add label text",
        onClick: () => openDimTextEditor(dim.id),
      });
    }
    items.push({
      // A measured dimension's value is computed, so the only text it owns is
      // the note beside it — which is why this is not "Edit label" for both.
      label: dim.labelComment ? "Edit note" : "Add note",
      onClick: () => openDimNoteEditor(dim.id),
    });
  } else if (hit.type === "flag") {
    items.push({
      label: hit.label ? "Rename flag" : "Label flag",
      onClick: () => {
        const res = promptFlagLabel(hit.label ?? "");
        const apply = (next: string | null) => {
          if (next !== null) modify(hit, { ...hit, label: next.trim() || undefined });
        };
        if (res && typeof (res as Promise<unknown>).then === "function") {
          void (res as Promise<string | null>).then(apply);
        } else {
          apply(res as string | null);
        }
      },
    });
  } else if (hit.type === "legend") {
    // §141 — what it totals, its title and how many rows: the legend's own settings.
    items.push({ label: "Legend Settings…", onClick: () => emitLegendEdit(id, hit.id) });
  } else if (hit.type === "image") {
    // Capture-to-clipboard: a snapshot is only half-useful if it can't leave
    // the app. Copies the bitmap itself, not the markup (that's Copy below).
    items.push({
      label: "Copy image to clipboard",
      onClick: () => dispatch("markup.copyImage", { docId: id, id: hit.id }),
    });
  }

  // Flip (mirror across the selection center) — dispatched without ids so it
  // flips the whole selection when multi-selected, or just this markup.
  const flip = (axis: string) => () => dispatch("markup.flip", { docId: id, axis });
  items.push({ label: "Flip Horizontal", separatorBefore: items.length > 0, onClick: flip("horizontal") });
  items.push({ label: "Flip Vertical", onClick: flip("vertical") });

  // Clipboard (acts on the right-clicked markup — it was just selected).
  items.push({ label: "Copy", separatorBefore: true, onClick: () => copySelection() });
  items.push({ label: "Cut", onClick: () => cutSelection() });
  items.push({ label: "Duplicate", onClick: () => dispatch("markup.duplicate", { docId: id, ids: [hit.id] }) });
  items.push({ label: "Delete", onClick: () => execute(new DeleteMarkupsCommand(id, [hit.id])) });
  items.push({ label: "Hide", onClick: () => dispatch("markup.hide", { docId: id, ids: [hit.id] }) });
  if (hit.groupId) {
    items.push({ label: "Ungroup", separatorBefore: true, onClick: () => dispatch("markup.ungroup", { docId: id, ids: [hit.id] }) });
  }

  // Format Painter: copy this markup's appearance, or paint the copied one onto it.
  items.push({ label: "Copy Format", separatorBefore: true, onClick: () => dispatch("markup.copyFormat", { docId: id, id: hit.id }) });
  if (formatBrushActive()) {
    items.push({ label: "Paste Format", onClick: () => dispatch("markup.applyFormat", { docId: id, ids: [hit.id] }) });
  }

  // Z-order (all markups): later in the array draws on top.
  const reorder = (op: ZOrderOp) => {
    const sc = scene();
    execute(new ReorderMarkupsCommand(id, sc.markups, reorderForZ(sc.markups, hit.id, op)));
  };
  items.push({ label: "Bring to Front", separatorBefore: true, onClick: () => reorder("front") });
  items.push({ label: "Bring Forward", onClick: () => reorder("forward") });
  items.push({ label: "Send Backward", onClick: () => reorder("backward") });
  items.push({ label: "Send to Back", onClick: () => reorder("back") });
  // ⚠ The last two of the documented baseline (ROADMAP "Standard markup
  // context menu": …Hide · Lock · — · <type verbs> · — · Properties), and both
  // were missing from every markup type. Lock in particular existed only in
  // the Markups List, so the canvas could not protect what it had just drawn.
  items.push({
    label: "Lock",
    separatorBefore: true,
    onClick: () => dispatch("markup.lock", { docId: id, ids: selectedIdsFor(scene().selection, hit) }),
  });
  items.push({
    label: "Zoom to Selection",
    separatorBefore: true,
    onClick: () => {
      const sc = scene();
      const target = selectionBoundsOnPage(sc.markups, selectedIdsFor(sc.selection, hit));
      if (target) revealOnPage({ docId: id, page: target.page, rect: target.rect, mode: "fit" });
    },
  });
  if (deps.bim) {
    const hasLink = !!(hit.bimElementId || hit.bimPinId);
    const activeEl = deps.bim.activeElement();
    if (hasLink) {
      items.push({
        label: "Inspect in 3D Model",
        separatorBefore: true,
        onClick: () => deps.bim!.inspect(hit),
      });
    }
    if (activeEl && hit.bimElementId !== activeEl.id) {
      items.push({
        label: `Link to 3D: ${activeEl.label}`,
        separatorBefore: !hasLink,
        onClick: () => deps.bim!.linkToActive(hit),
      });
    }
  }
  items.push({
    label: "Properties",
    separatorBefore: true,
    onClick: () => emitPanelOpen("properties"),
  });
  return items;
}
