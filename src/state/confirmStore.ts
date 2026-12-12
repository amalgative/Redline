import { create } from "zustand";

/**
 * The app's own confirmation gate — the replacement for `window.confirm`.
 *
 * ⚠⚠ **`window.confirm` PRESENTS NOTHING AND RETURNS TRUTHY in the shipped
 * desktop build** (WebKitGTK 2.52.5 + wry, 2026-08-13). Measured twice with
 * frame captures ~114 ms apart — "Restore anyway" and Bookmarks ▸ Delete both
 * completed **inside one frame of the click**, with no dialog in any frame, and
 * a modal waiting for input would have blocked. `window.prompt` shows a dialog
 * in the same build, so this is `confirm` specifically. Nine call sites lost
 * their guard: force-restore, deleting a bookmark and its children, form and
 * signature fields, removing an embedded file, resetting all settings, and the
 * revision copy's `Apply?` — the one that writes into a drawing people issue.
 *
 * ⚠ **The logic lives HERE, in a plain store, and not in the component** — the
 * same decision `aiApprovalStore` records and for the same reason: this repo has
 * no jsdom and no React testing library, so anything inside a component can only
 * be checked by scanning its source. Queueing, id matching and the teardown
 * answer are all in this file, where they are tested properly.
 *
 * ⚠⚠ **Every unanswered request resolves FALSE.** That direction is the whole
 * point: `confirm` returning truthy without asking is what this replaces, so a
 * dialog that is dropped, torn down or never mounted must refuse rather than
 * proceed. A `true` default would reintroduce the defect through the door built
 * to close it.
 */

/**
 * ## ⚠⚠ THREE ANSWERS, BECAUSE "SAVE / DON'T SAVE / CANCEL" IS NOT TWO
 *
 * Added 2026-09-08 for the close prompt. A two-button confirm cannot express it:
 * *"do not save"* and *"do not close"* are different answers, and collapsing
 * them either loses work or refuses to quit.
 *
 * ⚠⚠⚠ **`cancel` IS THE TEARDOWN ANSWER, and that is the whole safety
 * property.** This store's founding rule is that an unanswered request resolves
 * the REFUSING way, because `window.confirm` returning truthy without asking is
 * what it replaces. For a three-way close prompt the refusing answer is `cancel`
 * — stay open, change nothing — and NOT `deny`, which would discard the work
 * silently. A dropped dialog must never be able to answer "don't save".
 */
export type ConfirmAnswer = "confirm" | "deny" | "cancel";

export interface PendingConfirm {
  /** Monotonic, so a stale click cannot answer a different request. */
  id: number;
  /** The sentence that names what will happen. Shown verbatim. */
  message: string;
  /** The verb on the confirming button — "Delete", "Restore anyway", "Reset". */
  confirmLabel: string;
  /**
   * The verb on a THIRD button — "Don't Save". Absent for an ordinary confirm,
   * which stays exactly two buttons.
   */
  denyLabel?: string;
  resolve: (answer: ConfirmAnswer) => void;
}

export interface ConfirmOptions {
  message: string;
  /** Defaults to "OK". Prefer the verb: a button labelled with the action it
   *  performs is readable without the sentence above it. */
  confirmLabel?: string;
  /** Present ⇒ a third button, and `askThreeWay` rather than `ask`. */
  denyLabel?: string;
}

interface ConfirmStore {
  queue: PendingConfirm[];
  /**
   * Ask. Resolves true only if the user confirms this exact request.
   *
   * ⚠ Unchanged contract, deliberately: `deny` and `cancel` both map to `false`,
   * so every existing caller behaves exactly as it did. A two-button confirm has
   * no `deny` to produce.
   */
  ask: (opts: ConfirmOptions) => Promise<boolean>;
  /** Ask with a third button. Resolves `cancel` if the dialog is torn down. */
  askThreeWay: (opts: ConfirmOptions & { denyLabel: string }) => Promise<ConfirmAnswer>;
  answer: (id: number, answer: ConfirmAnswer) => void;
  /**
   * Refuse everything outstanding.
   *
   * ⚠ Load-bearing on teardown, exactly as `aiApprovalStore.cancelAll` is: an
   * unanswered confirm is an unresolved promise inside whatever asked, and the
   * caller sits for ever holding whatever it was mid-way through. Nothing times
   * these out, because a person may legitimately take a while to decide.
   */
  cancelAll: () => void;
}

let nextId = 1;

export const useConfirmStore = create<ConfirmStore>((set, get) => ({
  queue: [],

  ask: (opts) =>
    get()
      .askThreeWay({ ...opts, denyLabel: "" })
      // ⚠ ONE implementation. A second `set` that built its own queue entry
      // would be the place the two drift — this repo's recurring defect — and
      // the mapping is the only difference: anything but `confirm` is `false`.
      .then((a) => a === "confirm"),

  askThreeWay: (opts) =>
    new Promise<ConfirmAnswer>((resolve) => {
      const id = nextId++;
      set((s) => ({
        queue: [
          ...s.queue,
          {
            id,
            message: opts.message,
            confirmLabel: opts.confirmLabel ?? "OK",
            ...(opts.denyLabel ? { denyLabel: opts.denyLabel } : {}),
            resolve,
          },
        ],
      }));
    }),

  answer: (id, answer) => {
    const hit = get().queue.find((q) => q.id === id);
    // ⚠ Unknown id is a NO-OP, not a throw and not "answer the first one". A
    // click that arrives after its dialog was torn down must do nothing at all;
    // resolving the head of the queue instead would answer somebody else's
    // question with this click.
    if (!hit) return;
    set((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
    hit.resolve(answer);
  },

  cancelAll: () => {
    const { queue } = get();
    if (!queue.length) return;
    set({ queue: [] });
    // ⚠⚠ `cancel`, not `deny`. For a three-way close prompt those are opposite
    // outcomes — one keeps the document, the other discards it — and a torn-down
    // dialog must take the one that changes nothing. `ask` maps both to `false`,
    // so two-button callers are unaffected.
    for (const q of queue) q.resolve("cancel");
  },
}));

/**
 * Ask the user to confirm, and wait for the answer.
 *
 * ⚠ This is the ONLY thing call sites should use. `window.confirm` is banned by
 * `confirmStore.test.ts`, which scans `src/ui` AND `src/engine` for it — the ban
 * is the guard, because a re-introduced `window.confirm` compiles, runs, and
 * silently returns true on this platform.
 *
 * ⚠ This sentence named a confirmGate.test.ts until 2026-08-28 — deliberately
 * written WITHOUT backticks here, because the new sweep reads a backticked test
 * name as a claim that the file exists, and this one never has. It also said
 * `src/ui` alone while the sweep covers
 * `src/engine` too. The guard is real and strong — it strips comments, proves
 * the stripper in both directions on a fixture, and refuses to run on fewer than
 * 50 sources — so this was a wrong NAME over a working mechanism rather than the
 * absent one it read as. Found by the new test sweep in `sourceHygiene.test.ts`,
 * which exists because the same shape hid a half-pinned plot surface.
 *
 * Await it: `if (!(await confirmAction({ message: … }))) return;`
 */
export const confirmAction = (opts: ConfirmOptions): Promise<boolean> =>
  useConfirmStore.getState().ask(opts);
