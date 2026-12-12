// ⚠ VENDORED from amalgative-support/updater/src/core/policy.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node updater/tools/sync.mjs "<this app>"
// Drift is caught by: node updater/tools/sync.mjs "<this app>" --check
/**
 * ⚠ The ONE import in `core/`, and it does not leave the folder. `InstallSource`
 * describes the PLATFORM, so it belongs beside the host seam; the rule that
 * matters for portability is "nothing from outside `core/`", not "nothing".
 * ⚠ `updaterText.ts` said "zero imports" and is corrected. (NOT
 * `MESSAGE_TO_BUILD.md`, which is about `engine/` and never made that claim —
 * a commit message of mine said it did, and was wrong.)
 */
import type { InstallSource } from "./host";

/**
 * When to check, and how loudly to say so — `updates.md` §5.
 *
 * **Pure, and every "now" arrives as an argument.** These are the rules a test
 * has to be able to move time through: a 4-hour interval and a 7-day escalation
 * cannot be exercised by a function that reads the clock itself. It is also the
 * repo rule for generated and replayable code — nothing here calls `Date.now()`.
 *
 * ⚠⚠ **The whole design is "notify; the user picks the moment".** §5 is explicit
 * that these are applications people work inside all day: *"a drawing set
 * mid-markup is not a moment to interrupt, and an update that restarts the app
 * during a takeoff is worse than one that arrives three days late."* So there is
 * no modal, no auto-install, and no state in here that can start one. The most
 * this module can ever ask for is a more noticeable indicator.
 */

/** How far through the update flow we are. */
export type UpdateStage =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "error";

export interface UpdateState {
  readonly stage: UpdateStage;
  /** The offered version, when there is one. */
  readonly version: string | null;
  readonly notes: string | null;
  readonly bytesTotal: number | null;
  readonly bytesDone: number;
  readonly error: string | null;
  /**
   * When this offer was FIRST seen, in ms.
   *
   * ⚠ Not "when the panel was last shown". §5's escalation is about how long the
   * user has been living with an available update, so dismissing the panel must
   * not reset it — otherwise "Later" every day keeps the indicator quiet
   * forever, which is the one outcome the rule exists to prevent.
   */
  readonly firstSeenMs: number | null;
  readonly lastCheckedMs: number | null;
}

export const IDLE: UpdateState = {
  stage: "idle",
  version: null,
  notes: null,
  bytesTotal: null,
  bytesDone: 0,
  error: null,
  firstSeenMs: null,
  lastCheckedMs: null,
};

/** §5: "App start, then every 4 h." */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** §5: "Still on Later after 7 days — the indicator becomes prominent." */
export const ESCALATE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Is it time for a silent check?
 *
 * ⚠ **A never-checked build checks immediately** — that is §5's "app start" —
 * and it is expressed as `lastCheckedMs === null` rather than as a zero
 * timestamp, because a zero would make "checked at the epoch" and "never
 * checked" the same state and only one of them should check on launch.
 */
export function shouldCheck(
  now: number,
  state: Pick<UpdateState, "lastCheckedMs" | "stage">,
  autoCheck: boolean,
  intervalMs: number = CHECK_INTERVAL_MS,
): boolean {
  if (!autoCheck) return false;
  // ⚠ Never start a second check over a running one, and never re-check while an
  // offer is downloading or ready — the answer would be discarded and the
  // progress lost. `available` DOES re-check: a newer build may supersede it.
  if (state.stage === "checking" || state.stage === "downloading" || state.stage === "ready") {
    return false;
  }
  if (state.lastCheckedMs === null) return true;
  return now - state.lastCheckedMs >= intervalMs;
}

/**
 * How loudly the status bar should say there is an update.
 *
 * `none` when there is nothing to say — which includes every stage except an
 * offer the user has not acted on yet.
 */
export type Prominence = "none" | "quiet" | "prominent";

export function prominence(
  now: number,
  state: Pick<UpdateState, "stage" | "firstSeenMs">,
  escalateAfterMs: number = ESCALATE_AFTER_MS,
): Prominence {
  if (state.stage === "ready") return "prominent";
  if (state.stage !== "available") return "none";
  if (state.firstSeenMs === null) return "quiet";
  return now - state.firstSeenMs >= escalateAfterMs ? "prominent" : "quiet";
}

/**
 * ⚠⚠ **Every word this module produces, supplied by the HOST.**
 *
 * `core/` has NO imports — verified, and that is what lets `policy.ts` be
 * exercised across seven days of simulated time without a running app, and what
 * `host.ts` says will let the module move to Editor and Manage without carrying
 * Draft's assumptions. **A `t()` in here would end that**, exactly as it would
 * in `ui/common`. Same contract as `PlotText` and `ChooserText`: required, no
 * English defaults, and **every parameterised one is a FUNCTION** so the host
 * owns word order.
 *
 * ⚠ Until 2026-08-28 these sentences were English literals in this file, and
 * **four instruments were blind to them at once**: `drafterFacingCensus`
 * excludes `src/updater/` by path, and `jsxTextChildren`,
 * `literalRenderedAttrs` and `jsxChildExpressions` all walk `src/ui/` only.
 * The census exclusion said `updater` "may import nothing outside itself
 * (Editor and Manage copy them whole)" — and **all three parts of that were
 * false**: nothing forbade its imports, `ui/` already imported `../../i18n/t`,
 * and neither peer repo has the folder at all.
 */
export interface UpdaterText {
  /* indicatorLabel — the STATUS BAR. Terse by design. */
  readonly updateAvailable: string;
  readonly updateAvailableVersion: (version: string) => string;
  readonly downloading: string;
  readonly downloadingPercent: (percent: number) => string;
  readonly readyRestart: string;

  /* explicitResult — the answer to a question the user ASKED. Full sentences. */
  readonly anUpdateIsAvailable: string;
  readonly updateAvailableVersionSentence: (version: string) => string;
  readonly anUpdateIsDownloading: string;
  readonly downloadingVersion: (version: string) => string;
  readonly anUpdateIsReady: string;
  readonly versionReadyToInstall: (version: string) => string;
  readonly couldNotCheck: (reason: string) => string;
  /** ⚠ The reason when the failure carries none of its own. */
  readonly unknownError: string;
  readonly checking: string;
  readonly upToDate: (currentVersion: string) => string;
  /**
   * ⚠⚠ **`updates.md` U3, and it is a REQUIREMENT rather than a caveat.**
   * Appended whenever the build cannot replace itself, so an explicit check on
   * a `.deb`/`.rpm` install never silently reports "you're up to date" and
   * leaves the drafter believing nothing more is available.
   */
  readonly packageManaged: string;
  /**
   * ⚠⚠ **The `unknown` caveat, and it exists because DRIVING found the hole.**
   *
   * `unknown` is non-updating, so U3's "must not silently show 'you're up to
   * date'" applies to it — and the first version of this appended nothing for
   * it. In the browser that was hidden by `isSupported()` being false, which
   * renders its own sentence. **In a Tauri build it would not be**: a failed
   * `install_source` read, or a host that has not implemented it yet (Redline
   * and Sequence, once they take this module), gives `isSupported() === true`
   * and `source === "unknown"` — no button, no explanation, and a bare "up to
   * date". That is precisely the silence U3 forbids.
   *
   * ⚠ Deliberately NOT `packageManaged`'s wording: we do not know that it came
   * from a package, and saying so would be inventing a fact to fill a gap.
   */
  readonly cannotSelfUpdate: string;
}

/**
 * The status-bar text, or null when the bar should show nothing.
 *
 * ⚠ **`downloading` reports progress and never a percentage of an unknown
 * total.** A feed that omits the length is normal, and "NaN%" in the chrome of a
 * drafting application is worse than no number at all.
 */
export function indicatorLabel(state: UpdateState, text: UpdaterText): string | null {
  switch (state.stage) {
    case "available":
      return state.version ? text.updateAvailableVersion(state.version) : text.updateAvailable;
    case "downloading": {
      if (state.bytesTotal && state.bytesTotal > 0) {
        const pct = Math.min(100, Math.round((state.bytesDone / state.bytesTotal) * 100));
        return text.downloadingPercent(pct);
      }
      return text.downloading;
    }
    case "ready":
      return text.readyRestart;
    default:
      // ⚠ `checking` and `error` are deliberately silent in the BAR. A silent
      // check that announced itself would be a notification every four hours
      // saying nothing happened, and a failed check is not the user's problem
      // to solve — Help ▸ Check for Updates reports both, because there the
      // user asked.
      return null;
  }
}

/**
 * What an EXPLICIT check reports — §5.1: *"a result either way ('You're up to
 * date' is a useful answer; silence is not)"*.
 *
 * ⚠ This is the one place a null result must still produce a sentence. The
 * silent path returns `indicatorLabel`'s null and shows nothing; this path
 * cannot, because the user asked a question.
 */
export function explicitResult(
  state: UpdateState,
  currentVersion: string,
  text: UpdaterText,
  source: InstallSource,
): string {
  /**
   * ⚠⚠ **U3: "It must NOT silently show 'you're up to date'."** On a build that
   * cannot replace itself the state sentence alone is misleading in both
   * directions — "up to date" hides that updates arrive elsewhere, and "update
   * available" implies a button that must not exist. The caveat is appended to
   * whichever it is, so knowing stays separate from installing.
   *
   * ⚠ Only for `package`. `dev` has no updater runtime at all and its own
   * sentence in the settings read-out; `unknown` withholds the BUTTON, which is
   * where the danger is, without inventing a claim about how it was installed.
   */
  const said = stageSentence(state, currentVersion, text);
  if (source === "package") return `${said} ${text.packageManaged}`;
  // ⚠ `unknown` is non-updating too, and gets a caveat that claims nothing
  // about HOW it was installed. `dev` is the one exception: it has no updater
  // runtime at all and the settings read-out already says so in its own words.
  if (source === "unknown") return `${said} ${text.cannotSelfUpdate}`;
  // ⚠ `unknown` is non-updating too, and gets a caveat that claims nothing
  // about HOW it was installed. `dev` is the one exception: it has no updater
  // runtime at all and the settings read-out already says so in its own words.

  return said;
}

function stageSentence(state: UpdateState, currentVersion: string, text: UpdaterText): string {
  switch (state.stage) {
    case "available":
      return state.version
        ? text.updateAvailableVersionSentence(state.version)
        : text.anUpdateIsAvailable;
    // ⚠ These two were folded in with `available` and said "Update available"
    // over a download that was already running or already finished. Asking a
    // question and being told something you did well past is not an answer —
    // and it hid the one fact that matters at that moment, which is that
    // nothing more needs fetching.
    case "downloading":
      return state.version ? text.downloadingVersion(state.version) : text.anUpdateIsDownloading;
    case "ready":
      return state.version ? text.versionReadyToInstall(state.version) : text.anUpdateIsReady;
    case "error":
      return text.couldNotCheck(state.error ?? text.unknownError);
    case "checking":
      return text.checking;
    default:
      return text.upToDate(currentVersion);
  }
}
