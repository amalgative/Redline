/**
 * Which open documents carry markup work that is not on disk.
 *
 * ⚠⚠ **Nothing tracked this, and closing a document destroyed it in silence.**
 * Measured 2026-08-28 by driving the app (`tools/canvas-drive/probe-closeguard.mjs`):
 * a document with a real markup was closed by the tab's ✕ with no prompt, no
 * dirty marker on the tab and no warning anywhere. `Document` had no dirty
 * field, and `onDidRemovePanel` tore down all six markup stores and called
 * `removeDocument` without saving. The full account is in
 * `docs/CLOSE_GUARD_DATA_LOSS.md`.
 *
 * ⚠⚠ **The comparison is against a BASELINE captured at open, not against
 * "has any markups".** A sheet marked up in Revu opens with markups already on
 * it, and treating those as unsaved work would ask about every document anybody
 * ever opened. `cadence.ts` states the cost in the same words: an offer that
 * appears every time "trains people to dismiss it — and then it is not there on
 * the one occasion it mattered".
 *
 * ⚠ **The unit is the ENVELOPE STRING** — whatever `markupsEnvelope` in
 * `App.tsx` produces, which is exactly what a save writes. Comparing the same
 * bytes the writer emits means this cannot disagree with what is on disk about
 * what "changed" means, and a new field added to the envelope is covered the
 * day it lands rather than the day somebody remembers to add it here.
 * `payloadRoundTrip.test.ts` and `autosaveWiring.test.ts` already pin that
 * producer, so it is a safe thing to key on.
 */

/**
 * ## ⚠⚠⚠ TWO BASELINES, BECAUSE "SAVED" HAD TWO MEANINGS AND ONLY ONE WAS TRACKED
 *
 * Reported by the owner, 2026-09-08: the app did not offer to save before closing, and separately that saving a PDF did not save the markups into it. **They are one thing.**
 *
 * The autosave writes the `.amed` SIDECAR every few seconds and calls
 * `noteSaved`, so `isUnsaved` goes false continuously. The quit guard flushes
 * sidecars and asks only about documents that are *stranded* — and a normal PDF
 * opened from disk has a sidecar, so it is never stranded, never asked about,
 * and closes in silence. **Meanwhile the PDF itself has none of the markups**,
 * because only an explicit Save bakes them in.
 *
 * ▶ So the app was right that nothing was lost and the user was right that
 * nothing was saved. `sidecar` is "the crash-safety net is current"; `pdf` is
 * "the document a person opens in Acrobat has this work in it". They move at
 * completely different times and the second was never written down.
 *
 * ⚠ Kept as two maps rather than one map of pairs: `forgetDoc` and the reset
 * helpers must clear both, and a shape that makes forgetting one of them
 * possible is the kind of thing this file exists to not do.
 */
type Target = "sidecar" | "pdf";
const baseline: Record<Target, Map<string, string>> = {
  sidecar: new Map<string, string>(),
  pdf: new Map<string, string>(),
};
/** Documents whose underlying `rt.pdfBytes` changed directly (forms, signatures, etc.)
 *  without a markup-envelope change, so `isPdfStale` must prompt to save. */
const pdfBytesDirty = new Set<string>();

/**
 * Mark a document's in-memory `pdfBytes` as having unpersisted changes on disk
 * (e.g. form field authoring/filling). Cleared once the PDF bytes are saved.
 */
export function notePdfBytesMutated(docId: string): void {
  pdfBytesDirty.add(docId);
}

/**
 * Record an envelope as persisted — at open, and after every successful write.
 *
 * ⚠ Call it AFTER a save resolves, never before. Recording an envelope that a
 * failed write never put on disk is the one way this guard can lie in the
 * dangerous direction: it would report saved work that is not there.
 */
export function noteSaved(docId: string, envelope: string): void {
  baseline.sidecar.set(docId, envelope);
}

/**
 * Record an envelope as baked INTO THE PDF — after `exportAnnotatedPdf`'s bytes
 * reach disk, and at open (the file on disk is, by definition, what the file on
 * disk contains).
 *
 * ⚠ Same rule as `noteSaved`, and it matters more here: this one answers "does
 * the user's own PDF have their work in it", and recording a write that did not
 * happen would make the close prompt skip the one case it exists for.
 */
export function notePdfSaved(docId: string, envelope: string): void {
  baseline.pdf.set(docId, envelope);
  pdfBytesDirty.delete(docId);
}

/** Drop a closed document. ⚠ BOTH baselines — see the note on `baseline`. */
export function forgetDoc(docId: string): void {
  baseline.sidecar.delete(docId);
  baseline.pdf.delete(docId);
  pdfBytesDirty.delete(docId);
}

/**
 * Has this document changed since it was last written?
 *
 * ⚠⚠ **An UNTRACKED document reads as unsaved, deliberately.** Every document
 * is registered in `finishOpen`, so an absent baseline means a wiring mistake —
 * and the safe direction for a wiring mistake in a data-loss guard is to ask a
 * needless question, never to skip a needed one.
 */
export function isUnsaved(docId: string, envelope: string): boolean {
  const known = baseline.sidecar.get(docId);
  return known === undefined || envelope !== known;
}

/**
 * Does the PDF ON DISK lack work that is in the scene?
 *
 * ⚠⚠ This is what the close prompt asks about, and it is NOT `isUnsaved`. A
 * document can be perfectly safe — sidecar current, nothing at risk — and still
 * have a PDF that does not contain a single markup the user drew. Answering the
 * first question when the user is asking the second is what made the app look
 * like it had silently discarded their work.
 *
 * ⚠ Untracked reads as STALE, for `isUnsaved`'s reason: an absent baseline means
 * a wiring mistake, and the safe direction is a needless question rather than a
 * skipped one. ▶ The cost of that direction is real and is why `finishOpen`
 * records BOTH baselines at open: without it every document would be reported
 * stale the moment it opened, and the prompt would appear on every close —
 * `cadence.ts`'s "trains people to dismiss it" failure, built in on day one.
 */
export function isPdfStale(docId: string, envelope: string): boolean {
  if (pdfBytesDirty.has(docId)) return true;
  const known = baseline.pdf.get(docId);
  return known === undefined || envelope !== known;
}

/** ⚠ Tests only — module state outlives a test file otherwise. */
export function resetUnsavedTracking(): void {
  baseline.sidecar.clear();
  baseline.pdf.clear();
  pdfBytesDirty.clear();
}

/** ⚠ Tests only. */
export function trackedDocCount(): number {
  return baseline.sidecar.size;
}

/** ⚠ Tests only. */
export function trackedPdfCount(): number {
  return baseline.pdf.size;
}
