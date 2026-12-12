// ⚠ VENDORED from amalgative-support/licence/src/core/text.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import type { BuildInfo } from "./types.ts";

/**
 * ⚠⚠⚠ **EVERY WORD THIS MODULE SHOWS, SUPPLIED BY THE APPLICATION.**
 *
 * The licence surfaces are the FIRST thing a person sees: `LicenseGate` wraps
 * the whole application, so until the agreement is accepted nothing else
 * renders at all. On 2026-08-28 every word of it was English, in three
 * applications, with no way to change that from inside the gate.
 *
 * ## ⚠⚠ OPTIONAL, BUT COMPLETE — and the asymmetry is deliberate
 *
 * `LicenseHost.text` is optional and this module ships `DEFAULT_LICENSE_TEXT`.
 * That is the opposite of the rule `ui/common` follows in Draft and Redline,
 * where a text contract is REQUIRED with no English defaults so a half-migrated
 * surface cannot go quiet. Two things make this seam different:
 *
 * - **Two of the three applications have no i18n layer at all.** Requiring the
 *   contract would make Redline and Sequence write sixty English literals to
 *   get exactly the behaviour they have today, and `host.ts` sets a budget of
 *   *"≤ 60 lines of app-side code per app"* for this whole seam.
 * - **This module IS the English source.** A default here is not a gap hiding
 *   in a gated copy; it is the canonical text, in the repository that owns it.
 *
 * ⚠⚠ **But it is all-or-nothing, never `Partial`.** An application either
 * supplies the whole contract or none of it, so there is no state in which some
 * fields are translated and others silently are not — which is the failure the
 * `ui/common` rule exists to prevent, kept without its cost.
 *
 * ⚠ An application WITH a catalogue should also assert it fills every field.
 * Draft's guard is `licenseTextDrift.test.ts`; TypeScript already refuses
 * an incomplete object, so that guard is about the CATALOGUE having a key for
 * each one rather than about the shape.
 *
 * ## ⛔ WHAT IS NOT HERE, AND MUST NOT BE
 *
 * **`Eula.markdown` — the agreement text itself.** Decided 2026-08-28: it
 * stays English:
 *
 * - acceptance is recorded against its `sha256`, so translating it changes the
 *   hash and **forces every existing tester to re-consent**;
 * - it is governed by the law of Oregon with venue in Multnomah County;
 * - and it carries **no governing-language clause** — shipping a translation
 *   without one creates a real question about which version binds.
 *
 * The chrome around it is translated so a reader knows what they are agreeing
 * to and what their choices are; `agreementIsEnglish` says plainly that the
 * English text is the agreement. That is what most software does, and the
 * clause is a lawyer's sentence rather than a developer's.
 */
export interface LicenseText {
  /**
   * ⚠ A BCP-47 tag for DATES ONLY — `toLocaleDateString`. Kept beside the words
   * because it changes with them; `acceptanceSummary` already took a `locale`
   * and every caller was letting it default to `en-GB`.
   */
  readonly locale: string;

  /* ── the agreement step ─────────────────────────────────────────────── */
  readonly agreementAria: string;
  /**
   * ⚠ `effectiveDate` is the agreement TEXT's revision — it has no app-style version
   * (2026-09-14). `releasedOn` is THIS BUILD's release date, or null for a build that
   * is not a release (`releaseDateOf`, core/gate.ts).
   *
   * ⚠⚠ **Both dates are LABELLED, and that is the point — decided 2026-09-27.** The line
   * read "0.6.2 B · Beta license agreement · revised 2026-09-14", and "revised 2026-09-14"
   * was twice taken for a stale PUBLISH date of the app. It was the text's revision and
   * correct. The wording adopted puts the app's own release date beside its version and
   * names the other date as the text's:
   * "0.6.2 B (released 2026-09-25) · Beta license agreement, text revised 2026-09-14".
   * ⚠ null OMITS the parenthesis rather than showing a placeholder: `releasedOn` is a
   * placeholder until a release cuts, and a build must not claim a release day it did
   * not have (the 2026-09-14 About-box defect, `buildDateRows`).
   */
  readonly agreementSubtitle: (of: { display: string; effectiveDate: string; releasedOn: string | null }) => string;
  /** ⚠ Names the product, so a language may put it where its grammar wants. */
  readonly iHaveRead: (product: string) => string;
  readonly scrollToEndFirst: string;
  readonly optionalLegend: string;
  readonly nameLabel: string;
  readonly emailLabel: string;
  readonly storedOnThisComputer: (product: string) => string;
  readonly saveACopy: string;
  readonly decline: string;
  readonly agreeAndContinue: string;
  /**
   * ⚠⚠ **The one sentence that carries the legal decision.** The agreement is
   * shown in English whatever the interface language, and this says so.
   */
  readonly agreementIsEnglish: string;

  /* ── declining ──────────────────────────────────────────────────────── */
  readonly willClose: (product: string) => string;
  readonly declineBody: (product: string) => string;
  readonly installAgainAnyTime: string;
  readonly backToTheAgreement: string;
  readonly closeProduct: (product: string) => string;

  /* ── the expired build ──────────────────────────────────────────────── */
  readonly expiredTitle: string;
  readonly expiredBody: (of: { product: string; display: string; date: string }) => string;
  readonly workNotAffected: string;
  readonly workNotAffectedBody: string;
  readonly checking: string;
  readonly checkForCurrentBuild: string;
  readonly downloadCurrentBuild: string;
  readonly orGoTo: string;
  readonly saveAgreementCopy: string;
  readonly quit: string;

  /* ── the warning banner ─────────────────────────────────────────────── */
  /** ⚠ A FUNCTION over the count: `1 day` / `N days` is an English rule. */
  readonly expiresInDays: (days: number, product: string) => string;
  readonly updateNow: string;
  readonly dismiss: string;

  /* ── `gate.ts`'s update messages ────────────────────────────────────── */
  readonly checkingForNewer: string;
  readonly updateDownloading: (product: string) => string;
  /**
   * ⚠ TWO answers to "already current", because *"below"* is only true on the
   * expiry screen — the banner has no download link in it. Found by driving,
   * and the reason is in `gate.ts`.
   */
  readonly noNewerBuildExpired: string;
  readonly alreadyCurrent: (product: string) => string;
  readonly couldNotCheck: string;
  readonly couldNotCheckWhy: (reason: string) => string;
  /** ⚠ Appended to either of the two above, on the EXPIRY screen only. */
  readonly useDownloadLinkBelow: string;

  /* ── `acceptance.ts` ────────────────────────────────────────────────── */
  readonly notYetAccepted: string;
  readonly acceptedBy: (when: string, who: string, version: string) => string;
  readonly acceptedOn: (when: string, version: string) => string;

  /* ── Help ▸ About / Acknowledgements / the agreement ────────────────── */
  readonly buildLabel: string;
  readonly releasedLabel: string;
  /** Heading for the date when the build is NOT a cut release. */
  readonly builtLabel: string;
  readonly platformLabel: string;
  readonly expiresLabel: string;
  readonly agreementLabel: string;
  readonly copyThisLine: string;
  readonly acknowledgements: string;
  /** ⚠ A FUNCTION over the COUNT — `{n} open-source components` needs a plural. */
  readonly noticesIntro: (product: string, count: number) => string;
  readonly noticesFailed: string;
  readonly loading: string;
  readonly nothingMatches: (filter: string) => string;
  readonly filterPlaceholder: string;
  readonly filterAria: string;
  readonly eulaTitle: string;
  readonly close: string;

  /* ── Settings ▸ Licence ─────────────────────────────────────────────── */
  readonly thisBuild: string;
  readonly versionLabel: string;
  readonly expiresInLabel: (days: number) => string;
  readonly updateSoon: string;
  readonly buildHasExpired: string;
  readonly betaExpiryNote: string;
  readonly agreementHeading: string;
  readonly reading: string;
  readonly statusLabel: string;
  readonly neverSentNote: string;
  readonly saveAgreementCopyEllipsis: string;
  readonly licenseHeading: string;
  readonly freeOfCharge: (product: string) => string;
  readonly contributionsNote: string;
  readonly supportDevelopment: string;
  readonly whereThisIsStored: string;
}

/**
 * ⚠ The canonical English, and the behaviour an application gets by supplying
 * nothing. **This is the source text** — every other language is a translation
 * of what is written here, and changing a string here changes the original.
 */
/**
 * ⚠⚠ **US SPELLING — `License`, not `Licence`, and it was the other way until
 * 2026-08-28.**
 *
 * Draft's menu entry has always read *"End User License Agreement…"* and the
 * dialog it opened read *"End User Licence Agreement"*. **Two spellings of the
 * same thing, two clicks apart, on one screen** — found when these strings were
 * keyed and Draft's `canonicalIsUS` refused them.
 *
 * US is right here on its own merits: the agreement's own title is
 * *"BETA TEST LICENSE AGREEMENT"*, the licensor is an Oregon company, and every
 * identifier in this module — `LicenseGate`, `LicensePanel`, `LicenseHost` —
 * already spells it that way. British readers get `Licence` from Draft's en-GB
 * overlay, which is exactly what a spelling overlay is for.
 */
/**
 * How a recorded agreement version reads. Since 2026-09-14 it is the revision DATE; a
 * record made before then carries the old app-style number ("0.7.0"), which is still
 * named honestly rather than called a revision it is not.
 */
export const agreementRevision = (version: string): string =>
  /^\d{4}-\d{2}-\d{2}$/.test(version) ? `agreement revised ${version}` : `agreement version ${version}`;

export const DEFAULT_LICENSE_TEXT: LicenseText = {
  locale: "en-GB",

  agreementAria: "License agreement",
  agreementSubtitle: ({ display, effectiveDate, releasedOn }) =>
    `${display}${releasedOn ? ` (released ${releasedOn})` : ""} · Beta license agreement, text revised ${effectiveDate}`,
  iHaveRead: (product) => `I have read and agree to the ${product} Beta License Agreement`,
  scrollToEndFirst: " — please scroll to the end first",
  optionalLegend: "Optional — so we can tell you when your build is about to expire",
  nameLabel: "Name",
  emailLabel: "Email",
  storedOnThisComputer: (product) =>
    `Stored only on this computer, in ${product}'s configuration file. Never sent to Amalgative. Leave both blank if you prefer — nothing is restricted either way.`,
  saveACopy: "Save a copy…",
  decline: "Decline",
  agreeAndContinue: "Agree and continue",
  agreementIsEnglish:
    "The agreement is written in English, and the English text is the agreement. This translation of the surrounding page is provided for convenience only.",

  willClose: (product) => `${product} will close`,
  declineBody: (product) =>
    `You have not agreed to the license agreement, so ${product} cannot run. Nothing has been saved and nothing has been sent anywhere.`,
  installAgainAnyTime: "You can install it again at any time and the agreement will be offered afresh.",
  backToTheAgreement: "Back to the agreement",
  closeProduct: (product) => `Close ${product}`,

  expiredTitle: "This beta build has expired",
  expiredBody: ({ product, display, date }) =>
    `${product} ${display} stopped running on ${date}. Beta builds expire so that an old one does not stay in use long after its problems were fixed.`,
  workNotAffected: "Your work is not affected.",
  workNotAffectedBody:
    "Nothing has been deleted, and any files you saved remain exactly where you left them.",
  checking: "Checking…",
  checkForCurrentBuild: "Check for the current build",
  downloadCurrentBuild: "Download the current build",
  orGoTo: "Or go to",
  saveAgreementCopy: "Save a copy of the agreement",
  quit: "Quit",

  expiresInDays: (days, product) =>
    `This beta build expires in ${days === 1 ? "1 day" : `${days} days`}. Update to keep using ${product}.`,
  updateNow: "Update now",
  dismiss: "Dismiss",

  checkingForNewer: "Checking for a newer build…",
  updateDownloading: (product) => `A newer build is downloading. ${product} will restart when it is ready.`,
  noNewerBuildExpired: "No newer build has been published yet — use the download link below.",
  alreadyCurrent: (product) => `${product} is already the current build.`,
  couldNotCheck: "Could not check for a newer build.",
  couldNotCheckWhy: (reason) => `Could not check for a newer build: ${reason}.`,
  useDownloadLinkBelow: " Use the download link below.",

  notYetAccepted: "Not yet accepted.",
  acceptedBy: (when, who, version) => `Accepted ${when} by ${who} — ${agreementRevision(version)}`,
  acceptedOn: (when, version) => `Accepted ${when} — ${agreementRevision(version)}`,

  buildLabel: "Build",
  releasedLabel: "Released",
  builtLabel: "Built",
  platformLabel: "Platform",
  expiresLabel: "Expires",
  agreementLabel: "Agreement",
  copyThisLine: "Copy this line into any bug report:",
  acknowledgements: "Acknowledgements",
  noticesIntro: (product, count) =>
    `${product} is built on ${count} open-source ${count === 1 ? "component" : "components"}. Their licenses require that these notices travel with the software, and they are reproduced here in full.`,
  noticesFailed:
    "The third-party notices could not be loaded, which is a defect rather than an absence of obligations. They are published at",
  loading: "Loading…",
  /**
   * ⚠ STRAIGHT quotes. Draft's catalogue forbids curly ones — `i18n.test.ts`,
   * *"the English catalogue quotes a name one way"* — and `licenseTextDrift`
   * caught the mismatch on its first run: the module said “zlib” and the
   * catalogue said "zlib". Two texts that disagree about punctuation are two
   * texts.
   */
  nothingMatches: (filter) => `Nothing matches "${filter}".`,
  filterPlaceholder: "Filter by name or license…",
  filterAria: "Filter acknowledgements",
  eulaTitle: "End User License Agreement",
  close: "Close",

  thisBuild: "This build",
  versionLabel: "Version",
  expiresInLabel: (days) => `in ${days} ${days === 1 ? "day" : "days"}`,
  updateSoon: " — update soon",
  buildHasExpired: "this build has expired",
  betaExpiryNote:
    "Beta builds stop working about 120 days after their release date, so that an old one does not stay in use long after its problems were fixed. Updating replaces the clock.",
  agreementHeading: "License agreement",
  reading: "Reading…",
  statusLabel: "Status",
  neverSentNote: "Stored only on this computer. Never sent to Amalgative.",
  saveAgreementCopyEllipsis: "Save a copy of the agreement…",
  licenseHeading: "License",
  freeOfCharge: (product) =>
    `${product} is in beta and is provided free of charge. No license key is required, and none is issued.`,
  contributionsNote:
    "If you would like to support development, contributions are welcome — and are a gift: they grant no license, no entitlement and no claim on any future release.",
  supportDevelopment: "Support development…",
  whereThisIsStored: "Where this is stored",
};

/** ⚠ What a surface uses: the host's words, or the English above. */
export const textOf = (host: { text?: LicenseText }): LicenseText =>
  host.text ?? DEFAULT_LICENSE_TEXT;

/**
 * ⚠⚠ **The words only an OPEN product's surfaces show (`spec.md` §6.7) — a SEPARATE contract,
 * and deliberately not new fields on `LicenseText`.**
 *
 * `LicenseText` is all-or-nothing, and Draft fills it from a catalogue whose guard
 * (`licenseTextDrift.test.ts`) asserts a key for every field. New REQUIRED fields there would turn
 * Draft's suite red on its next sync of anything at all — for a mode it has not adopted. That is
 * the "a sync can BREAK an app" failure `NEXT_SESSION.md` records, chosen on purpose. So the open
 * product's words live here, under the same all-or-nothing rule, and an application with an i18n
 * layer supplies `LicenseHost.openText` when IT moves to open. The surrounding chrome an open
 * product shares with a beta one (Build, Platform, Close, Acknowledgements…) still comes from
 * `LicenseText`, so it is translated by the contract the application already fills.
 *
 * ⚠ US spelling, for the reason `DEFAULT_LICENSE_TEXT` gives.
 */
export interface OpenLicenceText {
  /** Help ▸ License's heading, and the dialog's accessible name. */
  readonly licenceTitle: string;
  /** Under it: which build, and which licence. */
  readonly licenceSubtitle: (of: { product: string; display: string; name: string }) => string;
  /** The About box's and Settings' row label. */
  readonly licenceLabel: string;
  /**
   * ⚠⚠ The About box says the software comes WITHOUT WARRANTY and points at the licence for the
   * terms — Apache-2.0 §7 disclaims it and §8 limits liability, and the place a person looks for
   * "what am I getting" is About. It names no clause and paraphrases none: the licence text is
   * one press away, and a paraphrase is a second statement of terms that can drift from the first.
   * ⚠ Not lawyer-reviewed (2026-10-10).
   */
  readonly withoutWarranty: (product: string) => string;
  /** About's link to the licence text. */
  readonly readTheLicence: string;
  /** Settings' button, which opens a dialog — hence the ellipsis. */
  readonly readTheLicenceEllipsis: string;
  readonly saveLicenceCopy: string;
  /** Back from the licence or the notices to the About box that linked there. */
  readonly back: string;
  readonly supportHeading: string;
}

export const DEFAULT_OPEN_LICENCE_TEXT: OpenLicenceText = {
  licenceTitle: "License",
  licenceSubtitle: ({ product, display, name }) => `${product} ${display} · ${name}`,
  licenceLabel: "License",
  withoutWarranty: (product) =>
    `${product} is open-source software, provided without warranty of any kind. The license sets out the terms in full.`,
  readTheLicence: "Read the license",
  readTheLicenceEllipsis: "Read the license…",
  saveLicenceCopy: "Save a copy of the license…",
  back: "Back",
  supportHeading: "Support development",
};

/** ⚠ What an open product's surfaces use: the host's words, or the English above. */
export const openTextOf = (host: { openText?: OpenLicenceText }): OpenLicenceText =>
  host.openText ?? DEFAULT_OPEN_LICENCE_TEXT;

/**
 * The words for Help's ways of REPORTING something (`core/host.ts` `reportItems`), in either mode.
 *
 * ⚠ A separate all-or-nothing contract for the reason `OpenLicenceText` is one: a required field on
 * `LicenseText` would turn Draft's catalogue guard red on its next sync. `LicenseHost.reportText`.
 */
export interface ReportText {
  readonly heading: string;
  readonly reportIssue: string;
  readonly requestFeature: string;
  readonly openIssueOnGitHub: string;
  /**
   * ⚠⚠ Shown BESIDE the GitHub item wherever it appears (decided 2026-10-10): the issue is public and
   * needs a GitHub account. The email items above it are the private route.
   */
  readonly githubIsPublic: string;
}

export const DEFAULT_REPORT_TEXT: ReportText = {
  heading: "Report a problem",
  reportIssue: "Report an Issue…",
  requestFeature: "Request a Feature…",
  openIssueOnGitHub: "Open an Issue on GitHub…",
  githubIsPublic:
    "GitHub issues are public and need a GitHub account. Please don't include project names, schedules or drawings — use email for anything private.",
};

export const reportTextOf = (host: { reportText?: ReportText }): ReportText => host.reportText ?? DEFAULT_REPORT_TEXT;

/** A date as the interface language writes it. ⚠ Never a drawing number. */
export const formatDate = (ms: number, text: LicenseText): string =>
  new Date(ms).toLocaleDateString(text.locale, { year: "numeric", month: "long", day: "numeric" });

/** ⚠ Re-exported so a host can type its build without a second import. */
export type { BuildInfo };
