import type { Command } from "./history";
import { useSpacesStore } from "../../state/spacesStore";
import { useFlagsStore } from "../../state/flagsStore";
import { useLinksStore } from "../../state/linksStore";
import type { DocSpaces } from "../spaces/spaces";
import type { DocFlags } from "../flags/flags";
import type { DocLinks } from "../links/links";

/**
 * Space commands (Feature_list.md §137, §1630-1634) — the same snapshot shape as
 * `FlagsCommand`, and for the same reason: the state is small and heavily
 * cross-referenced, so restoring the exact prior value beats modelling deltas.
 *
 * ⚠ **Spaces were the one panel-state feature with NO command at all.** Flags,
 * layers, pages and markups all route the history; Spaces were written straight
 * to the store from `SpacesPanel` and from the space tool in `App.tsx`, so
 * drawing a room could not be undone. That was survivable while only the UI
 * touched them. It stops being survivable the moment `space.create` is a
 * conductor action: §H1.8 rule 1, and "an AI turn that can't be reversed with
 * one ⌘Z is a liability" (§H1.3).
 *
 * ⚠⚠ **Adding this command WITHOUT converting the direct-store callers would
 * have been worse than leaving it alone.** A snapshot command captures `before`
 * at construction; if the panel then writes the store directly, that write has
 * no history entry, and the next ⌘Z restores `before` — silently discarding the
 * panel's edit and undoing two user actions for one keystroke. Snapshot history
 * is only correct when it is the ONLY writer. Every caller now goes through
 * here.
 *
 * §1634 makes deletion special: it also rewrites the flag and hyperlink actions
 * that pointed at the deleted Space. Those live in two other stores, so the
 * delete captures all three and restores all three — one user action, one undo.
 */
export class SpacesCommand implements Command {
  private readonly before: DocSpaces;
  private after: DocSpaces | null = null;

  constructor(
    private readonly docId: string,
    readonly label: string,
    private readonly apply: () => void,
    readonly detail?: string,
  ) {
    this.before = useSpacesStore.getState().ofDoc(docId);
  }

  do(): void {
    if (this.after) {
      useSpacesStore.getState().setDoc(this.docId, this.after);
      return;
    }
    this.apply();
    this.after = useSpacesStore.getState().ofDoc(this.docId);
  }

  undo(): void {
    useSpacesStore.getState().setDoc(this.docId, this.before);
  }
}

/**
 * Deleting a Space, plus the §1634 conversion of everything that pointed at it.
 *
 * ⚠ Three stores in one command deliberately. The conversion is not a separate
 * user action — it is a consequence of the delete — so undoing the delete must
 * put the actions back too. Two commands would let a ⌘Z restore the Space while
 * leaving every flag that jumped to it degraded to a Snapshot View.
 */
export class DeleteSpaceCommand implements Command {
  readonly label = "Delete space";
  private readonly beforeSpaces: DocSpaces;
  private readonly beforeFlags: DocFlags;
  private readonly beforeLinks: DocLinks;
  private after: { spaces: DocSpaces; flags: DocFlags; links: DocLinks } | null = null;

  constructor(
    private readonly docId: string,
    private readonly apply: () => void,
    readonly detail?: string,
  ) {
    this.beforeSpaces = useSpacesStore.getState().ofDoc(docId);
    this.beforeFlags = useFlagsStore.getState().ofDoc(docId);
    this.beforeLinks = useLinksStore.getState().ofDoc(docId);
  }

  do(): void {
    if (this.after) {
      useSpacesStore.getState().setDoc(this.docId, this.after.spaces);
      useFlagsStore.getState().setDoc(this.docId, this.after.flags);
      useLinksStore.getState().setDoc(this.docId, this.after.links);
      return;
    }
    this.apply();
    this.after = {
      spaces: useSpacesStore.getState().ofDoc(this.docId),
      flags: useFlagsStore.getState().ofDoc(this.docId),
      links: useLinksStore.getState().ofDoc(this.docId),
    };
  }

  undo(): void {
    useSpacesStore.getState().setDoc(this.docId, this.beforeSpaces);
    useFlagsStore.getState().setDoc(this.docId, this.beforeFlags);
    useLinksStore.getState().setDoc(this.docId, this.beforeLinks);
  }
}
