import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import { PdfJsRenderer } from "./PdfJsRenderer.ts";
import { workerSrcForTest } from "./workerSrcForTest.ts";
import { encryptPdfBytes } from "../security/encryptPdf.ts";
import { ALL_ALLOWED, restrictions } from "../security/permissions.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * `encrypted` and `passwordProtected` are DIFFERENT QUESTIONS.
 *
 * ## ⚠⚠⚠ THE HOLE THIS CLOSES, MEASURED BEFORE THE PROPERTY EXISTED
 *
 * `passwordProtected` is assigned in exactly one place — inside pdf.js's
 * `onPassword` callback — and pdf.js fires that ONLY when a password is
 * required. A **permissions-only** file (owner password set, user password
 * EMPTY) is genuinely encrypted, carries an enforceable `/P`, and opens with no
 * prompt. So `onPassword` never runs and `passwordProtected` stays **false** on
 * an encrypted document.
 *
 * ▶ That is not an edge case: it is the shape `engine/security/encryptPdf.ts`
 * calls the common real-world case, and the one "restrict printing without an
 * open password" produces.
 *
 * ⚠⚠ A strip-on-edit warning keyed to `passwordProtected` would therefore have
 * stayed SILENT for most protected files — while the flag's own docstring says
 * *"Anything that saves or exports it writes an UNENCRYPTED file, and §H7.2
 * requires that never happen silently."* **The flag is correct about what it
 * measures and measures the wrong thing for that rule.**
 *
 * ⚠ A warning that cannot fire is worse than no warning: an absent one leaves
 * the gap visible, a silent one makes the rule look covered.
 */

const ab = (u: Uint8Array): ArrayBuffer =>
  u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

async function plainPdf(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([200, 200]);
  return ab(await d.save());
}

test("⚠⚠⚠ a PERMISSIONS-ONLY file is `encrypted` and NOT `passwordProtected` — both, in one test", async () => {
  /**
   * ⚠⚠ **Both assertions together, deliberately.** Either alone permits exactly
   * the confusion that produced this property:
   *  · `encrypted === true` alone would pass if the two flags were the same;
   *  · `passwordProtected === false` alone would pass on an UNencrypted file.
   * Only the pair pins that they disagree, which is the whole point.
   */
  const bytes = await encryptPdfBytes(await plainPdf(), {
    ownerPassword: "owner-secret",
    userPassword: "",
    permissions: { ...ALL_ALLOWED, print: false },
  });

  const r = new PdfJsRenderer();
  await r.load(ab(bytes));

  assert.equal(r.encrypted, true, "a permissions-only file IS encrypted");
  assert.equal(r.passwordProtected, false, "…and pdf.js never asked for a password");

  // …and it is not merely flagged: the restriction is real and readable.
  assert.deepEqual(restrictions(await r.getPermissions()), ["print"]);

  /**
   * ⚠⚠ **AN EXPIRING NOTE — salvaged from sub-1's withdrawn sibling flag.**
   *
   * `encrypted` exists BECAUSE `passwordProtected` disagrees with reality here.
   * If a future pdf.js starts setting `passwordProtected` on a no-prompt
   * encrypted file, that reason evaporates — and the long comment on the
   * property explaining why there are two would become silently wrong.
   *
   * ▶ This repo has spent a day finding comments that were TRUE WHEN WRITTEN:
   * the redaction caveat wrong three times, `encryption.ts`'s "no worse than
   * before" true until something could write encryption, a start-here figure
   * stale three times under a warning about staleness. **An assertion that
   * expires loudly is the only form of a note that cannot rot.**
   */
  assert.equal(
    r.passwordProtected,
    false,
    "pdf.js no longer disagrees — re-read whether the `encrypted` property is still needed",
  );
});

test("⚠ WITH an open password both are true — the flags agree here, which is why one looked sufficient", async () => {
  const bytes = await encryptPdfBytes(await plainPdf(), {
    ownerPassword: "owner",
    userPassword: "open-me",
    permissions: ALL_ALLOWED,
  });
  const r = new PdfJsRenderer();
  await r.load(ab(bytes), { password: "open-me" } as never);

  assert.equal(r.encrypted, true);
  assert.equal(r.passwordProtected, true, "a prompt WAS needed here");
});

test("⚠⚠ THE CONTROL: a plain document is NEITHER — so `encrypted` is not just always true", async () => {
  /**
   * ⚠ Without this, `encrypted = true` unconditionally passes both tests above
   * and every strip warning fires on every document — which would present as
   * "it says my file is protected when it is not", a worse bug than the silence
   * it replaced.
   */
  const r = new PdfJsRenderer();
  await r.load(await plainPdf());
  assert.equal(r.encrypted, false);
  assert.equal(r.passwordProtected, false);
});

test("⚠ `encrypted` RESETS between loads — a stale true would warn about the wrong document", async () => {
  /**
   * The renderer is reused across documents. If `encrypted` were set on an
   * encrypted file and never cleared, opening a plain one afterwards would keep
   * warning — and the user would learn to ignore the warning, which is how a
   * real one stops being read.
   */
  const enc = await encryptPdfBytes(await plainPdf(), { ownerPassword: "o", userPassword: "" });
  const r = new PdfJsRenderer();
  await r.load(ab(enc));
  assert.equal(r.encrypted, true, "precondition: the first load set it");
  await r.load(await plainPdf());
  assert.equal(r.encrypted, false, "it did not reset on the second load");
});
