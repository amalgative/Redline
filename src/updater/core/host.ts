// ⚠ VENDORED from amalgative-support/updater/src/core/host.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node updater/tools/sync.mjs "<this app>"
// Drift is caught by: node updater/tools/sync.mjs "<this app>" --check
/**
 * The ONE seam between the update policy and the platform that performs it.
 *
 * Same shape and same reasoning as `licensing/core/host.ts`: everything in
 * `core/` is pure and testable, and everything that touches Tauri, the network
 * or the filesystem arrives through here. That is what lets `policy.ts` be
 * exercised across seven days of simulated time without a running app, and what
 * will let this module move to Editor and Manage (`updates.md` §11 phase 8)
 * without carrying Draft's assumptions with it.
 */

/** What the feed is offering. */
export interface UpdateOffer {
  readonly version: string;
  readonly notes: string | null;
  /** Bytes, when the feed states a length. Often it does not. */
  readonly bytes: number | null;
}

/**
 * ⚠⚠⚠ **HOW THIS BUILD GOT ONTO THE MACHINE — `updates.md` U3.**
 *
 * An AppImage is a file the user owns and can replace, so it self-updates. A
 * `.deb` or `.rpm` is owned by the package manager, and a build that overwrote
 * itself would fight `dpkg`/`rpm` and leave a managed install inconsistent.
 * **Shipping all three is only acceptable if the app SAYS which it is**, which
 * is why U3 makes it a requirement rather than a caveat.
 *
 * | | |
 * |---|---|
 * | `appimage` | self-updates |
 * | `windows-installer` | installed by the NSIS or MSI installer — self-updates (2026-09-14) |
 * | `macos-app` | a `.app` bundle run from a writable place — self-updates (2026-09-14) |
 * | `package` | a `.deb`/`.rpm` install — must NOT, and must say so with a link |
 * | `dev` | `npm run dev` or `tauri dev`; no updater runtime at all |
 * | `unknown` | the host could not tell. Treated as NOT self-updating |
 *
 * ⚠⚠ **WINDOWS AND macOS SELF-UPDATE SINCE 2026-09-14** (decided that day: both
 * platforms, not only Linux). Until then only the AppImage did, and a Windows build classified
 * as `dev` whatever its path, so a tester was told a new version existed and never
 * offered the install. Neither platform has a package manager that owns the
 * binary: Tauri's updater runs the new NSIS/MSI installer on Windows and replaces
 * the `.app` on macOS, which is what `updates.md` U3 already listed as sources
 * (`msi`, `dmg`). ⚠ A `.app` run from a mounted disk image or a translocated
 * (quarantined, never-moved) location cannot be replaced, so the Rust side calls
 * those `unknown` — no button, and the caveat that claims nothing.
 *
 * ⚠ `deb` and `rpm` are ONE value here, deliberately. U3 lists them separately
 * and they behave identically — both are "your package manager owns this" — so
 * a distinction the UI cannot act on would be a field to keep in step for
 * nothing. If a message ever needs to name the format, split it then.
 *
 * ⚠⚠ **`unknown` is not "probably fine".** The safe default when the platform
 * cannot answer is to withhold an update button, not to offer one that may
 * corrupt a managed install.
 */
export type InstallSource = "appimage" | "windows-installer" | "macos-app" | "package" | "dev" | "unknown";

/**
 * Whether a build from this source may replace itself.
 *
 * ⚠ PURE, and in `core/` on purpose: this is the decision the update panel and
 * the explicit check both turn on, and it must be reachable by a test. The
 * DETECTION is behind `hasTauri()`, which neither vitest nor the browser
 * preview can run — so keeping the decision out here is what makes U3's
 * required test possible at all.
 */
export const selfUpdates = (source: InstallSource): boolean =>
  source === "appimage" || source === "windows-installer" || source === "macos-app";

/**
 * The source a host reports, defaulting to `unknown`.
 *
 * ⚠ ONE place holds the default, so a host that has not implemented
 * `installSource` cannot be read as self-updating at one call site and not at
 * another. The safe answer is the one that withholds the button.
 */
export const sourceOf = (host: Pick<UpdaterHost, "installSource">): InstallSource =>
  host.installSource?.() ?? "unknown";

export interface UpdaterHost {
  /**
   * How this build was installed. See `InstallSource`.
   *
   * ⚠ Optional, so Redline and Sequence still compile when they take this
   * module — the same reason `checkForUpdate?()` is optional on `LicenseHost`.
   * A host that does not answer is `unknown`, which withholds the button.
   */
  installSource?(): InstallSource;

  /**
   * Can this build update itself at all?
   *
   * ⚠ **False in `npm run dev`**, which has no Tauri runtime — and the UI must
   * ask rather than assume, because a browser dev build that offered "Install
   * and restart" would be offering something it cannot do.
   */
  isSupported(): boolean;

  /** The offer, or null for "nothing for you". Throws only on a real failure. */
  check(): Promise<UpdateOffer | null>;

  /**
   * Download the pending offer, reporting progress.
   *
   * ⚠ `total` is nullable on purpose: a feed that omits the length is normal,
   * and `policy.indicatorLabel` is written to show a spinner rather than "NaN%".
   */
  download(onProgress: (done: number, total: number | null) => void): Promise<void>;

  /**
   * Install and restart. Called on the user's click ONLY.
   *
   * ⚠⚠ `updates.md` §5: *never auto-install without consent, restart without
   * consent, or block the app while downloading*. Nothing in `core/` can reach
   * this — it has no reference to the host — so the only caller is the UI, on a
   * click, after the unsaved-changes prompt.
   */
  installAndRestart(): Promise<void>;
}
