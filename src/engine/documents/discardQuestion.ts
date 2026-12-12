/**
 * The sentence the close guard and the quit guard put in front of somebody who
 * is about to lose markup work — composed in ONE place, from the REASON.
 *
 * ⚠⚠ **The two guards disagreed about the same document, and the quit half was
 * the one that lied.** Driven in the release AppImage on 2026-08-28 against a
 * PDF in a read-only directory, so its sidecar could not be created and every
 * write to it threw. The tab's ✕ said:
 *
 *     "failcase.pdf" has markups that have not been saved — writing them just
 *     now failed. Closing it will discard them.
 *
 * and `WM_DELETE_WINDOW`, one gesture later on the very same document, said:
 *
 *     "failcase.pdf" has markups that have not been saved and no file to save
 *     them to. Quitting will discard them.
 *
 * ⚠⚠ **The second sentence is FALSE, and it sends the reader to the wrong
 * remedy.** The document has a file to save to; the write to it was refused.
 * "Nowhere to save" describes a `File ▸ New PDF…` document and means *Save As is
 * the only way out, and nothing is wrong with this machine*. "The write failed"
 * means *the file exists and something stopped us* — a read-only share, a full
 * disk, a lock held elsewhere — which is both fixable and about to bite every
 * other open document. Telling somebody the first when the second is true hides
 * a fault while it is still cheap to notice.
 *
 * ⚠ **The cause was a dropped field, not a wrong string.** `flushSavable`
 * returned `{ name }` and threw the reason away, so the quit guard had nothing
 * left to distinguish the cases with and hard-coded the one it knew about. The
 * close guard kept the distinction because it never went through that function.
 * ⚠⚠ **That is why this module exists rather than a second corrected literal.**
 * Two copies of a sentence are what drifted; a `writeFailed` flag that neither
 * caller can discard is what stops it drifting again.
 *
 * ⚠ **A mixed list is reachable and is not a curiosity**: one `File ▸ New PDF…`
 * document and one on a read-only volume, both dirty, one quit. Each group gets
 * its own clause, because a single sentence covering both would have to be wrong
 * about one of them.
 *
 * ⚠ English literals here, as everywhere else in `App.tsx`'s dialogs. This
 * module is deliberately NOT in `ui/common` and is in no drift gate — it names
 * this app's own two gestures, which no sibling repo shares.
 */

/** One document whose work has nowhere to go, and WHY. */
export interface StrandedDoc {
  readonly name: string;
  /**
   * `true` — it HAS a sidecar and writing to it threw just now.
   * `false` — it never had one (`amedPath: null`), so there was nothing to try.
   */
  readonly writeFailed: boolean;
}

/** Which gesture is asking — they discard different amounts and say so. */
export type DiscardGesture = "close" | "quit" | "restart";

const clause = (group: readonly StrandedDoc[], writeFailed: boolean): string =>
  `${group.map((d) => `"${d.name}"`).join(", ")} ${group.length === 1 ? "has" : "have"} ` +
  "markups that have not been saved" +
  (writeFailed ? " — writing them just now failed." : " and no file to save them to.");

/**
 * ⚠ Empty in, empty out. Both callers ask only when something is stranded; a
 * question about nothing must not compose into a dangling "Quitting will discard
 * them." with no subject. It deliberately does NOT throw — the quit caller has
 * already called `preventDefault()` by this point, and a throw there leaves a
 * window that cannot be closed, which is the trap `destroy()` already cost this
 * project a session over.
 */
export function discardQuestion(docs: readonly StrandedDoc[], gesture: DiscardGesture): string {
  if (!docs.length) return "";
  const nowhere = docs.filter((d) => !d.writeFailed);
  const failed = docs.filter((d) => d.writeFailed);
  const parts: string[] = [];
  if (nowhere.length) parts.push(clause(nowhere, false));
  if (failed.length) parts.push(clause(failed, true));
  // ⚠ "restart" is the updater's (2026-09-14): installing an update exits the app,
  // so it asks the same question the quit guard asks, in its own words.
  parts.push(
    gesture === "close"
      ? "Closing it will discard them."
      : gesture === "restart"
        ? "Restarting to update will discard them."
        : "Quitting will discard them.",
  );
  return parts.join(" ");
}
