import { MARKUPS_ATTACHMENT } from "../export/pdf/payloadData";

/** pdf.js's attachment shape, as `PDFDocumentProxy.getAttachments` returns it. */
export type PdfJsAttachments = Record<string, { filename?: string; content?: Uint8Array } | undefined> | null;

/**
 * Find our embedded markup record's bytes, choosing between two readers that
 * disagree about what they can see.
 *
 * ## ⚠⚠⚠ ONE `null` WITH TWO MEANINGS, AND A `.catch` THAT MANUFACTURED THE
 * WRONG ONE
 *
 * `readEmbeddedFiles` returns `null` for an ENCRYPTED document — pdf-lib cannot
 * decrypt, and its own doc comment says *"Callers must treat null as 'cannot
 * tell', never as 'there are none'."* `PdfJsRenderer.getEmbeddedMarkups` called
 * it as `readEmbeddedFiles(…).catch(() => null)`, **so a PARSE FAILURE became
 * that same null** and took the encrypted document's route. The comment above
 * the call said the pdf.js fallback was *"the ENCRYPTED-document path only"*,
 * which the catch had already made false.
 *
 * ▶ A rejection is RETHROWN here. The two states stay two states.
 *
 * ## ⚠⚠ WHAT THIS IS NOT, MEASURED 2026-09-08
 *
 * `docs/CATCH_SITE_AUDIT.md` files this site as *"the next Save regenerates the
 * attachment from an EMPTY scene"*. **That tail is blocked, and the measurement
 * is in `markupsAttachment.test.ts`:** every byte sequence that makes
 * `readEmbeddedFiles` throw makes `exportPdf`'s own `PDFDocument.load` throw
 * with the *identical* message, so the save fails rather than writing an empty
 * record. Truncated, header-stripped and garbage inputs were all checked, and a
 * blanked `startxref` — which pdf-lib recovers from — was checked as the
 * control.
 *
 * ⚠ **The real cost is a deferred, unexplained failure.** The document opened
 * showing ZERO markups with no message, the user worked, and the first thing
 * that said anything was the save — an hour later, on a file that could never
 * have been written. That is what the rethrow ends.
 *
 * ⚠ The ENCRYPTED case is unchanged and is deliberate: the owner's ruling of
 * 2026-09-07 (`state/stripWarnStore.ts`) is that a protected document opens,
 * edits, and saves UNENCRYPTED, with the user warned once that what is already
 * inside cannot be recovered. That path still falls through to pdf.js.
 * ⚠⚠ And on pdf.js 6 that fallback finds NOTHING — `getAttachments()` returns
 * `{}` for every document (`documents/nameTree.ts`). It is kept because on 4.x
 * it is what it always did, and because returning ciphertext that parses as
 * *something* would be worse than returning none.
 */
export async function markupsAttachmentContent(
  raw: Uint8Array | null,
  readFiles: (bytes: Uint8Array) => Promise<Map<string, Uint8Array> | null>,
  attachments: () => Promise<PdfJsAttachments>,
): Promise<Uint8Array | undefined> {
  // ⚠ NOT wrapped: a rejection from `readFiles` is the caller's to hear.
  const files = raw ? await readFiles(raw) : null;
  if (files) return files.get(MARKUPS_ATTACHMENT);
  for (const [key, entry] of Object.entries((await attachments()) ?? {})) {
    if ((entry?.filename === MARKUPS_ATTACHMENT || key === MARKUPS_ATTACHMENT) && entry?.content) {
      return entry.content;
    }
  }
  return undefined;
}
