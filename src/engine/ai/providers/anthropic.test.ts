import { test } from "node:test";
import assert from "node:assert/strict";
import { conductor } from "../../conductor/conductor.ts";
import { registerConductorActions } from "../../conductor/actions.ts";
import {
  ANTHROPIC_VERSION,
  anthropicHeaders,
  applyStreamEvent,
  buildRequest,
  emptyStream,
  finishStream,
  parseResponse,
  parseToolInput,
} from "./anthropic.ts";
import type { ChatRequest } from "../gateway.ts";

/**
 * The Anthropic adapter, against `spec_hard.md` §H1.2a's six rules.
 *
 * ⚠ Every one of these is testable WITHOUT a key, because the adapter shapes
 * and parses rather than sends (§H1.2 puts the HTTP in Rust). §H1.2b notes that
 * each adapter "needs a live key to verify" — that is true of the wire, not of
 * the shaping, and the shaping is where the six bugs live.
 */

let registered = false;
const ensure = () => {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
};

const req = (over: Partial<ChatRequest> = {}): ChatRequest => {
  ensure();
  return {
    model: "claude-opus-5",
    system: [{ type: "text", text: "You audit construction drawings.", cache: true }],
    messages: [{ role: "user", content: [{ type: "text", text: "How many clouds on sheet A-101?" }] }],
    tools: conductor.manifest(),
    maxTokens: 32000,
    effort: "high",
    ...over,
  };
};

// ── Rule 2: stream, always ───────────────────────────────────────────────

test("⚠⚠ rule 2 — the request ALWAYS streams; there is no non-streaming path", () => {
  // max_tokens above ~16k risks an HTTP timeout non-streaming, and a Doc
  // Explainer summarising a sheet exceeds that. Making it optional would put
  // the timeout on exactly the long answers worth having.
  assert.equal(buildRequest(req()).stream, true);
  assert.equal(buildRequest(req({ maxTokens: 512 })).stream, true, "even a tiny request streams");
});

// ── Rule 4: effort, never budget_tokens ──────────────────────────────────

test("⚠⚠ rule 4 — depth is output_config.effort; budget_tokens is NEVER sent (it 400s)", () => {
  const body = buildRequest(req({ effort: "high" }));
  assert.deepEqual(body.output_config, { effort: "high" });
  const json = JSON.stringify(body);
  assert.ok(!json.includes("budget_tokens"), "budget_tokens is rejected with a 400");
  assert.ok(!json.includes("thinking"), "thinking is adaptive by default on claude-opus-5");
});

test("rule 4 — max_tokens is sent as given, and caps thinking PLUS text", () => {
  assert.equal(buildRequest(req({ maxTokens: 32000 })).max_tokens, 32000);
  // low effort for the Markup Auditor's mechanical passes.
  assert.deepEqual(buildRequest(req({ effort: "low" })).output_config, { effort: "low" });
});

test("effort is omitted entirely when not set, rather than guessed", () => {
  const body = buildRequest(req({ effort: undefined }));
  assert.equal("output_config" in body, false);
});

// ── Rule 3: the cache marker ─────────────────────────────────────────────

test("⚠ rule 3 — a cached system block carries cache_control: ephemeral", () => {
  const body = buildRequest(req()) as { system: Record<string, unknown>[] };
  assert.deepEqual(body.system[0].cache_control, { type: "ephemeral" });
});

test("⚠⚠ rule 3 — a VOLATILE cached prefix is refused before the body is built", () => {
  assert.throws(
    () => buildRequest(req({ system: [{ type: "text", text: "As of 2026-07-28T11:04", cache: true }] })),
    /ISO timestamp/,
  );
});

test("an uncached system block carries no cache_control", () => {
  const body = buildRequest(req({ system: [{ type: "text", text: "hello" }] })) as {
    system: Record<string, unknown>[];
  };
  assert.equal("cache_control" in body.system[0], false);
});

// ── Rule 1, through the adapter ──────────────────────────────────────────

test("rule 1 — the body's tools are the conductor manifest with strict:true", () => {
  ensure();
  const body = buildRequest(req()) as { tools: { name: string; strict: boolean }[] };
  assert.equal(body.tools.length, conductor.manifest().length);
  assert.ok(body.tools.every((t) => t.strict === true));
});

test("headers carry the version the API requires", () => {
  assert.equal(anthropicHeaders()["anthropic-version"], ANTHROPIC_VERSION);
  assert.equal(ANTHROPIC_VERSION, "2023-06-01");
  // ⚠ The key is NOT here — Rust fills it in, and it never returns to TS.
  assert.ok(!("x-api-key" in anthropicHeaders()));
});

// ── Rule 5: refusal, before content is read ──────────────────────────────

test("⚠⚠ rule 5 — a refusal is handled BEFORE content, and does not throw", () => {
  // It arrives as a normal HTTP 200 with empty or partial content; code that
  // indexes content[0] crashes on it.
  const r = parseResponse({ stop_reason: "refusal", content: [] });
  assert.equal(r.stopReason, "refusal");
  assert.equal(r.toolCalls.length, 0);
  assert.ok(r.message && r.message.length > 30, "a refusal must carry something to show the user");
  assert.match(r.message, /declined/);
  assert.match(r.message, /Nothing was run/, "the user must know no action was taken");
});

test("⚠ a refusal with MISSING content does not throw either", () => {
  assert.doesNotThrow(() => parseResponse({ stop_reason: "refusal" }));
  assert.equal(parseResponse({ stop_reason: "refusal" }).stopReason, "refusal");
});

test("a provider error is surfaced as a message, not an exception", () => {
  const r = parseResponse({ error: { message: "overloaded_error" } });
  assert.equal(r.stopReason, "error");
  assert.equal(r.message, "overloaded_error");
});

// ── Rule 6: parse tool input, never string-match ─────────────────────────

test("⚠⚠ rule 6 — a tool call's input is PARSED, and survives AEC strings intact", () => {
  // "Never string-match a tool call's serialized input — escaping of Unicode
  // and forward slashes varies, and a drawing is full of A-101 and DETAIL.A."
  const r = parseResponse({
    stop_reason: "tool_use",
    content: [
      { type: "tool_use", id: "t1", name: "markup.list", input: { sheet: "A-101", detail: "DETAIL.A" } },
    ],
  });
  assert.equal(r.toolCalls[0].input.sheet, "A-101");
  assert.equal(r.toolCalls[0].input.detail, "DETAIL.A");
});

test("⚠ an input arriving as JSON TEXT is parsed once, not string-matched", () => {
  assert.deepEqual(parseToolInput('{"sheet":"A-101","n":3}'), { sheet: "A-101", n: 3 });
  // Escaped forward slashes and unicode survive.
  assert.deepEqual(parseToolInput('{"path":"\\/tmp\\/a.pdf","note":"\\u00e9"}'), {
    path: "/tmp/a.pdf",
    note: "é",
  });
});

test("⚠ an unparseable input yields {} so Zod reports it, rather than a guess", () => {
  // A half-matched argument silently reaching a document is worse than a
  // precise validation failure at the edge.
  assert.deepEqual(parseToolInput('{"sheet":"A-1'), {});
  assert.deepEqual(parseToolInput("[1,2,3]"), {}, "an array is not a params object");
  assert.deepEqual(parseToolInput(null), {});
  assert.deepEqual(parseToolInput(""), {}, "an empty accumulation is a no-argument call");
});

// ── Stop reasons ─────────────────────────────────────────────────────────

test("⚠ a message carrying tool calls is a TOOL turn even if labelled otherwise", () => {
  // The loop must continue rather than stop.
  const r = parseResponse({
    stop_reason: "something_new",
    content: [{ type: "tool_use", id: "t", name: "doc.list", input: {} }],
  });
  assert.equal(r.stopReason, "tool_use");
});

test("end_turn, stop_sequence and max_tokens map through", () => {
  assert.equal(parseResponse({ stop_reason: "end_turn", content: [] }).stopReason, "end_turn");
  assert.equal(parseResponse({ stop_reason: "stop_sequence", content: [] }).stopReason, "end_turn");
  assert.equal(parseResponse({ stop_reason: "max_tokens", content: [] }).stopReason, "max_tokens");
});

test("text blocks are concatenated in order", () => {
  const r = parseResponse({
    stop_reason: "end_turn",
    content: [
      { type: "text", text: "Sheet A-101 " },
      { type: "text", text: "has 12 clouds." },
    ],
  });
  assert.equal(r.text, "Sheet A-101 has 12 clouds.");
});

test("usage is reported, including the cache read that proves rule 3 worked", () => {
  const r = parseResponse({
    stop_reason: "end_turn",
    content: [],
    usage: { input_tokens: 40, output_tokens: 7, cache_read_input_tokens: 9100 },
  });
  assert.deepEqual(r.usage, { input: 40, output: 7, cacheRead: 9100 });
});

// ── Streaming (rule 2's other half) ──────────────────────────────────────

test("⚠⚠ a streamed tool call is concatenated across events and parsed ONCE at the end", () => {
  // input_json_delta fragments the arguments. Parsing a fragment produces
  // either an exception or, worse, a valid-looking object built from half the
  // arguments — which would then reach a real document.
  let s = emptyStream();
  s = applyStreamEvent(s, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "markup.list" } });
  for (const frag of ['{"sh', 'eet":"A-1', '01","page"', ":3}"]) {
    s = applyStreamEvent(s, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: frag } });
  }
  // Mid-stream, nothing has been emitted yet.
  assert.equal(s.done.length, 0, "a partial tool call must not be delivered");
  s = applyStreamEvent(s, { type: "content_block_stop", index: 0 });
  assert.equal(s.done.length, 1);
  assert.deepEqual(s.done[0].input, { sheet: "A-101", page: 3 });
});

test("streamed text accumulates, and the finished response reports tool_use", () => {
  let s = emptyStream();
  s = applyStreamEvent(s, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Checking " } });
  s = applyStreamEvent(s, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "sheet A-101…" } });
  s = applyStreamEvent(s, { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t", name: "doc.list" } });
  s = applyStreamEvent(s, { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{}" } });
  s = applyStreamEvent(s, { type: "content_block_stop", index: 1 });
  s = applyStreamEvent(s, { type: "message_delta", delta: { stop_reason: "tool_use" } });
  const r = finishStream(s);
  assert.equal(r.text, "Checking sheet A-101…");
  assert.equal(r.stopReason, "tool_use");
  assert.equal(r.toolCalls[0].name, "doc.list");
});

test("⚠ TWO concurrent tool blocks do not mix their arguments", () => {
  // They interleave by `index`; keying on anything else merges them.
  let s = emptyStream();
  s = applyStreamEvent(s, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "a", name: "one" } });
  s = applyStreamEvent(s, { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "b", name: "two" } });
  s = applyStreamEvent(s, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"x":1}' } });
  s = applyStreamEvent(s, { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"y":2}' } });
  s = applyStreamEvent(s, { type: "content_block_stop", index: 1 });
  s = applyStreamEvent(s, { type: "content_block_stop", index: 0 });
  const by = Object.fromEntries(s.done.map((t) => [t.name, t.input]));
  assert.deepEqual(by.one, { x: 1 });
  assert.deepEqual(by.two, { y: 2 });
});

test("⚠ a refusal seen mid-stream still ends as a refusal, not an empty answer", () => {
  let s = emptyStream();
  s = applyStreamEvent(s, { type: "message_delta", delta: { stop_reason: "refusal" } });
  const r = finishStream(s);
  assert.equal(r.stopReason, "refusal");
  assert.ok(r.message);
});
