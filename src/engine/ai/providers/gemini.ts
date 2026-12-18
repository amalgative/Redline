import type { ChatMessage, ChatRequest, ChatResponse, StopReason, ToolUseBlock } from "../gateway";
import { parseArguments, truncatedStreamMessage, type ProviderAdapter } from "./adapter";

/**
 * The Gemini adapter (`spec_hard.md` §H1.2b).
 *
 * ⚠ It is the third genuinely distinct wire format, and it differs from the
 * other two in more places than its size suggests:
 *   - the **model goes in the PATH**, not the body;
 *   - messages are `contents` with `parts`, and the assistant's role is
 *     **`model`**, not `assistant`;
 *   - the system prompt is `systemInstruction`, a sibling of `contents`;
 *   - tool arguments arrive as an **object already**, not a JSON string;
 *   - `maxOutputTokens` lives under `generationConfig`.
 *
 * ⚠ **No HTTP here** (§H1.2) — the key is read in Rust and attached there as
 * `x-goog-api-key`.
 */

/**
 * ⚠ `?alt=sse` is not optional. Without it `streamGenerateContent` returns a
 * JSON **array** streamed as it is built, not Server-Sent Events — the Rust
 * framer looks for `data:` lines, finds none, and the turn ends having produced
 * nothing at all. That failure is silent: a valid HTTP 200, zero frames.
 */
/**
 * The key Gemini requires echoed back on a `functionCall` part.
 *
 * ⚠ Named as a constant so the two places that must agree — the parse and the
 * re-emit — cannot drift. A typo in either is a 400 on the second step of a
 * tool turn, and nothing earlier fails.
 */
const THOUGHT_SIGNATURE = "thoughtSignature";

/** Gemini's own function-call id, carried through `meta`. */
const CALL_ID = "callId";

export function streamPath(model: string): string {
  return `/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
}

export function buildRequest(req: ChatRequest): Record<string, unknown> {
  const system = req.system.map((b) => b.text).join("\n\n");
  return {
    contents: req.messages.map(toContent),
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    ...(req.tools.length
      ? {
          tools: [
            {
              functionDeclarations: req.tools.map((t) => ({
                name: t.name,
                description: t.description,
                /*
                 * ⚠⚠⚠ `parametersJsonSchema`, NOT `parameters` — measured against the
                 * live API on 2026-09-14. `parameters` takes Google's OpenAPI SUBSET,
                 * and refused EVERY request the app sends with a 400: all 137 manifest
                 * schemas carry `$schema` and `additionalProperties` (zod-to-json-schema
                 * emits both), and stripping those two only uncovers `exclusiveMinimum`,
                 * `const` and array-valued `type`. So no Gemini turn could even start.
                 * `parametersJsonSchema` takes the JSON Schema as-is.
                 * ⚠ The same code worked live on 2026-07-28 (905e65d). Why it stopped
                 * is NOT KNOWN — nothing in this repo changed; do not write a cause in.
                 * ⚠ The live proof is partial: the request PASSES validation (a bogus
                 * field beside it still 400s, so validation runs first), but the key's
                 * project had no credit, so no answer came back. Re-run a live turn.
                 */
                parametersJsonSchema: t.inputSchema,
              })),
            },
          ],
        }
      : {}),
    generationConfig: {
      // ⚠ `maxOutputTokens`, and nested. A top-level `max_tokens` is ignored
      // rather than rejected, so the cap silently does not apply.
      maxOutputTokens: req.maxTokens,
      ...(req.effort ? { thinkingConfig: { thinkingLevel: req.effort.toUpperCase() } } : {}),
    },
  };
}

function toContent(m: ChatMessage): Record<string, unknown> {
  const parts: Record<string, unknown>[] = [];
  for (const c of m.content) {
    if (c.type === "text") parts.push({ text: c.text });
    else if (c.type === "image") {
      parts.push({ inlineData: { mimeType: c.mediaType, data: c.data } });
    } else if (c.type === "tool_use") {
      // ⚠⚠ `thoughtSignature` is a SIBLING of `functionCall` on the part, and
      // it must come back verbatim. Without it the next request is rejected
      // 400: "Function call is missing a thought_signature in functionCall
      // parts. This is required for tools to work correctly." That makes the
      // SECOND step of every tool turn fail — the loop can call a tool once and
      // never use the result. Found only against the live API.
      const sig = c.meta?.[THOUGHT_SIGNATURE];
      const callId = c.meta?.[CALL_ID];
      parts.push({
        functionCall: {
          name: c.name,
          args: c.input,
          // ⚠ Gemini DOES issue a call id now, contradicting the older
          // assumption that it matches by name alone. Echo it when we have it;
          // `name` stays because `functionResponse` is still matched by it.
          ...(typeof callId === "string" && callId ? { id: callId } : {}),
        },
        ...(typeof sig === "string" && sig ? { [THOUGHT_SIGNATURE]: sig } : {}),
      });
    }
    else if (c.type === "tool_result") {
      parts.push({
        functionResponse: {
          // ⚠ Gemini matches a response to its call BY NAME, not by an id —
          // there is no `tool_use_id` equivalent. `toolUseId` carries the name
          // for this adapter (see `registry.ts`), because sending the id here
          // silently orphans the result: the model sees a response to a
          // function it never called.
          name: c.toolUseId,
          response: { content: c.content },
        },
      });
    }
  }
  // ⚠ `model`, not `assistant`. An unknown role is rejected outright, which is
  // at least loud — unlike most of the differences in this file.
  return { role: m.role === "assistant" ? "model" : "user", parts };
}

export function normalizeStop(reason: unknown, hasCalls: boolean): StopReason {
  if (hasCalls) return "tool_use";
  switch (reason) {
    case "MAX_TOKENS":
      return "max_tokens";
    // ⚠ Gemini's refusal vocabulary is several distinct values, and they arrive
    // as an ordinary 200 with empty content — §H1.2a rule 5's case exactly.
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
      return "refusal";
    default:
      return "end_turn";
  }
}

const REFUSAL_MESSAGE: Readonly<Record<string, string>> = {
  SAFETY: "The provider's safety filter stopped this response.",
  RECITATION: "The provider stopped this response because it was reciting training data.",
  BLOCKLIST: "The provider's blocklist stopped this response.",
  PROHIBITED_CONTENT: "The provider refused this request as prohibited content.",
  SPII: "The provider stopped this response because it contained personal information.",
};

interface RawCandidate {
  content?: { parts?: unknown };
  finishReason?: unknown;
}

export function parseResponse(raw: unknown): ChatResponse {
  const r = (raw ?? {}) as {
    candidates?: RawCandidate[];
    usageMetadata?: Record<string, unknown>;
    error?: { message?: unknown };
    promptFeedback?: { blockReason?: unknown };
  };

  if (r.error) {
    return {
      stopReason: "error",
      text: "",
      toolCalls: [],
      message: typeof r.error.message === "string" ? r.error.message : "The provider returned an error.",
    };
  }

  // ⚠ A blocked PROMPT has no candidates at all — only `promptFeedback`. Reading
  // `candidates[0]` first gives `undefined` and reports a cheerful empty answer.
  const blocked = r.promptFeedback?.blockReason;
  if (typeof blocked === "string" && blocked) {
    return {
      stopReason: "refusal",
      text: "",
      toolCalls: [],
      message: REFUSAL_MESSAGE[blocked] ?? `The provider refused this request (${blocked}).`,
    };
  }

  const cand = r.candidates?.[0];
  const { text, calls } = partsOf(cand?.content?.parts);
  const finish = cand?.finishReason;
  const stopReason = normalizeStop(finish, calls.length > 0);
  return {
    stopReason,
    text,
    toolCalls: calls,
    ...(stopReason === "refusal" && typeof finish === "string"
      ? { message: REFUSAL_MESSAGE[finish] ?? `The provider stopped this response (${finish}).` }
      : {}),
    ...(usageFrom(r.usageMetadata) ? { usage: usageFrom(r.usageMetadata) } : {}),
  };
}

function usageFrom(u: Record<string, unknown> | undefined): ChatResponse["usage"] {
  if (!u) return undefined;
  const input = typeof u.promptTokenCount === "number" ? u.promptTokenCount : 0;
  const output = typeof u.candidatesTokenCount === "number" ? u.candidatesTokenCount : 0;
  const cacheRead = typeof u.cachedContentTokenCount === "number" ? u.cachedContentTokenCount : undefined;
  return { input, output, ...(cacheRead !== undefined ? { cacheRead } : {}) };
}

function partsOf(parts: unknown): { text: string; calls: ToolUseBlock[] } {
  if (!Array.isArray(parts)) return { text: "", calls: [] };
  let text = "";
  const calls: ToolUseBlock[] = [];
  for (const p of parts) {
    const part = (p ?? {}) as { text?: unknown; functionCall?: { name?: unknown; args?: unknown } };
    if (typeof part.text === "string") text += part.text;
    if (part.functionCall) {
      const name = String(part.functionCall.name ?? "");
      // ⚠ The signature rides on the PART, not inside `functionCall`.
      const sig = (p as { thoughtSignature?: unknown }).thoughtSignature;
      const callId = (part.functionCall as { id?: unknown }).id;
      const meta: Record<string, unknown> = {};
      if (typeof sig === "string" && sig) meta[THOUGHT_SIGNATURE] = sig;
      if (typeof callId === "string" && callId) meta[CALL_ID] = callId;
      calls.push({
        type: "tool_use",
        // ⚠ The NAME, not Gemini's own call id — a `functionResponse` is matched
        // by name, and `agent.ts` echoes `call.id` straight into `toolUseId`.
        // Gemini's id is carried in `meta` instead, so both survive.
        id: name,
        name,
        // ⚠ Already an object, unlike OpenAI's JSON string. `parseArguments`
        // accepts both, so rule 6 holds either way.
        input: parseArguments(part.functionCall.args),
        ...(Object.keys(meta).length ? { meta } : {}),
      });
    }
  }
  return { text, calls };
}

// ── Streaming ────────────────────────────────────────────────────────────

/**
 * ⚠ Gemini streams **whole candidates**, each carrying the parts produced since
 * the last chunk — not per-field deltas. So accumulation is concatenation of
 * successive parses, and a tool call arrives COMPLETE in one chunk rather than
 * fragmented. That is simpler than the other two adapters and the reason this
 * state is so small; do not "align" it with theirs.
 */
export interface StreamState {
  text: string;
  calls: ToolUseBlock[];
  finish: unknown;
  usage: ChatResponse["usage"];
  blocked: string | null;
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
  calls: [],
  finish: null,
  usage: undefined,
  blocked: null,
  error: null,
  truncated: null,
});

export function applyStreamEvent(s: StreamState, ev: Record<string, unknown>): StreamState {
  /*
   * ⚠⚠ Before `candidates`, which is undefined on an error chunk — Gemini
   * returns `{"error":{...}}` inside a 200 stream. `parseResponse` already reads
   * `r.error`; this twin did not, so the frame was discarded and the turn ended
   * `end_turn` with no text and the panel said "stopped: finished".
   */
  if (ev.error) {
    const e = ev.error as { message?: unknown };
    s.error = typeof e.message === "string" ? e.message : "The provider returned an error.";
    return s;
  }

  const r = ev as {
    candidates?: RawCandidate[];
    usageMetadata?: Record<string, unknown>;
    promptFeedback?: { blockReason?: unknown };
  };
  const blocked = r.promptFeedback?.blockReason;
  if (typeof blocked === "string" && blocked) s.blocked = blocked;

  const u = usageFrom(r.usageMetadata);
  if (u) s.usage = u;

  const cand = r.candidates?.[0];
  if (!cand) return s;
  if (cand.finishReason != null) s.finish = cand.finishReason;
  const { text, calls } = partsOf(cand.content?.parts);
  s.text += text;
  s.calls.push(...calls);
  return s;
}

export function finishStream(s: StreamState): ChatResponse {
  /* ⚠ First: a stream that errored has no trustworthy finish reason. */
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
   * ⚠ Gated on BOTH reason-bearing fields being unset, and that conjunction is
   * the point: a stream that already TOLD us why it stopped and then dropped a
   * trailing partial keep-alive lost nothing, and calling that an error would
   * break working turns. ⚠ `blocked` is read too because Gemini carries a
   * refusal on `promptFeedback` rather than on `finishReason`, so `finish`
   * alone would call a completed refusal a truncation.
   * ⚠ `toolCalls` are dropped, for the same reason the error branch drops them:
   * a call assembled from a truncated stream is a plausible-looking object
   * built from half its arguments — dispatched against the user's document.
   */
  if (s.truncated !== null && s.finish == null && s.blocked === null) {
    return {
      stopReason: "error",
      text: s.text,
      toolCalls: [],
      message: truncatedStreamMessage(s.truncated),
      ...(s.usage ? { usage: s.usage } : {}),
    };
  }
  if (s.blocked) {
    return {
      stopReason: "refusal",
      text: "",
      toolCalls: [],
      message: REFUSAL_MESSAGE[s.blocked] ?? `The provider refused this request (${s.blocked}).`,
      ...(s.usage ? { usage: s.usage } : {}),
    };
  }
  const stopReason = normalizeStop(s.finish, s.calls.length > 0);
  return {
    stopReason,
    text: s.text,
    toolCalls: s.calls,
    ...(stopReason === "refusal" && typeof s.finish === "string"
      ? { message: REFUSAL_MESSAGE[s.finish] ?? `The provider stopped this response (${s.finish}).` }
      : {}),
    ...(s.usage ? { usage: s.usage } : {}),
  };
}

export const geminiAdapter: ProviderAdapter = {
  id: "gemini",
  path: (req) => streamPath(req.model),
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
