import { create } from "zustand";
import { NEVER_AUTO } from "../engine/ai/neverAuto";
import type { ConfirmFn } from "../engine/ai/agent";

/**
 * The approval gate's state (`spec_hard.md` §H1.3).
 *
 * §H1.3 is blunt about what this is for: *"A model that can call
 * `markup.delete` on a signed drawing set is a liability … The confirm UI shows
 * **the resolved params**, not the model's prose — the model saying 'I'll tidy
 * up a few strays' while dispatching `markup.delete` with 400 ids is exactly
 * the failure to design against."*
 *
 * ⚠⚠ **That property is enforced by CONSTRUCTION, not by discipline.** A
 * pending request carries `{name, input}` and nothing else, because that is all
 * `ConfirmFn` is given — `agent.ts` deliberately never passes the assistant's
 * text. There is no field here for prose, so no future edit can render it by
 * accident.
 *
 * ⚠ **The logic lives here, in a plain store, and not in the component.** This
 * repo has no jsdom and no React testing library, so anything inside a
 * component is testable only by scanning its source. Everything that can be
 * got wrong — queueing, session pre-approval, `NEVER_AUTO`, and the promise
 * resolving at all — is in this file and tested properly.
 */

export interface PendingApproval {
  /** Monotonic, so a stale click cannot answer the wrong request. */
  id: number;
  name: string;
  /** ⚠ The RESOLVED params. Never the model's prose — see above. */
  input: Record<string, unknown>;
  /** True when no pre-approval can make this run unattended (§H1.3). */
  neverAuto: boolean;
  resolve: (answer: boolean | string) => void;
}

interface AiApprovalStore {
  queue: PendingApproval[];
  /** Action names the user approved for the rest of this session. */
  sessionApproved: string[];
  /** Ask about one call. This IS the `AiHost.confirm` handler. */
  request: ConfirmFn;
  approve: (id: number) => void;
  decline: (id: number) => void;
  /** Approve, and stop asking about this action for the session. */
  approveForSession: (id: number) => void;
  /**
   * Refuse everything outstanding.
   *
   * ⚠ Load-bearing on teardown. A pending approval is an **unresolved promise
   * inside the agent loop**: if the app drops the dialog without answering, the
   * turn waits for ever, holding an open history batch. Nothing times it out,
   * because a person may legitimately take minutes to decide.
   */
  cancelAll: (reason?: string) => void;
}

let nextId = 1;

export const useAiApprovalStore = create<AiApprovalStore>((set, get) => ({
  queue: [],
  sessionApproved: [],

  request: (call) =>
    new Promise<boolean | string>((resolve) => {
      // ⚠ A session pre-approval is honoured HERE as well as in the gate,
      // because `agent.ts` only consults `deps.preApproved` — which is a
      // snapshot taken when the host was installed. Approving during a turn
      // must take effect for the rest of that same turn, not the next one.
      if (get().sessionApproved.includes(call.name) && !NEVER_AUTO.has(call.name)) {
        resolve(true);
        return;
      }
      const id = nextId++;
      set((s) => ({
        queue: [
          ...s.queue,
          {
            id,
            name: call.name,
            input: call.input,
            neverAuto: NEVER_AUTO.has(call.name),
            resolve,
          },
        ],
      }));
    }),

  approve: (id) => answer(set, get, id, true),
  decline: (id) =>
    answer(set, get, id, `You declined ${get().queue.find((q) => q.id === id)?.name ?? "the action"}.`),

  approveForSession: (id) => {
    const item = get().queue.find((q) => q.id === id);
    if (!item) return;
    // ⚠ `NEVER_AUTO` cannot be pre-approved away (§H1.3), so this degrades to a
    // one-off approval rather than refusing the click. Silently recording it in
    // `sessionApproved` would be worse: the list would claim a standing
    // approval the gate will never honour.
    if (!item.neverAuto) {
      set((s) => ({
        sessionApproved: s.sessionApproved.includes(item.name)
          ? s.sessionApproved
          : [...s.sessionApproved, item.name],
      }));
    }
    answer(set, get, id, true);
  },

  cancelAll: (reason = "The approval dialog closed before this was answered, so it was not run.") => {
    const { queue } = get();
    set({ queue: [] });
    // ⚠ Resolved AFTER the queue is cleared: a resolver that synchronously
    // enqueues another request must not be dropped by the `set` above.
    for (const item of queue) item.resolve(reason);
  },
}));

type Set = (fn: (s: AiApprovalStore) => Partial<AiApprovalStore>) => void;
type Get = () => AiApprovalStore;

function answer(set: Set, get: Get, id: number, value: boolean | string): void {
  const item = get().queue.find((q) => q.id === id);
  // ⚠ A missing id is a no-op, not a throw. Double-clicking Approve, or a
  // click landing after `cancelAll`, would otherwise take the app down from an
  // event handler.
  if (!item) return;
  set((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
  item.resolve(value);
}

/**
 * ⚠ The set the host passes as `AiHost.preApproved`.
 *
 * `NEVER_AUTO` names are filtered out here as well as in `policyFor`. That is
 * redundant on purpose: `policyFor` checks `NEVER_AUTO` first and cannot be
 * downgraded, so this is belt-and-braces — but it also means the set this
 * returns is honest about what it actually grants, rather than listing names
 * the gate will ignore.
 */
export function sessionPreApproved(): ReadonlySet<string> {
  return new Set(useAiApprovalStore.getState().sessionApproved.filter((n) => !NEVER_AUTO.has(n)));
}
