import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { conductor } from "../conductor/conductor.ts";
import { isEncryptedPdf } from "../documents/encryption.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import { alwaysConfirms, policyFor } from "../ai/gate.ts";
import { PdfJsRenderer } from "../render/PdfJsRenderer.ts";
import { docRegistry } from "../documents/registry.ts";
import { ThumbnailCache } from "../render/ThumbnailCache.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import { usePageModelStore, identityModel } from "../../state/pageModelStore.ts";
import * as pdfjsLib from "pdfjs-dist";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { fixtureAbsent, BB_TEST, SAMPLE } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * `security.get` and the `/P` enforcement, driven against a real document.
 *
 * §0.3 — a capability that is not a conductor action is half-built. §H7.2's
 * demand is that a restriction is *stated*, never a silent no-op, so the test
 * that matters most here is that a refusal carries the sentence to show the
 * user.
 */

// ⚠ AFTER importing PdfJsRenderer (HANDOFF: the workerSrc ordering trap).
pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

const DOC_ID = "security-doc";
let registered = false;

function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

/** Open `bytes` as the app does, so the action sees a real runtime. */
async function open(bytes: Uint8Array, password?: string) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const renderer = new PdfJsRenderer();
  await renderer.load(ab, password ? { password } : {});
  docRegistry.set(DOC_ID, {
    renderer,
    pdfBytes: ab,
    pages: new Map(),
    pageSizes: new Map(),
    thumbnails: new ThumbnailCache(async () => new Blob()),
  });
  usePageModelStore.getState().setModel(DOC_ID, identityModel(renderer.pageCount()));
  useDocumentsStore.setState({
    documents: [
      {
        id: DOC_ID, path: null, amedPath: null, name: "doc.pdf",
        pageCount: renderer.pageCount(), currentPage: 0, schemaVersion: null,
      },
    ],
    activeDocId: DOC_ID,
  });
}

const ok = async (name: string, params: Record<string, unknown> = {}) => {
  const res = await conductor.dispatch(name, params);
  assert.ok(res.ok, `${name} failed: ${res.ok ? "" : res.error}`);
  return (res as { ok: true; result: Record<string, unknown> }).result;
};

test("⚠ security.get is REGISTERED and is a `read` — reporting permissions changes nothing", () => {
  ensure();
  const a = conductor.list().find((x) => x.name === "security.get");
  assert.ok(a, "security.get is not registered");
  assert.equal(a.kind, "read");
  assert.ok(conductor.manifest().find((t) => t.name === "security.get")?.inputSchema);
  assert.equal(policyFor("security.get"), "auto");
});

test("⚠ rule 4 — its description says WHEN to call it", () => {
  ensure();
  const d = conductor.list().find((x) => x.name === "security.get")?.description ?? "";
  assert.match(d, /Call this before/);
});

test("⚠⚠ security.set IS registered now — and removePassword still is NOT", () => {
  ensure();
  /**
   * ⚠ This test used to assert BOTH were absent, with the reason: "writing
   * encryption is Phase 3 (Rust, §0.1) and none of it exists; registering a
   * setter that cannot set would be exactly the 'control that pretended to
   * change encryption' §H7.1 refuses."
   *
   * ▶ **That reason has expired for one of the two, and only one.** The writer
   * exists — AES-256 V5/R6 in TypeScript (`security/encryptPdf.ts`), not Rust —
   * so `security.set` can set. `security.removePassword` still cannot: pdf-lib
   * cannot decrypt, so nothing here can strip protection from a file.
   * ⚠ Rewritten rather than deleted, because the ABSENCE of `removePassword` is
   * still a claim worth guarding — and an assertion that a thing is missing is
   * the only thing that notices when somebody registers a stub for it.
   */
  const names = conductor.list().map((a) => a.name);
  assert.ok(names.includes("security.set"), "the writer exists; the action that reaches it must too");
  assert.ok(
    !names.includes("security.removePassword"),
    "nothing here can decrypt, so an action promising to remove a password would be a control that pretends",
  );
});

test("⚠⚠ security.set is an `effect` and is NEVER auto-approved", () => {
  ensure();
  const a = conductor.list().find((x) => x.name === "security.set");
  assert.ok(a, "security.set is not registered");
  assert.equal(a!.kind, "effect", "it writes a file; `read` would let it run unattended");
  /**
   * ⚠⚠ An AI action that can silently protect someone's drawing — with a
   * password only it knows — is the worst auto-approve in this registry. The
   * same guard caught `batch.watermark` earlier today.
   */
  /**
   * ⚠⚠ `alwaysConfirms`, NOT `policyFor(...) === "confirm"`. `policyFor` returns
   * "confirm" for a NEVER_AUTO action AND for any ordinary effect that simply
   * has no pre-approval — so asserting "confirm" would pass for every effect in
   * the registry and prove nothing about membership. Only `alwaysConfirms` reads
   * the set, and the difference is exactly what a session pre-approval could
   * otherwise turn into "auto".
   */
  assert.equal(alwaysConfirms("security.set"), true, "security.set must be in NEVER_AUTO");
  assert.equal(
    policyFor("security.set", new Set(["security.set"])), "confirm",
    "a session pre-approval must NOT be able to make it run unattended",
  );
});

test("⚠ its description states the markup consequence, because the conductor path has no dialog", () => {
  ensure();
  const d = conductor.list().find((x) => x.name === "security.set")?.description ?? "";
  // ⚠ Asserted on the DEFINITE claim, not on a hedge: a caller who reads "may
  // be unreadable" discounts it; one who reads "cannot" does not.
  assert.match(d, /CANNOT BE READ BACK BY THIS APP/);
  assert.match(d, /COPY-NOW/, "a caller must know the open document is untouched");
});

test("⚠ on an ORDINARY document it reports unrestricted — the common case, not the interesting one", { skip: NO_BB }, async () => {
  ensure();
  await open(new Uint8Array(readFileSync(BB_TEST)));
  const res = await ok("security.get");
  assert.equal(res.passwordProtected, false);
  assert.equal(res.unrestricted, true);
  assert.deepEqual(res.denied, []);
  assert.equal((res.permissions as Record<string, boolean>).print, true);
});

test("⚠⚠ every denied capability comes back WITH THE SENTENCE to show the user", async () => {
  ensure();
  // A restricted file, built by the §H7 Phase 1 fixture (P = no print, no copy).
  const { encryptedPdfForTest } = await import("../documents/encryptedFixture.ts");
  await open(encryptedPdfForTest("open-me", "owner-secret", -1 & ~4 & ~16), "open-me");

  const res = await ok("security.get");
  assert.equal(res.passwordProtected, true);
  assert.equal(res.unrestricted, false);

  const denied = res.denied as { capability: string; reason: string }[];
  assert.deepEqual(denied.map((d) => d.capability), ["print", "copy"]);
  for (const d of denied) {
    // §H7.2: "a stated reason", never a silent no-op.
    assert.match(d.reason, /author of this document disallowed/);
    assert.ok(d.reason.length > 30, `${d.capability}'s reason is too thin to show`);
  }
});

test("⚠ `effective` differs from `permissions` — a caller must read the right one", async () => {
  ensure();
  const { encryptedPdfForTest } = await import("../documents/encryptedFixture.ts");
  // Allow annotation (bit 6), deny form fill (bit 9): Table 22's second door.
  await open(encryptedPdfForTest("open-me", "owner-secret", (-1 & ~256) | 32), "open-me");

  const res = await ok("security.get");
  const perms = res.permissions as Record<string, boolean>;
  const eff = res.effective as Record<string, boolean>;
  assert.equal(perms.fillForms, false, "the raw bit is clear");
  assert.equal(eff.fillForms, true, "…but annotate permits it");
  assert.notDeepEqual(perms, eff, "if these were equal the field would be pointless");
});

test("⚠⚠ form.setValue REFUSES when the author disallowed it, with the reason", async () => {
  ensure();
  const { encryptedPdfForTest } = await import("../documents/encryptedFixture.ts");
  // Deny BOTH doors — annotate (32) and fillForms (256) — or the second door
  // permits it and the refusal never fires.
  await open(encryptedPdfForTest("open-me", "owner-secret", -1 & ~32 & ~256), "open-me");

  const res = await conductor.dispatch("form.setValue", { values: { anything: "x" } });
  assert.equal(res.ok, false, "it must not write to a document the author locked");
  const err = String(res.ok ? "" : res.error);
  assert.match(err, /author of this document disallowed/);
  assert.match(err, /filling in its form fields/);
});

test("⚠ …and it does NOT refuse when only the fillForms bit is clear but annotate is set", async () => {
  ensure();
  const { encryptedPdfForTest } = await import("../documents/encryptedFixture.ts");
  await open(encryptedPdfForTest("open-me", "owner-secret", (-1 & ~256) | 32), "open-me");

  const res = await conductor.dispatch("form.setValue", { values: { anything: "x" } });
  // It may still fail for an unrelated reason (this fixture has no form), but
  // it must NOT be the permission refusal — that would be the second-door bug
  // refusing documents the author allowed.
  const err = String(res.ok ? "" : res.error);
  assert.ok(!/author of this document disallowed/.test(err), `refused on permissions: ${err}`);
});

/* ── security.set — §H7.3's writer, reached ────────────────────────────────── */

/**
 * ⚠ Driven on `sample.pdf` rather than `BB_test.pdf`: this needs a document that
 * is present in every clone, and what is under test is the WRITER, not anything
 * Revu-specific. The `security.get` tests above keep the real-file fixture.
 */
const SAMPLE_ABSENT = fixtureAbsent(SAMPLE);
const sampleBytes = () => new Uint8Array(readFileSync(SAMPLE));

test("⚠⚠ security.set writes an ENCRYPTED copy and LEAVES THE OPEN DOCUMENT ALONE", { skip: SAMPLE_ABSENT }, async () => {
  ensure();
  await open(sampleBytes());
  const before = docRegistry.get(DOC_ID)!.pdfBytes.byteLength;

  const r = (await ok("security.set", {
    docId: DOC_ID, ownerPassword: "owner-secret", userPassword: "open-me",
  })) as unknown as { bytesBase64: string; markupsRecoverable: boolean; opensWithoutAPrompt: boolean };

  const out = Uint8Array.from(atob(r.bytesBase64), (c) => c.charCodeAt(0));
  assert.equal(await isEncryptedPdf(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer), true,
    "the output is not encrypted");

  /**
   * ⚠⚠ COPY-NOW is the whole ruling (the owner, 2026-09-07): the protected file is a
   * DELIVERABLE and the original stays open with its markups. If this ever
   * mutated the runtime, the markup record would be unreachable in the only copy
   * the user still has — which is the data loss the ruling exists to avoid.
   */
  assert.equal(docRegistry.get(DOC_ID)!.pdfBytes.byteLength, before, "the open document's bytes were replaced");
  assert.equal(await isEncryptedPdf(docRegistry.get(DOC_ID)!.pdfBytes.slice(0)), false,
    "the open document was encrypted in place — copy-now means it must not be");
  assert.equal(r.markupsRecoverable, false, "the result must say so, not only the description");
});

test("⚠⚠ an EMPTY user password gives the permissions-only file, and it says so", { skip: SAMPLE_ABSENT }, async () => {
  ensure();
  await open(sampleBytes());
  const r = (await ok("security.set", {
    docId: DOC_ID, ownerPassword: "owner-secret", allow: { print: false },
  })) as unknown as { opensWithoutAPrompt: boolean; denied: string[] };
  // ⚠ The common real-world case for "restrict printing": encrypted, no prompt.
  assert.equal(r.opensWithoutAPrompt, true);
  assert.deepEqual(r.denied, ["print"]);
});

test("⚠ permissions default to ALLOWED — an omitted field is not a restriction", { skip: SAMPLE_ABSENT }, async () => {
  ensure();
  await open(sampleBytes());
  const r = (await ok("security.set", {
    docId: DOC_ID, ownerPassword: "o",
  })) as unknown as { denied: string[] };
  // The control for the test above: with nothing named, nothing is denied.
  assert.deepEqual(r.denied, [], "an omitted permission was silently denied");
});

test("⚠⚠ it REFUSES an already-protected document rather than producing noise", { skip: SAMPLE_ABSENT }, async () => {
  ensure();
  await open(sampleBytes());
  const first = (await ok("security.set", {
    docId: DOC_ID, ownerPassword: "o", userPassword: "p",
  })) as unknown as { bytesBase64: string };
  const enc = Uint8Array.from(atob(first.bytesBase64), (c) => c.charCodeAt(0));

  await open(enc, "p");
  /**
   * ⚠ pdf-lib throws on an encrypted input WITH its own advice to pass
   * `ignoreEncryption` — advice that yields a plausible file of noise. A stated
   * refusal is what `documents/encryption.ts` exists for, and the message must
   * be ours rather than pdf-lib's.
   */
  const res = await conductor.dispatch("security.set", { docId: DOC_ID, ownerPassword: "o2" });
  assert.equal(res.ok, false, "it accepted an already-encrypted document");
  const m = (res as { ok: false; error: string }).error;
  assert.match(m, /already protected/);
  assert.ok(!/ignoreEncryption/.test(m), "pdf-lib's own advice reached the caller");
});
