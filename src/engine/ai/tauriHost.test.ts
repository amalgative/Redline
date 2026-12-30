import { test } from "node:test";
import assert from "node:assert/strict";
import { anthropicAdapter } from "./providers/anthropic.ts";
import { aiHost, setAiHost } from "./runtime.ts";
import { aiKeyPresent, applyDelta, installTauriAiHost, makeSend, type DeltaEvent } from "./tauriHost.ts";

/** ⚠ These tests drive the delta plumbing, which is adapter-agnostic; Anthropic
 *  is the stand-in. The ADAPTERS themselves are covered, all three at once, by
 *  `providers/conformance.test.ts`. */
const A = anthropicAdapter;
const emptyStream = () => A.emptyStream();

/**
 * The transport's TypeScript half (§H1.2).
 *
 * ⚠ Everything here runs WITHOUT a Tauri runtime, which is exactly the point:
 * the branching in the delta listener would otherwise only ever execute in the
 * desktop app, where none of it is observable until it goes wrong.
 */

const delta = (over: Partial<DeltaEvent> = {}): DeltaEvent => ({
  id: "ai-1",
  data: null,
  done: false,
  error: null,
  ...over,
});

const ev = (o: Record<string, unknown>) => JSON.stringify(o);

test("a text delta accumulates, and `done` finishes the stream", () => {
  const s = emptyStream();
  assert.equal(
    applyDelta(A, s, delta({ data: ev({ type: "content_block_delta", delta: { type: "text_delta", text: "Twelve " } }) }), "ai-1").kind,
    "applied",
  );
  applyDelta(A, s, delta({ data: ev({ type: "content_block_delta", delta: { type: "text_delta", text: "clouds." } }) }), "ai-1");
  applyDelta(A, s, delta({ data: ev({ type: "message_delta", delta: { stop_reason: "end_turn" } }) }), "ai-1");
  const out = applyDelta(A, s, delta({ done: true }), "ai-1");
  assert.equal(out.kind, "done");
  assert.equal(out.kind === "done" && out.response.text, "Twelve clouds.");
  assert.equal(out.kind === "done" && out.response.stopReason, "end_turn");
});

test("⚠⚠ a delta for ANOTHER call is ignored — merged streams build a plausible, wrong tool call", () => {
  // `input_json_delta` fragments tool arguments, so interleaving two calls does
  // not error: it produces an object assembled from both. That is the failure
  // this filter exists for, and it is silent.
  const s = emptyStream();
  applyDelta(A, s, delta({ id: "ai-1", data: ev({ type: "content_block_delta", delta: { type: "text_delta", text: "mine" } }) }), "ai-1");
  const out = applyDelta(
    A,
    s,
    delta({ id: "ai-2", data: ev({ type: "content_block_delta", delta: { type: "text_delta", text: "THEIRS" } }) }),
    "ai-1",
  );
  assert.equal(out.kind, "ignore");
  const done = applyDelta(A, s, delta({ done: true }), "ai-1");
  assert.equal(done.kind === "done" && done.response.text, "mine", "another call's text leaked in");
});

test("⚠ a foreign `done` must not finish OUR stream early", () => {
  const s = emptyStream();
  applyDelta(A, s, delta({ data: ev({ type: "content_block_delta", delta: { type: "text_delta", text: "half" } }) }), "ai-1");
  assert.equal(applyDelta(A, s, delta({ id: "ai-9", done: true }), "ai-1").kind, "ignore");
});

test("⚠ an unparseable frame is SKIPPED, not fatal — a keep-alive must not lose a finished answer", () => {
  const s = emptyStream();
  applyDelta(A, s, delta({ data: ev({ type: "content_block_delta", delta: { type: "text_delta", text: "kept" } }) }), "ai-1");
  assert.equal(applyDelta(A, s, delta({ data: "ping" }), "ai-1").kind, "ignore");
  const done = applyDelta(A, s, delta({ done: true }), "ai-1");
  assert.equal(done.kind === "done" && done.response.text, "kept");
});

test("an error arriving mid-stream is reported with the provider's own message", () => {
  const s = emptyStream();
  const out = applyDelta(A, s, delta({ error: "The AI provider returned 401: bad key", done: true }), "ai-1");
  assert.equal(out.kind, "error");
  assert.match(out.kind === "error" ? out.message : "", /401/);
});

test("⚠ a tool call fragmented across deltas is parsed ONCE, at content_block_stop", () => {
  const s = emptyStream();
  const feed = (o: Record<string, unknown>) => applyDelta(A, s, delta({ data: ev(o) }), "ai-1");
  feed({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "markup.list" } });
  // Split mid-key AND mid-value: parsing any fragment alone throws.
  feed({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"pa' } });
  feed({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: 'ge":' } });
  feed({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "3}" } });
  feed({ type: "content_block_stop", index: 0 });
  feed({ type: "message_delta", delta: { stop_reason: "tool_use" } });
  const done = applyDelta(A, s, delta({ done: true }), "ai-1");
  assert.equal(done.kind, "done");
  const calls = done.kind === "done" ? done.response.toolCalls : [];
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "markup.list");
  assert.deepEqual(calls[0].input, { page: 3 });
});

test("⚠ installing the host is a NO-OP without a Tauri runtime, and says so by returning false", () => {
  setAiHost(null);
  assert.equal(installTauriAiHost(), false);
  assert.equal(aiHost(), null, "a browser must not get a transport that cannot work");
});

test("⚠ aiKeyPresent answers false rather than throwing when there is no runtime", async () => {
  // It gates UI. Throwing here would take a panel down on the dev server.
  assert.equal(await aiKeyPresent(), false);
});

test("⚠⚠ THE CROSS-LANGUAGE SEAM: the exact payloads Rust emits assemble into the right answer", () => {
  // ⚠ These six strings are the output of `drain_sse` in
  // `src-tauri/src/ai/mod.rs` for the transcript in
  // `a_realistic_transcript_survives_being_chunked_anywhere` — the Rust test
  // asserts they come out of the framer, this one asserts the adapter can read
  // them. Each half passes on its own while the seam is broken: Rust could
  // start emitting `data: {…}` with the prefix left on, or leave a `\r`, and
  // only a fixture shared across both would notice. **Change one, change the
  // other.**
  const fromRust = [
    '{"type":"message_start"}',
    '{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1","name":"markup.list"}}',
    '{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"pa"}}',
    '{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"ge\\":1}"}}',
    '{"type":"content_block_stop","index":0}',
    '{"type":"message_delta","delta":{"stop_reason":"tool_use"}}',
  ];

  const s = emptyStream();
  for (const data of fromRust) {
    const out = applyDelta(A, s, delta({ data }), "ai-1");
    assert.equal(out.kind, "applied", `the adapter could not read a frame Rust emits: ${data}`);
  }
  const done = applyDelta(A, s, delta({ done: true }), "ai-1");
  assert.equal(done.kind, "done");
  const res = done.kind === "done" ? done.response : null;
  assert.equal(res?.stopReason, "tool_use");
  assert.equal(res?.toolCalls.length, 1);
  assert.equal(res?.toolCalls[0].name, "markup.list");
  // The two fragments Rust delivered separately, parsed once, into one object.
  assert.deepEqual(res?.toolCalls[0].input, { page: 1 });
});

/**
 * ⚠⚠⚠ A FRAME THAT IS VALID JSON BUT NOT AN OBJECT MUST NOT REACH AN ADAPTER.
 *
 * `JSON.parse` succeeds on `null`, `"str"`, `42` and `[…]`; the `catch` beside it
 * only covers text that is not JSON at all. Measured 2026-08-31: handing `null`
 * to an adapter throws a TypeError on the first property read, in ALL THREE
 * (`Cannot read properties of null (reading 'type' / 'error')`).
 *
 * ⚠⚠ AND A THROW HERE IS WORSE THAN A WRONG ANSWER. It happens inside the
 * `ai://delta` listener, where nothing resolves or rejects the turn's promise —
 * so the turn HANGS on "Working…" for ever, recording nothing in either
 * direction. Rule 73's hazard reached through a provider's frame instead of a
 * user's file.
 *
 * ⚠ Each case names ITSELF on failure. That is not decoration: a mutation whose
 * failure names nothing is how Record 08 found a third outcome neither of us had
 * enumerated — the absence of a name was the signal.
 */
for (const [name, payload] of [
  ["null", "null"],
  ["a bare string", '"hello"'],
  ["a bare number", "42"],
  ["an array", "[1,2,3]"],
] as const) {
  test(`⚠⚠ applyDelta ignores a valid-JSON non-object frame: ${name}`, () => {
    const state = anthropicAdapter.emptyStream();
    const ev: DeltaEvent = { id: "x", data: payload, done: false, error: null };
    let out;
    try {
      out = applyDelta(anthropicAdapter, state, ev, "x");
    } catch (e) {
      assert.fail(
        `${name}: applyDelta THREW (${(e as Error).message}) instead of ignoring the frame — ` +
          `inside the delta listener this hangs the turn for ever rather than failing it`,
      );
    }
    assert.equal(out.kind, "ignore", `${name}: must be ignored, never folded into adapter state`);
  });
}

/**
 * ⚠ THE CONTROL. Without it the four above pass against an `applyDelta` that
 * ignores EVERY frame — which would break every working turn while looking
 * exactly like a fix.
 */
test("⚠ the control — an ordinary object frame is still applied, not ignored", () => {
  const state = anthropicAdapter.emptyStream();
  const out = applyDelta(
    anthropicAdapter,
    state,
    { id: "x", data: JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } }), done: false, error: null },
    "x",
  );
  assert.equal(out.kind, "applied", "a real frame must still be applied — otherwise every turn is empty");
});

/* ── The desktop half of the truncated-stream defect ─────────────────────── */

/**
 * ⚠⚠⚠ RULE 47 — A FIX APPLIED TO ONE PATH IS NOT APPLIED TO ITS TWIN. The
 * truncated-stream defect was measured against the BROWSER drain; this is the
 * desktop path, where the same shortened answer comes back as `end_turn` because
 * `done` arrives with nothing said about the bytes left on the wire.
 *
 * ⚠ Rust reports the tail on the `done` event rather than through `error`: an
 * error REJECTS the turn, which would throw away the text that did arrive. The
 * whole point is that a shortened answer is shown AND labelled, not lost.
 */

test("⚠⚠ a done delta carrying a truncated tail ends the turn as an error, not end_turn", () => {
  const s = emptyStream();
  applyDelta(A, s, delta({ data: ev({ type: "content_block_delta", delta: { type: "text_delta", text: "Twelve " } }) }), "ai-1");
  const out = applyDelta(A, s, delta({ done: true, truncated: 'data: {"type":"content_bl' }), "ai-1");
  assert.equal(out.kind, "done", "the turn must still SETTLE — a truncation is not a rejection");
  if (out.kind !== "done") return;
  assert.equal(
    out.response.stopReason,
    "error",
    "the desktop path reported end_turn over a stream that died mid-frame",
  );
  assert.equal(out.response.text, "Twelve ", "the text that arrived must survive");
  assert.match(out.response.message ?? "", /INCOMPLETE/);
  assert.match(out.response.message ?? "", /content_bl/, "the offending bytes are the diagnosis");
});

test("⚠ THE CONTROL — a done delta with no tail is still an ordinary finish", () => {
  const s = emptyStream();
  applyDelta(A, s, delta({ data: ev({ type: "content_block_delta", delta: { type: "text_delta", text: "Twelve " } }) }), "ai-1");
  applyDelta(A, s, delta({ data: ev({ type: "message_delta", delta: { stop_reason: "end_turn" } }) }), "ai-1");
  const out = applyDelta(A, s, delta({ done: true }), "ai-1");
  assert.equal(out.kind, "done");
  if (out.kind !== "done") return;
  assert.equal(out.response.stopReason, "end_turn", "an ordinary turn must not be called truncated");
});

/**
 * ⚠⚠ An OLDER binary paired with newer TypeScript sends no `truncated` field at
 * all. `undefined` must mean "nothing to report", not a crash inside the stream
 * listener — where nothing resolves or rejects the turn's promise and the panel
 * spins on "Working…" for ever. That hang is the failure this file already
 * carries two other guards against.
 */
test("⚠ a done delta from a binary that predates the field is not a truncation", () => {
  const s = emptyStream();
  const legacy = { id: "ai-1", data: null, done: true, error: null } as DeltaEvent;
  const out = applyDelta(A, s, legacy, "ai-1");
  assert.equal(out.kind, "done");
  if (out.kind !== "done") return;
  assert.notEqual(out.response.stopReason, "error");
});

test("makeSend rejects immediately when abortSignal is already aborted", async () => {
  let listenCalls = 0;
  let invokeCalls = 0;
  const send = makeSend({
    listen: async () => {
      listenCalls++;
      return () => {};
    },
    invoke: async () => {
      invokeCalls++;
      return undefined as never;
    },
  });
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      send(
        { model: "m", system: [], messages: [], tools: [], maxTokens: 100 },
        { provider: "anthropic", baseUrl: "https://example.invalid", abortSignal: ac.signal },
      ),
    /Request cancelled\./,
  );
  assert.equal(listenCalls, 0);
  assert.equal(invokeCalls, 0);
});

test("makeSend invokes ai_cancel_request with matching id when aborted mid-stream", async () => {
  const invokes: { cmd: string; args: Record<string, unknown> }[] = [];
  const send = makeSend({
    listen: async () => () => {},
    invoke: async (cmd, args) => {
      invokes.push({ cmd, args: (args ?? {}) as Record<string, unknown> });
      if (cmd === "ai_chat_stream") {
        await new Promise(() => {});
      }
      return true as never;
    },
  });
  const ac = new AbortController();
  const promise = send(
    { model: "m", system: [], messages: [], tools: [], maxTokens: 100 },
    { provider: "anthropic", baseUrl: "https://example.invalid", abortSignal: ac.signal },
  );
  await new Promise((r) => setTimeout(r, 10));
  ac.abort();
  await assert.rejects(() => promise, /Request cancelled\./);
  const streamCall = invokes.find((c) => c.cmd === "ai_chat_stream");
  const cancelCall = invokes.find((c) => c.cmd === "ai_cancel_request");
  assert.ok(streamCall && cancelCall, "expected both ai_chat_stream and ai_cancel_request");
  assert.equal(cancelCall.args.id, streamCall.args.id);
});
