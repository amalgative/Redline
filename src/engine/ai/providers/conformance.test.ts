import { test } from "node:test";
import assert from "node:assert/strict";
import type { ActionTool } from "../../conductor/conductor.ts";
import type { ChatRequest } from "../gateway.ts";
import { ADAPTER_FOR, type ProviderId } from "../gateway.ts";
import { adapterFor, allAdapters } from "./registry.ts";
import {
  OPENAI_NAME_RE,
  assertInjective,
  decodeToolName,
  encodeToolName,
  type ProviderAdapter,
} from "./adapter.ts";

/**
 * §H1.2b's conformance suite: **one suite, run against every adapter**.
 *
 * > *"One conformance test suite, run against every adapter: same prompt, same
 * > tool manifest, assert a tool call comes back parsed and a stream
 * > terminates. Without it, adapter five regresses adapter two silently."*
 *
 * ⚠ Every test below is a `for (const a of allAdapters())` loop on purpose. A
 * per-adapter test file lets adapter three quietly stop doing something adapters
 * one and two still do, which is exactly the failure §H1.2b names — and it is
 * invisible, because each file goes on passing.
 *
 * ⚠ These assert the SHAPING, not the wire. §H1.2b says each adapter "needs a
 * live key to verify"; that is true of the wire and false of the shaping, and
 * the shaping is where the bugs live. Nothing here has spoken to a provider.
 */

const TOOLS: ActionTool[] = [
  {
    name: "markup.list",
    title: "List markups",
    description: "MARKUP_LIST: every markup on the document. Call this when the user asks what is on a sheet.",
    kind: "read",
    inputSchema: { type: "object", properties: { page: { type: "integer" } } },
  },
  {
    name: "markup.draw",
    title: "Draw a markup",
    description: "MARKUP_DRAW: draw a shape. Call this when the user asks for something to be drawn.",
    kind: "mutate",
    inputSchema: { type: "object", properties: { type: { type: "string" } }, required: ["type"] },
  },
];

const REQ: ChatRequest = {
  model: "test-model",
  system: [{ type: "text", text: "You audit drawings.", cache: true }],
  messages: [{ role: "user", content: [{ type: "text", text: "What is on this sheet?" }] }],
  tools: TOOLS,
  maxTokens: 8192,
  effort: "high",
};

const each = (name: string, fn: (a: ProviderAdapter) => void) =>
  test(name, () => {
    for (const a of allAdapters()) {
      try {
        fn(a);
      } catch (e) {
        // ⚠ Name the adapter. Without this, a failure in a three-adapter loop
        // reports an assertion with no clue which provider broke.
        (e as Error).message = `[${a.id}] ${(e as Error).message}`;
        throw e;
      }
    }
  });

// ── The suite ────────────────────────────────────────────────────────────

test("⚠ the suite is not vacuous — all three adapters are present and distinct", () => {
  const ids = allAdapters().map((a) => a.id);
  assert.deepEqual([...ids].sort(), ["anthropic", "gemini", "openai"]);
  assert.equal(new Set(ids).size, 3);
});

test("⚠ every one of the SIX providers resolves to an adapter (§H1.2b)", () => {
  // "Three genuinely distinct adapters (Anthropic, OpenAI-shaped, Gemini) cover
  // all six entries." A provider with no adapter is a config the user can pick
  // and nothing can serve.
  for (const p of Object.keys(ADAPTER_FOR) as ProviderId[]) {
    const a = adapterFor(p);
    assert.ok(a, `${p} resolves to no adapter`);
    assert.equal(a.id, ADAPTER_FOR[p]);
  }
});

each("every adapter produces a non-empty POST path", (a) => {
  const p = a.path(REQ);
  assert.ok(p.startsWith("/"), `path must be rooted: ${p}`);
  // ⚠ Rust refuses a path that could change the destination host; an adapter
  // that produced one would be refused at the boundary rather than here.
  assert.ok(!p.includes("://") && !p.startsWith("//"), `path must not re-host: ${p}`);
});

each("every adapter carries the model, the budget, the tools and the system prompt", (a) => {
  const body = JSON.stringify(a.buildRequest(REQ));
  // ⚠ Model in the BODY **or the PATH** — Gemini puts it in the path
  // (`/v1beta/models/{model}:streamGenerateContent`) and the other two in the
  // body. This assertion first demanded the body and failed Gemini for being
  // correct; the adapter was right and the test was wrong.
  assert.ok(
    body.includes("test-model") || a.path(REQ).includes("test-model"),
    "the model reaches neither the body nor the path",
  );
  assert.ok(body.includes("8192"), "the token budget was lost");
  assert.ok(body.includes("markup"), "the tool list was lost");
  assert.ok(body.includes("You audit drawings."), "the system prompt was lost");
});

each("⚠ every adapter STREAMS — a non-streaming path is not offered (rule 2)", (a) => {
  // Anthropic and OpenAI say so in the body; Gemini says so in the path
  // (`:streamGenerateContent`). All three must, or a long answer times out on
  // exactly the requests worth having.
  const body = JSON.stringify(a.buildRequest(REQ));
  const streams = body.includes('"stream":true') || a.path(REQ).includes("streamGenerateContent");
  assert.ok(streams, "this adapter does not stream");
});

each("⚠⚠ a TOOL CALL comes back PARSED, not as a string (§H1.2a rule 6)", (a) => {
  const res = a.parseResponse(TOOL_CALL_RESPONSE[a.id]);
  assert.equal(res.stopReason, "tool_use", "a tool call must stop the turn for tools");
  assert.equal(res.toolCalls.length, 1);
  const call = res.toolCalls[0];
  assert.equal(call.name, "markup.draw", "the action name did not survive the round trip");
  // ⚠ An OBJECT. A string here means the loop hands a string to Zod, which
  // rejects it — after a round trip has already been spent.
  assert.equal(typeof call.input, "object");
  assert.deepEqual(call.input, { type: "rectangle", page: 2 });
});

each("⚠⚠ a STREAM terminates, and a fragmented tool call is parsed ONCE at the end", (a) => {
  let s = a.emptyStream();
  for (const ev of TOOL_CALL_STREAM[a.id]) s = a.applyStreamEvent(s, ev);
  const res = a.finishStream(s);
  assert.equal(res.stopReason, "tool_use");
  assert.equal(res.toolCalls.length, 1, "the streamed tool call was lost");
  assert.equal(res.toolCalls[0].name, "markup.draw");
  // The fragments must reassemble into the whole object — parsing any single
  // fragment produces either an exception or half the arguments.
  assert.deepEqual(res.toolCalls[0].input, { type: "rectangle", page: 2 });
});

each("a streamed TEXT answer accumulates in order", (a) => {
  let s = a.emptyStream();
  for (const ev of TEXT_STREAM[a.id]) s = a.applyStreamEvent(s, ev);
  const res = a.finishStream(s);
  assert.equal(res.text, "Twelve clouds.");
  assert.equal(res.stopReason, "end_turn");
  assert.equal(res.toolCalls.length, 0);
});

each("⚠ a REFUSAL is a result with a message, never an exception (§H1.2a rule 5)", (a) => {
  // "It arrives as a normal HTTP 200 with empty or partial content; code that
  // indexes content[0] crashes on it. Surface it as a panel message."
  const res = a.parseResponse(REFUSAL_RESPONSE[a.id]);
  assert.equal(res.stopReason, "refusal");
  assert.ok(res.message && res.message.length > 10, "a refusal must say something showable");
  assert.equal(res.toolCalls.length, 0);
});

each("⚠ an EMPTY response does not throw — it reports end_turn with no text", (a) => {
  // The shape that crashes naive parsers: no candidates, no choices, no content.
  const res = a.parseResponse({});
  assert.equal(res.text, "");
  assert.deepEqual(res.toolCalls, []);
  assert.ok(["end_turn", "error", "refusal"].includes(res.stopReason), res.stopReason);
});

each("⚠⚠ a provider ERROR returned as HTTP 200 is REPORTED, not read as an empty answer", (a) => {
  // Ollama and LM Studio both do this for an unknown model, and Gemini for a
  // bad key. An empty answer is indistinguishable from a model with nothing to
  // say (§H1.2b).
  //
  // ⚠ This assertion was `["error","end_turn"].includes(...)` with the message
  // checked only IF the reason was `error` — which passes when the error is
  // ignored. A mutant that dropped OpenAI's whole error branch SURVIVED it.
  // Anthropic is exempted BY NAME rather than by loosening the assertion: its
  // errors arrive as HTTP status codes, which Rust turns into a rejection
  // before this layer sees anything.
  if (a.id === "anthropic") return;
  const res = a.parseResponse(ERROR_RESPONSE[a.id]);
  assert.equal(res.stopReason, "error", "a 200-with-error body must be reported as an error");
  assert.ok(res.message && res.message.length > 0, "an error must carry its message");
});

each("⚠ hitting the token cap reports max_tokens, not a clean finish", (a) => {
  // A truncated answer that claims `end_turn` is a wrong answer presented as a
  // complete one.
  const res = a.parseResponse(MAX_TOKENS_RESPONSE[a.id]);
  assert.equal(res.stopReason, "max_tokens");
});

each("⚠⚠ the parsed call id is what THIS provider needs echoed back", (a) => {
  // `agent.ts` echoes `call.id` verbatim into the tool result, so the id an
  // adapter puts there IS the addressing scheme. Gemini matches a
  // functionResponse to its call BY NAME and issues no id at all; a mismatch
  // orphans the result — the model sees a response to a function it never
  // called, and nothing errors.
  //
  // ⚠ Asserted on `parseResponse` directly. It was briefly asserted through a
  // `toolResultIdFor` helper, and a mutant that made Gemini invent an id
  // SURVIVED — because the helper recomputed the right answer from `name`
  // whatever `parseResponse` had produced. The helper is gone.
  const call = a.parseResponse(TOOL_CALL_RESPONSE[a.id]).toolCalls[0];
  assert.ok(call.id, "a tool result needs something to address");
  if (a.id === "gemini") {
    assert.equal(call.id, call.name, "Gemini addresses results by name, so the id must BE the name");
  }
});

each("a round trip survives being echoed back as history", (a) => {
  // The loop pushes the assistant's own turn back, then the results. Both must
  // shape without throwing, or the SECOND step of every multi-tool turn fails.
  const call = a.parseResponse(TOOL_CALL_RESPONSE[a.id]).toolCalls[0];
  const body = a.buildRequest({
    ...REQ,
    messages: [
      ...REQ.messages,
      { role: "assistant", content: [call] },
      {
        role: "user",
        content: [
          // ⚠ `call.id` verbatim — exactly what `agent.ts` does. Anything
          // cleverer here would test a path production does not take.
          { type: "tool_result", toolUseId: call.id, content: '{"ok":true}' },
        ],
      },
    ],
  });
  const json = JSON.stringify(body);
  assert.ok(json.includes("markup"), "the echoed tool call was lost");
  assert.ok(json.includes("ok"), "the tool result was lost");
  // ⚠ The ASSISTANT ROLE, which each wire format names differently. A mutant
  // that sent Gemini `user` for the assistant's own turn survived this test
  // until the role was checked: the conversation still round-trips structurally
  // while the model is told it said what it actually heard.
  if (a.id === "gemini") {
    assert.ok(json.includes('"role":"model"'), "Gemini's assistant role must be `model`");
    assert.ok(!json.includes('"role":"assistant"'), "Gemini rejects `assistant` outright");
  } else {
    assert.ok(json.includes('"role":"assistant"'), "the assistant turn lost its role");
  }
});

each("⚠⚠ TWO CONCURRENT streamed tool calls do not merge into one", (a) => {
  // ⚠ The single-call stream test above passes even if fragments are keyed by
  // nothing at all — every fragment belongs to index 0. A mutant that replaced
  // OpenAI's `index` with a constant SURVIVED it. This is the case that makes
  // the keying load-bearing, and it is a case models hit constantly: two tool
  // calls in one turn.
  //
  // ⚠ The failure is SILENT. The fragments concatenate into one syntactically
  // valid JSON object built from two different calls' arguments — plausible
  // parameters, wrong action, no error.
  let s = a.emptyStream();
  for (const ev of TWO_CALL_STREAM[a.id]) s = a.applyStreamEvent(s, ev);
  const res = a.finishStream(s);
  assert.equal(res.toolCalls.length, 2, "two concurrent calls collapsed into one");
  assert.deepEqual(
    res.toolCalls.map((c) => c.name),
    ["markup.draw", "markup.list"],
    "the calls arrived in the wrong order or with the wrong names",
  );
  assert.deepEqual(res.toolCalls[0].input, { type: "rectangle" });
  assert.deepEqual(res.toolCalls[1].input, { page: 7 });
});

each("⚠⚠ provider metadata on a tool call SURVIVES being echoed back", (a) => {
  // ⚠⚠ FOUND AGAINST THE LIVE API, and unfindable without it. Gemini attaches a
  // `thoughtSignature` to a `functionCall` part and rejects the NEXT request
  // 400 without it — *"Function call is missing a thought_signature in
  // functionCall parts."* Every shaping test passed while step TWO of every
  // tool turn failed on the wire, so the loop could call a tool once and never
  // use its result.
  const call = a.parseResponse(TOOL_CALL_RESPONSE[a.id]).toolCalls[0];
  const echoed = JSON.stringify(
    a.buildRequest({ ...REQ, messages: [...REQ.messages, { role: "assistant", content: [call] }] }),
  );

  if (a.id === "gemini") {
    assert.ok(call.meta, "Gemini must capture the part's provider metadata");
    assert.equal(call.meta?.thoughtSignature, "SIG-OPAQUE-123");
    assert.ok(echoed.includes("SIG-OPAQUE-123"), "the signature was dropped — the next request 400s");
    assert.ok(echoed.includes("gem-1"), "Gemini's own call id was dropped");
  } else {
    // ⚠ The other two have no such token. Asserted rather than skipped, so an
    // adapter that starts inventing metadata is noticed.
    assert.equal(call.meta, undefined, `${a.id} invented provider metadata`);
  }
});

// ── Per-provider fixtures ────────────────────────────────────────────────
//
// ⚠ Realistic response shapes, one per adapter. They differ because the WIRE
// differs — that is the whole point of the seam — but every assertion above is
// identical across all three.

type ById<T> = Record<ProviderAdapter["id"], T>;

const TOOL_CALL_RESPONSE: ById<unknown> = {
  anthropic: {
    stop_reason: "tool_use",
    content: [{ type: "tool_use", id: "toolu_1", name: "markup.draw", input: { type: "rectangle", page: 2 } }],
  },
  openai: {
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          // ⚠ The dot is encoded — OpenAI rejects `markup.draw` outright — and
          // `arguments` is a STRING even for an object schema.
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "markup__draw", arguments: '{"type":"rectangle","page":2}' } },
          ],
        },
      },
    ],
  },
  gemini: {
    candidates: [
      {
        finishReason: "STOP",
        content: {
          parts: [
            {
              // ⚠ Shaped like the LIVE response: `functionCall` carries an `id`,
              // and `thoughtSignature` is its SIBLING on the part.
              functionCall: { name: "markup.draw", args: { type: "rectangle", page: 2 }, id: "gem-1" },
              thoughtSignature: "SIG-OPAQUE-123",
            },
          ],
        },
      },
    ],
  },
};

const TOOL_CALL_STREAM: ById<Record<string, unknown>[]> = {
  anthropic: [
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "markup.draw" } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"type":"rect' } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: 'angle","page":2}' } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
  ],
  openai: [
    // ⚠ The id arrives on the FIRST fragment only; later ones carry `index`
    // alone. Keying by id would drop everything after the first.
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "markup__draw", arguments: '{"type":"rect' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'angle","page":2}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ],
  gemini: [
    // ⚠ Gemini sends whole candidates: the call arrives complete in one chunk.
    {
      candidates: [
        { content: { parts: [{ functionCall: { name: "markup.draw", args: { type: "rectangle", page: 2 } } }] } },
      ],
    },
    { candidates: [{ finishReason: "STOP", content: { parts: [] } }] },
  ],
};

const TEXT_STREAM: ById<Record<string, unknown>[]> = {
  anthropic: [
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Twelve " } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "clouds." } },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
  ],
  openai: [
    { choices: [{ delta: { content: "Twelve " } }] },
    { choices: [{ delta: { content: "clouds." } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
  ],
  gemini: [
    { candidates: [{ content: { parts: [{ text: "Twelve " }] } }] },
    { candidates: [{ content: { parts: [{ text: "clouds." }] } }] },
    { candidates: [{ finishReason: "STOP", content: { parts: [] } }] },
  ],
};

const REFUSAL_RESPONSE: ById<unknown> = {
  anthropic: { stop_reason: "refusal" },
  openai: { choices: [{ finish_reason: "content_filter", message: { content: "" } }] },
  gemini: { candidates: [{ finishReason: "SAFETY", content: { parts: [] } }] },
};

const ERROR_RESPONSE: ById<unknown> = {
  anthropic: { stop_reason: "error" },
  openai: { error: { message: "model 'nope' not found" } },
  gemini: { error: { message: "API key not valid" } },
};

const MAX_TOKENS_RESPONSE: ById<unknown> = {
  anthropic: { stop_reason: "max_tokens", content: [{ type: "text", text: "half an ans" }] },
  openai: { choices: [{ finish_reason: "length", message: { content: "half an ans" } }] },
  gemini: { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "half an ans" }] } }] },
};

// ── The real manifest, against the real constraint ───────────────────────

test("⚠⚠ EVERY REGISTERED ACTION survives OpenAI's function-name grammar", async () => {
  // ⚠ This is the one that would have shipped broken. OpenAI's grammar is
  // `^[a-zA-Z0-9_-]{1,64}$` — **a dot is rejected** — and every action here is
  // `namespace.action`. The API refuses the WHOLE tool list, not one entry, so
  // the symptom is "OpenAI does not work at all" with a 400 that names a field
  // rather than a cause. Anthropic and Gemini both accept dots, so two of three
  // adapters would look fine.
  const { conductor } = await import("../../conductor/conductor.ts");
  const { registerConductorActions } = await import("../../conductor/actions.ts");
  if (!conductor.has("markup.draw")) registerConductorActions();

  const names = conductor.list().map((a) => a.name);
  assert.ok(names.length > 100, `only ${names.length} actions — this check is vacuous`);
  assert.ok(names.some((n) => n.includes(".")), "no dotted name — the premise has changed");

  // The guard must not throw on the real registry…
  assert.doesNotThrow(() => assertInjective(names));
  // …and every encoded name must satisfy the grammar.
  const bad = names.map(encodeToolName).filter((n) => !OPENAI_NAME_RE.test(n));
  assert.deepEqual(bad, [], `these would be rejected by OpenAI: ${bad.join(", ")}`);

  // ⚠ And it must ROUND TRIP. An encoding that is not reversible routes a tool
  // call to the wrong action — with plausible parameters, on a document.
  for (const n of names) {
    assert.equal(decodeToolName(encodeToolName(n)), n, `${n} does not survive the round trip`);
  }
});

test("⚠⚠⚠ Gemini gets EVERY real schema as `parametersJsonSchema` — `parameters` refused them all", async () => {
  // Measured against the live API 2026-09-14: `parameters` is Google's OpenAPI
  // subset and 400'd the whole request on `$schema` and `additionalProperties`,
  // which zod-to-json-schema puts in all 137 schemas. A shaping test with a
  // hand-written schema would never see it — so this one uses the REAL manifest.
  const { conductor } = await import("../../conductor/conductor.ts");
  const { registerConductorActions } = await import("../../conductor/actions.ts");
  if (!conductor.has("markup.draw")) registerConductorActions();
  const tools = conductor.manifest();
  const body = allAdapters().find((a) => a.id === "gemini")!.buildRequest({ ...REQ, tools }) as {
    tools: { functionDeclarations: Record<string, unknown>[] }[];
  };
  const decls = body.tools[0].functionDeclarations;
  // SIZE FIRST — and the premise: the schemas really do carry what `parameters` refuses.
  assert.equal(decls.length, tools.length, "a tool was dropped on the way to Gemini");
  assert.ok(decls.length > 100, `only ${decls.length} declarations — vacuous`);
  assert.ok(JSON.stringify(tools).includes('"additionalProperties"'), "the manifest no longer emits additionalProperties — the premise changed");
  const onParameters = decls.filter((d) => "parameters" in d).map((d) => d.name);
  assert.deepEqual(onParameters, [], `sent on \`parameters\`, which Gemini refuses for these schemas: ${onParameters.join(", ")}`);
  const missing = decls.filter((d) => typeof d.parametersJsonSchema !== "object").map((d) => d.name);
  assert.deepEqual(missing, [], `no parametersJsonSchema: ${missing.join(", ")}`);
});

test("⚠⚠ a name COLLISION is refused loudly rather than silently mis-routed", () => {
  // The hazard the encoding creates. Today no action name contains a doubled
  // underscore; "today" is exactly the assumption that rots, and the failure —
  // a call routed to the wrong action — is invisible.
  assert.throws(
    () => assertInjective(["markup.draw", "markup__draw"]),
    (e: Error) => {
      assert.match(e.message, /encode to the same OpenAI tool name/);
      assert.match(e.message, /markup__draw/);
      return true;
    },
  );
  // A name OpenAI would reject outright is also refused here, before the round trip.
  assert.throws(() => assertInjective(["markup draw"]), /must match/);
});

test("⚠ the encoding is only applied by the adapter that needs it", () => {
  // Anthropic and Gemini accept dots. Encoding there would send them an action
  // name that does not exist, and the model's call would be refused by the
  // conductor as unknown — which reads as the model hallucinating a tool.
  const anthropic = JSON.stringify(allAdapters().find((a) => a.id === "anthropic")!.buildRequest(REQ));
  const gemini = JSON.stringify(allAdapters().find((a) => a.id === "gemini")!.buildRequest(REQ));
  const openai = JSON.stringify(allAdapters().find((a) => a.id === "openai")!.buildRequest(REQ));
  assert.ok(anthropic.includes("markup.draw"), "Anthropic must get the real name");
  assert.ok(gemini.includes("markup.draw"), "Gemini must get the real name");
  assert.ok(openai.includes("markup__draw"), "OpenAI must get the encoded name");
  assert.ok(!openai.includes("markup.draw"), "OpenAI must NOT get a dotted name");
});

const TWO_CALL_STREAM: ById<Record<string, unknown>[]> = {
  anthropic: [
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t_a", name: "markup.draw" } },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t_b", name: "markup.list" } },
    // ⚠ Interleaved on purpose: a real provider does not finish one call before
    // starting the next, and per-index accumulation is what survives that.
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"type":' } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"page"' } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '"rectangle"}' } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: ":7}" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
  ],
  openai: [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "c_a", function: { name: "markup__draw", arguments: '{"type":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 1, id: "c_b", function: { name: "markup__list", arguments: '{"page"' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"rectangle"}' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: ":7}" } }] } }] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ],
  gemini: [
    // Gemini sends whole parts, so both calls can arrive in one candidate.
    {
      candidates: [
        {
          content: {
            parts: [
              { functionCall: { name: "markup.draw", args: { type: "rectangle" } } },
              { functionCall: { name: "markup.list", args: { page: 7 } } },
            ],
          },
        },
      ],
    },
    { candidates: [{ finishReason: "STOP", content: { parts: [] } }] },
  ],
};

/**
 * ⚠⚠⚠ AN ERROR DELIVERED INSIDE A 200 STREAM MUST END THE TURN AS AN ERROR.
 *
 * MEASURED 2026-08-31 against LM Studio, which answers a context overflow with
 * `HTTP/1.1 200 OK`, `content-type: text/event-stream`, and a body opening
 * `event: error` / `data: {"error":{...}}`. The transport is NOT at fault and
 * must not be blamed: Rust checks `status.is_success()` and refuses a real
 * non-2xx before a byte of this is parsed, and `applyDelta` reads `payload.error`
 * before `payload.done`. Both were correct. The frame arrived through the
 * ordinary `data:` path and every adapter's `applyStreamEvent` DISCARDED it,
 * because each looked for its own success shape (`choices`, `type`,
 * `candidates`) and found none.
 *
 * ⚠⚠ WHAT THAT COST: `finishStream` returned an empty response, the agent loop
 * saw no text and no tool calls and set `end_turn`, and the panel rendered
 * **"1 step · no changes to the document · stopped: finished"** — a turn in
 * which NOTHING RAN, reported as a turn that finished. A failure that reads as
 * a success, which is the class this repository exists to catch.
 *
 * ⚠ Every adapter's NON-streaming `parseResponse` already guarded this, and
 * openai's has carried the reason in a comment the whole time ("Ollama and LM
 * Studio both do for an unknown model"). The streaming twin did not. Rule 47:
 * a fix applied to one path is not applied to its twin, and the second is
 * written by whoever fixed the first.
 */
test("⚠⚠ every adapter surfaces an error frame delivered inside a 200 stream", () => {
  for (const a of allAdapters()) {
    const state = a.emptyStream();
    a.applyStreamEvent(state, { error: { message: "the context is too small" } });
    const res = a.finishStream(state);

    assert.equal(
      res.stopReason,
      "error",
      `${a.id}: an in-stream error frame must stop the turn as an error, not as end_turn — ` +
        `end_turn here is reported to the user as "stopped: finished" over a turn that ran nothing`,
    );
    assert.match(
      res.message ?? "",
      /context is too small/,
      `${a.id}: the provider's OWN message must survive — "the provider returned an error" ` +
        `sends the reader guessing at which field was wrong`,
    );
    assert.deepEqual(res.toolCalls, [], `${a.id}: an errored turn must not carry tool calls`);
  }
});

/**
 * ⚠ THE CONTROL. Without it the test above passes against an adapter that calls
 * EVERY stream an error — which would break every working turn while looking
 * like a fix.
 */
test("⚠ the control — an ordinary stream is still not an error", () => {
  for (const a of allAdapters()) {
    const res = a.finishStream(a.emptyStream());
    assert.notEqual(res.stopReason, "error", `${a.id}: an empty stream is not an errored one`);
    assert.equal(res.message ?? "", res.message ?? "", `${a.id}: shape check`);
  }
});

/**
 * ⚠ A message-less error frame must still ERROR rather than fall through — a
 * provider that sends `{"error":{}}` is still a provider that failed.
 */
test("⚠ an error frame with no message still ends the turn as an error", () => {
  for (const a of allAdapters()) {
    const state = a.emptyStream();
    a.applyStreamEvent(state, { error: {} });
    const res = a.finishStream(state);
    assert.equal(res.stopReason, "error", `${a.id}: a message-less error frame is still an error`);
    assert.ok((res.message ?? "").length > 0, `${a.id}: it must still say something`);
  }
});

/**
 * ⚠⚠⚠ A STREAM THAT ENDED MID-FRAME MUST NOT END THE TURN AS `end_turn`.
 *
 * MEASURED at the thirteenth session's close and left unfixed: a stream closed
 * mid-frame loses its tail — the half-parsed payload fails `JSON.parse`, the
 * transport drops it like a keep-alive, and `finishStream` says `end_turn`.
 * **A shortened answer presented as a complete one**, and per Lamb Mail 24 (who
 * found it, by asking what our adapters do with a stream that ends BADLY) the
 * only failure of that family a user cannot see: the rest are loud or harmless.
 *
 * ⚠⚠ The mechanism is the one this suite already caught once, one layer over:
 * **`end_turn` IS INFERRED FROM THE ABSENCE OF A FINISH REASON.** An adapter
 * ends a stream with a reason it was GIVEN; "the connection stopped and I never
 * got one" is its own stop reason. §H1.2b's whole argument applies — three
 * adapters, one rule, and a per-adapter test lets the third quietly stop doing
 * what the first two do.
 */
test("⚠⚠ every adapter refuses to call a stream cut mid-frame `end_turn`", () => {
  for (const a of allAdapters()) {
    const state = a.emptyStream();
    a.noteStreamTruncated(state, 'data: {"choices":[{"delta":{"conte');
    const res = a.finishStream(state);

    assert.equal(
      res.stopReason,
      "error",
      `${a.id}: a stream that died mid-frame reported end_turn — a shortened answer presented ` +
        `as a complete one, which is the one failure of this family a user cannot see`,
    );
    assert.match(
      res.message ?? "",
      /INCOMPLETE/,
      `${a.id}: the message must say the ANSWER is short. "something went wrong" sends the reader ` +
        `looking for a setting to change, and no setting fixes a connection dying mid-frame`,
    );
    assert.match(
      res.message ?? "",
      /delta/,
      `${a.id}: the OFFENDING BYTES must be carried — a count says something went wrong, the bytes ` +
        `say WHAT, because a truncated frame stops mid-token`,
    );
    assert.deepEqual(
      res.toolCalls,
      [],
      `${a.id}: a truncated stream must not yield tool calls — arguments arrive as fragments, so a ` +
        `call assembled from half of them is a plausible-looking object run against the document`,
    );
  }
});

/**
 * ⚠ THE TEXT THAT DID ARRIVE MUST SURVIVE. The point of reporting a truncation
 * rather than throwing is that the user keeps what was said AND is told it stops
 * early. An adapter that blanked the text would pass the test above.
 */
test("⚠⚠ a truncated stream keeps the text it did receive", () => {
  for (const a of allAdapters()) {
    const state = a.emptyStream();
    // ⚠ Reuses TEXT_STREAM's first event — a fourth per-adapter fixture is a
    // fourth thing to keep in step with three wires.
    a.applyStreamEvent(state, TEXT_STREAM[a.id][0]);
    a.noteStreamTruncated(state, "data: {");
    const res = a.finishStream(state);
    assert.ok(
      res.text.length > 0,
      `${a.id}: the partial answer was discarded — the user loses what did arrive AND the reason`,
    );
  }
});

/**
 * ⚠⚠⚠ THE CONTROL, AND IT IS THE HALF THAT KEEPS THIS FROM BREAKING EVERY TURN.
 * A stream that already TOLD us why it stopped and then dropped a trailing
 * partial keep-alive lost nothing. The trigger is a CONJUNCTION — ended
 * mid-frame AND no finish reason was ever given — and without this test an
 * adapter that ignored the second half would look correct.
 */
test("⚠⚠ THE CONTROL — a truncation AFTER a finish reason is not an error", () => {
  for (const a of allAdapters()) {
    const state = a.emptyStream();
    // ⚠ TEXT_STREAM's LAST event is the one carrying the finish reason.
    a.applyStreamEvent(state, TEXT_STREAM[a.id][TEXT_STREAM[a.id].length - 1]);
    a.noteStreamTruncated(state, "data: {");
    const res = a.finishStream(state);
    assert.notEqual(
      res.stopReason,
      "error",
      `${a.id}: the provider gave a stop reason and then the connection dropped a partial frame — ` +
        `nothing was lost, and calling that an error breaks every working turn`,
    );
  }
});

/**
 * ⚠ THE OTHER CONTROL — a provider's OWN error message must win. An in-stream
 * error is a reason we were GIVEN; a truncation is the absence of one, and
 * replacing "the context is too small" with "the connection closed" sends the
 * reader to debug the wrong layer.
 */
test("⚠ a provider's in-stream error outranks a truncation note", () => {
  for (const a of allAdapters()) {
    const state = a.emptyStream();
    a.applyStreamEvent(state, { error: { message: "the context is too small" } });
    a.noteStreamTruncated(state, "data: {");
    const res = a.finishStream(state);
    assert.equal(res.stopReason, "error", `${a.id}: still an error`);
    assert.match(
      res.message ?? "",
      /context is too small/,
      `${a.id}: the provider's own reason must survive — it names the layer that actually failed`,
    );
  }
});

/** ⚠ And the vacuity check: an untouched stream is not truncated. */
test("⚠ the control — a stream nobody reported truncated is not an error", () => {
  for (const a of allAdapters()) {
    assert.notEqual(
      a.finishStream(a.emptyStream()).stopReason,
      "error",
      `${a.id}: an ordinary stream must not be called truncated`,
    );
  }
});

each("⚠ every adapter serializes vision ImageBlock attachments cleanly", (a) => {
  const visionReq: ChatRequest = {
    ...REQ,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Review this sheet crop" },
          { type: "image", mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUg==" },
        ],
      },
    ],
  };
  const body = JSON.stringify(a.buildRequest(visionReq));
  assert.ok(body.includes("iVBORw0KGgoAAAANSUhEUg=="), "base64 image payload must reach provider JSON");
  assert.ok(body.includes("image/png"), "image MIME type must reach provider JSON");
});
