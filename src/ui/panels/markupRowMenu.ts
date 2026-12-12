/**
 * The Markups List row menu's second half — the verbs a reviewer reaches for from a row.
 *
 * Owner, 2026-10-06: more right-click options in the Markups List, such as Rename Asked which, he took all four groups: rename / label / status,
 * properties / copy / duplicate, layer / group / order, and select all like this.
 *
 * ⚠ **This file decides what the menu OFFERS and when; it performs nothing.** Every verb is a
 * handler the panel passes in, and each of those is the one the rest of the app already uses
 * (the conductor's group and duplicate, the Layers panel's assign command, the canvas menu's
 * z-order). So the rules — what is greyed out, what a several-row selection means, which
 * choice is ticked — can be tested without drawing anything.
 *
 * ⚠ **A locked markup takes no edit**, the rule the canvas menu applies by offering a locked
 * markup nothing at all. Here the items stay and are greyed, with the reason on hover, so the
 * menu keeps one shape from row to row. Looking (Properties), copying and selecting are not
 * edits and stay available.
 */
import type { ContextMenuItem } from "../common/ContextMenu";
import { reorderForZ, type Markup, type ZOrderOp } from "../../engine/scene/markup";
import { markupLabel } from "../../engine/scene/markupLabel";
import { normalKey } from "./markupGroups";

export type LikeKey = "subject" | "label" | "type" | "page";

export const LIKE_KEYS: readonly { key: LikeKey; label: string }[] = [
  { key: "subject", label: "Same Subject" },
  { key: "label", label: "Same Label" },
  { key: "type", label: "Same Type" },
  { key: "page", label: "Same Page" },
];

/**
 * What "like this" compares. Subject and Label are read the way Group by reads them
 * (`normalKey`), so "Same Label" selects exactly the rows that would sit under one heading.
 */
export function likeValue(m: Markup, key: LikeKey, typeOf: (m: Markup) => string): string {
  if (key === "subject") return normalKey(m.subject ?? "");
  if (key === "label") return normalKey(markupLabel(m));
  if (key === "type") return typeOf(m);
  return String(m.page);
}

/** Every markup that matches `m` on `key` — `m` included — in drawing order. */
export function markupsLike(markups: readonly Markup[], m: Markup, key: LikeKey, typeOf: (m: Markup) => string): string[] {
  const want = likeValue(m, key, typeOf);
  return markups.filter((x) => likeValue(x, key, typeOf) === want).map((x) => x.id);
}

/**
 * Z-order for one markup or several.
 *
 * ⚠ Several go to the front or the back TOGETHER, keeping their own order — moving them one
 * at a time would reverse them on the way to the back. Forward and Backward mean "one step
 * past a neighbour", which has no single meaning for a scattered selection, so for more than
 * one markup they change nothing (and the menu greys them).
 */
export function reorderMany(markups: Markup[], ids: readonly string[], op: ZOrderOp): Markup[] {
  const want = new Set(ids);
  const picked = markups.filter((m) => want.has(m.id));
  if (picked.length === 0) return markups;
  if (picked.length === 1) return reorderForZ(markups, picked[0].id, op);
  const rest = markups.filter((m) => !want.has(m.id));
  if (op === "front") return [...rest, ...picked];
  if (op === "back") return [...picked, ...rest];
  return markups;
}

export interface RowMenuDeps {
  /** The document's markups, in drawing order. */
  markups: Markup[];
  layers: readonly { id: string; name: string }[];
  /** Status values, a leading "" meaning none. */
  statusValues: readonly string[];
  /** The list's own Type text for a markup. */
  typeOf: (m: Markup) => string;
  rename: (m: Markup) => void;
  /** Open the Label cell of `m`'s row; what is typed goes to every one of `ids`. */
  editLabel: (m: Markup, ids: string[]) => void;
  setStatus: (targets: Markup[], status: string) => void;
  openProperties: (ids: string[]) => void;
  copy: (ids: string[]) => void;
  duplicate: (ids: string[]) => void;
  moveToLayer: (ids: string[], layerId: string) => void;
  group: (ids: string[]) => void;
  ungroup: (ids: string[]) => void;
  /** Replace the document's markup order. */
  reorder: (next: Markup[]) => void;
  select: (ids: string[]) => void;
}

export interface RowMenuExtras {
  properties: ContextMenuItem;
  /** Rename, Edit Label, Set Status. */
  edit: ContextMenuItem[];
  /** Copy, Duplicate. */
  clipboard: ContextMenuItem[];
  /** Move to Layer, Group, Ungroup, Order. */
  arrange: ContextMenuItem[];
  /** Select All Like This. */
  select: ContextMenuItem;
}

const LOCKED = "Locked — unlock it to change it";
const flyout = (label: string, submenu: ContextMenuItem[], rest: Partial<ContextMenuItem> = {}): ContextMenuItem => ({
  label,
  submenu,
  onClick: () => {},
  ...rest,
});

/**
 * @param m        the row that was right-clicked
 * @param targets  what the menu acts on: that row, or the whole selection when the row is
 *                 part of a selection of several
 */
export function rowMenuExtras(m: Markup, targets: Markup[], d: RowMenuDeps): RowMenuExtras {
  const ids = targets.map((t) => t.id);
  const n = targets.length;
  const suffix = n > 1 ? ` (${n})` : "";
  const anyLocked = targets.some((t) => t.locked);
  const locked = anyLocked ? { disabled: true, title: LOCKED } : {};
  const shared = <T>(of: (t: Markup) => T): T | undefined => (targets.every((t) => of(t) === of(targets[0])) ? of(targets[0]) : undefined);
  const status = shared((t) => t.status ?? "");
  const layer = shared((t) => t.layerId);
  const order = (label: string, op: ZOrderOp, one: boolean): ContextMenuItem => ({
    label,
    onClick: () => d.reorder(reorderMany(d.markups, ids, op)),
    ...(one && n > 1 ? { disabled: true, title: "One step forward or back is for a single markup" } : {}),
  });

  return {
    properties: { label: "Properties", onClick: () => d.openProperties(ids) },
    edit: [
      {
        // ⚠ Singular whatever is selected, like Reply: one name typed onto five different
        // markups is not something a reviewer means. A Label IS, so that one takes them all.
        label: "Rename",
        onClick: () => d.rename(m),
        ...(m.locked ? { disabled: true, title: LOCKED } : {}),
      },
      { label: `Edit Label${suffix}`, onClick: () => d.editLabel(m, ids), ...locked },
      flyout(
        `Set Status${suffix}`,
        d.statusValues.map((s) => ({ label: s || "(none)", checked: status === s, onClick: () => d.setStatus(targets, s) })),
        locked,
      ),
    ],
    clipboard: [
      { label: `Copy${suffix}`, onClick: () => d.copy(ids) },
      { label: `Duplicate${suffix}`, onClick: () => d.duplicate(ids) },
    ],
    arrange: [
      flyout(
        `Move to Layer${suffix}`,
        d.layers.map((l) => ({ label: l.name || "(unnamed)", checked: layer === l.id, onClick: () => d.moveToLayer(ids, l.id) })),
        anyLocked ? locked : d.layers.length === 0 ? { disabled: true, title: "This document has no layers" } : {},
      ),
      {
        label: `Group${suffix}`,
        onClick: () => d.group(ids),
        ...(anyLocked ? locked : n < 2 ? { disabled: true, title: "Select two or more markups to group them" } : {}),
      },
      {
        label: "Ungroup",
        onClick: () => d.ungroup(ids),
        ...(anyLocked ? locked : targets.some((t) => t.groupId) ? {} : { disabled: true, title: "Not part of a group" }),
      },
      flyout(
        `Order${suffix}`,
        [order("Bring to Front", "front", false), order("Bring Forward", "forward", true), order("Send Backward", "backward", true), order("Send to Back", "back", false)],
        locked,
      ),
    ],
    select: flyout(
      "Select All Like This",
      LIKE_KEYS.map(({ key, label }) => {
        const like = markupsLike(d.markups, m, key, d.typeOf);
        return { label: `${label} (${like.length})`, onClick: () => d.select(like) };
      }),
    ),
  };
}
