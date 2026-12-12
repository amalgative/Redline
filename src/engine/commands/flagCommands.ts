import type { Command } from "./history";
import { flagsOf, useFlagsStore } from "../../state/flagsStore";
import type { DocFlags } from "../flags/flags";

/**
 * Flag commands (Feature_list.md §1554-1651). The panel-only flag state is small
 * and heavily cross-referenced (records + order + per-linked-flag style), so
 * these snapshot `DocFlags` rather than model per-field deltas — undo restores
 * the exact prior state, and redo replays the captured result.
 *
 * A LINKED flag's title/colour live on its markup, so changing those is a
 * composite of a ModifyMarkupsCommand and one of these (see
 * {@link CompositeCommand}) — one undo step for one user action.
 */
export class FlagsCommand implements Command {
  private readonly before: DocFlags;
  private after: DocFlags | null = null;

  constructor(
    private readonly docId: string,
    readonly label: string,
    private readonly apply: () => void,
    readonly detail?: string,
  ) {
    this.before = flagsOf(docId);
  }

  do(): void {
    if (this.after) {
      useFlagsStore.getState().setDoc(this.docId, this.after);
      return;
    }
    this.apply();
    this.after = flagsOf(this.docId);
  }

  undo(): void {
    useFlagsStore.getState().setDoc(this.docId, this.before);
  }
}

/** Run several commands as ONE undoable step (undo reverses them in order). */
export class CompositeCommand implements Command {
  constructor(
    readonly label: string,
    private readonly parts: Command[],
    readonly detail?: string,
  ) {}

  do(): void {
    for (const c of this.parts) c.do();
  }

  undo(): void {
    for (let i = this.parts.length - 1; i >= 0; i--) this.parts[i].undo();
  }
}
