import { create } from "zustand";
import type { PageTextLine } from "../engine/edit/paragraph";

/**
 * `spec.md` §45.2 — the paragraph the Edit Paragraph tool has HIGHLIGHTED: which lines of
 * which page, so the sheet can draw them and Enter can open the dialog.
 *
 * ⚠ A selection of page CONTENT, not of markups: it is in neither the scene nor the undo
 * stack, is never saved, and is dropped when the document's bytes change (the ids are only
 * meaningful for the bytes they were read from).
 */
export interface ParagraphSelection {
  docId: string;
  page: number;
  /** The chosen lines, top to bottom — everything the highlight and the dialog need. */
  lines: PageTextLine[];
}

interface EditParagraphStore {
  selection: ParagraphSelection | null;
  set: (selection: ParagraphSelection | null) => void;
}

export const useEditParagraphStore = create<EditParagraphStore>((set) => ({
  selection: null,
  set: (selection) => set({ selection }),
}));
