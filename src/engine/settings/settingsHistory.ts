import { History, type Command } from "../commands/history";
import { useSettingsStore } from "../../state/settingsStore";
import type { UserSettings } from "./schema";

/**
 * Undo/redo for edits to the user's SETTINGS — saved stamps and tools, their
 * sections, their order. A second stack, deliberately not the document's.
 *
 * ⚠⚠ **Why it exists.** ✅ Measured on `:97`, 2026-08-13: deleting a saved stamp
 * and pressing the `Ctrl+Z` a user reaches for next removed **two markups from
 * the sheet** (Markups List 4 → 2). The settings mutation was on no stack at
 * all, so undo skipped it and reversed the newest thing that was — a destructive
 * verb whose undo silently edits something else. The owner ruled on 2026-08-14:
 * settings get their own stack, and `state/undoScopeStore.ts` decides which one
 * `Ctrl+Z` reaches.
 *
 * ⚠⚠ **An entry restores only the paths its edit CHANGED, never the whole
 * settings object**, and that is the interesting decision here. A full snapshot
 * would make undoing a stamp delete silently revert anything else that had
 * moved since — and `view` and `iconSize` are deliberately NOT undoable, so a
 * user who deletes a stamp, drags the Size slider, then presses `Ctrl+Z` would
 * watch the slider jump back. That is this repo's recurring shape (a change
 * nobody asked for, invisible until someone looks) wearing an undo's clothes.
 * {@link diffPaths} walks to the changed leaf, so `stampCollection.sections`
 * comes back without touching `stampCollection.iconSize` beside it.
 */
export const settingsHistory = new History(50);

/** One changed leaf: where it is, and what it was on each side of the edit. */
interface Patch {
  path: readonly string[];
  before: unknown;
  after: unknown;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The leaves that differ between two settings objects.
 *
 * ⚠ **Arrays are leaves.** `customTools` and `sections` are ordered lists whose
 * identity IS the order, so a per-index diff would record "index 2 became X"
 * and restore it onto a list that has since changed length. The whole array is
 * the unit of change — which is also what makes {@link moveMyTool}'s swap one
 * patch rather than two that must both survive.
 */
function diffPaths(before: unknown, after: unknown, path: string[] = [], out: Patch[] = []): Patch[] {
  if (before === after) return out;
  if (isPlainObject(before) && isPlainObject(after)) {
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      diffPaths(before[k], after[k], [...path, k], out);
    }
    return out;
  }
  out.push({ path, before, after });
  return out;
}

/** Write `value` at `path` into a shallow-cloned copy of `root`. */
function setAt<T>(root: T, path: readonly string[], value: unknown): T {
  if (!path.length) return value as T;
  const [head, ...rest] = path;
  const src = root as unknown as Record<string, unknown>;
  return { ...src, [head]: setAt(src[head], rest, value) } as unknown as T;
}

/**
 * A settings edit, reversed by restoring the leaves it changed.
 *
 * ⚠ It restores onto the CURRENT settings rather than a stored snapshot, which
 * is the same reason {@link diffPaths} exists: an unrelated preference changed
 * since the edit must survive the undo.
 */
class SettingsPatchCommand implements Command {
  constructor(
    readonly label: string,
    private readonly patches: readonly Patch[],
    readonly detail?: string,
  ) {}

  private applySide(side: "before" | "after"): void {
    const { settings, setSettings } = useSettingsStore.getState();
    let next: UserSettings = settings;
    for (const p of this.patches) next = setAt(next, p.path, p[side]);
    if (next !== settings) setSettings(next);
  }

  do(): void {
    this.applySide("after");
  }

  undo(): void {
    this.applySide("before");
  }

  /** The changed settings paths, dotted — the History panel row and the tests
   *  both read it, and a patch list nobody can inspect is how a wrong one hides. */
  get paths(): string[] {
    return this.patches.map((p) => p.path.join("."));
  }
}

/** Open `settingsEdit` calls. ⚠ Not a boolean: `addToFavorites` nests two
 *  levels deep the moment a third verb is composed from it. */
let editDepth = 0;

/**
 * Run a settings mutation and record it on the settings undo stack.
 *
 * ⚠ **An edit that changed nothing pushes no entry.** `addMyToolsSection`
 * returns the settings unchanged for a duplicate name, and `moveMyTool` for
 * either end of a group — an entry for those is an undo that appears to do
 * nothing, which teaches a user their undo is broken. (`History.batch` already
 * refuses an empty batch for the same reason.)
 *
 * ⚠⚠ **Nesting records ONE entry, at the OUTERMOST call**, and that is not a
 * tidiness preference. `addToFavorites` is a section create plus a move; if
 * each level recorded its own patch the stack would hold two entries whose
 * paths overlap, and undoing them in reverse restores an INTERMEDIATE state —
 * the section created but nothing pinned to it. One diff across the whole verb
 * has no intermediate state to land in.
 *
 * ⚠ `execute` runs `do()` before pushing, so the first `do()` re-applies values
 * the mutation already wrote. That is why {@link SettingsPatchCommand.applySide}
 * compares before it writes: the no-op re-application must not notify.
 */
export function settingsEdit<T>(label: string, mutate: () => T, detail?: string): T {
  if (editDepth > 0) return mutate();
  editDepth++;
  try {
    const before = useSettingsStore.getState().settings;
    const result = mutate();
    const after = useSettingsStore.getState().settings;
    const patches = diffPaths(before, after);
    if (patches.length) settingsHistory.execute(new SettingsPatchCommand(label, patches, detail));
    return result;
  } finally {
    editDepth--;
  }
}

/** Exported for the tests only — the diff is the part that can be wrong
 *  silently, so it is measured directly rather than through the store. */
export const __testing = { diffPaths, setAt, SettingsPatchCommand };
