import { create } from "zustand";

export interface FieldValidationWarning {
  kind: "validation" | "keystroke" | "required" | "script";
  message: string;
}

export const EMPTY_FIELD_WARNINGS: Readonly<Record<string, FieldValidationWarning>> = Object.freeze({});

export interface FormGuideLine {
  orientation: "h" | "v";
  pos: number;
}

interface FormsUiState {
  /** Highlight existing fillable form fields on the sheet (blue translucent boxes). */
  highlightFields: boolean;
  /** Edit Fields mode: clicking/dragging a field on the sheet selects, moves, and resizes it. */
  editFieldsMode: boolean;
  /** Show numbered tab-order badges over fillable fields on the sheet. */
  showTabOrder: boolean;
  /** Snap form field drags/resizes to sibling edges and grid guides. */
  snapToGuides: boolean;
  /** Active snap guide lines rendered while dragging/resizing a field. */
  activeGuides: FormGuideLine[];
  /** Currently selected form field (shared between FormsPanel and Viewport). */
  selected: { docId: string; id: string } | null;
  /** Multi-selected form field IDs on the active document (in Shift+click order). */
  selectedIds: string[];
  /** Live per-document form field validation/keystroke warnings keyed by field name. */
  fieldWarnings: Record<string, Record<string, FieldValidationWarning>>;
  /** Incremented when the user clicks Validate / Check to pulse missing required fields on canvas. */
  requiredPulseTick: number;
  setHighlightFields: (on: boolean) => void;
  setEditFieldsMode: (on: boolean) => void;
  setShowTabOrder: (on: boolean) => void;
  setSnapToGuides: (on: boolean) => void;
  setActiveGuides: (guides: FormGuideLine[]) => void;
  setSelectedField: (docId: string | null, id: string | null) => void;
  toggleSelectedField: (docId: string, id: string) => void;
  setSelectedIds: (docId: string | null, ids: string[]) => void;
  setFieldWarning: (docId: string, fieldName: string, warning: FieldValidationWarning | null) => void;
  clearDocWarnings: (docId: string) => void;
  triggerRequiredPulse: () => void;
}

export const useFormsUiStore = create<FormsUiState>((set) => ({
  highlightFields: true,
  editFieldsMode: false,
  showTabOrder: false,
  snapToGuides: true,
  activeGuides: [],
  selected: null,
  selectedIds: [],
  fieldWarnings: {},
  requiredPulseTick: 0,
  setHighlightFields: (highlightFields) => set({ highlightFields }),
  setEditFieldsMode: (editFieldsMode) => set({ editFieldsMode, activeGuides: [] }),
  setShowTabOrder: (showTabOrder) => set({ showTabOrder }),
  setSnapToGuides: (snapToGuides) => set({ snapToGuides }),
  setActiveGuides: (activeGuides) => set({ activeGuides }),
  setSelectedField: (docId, id) =>
    set({ selected: docId && id ? { docId, id } : null, selectedIds: docId && id ? [id] : [] }),
  toggleSelectedField: (docId, id) =>
    set((s) => {
      const base = s.selected?.docId === docId ? s.selectedIds : [];
      const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
      const primary = next[next.length - 1] ?? null;
      return {
        selected: primary ? { docId, id: primary } : null,
        selectedIds: next,
      };
    }),
  setSelectedIds: (docId, ids) =>
    set({
      selected: docId && ids.length > 0 ? { docId, id: ids[ids.length - 1]! } : null,
      selectedIds: docId ? ids : [],
    }),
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
  triggerRequiredPulse: () => set((s) => ({ requiredPulseTick: s.requiredPulseTick + 1 })),
}));
