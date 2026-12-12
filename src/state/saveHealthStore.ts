import { create } from "zustand";

/**
 * Which open documents FAILED to write their markups, and why.
 *
 * ⚠⚠ **Autosave's failure handler was `() => {}`.** Measured 2026-08-28 by
 * driving the release AppImage against a PDF in a read-only directory: the
 * sidecar could not be created, every autosave tick threw, and the app said
 * NOTHING — no banner, no marker, no status. The user learned only on close,
 * from the guard in `docs/CLOSE_GUARD_DATA_LOSS.md`, which may be hours of work
 * later. A write that did not happen is exactly the thing worth interrupting
 * somebody for, and this app was the only party that knew.
 *
 * ⚠⚠ **THIS IS A STORE, AND `unsaved.ts` NEXT DOOR IS NOT, ON PURPOSE.**
 * `unsaved.ts` is read at the moment of a decision (a close, a quit) and never
 * has to re-render anything. This one is READ BY THE TAB, continuously, so it
 * has to be reactive or the marker would be right only by accident — whenever
 * something else happened to re-render.
 *
 * ⚠⚠ **A FAILED WRITE IS A CONDITION, NOT AN EVENT, AND THE APP'S EXISTING
 * CHANNELS CANNOT HOLD ONE.** `AppStore.error` and `AppStore.notice` share one
 * menu-bar slot and both auto-dismiss — 6 seconds and 12 (`MenuBar.tsx`). A
 * document that cannot be saved stays un-saveable until something changes, so a
 * banner either re-fires every 5 seconds (the nagging `cadence.ts` warns about:
 * *"trains people to dismiss it — and then it is not there on the one occasion
 * it mattered"*) or flashes once and leaves the work rotting in silence. The
 * banner is still raised, ONCE per failure run, because the first failure is a
 * genuine event; the CONDITION lives here and is shown until a write succeeds.
 *
 * ⚠ The reason is kept verbatim from the thrown error rather than replaced with
 * a house sentence. "unable to open database file" and "disk I/O error" send a
 * person to different places, and this module cannot tell which it has.
 */
interface SaveHealthStore {
  /** docId → why its last sidecar write failed. Absent = the last one worked. */
  failures: Record<string, string>;
  /**
   * Record a failed write. Returns `true` if this is a NEW failure for that
   * document rather than a repeat, which is what the caller uses to raise the
   * banner exactly once per run instead of once per tick.
   *
   * ⚠ The return value is deliberately not "was the store changed" — a second
   * failure with a DIFFERENT reason updates the stored text and still returns
   * false, because the document is already known to be failing and the person
   * has already been told. Re-interrupting them to amend the wording is the
   * nagging this module exists to avoid.
   */
  fail: (docId: string, reason: string) => boolean;
  /** Record a write that RESOLVED. Safe to call when nothing was failing. */
  clear: (docId: string) => void;
  /** Why this document's last write failed, or null. */
  reasonFor: (docId: string) => string | null;
  /** Drop a closed document, so a reused id cannot inherit its state. */
  forget: (docId: string) => void;
}

export const useSaveHealthStore = create<SaveHealthStore>((set, get) => ({
  failures: {},
  fail: (docId, reason) => {
    const isNew = get().failures[docId] === undefined;
    set((s) => ({ failures: { ...s.failures, [docId]: reason } }));
    return isNew;
  },
  clear: (docId) =>
    set((s) => {
      if (s.failures[docId] === undefined) return s; // no write, no re-render
      const failures = { ...s.failures };
      delete failures[docId];
      return { failures };
    }),
  reasonFor: (docId) => get().failures[docId] ?? null,
  forget: (docId) =>
    set((s) => {
      if (s.failures[docId] === undefined) return s;
      const failures = { ...s.failures };
      delete failures[docId];
      return { failures };
    }),
}));

/**
 * The sentence shown when a document's markups could not be written.
 *
 * ⚠ It names the CONSEQUENCE, not just the failure. "Could not save X" alone
 * reads as a transient hiccup; "markups are only in memory" is the part that
 * tells somebody not to close the document, and it is what the close guard will
 * say to them later in its own words.
 *
 * ⚠⚠ **THE CONSEQUENCE COMES FIRST BECAUSE THE BANNER IS STILL CUT — but at
 * ONE width now, not at every width this app supports.** The clause above used
 * to be LAST, which made it the first thing to disappear: the banner delivered
 * everything except the point of the banner. Measured by driving the app and
 * reading per-character geometry (`probe-savebanner.mjs`), never the DOM.
 *
 * ⚠ Both columns are the SAME 136-character sentence, measured 2026-08-30 in
 * one tree; "in the menu bar" is the fix reverted, not a figure carried over.
 * The 2026-08-29 record reads `of 134` because it measured this sentence before
 * its own re-ordering lengthened it — two objects, and they do not belong in one
 * column.
 *
 *   window   in the menu bar   in its own row
 *   1600px   107 of 136        136 of 136
 *   1280px    53 of 136        136 of 136
 *   1024px    12 of 136        136 of 136
 *    800px     0 of 136        124 of 136 — the TAIL goes
 *
 * ⚠ **The ordering still earns its place, and the 800px row is why.** A
 * full-width row fits this sentence at 1024px and above, but at the app's own
 * `minWidth` of 800 the last ~12 characters are still ellipsised. Whatever is
 * last is what the user never reads, so the consequence leads and the name and
 * reason take the cut. The margin is smaller than it was; it is not zero, and a
 * longer reason string eats it.
 *
 * ⚠⚠ **`innerText` CANNOT SEE ANY OF THIS.** `text-overflow: ellipsis` is a
 * paint effect: the DOM keeps all 136 characters at every width above.
 * `drive.mjs`'s `error()` helper reads `innerText` and reports the banner whole
 * — a guard built on it is blind in exactly the direction it is pointed. The
 * probe measures Range rects against the element's content box instead, and its
 * control asserts the two still DISAGREE at 800px.
 *
 * ⚠⚠ **THE CAUSE ON RECORD WAS WRONG TWICE OVER, AND NEITHER WAS `max-width`.**
 * It was written up as "`.menubar-error` is max-width 40% + ellipsis". The 40%
 * cap NEVER BOUND at any width measured — `flex-shrink` did: the bar's fixed
 * chrome (menus 465px, actions 159px, the two selects 177px, profile 90px)
 * wanted 891px before the banner asked for anything, so at 800px the leftover
 * was NEGATIVE. No `max-width` value fixed that, which is why the fix moved the
 * element out of the bar instead. The cap is now gone rather than raised: it
 * never bound, so it never meant anything here. See `.menubar-msgrow` in
 * `theme/tokens.css`.
 *
 * ⚠ The name is still here, and is still what gets cut at 800px. That is the
 * right thing to lose: the failing document's TAB carries its own marker and
 * `saveFailureTooltip`, and this button's `title` still holds the whole
 * sentence. Identity is recoverable; "your work exists nowhere else" is not.
 */
export function saveFailureMessage(name: string, reason: string): string {
  return `These markups are only in memory until a save succeeds — could not save "${name}": ${reason}.`;
}

/**
 * The tab's hover text. Shorter than the banner because the tab already says
 * WHICH document by being that document's tab.
 */
export function saveFailureTooltip(reason: string): string {
  return `Not saving — ${reason}. These markups are only in memory.`;
}
