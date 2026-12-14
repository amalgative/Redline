import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readSignatures, parsePdfDate, verdict } from "./signatures.ts";
import { fixtureAbsent, BB_TEST, FHES, wrongFixture } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);
const NO_FHES = fixtureAbsent(FHES);

/**
 * §H6 Phase 1 — reading signatures, on a REAL signed drawing set.
 *
 * ⚠ `FHES_Bid_Set_Drawings.pdf` is genuinely signed: **twelve** Adobe
 * signatures by one signer, applied ~15 MB into what is now a 59 MB file. It is
 * the fixture §0.4 asks for, and it is worth more than a synthetic one because
 * every one of its signatures is in the state that matters — the document was
 * changed after they were applied.
 *
 * ⚠⚠ **The load-bearing guard in this file is that nothing EVER returns
 * `valid`.** §H6.4: *"Claiming a good signature is bad is the worst error this
 * subsystem can make"* — and the mirror is just as bad. Nothing here does
 * cryptography, so a `valid` verdict would be a lie the UI would repeat.
 */

const load = (p: string): ArrayBuffer => {
  const b = new Uint8Array(readFileSync(p));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

test("⚠ a REAL signed set: 12 signatures, signer, time and page all read", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const sigs = await readSignatures(load(FHES));
  assert.equal(sigs.length, 12, "the FHES set carries twelve signature fields");
  assert.ok(sigs.every((s) => s.signed), "all twelve are actually signed, not empty widgets");
  // ⚠ TWO signers, 9 and 3 — not one. Asserted per-signer rather than as a set,
  // because a reader that returned the FIRST signer for every field would pass
  // a "the signer is X" test and be wrong about a quarter of the document.
  const bySigner: Record<string, number> = {};
  for (const s of sigs) bySigner[s.signer ?? "?"] = (bySigner[s.signer ?? "?"] ?? 0) + 1;
  assert.deepEqual(bySigner, { "Lewis, Matt (Portland)": 9, "Strickler, Becky": 3 });
  assert.ok(sigs.every((s) => s.subFilter === "adbe.pkcs7.detached"), "all are PKCS#7 detached");
  // Pages are real and distinct — a scan that collapsed them would be useless.
  assert.deepEqual(sigs.map((s) => s.page), [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.deepEqual(sigs.map((s) => s.fieldName), Array.from({ length: 12 }, (_, i) => `Signature${i + 1}`));
  // ⚠ None of them certifies, and none carries a reason or location. Pinned so
  // that a parser which invented a /DocMDP level would be caught.
  assert.ok(sigs.every((s) => s.certifies === undefined), "no signature here is a certification");
  assert.ok(sigs.every((s) => s.reason === undefined && s.location === undefined));
  // 2025-05-21, from `D:20250521145333-07'00'`.
  for (const s of sigs) {
    assert.ok(s.signedAt && new Date(s.signedAt).getUTCFullYear() === 2025, `bad signedAt on ${s.fieldName}`);
  }
});

test("⚠⚠ all twelve report `modified-after` — the document grew 44 MB under them", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const sigs = await readSignatures(load(FHES));
  assert.deepEqual(
    [...new Set(sigs.map((s) => s.status.state))],
    ["modified-after"],
    "every signature in this file is over a revision that was later appended to",
  );
  // The arithmetic that claim rests on, checked rather than assumed.
  const total = readFileSync(FHES).length;
  for (const s of sigs) {
    assert.ok(s.byteRange, `${s.fieldName} has no /ByteRange`);
    const covered = s.byteRange![2] + s.byteRange![3];
    assert.equal(s.bytesAfter, total - covered, `${s.fieldName}'s bytesAfter is not file - covered`);
    assert.ok(s.bytesAfter! > 40_000_000, `${s.fieldName} should have ~44 MB after it`);
  }
});

test("⚠⚠ NOTHING is ever reported `valid` — no cryptography is implemented", { skip: NO_FHES }, async () => {
  // The whole point of Phase 1. If this ever fails, someone has taught the
  // reader to assert something it cannot check.
  const sigs = await readSignatures(load(FHES));
  assert.equal(sigs.filter((s) => s.status.state === "valid").length, 0);
  assert.equal(sigs.filter((s) => s.status.state === "invalid-digest").length, 0);
});

test("a document with no signature fields reports none, rather than throwing", { skip: NO_BB }, async () => {
  const sigs = await readSignatures(load(BB_TEST));
  assert.deepEqual(sigs, []);
});

/* ── the date parser ──────────────────────────────────────────────────────── */

test("⚠ PDF dates are parsed by hand — `new Date()` returns Invalid Date for them", () => {
  // The exact string out of the FHES set.
  assert.equal(Number.isNaN(new Date("D:20250521145352-07'00'").getTime()), true,
    "if Date ever learns this format, this parser's reason for existing changed");
  assert.equal(parsePdfDate("D:20250521145352-07'00'"), Date.UTC(2025, 4, 21, 21, 53, 52));
  // A positive offset goes the other way.
  assert.equal(parsePdfDate("D:20250521145352+02'00'"), Date.UTC(2025, 4, 21, 12, 53, 52));
  assert.equal(parsePdfDate("D:20250521145352Z"), Date.UTC(2025, 4, 21, 14, 53, 52));
  // Truncated forms are legal PDF.
  assert.equal(parsePdfDate("D:2025"), Date.UTC(2025, 0, 1, 0, 0, 0));
  assert.equal(parsePdfDate(undefined), undefined);
  assert.equal(parsePdfDate("nonsense"), undefined);
});

/* ── the verdict, which is where the honesty lives ────────────────────────── */

/**
 * ⚠⚠ **INVERTED 2026-09-09 (rule 17), and the inversion is the record.** This
 * asserted that a well-covered signature reads UNSUPPORTED because cryptographic
 * verification was *"not built yet"*. It was built, so that sentence became a
 * lie and this test failed by design.
 *
 * ▶ What replaces it is the SAME job for the new situation: with no findings —
 * a browser build, or a Rust side that refused — the answer is still "we did not
 * check", and **never** "invalid". §H6.4's named worst error is the other
 * wording, and it must stay unreachable from an absent bridge.
 */
test("⚠⚠ with no findings a signature is NOT CHECKED, never invalid", () => {
  const v = verdict({ byteRange: [0, 100, 200, 50], bytesAfter: 0, subFilter: "adbe.pkcs7.detached" });
  assert.equal(v.state, "unsupported");
  assert.match(v.state === "unsupported" ? v.reason : "", /could not check/i);
  assert.match(v.state === "unsupported" ? v.reason : "", /neither confirmed nor rejected/i);
});

const OK = {
  field: "Signature1",
  coversWholeDocument: true,
  bytesAfter: 0,
  digestMatches: true,
  signatureValid: true,
  signer: "CN=A Signer",
  issuer: "CN=A Signer",
  selfSigned: true,
  trusted: false,
  expired: false,
  notYetValid: false,
  timestamped: false,
  unsupported: null,
  /** ⚠ Empty is the honest default here: `trusted: false`, so nothing vouched.
   *  The tests below that flip `trusted` to true set this alongside it. */
  trustedVia: "" as const,
};
const base = { byteRange: [0, 100, 200, 50] as [number, number, number, number], bytesAfter: 0, subFilter: "adbe.pkcs7.detached" };

test("⚠ a checked, trusted signature finally reads VALID", () => {
  // ⚠ `trustedVia` set alongside `trusted`, because the two are one fact: a
  // signature that is trusted was trusted BY something, and a fixture that says
  // otherwise describes a state the Rust side cannot produce.
  const v = verdict({ ...base, crypto: { ...OK, trusted: true, trustedVia: "explicit" } });
  assert.deepEqual(v, { state: "valid", signer: "CN=A Signer", signedAt: 0 });
});

/**
 * ⚠⚠⚠ **THE ORDER IS THE DESIGN, AND TRUST COMES LAST.** A self-signed identity
 * is the ORDINARY case — every ID this app generates is one — so putting trust
 * anywhere earlier would render a perfectly good signature as though something
 * were wrong with it.
 */
test("⚠⚠ an unknown issuer is reported LAST and is not an adverse fact", () => {
  const v = verdict({ ...base, crypto: OK });
  assert.equal(v.state, "untrusted-issuer");
  assert.deepEqual(v.state === "untrusted-issuer" ? v.chain : null, [], "self-signed has no chain to show");
});

/**
 * ⚠⚠ THE TWO FAILURES MUST STAY DIFFERENT. A changed document and a forged
 * signature are not the same news: one sends the reader hunting for an edit,
 * the other for whoever made the signature.
 */
test("⚠⚠ a changed document and a signature that does not verify are different states", () => {
  assert.equal(verdict({ ...base, crypto: { ...OK, digestMatches: false } }).state, "invalid-digest");
  assert.equal(verdict({ ...base, crypto: { ...OK, signatureValid: false } }).state, "invalid-signature");
});

test("⚠ the document's own state outranks the signature's, which outranks identity", () => {
  // All three wrong at once: the reader is told the most urgent one.
  assert.equal(
    verdict({ ...base, crypto: { ...OK, digestMatches: false, signatureValid: false, expired: true } }).state,
    "invalid-digest",
  );
  assert.equal(
    verdict({ ...base, crypto: { ...OK, signatureValid: false, expired: true } }).state,
    "invalid-signature",
  );
  assert.equal(verdict({ ...base, crypto: { ...OK, expired: true } }).state, "expired");
});

/**
 * ⚠⚠ **REVOKED OUTRANKS EXPIRED AND IDENTITY, AND THE DOCUMENT CHECKS OUTRANK
 * IT.** A revoked certificate says the KEY is disowned, not that the file
 * changed — so "this document was edited" still comes first.
 */
test("⚠⚠ a revoked certificate outranks expiry and an unknown issuer", () => {
  const revoked = { status: "revoked" as const, revokedAt: 1_700_000_000 };
  assert.deepEqual(verdict({ ...base, crypto: { ...OK, expired: true }, revocation: revoked }), {
    state: "revoked",
    signer: "CN=A Signer",
    at: 1_700_000_000,
  });
  // …and a changed document still wins over it.
  assert.equal(
    verdict({ ...base, crypto: { ...OK, digestMatches: false }, revocation: revoked }).state,
    "invalid-digest",
  );
});

/**
 * ⚠⚠⚠ **"WE COULD NOT ASK" IS NOT EVIDENCE AGAINST A SIGNATURE.** An
 * unreachable responder must not downgrade anything — that would make a network
 * problem look like a bad signature, which is §H6.4's named worst error wearing
 * a different hat. Nor does an ABSENT answer, which only means nobody asked.
 */
test("⚠⚠⚠ an unknown or absent revocation answer changes nothing", () => {
  const withUnknown = verdict({
    ...base,
    crypto: { ...OK, trusted: true },
    revocation: { status: "unknown", revokedAt: null },
  });
  assert.equal(withUnknown.state, "valid", "an unreachable responder must not downgrade a signature");
  assert.equal(verdict({ ...base, crypto: { ...OK, trusted: true } }).state, "valid");
  assert.equal(
    verdict({ ...base, crypto: { ...OK, trusted: true }, revocation: { status: "good", revokedAt: null } }).state,
    "valid",
  );
});

/** ⚠ A refusal from the Rust side stays a refusal, carrying ITS reason. */
test("⚠ an unsupported finding is passed through, not turned into a verdict", () => {
  const v = verdict({ ...base, crypto: { ...OK, unsupported: "that format is not one this build reads" } });
  assert.equal(v.state, "unsupported");
  assert.match(v.state === "unsupported" ? v.reason : "", /not one this build reads/);
});

/** ⚠⚠ Coverage is checked from the FINDINGS too, not only from `bytesAfter` —
 *  the Rust side sees the real file and the pdf-lib pass sees a length. */
test("⚠ a signature that does not cover the whole file is modified-after", () => {
  assert.equal(
    verdict({ ...base, crypto: { ...OK, coversWholeDocument: false } }).state,
    "modified-after",
  );
});

test("⚠ `modified-after` wins over the unverifiable fallback — it is the one adverse FACT", () => {
  // Order matters: reporting a changed document as merely "unverified" buries
  // the single thing the reader most needs to know.
  const v = verdict({ byteRange: [0, 100, 200, 50], bytesAfter: 5_000, subFilter: "adbe.pkcs7.detached" });
  assert.deepEqual(v, { state: "modified-after", revision: 1 });
});

test("⚠ trailing bytes after %%EOF are NOT a later revision", () => {
  // A newline after %%EOF is formatting. Calling that "modified" would flag
  // every correctly-signed file in existence.
  assert.equal(verdict({ byteRange: [0, 100, 200, 50], bytesAfter: 3, subFilter: "adbe.pkcs7.detached" }).state,
    "unsupported");
  assert.equal(verdict({ byteRange: [0, 100, 200, 50], bytesAfter: 33, subFilter: "adbe.pkcs7.detached" }).state,
    "modified-after");
});

test("⚠ an unreadable signature format says WHICH format, not 'invalid'", () => {
  const v = verdict({ byteRange: [0, 100, 200, 50], bytesAfter: 0, subFilter: "adbe.pkcs7.weird" });
  assert.equal(v.state, "unsupported");
  assert.match(v.state === "unsupported" ? v.reason : "", /adbe\.pkcs7\.weird/);
});

test("no /ByteRange at all is unsupported — what it covers cannot be established", () => {
  const v = verdict({ subFilter: "adbe.pkcs7.detached" });
  assert.equal(v.state, "unsupported");
  assert.match(v.state === "unsupported" ? v.reason : "", /ByteRange/);
});

test("followedBySignature prevents false modified-after on countersigned/timestamped/LTV revisions and accepts ETSI.RFC3161", () => {
  const v = verdict({
    ...base,
    bytesAfter: 5000,
    followedBySignature: true,
    subFilter: "ETSI.RFC3161",
    crypto: { ...OK, trusted: true, coversWholeDocument: false },
  });
  assert.equal(v.state, "valid");
});

test("⚠ a REQUIRED signature field reports it — /Ff bit 2, without any cryptography", async () => {
  // "Which of these blocks actually HAS to be signed" is a question about an
  // unexecuted document, and the panel both shows and toggles the answer.
  const { addFormField, setFieldRequired } = await import("../forms/formWrite.ts");
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const blank = await doc.save();
  const r = await addFormField(
    blank.buffer.slice(blank.byteOffset, blank.byteOffset + blank.byteLength) as ArrayBuffer,
    { type: "signature", page: 0, x: 50, y: 700, width: 120, height: 40 },
  );
  const before = await readSignatures(
    r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer,
  );
  assert.equal(before[0].required, false);

  const on = await setFieldRequired(
    r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer,
    r.name,
    true,
  );
  const after = await readSignatures(on.buffer.slice(on.byteOffset, on.byteOffset + on.byteLength) as ArrayBuffer);
  assert.equal(after[0].required, true);
  assert.equal(after[0].signed, false, "still an EMPTY widget — required is not signed");
});

/* ── what holds on ANY real signed set ───────────────────────────────────────
 *
 * ⚠⚠ **Written when a 32-page EXCERPT of the bid set arrived and the measured
 * tests above correctly skipped.** Skipping is honest, but it bought nothing:
 * the excerpt is a real, genuinely-signed drawing set and the reader was
 * getting no exercise from it at all. These assert the SHAPE of a correct read
 * rather than the numbers of one document, so any signed PDF dropped at that
 * path exercises them.
 *
 * ⚠ They are not a replacement for the measured tests. "Twelve signatures by
 * two named signers on pages 9–20" is evidence about a specific file and cannot
 * be recovered from a general rule — which is exactly why the gate skips rather
 * than re-measuring against whatever is present.
 */

test("⚠⚠ on ANY signed set: nothing is ever `valid`, whatever document is present", { skip: NO_FHES }, async () => {
  // §H6.4's load-bearing guard, restated so it does not depend on the fixture's
  // identity. Nothing here does cryptography; a `valid` verdict would be a lie
  // the UI repeats, and that is true of every file, not just the measured one.
  const sigs = await readSignatures(load(FHES));
  assert.ok(sigs.length > 0, "the present bid set has no signature fields — this check is vacuous");
  for (const s of sigs) {
    assert.notEqual(s.status.state, "valid", `${s.fieldName} was reported VALID with no cryptography`);
    assert.notEqual(s.status.state, "invalid-digest", `${s.fieldName} claims a digest check that never ran`);
  }
});

test("⚠ on ANY set: each field is read INDIVIDUALLY, not collapsed onto the first", { skip: NO_FHES }, async () => {
  /**
   * The failure the measured test guards with per-signer counts: a reader that
   * returned the first field's signer, page or byte range for all of them would
   * pass every "the signer is X" assertion and be wrong about most of the
   * document. Stated structurally it needs no constants.
   */
  const sigs = await readSignatures(load(FHES));
  assert.ok(sigs.length >= 2, `only ${sigs.length} signature field(s) — cannot detect collapsing`);
  assert.equal(new Set(sigs.map((s) => s.fieldName)).size, sigs.length, "two fields share a name");
  for (const s of sigs) assert.ok(typeof s.page === "number" && s.page >= 0, `${s.fieldName} has no page`);
  const signed = sigs.filter((s) => s.signed);
  if (signed.length >= 2) {
    assert.equal(
      new Set(signed.map((s) => JSON.stringify(s.byteRange))).size,
      signed.length,
      "two signatures report the SAME /ByteRange — they have been collapsed onto one",
    );
  }
});

test("⚠⚠ on ANY set: an UNSIGNED leftover widget never reads as signed", { skip: NO_FHES }, async () => {
  /**
   * ⚠⚠ **Found by the excerpt, and worth having.** Extracting a page range from
   * a signed PDF strips the signature VALUES and leaves the field widgets
   * behind: all eight fields in the 32-page excerpt are `signed: false`, with no
   * `/ByteRange` at all. That is a shape a real user hits — anyone who splits or
   * re-exports a signed set — and the dangerous failure is the reader treating a
   * hollow widget as a signature and reporting a state about it.
   *
   * It does not. Each reports `unsupported`, which §H6.4's rule requires: what
   * the signature covers cannot be established, so nothing is claimed.
   */
  for (const s of await readSignatures(load(FHES))) {
    if (s.signed) continue;
    assert.equal(s.status.state, "unsupported", `${s.fieldName} is unsigned but reports ${s.status.state}`);
    assert.equal(s.byteRange, undefined, `${s.fieldName} is unsigned yet claims a /ByteRange`);
    assert.equal(s.signer, undefined, `${s.fieldName} is unsigned yet names a signer`);
  }
});

test("⚠ on ANY signed set: `bytesAfter` is arithmetic on the file, not a guess", { skip: NO_FHES }, async () => {
  // The measured test asserts ~44 MB, which is about one document. What is true
  // of every document is the identity it comes from: file length minus the
  // range the signature actually covers. Only a SIGNED field has a range.
  const total = readFileSync(FHES).length;
  for (const s of await readSignatures(load(FHES))) {
    if (!s.signed || !s.byteRange) continue;
    const covered = s.byteRange[2] + s.byteRange[3];
    assert.equal(s.bytesAfter, total - covered, `${s.fieldName}'s bytesAfter is not file - covered`);
    assert.ok(s.bytesAfter! >= 0, `${s.fieldName} reports NEGATIVE bytes after it`);
  }
});
