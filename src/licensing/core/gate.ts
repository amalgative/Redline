// ⚠ VENDORED from amalgative-support/licence/src/core/gate.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import { DEFAULT_LICENSE_TEXT, type LicenseText } from "./text.ts";
import { isOpenLicence, type BuildInfo, type Eula, type PersistedState, type Step, type UpdateOutcome } from "./types.ts";

/** How long before expiry the warning banner starts appearing. */
export const EXPIRY_WARNING_DAYS = 30;
const DAY_MS = 86_400_000;

/**
 * Does this state need the agreement (re-)accepted for this build's EULA?
 *
 * Three ways to need it, and the second is the interesting one:
 *
 * 1. Never accepted anything.
 * 2. ⚠ **The TEXT changed** — same id, different sha256. This is what makes
 *    re-consent automatic, and it is the whole reason acceptance is recorded
 *    against a hash rather than a version string. It is also what handles the
 *    beta→GA transition for free: a release build compiles in the commercial
 *    agreement, its hash differs, and the tester is asked to accept it before
 *    that build runs (`versioning.md` §5).
 * 3. A different agreement entirely — a new id.
 */
export function needsAcceptance(state: PersistedState, eula: Eula): boolean {
  const a = state.acceptance;
  if (!a) return true;
  if (a.eulaId !== eula.id) return true;
  return a.sha256 !== eula.sha256;
}

/** Has this build passed its expiry? Builds with no expiry never do. */
export function isExpired(build: BuildInfo, nowMs: number): boolean {
  return build.expiresAtMs !== null && nowMs >= build.expiresAtMs;
}

/** Whole days until expiry, or null if this build never expires. */
export function daysUntilExpiry(build: BuildInfo, nowMs: number): number | null {
  if (build.expiresAtMs === null) return null;
  return Math.ceil((build.expiresAtMs - nowMs) / DAY_MS);
}

/**
 * What the first run shows, in order.
 *
 * ⚠ **`expired` comes FIRST, before consent.** There is no point asking someone
 * to accept an agreement governing a build that will not run — and the expiry
 * screen is itself an update surface (`updates.md` §6), so it is the screen that
 * gets them out of the dead end rather than one that deepens it.
 *
 * ⚠ **The empty result is the hot path.** It runs on every launch of an accepted,
 * unexpired install forever, so it must stay a synchronous read of already-loaded
 * state — no network, no await between window-open and chrome-mounted.
 */
export function firstRunSteps(state: PersistedState, build: BuildInfo, eula: Eula, nowMs: number): Step[] {
  /*
   * ⚠⚠ AN OPEN PRODUCT SHOWS NOTHING, AND IT IS ASKED FIRST — before expiry, before consent.
   * Decided 2026-10-10, for Sequence 0.6.4: nothing at start-up — no agreement screen and no
   * beta expiry. An open licence is a grant nobody signs, and a build that stopped running on a
   * date would be a restriction the licence does not contain: the kill switch and the
   * agreement sentence that promised it go TOGETHER (`spec.md` §6.5). `LicenseGate` does not
   * even read `license.json` for one (§6.7); this answer is what a caller holding state gets.
   */
  if (isOpenLicence(eula)) return [];
  if (isExpired(build, nowMs)) return ["expired"];
  if (needsAcceptance(state, eula)) return ["eula"];
  const days = daysUntilExpiry(build, nowMs);
  if (days !== null && days <= EXPIRY_WARNING_DAYS) return ["expiry-warning"];
  return [];
}

/**
 * Should the expiry warning be shown again today?
 *
 * ⚠ Once per day, not once per launch. Someone who opens the app eleven times in
 * an afternoon has been told; a banner on each of them is noise, and noise is
 * what gets a warning ignored on the day it matters.
 */
export function shouldWarnToday(lastWarnedMs: number | null, nowMs: number): boolean {
  if (lastWarnedMs === null) return true;
  return Math.floor(nowMs / DAY_MS) > Math.floor(lastWarnedMs / DAY_MS);
}

/* ── §6: what a check says, and where it says it ──────────────────────────── */

/**
 * The one line shown under the update button, or null for "say nothing yet".
 *
 * ⚠⚠ **`up-to-date` MUST NOT read as reassurance on the expiry screen.** On the
 * warning banner it is good news; on a build that has already stopped running it
 * means *"the updater has no way forward for you"*, and telling that person they
 * are up to date is the dead end `updates.md` §6 exists to prevent. Same
 * outcome, opposite meaning, so the caller says WHERE it is asking from.
 *
 * ⚠ Pure, and takes the product name rather than reading a build: this module
 * serves three apps and must never say "Draft" to somebody using Sequence.
 */
export function updateCheckMessage(
  outcome: UpdateOutcome | null,
  checking: boolean,
  product: string,
  where: "expired" | "warning",
  /** ⚠ Optional so an app with no i18n layer calls this exactly as before. */
  text: LicenseText = DEFAULT_LICENSE_TEXT,
): string | null {
  if (checking) return text.checkingForNewer;
  if (outcome === null) return null;
  switch (outcome.kind) {
    case "installing":
      return text.updateDownloading(product);
    case "up-to-date":
      return where === "expired" ? text.noNewerBuildExpired : text.alreadyCurrent(product);
    case "unavailable": {
      const why = outcome.reason ? text.couldNotCheckWhy(outcome.reason) : text.couldNotCheck;
      // ⚠ **"below" is only true on the expiry screen.** Caught by driving: the
      // banner has no download link in it, so pointing at one sent the reader
      // looking for something that is not there. The banner is not a dead end
      // anyway — the app is still running and Help ▸ Check for Updates is the
      // unhurried route — so it says what happened and stops.
      return where === "expired" ? `${why}${text.useDownloadLinkBelow}` : why;
    }
  }
}

/** One dated line of the About box / licence panel. */
export interface BuildDateRow {
  readonly kind: "released" | "built";
  readonly date: string;
}

/**
 * The dates a build shows, in order.
 *
 * ⚠⚠ Owner's call, 2026-09-14, for all three apps: **show the BUILD date always, and
 * the RELEASE date when there is one.** Until then the panels showed one or the
 * other — "Built" before a release, "Released" after — so a build made today of a
 * version released a month ago read "Released 2026-08-27" and nothing else, with a
 * correct `builtOn` behind it that nobody could see (found by the Sequence session,
 * whose start screen already showed both).
 *
 * - not released, with a build date   → Built
 * - released                           → Released, then Built when it differs
 * - a host that supplies neither field → Released (the old behaviour, unchanged)
 */
export function buildDateRows(build: BuildInfo): BuildDateRow[] {
  const released = build.releasedOn ?? new Date(build.releasedOnMs).toISOString().slice(0, 10);
  if (build.isReleased === false && build.builtOn) return [{ kind: "built", date: build.builtOn }];
  const rows: BuildDateRow[] = [{ kind: "released", date: released }];
  if (build.isReleased === true && build.builtOn && build.builtOn !== released) rows.push({ kind: "built", date: build.builtOn });
  return rows;
}

/**
 * This build's RELEASE date, or null when it is not a release.
 *
 * ⚠ Derived from `buildDateRows` rather than read off `build.releasedOn`, so the
 * agreement's subtitle and the About box cannot disagree about whether this build was
 * released — `releasedOn` is a placeholder until a release cuts.
 */
export function releaseDateOf(build: BuildInfo): string | null {
  const first = buildDateRows(build)[0];
  return first && first.kind === "released" ? first.date : null;
}

/* ── what the surfaces show, decided here so plain `node --test` can hold it ── */

/**
 * Days until this build stops running, as the About box and Settings ▸ Licence show it — or null
 * when there is nothing to show.
 *
 * ⚠⚠ **null for an OPEN product whatever the build says.** An open licence has no kill switch
 * (§6.5), so an expiry still compiled into a host's `BuildInfo` must not resurface as "Expires in
 * 84 days" on a product that will never stop. The surfaces ask HERE rather than calling
 * `daysUntilExpiry` themselves, so the answer cannot differ between them.
 */
export function expiryShown(eula: Eula, build: BuildInfo, nowMs: number): number | null {
  if (isOpenLicence(eula)) return null;
  return daysUntilExpiry(build, nowMs);
}

/** One row of the About box's facts, in order. The UI maps each to a label and a value. */
export type AboutRow =
  | { readonly kind: "build" }
  | BuildDateRow
  | { readonly kind: "platform" }
  | { readonly kind: "expires"; readonly days: number }
  /** A beta agreement: the acceptance summary, read from `license.json`. */
  | { readonly kind: "agreement" }
  /** An open product: the licence's name. Nothing is read from disk. */
  | { readonly kind: "licence"; readonly name: string };

/**
 * The About box's facts.
 *
 * - every product: Build, the date rows (`buildDateRows`), Platform;
 * - a beta agreement: Expires (when the build has one), then Agreement;
 * - an OPEN product: License — and ⛔ never Expires, never Agreement. There is nothing to accept,
 *   and it was decided (2026-10-10) that nothing about expiry appears anywhere.
 */
export function aboutRows(eula: Eula, build: BuildInfo, nowMs: number): AboutRow[] {
  const rows: AboutRow[] = [{ kind: "build" }, ...buildDateRows(build), { kind: "platform" }];
  if (isOpenLicence(eula)) {
    rows.push({ kind: "licence", name: licenceNameLine(eula) });
    return rows;
  }
  const days = expiryShown(eula, build, nowMs);
  if (days !== null) rows.push({ kind: "expires", days });
  rows.push({ kind: "agreement" });
  return rows;
}

/** "Apache License 2.0 (Apache-2.0)" — the name a person reads, with the SPDX id a packager searches for. */
export function licenceNameLine(l: { readonly name: string; readonly spdx: string }): string {
  return `${l.name} (${l.spdx})`;
}

/**
 * The file name "Save a copy" suggests. An agreement is Markdown; an open licence is the
 * licence's own plain text, and a `.md` name on it would invite an editor to render it.
 */
export function documentFileName(eula: Eula): string {
  return isOpenLicence(eula) ? `${eula.id}.txt` : `${eula.id}.md`;
}
