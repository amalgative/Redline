/**
 * Open something outside the app — a browser, a mail client — and **say so when
 * it fails**.
 *
 * ## ⚠⚠⚠ THE DEFECT THIS REPLACES
 *
 * `licensing/ui/HelpDialogs.tsx` exports `reportIssue`, `requestFeature`,
 * `supportDevelopment` and `openDocumentation`. All four are declared `: void`
 * and written `void host.openMail(…)` — **they discard a promise that can
 * reject.** `LicenseHost.openExternal` and `openMail` are both `Promise<void>`
 * (`licensing/core/host.ts:90,92`), and this app's implementation awaits a
 * Tauri `invoke`, which rejects when the desktop has no handler for the scheme.
 *
 * ⚠⚠ Measured 2026-09-05 against a rejecting host: each of the four returns
 * `undefined` and produces an **unhandled rejection** — *"no mail client
 * configured"*, *"no default handler for this URL scheme"*. `MenuBar` runs menu
 * actions as a bare `item.action()`, so the user gets **nothing at all**: the
 * menu closes, no window opens, no message appears. It surfaces exactly on a
 * locked-down desktop or a machine with no mail client — *when the user most
 * needs telling.*
 *
 * ▶ Found by the Amalgative Draft session, which ran all 298 of its registered
 * commands headless and watched four unhandled rejections **while its command
 * line said "Opening…"**. ⚠ Draft's symptom is a FALSE SUCCESS; ours was a
 * SILENT NO-OP. Same cause, different lie.
 *
 * ## ⛔ WHY THE FIX IS HERE AND NOT IN THE HELPERS
 *
 * `src/licensing/` is **VENDORED from the licence hub — "DO NOT EDIT HERE"** —
 * and `licensingDrift.test.ts` enforces it byte for byte. So this repo fixes its
 * own call sites and reuses the hub's exported message builders, duplicating no
 * text. ▶ the owner, 2026-09-05.
 * ⚠ The root fix belongs in the hub and would serve Draft and Sequence as well;
 * when it lands these wrappers can go, and the drift gate will say so.
 *
 * ## ⚠ `notify` IS INJECTED, and that is what makes this testable
 *
 * Reaching for the store here would make the only way to test this a rendered
 * component or a probe — and the behaviour worth pinning is one line of promise
 * handling, not a menu.
 */
export function launchExternal(
  what: string,
  run: () => Promise<void>,
  notify: (message: string) => void,
): void {
  /*
   * ⚠ `void` on the CAUGHT promise, not on the raw one. The distinction is the
   * whole defect: `void p` discards the rejection, `void p.catch(…)` handles it
   * and discards a promise that can no longer reject.
   */
  void run().catch((e: unknown) => {
    notify(`Could not open ${what} — ${e instanceof Error ? e.message : String(e)}`);
  });
}
