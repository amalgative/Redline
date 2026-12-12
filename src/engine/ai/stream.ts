/**
 * The assistant's text as it arrives, for anything that wants to show it.
 *
 * ⚠⚠ **A SIDE CHANNEL, because the panel dispatches through the CONDUCTOR.**
 * `aiPanelStore` calls `dispatch("ai.runProfile", …)` and must keep doing so —
 * §0.3 makes the conductor the one schema-validated seam, and going around it
 * would give the panel a path the MCP bridge and the Action Wizard do not have.
 * A callback cannot cross that seam: the params are a zod object on the MCP
 * wire. So the text rides beside the call instead, exactly as Rust already
 * streams `ai://delta` beside the HTTP response.
 *
 * ⚠ **Every event carries a `runId`, and that is not tidiness.** `tauriHost.ts`
 * learned the same lesson one layer down: `ai://delta` is global, and two
 * overlapping calls interleaving their frames does not produce an error — it
 * produces plausible nonsense assembled from both. A panel turn and an MCP turn
 * can genuinely overlap here, so a subscriber adopts ONE run and ignores the
 * rest rather than painting whatever arrived last.
 *
 * ⚠ Text events carry the WHOLE text so far, not a fragment — see
 * `Adapter.textSoFar`. A dropped event is then a flicker, not corrupted prose.
 */

export type AiStreamEvent =
  /** A turn began. Sent before any text, so a listener can adopt this run. */
  | { kind: "start"; runId: string }
  | { kind: "text"; runId: string; text: string }
  /** The turn is over — the caller's promise is what carries the result. */
  | { kind: "end"; runId: string };

type Listener = (e: AiStreamEvent) => void;

const listeners = new Set<Listener>();
let seq = 0;

/** A fresh id for one turn. */
export function newRunId(): string {
  return `run-${++seq}`;
}

/** Listen for stream events. Returns the unsubscribe. */
export function subscribeAiStream(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Publish one event.
 *
 * ⚠ A throwing listener must not take the TURN down with it. This is called
 * from inside the agent loop, which is wrapped in `history.batchAsync` — an
 * exception escaping here would abort a batch that has already dispatched real
 * mutations, so a subscriber's rendering bug would become a half-applied edit.
 */
export function emitAiStream(e: AiStreamEvent): void {
  for (const fn of [...listeners]) {
    try {
      fn(e);
    } catch {
      // Deliberately swallowed; see above.
    }
  }
}

/** Drop every listener. Tests only — a leaked one crosses into the next case. */
export function resetAiStream(): void {
  listeners.clear();
}
