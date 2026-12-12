import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { markupsAttachmentContent } from "./markupsAttachment.ts";
import { readEmbeddedFiles } from "./nameTree.ts";
import { MARKUPS_ATTACHMENT } from "../export/exportPdf.ts";

/**
 * **A markup record we could not READ is not a document with no markups.**
 *
 * ## ⚠⚠⚠ THE DEFECT
 *
 * `readEmbeddedFiles` returns `null` for an ENCRYPTED document and says so in
 * its own doc comment: *"Callers must treat null as 'cannot tell', never as
 * 'there are none'."* Its one product caller wrote
 * `readEmbeddedFiles(…).catch(() => null)` — **manufacturing that exact null out
 * of a parse failure**, on the line below a comment claiming the pdf.js fallback
 * was *"the ENCRYPTED-document path only"*.
 *
 * ## ⚠⚠ AND THE AUDIT'S DESCRIPTION OF THE DAMAGE IS WRONG — MEASURED
 *
 * `docs/CATCH_SITE_AUDIT.md` says the tail is *"the next Save regenerates the
 * attachment from an EMPTY scene"*. The last test in this file measures that and
 * it does not happen: every input that makes the read throw makes `exportPdf`'s
 * own `PDFDocument.load` throw with the identical message, so the save FAILS
 * rather than writing an empty record.
 *
 * ▶ What was real is a **deferred, unexplained failure**: the sheet opened
 * showing zero markups with no message, and the first thing that said anything
 * was a save an hour later, on a file that could never have been written.
 */

const content = new TextEncoder().encode('{"markups":[]}');
const files = (m: Record<string, Uint8Array>) => async () => new Map(Object.entries(m));
const noAttachments = async () => ({});

test("⚠⚠⚠ THE DEFECT: a REJECTED read is RETHROWN, never routed to the pdf.js fallback", async () => {
  let fallbackRan = false;
  await assert.rejects(
    () =>
      markupsAttachmentContent(
        new Uint8Array([1]),
        async () => {
          throw new Error("Failed to parse PDF document: No PDF header");
        },
        async () => {
          fallbackRan = true;
          return {};
        },
      ),
    /No PDF header/,
  );
  assert.equal(
    fallbackRan,
    false,
    "a parse failure took the ENCRYPTED document's route — which on pdf.js 6 finds nothing and " +
      "reports it as a document with no markups",
  );
});

test("⚠⚠ THE CONTROL: an ENCRYPTED document (a null return) STILL falls through to pdf.js", async () => {
  /**
   * ⚠ the owner's ruling of 2026-09-07: a protected document opens, edits and saves
   * unencrypted, with the user warned once. If the fix caught the null as well
   * as the throw, that whole path would start refusing — a worse bug than the
   * one being fixed, wearing the shape of a fix.
   */
  const got = await markupsAttachmentContent(
    new Uint8Array([1]),
    async () => null,
    async () => ({ [MARKUPS_ATTACHMENT]: { content } }),
  );
  assert.deepEqual(got, content);
});

test("⚠ pdf-lib WINS when it can read: the pdf.js fallback is not consulted", async () => {
  let fallbackRan = false;
  const got = await markupsAttachmentContent(new Uint8Array([1]), files({ [MARKUPS_ATTACHMENT]: content }), async () => {
    fallbackRan = true;
    return {};
  });
  assert.deepEqual(got, content);
  assert.equal(fallbackRan, false);
});

test("⚠ a document pdf-lib READ that simply has no record answers `undefined`, not a throw", async () => {
  // The ordinary case: a clean PDF nobody has marked up. It must stay cheap and
  // silent, or every unmarked file would raise the new banner.
  let fallbackRan = false;
  const got = await markupsAttachmentContent(new Uint8Array([1]), files({ "other.txt": content }), async () => {
    fallbackRan = true;
    return {};
  });
  assert.equal(got, undefined);
  assert.equal(fallbackRan, false, "pdf-lib answered; there is nothing for pdf.js to add");
});

test("⚠ the fallback matches on the /F filename as well as the tree key", async () => {
  const got = await markupsAttachmentContent(null, async () => null, async () => ({
    "some-tree-key": { filename: MARKUPS_ATTACHMENT, content },
  }));
  assert.deepEqual(got, content);
});

test("no raw bytes and no attachments — undefined, and nothing throws", async () => {
  assert.equal(await markupsAttachmentContent(null, async () => null, noAttachments), undefined);
  assert.equal(await markupsAttachmentContent(null, async () => null, async () => null), undefined);
});

/* ─────────────────────────────────────────────────────────────────────────
 * ⚠⚠ THE MEASUREMENT that corrects the audit — and the pin that would tell
 * the next reader if it stopped being true
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠⚠ whenever the record read THROWS, the export path's own load throws too", async () => {
  /**
   * ⚠ This is the whole basis for "it opens anyway" rather than "it declines the
   * open". If pdf-lib ever grows a recovery path that lets `PDFDocument.load`
   * succeed where `readEmbeddedFiles` fails, this test fails — and the audit's
   * *"the next Save regenerates the attachment from an EMPTY scene"* becomes
   * live, with a document that opens blank and a save that succeeds.
   *
   * ⚠ `readEmbeddedFiles` loads with `ignoreEncryption: true`, which makes it
   * MORE tolerant than the export path, never less. The cases below are checked
   * rather than argued from that.
   */
  const doc = await PDFDocument.create();
  doc.addPage();
  await doc.attach(new Uint8Array([1, 2, 3]), MARKUPS_ATTACHMENT);
  const good = await doc.save();

  const throws = async (fn: () => Promise<unknown>): Promise<string | null> => {
    try {
      await fn();
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  };

  // ⚠ THE CONTROL FIRST: a valid file must reach the attachment, or every row
  // below is "two things that both failed" and measures nothing.
  assert.equal(await throws(() => readEmbeddedFiles(good)), null);
  assert.ok((await readEmbeddedFiles(good))!.has(MARKUPS_ATTACHMENT));

  // ⚠ AND A SECOND CONTROL: damage pdf-lib RECOVERS from. Without it the
  // comparison could be satisfied by a reader that throws on everything.
  const blanked = new Uint8Array(good);
  const at = new TextDecoder("latin1").decode(good).lastIndexOf("startxref");
  assert.ok(at > 0);
  for (let i = at; i < Math.min(at + 20, blanked.length); i++) blanked[i] = 0x20;
  assert.equal(await throws(() => readEmbeddedFiles(blanked)), null, "startxref blanked: expected recovery");
  assert.equal(await throws(() => PDFDocument.load(blanked)), null);

  for (const [label, bytes] of [
    ["pure garbage", new TextEncoder().encode("not a pdf at all")],
    ["truncated after the header", good.slice(0, 200)],
    ["header removed", good.slice(9)],
  ] as const) {
    const read = await throws(() => readEmbeddedFiles(bytes));
    const save = await throws(() => PDFDocument.load(bytes));
    assert.ok(read, `${label}: readEmbeddedFiles did NOT throw — the case is no longer a case`);
    assert.ok(
      save,
      `${label}: the record could not be read but the EXPORT path loads it. The save would now ` +
        `succeed and write an empty markup record over the user's own — the audit's tail is live.`,
    );
    assert.equal(read, save, `${label}: the two readers disagree about why`);
  }
});
