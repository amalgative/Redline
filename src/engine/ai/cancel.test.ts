import { test } from "node:test";
import assert from "node:assert/strict";
import { cancelTurn, profileById, runningTurns } from "./runtime.ts";
import { runAgentTurn } from "./agent.ts";
import type { ChatResponse } from "./gateway.ts";

/**
 * Cancelling a turn in flight (§H1.5).
 *
 * ⚠ The panel's own header called this out for months as *"a decision, not an
 * oversight"*: `runAgentTurn` has always taken a `signal`, but an abort handle
 * is not expressible in a zod object crossing the MCP wire, so no caller could
 * hand one in. The registry in `runtime.ts` is that decision, keyed on the
 * `runId` `stream.ts` already publishes so a caller that can SEE a turn can stop
 * it.
 */

test("⚠ cancelling an id that is not running says so rather than pretending", () => {
  // "Nothing was running" and "that run is already over" look identical to a
  // caller that cannot see the registry — and an AI client told to stop
  // something needs to know whether its instruction landed.
  assert.equal(cancelTurn("no-such-run"), false);
  assert.deepEqual(runningTurns(), [], "a turn leaked into the registry");
});

/* ── the loop's half of the contract ──────────────────────────────────────── */

const reply = (text: string): ChatResponse => ({
  text,
  toolCalls: [],
  stopReason: "end_turn",
});

test("⚠⚠ an already-aborted turn spends ZERO provider requests", async () => {
  /**
   * The property that makes cancel worth having: it must not pay for another
   * round-trip. The loop checks the flag at the TOP of each iteration, so a
   * turn cancelled before it starts sends nothing at all.
   *
   * ⚠ An earlier version of this test set `aborted` from inside the first
   * `send` and expected `cancelled`. That was wrong about the code, not a bug
   * in it: the stub returned `end_turn`, so the turn COMPLETED on that reply
   * and there was nothing left to cancel. `stopReason` was `end_turn`, which is
   * correct — and the assertion would have been satisfied only by a loop that
   * kept going after the model had finished.
   *
   * ⚠ What this cannot show is the STEP BOUNDARY: a round-trip already in
   * flight finishes first, because the HTTP call lives in Rust behind
   * `ai_chat_stream` and is not abortable from here. Cancel is prompt, not
   * instant, and `cancelTurn`'s own doc comment says so.
   */
  let sends = 0;
  const turn = await runAgentTurn(
    profileById("docExplainer"),
    { model: "m", system: [], messages: [], tools: [], maxTokens: 16 },
    {
      send: async () => {
        sends++;
        return reply("should never be reached");
      },
      confirm: async () => true,
      signal: { aborted: true },
    },
  );
  assert.equal(sends, 0, "a cancelled turn still called the provider");
  assert.equal(turn.stopReason, "cancelled");
});

test("⚠ a cancelled turn still REPORTS — it stops with a transcript, not an exception", async () => {
  // Rule 5 at the loop level. A turn that threw on cancellation would lose
  // everything it had already done and said, and the user pressed Stop, not
  // Undo: whatever it dispatched stays applied, reversible as one batch.
  const turn = await runAgentTurn(
    profileById("docExplainer"),
    { model: "m", system: [], messages: [], tools: [], maxTokens: 16 },
    { send: async () => reply("hi"), confirm: async () => true, signal: { aborted: true } },
  );
  assert.equal(turn.stopReason, "cancelled");
  assert.ok(
    turn.events.some((e) => e.kind === "stopped"),
    "a cancelled turn must say why it stopped",
  );
});
