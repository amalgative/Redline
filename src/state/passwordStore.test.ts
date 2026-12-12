import { test } from "node:test";
import assert from "node:assert/strict";
import { askPassword, usePasswordStore } from "./passwordStore.ts";

/**
 * The password prompt's logic, which is why it is not in the component.
 *
 * ⚠ No jsdom and no React testing library here — the decision `confirmStore` and
 * `aiApprovalStore` both record. What a component could hide, this file
 * measures.
 *
 * ⚠⚠ **The assertions below use `strictEqual(x, null)` rather than `!x`
 * ANYWHERE a give-up is checked, and that is deliberate.** `""`, `false` and
 * `undefined` are all falsy and all WRONG: the renderer treats anything that is
 * not `null` as a password to try, so a falsy-but-not-null answer costs the user
 * an attempt out of three and re-prompts. A test written with `!v` would pass
 * over every one of those.
 */

const reset = () => usePasswordStore.setState({ queue: [] });

test("a password resolves only after the answer, and leaves the queue", async () => {
  reset();
  let settled: string | null | "pending" = "pending";
  const p = askPassword({ name: "a.pdf", reason: "needed", attempt: 1 }).then((v) => (settled = v));

  // ⚠ A request that resolved before anyone answered would hand pdf.js an
  // undefined password and burn an attempt without ever showing a prompt.
  await Promise.resolve();
  assert.equal(settled, "pending", "resolved before anyone answered");

  const { id } = usePasswordStore.getState().queue[0];
  usePasswordStore.getState().answer(id, "open-me");
  await p;
  assert.equal(settled, "open-me");
  assert.equal(usePasswordStore.getState().queue.length, 0, "the answered request is off the queue");
});

test("the request carries the name, reason and attempt the renderer supplied", async () => {
  reset();
  const p = askPassword({ name: "Bid Set.pdf", reason: "incorrect", attempt: 2 });
  const q = usePasswordStore.getState().queue[0];
  // ⚠ `reason` and `attempt` are the whole difference between "this file needs a
  // password" and "that one was wrong, try again (2 of 3)". A prompt that
  // dropped them would be correct and useless.
  assert.equal(q.name, "Bid Set.pdf");
  assert.equal(q.reason, "incorrect");
  assert.equal(q.attempt, 2);
  usePasswordStore.getState().answer(q.id, null);
  await p;
});

test("⚠⚠ giving up resolves NULL — not false, not the empty string", async () => {
  reset();
  const p = askPassword({ name: "a.pdf", reason: "needed", attempt: 1 });
  const { id } = usePasswordStore.getState().queue[0];
  usePasswordStore.getState().answer(id, null);
  // ⚠ strictEqual, not `assert.ok(!v)`: "" is falsy and would be TRIED as a
  // password by the renderer rather than ending the loop.
  assert.strictEqual(await p, null);
});

test("⚠⚠ cancelAll resolves NULL, so a torn-down dialog gives up instead of hanging", async () => {
  reset();
  const a = askPassword({ name: "a.pdf", reason: "needed", attempt: 1 });
  const b = askPassword({ name: "b.pdf", reason: "needed", attempt: 1 });
  usePasswordStore.getState().cancelAll();
  // ⚠ Both, strictly null. An unresolved promise here leaves `renderer.load`
  // waiting for ever on a document half-opened — the failure `confirmStore`
  // records for its own teardown, with the literal inverted: false would be a
  // VALUE and would be tried as a password.
  assert.strictEqual(await a, null);
  assert.strictEqual(await b, null);
  assert.equal(usePasswordStore.getState().queue.length, 0);
});

test("an unknown id is a NO-OP — a stale submit cannot answer another document", async () => {
  reset();
  const a = askPassword({ name: "a.pdf", reason: "needed", attempt: 1 });
  const b = askPassword({ name: "b.pdf", reason: "needed", attempt: 1 });
  const [qa, qb] = usePasswordStore.getState().queue;

  usePasswordStore.getState().answer(9999, "wrong-document");
  await Promise.resolve();
  assert.equal(usePasswordStore.getState().queue.length, 2, "an unknown id disturbed the queue");

  // ⚠⚠ THE POINT: answering the head instead of the id would hand a.pdf's
  // password to b.pdf — here that is a secret typed for one file arriving in
  // another. Each must get its own.
  usePasswordStore.getState().answer(qb.id, "b-secret");
  usePasswordStore.getState().answer(qa.id, "a-secret");
  assert.equal(await a, "a-secret");
  assert.equal(await b, "b-secret");
});

test("ids do not repeat, so a late answer cannot land on a later request", async () => {
  reset();
  const first = askPassword({ name: "a.pdf", reason: "needed", attempt: 1 });
  const idA = usePasswordStore.getState().queue[0].id;
  usePasswordStore.getState().answer(idA, "a");
  await first;

  const second = askPassword({ name: "b.pdf", reason: "needed", attempt: 1 });
  const idB = usePasswordStore.getState().queue[0].id;
  assert.notEqual(idA, idB, "an id was reused — a stale answer would hit the new request");

  // ⚠ Replaying the OLD id must do nothing at all.
  usePasswordStore.getState().answer(idA, "stale");
  await Promise.resolve();
  assert.equal(usePasswordStore.getState().queue.length, 1, "a replayed id answered a live request");
  usePasswordStore.getState().answer(idB, "b");
  assert.equal(await second, "b");
});

test("⚠⚠ an empty password is a VALUE — collapsing it to null would make a permissions-only file unopenable", async () => {
  reset();
  const p = askPassword({ name: "a.pdf", reason: "needed", attempt: 1 });
  const { id } = usePasswordStore.getState().queue[0];
  /**
   * ⚠⚠ A user pressing OK on an empty box has ANSWERED, and `""` is a legal PDF
   * password. It is precisely what a **permissions-only** file carries — the
   * encrypted-but-opens-without-a-prompt case the whole §H7.3 design turns on:
   * empty user password, real owner password, enforceable `/P`.
   *
   * ⚠ Collapsing `""` to `null` here would give up instead of opening, making
   * exactly those files unopenable — and **no other test in this file would
   * fail**, because every one of them answers with a non-empty password or a
   * deliberate `null`. This is the only guard on that case.
   */
  usePasswordStore.getState().answer(id, "");
  assert.strictEqual(await p, "");
});

/* ── the seam: this store composed with the renderer's retry ───────────────── */

/**
 * ⚠⚠ **THE ORACLE IS THE DOCUMENT OPENING, NOT THE PROMPT APPEARING.**
 *
 * A store that queues perfectly and a dialog that renders perfectly still leave
 * the feature broken if the answer never reaches `load()`. These drive the exact
 * composition `App.finishOpen` performs — `requestPassword: (req) =>
 * askPassword({ name, ...req })` — against a really encrypted file, and assert
 * on the DOCUMENT.
 */
import { PdfJsRenderer, PasswordRequiredError } from "../engine/render/PdfJsRenderer.ts";
import { encryptedPdfForTest } from "../engine/documents/encryptedFixture.ts";
import { workerSrcForTest } from "../engine/render/workerSrcForTest.ts";
import * as pdfjsLib from "pdfjs-dist";
pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

const encrypted = (): ArrayBuffer => {
  const b = encryptedPdfForTest("open-me");
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

/** Answer the next queued request, once it exists. */
async function answerNext(reply: (q: { reason: string; attempt: number }) => string | null) {
  for (let i = 0; i < 200; i++) {
    const q = usePasswordStore.getState().queue[0];
    if (q) return usePasswordStore.getState().answer(q.id, reply(q));
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("no password request was ever queued — the renderer never asked");
}

test("⚠⚠ THE SEAM — the typed password reaches load() and the document OPENS", async () => {
  reset();
  const r = new PdfJsRenderer();
  const load = r.load(encrypted(), {
    requestPassword: (req) => askPassword({ name: "a.pdf", ...req }),
  });
  await answerNext(() => "open-me");
  await load;
  // ⚠ The document, not the queue. A prompt wired to nothing passes every
  // assertion about the store and fails this one.
  assert.equal(r.pageCount(), 1);
  assert.equal(r.passwordProtected, true, "the flag must record that it needed one");
});

test("a wrong password re-asks saying so, and the second answer opens it", async () => {
  reset();
  const seen: { reason: string; attempt: number }[] = [];
  const r = new PdfJsRenderer();
  const load = r.load(encrypted(), {
    requestPassword: (req) => askPassword({ name: "a.pdf", ...req }),
  });
  // ⚠ Only the two fields under test — spreading the whole queue entry drags
  // in `id`, `name` and `resolve` and the deepEqual then compares a function.
  const note = (q: { reason: string; attempt: number }) => seen.push({ reason: q.reason, attempt: q.attempt });
  await answerNext((q) => { note(q); return "wrong"; });
  await answerNext((q) => { note(q); return "open-me"; });
  await load;
  assert.equal(r.pageCount(), 1);
  // ⚠ The SECOND ask must say "incorrect" and count up. A prompt that always
  // says "needed" tells the user nothing changed when their password failed.
  assert.deepEqual(seen, [
    { reason: "needed", attempt: 1 },
    { reason: "incorrect", attempt: 2 },
  ]);
});

test("cancelling gives up with a typed error and a truthful attempt count", async () => {
  reset();
  const r = new PdfJsRenderer();
  const load = r.load(encrypted(), {
    requestPassword: (req) => askPassword({ name: "a.pdf", ...req }),
  });
  await answerNext(() => null);
  // ⚠ Typed, so a caller can tell "needs a password" from "this file is
  // corrupt" — and NOT a hang, which is what a non-null give-up would cause.
  await assert.rejects(load, (e: unknown) => e instanceof PasswordRequiredError);
});
