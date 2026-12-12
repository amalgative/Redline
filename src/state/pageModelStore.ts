import { create } from "zustand";

/**
 * Page-order / rotation model (plan.md Phase 3 "page reorder/rotate/delete,
 * combine"). A document's LOGICAL page list, distinct from the physical pages of
 * the underlying PDF(s). Every render (viewport, thumbnails, page size, text
 * layer) resolves a logical page index → a {@link PageEntry} via the registry
 * seam, so page order/rotation/insertion can change without touching the source
 * PDF until export.
 *
 * INVARIANT: markups + calibration key off the LOGICAL page index. Any mutation
 * that shifts indices (reorder / insert / delete) MUST atomically remap those
 * (see engine/commands/pageCommands.ts) so a markup follows its sheet. Rotation
 * and appending do not shift indices.
 *
 * Export FLATTENS this model into physical page order + baked /Rotate (see
 * engine/export/exportPdf.ts); a reopened PDF therefore starts as identity.
 */

export type PageRotation = 0 | 90 | 180 | 270;

/** The source doc id sentinel meaning "this document's own PDF bytes/renderer". */
export const SELF_SOURCE = "self";

export interface PageEntry {
  /** Stable id — survives reorder/insert/delete (a logical page's identity). */
  id: string;
  /** Which loaded PDF this page comes from: {@link SELF_SOURCE} or an auxiliary
   *  source id registered on the DocRuntime (combine / insert-external). */
  source: string;
  /** 0-based physical page within {@link source}. Ignored for blank pages. */
  sourceIndex: number;
  /** Extra rotation applied on top of the page's own /Rotate (clockwise degrees). */
  rotate: PageRotation;
  /** A synthesized blank sheet (no source raster); size in PDF points. */
  blank?: { width: number; height: number };
  /** User-set page label override (Number Pages / Create Page Labels). Rides with
   *  the sheet through reorder/insert/delete. Absent ⇒ use the source PDF's label.
   *  Baked into /PageLabels on export (engine/export/exportPdf.ts). */
  label?: string;
  /**
   * Crop Pages (§261): the visible sub-rectangle of the source page, in that
   * page's own display space, Y-up — see `engine/pages/crop.ts` for why that
   * space and not the rotated one.
   *
   * A crop is NOT a clip drawn over the sheet: pdf.js builds its viewport from
   * the page's `view`, so the rendered page has to BECOME the cropped region and
   * report the cropped size. Absent ⇒ the whole page, which is the only state
   * every pre-crop document has.
   */
  crop?: { x0: number; y0: number; x1: number; y1: number };
}

export const newPageId = (): string => crypto.randomUUID();

/** Seed an identity model for a freshly opened PDF: one self-entry per page. */
export function identityModel(pageCount: number): PageEntry[] {
  return Array.from({ length: pageCount }, (_, i) => ({
    id: newPageId(),
    source: SELF_SOURCE,
    sourceIndex: i,
    rotate: 0 as PageRotation,
  }));
}

/** Normalize any rotation delta to one of the four canonical quarter turns. */
export function normalizeRotation(deg: number): PageRotation {
  const r = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  return r as PageRotation;
}

interface PageModelStore {
  /** docId → its logical page list. Absent ⇒ identity (physical order). */
  byDoc: Record<string, PageEntry[]>;
  /** The logical page list for a doc (empty array if unknown). */
  modelOf: (docId: string | null) => PageEntry[];
  /** Resolve a logical page index → its entry (undefined if out of range). */
  entryOf: (docId: string | null, logical: number) => PageEntry | undefined;
  /** Logical page count (0 if unknown). */
  countOf: (docId: string | null) => number;
  /** Seed / replace a doc's model. */
  setModel: (docId: string, model: PageEntry[]) => void;
  /** Drop a doc's model (on close). */
  clearDoc: (docId: string) => void;
}

/**
 * The empty model, as ONE shared reference.
 *
 * ⚠⚠ **`?? []` inside a store getter is an app-killer when that getter is used
 * as a zustand SELECTOR.** A fresh array literal is a new reference on every
 * call, so `useSyncExternalStore` never sees a stable snapshot, re-renders to
 * get a stable one, gets another new array, and loops until React tears the
 * whole tree down — `<App>` unmounts, the page goes blank, and the only clue is
 * *"The result of getSnapshot should be cached to avoid an infinite loop"*.
 *
 * ⚠ It is invisible to every gate: it type-checks, builds, and passes the test
 * suite, because nothing renders a component in this repo. `FormsPanel` did
 * exactly this and **took the app down on opening the panel** whenever no
 * document was open, or the open document had no model seeded yet.
 *
 * ⚠ Frozen so the shared instance cannot be mutated by a caller into everyone
 * else's problem. `modelOf` is typed as returning `PageEntry[]` and several
 * callers `.map()` over it, so the freeze is a runtime guard rather than a type
 * one — a mutation would throw here instead of silently seeding every document
 * that has no model.
 */
const EMPTY_MODEL = Object.freeze([]) as unknown as PageEntry[];

export const usePageModelStore = create<PageModelStore>((set, get) => ({
  byDoc: {},
  // ⚠ EMPTY_MODEL, never `[]` — see above.
  modelOf: (docId) => (docId ? get().byDoc[docId] ?? EMPTY_MODEL : EMPTY_MODEL),
  entryOf: (docId, logical) => (docId ? get().byDoc[docId]?.[logical] : undefined),
  countOf: (docId) => (docId ? get().byDoc[docId]?.length ?? 0 : 0),
  setModel: (docId, model) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: model } })),
  clearDoc: (docId) =>
    set((s) => {
      if (!s.byDoc[docId]) return s;
      const byDoc = { ...s.byDoc };
      delete byDoc[docId];
      return { byDoc };
    }),
}));

/**
 * Non-reactive accessor for the imperative render paths (Viewport / thumbnails)
 * that already read stores via getState(). Returns the entry for a logical page.
 */
export function resolvePageEntry(docId: string | null, logical: number): PageEntry | undefined {
  return usePageModelStore.getState().entryOf(docId, logical);
}

/**
 * The display label for a logical page: the user override (PageEntry.label) if
 * set, else the source PDF's label, else the 1-based page number. `sourceLabels`
 * is the renderer's per-page label array (DocRuntime.pageLabels). Used by the
 * Pages panel + Markups List so overrides show live before export bakes them.
 */
export function resolvePageLabel(
  docId: string | null,
  logical: number,
  sourceLabels: readonly (string | null)[] | null | undefined,
): string {
  const override = usePageModelStore.getState().entryOf(docId, logical)?.label;
  if (override != null && override !== "") return override;
  const src = sourceLabels?.[logical];
  return src || String(logical + 1);
}
