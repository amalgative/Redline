import type { ChatMessage, ChatRequest, ChatResponse, ContentBlock, StopReason, ToolUseBlock } from "../gateway";
import {
  assertInjective,
  decodeToolName,
  encodeToolName,
  parseArguments,
  truncatedStreamMessage,
  type ProviderAdapter,
} from "./adapter";

/**
 * The OpenAI-shaped adapter (`spec_hard.md` §H1.2b).
 *
 * ⚠ **This one adapter serves THREE of the six providers.** §H1.2b: *"`custom`
 * is an OpenAI-compatible endpoint, not a sixth hand-written adapter — it's
 * `openai.ts` pointed at `baseUrl`. Likewise `lmstudio` speaks the OpenAI wire
 * format."* Ollama's `/v1` surface is OpenAI-compatible too. Writing four would
 * be the compounding version the spec warns against.
 *
 * ⚠ **No HTTP here**, same as the Anthropic adapter: §H1.2 puts the wire in
 * Rust so the key is read from `secrets.json` there and never returned to TS.
 * This file shapes requests and parses responses — which is where the wire bugs
 * actually live, and the part testable without a key.
 */

export const CHAT_PATH = "/v1/chat/completions";

/**
 * ⚠⚠ **The difference that would have broken this silently: tool names.**
 * Anthropic and Gemini accept `markup.draw`; OpenAI's function-name grammar
 * rejects the dot, and it rejects the WHOLE tool list rather than one entry. So
 * names are encoded on the way out and decoded on the way back — see
 * `adapter.ts`, which also guards the encoding against collisions.
 */
export function buildRequest(req: ChatRequest): Record<string, unknown> {
  assertInjective(req.tools.map((t) => t.name));

  const messages: Record<string, unknown>[] = [];

  // ⚠ The system prompt is a MESSAGE here, not a top-level field. Sending it as
  // `system:` (the Anthropic shape) is accepted by the API and silently ignored
  // — the model simply never sees its instructions, which reads as the model
  // being bad at the task rather than as a bug.
  const system = req.system.map((b) => b.text).join("\n\n");
  if (system) messages.push({ role: "system", content: system });

  for (const m of req.messages) messages.push(...toWireMessages(m));

  return {
    model: req.model,
    messages,
    max_tokens: req.maxTokens,
    // Rule 2 — stream, always. Same reasoning as the Anthropic adapter: a
    // non-streaming request with a large budget risks an HTTP timeout on
    // exactly the long answers worth having.
    stream: true,
    // ⚠ Asks the API to include token usage on the FINAL streamed chunk.
    // Without it a streamed call reports no usage at all, and the panel cannot
    // show what a turn cost.
    stream_options: { include_usage: true },
    ...(req.tools.length
      ? {
          tools: req.tools.map((t) => ({
            type: "function",
            function: {
              name: encodeToolName(t.name),
              description: t.description,
              parameters: t.inputSchema,
            },
          })),
        }
      : {}),
    // ⚠ `reasoning_effort`, not Anthropic's `output_config.effort`. Ignored by
    // a non-reasoning model and by Ollama, which is why it is safe to send to
    // all three providers this adapter serves.
    ...(req.effort ? { reasoning_effort: req.effort } : {}),
  };
}

/**
 * One canonical message becomes one or more wire messages.
 *
 * ⚠ **A tool RESULT is its own message with `role: "tool"`**, not a content
 * block inside a user message. Anthropic nests results in the following user
 * turn; OpenAI requires one `tool` message per result, each carrying the
 * `tool_call_id` it answers. Nesting them the Anthropic way produces a 400 that
 * names neither the cause nor the field.
 */
function toWireMessages(m: ChatMessage): Record<string, unknown>[] {
  if (m.role === "assistant") {
    const text = m.content.filter((c): c is Extract<ContentBlock, { type: "text" }> => c.type === "text")
      .map((c) => c.text)
      .join("");
    const calls = m.content.filter((c): c is ToolUseBlock => c.type === "tool_use");
    return [
      {
        role: "assistant",
        // ⚠ `null`, not `""`. An assistant message that made only tool calls
        // must not claim to have said something.
        content: text || null,
        ...(calls.length
          ? {
              tool_calls: calls.map((c) => ({
                id: c.id,
                type: "function",
                function: { name: encodeToolName(c.name), arguments: JSON.stringify(c.input) },
              })),
            }
          : {}),
      },
    ];
  }

  const out: Record<string, unknown>[] = [];
  const text: string[] = [];
  const images: Extract<ContentBlock, { type: "image" }>[] = [];
  for (const c of m.content) {
    if (c.type === "tool_result") {
      out.push({ role: "tool", tool_call_id: c.toolUseId, content: c.content });
    } else if (c.type === "text") {
      text.push(c.text);
    } else if (c.type === "image") {
      images.push(c);
    }
  }
  // ⚠ Tool results FIRST. A `tool` message must directly follow the assistant
  // message whose call it answers; a user turn wedged between them is rejected.
  if (images.length > 0) {
    const parts: Record<string, unknown>[] = [];
    if (text.length) parts.push({ type: "text", text: text.join("\n") });
    for (const img of images) {
      parts.push({
        type: "image_url",
        image_url: { url: `data:${img.mediaType};base64,${img.data}`, detail: "high" },
      });
    }
    out.push({ role: "user", content: parts });
  } else if (text.length) {
    out.push({ role: "user", content: text.join("\n") });
  }
  return out;
}

/** `finish_reason` → the seam's own vocabulary. */
export function normalizeStop(reason: unknown, hasCalls: boolean): StopReason {
  if (hasCalls) return "tool_use";
  switch (reason) {
    case "length":
      return "max_tokens";
    // ⚠ A content filter is a REFUSAL, not an error and not a normal stop.
    // §H1.2a rule 5's point generalises: it arrives as a 200 with little or no
    // content, and treating it as `end_turn` shows the user an empty answer
    // with no explanation.
    case "content_filter":
      return "refusal";
    case "tool_calls":
      return "tool_use";
    default:
      return "end_turn";
  }
}

interface RawChoice {
  message?: { content?: unknown; tool_calls?: unknown };
  finish_reason?: unknown;
}

export function parseResponse(raw: unknown): ChatResponse {
  const r = (raw ?? {}) as { choices?: RawChoice[]; usage?: Record<string, unknown>; error?: unknown };

  // ⚠ An OpenAI-compatible endpoint can return a 200 with an `error` body —
  // Ollama and LM Studio both do for an unknown model. Read it before
  // `choices[0]`, which is `undefined` in that case.
  if (r.error) {
    const e = r.error as { message?: unknown };
    return {
      stopReason: "error",
      text: "",
      toolCalls: [],
      message: typeof e.message === "string" ? e.message : "The provider returned an error.",
    };
  }

  const choice = r.choices?.[0];
  const calls = toolCallsFrom(choice?.message?.tool_calls);
  const content = choice?.message?.content;
  const stopReason = normalizeStop(choice?.finish_reason, calls.length > 0);
  return {
    stopReason,
    text: typeof content === "string" ? content : "",
    toolCalls: calls,
    // ⚠ A refusal MUST carry something showable. Found by the conformance
    // suite: `finishStream` set this and `parseResponse` did not, so a
    // content-filtered non-streaming reply came back as `refusal` with no
    // message — the panel would show a blank answer and no reason. Exactly the
    // divergence §H1.2b predicts when one code path is tested and its twin is
    // not.
    ...(stopReason === "refusal" ? { message: CONTENT_FILTER_MESSAGE } : {}),
    ...(usageFrom(r.usage) ? { usage: usageFrom(r.usage) } : {}),
  };
}

/** The one refusal reason this wire format expresses. */
export const CONTENT_FILTER_MESSAGE = "The provider's content filter stopped this response.";

function usageFrom(u: Record<string, unknown> | undefined): ChatResponse["usage"] {
  if (!u) return undefined;
  const input = typeof u.prompt_tokens === "number" ? u.prompt_tokens : 0;
  const output = typeof u.completion_tokens === "number" ? u.completion_tokens : 0;
  const details = u.prompt_tokens_details as { cached_tokens?: unknown } | undefined;
  const cacheRead = typeof details?.cached_tokens === "number" ? details.cached_tokens : undefined;
  return { input, output, ...(cacheRead !== undefined ? { cacheRead } : {}) };
}

function toolCallsFrom(raw: unknown): ToolUseBlock[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((c, i) => {
    const call = (c ?? {}) as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    return {
      type: "tool_use" as const,
      id: typeof call.id === "string" ? call.id : `call_${i}`,
      name: decodeToolName(String(call.function?.name ?? "")),
      // ⚠ PARSED, never string-matched (rule 6). OpenAI sends `arguments` as a
      // JSON STRING even when it is an object-shaped schema.
      input: parseArguments(call.function?.arguments),
    };
  });
}

// ── Streaming ────────────────────────────────────────────────────────────

export interface StreamState {
  text: string;
  /**
   * ⚠ Keyed by the delta's `index`, NOT by tool-call id. The id arrives on the
   * first fragment only, and later fragments carry index alone — so keying by
   * id drops every fragment after the first, leaving a tool call with the first
   * few characters of its arguments and no error anywhere.
   */
  calls: Map<number, { id: string; name: string; args: string }>;
  finish: unknown;
  usage: ChatResponse["usage"];
  /**
   * An error the provider delivered INSIDE a 200 stream. ⚠ Not the same thing as
   * a transport failure — `tauriHost`'s `applyDelta` handles that, and Rust
   * refuses a non-2xx before a byte of this is parsed. This is the case where the
   * HTTP call SUCCEEDS and the failure arrives as a frame.
   */
  error: string | null;
  /**
   * The bytes left on the wire when the connection closed mid-frame, or null.
   *
   * ⚠ Separate from {@link StreamState.error}: an error is a reason the
   * provider GAVE us, a truncation is the absence of one. They read differently
   * to the user and the provider's own message must win when both are present.
   */
  truncated: string | null;
}

export const emptyStream = (): StreamState => ({
  text: "",
  calls: new Map(),
  finish: null,
  usage: undefined,
  error: null,
  truncated: null,
});

export function applyStreamEvent(s: StreamState, ev: Record<string, unknown>): StreamState {
  /*
   * ⚠⚠ BEFORE `choices`, for the reason `parseResponse` already gives one layer
   * up: an OpenAI-compatible endpoint can return **200** and deliver the failure
   * as a frame, at which point `choices` is undefined and every read below is a
   * no-op. Measured 2026-08-31 against LM Studio, which answers a context
   * overflow with `HTTP/1.1 200`, `content-type: text/event-stream`, and
   * `event: error` + `data: {"error":{...}}`.
   * ⚠⚠ Without this the frame is DISCARDED and the turn ends `end_turn` with no
   * text — the agent loop sees no tool calls, the panel says "stopped: finished",
   * and the user is told a turn succeeded when nothing ran. `parseResponse` has
   * guarded the identical hazard since it was written; the streaming twin did
   * not. (Rule 47: a fix applied to one path is not applied to its twin.)
   */
  if (ev.error) {
    const e = ev.error as { message?: unknown };
    s.error = typeof e.message === "string" ? e.message : "The provider returned an error.";
    return s;
  }
  const choices = ev.choices as RawStreamChoice[] | undefined;
  // ⚠ A usage-only chunk has an EMPTY choices array (that is what
  // `stream_options.include_usage` sends last). Reading `choices[0]` blindly is
  // fine, but returning early on it would drop the usage.
  const u = usageFrom(ev.usage as Record<string, unknown> | undefined);
  if (u) s.usage = u;

  const choice = choices?.[0];
  if (!choice) return s;
  if (choice.finish_reason != null) s.finish = choice.finish_reason;

  const delta = choice.delta;
  if (typeof delta?.content === "string") s.text += delta.content;

  if (Array.isArray(delta?.tool_calls)) {
    for (const raw of delta.tool_calls) {
      const t = (raw ?? {}) as {
        index?: unknown;
        id?: unknown;
        function?: { name?: unknown; arguments?: unknown };
      };
      const index = typeof t.index === "number" ? t.index : 0;
      const slot = s.calls.get(index) ?? { id: "", name: "", args: "" };
      if (typeof t.id === "string" && t.id) slot.id = t.id;
      // ⚠ The name can also arrive in fragments. Appending rather than assigning
      // is wrong for the id and right for the name, which is why they differ.
      if (typeof t.function?.name === "string") slot.name += t.function.name;
      // ⚠ Concatenated, NEVER parsed per fragment — parsing a partial produces
      // either an exception or, worse, a valid-looking object built from half
      // the arguments.
      if (typeof t.function?.arguments === "string") slot.args += t.function.arguments;
      s.calls.set(index, slot);
    }
  }
  return s;
}

interface RawStreamChoice {
  delta?: { content?: unknown; tool_calls?: unknown[] };
  finish_reason?: unknown;
}

export function finishStream(s: StreamState): ChatResponse {
  const toolCalls: ToolUseBlock[] = [...s.calls.entries()]
    // ⚠ By index, so the order the model chose survives. A Map preserves
    // insertion order, which is NOT the same thing when fragments interleave.
    .sort((a, b) => a[0] - b[0])
    .map(([i, c]) => ({
      type: "tool_use" as const,
      id: c.id || `call_${i}`,
      name: decodeToolName(c.name),
      input: parseArguments(c.args),
    }));

  /* ⚠ Before every other verdict: a stream that errored has no trustworthy
     finish reason, and reporting `end_turn` over it is the defect this exists
     to close. */
  if (s.error) {
    return {
      stopReason: "error",
      text: s.text,
      toolCalls: [],
      message: s.error,
      ...(s.usage ? { usage: s.usage } : {}),
    };
  }

  /*
   * ⚠⚠ Then: a stream that ended mid-frame WITHOUT ever sending a finish
   * reason. `normalizeStop(null, …)` answers `end_turn`, which is the inference
   * this branch exists to stop — a shortened answer reported as a finished one.
   * ⚠ Gated on `s.finish == null`, and that conjunction is the point: a stream
   * that already TOLD us why it stopped and then dropped a trailing partial
   * keep-alive lost nothing, and calling that an error would break working
   * turns. See `truncatedStreamMessage`.
   * ⚠ `toolCalls` are dropped, for the same reason the error branch drops them:
   * arguments arrive as concatenated fragments, so a call assembled from a
   * truncated stream is a plausible-looking object built from half its
   * arguments — dispatched against the user's document.
   */
  if (s.truncated !== null && s.finish == null) {
    return {
      stopReason: "error",
      text: s.text,
      toolCalls: [],
      message: truncatedStreamMessage(s.truncated),
      ...(s.usage ? { usage: s.usage } : {}),
    };
  }

  if (s.finish === "content_filter") {
    return {
      stopReason: "refusal",
      text: s.text,
      toolCalls: [],
      message: CONTENT_FILTER_MESSAGE,
      ...(s.usage ? { usage: s.usage } : {}),
    };
  }

  return {
    stopReason: normalizeStop(s.finish, toolCalls.length > 0),
    text: s.text,
    toolCalls,
    ...(s.usage ? { usage: s.usage } : {}),
  };
}

export const openaiAdapter: ProviderAdapter = {
  id: "openai",
  path: () => CHAT_PATH,
  buildRequest,
  parseResponse,
  emptyStream,
  textSoFar: (state) => (state as { text?: string }).text ?? "",
  applyStreamEvent: (state, ev) => applyStreamEvent(state as StreamState, ev),
  noteStreamTruncated: (state, tail) => {
    (state as StreamState).truncated = tail;
  },
  finishStream: (state) => finishStream(state as StreamState),
};
