import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encryptedPdfForTest } from "./encryptedFixture.ts";
import {
  isEncryptedPdf, isRightsManaged, rightsManagedReason, securityHandlerOf,
} from "./encryption.ts";
import { readProperties, writeProperties } from "./properties.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * §H11 — Enterprise DRM, **detector only, permanently** (settled 2026-07-27).
 *
 * ⚠⚠ **THE REFUSAL IS THE FEATURE.** §H11.1: the failure this prevents is
 * partially parsing a rights-protected file and rendering *garbage that looks
 * like a drawing*. A document-control tool that mis-renders a controlled
 * document is worse than one that declines it — the person reading it has no
 * way to tell which they are looking at.
 *
 * ⚠⚠ **It matches ANY non-`/Standard` filter, deliberately, and NOT a vendor
 * name.** §H11.1: *"The exact `/Filter` name for Microsoft's handler must be
 * confirmed against a real protected file before the detector ships. Do not
 * hard-code a name from memory or from documentation — a detector matching the
 * wrong string silently never fires."* No such file exists in this repo, so the
 * spec's own fallback is what ships and what is tested here.
 *
 * ⚠ The detector has NO Microsoft dependency: it is a name lookup in the file's
 * own `/Encrypt` dictionary. No SDK, no tenant, no network.
 *
 * ⚠ §H11.3's gate has three parts, and the middle one is the easiest to lose:
 * a rights-protected PDF is refused with the handler named, **a normal
 * encrypted PDF is NOT caught by this path**, and Document Properties tells the
 * two apart. All three are below.
 */

const asBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** The same fixture the §H7 tests use — only `/Filter` differs. */
const standard = () => asBuffer(encryptedPdfForTest("open-me"));
const drm = (filter: string) => asBuffer(encryptedPdfForTest("open-me", "owner-secret", -1, filter));

test("⚠ the DRM fixture differs from the password one by EXACTLY the filter name", () => {
  // Otherwise the comparison below proves nothing: two files that differ in
  // several ways cannot show which difference the detector reacted to.
  const norm = (t: string, name: string) =>
    t.replace(`/Filter /${name}`, "/Filter /X")
      // ⚠ The xref offset legitimately moves: a longer handler name is a longer
      // file. Normalising it is what makes "identical apart from the name"
      // checkable at all — and it is normalised rather than ignored, so a
      // fixture that changed anything ELSE still fails here.
      .replace(/startxref\n\d+\n/, "startxref\nN\n");
  assert.equal(
    norm(new TextDecoder("latin1").decode(encryptedPdfForTest("open-me")), "Standard"),
    norm(new TextDecoder("latin1").decode(drmBytes("MicrosoftIRMServices")), "MicrosoftIRMServices"),
    "the fixtures differ by more than the handler name",
  );
});

function drmBytes(filter: string): Uint8Array {
  return encryptedPdfForTest("open-me", "owner-secret", -1, filter);
}

test("⚠⚠ a non-/Standard handler is RIGHTS-MANAGED, whatever it is called", async () => {
  // Three unrelated names, because the promise is "not /Standard" and a
  // detector that only knew one of them would pass a single-name test.
  for (const name of ["MicrosoftIRMServices", "FoilArmedillo", "Adobe.APS"]) {
    const h = await securityHandlerOf(drm(name));
    assert.equal(h.filter, name, `the name is read verbatim, not interpreted`);
    assert.equal(h.standard, false);
    assert.ok(isRightsManaged(h), `${name} was not detected`);
  }
});

test("⚠⚠ §H11.3 — a NORMAL encrypted PDF is NOT caught by this path", async () => {
  /**
   * The middle of the gate, and the one that would break §H7 if it went wrong:
   * a password-protected file must still reach the password prompt rather than
   * being refused as rights-managed. Getting this backwards makes every
   * encrypted PDF unopenable and looks like the DRM feature "working".
   */
  const h = await securityHandlerOf(standard());
  assert.equal(h.filter, "Standard");
  assert.equal(h.standard, true);
  assert.ok(!isRightsManaged(h), "a password-protected PDF must not be refused as DRM");
  // …and the §H7 detector still sees it, unchanged.
  assert.equal(await isEncryptedPdf(standard()), true);
});

test("⚠ an UNENCRYPTED document is neither", { skip: NO_BB }, async () => {
  // The control. Without it, "rights-managed" could be true for everything and
  // the two tests above would still pass.
  const plain = new Uint8Array(readFileSync(BB_TEST));
  const h = await securityHandlerOf(asBuffer(plain));
  assert.equal(h.filter, null);
  assert.ok(!isRightsManaged(h));
});

test("⚠⚠ the refusal names the handler AND gives the remedy", async () => {
  /**
   * "Protected by something" is not actionable. The name is what tells someone
   * which application to open it in, and without a remedy a refusal is just a
   * dead end — §H11.1 asks for both in one sentence.
   */
  const h = await securityHandlerOf(drm("MicrosoftIRMServices"));
  const msg = rightsManagedReason(h);
  assert.match(msg, /MicrosoftIRMServices/, "the handler is named verbatim");
  assert.match(msg, /licensed for that system/, "the remedy is stated");
  // ⚠ And it must NOT suggest a password: this file has no password that helps.
  assert.doesNotMatch(msg, /password/i, "a rights-managed file is not a password problem");
});

test("⚠ an encrypted file whose /Filter cannot be read is treated as NON-standard", async () => {
  // Fail closed. Guessing "probably /Standard" sends it down the password path,
  // where a wrong-but-plausible decryption is exactly what §H11.1 forbids.
  // An /Encrypt that is a bare number rather than a dictionary reproduces it.
  const broken = new TextDecoder("latin1")
    .decode(encryptedPdfForTest("open-me"))
    .replace("/Encrypt 5 0 R", "/Encrypt 99999 ");
  const h = await securityHandlerOf(asBuffer(new TextEncoder().encode(broken)));
  assert.equal(h.standard, false, "an unreadable handler must never be assumed standard");
});

test("⚠⚠ §H11.3 — Document Properties tells the two APART, one line each", async () => {
  /**
   * "Encrypted: yes" says neither thing. A password is a password away from
   * opening; a rights-management system cannot be opened by this application at
   * all, and the panel has to say which without claiming more than it knows.
   */
  const rm = await readProperties(drm("MicrosoftIRMServices"));
  assert.equal(rm.security.encrypted, true);
  assert.equal(rm.security.handler, "MicrosoftIRMServices");
  assert.equal(rm.security.standardHandler, false);

  const pw = await readProperties(standard());
  assert.equal(pw.security.encrypted, true, "still encrypted…");
  assert.equal(pw.security.standardHandler, true, "…but by a handler we can open");
  assert.equal(pw.security.handler, "Standard");
});

test("⚠⚠ the TWO readers of /Encrypt agree — they are separate on purpose", async () => {
  /**
   * `securityHandlerOf` reads raw bytes for paths that have not loaded the
   * document; `readProperties` reads the one it already has, to avoid
   * parsing a 60 MB file twice on every Properties open. Two readers of one
   * dictionary is a drift risk, so the pair is pinned: if they ever disagree,
   * the panel says one thing and the open path does another.
   */
  for (const name of ["Standard", "MicrosoftIRMServices", "Adobe.APS"]) {
    const bytes = drm(name);
    const a = await securityHandlerOf(bytes);
    const b = (await readProperties(bytes)).security;
    assert.equal(a.filter, b.handler, `${name}: filter`);
    assert.equal(a.standard, b.standardHandler, `${name}: standard`);
  }
});

test("⚠⚠ readProperties can finally report an ENCRYPTED file — it never could before", async () => {
  /**
   * pdf-lib throws on an encrypted document unless told not to, so
   * `security.encrypted` was unreachable except when FALSE: Document Properties
   * has never once been able to say "Encrypted: yes". Found while building
   * §H11.3, which needs this panel to tell a password handler from a
   * rights-management one and cannot while the read throws.
   */
  const r = await readProperties(standard());
  assert.equal(r.security.encrypted, true);
  assert.ok(r.security.pageCount >= 1, "and the rest of the block is populated");
});

test("⚠⚠ …but writeProperties still REFUSES one — the asymmetry is the safety", async () => {
  /**
   * `ignoreEncryption` loads with every content stream STILL ENCRYPTED, so
   * anything SAVED from such a document is a plausible-looking corrupt file —
   * `encryption.ts` calls that the worst failure in this codebase. Reading may
   * ignore encryption; writing must not. A change that "made them consistent"
   * would silently start producing noise.
   */
  await assert.rejects(
    () => writeProperties(standard(), { title: "x", author: "", subject: "", keywords: "" }),
    /encrypted/i,
  );
});
