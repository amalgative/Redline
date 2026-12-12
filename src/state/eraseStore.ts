import { create } from "zustand";

/** What the last erase on a document put aside, so it can be put back. */
export interface EraseRecovery {
  /** The document's bytes as they were immediately before the erase. */
  bytes: ArrayBuffer;
  /** The sentence that erase reported, so the menu can name what it will undo. */
  what: string;
}

/**
 * Undo for Erase Content (`Feature_list.md:340`), per document.
 *
 * ## ⚠⚠⚠ WHY THIS IS NOT THE UNDO STACK, WHICH IS WHERE IT BELONGS
 *
 * `Command.do()` and `Command.undo()` in `engine/commands/history.ts` are
 * **synchronous**, and `replaceDocumentBytes` is not. An erase pushed onto that
 * stack would have to fire the swap and return before it landed: two quick
 * ⌘Z presses would then race, and the loser would leave the document holding
 * bytes from neither state. So it is a named menu item that awaits its own
 * work, on `flattenStore.ts`'s precedent — the other destructive byte rewrite
 * in this app that can be taken back.
 *
 * ⚠ **ONE STEP DEEP, and the menu says which one.** Each erase replaces the
 * previous recovery, because the bytes it holds are the ones the NEXT undo must
 * restore. Keeping a chain of them would hold a full copy of the document per
 * erase, which on an 86-sheet bid set is hundreds of megabytes for a feature
 * nobody asked to be a second history.
 *
 * ⚠ **Session-scoped, like flatten's.** It is not written into the `.amed`
 * payload: that would roughly double every saved file to make an undo survive a
 * restart, which is the owner's call and not a default to slip in.
 *
 * ⚠⚠ **Cleared by anything else that rewrites the bytes.** Stale recovery
 * bytes would restore the document to before a LATER save, form fill or
 * signature — silently undoing work that had nothing to do with the erase. See
 * `document:bytesChanged` in `App.tsx`.
 */
interface EraseStore {
  byDoc: Record<string, EraseRecovery>;
  ofDoc: (docId: string | null) => EraseRecovery | null;
  setDoc: (docId: string, recovery: EraseRecovery) => void;
  clearDoc: (docId: string) => void;
}

export const useEraseStore = create<EraseStore>((set, get) => ({
  byDoc: {},
  ofDoc: (docId) => (docId ? get().byDoc[docId] ?? null : null),
  setDoc: (docId, recovery) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: recovery } })),
  clearDoc: (docId) =>
    set((s) => {
      if (!(docId in s.byDoc)) return s;
      const next = { ...s.byDoc };
      delete next[docId];
      return { byDoc: next };
    }),
}));
