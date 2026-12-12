// ⚠ VENDORED from amalgative-support/licence/src/core/host.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import { isOpenLicence, type BuildInfo, type Eula, type UpdateOutcome } from "./types.ts";
import type { LicenseText, OpenLicenceText, ReportText } from "./text.ts";

/** One distinct third-party dependency, as `tools/notices.mjs` emits it. */
export interface Notice {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  /** Index into `LICENSE_TEXTS`, or null where the package ships no licence file. */
  readonly textIndex: number | null;
  /**
   * ⚠ "vendored" is a file committed into the repo that SHIPS — a font, say —
   * which `npm ls` and `cargo metadata` cannot see. It is declared in
   * `tools/vendored.json`; see `tools/notices.mjs`.
   *
   * ⚠⚠ **Forward-ported from Sequence on 2026-08-20, and it is why this file is
   * the source of truth rather than a copy.** Sequence's vendored copy carried
   * this third member and the MODULE did not, so a sync silently narrowed the
   * type back and broke a build that had been green — an app quietly ahead of
   * the thing it is supposedly downstream of. Widening is safe for the apps that
   * emit only the first two: a narrower value is assignable to a wider union.
   */
  readonly source: "npm" | "cargo" | "vendored";
}

/**
 * The generated notices module.
 *
 * ⚠ Declared HERE rather than in the UI, so the host's `loadNotices` and the
 * screen that renders it are typed by the same declaration. Typed loosely on one
 * side, the app would compile while handing the screen the wrong shape.
 */
export interface NoticesModule {
  readonly NOTICES: readonly Notice[];
  readonly LICENSE_TEXTS: readonly string[];
}

/**
 * The ONE seam between this module and an app.
 *
 * ⚠ Draft, Redline and Sequence have genuinely different menu architectures —
 * registry command ids, inline callbacks, and string action ids respectively —
 * so a module that assumed one of them would fit exactly one app. Everything in
 * `core/` is a pure function; everything app-specific arrives through here.
 *
 * Budget: **≤ 60 lines of app-side code per app** to satisfy this. If an app
 * needs more, the seam is in the wrong place.
 */
export interface LicenseHost {
  /** What this build is. From the generated `src/version.ts`. */
  readonly build: BuildInfo;

  /**
   * ⚠⚠ **Every word these surfaces show, and the date locale with them.**
   *
   * OPTIONAL: absent, the module uses `DEFAULT_LICENSE_TEXT` and an application
   * without an i18n layer needs no code at all — which is what keeps this seam
   * inside its ≤ 60-line budget. **But it is all-or-nothing**, never a
   * `Partial`, so no surface can end up half-translated. See `core/text.ts`.
   *
   * ⛔ The AGREEMENT ITSELF is not in here and must not be. Acceptance is
   * recorded against its `sha256`; translating it forces re-consent, and it
   * carries no governing-language clause. Decided 2026-08-28: the English text
   * is the agreement — `text.agreementIsEnglish` says so on screen.
   */
  readonly text?: LicenseText;

  /**
   * The words only an OPEN product shows (`spec.md` §6.7). Optional, all-or-nothing, and
   * separate from `text` so that adding it cost the beta applications' catalogues nothing —
   * `core/text.ts` says why. An application with an i18n layer supplies it when it moves to open.
   */
  readonly openText?: OpenLicenceText;

  /** The words for Help's report items, the GitHub one's public warning among them. Optional. */
  readonly reportText?: ReportText;

  /**
   * Where an expired build sends someone, and where Help ▸ Documentation goes.
   *
   * ⚠ **On the host, not passed in at the call site.** They are per-product and
   * fixed for the life of a build; threading them through props meant the gate
   * knew one of them and the Help menu knew the other, which is two places to
   * change when a URL moves.
   */
  readonly downloadUrl: string;
  readonly docsUrl: string;
  /**
   * The compiled-in document for THIS product, from `eula/build.mjs`: the beta agreement, or —
   * for a product whose record says `"licence": { "kind": "open" }` — its open-source licence.
   * ⚠ That record is the ONE switch; nothing on this host selects the mode (`core/types.ts`).
   */
  readonly eula: Eula;

  /**
   * Raw `license.json`, or null if it does not exist. Never throws.
   * ⚠ Never called for an OPEN product: a file left by an earlier beta is left alone and ignored.
   */
  load(): Promise<string | null>;
  /** Write `license.json`. Throws on a real I/O failure. */
  save(json: string): Promise<void>;

  /** Open a URL in the system browser — Ko-fi, downloads, the agreement online. */
  openExternal(url: string): Promise<void>;
  /** Compose a message in the user's mail client — Report an Issue. */
  openMail(to: string, subject: string, body: string): Promise<void>;
  /** Offer to write a file the user chooses — "Save a copy" of the agreement. */
  saveTextAs(suggestedName: string, contents: string): Promise<void>;

  /** Refuse to run: Decline, or an expired build the user quits. */
  quit(): Promise<void>;

  /**
   * Where `license.json` lives, for Settings ▸ Licence.
   *
   * ⚠ Optional because the browser dev build has no such path. Shown so a
   * support conversation can say "open this file" instead of "it depends on
   * your operating system".
   */
  configPath?(): Promise<string>;

  /** Best-effort OS username, used to pre-fill the optional name field. */
  suggestedName(): string | null;

  /**
   * Load the generated third-party notices.
   *
   * ⚠ **Injected rather than imported**, because the module is vendored to
   * `src/licensing/` while `src/generated/notices.ts` is the app's own — a
   * relative import across that line would tie the vendored copy to one app's
   * layout.
   *
   * ⚠ **Must be a dynamic `import()`.** The notices are ~590 KB; a static import
   * would put them in the startup chunk of an application that needs them only
   * when somebody opens Help ▸ Acknowledgements.
   */
  loadNotices?(): Promise<NoticesModule>;

  /**
   * Look for a newer build, and start installing one if it exists
   * (`updates.md` §6).
   *
   * ⚠ **Optional, like `loadNotices`, and for a harder reason.** Only Draft has
   * an updater — §11 phase 8 is what brings it to Redline and Sequence — so a
   * REQUIRED member would stop the two apps without one compiling. Absent, the
   * expiry screen and the warning banner simply do not offer a check, and the
   * manual download URL carries the whole job exactly as it does today.
   *
   * ⚠ **The APP does the work.** It owns the plugin, the endpoint and the
   * restart; this module renders the answer. That is what keeps the seam inside
   * its ≤ 60-line budget and stops one app's updater becoming three apps'
   * dependency.
   *
   * ⚠ It must RESOLVE rather than throw when the feed is unreachable — that is
   * `{ kind: "unavailable" }`, and §6 treats it as an ordinary Tuesday.
   */
  checkForUpdate?(): Promise<UpdateOutcome>;
}

/** Where support mail goes. Matches the agreements' contact line. */
export const SUPPORT_EMAIL = "support@amalgative.com";

/**
 * ⚠⚠ **A host action that FAILED is said, not left floating.** `openExternal`, `openMail` and
 * `saveTextAs` reach the operating system — a browser, a mail client, a file write — and a host
 * passes their failure on (Sequence's and Draft's hosts `await` a Tauri `invoke` and a file write).
 * A `void host.openMail(…)` with no handler turned that into an unhandled rejection: nothing on
 * screen, and in the console only "Uncaught (in promise)" with no word of which action it was.
 *
 * Every such call in this module ends `.catch(hostActionFailed("<what the person pressed>"))`,
 * which logs the action by name with the error — the place a support conversation and a developer
 * look. ⚠ It does NOT put a message on screen: that needs a new string in `LicenseText` or
 * `OpenLicenceText`, and both are all-or-nothing contracts an application's catalogue must fill
 * (`core/text.ts`) — so it is a coordinated change, not one a sync should spring on an app.
 * Pinned by amalgative-support's `licence/src/ui/hostActions.test.ts`, which also holds that no
 * such call in the module floats.
 */
export function hostActionFailed(action: string): (e: unknown) => void {
  return (e) => console.error(`[licensing] ${action} failed:`, e);
}
export const KOFI_URL = "https://ko-fi.com/amalgative";

/**
 * ⚠⚠ **DELIBERATELY ENGLISH, and NOT in `LicenseText` — RULED 2026-08-28.**
 *
 * These two compose a `mailto:` addressed to `support@amalgative.com`. The
 * SUBJECT is triage metadata for a reader at Amalgative, so it stays canonical
 * for the same reason a typed command name does.
 *
 * ⛔ **The BODY stays English too — decided the same day, and it is a SUPPORT
 * decision rather than a translation one.** *"What happened, and what did you
 * expect instead?"* is read by the REPORTER, in their mail client, so a French
 * tester does meet it in English. That is the point: **the prompt tells them
 * what the reader on the other end reads.** A prompt in French invites a reply
 * in French, which then lands with someone who may not be able to act on it —
 * and a bug report nobody can read helps nobody, least of all the reporter.
 *
 * ⚠ This was raised as an open question for a day and is now settled. **Do not
 * re-open it as an i18n gap**: no guard flags it, and the reason it is exempt is
 * written here rather than in a list somewhere else.
 *
 * The prefilled body for Help ▸ Report an Issue.
 *
 * ⚠ **The prefill is the entire value.** No licence key is issued in beta, so
 * `VERSION.full` is the only thing identifying a build — a report without it is
 * archaeology. The tester writes the prose; the diagnostics come for free.
 *
 * ⚠ Kept short deliberately: some mail clients truncate long `mailto:` URLs, so
 * this carries identity and nothing else.
 */
export function issueMailBody(
  build: BuildInfo,
  kind: "Issue" | "Feature request",
  /**
   * ⚠ Optional, so every existing caller is unchanged. Given an OPEN product's licence, the body
   * says nothing about expiry even if the build still carries one — §6.5: an open product has no
   * kill switch, and no surface may speak of one. `reportIssue` and `requestFeature` pass it.
   */
  eula?: Eula,
): string {
  const ask =
    kind === "Issue"
      ? "What happened, and what did you expect instead?\n\nSteps to reproduce:\n1.\n2."
      : "What would you like to be able to do, and what are you trying to achieve?";
  const expires = build.expiresAtMs === null || (eula && isOpenLicence(eula)) ? null : build.expiresAtMs;
  return `${ask}\n\n--- please keep the lines below ---\n${build.full}\nchannel ${build.channel}${
    expires === null ? "" : ` · expires ${new Date(expires).toISOString().slice(0, 10)}`
  }\n${build.platform}\n`;
}

export function issueMailSubject(build: BuildInfo, kind: "Issue" | "Feature request"): string {
  return `[${build.product} ${build.display}] ${kind}: `;
}

/* ── Help ▸ Open an Issue on GitHub… (decided 2026-10-10: both routes, email first) ── */

/**
 * The ways Help offers to report something, IN ORDER. ⛔ The two support emails come FIRST, always:
 * they are private, and they were decided (2026-10-10) to stay the primary route. "Open an Issue on GitHub…" is
 * third, and only for a product whose record names a PUBLIC repository (`Eula.publicRepo`) — so a
 * product that sets none keeps exactly the two items it had. Hosts lay their menus out from this.
 */
export type ReportItem = "mail-issue" | "mail-feature" | "github-issue";
export function reportItems(eula: Eula): ReportItem[] {
  return eula.publicRepo ? ["mail-issue", "mail-feature", "github-issue"] : ["mail-issue", "mail-feature"];
}

/**
 * ⚠ Stated at the top of the issue body, as well as beside the menu item and the About-box button:
 * the issue is PUBLIC. The one place it cannot be missed is the text box the person is typing into.
 */
export const GITHUB_ISSUE_PUBLIC_LINE =
  "<!-- This issue will be PUBLIC. Please do not include project names, schedules, drawings or anything confidential. -->";

/**
 * A pre-filled NEW ISSUE in the product's public repository, or null when it has none.
 *
 * ⚠ The same identity as the support email — product, version, channel, platform, and nothing about
 * the person: no name, no email, no path, no file. Only `title` and `body` are passed, each through
 * `URLSearchParams`, so `&`, `#`, `+`, newlines and non-ASCII in a build string cannot break the URL
 * or smuggle a parameter in.
 * ⚠⚠ ENGLISH, like the email and for the same reason (see `issueMailBody`): it is read by maintainers.
 */
export function githubIssueUrl(build: BuildInfo, eula: Eula): string | null {
  if (!eula.publicRepo) return null;
  const q = new URLSearchParams({
    title: `[${build.product} ${build.display}] `,
    body: `${GITHUB_ISSUE_PUBLIC_LINE}\n\n${issueMailBody(build, "Issue", eula)}`,
  });
  return `${eula.publicRepo}/issues/new?${q.toString()}`;
}
