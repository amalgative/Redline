import type { ChatRequest, ChatResponse } from "../gateway";

/**
 * The shape every provider adapter implements (`spec_hard.md` §H1.2b).
 *
 * §H1.2b is candid that six providers is "roughly 3× the gateway work of the
 * two-provider path" and names the structure that keeps that cost **linear
 * rather than compounding**: one request/response shape, three adapters, and
 * **one conformance suite run against every one of them** — *"without it,
 * adapter five regresses adapter two silently."* This interface is what makes
 * that suite possible: it is the thing the suite is written against.
 *
 * ⚠ `streamState` is deliberately `unknown` to the caller. Each provider
 * accumulates a stream differently (Anthropic keys content blocks by index,
 * OpenAI keys tool-call fragments by index inside a delta, Gemini re-sends whole
 * candidates), and a shared state shape would either leak one provider's model
 * into the others or become a lowest common denominator that loses tool
 * arguments. The adapter owns its state; only `finishStream` has to agree.
 */
export interface ProviderAdapter {
  id: "anthropic" | "openai" | "gemini";
  /**
   * The path to POST to, relative to the configured base URL.
   *
   * ⚠ It takes the request because **Gemini puts the model IN the path**
   * (`/v1beta/models/{model}:streamGenerateContent`), where the other two put it
   * in the body. A constant would have forced Gemini into a special case at
   * every call site.
   */
  path(req: ChatRequest): string;
  buildRequest(req: ChatRequest): Record<string, unknown>;
  parseResponse(raw: unknown): ChatResponse;
  emptyStream(): unknown;
  applyStreamEvent(state: unknown, ev: Record<string, unknown>): unknown;
  /**
   * The assistant text accumulated so far, mid-stream.
   *
   * ⚠ All three adapters already accumulate it — every `StreamState` in this
   * directory starts `{ text: "" }` — but the state is `unknown` at this seam,
   * so nothing outside the adapter could read it. That is the whole reason the
   * app showed "Working…" and then the finished turn in one jump while Rust had
   * been streaming `ai://delta` the entire time: the tokens existed and had no
   * way out.
   *
   * ⚠ Returns the WHOLE text so far, not the last fragment. A consumer that
   * appended fragments would have to replay them in order and never miss one;
   * handing back the accumulation makes a dropped or duplicated event a
   * cosmetic flicker instead of corrupted prose.
   */
  textSoFar(state: unknown): string;
  /**
   * Record that the connection ended while an SSE frame was still incomplete.
   *
   * ⚠⚠ **`end_turn` IS INFERRED FROM THE ABSENCE OF A FINISH REASON, and that
   * inference is what makes a truncated stream indistinguishable from a
   * finished one.** Measured 2026-08-31: a stream closed mid-frame loses its
   * tail — the half-parsed payload fails `JSON.parse`, the transport drops it
   * like a keep-alive, and `finishStream` says `end_turn`. **A shortened answer
   * presented as a complete one**, and the only failure of that family a user
   * cannot see: the other end-badly cases are loud or harmless.
   *
   * ⚠ **An adapter ends a stream with a reason it was GIVEN.** "The connection
   * stopped and I never got one" is its own stop reason, not `end_turn`.
   *
   * ⚠⚠ **A BOOLEAN PLUS THE OFFENDING BYTES, NEVER A COUNT.** A count says
   * something went wrong; the bytes say WHAT — and for a truncated frame the
   * raw text *is* the diagnosis, because it stops mid-token. `tail` is those
   * bytes, verbatim as they came off the wire.
   *
   * ⚠ The transport calls this AFTER every recoverable frame has been folded,
   * so `finishStream` sees a settled state and can ask whether a finish reason
   * ever arrived. It is the adapter that answers that — the transport cannot,
   * because `end_turn` and "no reason at all" leave `finishStream` looking
   * identical from outside.
   */
  noteStreamTruncated(state: unknown, tail: string): void;
  finishStream(state: unknown): ChatResponse;
}

/**
 * How much of a truncated tail to carry into the message.
 *
 * ⚠ Enough that the diagnosis survives — a truncated frame's value is that it
 * stops mid-token, and a 40-character window usually cuts before the token that
 * names what was being sent. Short enough that a provider mid-way through a
 * multi-kilobyte `input_json_delta` does not put the whole thing in a dialog.
 */
export const TRUNCATED_TAIL_CHARS = 200;

/**
 * The one wording for a stream that ended mid-frame.
 *
 * ⚠ **One builder, three adapters.** The same sentence written out three times
 * is three sentences that drift, and this one has to keep saying two things
 * that are easy to lose: that the answer is INCOMPLETE (not merely that
 * something errored), and that no stop reason was ever received. Neither is
 * recoverable from the bytes alone.
 *
 * ⚠ It does not name a setting or blame the user's configuration. A connection
 * dying mid-frame is not something a preference fixes, and pointing at one
 * sends the reader to change something that was never wrong.
 */
export function truncatedStreamMessage(tail: string): string {
  const shown = [...tail].length <= TRUNCATED_TAIL_CHARS
    ? tail
    : [...tail].slice(0, TRUNCATED_TAIL_CHARS).join("") + "…";
  return (
    "The connection closed while a frame was still arriving, so this answer is INCOMPLETE — " +
    "the provider never sent a stop reason, and what is shown above stops wherever the stream " +
    `did. The last bytes received, unparsed: ${JSON.stringify(shown)}`
  );
}

// ── Tool names: the constraint that differs per provider ──────────────────

/**
 * ⚠⚠ **OpenAI does not allow `.` in a function name, and every action here has
 * one.**
 *
 * The conductor's names are `namespace.action` — `markup.draw`, `search.text`,
 * `ai.ask`. OpenAI's function-name grammar is `^[a-zA-Z0-9_-]{1,64}$`: a dot is
 * rejected, so **the entire tool list would be refused** by an API that
 * otherwise looks identical to the one being tested against. Anthropic and
 * Gemini both accept dots.
 *
 * So the OpenAI adapter encodes on the way out and decodes on the way back. The
 * risk that creates is a COLLISION: `markup.draw` and `markup_draw` both encode
 * to `markup_draw`, and the decode would then route a tool call to the wrong
 * action — silently, with plausible parameters, on a document.
 *
 * ⚠ `assertInjective` is the guard, and it must be run against the REAL
 * manifest rather than trusted. Today no action name contains an underscore;
 * "today" is exactly the assumption that rots.
 */
const DOT = ".";
const ENCODED_DOT = "__";

/**
 * `markup.draw` → `markup__draw`.
 *
 * ⚠ Two underscores, not one. A single underscore collides with any future
 * action name that contains one; a doubled separator only collides with a name
 * that already contains a doubled underscore, which {@link assertInjective}
 * then catches outright. It is a narrower hazard, and a checked one.
 */
export function encodeToolName(name: string): string {
  return name.split(DOT).join(ENCODED_DOT);
}

/** `markup__draw` → `markup.draw`. */
export function decodeToolName(name: string): string {
  return name.split(ENCODED_DOT).join(DOT);
}

/** OpenAI's function-name grammar. */
export const OPENAI_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Throw if encoding these names would lose information.
 *
 * ⚠ **Called at request-build time, not at startup.** The manifest grows as
 * actions are registered, and a check that ran once at boot would pass while a
 * later action introduced the collision. The cost is a `Set` per request, which
 * is nothing next to a round trip.
 */
export function assertInjective(names: readonly string[]): void {
  const seen = new Map<string, string>();
  for (const n of names) {
    const enc = encodeToolName(n);
    const clash = seen.get(enc);
    if (clash !== undefined) {
      throw new Error(
        `Two actions encode to the same OpenAI tool name: ${JSON.stringify(clash)} and ` +
          `${JSON.stringify(n)} both become ${JSON.stringify(enc)}. A tool call would be routed to ` +
          `whichever decoded first — with plausible parameters, on the user's document. Rename one.`,
      );
    }
    if (!OPENAI_NAME_RE.test(enc)) {
      throw new Error(
        `Action ${JSON.stringify(n)} encodes to ${JSON.stringify(enc)}, which OpenAI will reject: a ` +
          `function name must match ${OPENAI_NAME_RE}. The whole tool list is refused, not just this one.`,
      );
    }
    seen.set(enc, n);
  }
}

// ── Shared parsing helpers ───────────────────────────────────────────────

/**
 * Parse a tool call's arguments.
 *
 * ⚠ §H1.2a rule 6 — *"Never string-match a tool call's serialized input — parse
 * it. Escaping of Unicode and forward slashes varies, and a drawing is full of
 * `A-101` and `DETAIL.A`."* An unparseable input yields `{}` so the conductor's
 * Zod schema reports it, rather than a half-matched argument reaching a
 * document.
 */
export function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== "string") return {};
  const text = raw.trim();
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** The JSON Schema for a tool, as every provider wants its parameters. */
export function schemaOf(tool: { inputSchema: Record<string, unknown> }): Record<string, unknown> {
  return tool.inputSchema;
}
