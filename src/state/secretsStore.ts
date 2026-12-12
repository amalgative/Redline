import { create } from "zustand";
import { secretClear, secretProviders, secretSet } from "../ipc/commands";

/**
 * Which providers have an API key — **never the keys themselves**.
 *
 * ⚠⚠ **This store used to hold `provider → key`, and that made `spec_hard.md`
 * §H1.6 gate 5 false.** The gate asks that *"the key string never appears in a
 * webview-reachable object"*; a Zustand store in the webview holding every key
 * is exactly such an object, and in the browser fallback the same map was
 * written to `localStorage` under `amalgative-secrets`, where a canary written
 * on 2026-07-28 read straight back.
 *
 * ⚠ §H1.2 is what made the fix cheap rather than merely correct. Once the
 * outbound request is built in Rust — which reads `secrets.json` itself — the
 * webview has no remaining use for a key. It writes one and reads back a list
 * of NAMES, which is all a settings panel needs to say "configured".
 *
 * ⚠ The value still crosses the webview once, in the `<input>` the user types
 * into. That is irreducible — something must accept the keystrokes. What is
 * gone is it being STORED, re-read, persisted by TypeScript, or recoverable
 * from anywhere in the app afterwards.
 */
interface SecretsStore {
  /** Provider ids with a key on disk. */
  present: string[];
  /**
   * Whether {@link present} has been read yet.
   *
   * ⚠ Load-bearing for {@link SecretsStore.has}, which is **optimistic while
   * unknown** — the same shape as `usePermissions`. Before the first refresh
   * resolves, `present` is empty, and treating that as "no key" would make a
   * dispatch in the app's first few milliseconds report a missing key that is
   * sitting on disk. **Rust is the enforcement**: `ai/mod.rs` refuses with its
   * own message if the key really is absent, so a false optimistic yes costs a
   * round trip and a false pessimistic no costs a wrong answer.
   */
  loaded: boolean;
  /**
   * Re-read presence from Rust. Names only.
   *
   * ⚠ `read` is injectable so the failure path can be TESTED. Without it the
   * catch below is unreachable from a test — `secretProviders()` simply returns
   * `[]` in a browser — and a mutant that replaced it with a rethrow survived,
   * because `assert.doesNotThrow` on an async function passes whatever the
   * promise does. A guard nothing can make fail is decoration.
   */
  refresh: (read?: () => Promise<string[]>) => Promise<void>;
  /** Write a key straight through to Rust. A blank key clears it. */
  setKey: (provider: string, key: string) => Promise<void>;
  clearKey: (provider: string) => Promise<void>;
  has: (provider: string) => boolean;
}

export const useSecretsStore = create<SecretsStore>((set, get) => ({
  present: [],
  loaded: false,

  refresh: async (read = secretProviders) => {
    // ⚠ Never rejects to the caller: this runs on mount and gates UI, and a
    // panel that unmounts because a config file is missing is a worse failure
    // than one that shows "no key configured".
    try {
      set({ present: await read(), loaded: true });
    } catch {
      // ⚠ `loaded: true` on the failure path too. Leaving it false would keep
      // `has()` optimistic for ever, so every dispatch would claim a key exists
      // and be refused by Rust — a permanent wrong answer instead of a
      // temporary one.
      set({ present: [], loaded: true });
    }
  },

  setKey: async (provider, key) => {
    await secretSet(provider, key);
    await get().refresh();
  },

  clearKey: async (provider) => {
    await secretClear(provider);
    await get().refresh();
  },

  // ⚠ Optimistic while unknown — see `loaded`.
  has: (provider) => !get().loaded || get().present.includes(provider),
}));
