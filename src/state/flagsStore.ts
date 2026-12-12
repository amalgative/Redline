import { create } from "zustand";
import {
  EMPTY_DOC_FLAGS,
  type DocFlags,
  type FlagRecord,
  type FlagStyle,
} from "../engine/flags/flags";

export type { DocFlags };

/**
 * Panel-only flag state, per document (Feature_list.md §1554-1651).
 *
 * Linked flags are `flag` MARKUPS and stay in the scene store — nothing about
 * them is duplicated here except the Flags-panel text style (§1609, panel-only
 * by spec). What lives here is what has no markup to live on: unlinked flag
 * records and the panel's display order across both kinds.
 *
 * Mutations go through the flag COMMANDS (engine/commands/flagCommands.ts) so
 * they land on the same undo stack as everything else.
 */
interface FlagsStore {
  byDoc: Record<string, DocFlags>;
  /** A document's flag state (never undefined). */
  ofDoc: (docId: string | null) => DocFlags;
  /** Replace a document's whole flag state (load / undo of a flag command). */
  setDoc: (docId: string, flags: DocFlags) => void;
  /** Drop a closed document's state. */
  clearDoc: (docId: string) => void;

  addUnlinked: (docId: string, rec: FlagRecord) => void;
  removeUnlinked: (docId: string, id: string) => void;
  replaceUnlinked: (docId: string, rec: FlagRecord) => void;
  /** Set (or clear, with an empty style) a LINKED flag's panel text style. */
  setLinkedStyle: (docId: string, markupId: string, style: FlagStyle) => void;
  /** Persist a hand-arranged panel order (drag-reorder, §1647). */
  setOrder: (docId: string, order: string[]) => void;
}

const patch = (
  byDoc: Record<string, DocFlags>,
  docId: string,
  fn: (f: DocFlags) => DocFlags,
): Record<string, DocFlags> => ({ ...byDoc, [docId]: fn(byDoc[docId] ?? EMPTY_DOC_FLAGS) });

export const useFlagsStore = create<FlagsStore>((set, get) => ({
  byDoc: {},

  ofDoc: (docId) => (docId ? get().byDoc[docId] ?? EMPTY_DOC_FLAGS : EMPTY_DOC_FLAGS),

  setDoc: (docId, flags) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: flags } })),

  clearDoc: (docId) =>
    set((s) => {
      if (!s.byDoc[docId]) return s;
      const byDoc = { ...s.byDoc };
      delete byDoc[docId];
      return { byDoc };
    }),

  addUnlinked: (docId, rec) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (f) => ({ ...f, unlinked: [...f.unlinked, rec] })),
    })),

  removeUnlinked: (docId, id) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (f) => ({
        ...f,
        unlinked: f.unlinked.filter((r) => r.id !== id),
        order: f.order.filter((k) => k !== `u:${id}`),
      })),
    })),

  replaceUnlinked: (docId, rec) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (f) => ({
        ...f,
        unlinked: f.unlinked.map((r) => (r.id === rec.id ? rec : r)),
      })),
    })),

  setLinkedStyle: (docId, markupId, style) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (f) => {
        const linkedStyle = { ...f.linkedStyle };
        if (!style.bold && !style.italic) delete linkedStyle[markupId];
        else linkedStyle[markupId] = style;
        return { ...f, linkedStyle };
      }),
    })),

  setOrder: (docId, order) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (f) => ({ ...f, order })) })),
}));

/** Read a document's flag state outside React. */
export const flagsOf = (docId: string | null): DocFlags => useFlagsStore.getState().ofDoc(docId);
