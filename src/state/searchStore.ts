import { create } from "zustand";
import type { VisualHit, VisualRun } from "../engine/search/visualSearch";
import type { ColorFilter } from "../engine/search/visualMatch";
import {
  DEFAULT_SEARCH_OPTIONS,
  type SearchHit,
  type SearchOptions,
  type SearchRun,
} from "../engine/search/textSearch";

/**
 * Search scopes (Feature_list.md §1330). All six text scopes are live: current
 * document, current page, all open documents, current Set, Recents, and Folder
 * (scanning both open and unopened PDFs/.amed files on desktop and browser).
 */
export type SearchScope = "document" | "page" | "openDocs" | "set" | "recents" | "folder";

export const SEARCH_SCOPE_LABELS: Record<SearchScope, string> = {
  document: "Current Document",
  page: "Current Page",
  openDocs: "All Open Documents",
  set: "Current Set",
  recents: "Recents",
  folder: "Folder",
};

/** Why a scope isn't selectable yet (absent → it is). */
export const SEARCH_SCOPE_DEFERRED: Partial<Record<SearchScope, string>> = {};

export type SearchStatus = "idle" | "running" | "done" | "cancelled";

/** §1312 — the panel does Text search or Visual search. */
export type SearchMode = "text" | "visual";

/** Visual search options (§1388-1394). Two are live; two are listed disabled. */
export interface VisualOptions {
  /**
   * Shown as **Accuracy** — how closely a candidate must match. The spec calls
   * this Sensitivity (§1388), but that word reads backwards to most people:
   * "high sensitivity" sounds like it should find MORE, when it finds fewer and
   * closer. Accuracy says which way the knob goes.
   */
  sensitivity: number;
  /** §1391 — search 0/45/90/135/180/225/270. */
  rotations: boolean;
  /** Include this document's markups in the searched image. */
  searchMarkups: boolean;
  /** Match on colour rather than lightness (§1394). Null = off. */
  color: ColorFilter | null;
  /**
   * §1394 — filter out vector objects that extend out of the selection.
   *
   * ⚠ Off by default. It is only meaningful on a VECTOR page, and on a scan it
   * can do nothing at all; defaulting it on would silently change what an
   * ordinary search matches on exactly the drawings where it cannot help.
   */
  limitBySelection: boolean;
}

export const DEFAULT_VISUAL_OPTIONS: VisualOptions = {
  sensitivity: 0.72,
  rotations: false,
  searchMarkups: false,
  color: null,
  limitBySelection: false,
};

/**
 * Visual options that need subsystems we don't have, listed with the reason
 * rather than shipped as controls that do nothing.
 */
export const VISUAL_OPTION_DEFERRED: Record<string, string> = {
  // Empty: §1394 Limit by Selection shipped. Keep the map (and the panel's
  // rendering of it) — it is where the next deferred option goes, and listing a
  // reason has proven better than a control that silently does nothing.
};

interface SearchStore {
  query: string;
  scope: SearchScope;
  folderPath: string;
  includeSubfolders: boolean;
  options: SearchOptions;
  results: SearchHit[];
  /** The hit the viewport is showing (highlighted brighter than the rest). */
  activeId: string | null;
  status: SearchStatus;
  /** Pages scanned / to scan, for the progress bar (§1337). */
  progress: { done: number; total: number };
  /** The in-flight search, so a new one can supersede it. */
  run: SearchRun | null;
  /**
   * Results ticked for a bulk operation (§1414). Only content-layer hits can be
   * here — see `isCheckable`.
   */
  checked: Set<string>;

  setQuery: (q: string) => void;
  setScope: (s: SearchScope) => void;
  setFolderPath: (path: string) => void;
  setIncludeSubfolders: (on: boolean) => void;
  setOptions: (patch: Partial<SearchOptions>) => void;
  setActive: (id: string | null) => void;
  toggleChecked: (id: string) => void;
  /** Select All / none across every checkable result (§1414). */
  checkAll: (on: boolean) => void;
  /**
   * Ask the panel to run a term (§1344, right-click ▸ Search).
   *
   * Goes through the store rather than a bus event because the panel may not be
   * mounted yet when the request is made — the token survives the mount, an
   * event wouldn't. Forces the scope to the current document, which the spec
   * requires of this entry point.
   */
  requestRun: (query: string, scope?: SearchScope) => void;
  /** Bumped by `requestRun`; the panel runs its search when this changes. */
  runToken: number;

  /** §1312 — Text or Visual. */
  mode: SearchMode;
  setMode: (m: SearchMode) => void;
  visual: VisualOptions;
  setVisual: (patch: Partial<VisualOptions>) => void;
  /** The picked symbol region + the page it came from (§1376). */
  template: { page: number; rect: { minX: number; minY: number; maxX: number; maxY: number } } | null;
  setTemplate: (t: SearchStore["template"]) => void;
  /** Data-URL preview of the picked region, shown in the panel. */
  templatePreview: string | null;
  setTemplatePreview: (src: string | null) => void;
  /** Visual results, kept apart from text hits — they carry a thumbnail and no
   *  snippet, and nothing text-shaped should ever read them by accident. */
  visualResults: VisualHit[];
  addVisualHits: (hits: VisualHit[]) => void;
  /** Minimum similarity score (0..1) shown on canvas and in the review summary. */
  visualMinScore: number;
  setVisualMinScore: (minScore: number) => void;
  /** Visual hit currently hovered on the PDF canvas. */
  hoveredVisualId: string | null;
  setHoveredVisualId: (id: string | null) => void;
  setCheckedIds: (ids: Set<string>) => void;
  visualRun: VisualRun | null;
  beginVisual: (run: VisualRun, total: number) => void;
  /** Informational note for external (Recents/Folder) runs (e.g. skipped/truncated). */
  externalNote: string | null;
  setExternalNote: (note: string | null) => void;
  /** Begin a run: clears results and takes ownership of the cancel handle. */
  begin: (run: SearchRun, total: number) => void;
  addHits: (hits: SearchHit[]) => void;
  setProgress: (done: number, total: number) => void;
  finish: (cancelled: boolean, runRef?: SearchRun) => void;
  /** Cancel any run and clear results (Clear button / query emptied). */
  reset: () => void;
}

/**
 * Can this result take part in a bulk operation? (§1414, §1414)
 *
 * **Only content-layer hits in open documents.** Markup hits and hits from
 * unopened `file:` documents have no active-document selection to mutate.
 */
export const isCheckable = (hit: SearchHit): boolean =>
  hit.source === "page" && !hit.docId.startsWith("file:");

export const useSearchStore = create<SearchStore>((set, get) => ({
  query: "",
  scope: "document",
  folderPath: "",
  includeSubfolders: false,
  options: DEFAULT_SEARCH_OPTIONS,
  results: [],
  activeId: null,
  status: "idle",
  progress: { done: 0, total: 0 },
  run: null,
  checked: new Set<string>(),
  runToken: 0,
  mode: "text",
  visual: DEFAULT_VISUAL_OPTIONS,
  template: null,
  templatePreview: null,
  visualResults: [],
  visualMinScore: 0,
  hoveredVisualId: null,
  visualRun: null,
  externalNote: null,

  setExternalNote: (externalNote) => set({ externalNote }),
  setMode: (mode) => set({ mode }),
  setVisual: (patch) => set((s) => ({ visual: { ...s.visual, ...patch } })),
  setTemplate: (template) => set({ template }),
  setTemplatePreview: (templatePreview) => set({ templatePreview }),
  addVisualHits: (hits) => set((s) => ({ visualResults: [...s.visualResults, ...hits] })),
  setVisualMinScore: (visualMinScore) => set({ visualMinScore: Math.max(0, Math.min(0.99, visualMinScore)) }),
  setHoveredVisualId: (hoveredVisualId) => set({ hoveredVisualId }),
  setCheckedIds: (checked) => set({ checked: new Set(checked) }),

  beginVisual: (run, total) => {
    get().visualRun?.cancel();
    get().run?.cancel();
    set({
      visualRun: run, visualResults: [], activeId: null,
      status: "running", progress: { done: 0, total }, checked: new Set<string>(),
    });
  },

  // ⚠ `scope` defaults to the current document, which is what §1344 requires of
  // the right-click entry point — "searches the current PDF only". A caller that
  // means something wider (the `search.run` conductor action) has to say so,
  // rather than the default quietly widening for everybody.
  requestRun: (query, scope = "document") =>
    set((s) => ({ query, scope, runToken: s.runToken + 1 })),

  setQuery: (query) => set({ query }),
  setScope: (scope) => set({ scope }),
  setFolderPath: (folderPath) => set({ folderPath }),
  setIncludeSubfolders: (includeSubfolders) => set({ includeSubfolders }),
  setOptions: (patch) => set((s) => ({ options: { ...s.options, ...patch } })),
  setActive: (activeId) => set({ activeId }),

  toggleChecked: (id) =>
    set((s) => {
      const checked = new Set(s.checked);
      if (checked.has(id)) checked.delete(id);
      else checked.add(id);
      return { checked };
    }),

  checkAll: (on) =>
    set((s) => ({ checked: on ? new Set(s.results.filter(isCheckable).map((h) => h.id)) : new Set<string>() })),

  begin: (run, total) => {
    get().run?.cancel();
    set({
      run, results: [], activeId: null, status: "running",
      progress: { done: 0, total }, checked: new Set<string>(), externalNote: null,
    });
  },

  addHits: (hits) => set((s) => ({ results: [...s.results, ...hits] })),

  setProgress: (done, total) => set({ progress: { done, total } }),

  finish: (cancelled, runRef) =>
    set((s) => {
      if (s.status !== "running") return s;
      if (runRef && s.run !== runRef) return s;
      return { status: cancelled ? "cancelled" : "done", run: null, visualRun: null };
    }),

  reset: () => {
    get().run?.cancel();
    get().visualRun?.cancel();
    set({
      results: [], visualResults: [], activeId: null, status: "idle",
      progress: { done: 0, total: 0 }, run: null, visualRun: null, checked: new Set<string>(), externalNote: null,
    });
  },
}));
