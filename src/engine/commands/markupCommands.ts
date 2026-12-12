import type { Command } from "./history";
import type { Markup, MarkupId } from "../scene/markup";
import { effectiveLocked, layerMap } from "../scene/layer";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { reconcileMarkups } from "./markupReconcile";

/**
 * Markup commands. Each targets a specific document (docId) so the same undo
 * engine can serve many open documents, and so change tracking can later become
 * per-document (plan.md §3.6). Mutations route through the scene store.
 */

/** Human-friendly markup type name for command labels / the History panel. */
function prettyType(type: string): string {
  const map: Record<string, string> = {
    rectangle: "Rectangle",
    ellipse: "Ellipse",
    line: "Line",
    arrow: "Arrow",
    polyline: "Polyline",
    polygon: "Polygon",
    pen: "Pen",
    text: "Text",
    callout: "Callout",
    highlight: "Highlight",
    arc: "Arc",
    length: "Length",
    polylength: "Multi-Length",
    area: "Area",
    count: "Count",
    lengthdim: "Dimension",
  };
  return map[type] ?? type.charAt(0).toUpperCase() + type.slice(1);
}

/** Add a single markup; undo removes it. Selects the new markup on add. */
export class AddMarkupCommand implements Command {
  readonly label: string;
  readonly detail?: string;
  constructor(
    private readonly docId: string,
    private readonly markup: Markup,
  ) {
    this.label = `Add ${prettyType(markup.type)}`;
    // Show the subject when it's been set to something meaningful.
    this.detail = markup.subject && markup.subject !== prettyType(markup.type) ? markup.subject : undefined;
  }

  do(): void {
    const store = useSceneStore.getState();
    store.addMarkup(this.docId, this.markup);
    store.setSelection(this.docId, [this.markup.id]);
  }

  undo(): void {
    useSceneStore.getState().removeMarkups(this.docId, [this.markup.id]);
  }
}

/** Delete a selection; undo restores the exact objects (same UUIDs). Locked
 *  markups are skipped (unlock to delete). */
export class DeleteMarkupsCommand implements Command {
  readonly label = "Delete markup";
  private readonly removed: Markup[];

  constructor(
    private readonly docId: string,
    ids: MarkupId[],
  ) {
    const wanted = new Set(ids);
    const scene = sceneOf(useSceneStore.getState(), docId);
    const lm = layerMap(scene.layers);
    // Skip markups locked directly OR via their layer (unlock to delete).
    this.removed = scene.markups.filter((m) => wanted.has(m.id) && !effectiveLocked(m, lm));
  }

  do(): void {
    useSceneStore.getState().removeMarkups(this.docId, this.removed.map((m) => m.id));
  }

  undo(): void {
    const store = useSceneStore.getState();
    store.insertMarkups(this.docId, this.removed);
    store.setSelection(this.docId, this.removed.map((m) => m.id));
  }
}

/** Add several markups at once (paste); undo removes them. Selects them on add. */
export class AddMarkupsCommand implements Command {
  readonly label: string;
  /**
   * ⚠ `label` is what the Undo History row says, so a caller that is not
   * pasting must pass its own. Version-diff clouds shipped once reading
   * "Paste", which is a lie at the exact moment a user is scanning the list to
   * find and undo them — the same defect `RestoreCommitCommand` exists to
   * avoid, made again one commit later.
   */
  constructor(
    private readonly docId: string,
    private readonly markups: Markup[],
    label = "Paste",
  ) {
    this.label = label;
  }

  do(): void {
    const store = useSceneStore.getState();
    store.insertMarkups(this.docId, this.markups);
    store.setSelection(this.docId, this.markups.map((m) => m.id));
  }

  undo(): void {
    useSceneStore.getState().removeMarkups(this.docId, this.markups.map((m) => m.id));
  }
}

/** Replace markups with new versions (move/resize/property edits). */
export class ModifyMarkupsCommand implements Command {
  readonly label = "Modify markup";
  constructor(
    private readonly docId: string,
    private readonly before: Markup[],
    private readonly after: Markup[],
  ) {}

  do(): void {
    const store = useSceneStore.getState();
    for (const m of this.after) store.replaceMarkup(this.docId, m);
  }

  undo(): void {
    const store = useSceneStore.getState();
    for (const m of this.before) store.replaceMarkup(this.docId, m);
  }
}

/**
 * Reorder the whole markups array (z-order: bring to front / send to back /
 * forward / backward). Stores the full before/after id-ordering.
 *
 * ⚠⚠ **`before` and `after` are a PERMUTATION of the same ids** — this command
 * adds and removes nothing — so `reconcileMarkups` here only ever re-orders.
 * It used to write the stored array straight back, which deleted every markup
 * that had appeared since. See `markupReconcile.ts` for why that is a defect
 * today and not only under collaboration.
 */
export class ReorderMarkupsCommand implements Command {
  readonly label = "Reorder markup";
  constructor(
    private readonly docId: string,
    private readonly before: Markup[],
    private readonly after: Markup[],
  ) {}

  do(): void {
    reconcileMarkups(this.docId, this.before, this.after);
  }

  undo(): void {
    reconcileMarkups(this.docId, this.after, this.before);
  }
}

/**
 * Replace the whole markup set with a version-control checkout
 * (`spec_hard.md` §H2.6 — "a checkout is undoable like anything else").
 *
 * ⚠ Mechanically identical to `ReorderMarkupsCommand`, and deliberately not
 * reusing it: the History panel shows `label`, and a checkout appearing there
 * as "Reorder markup" is a lie about what happened at the point the user is
 * scanning the list to find it. The `detail` carries the version restored.
 */
export class RestoreCommitCommand implements Command {
  readonly label = "Restore version";
  readonly detail: string;
  constructor(
    private readonly docId: string,
    private readonly before: Markup[],
    private readonly after: Markup[],
    version: string,
  ) {
    this.detail = version;
  }

  /**
   * ⚠⚠ **A checkout does NOT delete a markup that is in neither version.** It
   * means "make these markups look like that version", not "make the document
   * be that version" — and the difference only shows when somebody else is
   * drawing on the same sheet, at which point deleting their live work because
   * you restored your own version is the harm §H12.2 exists to stop.
   */
  do(): void {
    reconcileMarkups(this.docId, this.before, this.after);
  }

  undo(): void {
    reconcileMarkups(this.docId, this.after, this.before);
  }
}
