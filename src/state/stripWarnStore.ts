import { confirmAction } from "./confirmStore";

/**
 * "Editing this protected document will strip its protection" — asked once.
 *
 * ## ⚠⚠⚠ WHAT THIS WARNS ABOUT, AND WHY THE SECOND SENTENCE MATTERS MOST
 *
 * The owner's ruling, 2026-09-07: a protected document CAN be opened and edited, and
 * the next save produces an **unencrypted** file. The user is told before they
 * commit to it.
 *
 * ⚠⚠ **Stripping cannot RECOVER anything.** Once a file is encrypted we cannot
 * read its markup record at all — pdf-lib cannot decrypt, and pdf.js 6 cannot
 * enumerate a name tree, so `getEmbeddedMarkups` returns null on our own
 * encrypted export. A user who opens a protected file, adds one markup and saves
 * gets a file containing **only the new markup**; the originals are inside it,
 * encrypted, unreadable by us.
 *
 * ▶ So this is a rule about WRITING, not a recovery path, and the wording must
 * not let it read as one. Two sentences, both true, neither implying rescue.
 *
 * ⚠ Nothing the user already has is lost: Protect writes a NEW file and leaves
 * the original open with its markups intact. The protected file is a
 * DELIVERABLE — like a plot or a flattened export — and one that cannot be
 * re-edited is close to what "protect" means.
 *
 * ## ⚠⚠ ONCE PER DOCUMENT, NOT PER MARKUP
 *
 * A drafter marking up a protected sheet will add fifty. A prompt on each is a
 * feature nobody keeps — they would answer it reflexively within a minute, which
 * is how a real warning stops being read.
 *
 * ## Why the logic is HERE and not in `Viewport.tsx`
 *
 * The same reason `confirmStore` and `aiApprovalStore` give: this repo has no
 * jsdom and no React testing library, so anything inside a component can only be
 * checked by scanning its source. The decision — has this document been asked,
 * does it need asking — is testable here.
 */

/** The sentence, verbatim. ⚠ The second half is what stops this reading as rescue. */
export const STRIP_WARNING =
  "Saving will remove this document's protection. " +
  "Markups already inside it cannot be recovered.";

/**
 * Documents already asked about, by id.
 *
 * ⚠ Module-level rather than a store field: it is not rendered, nothing
 * subscribes to it, and a zustand store would invite a component to read it and
 * re-render on a value that is pure bookkeeping.
 */
const asked = new Set<string>();

/**
 * Does this document still owe the user the warning?
 *
 * ⚠⚠ **SYNCHRONOUS on purpose.** The commit path in `Viewport.tsx` is a
 * synchronous contract (`commitMarkup: (m: Markup) => void`), and every tool
 * depends on it. This lets the caller keep the normal path exactly as it was and
 * defer ONLY in the case that needs asking — which is once, per protected
 * document.
 */
export function needsStripWarning(docId: string | null, encrypted: boolean): boolean {
  if (!docId || !encrypted) return false;
  return !asked.has(docId);
}

/**
 * Ask, and remember the answer was sought.
 *
 * ⚠⚠ **Marked as asked BEFORE awaiting**, not after. Two markups committed in
 * the same tick — a composite stamp, a fast double-click — would otherwise each
 * see `asked` empty and raise a second dialog behind the first.
 *
 * ⚠ Refusing does NOT re-arm the warning. Someone who says no and then draws
 * again has already been told; asking a second time would be the per-markup
 * prompt this exists to avoid, and `confirmStore` resolves an unanswered request
 * FALSE, so a dropped dialog refuses rather than proceeding.
 */
export async function askStripWarning(docId: string): Promise<boolean> {
  asked.add(docId);
  return confirmAction({ message: STRIP_WARNING, confirmLabel: "Edit anyway" });
}

/**
 * Forget a document — it was closed, or replaced.
 *
 * ⚠ Without this the set grows for the life of the session and, worse, reopening
 * the same document id would skip a warning the user has not seen in this
 * instance of it.
 */
export function forgetStripWarning(docId: string): void {
  asked.delete(docId);
}

/** ⚠ Tests only — the set is module state and would otherwise leak between them. */
export function resetStripWarningsForTest(): void {
  asked.clear();
}
