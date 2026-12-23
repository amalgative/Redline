import { create } from "zustand";
import type { FieldUiPatch } from "../engine/forms/acroJs";
import type { FormField } from "../engine/forms/forms";

export interface FieldValidationWarning {
  kind: "validation" | "keystroke" | "required" | "script";
  message: string;
}

export const EMPTY_FIELD_WARNINGS: Readonly<Record<string, FieldValidationWarning>> = Object.freeze({});
export const EMPTY_FORM_FIELDS: readonly FormField[] = Object.freeze([]);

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
  /** Currently active form field being filled (controls contextual form nav bar below File menu). */
  activeFillField: { docId: string; id: string } | null;
  /** Scanned form fields per document (shared with contextual PropertiesBar nav). */
  docFields: Record<string, FormField[]>;
  /** Multi-selected form field IDs on the active document (in Shift+click order). */
  selectedIds: string[];
  /** Live per-document form field validation/keystroke warnings keyed by field name. */
  fieldWarnings: Record<string, Record<string, FieldValidationWarning>>;
  /** Live per-document AcroJS UI patches (hidden/readonly/required/fillColor) keyed by field name. */
  fieldUiPatches: Record<string, Record<string, FieldUiPatch>>;
  /** Incremented when the user clicks Validate / Check to pulse missing required fields on canvas. */
  requiredPulseTick: number;
  setHighlightFields: (on: boolean) => void;
  setEditFieldsMode: (on: boolean) => void;
  setShowTabOrder: (on: boolean) => void;
  setSnapToGuides: (on: boolean) => void;
  setActiveGuides: (guides: FormGuideLine[]) => void;
  setSelectedField: (docId: string | null, id: string | null) => void;
  setActiveFillField: (docId: string | null, id: string | null) => void;
  setDocFields: (docId: string, fields: FormField[]) => void;
  toggleSelectedField: (docId: string, id: string) => void;
  setSelectedIds: (docId: string | null, ids: string[]) => void;
  setFieldWarning: (docId: string, fieldName: string, warning: FieldValidationWarning | null) => void;
  clearDocWarnings: (docId: string) => void;
  applyFieldUiPatches: (docId: string, patches: Record<string, FieldUiPatch>) => void;
  triggerRequiredPulse: () => void;
}

export const useFormsUiStore = create<FormsUiState>((set) => ({
  highlightFields: true,
  editFieldsMode: false,
  showTabOrder: false,
  snapToGuides: true,
  activeGuides: [],
  selected: null,
  activeFillField: null,
  docFields: {},
  selectedIds: [],
  fieldWarnings: {},
  fieldUiPatches: {},
  requiredPulseTick: 0,
  setHighlightFields: (highlightFields) => set({ highlightFields }),
  setEditFieldsMode: (editFieldsMode) => set({ editFieldsMode, activeGuides: [] }),
  setShowTabOrder: (showTabOrder) => set({ showTabOrder }),
  setSnapToGuides: (snapToGuides) => set({ snapToGuides }),
  setActiveGuides: (activeGuides) => set({ activeGuides }),
  setSelectedField: (docId, id) =>
    set((s) => ({
      selected: docId && id ? { docId, id } : null,
      selectedIds: docId && id ? [id] : [],
      activeFillField: docId && id ? s.activeFillField : null,
    })),
  setActiveFillField: (docId, id) =>
    set({ activeFillField: docId && id ? { docId, id } : null }),
  setDocFields: (docId, fields) =>
    set((s) => ({ docFields: { ...s.docFields, [docId]: fields } })),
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
      if (!(docId in s.fieldWarnings) && !(docId in s.fieldUiPatches)) return s;
      const next = { ...s.fieldWarnings };
      delete next[docId];
      const nextPatches = { ...s.fieldUiPatches };
      delete nextPatches[docId];
      return { fieldWarnings: next, fieldUiPatches: nextPatches };
    }),
  applyFieldUiPatches: (docId, patches) =>
    set((s) => {
      const entries = Object.entries(patches);
      if (entries.length === 0) return s;
      const prevDoc = s.fieldUiPatches[docId] ?? {};
      const nextDoc = { ...prevDoc };
      for (const [name, patch] of entries) {
        nextDoc[name] = { ...nextDoc[name], ...patch };
      }
      return { fieldUiPatches: { ...s.fieldUiPatches, [docId]: nextDoc } };
    }),
  triggerRequiredPulse: () => set((s) => ({ requiredPulseTick: s.requiredPulseTick + 1 })),
}));
