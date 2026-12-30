import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { hasTauri } from "../../ipc/commands";
import type { ChatResponse } from "./gateway";
import type { ProviderAdapter } from "./providers/adapter";
import { adapterFor } from "./providers/registry";
import { setAiHost, type AiHost, type ChatSend } from "./runtime";

/**
 * The transport, wired to the Rust commands (`spec_hard.md` §H1.2).
 *
 * ⚠ **This file carries no key and builds no URL.** §0.2 puts both in Rust —
 * `src-tauri/src/ai/mod.rs` reads the provider and base URL from the same
 * `settings.json` the user configured and the key from `secrets.json`, so the
 * webview cannot choose where a request goes or which credential rides with it.
 * All that crosses the bridge is a path and a body.
 *
 * ⚠ **It streams, always**, because no adapter offers a non-streaming path and
 * the Anthropic one says why: *"making it an option would mean the timeout
 * appears only on the long answers, which are exactly the ones worth having."*
 * The Rust `ai_chat` command exists — §H1.2 names it, and it shares all of the
 * resolve / URL / key-scrub logic that is unit-tested there — but **nothing
 * calls it yet**, for that reason.
 *
 * ⚠ **The provider is never named here.** `adapterFor` resolves it, so adding
 * a seventh provider is a `gateway.ts` entry and nothing in this file. A
 * `switch` here would be a second place that has to know about Gemini.
 */

/** One `ai://delta` payload, as `src-tauri/src/ai/mod.rs` emits it. */
export interface DeltaEvent {
  id: string;
  data: string | null;
  done: boolean;
  error: string | null;
  /**
   * The bytes left on the wire when the connection closed MID-FRAME, on the
   * `done` event only.
   *
   * ⚠ Optional because it is read from an event Rust emits: an older binary
   * paired with newer TypeScript sends no such field, and `undefined` must mean
   * "nothing to report" rather than crash the listener.
   */
  truncated?: string | null;
}

/** What one delta means for a stream in progress. */
export type DeltaOutcome =
  /** Not ours, or housekeeping — carry on. */
  | { kind: "ignore" }
  | { kind: "applied" }
  | { kind: "done"; response: ChatResponse }
  | { kind: "error"; message: string };

/**
 * Fold one delta into the accumulating stream.
 *
 * ⚠ Extracted from the listener so the branching is testable without a Tauri
 * runtime: every interesting case here — a foreign id, an unparseable frame, an
 * error arriving mid-stream — is invisible to a type checker and would
 * otherwise only ever run in the desktop app.
 *
 * ⚠⚠ **`id` filtering is not defensive tidiness.** `ai://delta` is a global
 * event; two overlapping calls would otherwise interleave their frames, and
 * because `input_json_delta` fragments tool arguments, the merge would not
 * produce an error — it would produce a valid-looking object built from two
 * different calls' arguments.
 */
export function applyDelta(
  adapter: ProviderAdapter,
  state: unknown,
  payload: DeltaEvent,
  id: string,
): DeltaOutcome {
  if (payload.id !== id) return { kind: "ignore" };
  if (payload.error) return { kind: "error", message: payload.error };
  if (payload.data) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.data) as Record<string, unknown>;
    } catch {
      // ⚠ Skipped, not fatal. Providers emit `ping` and other housekeeping;
      // failing a whole turn on one unrecognised frame would throw away a
      // completed answer over a keep-alive.
      return { kind: "ignore" };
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
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { kind: "ignore" };
    }
    adapter.applyStreamEvent(state, parsed);
    return { kind: "applied" };
  }
  if (payload.done) {
    /*
     * ⚠⚠ A STREAM THAT DIED MID-FRAME MUST NOT END AS `end_turn`. Rust reports
     * the unrecovered tail here rather than through `error`, because an error
     * REJECTS the turn and would throw away the text that did arrive — the
     * whole point is that a shortened answer is shown AND labelled, not lost.
     * ⚠ The adapter decides whether it matters: it is the only thing that knows
     * whether a stop reason ever arrived, and `end_turn` is inferred from that
     * absence. See `noteStreamTruncated`.
     */
    if (payload.truncated) adapter.noteStreamTruncated(state, payload.truncated);
    return { kind: "done", response: adapter.finishStream(state) };
  }
  return { kind: "ignore" };
}

/** Correlates `ai://delta` events with the call that started them. */
let seq = 0;

/**
 * What {@link makeSend} needs from the outside world.
 *
 * ⚠ Injected for the reason `browserHost`'s own `BrowserHostDeps` gives — *"so
 * the transport is testable without a network, a browser or a running Ollama"* —
 * and for one that is specific to this host: **the ORDER of these two calls is
 * load-bearing**, and an order cannot be tested through a closed-over import.
 */
export interface TauriHostDeps {
  listen: typeof listen;
  invoke: typeof invoke;
}

export function makeSend(deps: TauriHostDeps): ChatSend {
  return async (req, ctx) => {
    if (ctx.abortSignal?.aborted) {
      throw new Error("Request cancelled.");
    }
    // ⚠ All six providers are served, by three adapters (§H1.2b). The provider is
    // not named here — `gateway.ts`'s ADAPTER_FOR is the one mapping.
    const adapter = adapterFor(ctx.provider);
    const body = adapter.buildRequest(req);
    const path = adapter.path(req);
    const id = `ai-${++seq}`;
    const state = adapter.emptyStream();

    /*
     * ⚠⚠⚠ THE RESOLVER ESCAPES ITS CONSTRUCTOR, AND THE `await` BELOW IS WHAT
     * MAKES THAT SAFE. This is a hazard class in its own right — a promise whose
     * only settle path is something that may not exist yet — and it is sound
     * HERE only because registration is proved complete before anything can emit.
     */
    let settle!: (r: ChatResponse) => void;
    let fail!: (e: Error) => void;
    const finished = new Promise<ChatResponse>((res, rej) => {
      settle = res;
      fail = rej;
    });

    /*
     * ⚠⚠ AWAITED, AND NOT `void`. `listen` is an IPC round trip. Called without
     * awaiting — as this was until 2026-08-31 — the handler may not be attached
     * when Rust starts emitting, and **a delta emitted before registration is
     * delivered to nobody.** `finished` is then settled by nothing and the panel
     * spins on "Working…" for ever.
     * ⚠ The only rescue was accidental: `Promise.all` rejects if the invoke ALSO
     * fails, so the bug was invisible except on a stream that SUCCEEDED faster
     * than a listener could register. Do not "simplify" this back to `void`;
     * `raceProof.test.ts` fails three ways if you do.
     */
    const unlisten: UnlistenFn = await deps.listen<DeltaEvent>("ai://delta", (ev) => {
      const out = applyDelta(adapter, state, ev.payload, id);
      if (out.kind === "error") fail(new Error(out.message));
      else if (out.kind === "done") settle(out.response);
      // ⚠ The tokens finally leave the adapter. `applyDelta` has always folded
      // them into `state`; nothing could read it until `textSoFar` existed, so
      // the panel showed "Working…" and then the whole turn at once while Rust
      // streamed the entire time.
      // ⚠ Guarded on `applied`: `ignore` covers provider housekeeping (pings,
      // unparseable frames), and calling back on those would repaint the same
      // text on every keep-alive.
      else if (out.kind === "applied") ctx.onText?.(adapter.textSoFar(state));
    });

    const onAbort = () => {
      void deps.invoke<boolean>("ai_cancel_request", { id }).catch(() => {});
      fail(new Error("Request cancelled."));
    };
    ctx.abortSignal?.addEventListener("abort", onAbort, { once: true });

    try {
      // ⚠ BOTH are awaited. `ai_chat_stream` resolves when the HTTP response
      // ends; the `done` delta is what says the last frame has been folded in.
      // Awaiting only the invoke can return before the final event is processed,
      // which silently truncates the answer.
      const [res] = await Promise.all([
        finished,
        deps.invoke<void>("ai_chat_stream", { id, path, body }),
      ]);
      return res;
    } finally {
      ctx.abortSignal?.removeEventListener("abort", onAbort);
      // ⚠ No longer optional. `unlisten?.()` existed only because registration
      // might not have finished — the bug wearing a safe-looking `?.`.
      unlisten();
    }
  };
}

const send: ChatSend = makeSend({ listen, invoke });

/**
 * Install the transport, if this is the desktop app.
 *
 * ⚠ Returns false in a browser, and that is not a failure — the dev server has
 * no Tauri runtime, so there is no Rust to carry the request. `runtime.ts` then
 * reports the missing transport in as many words rather than returning nothing.
 */
export function installTauriAiHost(extra: Omit<AiHost, "send"> = {}): boolean {
  if (!hasTauri()) return false;
  setAiHost({ send, ...extra });
  return true;
}

/**
 * Whether a key is on disk for the configured provider.
 *
 * ⚠ A BOOLEAN, never the key (§0.2: *"TypeScript sends a key reference and
 * receives a status"*). The panel needs to know whether it can offer to run; it
 * does not need the key, and returning it would undo the whole design.
 */
export async function aiKeyPresent(): Promise<boolean> {
  if (!hasTauri()) return false;
  return await invoke<boolean>("ai_key_present");
}
