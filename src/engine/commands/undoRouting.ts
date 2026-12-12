import { history, type History } from "./history";
import { settingsHistory } from "../settings/settingsHistory";
import { useUndoScopeStore, type UndoScope } from "../../state/undoScopeStore";

/**
 * Which history `Ctrl+Z` and Edit ▸ Undo reach, and the one place that decides.
 *
 * ⚠⚠ **Importing this module is what installs the routing.** The two `onPush`
 * hooks below are the "last change" half of the scope rule
 * (`state/undoScopeStore.ts` carries the whole reasoning), and they must be
 * installed before any command is executed. Every surface that can undo already
 * imports {@link undoActive}, so the import graph guarantees it — an
 * `installUndoRouting()` that App forgot to call would leave `Ctrl+Z` pointed at
 * the document forever, which is the defect this replaced and it would look
 * exactly the same.
 */
history.onPush = () => useUndoScopeStore.getState().setScope("document");
settingsHistory.onPush = () => useUndoScopeStore.getState().setScope("settings");

/** The stack the next undo/redo will act on. */
export function activeHistory(scope: UndoScope = useUndoScopeStore.getState().scope): History {
  return scope === "settings" ? settingsHistory : history;
}

/**
 * Undo in the active scope.
 *
 * ⚠⚠ **It does NOT fall through to the document when the settings stack is
 * empty**, and that restraint is the whole feature. Falling through is exactly
 * what the old code did — the settings change was on no stack, so undo reversed
 * the newest thing that was, and two markups left the sheet. An undo that does
 * nothing is a user pressing it again; an undo that silently edits something
 * else is a user losing work they cannot find.
 */
export function undoActive(): void {
  activeHistory().undo();
}

export function redoActive(): void {
  activeHistory().redo();
}

export function canUndoActive(): boolean {
  return activeHistory().canUndo();
}

export function canRedoActive(): boolean {
  return activeHistory().canRedo();
}

/**
 * How the Edit menu and the toolbar button label themselves.
 *
 * ⚠ The routing has to be VISIBLE or it is a second mystery replacing the
 * first. A user whose last change was a tool edit sees *"Undo Tool Change"*,
 * so an undo that leaves the drawing alone reads as correct rather than broken
 * — and a user who expected the drawing knows to click the sheet first.
 */
export function undoLabel(scope: UndoScope = useUndoScopeStore.getState().scope): string {
  return scope === "settings" ? "Undo Tool Change" : "Undo";
}

export function redoLabel(scope: UndoScope = useUndoScopeStore.getState().scope): string {
  return scope === "settings" ? "Redo Tool Change" : "Redo";
}
