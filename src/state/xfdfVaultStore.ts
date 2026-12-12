import { create } from "zustand";

/**
 * The XFDF passthrough vault, per document (docs/XFDF_CONFORMANCE.md rule R5).
 *
 * When an imported XFDF holds annotations we have no model for — another tool's
 * carets, file attachments, its own stamps — we keep their XML verbatim here and
 * re-emit it on export. Without that, importing a reviewer's XFDF and exporting
 * it back **deletes their comments**: a tool asked to add our markups silently
 * removing someone else's is the worst class of interop bug, because it looks
 * like it worked.
 *
 * Not markups, so not in the scene: we can neither render nor edit them, and
 * listing them would imply otherwise. A sibling of `markups` in the saved
 * payload, exactly like flags, links and spaces.
 *
 * ⚠ These strings are re-emitted into an export **unescaped**, because they are
 * already XML. Only ever put text here that came out of `parseXfdf`.
 */
interface XfdfVaultStore {
  byDoc: Record<string, string[]>;
  ofDoc: (docId: string | null) => string[];
  setDoc: (docId: string, entries: string[]) => void;
  /** Append on import, so importing two sidecars keeps both parties' data. */
  add: (docId: string, entries: string[]) => void;
  clearDoc: (docId: string) => void;
}

const EMPTY: string[] = [];

export const useXfdfVaultStore = create<XfdfVaultStore>((set, get) => ({
  byDoc: {},

  ofDoc: (docId) => (docId ? get().byDoc[docId] ?? EMPTY : EMPTY),
  setDoc: (docId, entries) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: entries } })),
  add: (docId, entries) =>
    set((s) =>
      entries.length
        ? { byDoc: { ...s.byDoc, [docId]: [...(s.byDoc[docId] ?? []), ...entries] } }
        : s,
    ),
  clearDoc: (docId) =>
    set((s) => {
      if (!(docId in s.byDoc)) return s;
      const byDoc = { ...s.byDoc };
      delete byDoc[docId];
      return { byDoc };
    }),
}));
