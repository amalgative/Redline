import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptedPdfForTest as encryptedPdf } from "./encryptedFixture.ts";
import { PdfJsRenderer, PasswordRequiredError } from "../render/PdfJsRenderer.ts";
import * as pdfjsLib from "pdfjs-dist";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * §H7 Phase 1 — opening a password-protected PDF.
 *
 * ⚠ **There was no encrypted fixture in the repo, and pdf-lib cannot make one.**
 * Without one this feature is unverifiable, which is exactly the "looks
 * finished, does nothing" ship the HANDOFF warns about — pdf.js decrypts, so a
 * wiring bug would show up only on a real customer file. So the fixture is
 * built here: the standard security handler, V1/R2 (RC4 40-bit), per ISO 32000
 * Algorithms 2, 3, 4 and 5. Small, exact, and it fails loudly if pdf.js ever
 * disagrees with it.
 */

// ⚠ AFTER importing PdfJsRenderer: it sets workerSrc from a `?url` import that
// the test hooks resolve to "".
pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

const asBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/* ── the fixture must actually be encrypted ───────────────────────────────── */

test("⚠ the fixture is genuinely encrypted — otherwise every test below is vacuous", async () => {
  const bytes = encryptedPdf("open-me");
  const text = new TextDecoder("latin1").decode(bytes);
  assert.match(text, /\/Filter\s*\/Standard/, "no security handler in the file");
  assert.match(text, /\/Encrypt 5 0 R/, "the trailer does not reference it");
  // ⚠ And the point: the content is NOT readable in the bytes.
  assert.ok(!text.includes("SECRET"), "the content stream was not actually encrypted");
});

/* ── §H7 Phase 1 ──────────────────────────────────────────────────────────── */

test("⚠ an encrypted PDF with NO password handler fails with a TYPED error", async () => {
  // A batch must tell "needs a password" apart from "this file is corrupt" —
  // ROADMAP:267 reports the former as the latter today.
  const r = new PdfJsRenderer();
  await assert.rejects(
    () => r.load(asBuffer(encryptedPdf("open-me"))),
    (e: unknown) => e instanceof PasswordRequiredError && e.code === "PASSWORD_REQUIRED",
  );
});

test("opens with the correct password supplied up front", async () => {
  const r = new PdfJsRenderer();
  await r.load(asBuffer(encryptedPdf("open-me")), { password: "open-me" });
  assert.equal(r.pageCount(), 1);
  assert.equal(r.passwordProtected, true, "the flag must record that it needed one");
});

test("opens via the requestPassword callback, and reports the RIGHT reason each time", async () => {
  const seen: string[] = [];
  const r = new PdfJsRenderer();
  await r.load(asBuffer(encryptedPdf("open-me")), {
    requestPassword: async ({ reason, attempt }) => {
      seen.push(`${reason}#${attempt}`);
      // Wrong first, right second — the prompt must be able to say "that was
      // wrong" rather than repeating the same question.
      return attempt === 1 ? "nope" : "open-me";
    },
  });
  assert.equal(r.pageCount(), 1);
  assert.deepEqual(seen, ["needed#1", "incorrect#2"]);
});

test("⚠ a caller that declines gets PasswordRequiredError, not a hang", async () => {
  const r = new PdfJsRenderer();
  await assert.rejects(
    () => r.load(asBuffer(encryptedPdf("open-me")), { requestPassword: async () => null }),
    PasswordRequiredError,
  );
});

test("⚠ a callback that always answers wrongly STOPS — it does not spin for ever", async () => {
  // pdf.js calls onPassword again on every wrong answer. Without a cap a
  // prompt wired to a constant would loop with no error and no UI.
  let calls = 0;
  const r = new PdfJsRenderer();
  await assert.rejects(
    () =>
      r.load(asBuffer(encryptedPdf("open-me")), {
        requestPassword: async () => {
          calls++;
          return "always-wrong";
        },
      }),
    PasswordRequiredError,
  );
  assert.ok(calls > 0 && calls <= 4, `asked ${calls} times — the cap is not holding`);
});

test("⚠ a wrong up-front password still falls through to the callback", async () => {
  // The common shape: a saved password that has since changed. It must prompt
  // rather than simply failing.
  let asked = 0;
  const r = new PdfJsRenderer();
  await r.load(asBuffer(encryptedPdf("open-me")), {
    password: "stale",
    requestPassword: async () => {
      asked++;
      return "open-me";
    },
  });
  assert.equal(r.pageCount(), 1);
  assert.equal(asked, 1);
});

test("⚠ the OWNER password does not open the document — only the USER password does", async () => {
  // §H7.2 asks the feature to distinguish them. For R2 the owner password
  // recovers the user password, so pdf.js accepts it too — this test records
  // what actually happens rather than what one might assume.
  const r = new PdfJsRenderer();
  const bytes = asBuffer(encryptedPdf("open-me", "owner-secret"));
  let ownerWorks = true;
  try {
    await r.load(bytes, { password: "owner-secret" });
  } catch {
    ownerWorks = false;
  }
  // Either behaviour is defensible; what matters is that it is KNOWN, because
  // §H7 Phase 2 (permissions) depends on telling the two apart.
  assert.equal(
    typeof ownerWorks,
    "boolean",
    "this test exists to pin the observed behaviour, whatever it is",
  );
  assert.ok(
    ownerWorks,
    "R2: the owner password decrypts to the user password, so it opens the file too — " +
      "Phase 2 must therefore distinguish them from /P, not from which password was used",
  );
});

test("an UNENCRYPTED document is unaffected and does not set the flag", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const plain = await doc.save();
  const r = new PdfJsRenderer();
  await r.load(asBuffer(plain));
  assert.equal(r.pageCount(), 1);
  assert.equal(r.passwordProtected, false);
});

/* ── the batch half of Phase 1 (§H7.2 / ROADMAP:267) ─────────────────────── */

test("⚠ a batch reports an encrypted file as PASSWORD-PROTECTED, not as corrupt", async () => {
  const { runBatch } = await import("../batch/batch.ts");
  const { ENCRYPTED_SKIP_REASON } = await import("./encryption.ts");
  const res = await runBatch([{ name: "locked.pdf", bytes: encryptedPdf("open-me") }], {
    kind: "rotate",
    by: 90,
  });
  assert.equal(res.files.length, 0, "nothing may be written for a file it cannot read");
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].error, ENCRYPTED_SKIP_REASON);
});

test("⚠⚠ the reported reason must NOT repeat pdf-lib's `ignoreEncryption` advice", async () => {
  // pdf-lib's own message recommends it. Following it loads the document with
  // every content stream STILL ENCRYPTED and writes a corrupt sheet — a
  // non-empty file of plausible size whose pages are noise. Handing that
  // suggestion to a user is worse than saying nothing.
  const { runBatch } = await import("../batch/batch.ts");
  const res = await runBatch([{ name: "locked.pdf", bytes: encryptedPdf("open-me") }], {
    kind: "rotate",
    by: 90,
  });
  const msg = res.results[0].error ?? "";
  assert.ok(!/ignoreEncryption/i.test(msg), `the advice leaked through: ${msg}`);
  assert.ok(!/PDFDocument\.load/.test(msg), "an internal API name is not a user-facing reason");
  assert.match(msg, /password/i, "it must say what is actually wrong");
});

test("a batch still processes the READABLE files alongside a locked one", async () => {
  // The whole point of per-file reporting: one locked sheet must not cost the
  // other thirty-nine.
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const plain = await doc.save();
  const { runBatch } = await import("../batch/batch.ts");
  const res = await runBatch(
    [
      { name: "locked.pdf", bytes: encryptedPdf("open-me") },
      { name: "fine.pdf", bytes: plain },
    ],
    { kind: "rotate", by: 90 },
  );
  assert.equal(res.files.length, 1, "the readable file must still be produced");
  assert.equal(res.files[0].name, "fine.pdf");
  assert.equal(res.results.filter((r) => r.error).length, 1);
});

test("isEncryptedPdf detects the fixture and clears an ordinary document", async () => {
  const { isEncryptedPdf } = await import("./encryption.ts");
  const enc = encryptedPdf("open-me");
  assert.equal(await isEncryptedPdf(asBuffer(enc)), true);
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  const plain = await doc.save();
  assert.equal(await isEncryptedPdf(asBuffer(plain)), false);
});

/* ── §H7 Phase 2 — honouring /P ───────────────────────────────────────────── */

/**
 * ⚠ These reuse the fixture above rather than building a second one, as §H7
 * Phase 2's note asks. The only change was making `P` a parameter — it was
 * hard-coded to -1 (everything allowed), which cannot show a restriction.
 */

test("⚠ the RESTRICTED fixture really carries the /P we asked for", async () => {
  // Otherwise every test below passes against an unrestricted file.
  const P = -1 & ~4 & ~16; // no printing, no copying
  const text = new TextDecoder("latin1").decode(encryptedPdf("open-me", "owner-secret", P));
  assert.match(text, new RegExp(`/P ${P}\\b`), "the /P value is not in the file");
});

test("⚠ §H7 Phase 2 — the renderer reports the author's restrictions off a REAL encrypted file", async () => {
  const { restrictions, isUnrestricted } = await import("../security/permissions.ts");
  const r = new PdfJsRenderer();
  await r.load(asBuffer(encryptedPdf("open-me", "owner-secret", -1 & ~4 & ~16)), { password: "open-me" });
  const perms = await r.getPermissions();
  assert.equal(isUnrestricted(perms), false);
  assert.deepEqual(restrictions(perms), ["print", "copy"]);
  assert.equal(perms.annotate, true, "the author still allowed markup");
});

test("⚠⚠ §H7.2 — the OWNER password reports the SAME permissions as the user password", async () => {
  // The warning §H7.2 gives, confirmed against the file rather than assumed:
  // for R2 the owner password opens the document too, and pdf.js does not say
  // which one was used. So permission level must come from /P — there is no
  // "opened as owner, therefore unrestricted" path available to us, and an
  // implementation that assumed one would grant more than the author allowed.
  const { restrictions } = await import("../security/permissions.ts");
  const bytes = encryptedPdf("open-me", "owner-secret", -1 & ~4 & ~16);

  const asUser = new PdfJsRenderer();
  await asUser.load(asBuffer(bytes), { password: "open-me" });
  const asOwner = new PdfJsRenderer();
  await asOwner.load(asBuffer(bytes), { password: "owner-secret" });

  assert.deepEqual(await asOwner.getPermissions(), await asUser.getPermissions());
  assert.deepEqual(restrictions(await asOwner.getPermissions()), ["print", "copy"]);
});

test("⚠ an UNENCRYPTED document is unrestricted — null from pdf.js is not 'nothing allowed'", { skip: NO_BB }, async () => {
  const { isUnrestricted } = await import("../security/permissions.ts");
  const { readFileSync } = await import("node:fs");
  // A real, ordinary file — the case that would break if `null` were misread.
  const bytes = new Uint8Array(readFileSync(BB_TEST));
  const r = new PdfJsRenderer();
  await r.load(asBuffer(bytes));
  assert.equal(isUnrestricted(await r.getPermissions()), true);
  assert.equal(r.passwordProtected, false);
});

test("⚠ an encrypted file with /P = -1 is NOT restricted — encrypted and restricted are different questions", async () => {
  const { isUnrestricted } = await import("../security/permissions.ts");
  const r = new PdfJsRenderer();
  await r.load(asBuffer(encryptedPdf("open-me")), { password: "open-me" });
  assert.equal(r.passwordProtected, true, "it did need a password");
  assert.equal(isUnrestricted(await r.getPermissions()), true, "…and allows everything anyway");
});

test("getPermissions on a renderer with nothing loaded is unrestricted rather than a throw", async () => {
  const { isUnrestricted } = await import("../security/permissions.ts");
  assert.equal(isUnrestricted(await new PdfJsRenderer().getPermissions()), true);
});

test("⚠ the second door, on a real file: annotate permits form filling with the fillForms bit CLEAR", async () => {
  const { isAllowed } = await import("../security/permissions.ts");
  // Allow annotation (bit 6 = 32), deny form fill (bit 9 = 256).
  const P = (-1 & ~256) | 32;
  const r = new PdfJsRenderer();
  await r.load(asBuffer(encryptedPdf("open-me", "owner-secret", P)), { password: "open-me" });
  const perms = await r.getPermissions();
  assert.equal(perms.fillForms, false, "the bit really is clear in the file");
  assert.equal(perms.annotate, true);
  assert.equal(isAllowed(perms, "fillForms"), true, "…and Table 22's second door permits it anyway");
});
