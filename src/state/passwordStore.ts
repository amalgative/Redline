import { create } from "zustand";

/**
 * §H7 Phase 1's missing half — the door to `PdfJsRenderer`'s password retry.
 *
 * ⚠⚠ **THE ENGINE SIDE HAS BEEN FINISHED AND UNREACHABLE.** `LoadOptions
 * .requestPassword` exists, loops up to three attempts, distinguishes "needed"
 * from "incorrect", and has five tests — and until this store its ONLY callers
 * were in `encryptedPdf.test.ts`. Not one of the six `load()` call sites in
 * `src/ui` passed a password, and `PasswordRequiredError` had no handler outside
 * the renderer, so **a password-protected PDF could not be opened at all**.
 * *A test is a caller, so every gate reported the capability healthy.*
 *
 * ⚠ **The logic lives HERE and not in the component**, the decision
 * `confirmStore` and `aiApprovalStore` both record and for the identical reason:
 * this repo has no jsdom and no React testing library, so anything inside a
 * component can only be checked by scanning its source. Queueing, id matching
 * and the teardown answer are all in this file, where they are tested properly.
 *
 * ⚠⚠⚠ **EVERY UNANSWERED REQUEST RESOLVES `null`, AND THAT IS THE OPPOSITE
 * LITERAL FROM `confirmStore` FOR THE SAME REASON.** An unanswered confirm
 * resolves `false` — refuse. Here `false` would be a VALUE, and the renderer
 * would hand it to pdf.js as a password, fail, and re-prompt. Only `null` means
 * "give up", which the renderer turns into a `PasswordRequiredError` and the
 * loop ends. **Same safe direction, opposite literal**, and getting it wrong
 * does not throw — it silently costs the user an attempt out of three and, on a
 * dialog torn down mid-flight, spins the prompt again.
 * ⚠ Note the renderer's own trap, already solved there and not to be re-solved
 * here: the ONLY way out of pdf.js's loop is handing `updatePassword` an Error,
 * so a "cancel" sentinel STRING gets tried as a password and re-fires
 * `onPassword` for ever. `null` is answered by the renderer, not by us.
 */

/**
 * Why we are asking.
 *
 * ⚠ `"needed"` and `"incorrect"` come straight from
 * `LoadOptions.requestPassword`. ⚠⚠ `"macro"` does NOT — it is the replay half
 * of redact-on-record (`engine/macro/secrets.ts`): a recorded `security.set`
 * carries no password, so the runner asks for one here. It is a separate reason
 * rather than reusing `"needed"` because the sentences are not
 * interchangeable — nothing is being *opened*, and a prompt that said so would
 * send the user looking for a protected file that does not exist.
 */
export type PasswordReason = "needed" | "incorrect" | "macro";

export interface PendingPassword {
  /** Monotonic, so a stale submit cannot answer a different request. */
  id: number;
  /** The document's name, so a user opening several knows which is asking. */
  name: string;
  reason: PasswordReason;
  /** 1-based, as the renderer counts them. */
  attempt: number;
  /**
   * The whole sentence to show, when `name` alone does not explain the ask.
   *
   * ⚠ Used by `"macro"`, which has to say WHICH step wants WHICH field. The two
   * document reasons build their sentence from `name` and do not set this.
   */
  question?: string;
  /** ⚠ `null` = give up. Never `false` — see the header. */
  resolve: (password: string | null) => void;
}

export interface PasswordRequest {
  name: string;
  reason: PasswordReason;
  attempt: number;
  question?: string;
}

interface PasswordStore {
  queue: PendingPassword[];
  /** Ask. Resolves the password, or `null` if the user gave up. */
  ask: (req: PasswordRequest) => Promise<string | null>;
  /** Answer one request by id. `null` gives up. */
  answer: (id: number, password: string | null) => void;
  /**
   * Give up on everything outstanding.
   *
   * ⚠ Load-bearing on teardown exactly as `confirmStore.cancelAll` is: an
   * unanswered request is an unresolved promise inside `renderer.load`, which
   * sits for ever holding a half-opened document. Nothing times these out — a
   * person may legitimately take a while to find the password.
   */
  cancelAll: () => void;
}

let nextId = 1;

export const usePasswordStore = create<PasswordStore>((set, get) => ({
  queue: [],

  ask: (req) =>
    new Promise<string | null>((resolve) => {
      const id = nextId++;
      set((s) => ({ queue: [...s.queue, { id, ...req, resolve }] }));
    }),

  answer: (id, password) => {
    const hit = get().queue.find((q) => q.id === id);
    // ⚠ Unknown id is a NO-OP, not a throw and not "answer the first one" — a
    // submit arriving after its dialog was torn down must do nothing at all.
    // Resolving the head instead would hand one document's password to another,
    // which here means leaking it into a file it was never typed for.
    if (!hit) return;
    set((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
    hit.resolve(password);
  },

  cancelAll: () => {
    const { queue } = get();
    if (!queue.length) return;
    set({ queue: [] });
    for (const q of queue) q.resolve(null);
  },
}));

/**
 * Ask the user for a document password, and wait.
 *
 * ⚠ This is the ONLY thing call sites should use, and it is shaped to drop
 * straight into `LoadOptions.requestPassword`:
 *
 * ```ts
 * await renderer.load(bytes, {
 *   requestPassword: (r) => askPassword({ name, ...r }),
 * });
 * ```
 */
export const askPassword = (req: PasswordRequest): Promise<string | null> =>
  usePasswordStore.getState().ask(req);
