import { PDFDict, PDFDocument, PDFName } from "pdf-lib";

/**
 * Detecting encryption, for the paths that cannot decrypt (§H7 Phase 1).
 *
 * ⚠ **pdf.js decrypts; pdf-lib does not.** The renderer can open a
 * password-protected document (see `PdfJsRenderer.load`'s `onPassword` wiring),
 * but every write path — export, batch, optimize, repair — goes through pdf-lib,
 * which refuses an encrypted file outright.
 *
 * ⚠ **`ignoreEncryption: true` is not a workaround, it is a trap.** pdf-lib
 * offers it and its error message recommends it, but it loads the document with
 * every content stream STILL ENCRYPTED. The result parses, saves, and is
 * garbage — a non-empty file of plausible size whose pages are noise. That is
 * the worst failure this codebase has (HANDOFF: a corrupt file that is
 * "non-empty, plausible size, wrong"). It is used here ONLY to read the
 * `isEncrypted` flag, never to produce output.
 */

/** True when the file has a security handler. */
export async function isEncryptedPdf(bytes: ArrayBuffer): Promise<boolean> {
  try {
    // ⚠ ignoreEncryption purely to INSPECT. Nothing is written from this doc.
    const doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
    return doc.isEncrypted;
  } catch {
    // Unreadable for some other reason — not our business here.
    return false;
  }
}

/**
 * The message a path that cannot decrypt should report.
 *
 * ⚠ Deliberately does NOT repeat pdf-lib's own advice to pass
 * `ignoreEncryption`. Following it would produce a corrupt output file, so
 * passing that suggestion through to a user is worse than saying nothing.
 *
 * ## ⛔⛔ IT USED TO NAME A REMEDY THAT DOES NOT WORK — reworded 2026-09-07
 *
 * It read *"open it in the editor and enter the password first, then re-run
 * this"*. **Entering the password does not make this succeed**, and it never
 * did: `App.tsx`'s `docRegistry.set(id, { renderer, pdfBytes, … })` keeps the
 * **ORIGINAL ENCRYPTED BUFFER**. pdf.js decrypts for RENDERING and never hands
 * back a decrypted file — measured on the R2 fixture opened with the CORRECT
 * password, `getData()` and `saveDocument()` both return the same 847 encrypted
 * bytes, and pdf-lib refuses them exactly as before.
 *
 * ⚠⚠ So the old sentence sent the user to do something that fails. Once the
 * password flow ships it gets **worse, not better**: it would name a step the
 * user has just performed and watched fail seconds earlier.
 *
 * ## What the replacement has to satisfy
 *
 * - **True in every state.** True now (the file cannot be opened at all), true
 *   after the password flow (it can be DISPLAYED but not re-saved), and true
 *   until a decrypting serialiser exists.
 * - **Names no remedy this product cannot deliver.** Removing the protection is
 *   something the user does elsewhere; it is not a capability being promised.
 * - **Promises no future capability and carries no roadmap.** A user-facing
 *   string is not the place to announce what is coming.
 * - ⚠ **Reads correctly in FOUR contexts**, which is the real constraint:
 *   `batch` (a file on disk the user never opened), `combineDocuments` (a picked
 *   file, reported per-source beside other sources' reasons), and
 *   `reduceFileSize` / `repairPdf` (a document that may be open on screen). A
 *   sentence assuming the document IS open reads wrong in batch; one assuming it
 *   is NOT reads wrong in reduce. This one assumes neither.
 *
 * ⚠ Keeps the words "password-protected" deliberately — it is what the user
 * called it when they set it, it is what `PasswordDialog` and `PdfJsRenderer`
 * already say, and `encryptedWritePaths.test.ts` matches on it.
 */
export const ENCRYPTED_SKIP_REASON =
  "password-protected — this app cannot write to an encrypted PDF. " +
  "Remove the protection in another tool, then try again.";

/**
 * Wrap an error from a pdf-lib write path so an encrypted input is reported as
 * such rather than as a corrupt file.
 *
 * ⚠ This is the `ROADMAP.md:267` failure §H7.2 names: a batch that hits an
 * encrypted PDF reported pdf-lib's internal message, including its
 * `ignoreEncryption` suggestion. A user reading that either gave up or followed
 * it and got a corrupt sheet.
 */
export function describeWriteFailure(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/is encrypted/i.test(msg)) return ENCRYPTED_SKIP_REASON;
  return msg;
}

/* ── §H11 — third-party rights management (DRM) ───────────────────────────── */

/** What kind of security handler a file carries. */
export interface SecurityHandler {
  /** The `/Encrypt` dictionary's `/Filter` name, verbatim. Null when the file
   *  is not encrypted at all. */
  filter: string | null;
  /**
   * True only for `/Standard` — the password handler §H7 knows how to open.
   *
   * ⚠ Anything else is a THIRD-PARTY rights-management system we cannot decrypt
   * and must not try to.
   */
  standard: boolean;
}

/**
 * Read the security handler's name out of `/Encrypt`.
 *
 * ⚠⚠ **This is a NAME LOOKUP, not a decryption attempt, and it has no Microsoft
 * dependency of any kind** — §H11.1 says so in as many words, because the
 * opposite is easy to assume. No SDK, no Azure, no tenant, no network call.
 * Avoiding a Microsoft dependency and shipping this detector are entirely
 * compatible, and the detector is the part that protects users.
 *
 * ⚠ Read with `ignoreEncryption` purely to INSPECT, exactly as `isEncryptedPdf`
 * does, and nothing is ever written from the document this loads.
 */
export async function securityHandlerOf(bytes: ArrayBuffer): Promise<SecurityHandler> {
  try {
    const doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
    if (!doc.isEncrypted) return { filter: null, standard: false };
    const encrypt = doc.context.lookup(doc.context.trailerInfo.Encrypt);
    // `PDFDict.get` returns a PDFName; its `toString()` carries the leading
    // slash, which is not part of the name a user should be shown.
    const raw = encrypt instanceof PDFDict ? encrypt.get(PDFName.of("Filter")) : undefined;
    const filter = raw ? String(raw).replace(/^\//, "") : null;
    // ⚠ An encrypted file whose `/Filter` cannot be read is treated as
    // NON-standard. Guessing "probably /Standard" would send it down the
    // password path and render whatever partially decrypted — the exact
    // failure §H11.1 exists to prevent.
    return { filter, standard: filter === "Standard" };
  } catch {
    return { filter: null, standard: false };
  }
}

/**
 * True when a file is protected by a rights-management system we cannot open.
 *
 * ⚠⚠ **Deliberately ANY non-`/Standard` filter, not a hard-coded vendor name.**
 * §H11.1: *"The exact `/Filter` name for Microsoft's handler must be confirmed
 * against a real protected file before the detector ships. Do not hard-code a
 * name from memory or from documentation — a detector matching the wrong string
 * silently never fires."* No such file exists here, so the spec's own fallback
 * is what ships: everything that is not `/Standard` triggers the refusal, and
 * the observed name is shown verbatim rather than interpreted.
 */
export function isRightsManaged(h: SecurityHandler): boolean {
  return h.filter !== null && !h.standard;
}

/**
 * What to tell the user about a rights-managed file — the reason AND the remedy.
 *
 * ⚠⚠ **Refusing is the FEATURE, not a limitation.** §H11.1: the failure this
 * prevents is partially parsing a rights-protected file and rendering garbage
 * that looks like a drawing. A document-control tool that mis-renders a
 * controlled document is worse than one that declines it — the person reading it
 * has no way to know which they are looking at.
 *
 * ⚠ The handler is named verbatim, because "protected by something" is not
 * actionable and the name is what tells someone which application to open it in.
 */
export function rightsManagedReason(h: SecurityHandler): string {
  return (
    `This PDF is protected by ${h.filter ?? "a third-party rights management system"}. ` +
    `Open it in an application licensed for that system to obtain a decrypted copy.`
  );
}
