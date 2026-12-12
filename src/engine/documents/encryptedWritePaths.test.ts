import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { encryptedPdfForTest } from "./encryptedFixture.ts";
import { ENCRYPTED_SKIP_REASON, isEncryptedPdf } from "./encryption.ts";
import { combineDocuments } from "./combine.ts";
import { reduceFileSize, repairPdf } from "./optimize.ts";

/**
 * **The write paths refuse an encrypted document instead of corrupting it.**
 *
 * ## ⚠⚠⚠ THIS IS A MEASURED DEFECT INVERTED, NOT A DESCRIBED ONE
 *
 * Every assertion below is the exact scenario that was RUN on 2026-09-07 and
 * came back wrong. `ignoreEncryption: true` does not decrypt — it parses the
 * structure with every content stream still CIPHERTEXT — and two shipped,
 * UI-reachable paths passed it and then SAVED.
 *
 *   `combineDocuments`, one encrypted source:
 *       sources: [{ name: "enc.pdf", pages: 1, skipped: [] }]
 *       notes:   []      bytes: 710      output re-opened cleanly, 1 page
 *     Nothing skipped, no notes, a VALID unencrypted PDF whose page is noise.
 *
 *   `repairPdf`, the same file:
 *       before 847 -> after 866
 *       notes: ["1 page read.", "Cross-reference table rebuilt …"]
 *     and the output could not be re-opened at all.
 *
 * ⚠⚠ **THE ORACLE IS NOT "AN ERROR IS THROWN".** A test that only asserts a
 * throw passes against a path that throws for any reason at all, and would have
 * passed on the day the defect shipped if the file had merely been malformed.
 * Each test below asserts **the corrupt artefact is not produced** — no page, no
 * bytes — and that the refusal NAMES what happened.
 *
 * ⚠ `isEncryptedPdf` had no product caller before this. It was written for this
 * check, unit-tested, and reachable only from its own tests — `door-census.mjs`
 * carried it as an orphan. **A green suite reported it healthy, because a test
 * is a caller.** These are its first callers in anger.
 */

const PASSWORD = "open-me";

/** The encrypted fixture, as the `ArrayBuffer` these APIs take. */
function encrypted(): ArrayBuffer {
  const u8 = encryptedPdfForTest(PASSWORD);
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

/** An ordinary one-page document, for the controls. */
async function plain(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]).drawText("hello");
  const u8 = await doc.save();
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

/* ── the fixture itself, or every test below is vacuous ───────────────────── */

test("⚠ the fixture really is encrypted — otherwise every refusal below is trivial", async () => {
  const bytes = encrypted();
  assert.equal(await isEncryptedPdf(bytes), true, "the fixture is not encrypted");
  const text = new TextDecoder("latin1").decode(bytes);
  assert.match(text, /\/Filter\s*\/Standard/, "no security handler in the fixture");
});

test("⚠ the CONTROL document is not encrypted — else the guard would look right for the wrong reason", async () => {
  assert.equal(await isEncryptedPdf(await plain()), false);
});

/* ── combine ──────────────────────────────────────────────────────────────── */

test("⚠⚠⚠ an ONLY encrypted source produces NO document, and the refusal NAMES the file", async () => {
  /**
   * The measured defect returned `pages: 1, skipped: [], notes: []` and a
   * 710-byte PDF. Now there is no document at all — and the error carries the
   * reason.
   *
   * ⚠⚠ **The throw is not the assertion.** `combineDocuments` already threw when
   * no source produced a page, so asserting a throw alone would have PASSED
   * against the pre-fix code the moment the encrypted source produced nothing —
   * it is the shape of the message that distinguishes a refusal from a shrug.
   * ⚠ And it caught a real gap: the bare sentence discarded every per-source
   * reason, so combining one password-protected file said nothing about a
   * password. `combine.ts` now folds the reports into it.
   */
  await assert.rejects(
    () => combineDocuments([{ name: "enc.pdf", bytes: new Uint8Array(encrypted()) }]),
    (e: Error) => {
      assert.match(e.message, /enc\.pdf/, `the refusal does not name the file: ${e.message}`);
      assert.match(e.message, /password-protected/, `no reason given: ${e.message}`);
      assert.doesNotMatch(e.message, /ignoreEncryption/i);
      return true;
    },
  );
});

test("⚠⚠ the CONTROL: an ordinary source still combines — the guard refuses encryption, not everything", async () => {
  /**
   * ⚠ Without this, a guard that refused EVERY source would pass the test above
   * and the feature would be dead. This is the mutation the previous test cannot
   * distinguish from success.
   */
  const r = await combineDocuments([{ name: "plain.pdf", bytes: new Uint8Array(await plain()) }]);
  assert.equal(r.pages, 1);
  assert.deepEqual(r.sources[0]!.skipped, []);
  assert.ok(r.bytes.byteLength > 0);
});

test("⚠ a mixed combine keeps the readable file and names only the refused one", async () => {
  const r = await combineDocuments([
    { name: "plain.pdf", bytes: new Uint8Array(await plain()) },
    { name: "enc.pdf", bytes: new Uint8Array(encrypted()) },
  ]);
  assert.equal(r.pages, 1, "the readable source should still contribute its page");
  assert.deepEqual(r.sources.map((s) => s.pages), [1, 0]);
  assert.deepEqual(r.sources[1]!.skipped, [ENCRYPTED_SKIP_REASON]);
});

/* ── optimize: reduce ─────────────────────────────────────────────────────── */

test("⚠⚠ Reduce File Size refuses an encrypted document, and does not repeat pdf-lib's advice", async () => {
  await assert.rejects(
    () => reduceFileSize(encrypted()),
    (e: Error) => {
      assert.equal(e.message, ENCRYPTED_SKIP_REASON, `wrong message: ${e.message}`);
      /**
       * ⚠⚠ pdf-lib's own error recommends `ignoreEncryption`, and following that
       * advice is what produces the corrupt files this guard exists to prevent.
       * `encryption.ts` refuses to pass it on; so must this path, which renders
       * `e.message` straight into the dialog.
       */
      assert.doesNotMatch(e.message, /ignoreEncryption/i, "pdf-lib's advice leaked to the user");
      return true;
    },
  );
});

test("⚠ the CONTROL: Reduce File Size still works on an ordinary document", async () => {
  const r = await reduceFileSize(await plain());
  assert.ok(r.bytes.byteLength > 0);
  assert.ok(r.before > 0);
});

/* ── optimize: repair ─────────────────────────────────────────────────────── */

test("⚠⚠⚠ Repair refuses an encrypted document rather than reporting a repair it did not do", async () => {
  /**
   * The measured defect: it returned `notes: ["1 page read.", "Cross-reference
   * table rebuilt and the file written as a single revision."]` over a file it
   * had not decrypted, and the 866 bytes it produced could not be re-opened.
   * **A feature called Repair claiming to have rebuilt the xref.**
   */
  await assert.rejects(
    () => repairPdf(encrypted()),
    (e: Error) => {
      assert.equal(e.message, ENCRYPTED_SKIP_REASON, `wrong message: ${e.message}`);
      assert.doesNotMatch(e.message, /ignoreEncryption/i);
      return true;
    },
  );
});

test("⚠ the CONTROL: Repair still rebuilds an ordinary document", async () => {
  const r = await repairPdf(await plain());
  assert.ok(r.bytes.byteLength > 0);
  assert.ok(r.notes.some((n) => /page/.test(n)), `no page note: ${JSON.stringify(r.notes)}`);
});
