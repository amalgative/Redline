import { test } from "node:test";
import assert from "node:assert/strict";
import { emitAiStream, newRunId, resetAiStream, subscribeAiStream } from "./stream.ts";
import { adapterFor } from "./providers/registry.ts";

/**
 * The side channel that carries the assistant's text while a turn is running.
 *
 * ⚠ It exists because the panel dispatches through the CONDUCTOR and must keep
 * doing so: `RunProfileParams` is a zod object on the MCP wire and cannot carry
 * a callback. The tokens were never missing — Rust emits `ai://delta` and every
 * adapter accumulates it — they simply had no way out of the adapter.
 */

test("⚠ a subscriber sees events, and unsubscribing really stops them", () => {
  resetAiStream();
  const seen: string[] = [];
  const off = subscribeAiStream((e) => seen.push(`${e.kind}:${e.runId}`));
  emitAiStream({ kind: "start", runId: "a" });
  emitAiStream({ kind: "text", runId: "a", text: "hi" });
  off();
  emitAiStream({ kind: "end", runId: "a" });
  assert.deepEqual(seen, ["start:a", "text:a"]);
});

test("⚠⚠ a THROWING subscriber does not take the turn down with it", () => {
  /**
   * This is published from inside the agent loop, which runs in
   * `history.batchAsync`. An exception escaping here would abort a batch that
   * has already dispatched real mutations — so a subscriber's rendering bug
   * would become a half-applied edit on the user's drawing.
   */
  resetAiStream();
  const seen: string[] = [];
  subscribeAiStream(() => {
    throw new Error("render bug");
  });
  subscribeAiStream((e) => seen.push(e.kind));
  assert.doesNotThrow(() => emitAiStream({ kind: "text", runId: "a", text: "x" }));
  assert.deepEqual(seen, ["text"], "the second subscriber still ran");
});

test("⚠ run ids are unique — two overlapping turns must be tellable apart", () => {
  // `tauriHost` learned this one layer down: `ai://delta` is global, and two
  // calls interleaving does not error, it produces plausible nonsense built
  // from both.
  const ids = new Set([newRunId(), newRunId(), newRunId()]);
  assert.equal(ids.size, 3);
});

/* ── the seam that made this possible ─────────────────────────────────────── */

test("⚠⚠ every adapter can report its text SO FAR — the seam that was missing", () => {
  /**
   * `Adapter.textSoFar` is what the streaming change turns on. Each adapter's
   * `StreamState` has always started `{ text: "" }`, but the state is `unknown`
   * at the seam, so nothing outside the adapter could read it. A provider added
   * later without this method would compile — `emptyStream(): unknown` — and
   * silently stream nothing.
   */
  for (const provider of ["anthropic", "openai", "gemini"] as const) {
    const a = adapterFor(provider);
    assert.equal(typeof a.textSoFar, "function", `${provider} has no textSoFar`);
    // An untouched stream has no text, and reading one must not throw.
    assert.equal(a.textSoFar(a.emptyStream()), "", `${provider} invented text from an empty stream`);
  }
});

test("⚠ textSoFar reports the ACCUMULATION, not the last fragment", () => {
  // Fragments would force every consumer to replay them in order and never miss
  // one; the accumulation makes a dropped event a flicker instead of corrupted
  // prose. Driven through the real Anthropic event shapes.
  const a = adapterFor("anthropic");
  let s = a.emptyStream();
  s = a.applyStreamEvent(s, { type: "content_block_start", index: 0, content_block: { type: "text" } });
  s = a.applyStreamEvent(s, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } });
  assert.equal(a.textSoFar(s), "Hel");
  s = a.applyStreamEvent(s, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } });
  assert.equal(a.textSoFar(s), "Hello", "the second fragment replaced the first instead of extending it");
});
