import { create } from "zustand";
import {
  DEFAULT_SET_OPTIONS,
  sortSetEntries,
  type PdfSet,
  type SetEntry,
  type SetOptions,
} from "../engine/sets/sets";
import { tagValues } from "../engine/sets/tags";

/**
 * The open Set (Feature_list.md §1172: "Only one Set can be opened at one time").
 *
 * A Set is a VIEW over documents, never a merge — the entries point at files and
 * page indices, and the documents themselves stay independent. That is the whole
 * point of the feature (§1156): files that can't be combined at all, because of
 * PDF security or digital signatures, can still be read as one collection.
 */
interface SetsStore {
  /** The open Set, or null. */
  set: PdfSet | null;
  /** Index into the SORTED entries — where "next sheet" navigation sits. */
  cursor: number;
  /** Panel view mode (§1308 Show/Hide Thumbnails, persists until changed). */
  thumbnails: boolean;
  /** True when the Set has edits not yet saved. */
  dirty: boolean;

  newSet: (name?: string) => void;
  openSet: (set: PdfSet) => void;
  closeSet: () => void;
  rename: (name: string) => void;
  markSaved: (path: string) => void;
  setOptions: (patch: Partial<SetOptions>) => void;
  addEntries: (entries: SetEntry[]) => void;
  removeEntry: (index: number) => void;
  /**
   * Repoint rows at different FILES — §1255's stamped copies (defect 23).
   *
   * ⚠ Matched by object IDENTITY, like `removeEntry`, so a row removed while the
   * stamping ran is simply not found rather than matched by a stale index.
   * ⚠⚠ `docId` is cleared: the open document is the ORIGINAL, and leaving it set
   * would give a row that names the stamped copy the original's scene — a Set
   * answering with something other than what it shows, which is the shape the
   * chooser's six defects were.
   */
  repointEntries: (patches: readonly { entry: SetEntry; path: string; fileName: string }[]) => void;
  setCursor: (i: number) => void;
  toggleThumbnails: () => void;
  /** Entries in their display order — what the panel and navigation both use. */
  ordered: () => SetEntry[];
}

let seq = 0;

/**
 * §1208's Sheet Number for every entry, or `undefined` when the option is off or
 * the Sheet Number tag is not in use.
 *
 * ⚠ Lives here rather than in `sets.ts` because it needs the TAG engine, and
 * `sortSetEntries`' own note explains why that module must not depend on it.
 * The store already holds the entries and the tag options; nothing else does.
 *
 * ⚠ `tagValues` re-reads the whole entry list per entry (auto-derived tags look
 * at their neighbours), so this is O(n²) in the size of a Set. Fine for the
 * hundreds a drawing set holds, and worth knowing before someone opens a
 * thousand-sheet spec book with tag sorting on.
 */
function sheetNumbersOf(s: PdfSet): ReadonlyMap<SetEntry, string> | undefined {
  if (!s.options.sortTaggedBySheetNumber) return undefined;
  // §1208: "Only applicable when the Sheet Number tag is in use."
  const tag = s.options.tags.tags.find((t) => t.standard === "sheetNumber");
  if (!tag) return undefined;
  const out = new Map<SetEntry, string>();
  for (const e of s.entries) out.set(e, tagValues(e, s.options.tags, s.entries)[tag.id] ?? "");
  return out;
}

export const useSetsStore = create<SetsStore>((set, get) => ({
  set: null,
  cursor: 0,
  thumbnails: true,
  dirty: false,

  newSet: (name = "Untitled Set") =>
    set({
      set: { id: `set-${++seq}`, name, entries: [], options: { ...DEFAULT_SET_OPTIONS }, path: null },
      cursor: 0,
      dirty: false,
    }),

  openSet: (s) => set({ set: s, cursor: 0, dirty: false }),
  closeSet: () => set({ set: null, cursor: 0, dirty: false }),

  rename: (name) => set((s) => (s.set ? { set: { ...s.set, name }, dirty: true } : s)),
  markSaved: (path) => set((s) => (s.set ? { set: { ...s.set, path }, dirty: false } : s)),

  setOptions: (patch) =>
    set((s) => (s.set ? { set: { ...s.set, options: { ...s.set.options, ...patch } }, dirty: true } : s)),

  addEntries: (entries) =>
    set((s) => (s.set ? { set: { ...s.set, entries: [...s.set.entries, ...entries] }, dirty: true } : s)),

  removeEntry: (index) =>
    set((s) => {
      if (!s.set) return s;
      const ordered = sortSetEntries(s.set.entries, s.set.options, sheetNumbersOf(s.set));
      const target = ordered[index];
      if (!target) return s;
      // Remove by identity, since `index` is into the SORTED view, not storage.
      const entries = s.set.entries.filter((e) => e !== target);
      return { set: { ...s.set, entries }, dirty: true, cursor: Math.min(s.cursor, entries.length - 1) };
    }),

  repointEntries: (patches) =>
    set((s) => {
      if (!s.set || !patches.length) return s;
      const byEntry = new Map(patches.map((p) => [p.entry, p] as const));
      let changed = false;
      const entries = s.set.entries.map((e) => {
        const p = byEntry.get(e);
        if (!p) return e;
        changed = true;
        return { ...e, path: p.path, fileName: p.fileName, docId: null };
      });
      return changed ? { set: { ...s.set, entries }, dirty: true } : s;
    }),

  setCursor: (cursor) => set({ cursor: Math.max(0, cursor) }),
  toggleThumbnails: () => set((s) => ({ thumbnails: !s.thumbnails })),

  ordered: () => {
    const s = get().set;
    return s ? sortSetEntries(s.entries, s.options, sheetNumbersOf(s)) : [];
  },
}));

/** The open Set's entries in display order, outside React. */
export const orderedSetEntries = (): SetEntry[] => useSetsStore.getState().ordered();
