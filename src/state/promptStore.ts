import { create } from "zustand";

/**
 * The app's own single-line text prompt — the themed replacement for
 * `window.prompt`.
 *
 * Mirrors `state/confirmStore.ts`: queue management, monotonic id matching, and
 * cancel-on-teardown resolution all live here in a plain Zustand store so they
 * can be unit-tested cleanly without DOM rendering.
 */

export interface PromptOptions {
  /** Dialog title shown in the modal header. */
  title: string;
  /** Optional field label shown beside the text input. */
  label?: string;
  /** Optional explanatory note shown above the input. */
  message?: string;
  /** Initial text pre-filled in the input. Defaults to empty string. */
  initial?: string;
  /** Placeholder text when the input is empty. */
  placeholder?: string;
  /** Confirm button verb ("Add", "Save", "Insert", etc.). Defaults to "OK". */
  confirmLabel?: string;
}

export interface PendingPrompt {
  id: number;
  title: string;
  label?: string;
  message?: string;
  initial: string;
  placeholder?: string;
  confirmLabel: string;
  resolve: (value: string | null) => void;
}

interface PromptStore {
  queue: PendingPrompt[];
  ask: (opts: PromptOptions) => Promise<string | null>;
  submit: (id: number, value: string) => void;
  cancel: (id: number) => void;
  cancelAll: () => void;
}

let nextId = 1;

export const usePromptStore = create<PromptStore>((set, get) => ({
  queue: [],

  ask: (opts) =>
    new Promise<string | null>((resolve) => {
      const id = nextId++;
      set((s) => ({
        queue: [
          ...s.queue,
          {
            id,
            title: opts.title,
            ...(opts.label !== undefined ? { label: opts.label } : {}),
            ...(opts.message !== undefined ? { message: opts.message } : {}),
            initial: opts.initial ?? "",
            ...(opts.placeholder !== undefined ? { placeholder: opts.placeholder } : {}),
            confirmLabel: opts.confirmLabel ?? "OK",
            resolve,
          },
        ],
      }));
    }),

  submit: (id, value) => {
    const hit = get().queue.find((q) => q.id === id);
    if (!hit) return;
    set((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
    hit.resolve(value);
  },

  cancel: (id) => {
    const hit = get().queue.find((q) => q.id === id);
    if (!hit) return;
    set((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
    hit.resolve(null);
  },

  cancelAll: () => {
    const { queue } = get();
    if (!queue.length) return;
    set({ queue: [] });
    for (const q of queue) q.resolve(null);
  },
}));

/**
 * Prompt the user for a single-line text value, resolving to `null` if cancelled.
 * Use this instead of `window.prompt`.
 */
export const promptAction = (opts: PromptOptions): Promise<string | null> =>
  usePromptStore.getState().ask(opts);
