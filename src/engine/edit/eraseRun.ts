import { docRegistry, replaceDocumentBytes } from "../documents/registry";
import { useEraseStore } from "../../state/eraseStore";
import { describeErase, eraseContent, isErasable, type EraseRegion } from "./eraseContent";

/**
 * Erase Content as an operation on an OPEN document — the half `eraseContent.ts`
 * deliberately does not know about.
 *
 * ⚠ Split for `flattenRun.ts`'s reason: the pure half is testable in
 * `node --test` with no stores and no runtime, and the sequencing that has to
 * happen in a particular order — measure, swap the bytes, keep the old ones —
 * lives in one place so a second caller cannot get it half right. A run that
 * forgot to keep the previous bytes would look identical until somebody tried
 * to undo.
 */

export interface EraseOutcome {
  /** The sentence to show. Never empty — "nothing was under it" is an answer. */
  message: string;
  /** False when nothing was taken, so the caller can skip offering an undo. */
  changed: boolean;
}

/**
 * Clear the content under `regions` and replace the document's bytes.
 *
 * ⚠⚠ **The previous bytes are kept BEFORE the swap and only when something
 * actually changed.** Storing a recovery for an erase that took nothing would
 * arm "Undo Erase Content" over a no-op — and, worse, would replace a REAL
 * recovery from an earlier erase with bytes identical to the current ones,
 * quietly throwing away the only way back.
 */
export async function eraseRegions(docId: string, regions: readonly EraseRegion[]): Promise<EraseOutcome> {
  const rt = docRegistry.get(docId);
  if (!rt) throw new Error(`Document ${docId} has no runtime — it is not open.`);
  const usable = regions.filter(isErasable);
  if (usable.length === 0) {
    // ⚠ Not an error and not a swap: a drag of two points is a click.
    return { message: "That region is too small to erase.", changed: false };
  }

  const before = rt.pdfBytes;
  const result = await eraseContent(new Uint8Array(before.slice(0)), usable);
  const message = describeErase(result);
  const changed = result.pagesApplied > 0 && !/^Nothing was under/.test(message);
  if (!changed) return { message, changed: false };

  useEraseStore.getState().setDoc(docId, { bytes: before.slice(0), what: message });
  // ⚠ EXACTLY the result's bytes — `.buffer.slice(0)` would be the whole backing buffer,
  // which is only the same thing while the writer happens to own one of exactly this size.
  const out = result.bytes;
  await replaceDocumentBytes(docId, out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
  return { message, changed: true };
}

/**
 * Put back exactly what the last erase on this document took.
 *
 * Returns what was restored, or `null` when there is nothing to restore — a
 * legitimate answer ("this document has not been erased on"), not a failure.
 */
export async function undoErase(docId: string): Promise<string | null> {
  const rec = useEraseStore.getState().ofDoc(docId);
  if (!rec) return null;
  await replaceDocumentBytes(docId, rec.bytes.slice(0));
  // ⚠ Cleared after the swap, not before: a failed restore must leave the
  // recovery in place so the user can try again rather than losing it to a
  // write that did not happen.
  useEraseStore.getState().clearDoc(docId);
  return rec.what;
}
