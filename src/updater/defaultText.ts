// ⚠ VENDORED from amalgative-support/updater/src/defaultText.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node updater/tools/sync.mjs "<this app>"
// Drift is caught by: node updater/tools/sync.mjs "<this app>" --check
import type { UpdaterText } from "./core/policy";
import type { UpdatePanelText } from "./ui/UpdateStatusView";
import type { UpdatesSettingsText } from "./ui/UpdatesSettingsView";

/**
 * ⚠⚠⚠ **THE ENGLISH SOURCE — AND IT IS NOT IN `core/`, WHICH IS THE WHOLE
 * POINT OF THIS FILE EXISTING SEPARATELY.**
 *
 * Two rulings in this family disagree about where a vendored module's words
 * live, and both are right in their own frame:
 *
 * - **`licence/src/core/text.ts` ships `DEFAULT_LICENSE_TEXT`**, because *"two
 *   of the three applications have no i18n layer at all"* and requiring the
 *   contract would make Redline and Sequence write sixty English literals to
 *   get the behaviour they already have.
 * - **Draft moved these exact sentences OUT of `policy.ts` on 2026-08-28 and
 *   guards their absence** (`updaterUx.test.ts`: *"policy.ts spells 'Update
 *   available' itself — core/ takes words from the host"*). They belong to the
 *   catalogue; `core/` has no imports and a `t()` would end that.
 *
 * ⚠⚠ Putting the default in `policy.ts` — which was the first attempt —
 * **turned that guard red and grew Draft's census from 151 to 162.** The guard
 * was right and the attempt was wrong. The disagreement is not about *whether*
 * the module ships English; it is about **where**, and `core/` is the one place
 * it may not be.
 *
 * So: `core/` stays wordless and this sits beside it. An app WITHOUT i18n
 * imports `DEFAULT_UPDATER_TEXT` and passes it as `UpdaterHost.text`. An app
 * WITH i18n supplies the contract itself and never sees this file.
 *
 * ## ⚠⚠ AND IT IS NOT VENDORED INTO EVERY APP
 *
 * `sync.mjs` writes this file **only into apps that declare they have no i18n**.
 * Draft does not get it. That is deliberate and it is the `ui/common` rule
 * rather than the licence rule: an application that CAN translate must supply
 * the contract, because a silent English fallback in an app with a catalogue is
 * how a half-migrated surface goes quiet. Draft's census would also count every
 * literal below as unmeasured drafter-facing English — correctly, since the
 * census cannot know Draft overrides all seventeen.
 *
 * ⚠ **These are Draft's shipped en-US strings, copied verbatim** from
 * `catalog.ts` under `updater.indicator.*` and `updater.result.*` — not
 * rewritten. `sync.mjs` asserts the two still agree on every
 * sync into an app WITH a catalogue, so a reworded catalogue entry cannot leave
 * this file quietly saying something else. That check lives in the sync tool
 * because it is the only place both artefacts are in hand — Draft never
 * receives this file, and this module cannot see Draft's catalogue. Near-miss wordings would put two English versions of
 * one sentence in the family, which is the defect `snapCatalog.ts` records as
 * *"a second list of names is a second place for a name to be wrong"*.
 *
 * ⚠ Nothing here names a DOCUMENT type. A string mentioning drawings would not
 * survive the trip to Redline or Sequence, and that is the test a line has to
 * pass to belong in this module rather than in an app.
 */
export const DEFAULT_UPDATER_TEXT: UpdaterText = {
  updateAvailable: "Update available",
  updateAvailableVersion: (version) => `Update available — ${version}`,
  downloading: "Downloading update…",
  downloadingPercent: (percent) => `Downloading update — ${percent}%`,
  readyRestart: "Update ready — restart to install",

  anUpdateIsAvailable: "An update is available.",
  updateAvailableVersionSentence: (version) => `Update available — ${version}.`,
  anUpdateIsDownloading: "An update is downloading.",
  downloadingVersion: (version) => `Downloading ${version} — it will be ready to install shortly.`,
  anUpdateIsReady: "An update is downloaded and ready to install.",
  versionReadyToInstall: (version) => `${version} is downloaded and ready — restart to install it.`,
  couldNotCheck: (reason) => `Could not check for updates: ${reason}`,
  unknownError: "unknown error",
  checking: "Checking…",
  upToDate: (currentVersion) => `You're up to date — ${currentVersion}.`,
  packageManaged: "Installed from a system package — update through your package manager.",
  cannotSelfUpdate:
    "This build cannot update itself — see the download page for the latest release.",
};

/**
 * The update PANEL's words, for an app with no catalogue.
 *
 * ⚠⚠ **`willCloseAndReopen` is the one line here that is NOT Draft's, and the
 * reason is the rule this file already states.** Draft's catalogue says *"Draft
 * will close and reopen."* — it **names the product**, and a default carrying
 * that would put Draft's name into Redline's and Sequence's update panel. It
 * fails the same test a document noun fails: *would this survive the trip to
 * another application?*
 *
 * ⚠ So it is generic here, and `sync.mjs` carries a NAMED exemption for it
 * rather than a loosened rule. Every other sentence below is Draft's, verbatim.
 *
 * ⚠ `bytes` is pluralised in English here. An app with real plural rules
 * supplies the contract instead; this is the fallback, not a plural engine.
 */
export const DEFAULT_UPDATE_PANEL_TEXT: UpdatePanelText = {
  ariaDialog: "Software update",
  titleReady: "Update ready",
  titleDownloading: "Downloading update",
  titleError: "Update check failed",
  titleAvailable: (version) => `Update available — ${version}`,
  titleUpdates: "Updates",

  fieldInstalled: "Installed",
  fieldAvailable: "Available",
  fieldSize: "Size",
  fieldReleaseNotes: "Release notes",

  bytes: (n) => `${n} ${n === 1 ? "byte" : "bytes"}`,
  packageManaged:
    "This build was installed from a system package, so it does not update itself. Your package manager does, and the download page has every release:",
  progressOf: (done, total) => `${done} of ${total}`,
  progressSoFar: (done) => `${done} so far`,
  keepWorking: "you can close this and keep working; progress stays in the status bar.",

  // ⚠ NOT Draft's wording — see the note above. Draft names itself here.
  willCloseAndReopen: "The application will close and reopen.",
  nothingInstalls: "Nothing installs until you say so.",
  later: "Later",
  installAndRestart: "Install and restart",
  downloadingButton: "Downloading…",
  restartNow: "Restart now",
};

/** The settings read-out's words, for an app with no catalogue. */
export const DEFAULT_UPDATES_SETTINGS_TEXT: UpdatesSettingsText = {
  installed: "Installed",
  lastChecked: "Last checked",
  notYetThisSession: "not yet this session",
  status: "Status",
  updateChannel: "Update channel",
  channelBeta: "Beta",
  channelNote:
    "— a build follows the channel it was made on. Switching to release updates arrives with the release feed.",
  releaseNotes: "Release notes",
  cannotUpdate: "This build is running outside the desktop app and cannot update itself.",
};
