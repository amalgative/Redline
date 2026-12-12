import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatRequest } from "./gateway.ts";
import type { AiSendContext } from "./runtime.ts";
import { makeSend, type DeltaEvent, type TauriHostDeps } from "./tauriHost.ts";

/**
 * ⚠⚠⚠ THE LISTENER MUST BE REGISTERED BEFORE RUST IS INVOKED.
 *
 * Until 2026-08-31 `send` called `void listen("ai://delta", …)` and started
 * `invoke` in the same tick. `listen` is an IPC round trip, so the handler might
 * not be attached when Rust began emitting — and **a delta emitted before
 * registration is delivered to nobody.** `finished` was then settled by nothing
 * and the panel spun on "Working…" for ever.
 *
 * ⚠ The bug was nearly invisible because the rescue was ACCIDENTAL: `Promise.all`
 * rejects when the invoke also fails, so only a stream that SUCCEEDED faster than
 * a listener could register would hang. That is why it survived being read.
 *
 * ## ⚠⚠ WHY THIS FILE DOES NOT RACE ANYTHING
 *
 * The obvious test — start a turn and hope the emit lands first — is the worst
 * option available: it is flaky in the direction that reads as SUCCESS, and it
 * cannot be mutation-proved, because restoring the bug makes it fail only
 * *sometimes*. A guard whose failure is probabilistic cannot tell you it caught
 * anything.
 *
 * So these tests are deterministic. Registration is released by the TEST, not by
 * a timer, and the fake models the one behaviour the bug turns on:
 * **an event emitted before registration reaches nobody.** A fake that queued
 * early events would let the buggy and the fixed code both pass, and would look
 * exactly like a working test.
 *
 * Full reasoning, and the mutation table: `docs/AI_STREAM_RACE.md`.
 */

const REQ: ChatRequest = { model: "m", system: [], messages: [], tools: [], maxTokens: 16 };
const CTX: AiSendContext = { provider: "anthropic", baseUrl: "" };

/**
 * ⚠⚠ THE FAKE'S ONE LOAD-BEARING DECISION: `emit` delivers to `handler`, and
 * `handler` is null until the test releases registration. That is the real
 * system's behaviour and the entire reason the defect exists.
 */
function fakeTransport() {
  let handler: ((ev: { payload: DeltaEvent }) => void) | null = null;
  let release!: () => void;
  const registered = new Promise<void>((r) => {
    release = r;
  });
  const calls: string[] = [];
  /**
   * ⚠ The id is CAPTURED from the invoke, never hardcoded. `applyDelta` drops any
   * payload whose id is not the call's, and the id is a module-level counter
   * (`ai-${++seq}`) that increments across tests in this file — so a literal
   * `"ai-1"` would deliver to nobody from the second test onward and produce
   * FALSE FAILURES against a correctly fixed build. Rule 37: a test that
   * hardcodes a value the code generates is a bet on an ordering nobody promised.
   */
  let liveId: string | null = null;

  return {
    calls,
    release,
    liveId: () => liveId,
    emit: (payload: DeltaEvent) => handler?.({ payload }),
    done: () => handler?.({ payload: { id: liveId ?? "", data: null, done: true, error: null } }),
    listen: (async (_event: string, h: (ev: { payload: DeltaEvent }) => void) => {
      calls.push("listen:start");
      await registered;
      handler = h;
      calls.push("listen:registered");
      return () => {
        handler = null;
      };
    }) as unknown as TauriHostDeps["listen"],
    invoke: (async (_cmd: string, args: { id: string }) => {
      calls.push("invoke");
      liveId = args.id;
    }) as unknown as TauriHostDeps["invoke"],
  };
}

/** 1 — THE ORDERING INVARIANT. No clocks, no margin, no timing at all. */
test("⚠⚠ the delta listener is REGISTERED before ai_chat_stream is invoked", async () => {
  const t = fakeTransport();
  const p = makeSend({ listen: t.listen, invoke: t.invoke })(REQ, CTX);
  t.release();
  /* Settle it so the test cannot hang whatever the ordering turns out to be. */
  setTimeout(() => t.done(), 5);
  await p;

  assert.deepEqual(
    t.calls,
    ["listen:start", "listen:registered", "invoke"],
    "invoke ran before the listener was attached — any delta emitted in that window is lost and " +
      `nothing settles the turn (saw: ${t.calls.join(" → ")})`,
  );
});

/**
 * 2 — THE CONSEQUENCE, asserted as a BOUND.
 *
 * ⚠⚠ RULE 73: the mutation does not make the call SLOW, it makes it NEVER
 * RETURN, so any assertion placed after an unbounded `await` is never reached and
 * the suite hangs instead of failing. The bound converts a hang into a result.
 * ⚠ 200 ms is not a threshold and this is not a speed test: the two outcomes are
 * *settles on the next microtask* and *never settles*, with nothing in between.
 */
test("⚠⚠⚠ a delta emitted the instant Rust is invoked still settles the turn", async () => {
  const t = fakeTransport();
  const deps: TauriHostDeps = {
    listen: t.listen,
    /* ⚠ Emits DURING the invoke — the exact interleaving the bug loses. */
    invoke: (async (_cmd: string, args: { id: string }) => {
      t.calls.push("invoke");
      t.emit({ id: args.id, data: null, done: true, error: null });
    }) as unknown as TauriHostDeps["invoke"],
  };
  t.release();

  const TIMED_OUT = Symbol("timed out");
  const outcome = await Promise.race([
    makeSend(deps)(REQ, CTX).then(
      () => "settled",
      () => "settled",
    ),
    new Promise((r) => setTimeout(() => r(TIMED_OUT), 200)),
  ]);

  assert.notEqual(
    outcome,
    TIMED_OUT,
    "THE TURN NEVER SETTLED. The done delta was emitted before the listener attached, so it was " +
      "delivered to nobody and `finished` has no settle path — in the app this is a panel that " +
      'spins on "Working…" for ever rather than failing. Restore `await deps.listen(…)`.',
  );
});

/**
 * 3 — THE CONTROL.
 *
 * ⚠ Without it, 1 and 2 pass against a `send` that resolves unconditionally — a
 * change that breaks every real turn while looking exactly like a fix. A check
 * that cannot fail reads as coverage.
 */
test("⚠ the control — a delta arriving normally still completes the turn", async () => {
  const t = fakeTransport();
  t.release();
  const p = makeSend({ listen: t.listen, invoke: t.invoke })(REQ, CTX);
  setTimeout(() => t.done(), 10);
  const res = await p;
  assert.ok(res, "an ordinary turn must still resolve with the adapter's response");
  assert.equal(typeof res.stopReason, "string", "…and it must be a real ChatResponse");
});
