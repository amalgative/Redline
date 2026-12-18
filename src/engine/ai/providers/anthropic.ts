import {
  assertCacheable,
  toolsFromManifest,
  type ChatRequest,
  type ChatResponse,
  type ContentBlock,
  type StopReason,
  type ToolUseBlock,
} from "../gateway";
import { truncatedStreamMessage, type ProviderAdapter } from "./adapter";

/**
 * The Anthropic adapter — request shaping and response parsing.
 * (`spec_hard.md` §H1.2, §H1.2a.)
 *
 * ⚠ **No HTTP here.** §H1.2 puts the wire in Rust (`ai_chat_stream`) so the key
 * is read from `secrets.json` there and never returned to TS. This module turns
 * a {@link ChatRequest} into the JSON body that goes over it, and turns what
 * comes back into a {@link ChatResponse}. That split is what makes the rules
 * below testable without a key.
 *
 * ⚠ §H1.2: *"There is no official Anthropic SDK for Rust, so this is raw HTTP
 * against `POST /v1/messages` — the one case where hand-rolled HTTP is correct
 * rather than lazy."* Headers: `x-api-key`, `anthropic-version: 2023-06-01`.
 */

export const ANTHROPIC_VERSION = "2023-06-01";
export const MESSAGES_PATH = "/v1/messages";

/** Headers the Rust side must send. The key is filled in there, never here. */
export function anthropicHeaders(): Record<string, string> {
  return {
    "content-type": "application/json",
    "anthropic-version": ANTHROPIC_VERSION,
  };
}

/**
 * Build the `POST /v1/messages` body.
 *
 * ⚠ **Rule 2 — stream, always.** `max_tokens` above ~16k risks an HTTP timeout
 * on a non-streaming request, and a Doc Explainer summarising a sheet will
 * exceed that. There is no non-streaming path here on purpose: making it an
 * option would mean the timeout appears only on the long answers, which are
 * exactly the ones worth having.
 *
 * ⚠ **Rule 4 — depth is `output_config.effort`, NOT `budget_tokens`.** Adaptive
 * thinking is on by default on `claude-opus-5` and `budget_tokens` is rejected
 * with a 400. `max_tokens` caps thinking *plus* text, so it must be sized for
 * both — a value chosen for the visible answer alone silently truncates once
 * the model thinks.
 *
 * ⚠ **Rule 3 — the cache marker is asserted before it is written.** See
 * {@link assertCacheable}: a volatile prefix never caches and says nothing.
 */
export function buildRequest(req: ChatRequest): Record<string, unknown> {
  assertCacheable(req.system);

  return {
    model: req.model,
    max_tokens: req.maxTokens,
    // Rule 2 — not optional.
    stream: true,
    system: req.system.map((b) => ({
      type: "text",
      text: b.text,
      ...(b.cache ? { cache_control: { type: "ephemeral" } } : {}),
    })),
    messages: req.messages.map((m) => ({
      role: m.role,
      content: m.content.map(toWireBlock),
    })),
    tools: toolsFromManifest(req.tools),
    // Rule 4 — effort, never budget_tokens.
    ...(req.effort ? { output_config: { effort: req.effort } } : {}),
  };
}

function toWireBlock(b: ContentBlock): Record<string, unknown> {
  switch (b.type) {
    case "text":
      return {
        type: "text",
        text: b.text,
        ...(b.cache ? { cache_control: { type: "ephemeral" } } : {}),
      };
    case "image":
      return {
        type: "image",
        source: {
          type: "base64",
          media_type: b.mediaType,
          data: b.data,
        },
      };
    case "tool_use":
      return { type: "tool_use", id: b.id, name: b.name, input: b.input };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: b.toolUseId,
        content: b.content,
        ...(b.isError ? { is_error: true } : {}),
      };
  }
}

/** The response shape, as much of it as we read. */
interface RawResponse {
  stop_reason?: string | null;
  content?: unknown;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
  error?: { message?: string; type?: string };
}

/**
 * Parse a completed message into a {@link ChatResponse}.
 *
 * ⚠⚠ **Rule 5 — `stop_reason: "refusal"` is handled BEFORE `content` is
 * read.** It arrives as a normal HTTP 200 with empty or partial content, so
 * code that indexes `content[0]` crashes on it. It is surfaced as a panel
 * message, never as an exception: a refusal is an answer, and throwing turns a
 * thing the user should read into a stack trace.
 *
 * ⚠ **Rule 6 — a tool call's input is PARSED, never string-matched.** Escaping
 * of Unicode and forward slashes varies between responses, and a drawing is
 * full of `A-101` and `DETAIL.A`. `input` arrives as an object on a completed
 * message; when it arrives as accumulated JSON text (the streaming path) it is
 * parsed once, here, and a parse failure is reported rather than guessed at.
 */
export function parseResponse(raw: RawResponse): ChatResponse {
  // Rule 5 — first, before anything touches `content`.
  if (raw.stop_reason === "refusal") {
    return {
      stopReason: "refusal",
      text: "",
      toolCalls: [],
      message:
        "The model declined to answer this request. Nothing was run. Rephrasing it, or narrowing " +
        "what you asked it to change, usually helps.",
      usage: usageOf(raw),
    };
  }
  if (raw.error) {
    return {
      stopReason: "error",
      text: "",
      toolCalls: [],
      message: raw.error.message ?? "The provider returned an error with no message.",
      usage: usageOf(raw),
    };
  }

  const blocks = Array.isArray(raw.content) ? (raw.content as Record<string, unknown>[]) : [];
  let text = "";
  const toolCalls: ToolUseBlock[] = [];
  for (const b of blocks) {
    if (b.type === "text" && typeof b.text === "string") text += b.text;
    else if (b.type === "tool_use") {
      const parsed = parseToolInput(b.input);
      toolCalls.push({
        type: "tool_use",
        id: String(b.id ?? ""),
        name: String(b.name ?? ""),
        input: parsed,
      });
    }
  }

  return {
    stopReason: normalizeStop(raw.stop_reason, toolCalls.length > 0),
    text,
    toolCalls,
    usage: usageOf(raw),
  };
}

/**
 * A tool call's input as an object.
 *
 * ⚠ Rule 6. An `input` that arrives as a JSON *string* (streaming accumulates
 * `input_json_delta` fragments) is parsed once here. ⚠ A parse failure yields
 * an EMPTY object rather than a guess: dispatch then fails Zod validation with
 * a precise message, which is a better outcome than a half-matched argument
 * silently reaching a document.
 */
export function parseToolInput(input: unknown): Record<string, unknown> {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  if (typeof input === "string") {
    // An empty accumulation is a no-argument call, not a malformed one.
    if (!input.trim()) return {};
    try {
      const v = JSON.parse(input) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeStop(raw: string | null | undefined, hasTools: boolean): StopReason {
  switch (raw) {
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "refusal":
      return "refusal";
    case "end_turn":
    case "stop_sequence":
      return "end_turn";
    default:
      // ⚠ A message carrying tool calls is a tool turn even when the provider
      // labelled it something else — the loop must continue, not stop.
      return hasTools ? "tool_use" : "end_turn";
  }
}

function usageOf(raw: RawResponse): ChatResponse["usage"] {
  const u = raw.usage;
  if (!u) return undefined;
  return {
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    ...(u.cache_read_input_tokens != null ? { cacheRead: u.cache_read_input_tokens } : {}),
  };
}

/**
 * Accumulate a streamed event into a partial message.
 *
 * ⚠ Rule 2's other half: the stream is where `input_json_delta` fragments a
 * tool call's arguments across events. Concatenate the fragments and parse
 * ONCE at `content_block_stop` — parsing a partial fragment produces either an
 * exception or, worse, a valid-looking object built from half the arguments.
 */
export interface StreamState {
  text: string;
  blocks: Map<number, { id: string; name: string; json: string }>;
  stopReason: string | null;
  done: ToolUseBlock[];
  /**
   * An error the provider delivered INSIDE a 200 stream. ⚠ Distinct from a
   * transport failure, which Rust refuses on status before any of this parses.
   * Here the HTTP call SUCCEEDS and the failure arrives as a frame.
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
  blocks: new Map(),
  stopReason: null,
  done: [],
  error: null,
  truncated: null,
});

export function applyStreamEvent(s: StreamState, ev: Record<string, unknown>): StreamState {
  const type = ev.type;
  const index = typeof ev.index === "number" ? ev.index : -1;

  /*
   * ⚠⚠ Anthropic streams an `error` EVENT on a 200 — overloaded_error is the one
   * you will actually meet. `parseResponse` has always read `raw.error`; this
   * twin did not, so the frame was discarded and the turn ended `end_turn` with
   * no text, which the panel reports as "stopped: finished". A failure that
   * reads as a success. Matched on `ev.error` rather than `type` so a bare error
   * body is caught too.
   */
  if (ev.error) {
    const e = ev.error as { message?: unknown };
    s.error = typeof e.message === "string" ? e.message : "The provider returned an error.";
    return s;
  }

  if (type === "content_block_start") {
    const b = ev.content_block as Record<string, unknown> | undefined;
    if (b?.type === "tool_use") {
      s.blocks.set(index, { id: String(b.id ?? ""), name: String(b.name ?? ""), json: "" });
    }
  } else if (type === "content_block_delta") {
    const d = ev.delta as Record<string, unknown> | undefined;
    if (d?.type === "text_delta" && typeof d.text === "string") s.text += d.text;
    else if (d?.type === "input_json_delta" && typeof d.partial_json === "string") {
      const b = s.blocks.get(index);
      // ⚠ Concatenated, NOT parsed per fragment.
      if (b) b.json += d.partial_json;
    }
  } else if (type === "content_block_stop") {
    const b = s.blocks.get(index);
    if (b) {
      s.done.push({ type: "tool_use", id: b.id, name: b.name, input: parseToolInput(b.json) });
      s.blocks.delete(index);
    }
  } else if (type === "message_delta") {
    const d = ev.delta as Record<string, unknown> | undefined;
    if (typeof d?.stop_reason === "string") s.stopReason = d.stop_reason;
  }
  return s;
}

/** The finished response for an accumulated stream. */
export function finishStream(s: StreamState): ChatResponse {
  /* ⚠ First: a stream that errored has no trustworthy stop reason. */
  if (s.error) {
    return { stopReason: "error", text: s.text, toolCalls: [], message: s.error };
  }
  /*
   * ⚠⚠ Then: a stream that ended mid-frame WITHOUT ever sending a stop reason.
   * `normalizeStop(null, …)` below answers `end_turn`, which is the inference
   * this branch exists to stop — a shortened answer reported as a finished one.
   * ⚠ Gated on `s.stopReason === null`, and that conjunction is the point: a
   * stream that already TOLD us why it stopped and then dropped a trailing
   * partial keep-alive lost nothing, and calling that an error would break
   * working turns. See `truncatedStreamMessage`.
   * ⚠ `toolCalls` are dropped, for the same reason the error branch drops them:
   * `input_json_delta` fragments tool arguments, so a call assembled from a
   * truncated stream is a plausible-looking object built from half its
   * arguments — dispatched against the user's document.
   */
  if (s.truncated !== null && s.stopReason === null) {
    return {
      stopReason: "error",
      text: s.text,
      toolCalls: [],
      message: truncatedStreamMessage(s.truncated),
    };
  }
  if (s.stopReason === "refusal") {
    return parseResponse({ stop_reason: "refusal" });
  }
  return {
    stopReason: normalizeStop(s.stopReason, s.done.length > 0),
    text: s.text,
    toolCalls: s.done,
  };
}

/**
 * The adapter object (`spec_hard.md` §H1.2b).
 *
 * ⚠ A thin wrapper over the functions above, existing so the conformance suite
 * can run the SAME assertions against all three adapters. §H1.2b: *"One
 * conformance test suite, run against every adapter … without it, adapter five
 * regresses adapter two silently."* A suite written against three different
 * module shapes is three suites.
 */
export const anthropicAdapter: ProviderAdapter = {
  id: "anthropic",
  path: () => MESSAGES_PATH,
  buildRequest,
  parseResponse: (raw) => parseResponse((raw ?? {}) as RawResponse),
  emptyStream,
  textSoFar: (state) => (state as { text?: string }).text ?? "",
  applyStreamEvent: (state, ev) => applyStreamEvent(state as StreamState, ev),
  noteStreamTruncated: (state, tail) => {
    (state as StreamState).truncated = tail;
  },
  finishStream: (state) => finishStream(state as StreamState),
};
