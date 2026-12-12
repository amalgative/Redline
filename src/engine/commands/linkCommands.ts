import type { Command } from "./history";
import { useLinksStore } from "../../state/linksStore";
import type { DocLinks } from "../links/links";

/**
 * Link commands (Feature_list.md §1719-1745) — the snapshot shape `FlagsCommand`
 * and `SpacesCommand` use, for the same reason: places and hyperlinks reference
 * each other by NAME (§1725), so a delta model would have to understand those
 * joins to reverse them correctly.
 *
 * ⚠ Links are per-document state persisted alongside markups, and their direct
 * peer is Flags — they share the `FlagAction` model and the same "Edit Action"
 * dialog. Flags route the history; links did not, so drawing a hyperlink could
 * not be undone. That is the same inconsistency Spaces had, and it is fixed the
 * same way. (A Set, by contrast, is document-LIKE with its own save lifecycle
 * and correctly stays off this stack — see the note on `set.*` in
 * `conductor/actions.ts`.)
 *
 * ⚠⚠ **A snapshot command is only correct while it is the ONLY writer of user
 * edits.** Every user-facing mutation now routes here: drawing a link
 * (`App.tsx`), hyperlinking checked search results (`SearchPanel`), and Create
 * Hyperlinks from URLs (`LinksPanel`).
 *
 * ⚠ **Document LOAD and PDF-import paths deliberately stay outside**, exactly as
 * they do for flags: `setDoc` from a save payload and `mergePdfPlaces` from the
 * file's own /Dests are not user edits, and making "opened a document" an undo
 * step would be wrong. This mirrors what `FlagsCommand` already lives with.
 */
export class LinksCommand implements Command {
  private readonly before: DocLinks;
  private after: DocLinks | null = null;

  constructor(
    private readonly docId: string,
    readonly label: string,
    private readonly apply: () => void,
    readonly detail?: string,
  ) {
    this.before = useLinksStore.getState().ofDoc(docId);
  }

  do(): void {
    if (this.after) {
      useLinksStore.getState().setDoc(this.docId, this.after);
      return;
    }
    this.apply();
    this.after = useLinksStore.getState().ofDoc(this.docId);
  }

  undo(): void {
    useLinksStore.getState().setDoc(this.docId, this.before);
  }
}
