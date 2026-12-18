import { create } from "zustand";

export interface FieldValidationWarning {
  kind: "validation" | "keystroke" | "required" | "script";
  message: string;
}

export const EMPTY_FIELD_WARNINGS: Readonly<Record<string, FieldValidationWarning>> = Object.freeze({});

interface FormsUiState {
  /** Highlight existing fillable form fields on the sheet (blue translucent boxes). */
  highlightFields: boolean;
  /** Edit Fields mode: clicking/dragging a field on the sheet selects, moves, and resizes it. */
  editFieldsMode: boolean;
  /** Currently selected form field (shared between FormsPanel and Viewport). */
  selected: { docId: string; id: string } | null;
  /** Live per-document form field validation/keystroke warnings keyed by field name. */
  fieldWarnings: Record<string, Record<string, FieldValidationWarning>>;
  setHighlightFields: (on: boolean) => void;
  setEditFieldsMode: (on: boolean) => void;
  setSelectedField: (docId: string | null, id: string | null) => void;
  setFieldWarning: (docId: string, fieldName: string, warning: FieldValidationWarning | null) => void;
  clearDocWarnings: (docId: string) => void;
}

export const useFormsUiStore = create<FormsUiState>((set) => ({
  highlightFields: true,
  editFieldsMode: false,
  selected: null,
  fieldWarnings: {},
  setHighlightFields: (highlightFields) => set({ highlightFields }),
  setEditFieldsMode: (editFieldsMode) => set({ editFieldsMode }),
  setSelectedField: (docId, id) =>
    set({ selected: docId && id ? { docId, id } : null }),
  setFieldWarning: (docId, fieldName, warning) =>
    set((s) => {
      const prev = s.fieldWarnings[docId] ?? {};
      if (!warning) {
        if (!(fieldName in prev)) return s;
        const nextDoc = { ...prev };
        delete nextDoc[fieldName];
        return { fieldWarnings: { ...s.fieldWarnings, [docId]: nextDoc } };
      }
      return {
        fieldWarnings: {
          ...s.fieldWarnings,
          [docId]: { ...prev, [fieldName]: warning },
        },
      };
    }),
  clearDocWarnings: (docId) =>
    set((s) => {
      if (!(docId in s.fieldWarnings)) return s;
      const next = { ...s.fieldWarnings };
      delete next[docId];
      return { fieldWarnings: next };
    }),
}));
