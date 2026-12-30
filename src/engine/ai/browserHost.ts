import { hasTauri } from "../../ipc/commands";
import { KEYLESS_PROVIDERS, type ChatResponse, type ProviderId } from "./gateway";
import { adapterFor } from "./providers/registry";
import { setAiHost, type AiHost, type ChatSend } from "./runtime";
import {
  LOCAL_MODEL_DEFAULTS,
  computeLocalRetryDelayMs,
  isRetryableLocalError,
  trimContextForLocalModel,
} from "./localModelHealth";

/**
 * The browser transport (§H1.2, browser half).
 *
 * ⚠⚠ **This serves the KEYLESS providers only, and that is the design, not a
 * first cut.** §H1.2 puts the wire in Rust so the API key is read from
 * `secrets.json` there and never returned to TS — §H1.6 gate 5 asks that *"the
 * key string never appears in a webview-reachable object"*. A browser has no
 * Rust and no vault, so a browser transport for Anthropic / OpenAI / Gemini
 * could only work by putting a key back into the webview, which is the exact
 * thing the gate forbids and which `secretsStore.ts` was rewritten to undo.
 *
 * Ollama and LM Studio need **no key at all** (`KEYLESS_PROVIDERS`), so they
 * are reachable from a page without weakening anything. That is why the
 * supported set is derived from `KEYLESS_PROVIDERS` rather than listed here:
 * the rule is "no credential is involved", and a hand-written list would be a
 * second answer to that question that drifts from the first.
 *
 * ⚠ The remaining option for cloud providers is a proxy **we** host, which is
 * infrastructure that does not exist and which would make a local-first AEC
 * tool phone home through our servers to answer a question about the user's
 * drawing. {@link browserUnsupportedReason} says so rather than implying a
 * setting would fix it.
 *
 * ⚠ **No `stream: true` is set here.** Every adapter already sets it in
 * `buildRequest` (all three say "Rule 2 — stream, always"), so this file never
 * decides; it only reads what comes back.
 */

/** Providers this transport can serve — exactly the ones needing no credential. */
export const BROWSER_PROVIDERS: ReadonlySet<ProviderId> = KEYLESS_PROVIDERS;

const PROVIDER_DISPLAY: Partial<Record<ProviderId, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Gemini",
  ollama: "Ollama",
  lmstudio: "LM Studio",
};

/**
 * Why this provider cannot be served from a page, or `null` if it can.
 *
 * ⚠ Phrased as a capability limit, not a configuration problem — the same rule
 * `NO_TRANSPORT_REASON` follows. Typing a key into Settings is precisely the
 * wrong thing to go and do, so the message must not leave it as an option.
 */
export function browserUnsupportedReason(provider: ProviderId): string | null {
  if (BROWSER_PROVIDERS.has(provider)) return null;
  const name = PROVIDER_DISPLAY[provider] ?? provider;
  const local = [...BROWSER_PROVIDERS].map((p) => PROVIDER_DISPLAY[p] ?? p).join(" or ");
  return (
    `${name} is unavailable in the browser build because API keys are only stored securely in the ` +
    `desktop app. Run the desktop app for ${name}, or switch the provider to ${local}, which run ` +
    `locally without an API key. Adding a key in Settings will not change this.`
  );
}

/**
 * Split an SSE buffer into complete `data:` payloads and the incomplete tail.
 *
 * ⚠⚠ **A network chunk is not an SSE event.** Chunks split anywhere, including
 * mid-line and mid-JSON, and `input_json_delta` fragments TOOL ARGUMENTS across
 * events precisely here (§H1.2a rule 6). Anything treating one `read()` as one
 * event corrupts tool input rather than failing — plausible arguments, on a
 * document.
 *
 * ⚠⚠ **This is a second implementation of `drain_sse` in
 * `src-tauri/src/ai/mod.rs`, and that is a real cost, taken knowingly.** Rust
 * cannot run in a page, so the alternative is no browser transport at all. The
 * mitigation is that its test file replays *the Rust test vectors verbatim* —
 * a split mid-JSON, a `\r\n\r\n` terminator, `event:` lines, `:` keep-alive
 * comments and OpenAI's `[DONE]` — so the two drifting apart fails a test here
 * rather than truncating an answer in the field.
 */
export function drainSse(buffer: string): { frames: string[]; rest: string } {
  const frames: string[] = [];
  let rest = buffer;
  for (;;) {
    // ⚠ The longer terminator first, or "\r\n\r\n" is found as "\n\n" and a
    // stray \r rides on the payload. Same order as the Rust.
    const crlf = rest.indexOf("\r\n\r\n");
    const lf = rest.indexOf("\n\n");
    const cut = crlf !== -1 ? { at: crlf, width: 4 } : lf !== -1 ? { at: lf, width: 2 } : null;
    if (!cut) break;
    const frame = rest.slice(0, cut.at + cut.width);
    rest = rest.slice(cut.at + cut.width);
    for (const raw of frame.split("\n")) {
      const line = raw.replace(/\r+$/, "");
      if (!line.startsWith("data:")) continue;
      const payload = line.slice("data:".length).trim();
      // ⚠ `[DONE]` is OpenAI's terminator, not a message. Forwarding it makes
      // the adapter parse "[DONE]" as JSON and fail at the very last frame.
      if (payload && payload !== "[DONE]") frames.push(payload);
    }
  }
  return { frames, rest };
}

/**
 * Fold one raw `data:` payload into an adapter's stream state.
 *
 * ⚠ Unparseable frames are SKIPPED, not fatal — providers emit pings and other
 * housekeeping, and failing a whole turn on one keep-alive would throw away a
 * completed answer. Mirrors `applyDelta` in `tauriHost.ts`.
 */
export function foldFrame(
  adapter: { applyStreamEvent(state: unknown, ev: Record<string, unknown>): unknown },
  state: unknown,
  payload: string,
): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return false;
  }
  /*
   * ⚠⚠⚠ `JSON.parse` SUCCEEDS ON `null`, `"str"`, `42` AND `[…]` — the `catch`
   * above only covers text that is not JSON at all. Handing any of those to an
   * adapter throws a TypeError on the first property read (measured 2026-08-31:
   * `null` throws in ALL THREE adapters), and that throw happens INSIDE the
   * stream listener, where nothing resolves or rejects the turn's promise. The
   * turn then HANGS on "Working…" for ever — strictly worse than the silent drop
   * this file's error handling exists to prevent, because a hang records nothing
   * in either direction.
   * ⚠ Found by Record 08's rule: put frames in the table that NOBODY HAS EVER
   * SENT, and treat a mutation whose failure names nothing as the signal.
   */
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  adapter.applyStreamEvent(state, parsed as Record<string, unknown>);
  return true;
}

/**
 * The bytes left when the connection closed, if the stream ended MID-FRAME —
 * otherwise null.
 *
 * ⚠⚠ **This is the observable the truncation defect needed, and it already
 * existed; it was being thrown away.** Whatever follows the last event
 * terminator is by definition incomplete, and the transport's final flush
 * either recovers it (a last frame that simply lacked its trailing blank line)
 * or silently drops it (a frame cut mid-JSON). Those two look identical from
 * `finishStream`, which is how a shortened answer came back as `end_turn`.
 *
 * ⚠ **A BOOLEAN PLUS THE BYTES, NOT A COUNT.** The whole tail is returned
 * verbatim: for a truncated frame the raw text *is* the diagnosis, because it
 * stops mid-token and names what was being sent.
 *
 * ⚠⚠ **THE FALSE POSITIVE THIS IS SHAPED TO AVOID.** A tail is not a
 * truncation merely for lacking a terminator — `data: [DONE]`, a `:` keep-alive
 * comment and an `event:` line are all COMPLETE lines that a server may leave
 * unterminated at a clean close, and flagging those would call every ordinary
 * turn against such a server incomplete. What is reported is narrower: a
 * `data:` payload that is not complete JSON, or a line so short it is not yet a
 * field at all (no colon anywhere — `da`, the two bytes of a `data:` that never
 * finished arriving).
 *
 * ⚠ **A LIMIT, MEASURED AND NOT FIXED:** a stream cut on a clean event
 * boundary leaves NO tail, so this cannot see it. That case is indistinguishable
 * from a terse-but-well-behaved server from inside the tool — see the caller's
 * note on why the finish-reason test is a conjunction rather than the whole
 * rule.
 *
 * ⚠ Mirrored by `unrecovered_tail` in `src-tauri/src/ai/mod.rs`, for the reason
 * {@link drainSse} already gives: Rust cannot run in a page. The vectors are
 * replayed on both sides.
 */
export function unrecoveredTail(rest: string): string | null {
  if (rest.trim() === "") return null;
  for (const raw of rest.split("\n")) {
    const line = raw.replace(/\r+$/, "");
    if (line === "") continue;
    // A comment carries no content — losing half of one loses nothing.
    if (line.startsWith(":")) continue;
    if (line.startsWith("data:")) {
      const payload = line.slice("data:".length).trim();
      // ⚠ `[DONE]` is OpenAI's terminator and an empty `data:` is a keep-alive.
      // Both are complete lines; neither is a lost frame.
      if (payload === "" || payload === "[DONE]") continue;
      try {
        JSON.parse(payload);
      } catch {
        return rest;
      }
      continue;
    }
    // ⚠ Any other field line is complete iff it actually has a field
    // separator. `event: ping` does; `da` — a `data:` cut after two bytes —
    // does not, and that is row four of the measured table.
    if (line.includes(":")) continue;
    return rest;
  }
  return null;
}

/** Join a base URL and an adapter path without doubling or dropping the slash. */
export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

/**
 * What {@link send} needs from the outside world. Injected so the transport is
 * testable without a network, a browser or a running Ollama.
 */
export interface BrowserHostDeps {
  fetch: typeof globalThis.fetch;
}

export function makeSend(deps: BrowserHostDeps): ChatSend {
  return async (req, ctx) => {
    // ⚠ Checked HERE as well as in `blockingReasons`, and not only there. A
    // headless dispatch from the MCP bridge or an Action Wizard macro reaches
    // `host.send` without the panel's preflight ever running, and the provider
    // can be changed in Settings after the host was installed.
    const unsupported = browserUnsupportedReason(ctx.provider);
    if (unsupported) throw new Error(unsupported);

    const adapter = adapterFor(ctx.provider);
    const url = joinUrl(ctx.baseUrl, adapter.path(req));
    const trimmedReq =
      req.system.length > 0
        ? {
            ...req,
            system: req.system.map((blk) =>
              blk.text.length > LOCAL_MODEL_DEFAULTS.maxContextChars
                ? { ...blk, text: trimContextForLocalModel(blk.text) }
                : blk,
            ),
          }
        : req;
    const payload = JSON.stringify(adapter.buildRequest(trimmedReq));
    let res: Response | null = null;
    for (let attempt = 0; attempt <= LOCAL_MODEL_DEFAULTS.maxRetries; attempt++) {
      try {
        res = await deps.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: payload,
          ...(ctx.abortSignal ? { signal: ctx.abortSignal } : {}),
        });
        if (!res.ok && !ctx.abortSignal?.aborted && attempt < LOCAL_MODEL_DEFAULTS.maxRetries && isRetryableLocalError(res.status, "")) {
          await new Promise((r) => setTimeout(r, computeLocalRetryDelayMs(attempt)));
          continue;
        }
        break;
      } catch (e) {
        if (ctx.abortSignal?.aborted) {
          throw new Error("Request cancelled.");
        }
        const msg = String(e);
        if (attempt < LOCAL_MODEL_DEFAULTS.maxRetries && isRetryableLocalError(0, msg)) {
          await new Promise((r) => setTimeout(r, computeLocalRetryDelayMs(attempt)));
          continue;
        }
        // ⚠⚠ THIS IS THE FAILURE THIS TRANSPORT ACTUALLY HITS, and the browser
        // gives it the least useful message in the platform: `TypeError: Failed
        // to fetch`, with no status, no body and nothing in it naming CORS.
        throw new Error(
          `Could not reach ${ctx.provider} at ${url}. ${corsHint(ctx.provider)} ` +
            `The underlying error carries no detail — a browser reports a blocked cross-origin ` +
            `request and a genuinely unreachable server identically (${msg}).`,
        );
      }
    }
    if (!res) throw new Error(`Could not reach ${ctx.provider} at ${url}.`);

    if (!res.ok) {
      // ⚠ The body is included: a local provider's most common failure is
      // "model not found", which is the one thing that tells the user what to
      // pull. `truncate` keeps a stack-trace-sized HTML error page out of a
      // dialog.
      const body = await res.text().catch(() => "");
      throw new Error(
        `${ctx.provider} refused the request (HTTP ${res.status}). ${truncate(body.trim(), 400)}`.trim(),
      );
    }
    if (!res.body) {
      throw new Error(
        `${ctx.provider} returned no response body to stream. The adapters all request a streamed ` +
          `response, so a body-less 200 means the endpoint at ${ctx.baseUrl} is not the one expected.`,
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const state = adapter.emptyStream();
    let buffer = "";

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // ⚠ `stream: true` on the decoder, for the same reason the SSE buffer
        // exists: a chunk can split a multi-byte UTF-8 character, and decoding
        // each chunk independently turns one é into two replacement chars.
        buffer += decoder.decode(value, { stream: true });
        const { frames, rest } = drainSse(buffer);
        buffer = rest;
        let applied = false;
        for (const f of frames) applied = foldFrame(adapter, state, f) || applied;
        // ⚠ Only on a frame that actually applied — calling back on pings would
        // repaint identical text on every keep-alive.
        if (applied) ctx.onText?.(adapter.textSoFar(state));
      }
      // ⚠ Flush what the decoder held back, then drain once more. A stream
      // whose final frame arrives without a trailing blank line would otherwise
      // be dropped — the last frame is the one carrying the stop reason.
      buffer += decoder.decode();
      // ⚠⚠ Classified BEFORE the synthesised drain below, which consumes the
      // buffer. Order matters and nothing else here depends on it, which is
      // exactly the kind of coupling that gets "tidied" apart.
      const tail = unrecoveredTail(buffer);
      const { frames } = drainSse(buffer.endsWith("\n\n") ? buffer : buffer + "\n\n");
      for (const f of frames) foldFrame(adapter, state, f);
      /*
       * ⚠⚠ AFTER the folding, never before: `finishStream` decides whether this
       * truncation matters by asking whether a stop reason ever arrived, and
       * that answer is only settled once every recoverable frame is in. The
       * adapter owns that judgement — from out here `end_turn` and "no reason
       * at all" are the same value.
       */
      if (tail !== null) adapter.noteStreamTruncated(state, tail);
    } finally {
      // ⚠ Releases the lock even when the loop threw, so an aborted turn does
      // not leave the body locked against a retry on the same connection.
      reader.releaseLock();
    }

    return adapter.finishStream(state) as ChatResponse;
  };
}

/**
 * What to try when a page cannot reach a local provider.
 *
 * ⚠ Per provider, because the setting is per provider and generic advice
 * ("check CORS") is what the user already knows by the time they read it.
 */
export function corsHint(provider: ProviderId): string {
  const shared =
    "Check the server is running, and that it is allowing requests from this page's origin — " +
    "a browser blocks a cross-origin response the server was happy to send.";
  if (provider === "lmstudio")
    return `${shared} In LM Studio that is the CORS toggle on the local server panel; it is off by default.`;
  if (provider === "ollama")
    return `${shared} Ollama takes an allow-list in the OLLAMA_ORIGINS environment variable.`;
  return shared;
}

function truncate(s: string, n: number): string {
  return [...s].length <= n ? s : [...s].slice(0, n).join("") + "…";
}

/**
 * Install the browser transport, if this is NOT the desktop app.
 *
 * ⚠ Returns false under Tauri: `installTauriAiHost` serves that build and can
 * reach every provider, so installing this one there would REPLACE a working
 * six-provider transport with a two-provider one. The order at the call site
 * matters and is asserted in the tests.
 */
export function installBrowserAiHost(extra: Omit<AiHost, "send"> = {}): boolean {
  if (hasTauri()) return false;
  setAiHost({
    send: makeSend({ fetch: (...a) => globalThis.fetch(...a) }),
    unsupportedReason: browserUnsupportedReason,
    ...extra,
  });
  return true;
}
