// ⚠ VENDORED from amalgative-support/updater/src/core/reopen.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node updater/tools/sync.mjs "<this app>"
// Drift is caught by: node updater/tools/sync.mjs "<this app>" --check
/**
 * What survives an update restart — `updates.md` §5's *"Documents with unsaved
 * changes prompt first"*, taken to its conclusion.
 *
 * ⚠⚠ **The request: offer to save the current files, and reopen the open drawings
 * once the update is complete.** The two halves are not the
 * same difficulty and the split is the whole design:
 *
 * - **Reopening is easy.** A drawing already carries its `filePath`, and
 *   `settings.json` already persists session state across a restart —
 *   `commandHistory` is exactly this shape.
 * - **Saving is NOT**, and the obstacle is not code. `file.save` on a drawing
 *   with no path degrades to Save As and opens a file chooser. A "save
 *   everything" that fired three file dialogs at somebody who has just asked to
 *   restart would be worse than not offering it.
 *
 * So a drawing that HAS a path can be saved without asking anything, and one
 * that never has cannot be saved without a question that does not belong in this
 * moment. This module draws that line and nothing else; it is pure so that the
 * line can be tested without a shell, a filesystem or a running update.
 */

/** The minimum of an open document this decision needs. */
export interface ReopenableDoc {
  /** Where it lives, or null for a drawing that has never been saved. */
  readonly path: string | null;
  readonly modified: boolean;
  /** What to call it in a prompt — `documentLabel`, not `drawing.name`. */
  readonly label: string;
}

/**
 * The paths to reopen after the restart, in the order they were open.
 *
 * ⚠ **A never-saved drawing contributes NOTHING and that is not a loss to fix
 * here** — there is no file to reopen. It is reported by `cannotBeSaved` before
 * the restart happens, which is the only moment anything can be done about it.
 *
 * ⚠ **Deduplicated.** The same file open in two tabs is possible, and reopening
 * it twice would turn one restart into a drawing that quietly gains a tab.
 */
export function pathsToReopen(docs: readonly ReopenableDoc[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of docs) {
    if (!d.path || seen.has(d.path)) continue;
    seen.add(d.path);
    out.push(d.path);
  }
  return out;
}

/** Modified, and savable without asking anything — they have somewhere to go. */
export function needSaving(docs: readonly ReopenableDoc[]): ReopenableDoc[] {
  return docs.filter((d) => d.modified && d.path !== null);
}

/**
 * Modified, and with nowhere to save to.
 *
 * ⚠ These are what a "Save all and restart" button must NOT silently skip. A
 * button that saved four of five drawings and restarted is the failure this
 * whole module exists to avoid — so `canSaveEverything` is false while any of
 * these remain, and the prompt names them.
 */
export function cannotBeSaved(docs: readonly ReopenableDoc[]): ReopenableDoc[] {
  return docs.filter((d) => d.modified && d.path === null);
}

/** Is "Save all and restart" honest right now? */
export function canSaveEverything(docs: readonly ReopenableDoc[]): boolean {
  return cannotBeSaved(docs).length === 0;
}

/** Anything at all that would be lost by restarting now. */
export function hasUnsavedWork(docs: readonly ReopenableDoc[]): boolean {
  return docs.some((d) => d.modified);
}
