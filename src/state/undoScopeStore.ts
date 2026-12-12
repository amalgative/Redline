import { create } from "zustand";

/**
 * Which undo stack `Ctrl+Z` reaches — the DOCUMENT's history, or the settings
 * one (`engine/settings/settingsHistory.ts`).
 *
 * ⚠⚠ **This exists because `Ctrl+Z` used to reach PAST a settings change into
 * the document.** ✅ Measured on `:97`, 2026-08-13: delete a saved stamp, press
 * `Ctrl+Z`, and **two markups vanished from the sheet** (Markups List 4 → 2) —
 * the composite placement before it, undone as one step. The settings mutation
 * itself was not on any stack, so undo skipped it and reversed the newest thing
 * that *was*. The owner ruled (2026-08-14): settings get their own stack.
 *
 * ⚠ The scope follows **two** signals, and it needs both:
 *
 * 1. **The last change.** `History.onPush` sets it, so the stack you just added
 *    to is the one `Ctrl+Z` reaches. This is what covers a settings verb invoked
 *    from a CONTEXT MENU — the menu is a portal outside the panel, so the click
 *    that ran the verb landed on neither surface.
 * 2. **The last surface touched.** A pointerdown inside a toolbox panel or the
 *    viewport claims the scope, so a user who changes a tool, clicks back onto
 *    the sheet and presses `Ctrl+Z` undoes their DRAWING — which is what they
 *    mean. Without this, exhausting the settings stack would strand them.
 *
 * ⚠ Undo and redo deliberately do NOT move the scope. Pressing `Ctrl+Z` twice
 * must stay in the stack the first press chose, or the second press is the
 * original defect one step later.
 */
export type UndoScope = "document" | "settings";

interface UndoScopeState {
  scope: UndoScope;
  setScope: (s: UndoScope) => void;
}

export const useUndoScopeStore = create<UndoScopeState>((set) => ({
  scope: "document",
  setScope: (scope) => set({ scope }),
}));

/** Claim the undo scope for a surface. Handed to a root element's
 *  `onPointerDownCapture` — capture, so a control that stops propagation (the
 *  panels do it on their rename inputs) cannot silently keep the old scope. */
export const claimUndoScope = (scope: UndoScope) => () =>
  useUndoScopeStore.getState().setScope(scope);
