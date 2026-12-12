import type { Command } from "./history";
import type { Markup } from "../scene/markup";
import { cloneCalibration, remapCalibration, type DocCalibration, type ScaleCalibration } from "../measure/calibration";
import type { PageOrigin } from "../measure/pageOrigin";
import {
  identityModel as _identityModel,
  newPageId,
  normalizeRotation,
  usePageModelStore,
  type PageEntry,
  type PageRotation,
} from "../../state/pageModelStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { reconcileMarkups } from "./markupReconcile";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { invalidatePageCaches } from "../documents/registry";
import { translateMarkup } from "../scene/transform";
import { cropOffset, type PageCrop } from "../pages/crop";
import { pasteEntries, pasteMarkups, type PageClip } from "../pages/pageClipboard";

/**
 * Page-order / rotation commands (plan.md Phase 3). They mutate the LOGICAL page
 * model (state/pageModelStore) and, atomically, remap everything that keys off a
 * logical page index — markups (scene) and calibration (per-page overrides +
 * regions) — plus the document's page count and current page, so a markup always
 * follows its sheet. Undoable via a full page-state snapshot.
 *
 * Export flattens the model back into physical page order + baked /Rotate
 * (engine/export/exportPdf.ts), so a reopened PDF starts as identity.
 */

/** Everything a page mutation touches, captured for exact undo/redo. */
interface DocPageSnapshot {
  model: PageEntry[];
  markups: Markup[];
  calibration: DocCalibration;
  pageCount: number;
  currentPage: number;
}

function activeDoc(docId: string) {
  return useDocumentsStore.getState().documents.find((d) => d.id === docId) ?? null;
}

/* `cloneCalibration` moved to engine/measure/calibration: it listed fields by name
   and dropped `origins` from every undo snapshot. One copy, tested there. */

function snapshot(docId: string): DocPageSnapshot {
  const doc = activeDoc(docId);
  return {
    model: usePageModelStore.getState().modelOf(docId).map((e) => ({ ...e })),
    markups: sceneOf(useSceneStore.getState(), docId).markups.map((m) => ({ ...m })),
    calibration: cloneCalibration(useCalibrationStore.getState().ofDoc(docId)),
    pageCount: doc?.pageCount ?? 0,
    currentPage: doc?.currentPage ?? 0,
  };
}

/**
 * Restore a doc's page state (undo).
 *
 * ⚠⚠⚠ **THE MARKUPS ARE RECONCILED, NOT OVERWRITTEN — `spec_hard.md` §H12.2.**
 * This wrote `snap.markups` straight back, which restores what the command
 * changed **and deletes everything that has appeared since**. Single-user
 * nothing writes between a `do` and its `undo`, so it has never been visible;
 * under collaboration it is ⌘Z deleting a colleague's work.
 *
 * ⚠ `created` is what this command's own `do()` ADDED — only `PastePagesCommand`
 * has any. Everything else passes nothing, which means "put these back and
 * remove nothing", and a markup drawn by somebody else survives.
 *
 * ⚠ The page MODEL, the calibration and the page count are still restored
 * whole: they are per-document values the wire syncs as whole-value LWW
 * (`PagesOpSchema`), so there is no per-id anything to reconcile.
 */
function restore(docId: string, snap: DocPageSnapshot, created: readonly Markup[] = []): void {
  usePageModelStore.getState().setModel(docId, snap.model.map((e) => ({ ...e })));
  reconcileMarkups(docId, created, snap.markups.map((m) => ({ ...m })));
  useCalibrationStore.getState().setDoc(docId, cloneCalibration(snap.calibration));
  useDocumentsStore.getState().updateDocument(docId, { pageCount: snap.pageCount });
  useDocumentsStore.getState().setCurrentPage(docId, snap.currentPage);
  invalidatePageCaches(docId);
}

/**
 * A logical-index remap derived by matching page IDS between the old and new
 * models — one function that serves reorder (permutation), insert (fresh ids
 * appear, olds keep their id) and delete (removed ids vanish → null).
 */
function remapFn(oldModel: PageEntry[], newModel: PageEntry[]): (old: number) => number | null {
  const pos = new Map<string, number>();
  newModel.forEach((e, i) => pos.set(e.id, i));
  return (old) => {
    const e = oldModel[old];
    if (!e) return null;
    const p = pos.get(e.id);
    return p === undefined ? null : p;
  };
}

/** Apply a new model + remap markups/calibration/pageCount/currentPage + repaint. */
function applyModel(docId: string, oldModel: PageEntry[], newModel: PageEntry[]): void {
  const remap = remapFn(oldModel, newModel);
  usePageModelStore.getState().setModel(docId, newModel);

  // Markups: shift the page index; markups on a removed page are dropped.
  const scene = sceneOf(useSceneStore.getState(), docId);
  const nextMarkups: Markup[] = [];
  for (const m of scene.markups) {
    const np = remap(m.page);
    if (np === null) continue;
    nextMarkups.push(np === m.page ? m : { ...m, page: np });
  }
  useSceneStore.getState().setMarkups(docId, nextMarkups);

  // Calibration: per-page overrides, per-page ORIGINS and regions all carry a logical
  // page index. ⚠ One function moves them together — see remapCalibration.
  const cal = useCalibrationStore.getState().ofDoc(docId);
  useCalibrationStore.getState().setDoc(docId, remapCalibration(cal, remap));

  // Page count + follow the current page to its new position (else clamp).
  const doc = activeDoc(docId);
  const nextCurrent = doc ? remap(doc.currentPage) : null;
  useDocumentsStore.getState().updateDocument(docId, { pageCount: newModel.length });
  useDocumentsStore
    .getState()
    .setCurrentPage(docId, nextCurrent ?? Math.min(doc?.currentPage ?? 0, newModel.length - 1));

  invalidatePageCaches(docId);
}

/** Base class: `do` applies a precomputed new model, `undo` restores the snapshot. */
abstract class PageModelCommand implements Command {
  abstract readonly label: string;
  protected readonly before: DocPageSnapshot;
  protected readonly next: PageEntry[];

  constructor(
    protected readonly docId: string,
    computeNext: (model: PageEntry[]) => PageEntry[],
  ) {
    this.before = snapshot(docId);
    this.next = computeNext(this.before.model);
  }

  do(): void {
    applyModel(this.docId, this.before.model, this.next);
  }

  undo(): void {
    restore(this.docId, this.before);
  }
}

/** Move a logical page from index `from` to index `to`. */
export class ReorderPagesCommand extends PageModelCommand {
  readonly label = "Reorder page";
  constructor(docId: string, from: number, to: number) {
    super(docId, (model) => {
      const next = model.slice();
      if (from < 0 || from >= next.length) return next;
      const [moved] = next.splice(from, 1);
      const dest = Math.max(0, Math.min(next.length, to));
      next.splice(dest, 0, moved);
      return next;
    });
  }
}

/** Delete one or more logical pages (never the last remaining page). */
export class DeletePagesCommand extends PageModelCommand {
  readonly label = "Delete page";
  constructor(docId: string, indices: number[]) {
    super(docId, (model) => {
      const drop = new Set(indices);
      const next = model.filter((_, i) => !drop.has(i));
      return next.length > 0 ? next : model.slice(); // keep at least one page
    });
  }
}

/** Insert a synthesized blank sheet at logical index `at` (default: append). */
export class InsertBlankPageCommand extends PageModelCommand {
  readonly label = "Insert blank page";
  constructor(docId: string, at: number, size: { width: number; height: number }) {
    super(docId, (model) => {
      const next = model.slice();
      const dest = Math.max(0, Math.min(next.length, at));
      const entry: PageEntry = {
        id: newPageId(),
        source: "self",
        sourceIndex: -1,
        rotate: 0,
        blank: { width: size.width, height: size.height },
      };
      next.splice(dest, 0, entry);
      return next;
    });
  }
}

/** Insert pages from an external (already-registered) source at logical index
 *  `at`. `sourceIndices` are 0-based physical pages of that source, in order. */
export class InsertExternalPagesCommand extends PageModelCommand {
  readonly label = "Insert pages";
  constructor(docId: string, at: number, source: string, sourceIndices: number[]) {
    super(docId, (model) => {
      const next = model.slice();
      const dest = Math.max(0, Math.min(next.length, at));
      const entries: PageEntry[] = sourceIndices.map((sourceIndex) => ({
        id: newPageId(),
        source,
        sourceIndex,
        rotate: 0,
      }));
      next.splice(dest, 0, ...entries);
      return next;
    });
  }
}

/**
 * Replace the CONTENT of logical pages while keeping their markups
 * (Feature_list.md §257: "Replaces the content of the page while keeping the
 * markup information" — slip-sheeting a revision).
 *
 * The whole trick is that each entry keeps its **stable `id`**. Markups and
 * calibration are remapped by page id, so pointing an entry at different source
 * content leaves everything drawn on that sheet exactly where it was — which is
 * the point of a slip sheet: the new revision arrives under the existing review.
 *
 * `rotate` is RESET to 0 deliberately. It is a delta the user chose to correct
 * the OLD content's orientation; carrying it onto a different sheet would turn a
 * correctly-oriented replacement the wrong way. The label is kept — it names the
 * sheet slot, not the content.
 */
export class ReplacePagesCommand extends PageModelCommand {
  readonly label = "Replace pages";
  constructor(
    docId: string,
    /** Logical page index → the source content that should now fill it. */
    replacements: { index: number; source: string; sourceIndex: number }[],
  ) {
    super(docId, (model) => {
      const by = new Map(replacements.map((r) => [r.index, r]));
      return model.map((e, i) => {
        const r = by.get(i);
        if (!r) return e;
        // id and label survive; content and rotation do not.
        const { blank: _blank, ...rest } = e;
        return { ...rest, source: r.source, sourceIndex: r.sourceIndex, rotate: 0 as PageRotation };
      });
    });
  }
}

/** Rotate one or more logical pages by `deltaDeg` (default +90° clockwise). No
 *  index shift — markups/calibration are untouched; only the model + rasters
 *  change (the viewport rotates markups with the page via the transform). */
export class RotatePagesCommand extends PageModelCommand {
  readonly label = "Rotate page";
  constructor(docId: string, indices: number[], deltaDeg = 90) {
    super(docId, (model) => {
      const set = new Set(indices);
      return model.map((e, i) =>
        set.has(i) ? { ...e, rotate: normalizeRotation(e.rotate + deltaDeg) as PageRotation } : e,
      );
    });
  }
}

/** Set (or clear) per-page label overrides. `labels` maps a logical page index to
 *  its new label; an empty-string/undefined value clears the override (reverts to
 *  the source label). No index shift — labels ride on the existing entries. */
export class SetPageLabelsCommand extends PageModelCommand {
  readonly label = "Number pages";
  readonly detail: string;
  constructor(docId: string, labels: Map<number, string | undefined>) {
    super(docId, (model) =>
      model.map((e, i) => {
        if (!labels.has(i)) return e;
        const v = labels.get(i);
        const next = { ...e };
        if (v == null || v === "") delete next.label;
        else next.label = v;
        return next;
      }),
    );
    this.detail = `${labels.size} page${labels.size === 1 ? "" : "s"}`;
  }
}

/**
 * Crop Pages (§261) — set or clear the visible sub-rectangle of one or more
 * logical pages.
 *
 * ⚠ **The markup shift is the whole subtlety.** Canonical space is anchored to
 * the bottom-left of the *displayed, cropped* page, so cropping MOVES the
 * origin. Without shifting every markup on that page by the change in crop
 * origin, all of them slide by the crop offset and land off the content they
 * annotate — which looks like the crop "lost" the markups.
 *
 * Expressed as a DELTA between the old and new origins rather than the new one,
 * so re-cropping an already-cropped page and clearing a crop are the same
 * operation rather than three special cases.
 *
 * Undo needs nothing extra: the base snapshot already captures markups.
 */
export class CropPagesCommand extends PageModelCommand {
  readonly label: string;
  readonly detail: string;

  constructor(docId: string, indices: number[], crop: PageCrop | null) {
    const set = new Set(indices);
    /** Origin shift per affected page, computed BEFORE the model changes. */
    const shifts = new Map<number, { dx: number; dy: number }>();
    const model = usePageModelStore.getState().modelOf(docId);
    for (const i of set) {
      const before = model[i]?.crop;
      const from = before ? cropOffset(before) : { dx: 0, dy: 0 };
      const to = crop ? cropOffset(crop) : { dx: 0, dy: 0 };
      const dx = to.dx - from.dx;
      const dy = to.dy - from.dy;
      if (dx || dy) shifts.set(i, { dx, dy });
    }

    super(docId, (m) =>
      m.map((e, i) => {
        if (!set.has(i)) return e;
        const next = { ...e };
        if (crop) next.crop = { ...crop };
        else delete next.crop;
        return next;
      }),
    );

    this.shifts = shifts;
    this.label = crop ? "Crop pages" : "Remove crop";
    this.detail = `${set.size} page${set.size === 1 ? "" : "s"}`;
  }

  private readonly shifts: Map<number, { dx: number; dy: number }>;

  override do(): void {
    super.do();
    if (!this.shifts.size) return;
    const scene = sceneOf(useSceneStore.getState(), this.docId);
    useSceneStore.getState().setMarkups(
      this.docId,
      scene.markups.map((m) => {
        const s = this.shifts.get(m.page);
        return s ? translateMarkup(m, s.dx, s.dy) : m;
      }),
    );
  }
}

/**
 * Paste Pages (§1881) — insert the clipboard's pages at logical index `at`.
 *
 * ⚠⚠ **The base class cannot carry the markups, and the reason is the thing that
 * makes the base class correct.** `applyModel` remaps markups by matching page
 * IDS between the old and new models, so a sheet's ink follows it through any
 * reorder. A pasted page has a **fresh** id by construction — it is a new sheet,
 * not a second reference to an existing one — so nothing maps onto it and its
 * markups would simply not arrive. They are added here, after the model lands.
 *
 * ⚠ Same for the per-page calibration override: it is keyed by logical index and
 * remapped by id, so the destination pages start with none until this sets them.
 * A drawing pasted from a set at 1:50 into a document defaulting to 1:100 keeps
 * measuring 1:50, which is the whole reason the override rides along.
 *
 * ⚠⚠ **Undo DOES need something extra, and this comment said it did not.**
 * `PageModelCommand`'s snapshot captures everything from before, which is
 * enough to put the old state back — but §H12.2 made undo reconcile rather than
 * overwrite, and a reconcile removes nothing it was not told about. **This is
 * the one page command that CREATES markups**, so it is the one that has to
 * name them; otherwise undoing a page paste leaves its ink behind on a page
 * that no longer exists.
 */
export class PastePagesCommand extends PageModelCommand {
  readonly label: string;
  readonly detail: string;
  private readonly clip: PageClip;
  private readonly dest: number;
  /** ⚠ Captured by `do()` and re-captured on every redo: the ids differ each
   *  time, because `pasteMarkups` mints fresh ones. A set kept from the first
   *  run would fail to remove the second run's. */
  private pasted: Markup[] = [];

  constructor(docId: string, clip: PageClip, at: number) {
    const model = usePageModelStore.getState().modelOf(docId);
    const dest = Math.max(0, Math.min(model.length, at));
    super(docId, (m) => {
      const next = m.slice();
      next.splice(dest, 0, ...pasteEntries(clip, newPageId));
      return next;
    });
    this.clip = clip;
    this.dest = dest;
    this.label = "Paste pages";
    this.detail = `${clip.pages.length} page${clip.pages.length === 1 ? "" : "s"}`;
  }

  override do(): void {
    super.do();
    const scene = sceneOf(useSceneStore.getState(), this.docId);
    const added: Markup[] = [];
    const cal = useCalibrationStore.getState().ofDoc(this.docId);
    const pages: Record<number, ScaleCalibration> = { ...cal.pages };
    const origins: Record<number, PageOrigin> = { ...(cal.origins ?? {}) };
    this.clip.pages.forEach((p, i) => {
      const destPage = this.dest + i;
      added.push(...pasteMarkups(p.markups, destPage));
      if (p.calibration) pages[destPage] = p.calibration;
      if (p.origin) origins[destPage] = p.origin;
    });
    this.pasted = added;
    if (added.length) {
      useSceneStore.getState().setMarkups(this.docId, [...scene.markups, ...added]);
    }
    useCalibrationStore.getState().setDoc(this.docId, {
      ...cal,
      pages,
      ...(Object.keys(origins).length ? { origins } : {}),
    });
    invalidatePageCaches(this.docId);
  }

  /** ⚠ The only override, and it exists solely to name what `do()` created. */
  override undo(): void {
    restore(this.docId, this.before, this.pasted);
  }
}

// Re-export so callers can seed an identity model without a second import.
export const identityModel = _identityModel;
