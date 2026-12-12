import { test } from "node:test";
import assert from "node:assert/strict";
import { HeldCopies, MAX_OPEN_HASHED, findLocalCopy, type OpenCandidate } from "./localCopy.ts";
import { reusedNote } from "./huddlesModel.ts";

/**
 * `spec.md` §63.5 — "a document the user already has … with the same content is used as-is
 * rather than re-downloaded."
 *
 * This file pins FINDING a candidate. That the candidate is used only when the SERVER
 * confirms it — and that the server's own document wins when it does not — is
 * `huddleSession.test.ts`, against a fake server that honours `If-None-Match`.
 */

const enc = (s: string) => new TextEncoder().encode(s);
/** A stand-in hash that is 64 hex characters and depends on the content. */
const fakeSha = async (b: Uint8Array) => {
  let h = 0;
  for (const x of b) h = (h * 31 + x) >>> 0;
  return h.toString(16).padStart(8, "0").repeat(8);
};
const A = enc("%PDF-1.4 sheet A-101");
const B = enc("%PDF-1.4 sheet A-102, a different drawing");
const cand = (name: string, bytes: Uint8Array | null, size = bytes?.byteLength ?? 0): OpenCandidate & { asked: number } => {
  const c = { name, size, asked: 0, bytes: () => { c.asked++; return bytes; } };
  return c;
};

test("⛔ with NO hint there is nothing to match — and nothing is hashed", async () => {
  let hashed = 0;
  const open = [cand("A-101.pdf", A)];
  const got = await findLocalCopy([], { name: "A-101.pdf" }, new HeldCopies(1e6), open, async (b) => { hashed++; return fakeSha(b); });
  assert.equal(got, null);
  assert.equal(hashed, 0, "an open document was hashed with nothing to compare it to");
  assert.equal(open[0].asked, 0);
  // A hint that is not a SHA-256 is not a hint.
  assert.equal(await findLocalCopy(["", "not-a-hash", "ABCDEF"], { name: "A-101.pdf" }, new HeldCopies(1e6), open, fakeSha), null);
});

test("a copy HELD this session is found by its hash, before any open document is touched", async () => {
  const held = new HeldCopies(1e6);
  const sha = await fakeSha(A);
  held.put(sha, A);
  const open = [cand("A-101.pdf", A)];
  const got = await findLocalCopy([sha], { name: "A-101.pdf", size: A.byteLength }, held, open, fakeSha);
  assert.deepEqual(got, { sha256: sha, pdf: A, from: "held" });
  assert.equal(open[0].asked, 0, "the open document was read although a held copy answered");
});

test("⛔⛔ an OPEN document with the same bytes is found — whatever it is called", async () => {
  const sha = await fakeSha(A);
  // ⚠ The emailed copy is rarely named as the Huddle names it. With the SIZE known, the name is not consulted.
  const open = [cand("Level 3 - issued for review (2).pdf", A)];
  const got = await findLocalCopy([sha], { name: "A-101.pdf", size: A.byteLength }, new HeldCopies(1e6), open, fakeSha);
  assert.deepEqual(got, { sha256: sha, pdf: A, from: "open" });
});

test("⚠ a different SIZE cannot be the same bytes, and is never hashed", async () => {
  const sha = await fakeSha(A);
  const other = cand("A-101.pdf", B);
  const got = await findLocalCopy([sha], { name: "A-101.pdf", size: A.byteLength }, new HeldCopies(1e6), [other], fakeSha);
  assert.equal(got, null);
  assert.equal(other.asked, 0, "a document of the wrong size was read and hashed");
});

test("with no size stated, the NAME narrows it — and same name, different content is NOT a match", async () => {
  const sha = await fakeSha(A);
  const held = new HeldCopies(1e6);
  // Same name (case and extension aside), right content.
  assert.equal((await findLocalCopy([sha], { name: "A-101.pdf" }, held, [cand("a-101", A)], fakeSha))?.from, "open");
  // ⚠ Same name, DIFFERENT drawing: hashed, and refused — the name is a filter, never the match.
  const wrong = cand("A-101.pdf", B);
  assert.equal(await findLocalCopy([sha], { name: "A-101.pdf" }, held, [wrong], fakeSha), null);
  assert.equal(wrong.asked, 1, "the control: it WAS a candidate, and its content said no");
  // A different name is not looked at when the name is all there is to go on.
  const unrelated = cand("S-201.pdf", A);
  assert.equal(await findLocalCopy([sha], { name: "A-101.pdf" }, held, [unrelated], fakeSha), null);
  assert.equal(unrelated.asked, 0);
});

test("⚠ a document whose bytes are not loaded is skipped, and at most a few are hashed", async () => {
  const sha = await fakeSha(A);
  const unloaded = cand("A-101.pdf", null, A.byteLength);
  const many = Array.from({ length: MAX_OPEN_HASHED + 3 }, () => cand("A-101.pdf", B, A.byteLength));
  let hashed = 0;
  const got = await findLocalCopy([sha], { name: "A-101.pdf", size: A.byteLength }, new HeldCopies(1e6), [unloaded, ...many], async (b) => { hashed++; return fakeSha(b); });
  assert.equal(got, null);
  assert.ok(hashed <= MAX_OPEN_HASHED, `hashed ${hashed} open documents — opening one Huddle document must not hash a whole session`);
});

test("HeldCopies is bounded by BYTES, drops the least recently used, and never holds one bigger than its budget", () => {
  const held = new HeldCopies(100);
  held.put("a", new Uint8Array(40));
  held.put("b", new Uint8Array(40));
  assert.equal(held.bytes, 80);
  held.get("a"); // `a` is now the most recently used
  held.put("c", new Uint8Array(40)); // over budget → the least recently used goes
  assert.equal(held.get("b"), undefined, "the least recently used copy was kept");
  assert.ok(held.get("a") && held.get("c"));
  assert.ok(held.bytes <= 100, `over budget: ${held.bytes}`);
  // ⚠ One document larger than the whole budget is not held — it must not evict everything else.
  held.put("huge", new Uint8Array(500));
  assert.equal(held.get("huge"), undefined);
  assert.equal(held.size, 2, "an oversized document evicted the copies that were held");
  // Putting the same hash again replaces it without double-counting.
  held.put("a", new Uint8Array(40));
  assert.ok(held.bytes <= 100);
  held.clear();
  assert.deepEqual([held.size, held.bytes], [0, 0]);
});

test("the row says WHY nothing was downloaded — and 'your copy' only when it was yours", () => {
  assert.equal(reusedNote(undefined), "", "a downloaded document says nothing extra");
  assert.match(reusedNote("open"), /your open copy, not downloaded/);
  // ⚠ A copy held from earlier in the session was the Huddle's own download, not the person's file.
  assert.match(reusedNote("held"), /already here, not downloaded again/);
  assert.doesNotMatch(reusedNote("held"), /your/);
});
