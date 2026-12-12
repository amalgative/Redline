import { create } from "zustand";
import {
  regionAt,
  resolveCalibration,
  resolveOrigin,
  type CalibrationRegion,
  type DocCalibration,
  type ScaleCalibration,
} from "../engine/measure/calibration";
import type { PageOrigin } from "../engine/measure/pageOrigin";

export type { DocCalibration };

/**
 * Scale calibration (spec §26) as a specificity CASCADE: a measurement's scale
 * resolves most-specific-first —
 *   region (per-sheet Viewport, spec §9) → page override → set/document default.
 * `DocCalibration` lives in engine/measure so the save payload can reference it.
 * Round-trips in the same saved payload.
 *
 * ⚠⚠ **CORRECTED 2026-09-20: this said "today the region level isn't stored yet
 * (reserved in `resolve`); pages and the set default are". ALL THREE LEVELS ARE
 * STORED**, and were before this sentence was last read: `addRegion` writes
 * `dc.regions`, `regionAt` resolves them ahead of the page, `resolveScope` reports
 * `"region"`, and `readCalibration` brings them back. The sentence was true once
 * and nothing failed when it stopped being — a stale claim about state is silent
 * by construction, which is why `CLAUDE.md` says to CHECK a doc's claim about
 * what exists rather than act on it. It sent a session looking for a slot to
 * close that had been closed for weeks.
 *
 * §43.1 — ORIGINS resolve on the same cascade with ONE deliberate difference:
 * there is no set-wide level (`resolveOrigin` stops at the page), because a point
 * on one sheet is not a point on another. ⚠ And inside a region the page's origin
 * is NOT a fallback — see `resolveOrigin` in engine/measure/calibration.
 */

/** Which level a resolved calibration came from (for UI hints). */
export type CalibrationScope = "region" | "page" | "set";

const EMPTY_DOC: DocCalibration = { regions: [], default: null, pages: {} };

// ⚠ `regionAt` and the resolve cascade now live in `engine/measure/calibration`
// so the EXPORT path can use the same one. A `/Measure` dictionary written from
// a second copy of this logic is a saved file that disagrees with the screen.

interface CalibrationStore {
  /** docId → its calibration cascade. */
  byDoc: Record<string, DocCalibration>;
  /** Effective calibration for a (doc, page[, point]): region → page → set. */
  resolve: (
    docId: string | null,
    page: number,
    point?: { x: number; y: number },
  ) => ScaleCalibration | undefined;
  /** Effective calibration + which level it came from (for the status readout). */
  resolveScope: (
    docId: string | null,
    page: number,
    point?: { x: number; y: number },
  ) => { cal?: ScaleCalibration; scope?: CalibrationScope };
  /** Set/replace one page's override. */
  setPage: (docId: string, page: number, cal: ScaleCalibration) => void;
  /** Remove one page's override (reverts that page to the set/document default). */
  clearPage: (docId: string, page: number) => void;
  /** Set/replace the set/document default. */
  setDefault: (docId: string, cal: ScaleCalibration) => void;
  /** Clear the set/document default (whole doc reverts to uncalibrated). */
  clearDefault: (docId: string) => void;
  /** Add a region (Viewport). */
  addRegion: (docId: string, region: CalibrationRegion) => void;
  /** Replace one region's calibration (e.g. adding the second axis). */
  updateRegion: (docId: string, regionId: string, calibration: ScaleCalibration) => void;
  /** Remove a region by id. */
  removeRegion: (docId: string, regionId: string) => void;
  /** A page's regions (for on-canvas rendering). */
  regionsOnPage: (docId: string | null, page: number) => CalibrationRegion[];
  /**
   * §43.1 — the origin in force at a (doc, page[, point]), and where it came from.
   * ⚠ Inside a region only the region's own origin counts (see `resolveOrigin`).
   */
  resolveOrigin: (
    docId: string | null,
    page: number,
    point?: { x: number; y: number },
  ) => { origin: PageOrigin; scope: "region" | "page" } | null;
  /** Set (or with null, clear) one page's origin. Use `SetOriginCommand` for undo. */
  setPageOrigin: (docId: string, page: number, origin: PageOrigin | null) => void;
  /** Set (or with null, clear) one region's origin. Use `SetOriginCommand` for undo. */
  setRegionOrigin: (docId: string, regionId: string, origin: PageOrigin | null) => void;
  /** Replace a doc's whole calibration (load). */
  setDoc: (docId: string, dc: DocCalibration) => void;
  /** Snapshot a doc's calibration (save). */
  ofDoc: (docId: string) => DocCalibration;
  /** Drop a doc's calibration (on close). */
  clearDoc: (docId: string) => void;
}

const patchDoc = (
  byDoc: Record<string, DocCalibration>,
  docId: string,
  fn: (dc: DocCalibration) => DocCalibration,
): Record<string, DocCalibration> => ({
  ...byDoc,
  [docId]: fn(byDoc[docId] ?? EMPTY_DOC),
});

export const useCalibrationStore = create<CalibrationStore>((set, getState) => ({
  byDoc: {},
  resolve: (docId, page, point) => {
    if (!docId) return undefined;
    const dc = getState().byDoc[docId];
    if (!dc) return undefined;
    return resolveCalibration(dc, page, point);
  },
  resolveScope: (docId, page, point) => {
    if (!docId) return {};
    const dc = getState().byDoc[docId];
    if (!dc) return {};
    const region = regionAt(dc, page, point);
    if (region) return { cal: region.calibration, scope: "region" };
    if (dc.pages[page]) return { cal: dc.pages[page], scope: "page" };
    if (dc.default) return { cal: dc.default, scope: "set" };
    return {};
  },
  setPage: (docId, page, cal) =>
    set((s) => ({
      byDoc: patchDoc(s.byDoc, docId, (dc) => ({ ...dc, pages: { ...dc.pages, [page]: cal } })),
    })),
  clearPage: (docId, page) =>
    set((s) => ({
      byDoc: patchDoc(s.byDoc, docId, (dc) => {
        if (!(page in dc.pages)) return dc;
        const pages = { ...dc.pages };
        delete pages[page];
        return { ...dc, pages };
      }),
    })),
  setDefault: (docId, cal) =>
    set((s) => ({ byDoc: patchDoc(s.byDoc, docId, (dc) => ({ ...dc, default: cal })) })),
  clearDefault: (docId) =>
    set((s) => ({ byDoc: patchDoc(s.byDoc, docId, (dc) => ({ ...dc, default: null })) })),
  addRegion: (docId, region) =>
    set((s) => ({
      byDoc: patchDoc(s.byDoc, docId, (dc) => ({ ...dc, regions: [...dc.regions, region] })),
    })),
  updateRegion: (docId, regionId, calibration) =>
    set((s) => ({
      byDoc: patchDoc(s.byDoc, docId, (dc) => ({
        ...dc,
        regions: dc.regions.map((r) => (r.id === regionId ? { ...r, calibration } : r)),
      })),
    })),
  removeRegion: (docId, regionId) =>
    set((s) => ({
      byDoc: patchDoc(s.byDoc, docId, (dc) => ({
        ...dc,
        regions: dc.regions.filter((r) => r.id !== regionId),
      })),
    })),
  resolveOrigin: (docId, page, point) => {
    if (!docId) return null;
    return resolveOrigin(getState().byDoc[docId], page, point);
  },
  setPageOrigin: (docId, page, origin) =>
    set((s) => ({
      byDoc: patchDoc(s.byDoc, docId, (dc) => {
        const origins = { ...(dc.origins ?? {}) };
        if (origin) origins[page] = origin;
        else delete origins[page];
        return { ...dc, origins };
      }),
    })),
  setRegionOrigin: (docId, regionId, origin) =>
    set((s) => ({
      byDoc: patchDoc(s.byDoc, docId, (dc) => ({
        ...dc,
        regions: dc.regions.map((r) => {
          if (r.id !== regionId) return r;
          if (origin) return { ...r, origin };
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { origin: _drop, ...rest } = r;
          return rest;
        }),
      })),
    })),
  regionsOnPage: (docId, page) => {
    if (!docId) return [];
    return (getState().byDoc[docId]?.regions ?? []).filter((r) => r.page === page);
  },
  setDoc: (docId, dc) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: dc } })),
  ofDoc: (docId) => getState().byDoc[docId] ?? EMPTY_DOC,
  clearDoc: (docId) =>
    set((s) => {
      if (!s.byDoc[docId]) return s;
      const byDoc = { ...s.byDoc };
      delete byDoc[docId];
      return { byDoc };
    }),
}));
