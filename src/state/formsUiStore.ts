import { create } from "zustand";

interface FormsUiState {
  /** Highlight existing fillable form fields on the sheet (blue translucent boxes). */
  highlightFields: boolean;
  /** Edit Fields mode: clicking/dragging a field on the sheet selects, moves, and resizes it. */
  editFieldsMode: boolean;
  /** Currently selected form field (shared between FormsPanel and Viewport). */
  selected: { docId: string; id: string } | null;
  setHighlightFields: (on: boolean) => void;
  setEditFieldsMode: (on: boolean) => void;
  setSelectedField: (docId: string | null, id: string | null) => void;
}

export const useFormsUiStore = create<FormsUiState>((set) => ({
  highlightFields: true,
  editFieldsMode: false,
  selected: null,
  setHighlightFields: (highlightFields) => set({ highlightFields }),
  setEditFieldsMode: (editFieldsMode) => set({ editFieldsMode }),
  setSelectedField: (docId, id) =>
    set({ selected: docId && id ? { docId, id } : null }),
}));
