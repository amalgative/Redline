// ⚠ VENDORED from amalgative-support/licence/src/core/types.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
/**
 * The consent half of the licensing module. No crypto, no entitlement, no React,
 * no node: imports — see `spec.md` §0.1 for why the beta ships only this half.
 */

export type Channel = "dev" | "beta" | "rc" | "release";

/**
 * How a product is licensed — **the ONE switch, per product, in `eula/products.json`**
 * (`"licence": { "kind": "open", "spdx": "…" }`). Absent means `"beta-agreement"`, so a
 * product that has not moved is unchanged and its generated file is byte-identical.
 *
 * ⚠⚠ **The switch travels INSIDE the compiled-in document, not on `LicenseHost`.** A host
 * passes nothing new: Sequence went open for 0.6.4 (decided 2026-10-10: nothing shown at
 * start-up) by changing its product record and re-syncing, and Draft and Redline move on their
 * own schedule the same way. A host-side flag would be a second place to say it, and two places
 * that can disagree about whether an agreement is required is not a choice worth leaving open.
 */
export type LicenceKind = "beta-agreement" | "open";

/** What every compiled-in document carries, agreement or licence. */
interface CompiledDocument {
  readonly id: string;
  readonly product: string;
  /** The document's revision (= `effectiveDate`). Never the app's version. */
  readonly version: string;
  readonly effectiveDate: string;
  readonly effectiveMs: number;
  /** SHA-256 of `markdown`. For an agreement, acceptance is recorded against THIS. */
  readonly sha256: string;
  /**
   * The text. Markdown for an agreement; for an open licence, the licence's own PLAIN text
   * verbatim — the field keeps its name so one data path serves both (`spec.md` §6.7).
   */
  readonly markdown: string;
  /**
   * The product's PUBLIC source repository, `https://github.com/<owner>/<repo>`, from its record in
   * `eula/products.json`. Present → Help offers "Open an Issue on GitHub…" after the two support
   * emails (`core/host.ts` `githubIssueUrl`). Absent → no GitHub item. Outside the hashed text.
   */
  readonly publicRepo?: string;
}

/** A beta agreement, as `eula/build.mjs` emits it. `kind` ABSENT is this. */
export interface AgreementEula extends CompiledDocument {
  readonly kind?: "beta-agreement";
}

/**
 * An open-source product's licence, in the same shape as an agreement (`spec.md` §6.7).
 *
 * ⚠ Nothing is accepted against it and nothing is stored about it: an open licence is a
 * grant, not a contract somebody signs, so the gate renders the application at once.
 */
export interface OpenLicence extends CompiledDocument {
  readonly kind: "open";
  /** The SPDX identifier — `Apache-2.0` (decided 2026-10-10, for all three applications). */
  readonly spdx: string;
  /** What a person reads — "Apache License 2.0". */
  readonly name: string;
  /** "Copyright © 2026 Amalgative LLC" — the line About shows. */
  readonly copyright: string;
}

/** A compiled-in document: the beta agreement, or an open product's licence. */
export type Eula = AgreementEula | OpenLicence;

/** Is this product open-source — no agreement, no acceptance, no expiry? */
export const isOpenLicence = (e: Eula): e is OpenLicence => e.kind === "open";

/**
 * What the build knows about itself. Mirrors the generated `src/version.ts` so
 * the core can be tested without one.
 */
export interface BuildInfo {
  readonly product: string;
  readonly display: string;
  readonly full: string;
  readonly canonical: string;
  readonly channel: Channel;
  readonly releasedOnMs: number;
  /** The same date as `YYYY-MM-DD`, for display without re-deriving it. */
  readonly releasedOn: string;
  /**
   * The date this binary was BUILT, `YYYY-MM-DD`.
   *
   * ⚠⚠ **Because `releasedOn` is a PLACEHOLDER until a release actually cuts.**
   * Draft shipped four weeks of builds whose About box dated them to a day they
   * did not exist, under a heading that said "Released" — and the same
   * placeholder starts the beta expiry clock, so a tester was told 120 days and
   * got 93. A build date is always true about the thing in front of you.
   */
  readonly builtOn?: string;
  /**
   * Whether `releasedOn` describes a real release rather than a placeholder.
   *
   * ⚠ Read from the CHANGELOG's release heading rather than a git tag: a CI
   * clone is SHALLOW and a tag lookup answers "unreleased" for every released
   * build built in CI — wrong in the direction nobody would notice.
   */
  readonly isReleased?: boolean;
  /** null when the build never expires (release channel). */
  readonly expiresAtMs: number | null;
  readonly platform: string;
}

/**
 * Proof that a person agreed to a specific text at a specific moment.
 *
 * ⚠ `sha256` is the load-bearing field. "You agreed" is only meaningful as "you
 * agreed to THIS text", and it is what makes re-consent automatic when the
 * agreement changes (`spec.md` D7).
 */
export interface AcceptanceRecord {
  readonly eulaId: string;
  readonly eulaVersion: string;
  readonly sha256: string;
  readonly acceptedAtMs: number;
  /** Optional — the gate prompts but never requires. `spec.md` §0.2. */
  readonly acceptedByName: string | null;
  readonly acceptedByEmail: string | null;
  /** Which build was in front of them when they agreed. */
  readonly appVersion: string;
  readonly platform: string;
}

/**
 * `license.json`, in the app's config directory.
 *
 * ⚠ NOT in `settings.json`: that file is written as a diff against shipped
 * defaults and re-read on focus, so an acceptance record there would be stripped
 * by the diff and wiped by a reset-to-defaults (`spec.md` D3).
 */
export interface PersistedState {
  readonly schema: 1;
  readonly acceptance?: AcceptanceRecord;
  /**
   * When the expiry warning was last shown, epoch ms.
   *
   * ⚠ **Persisted, not component state.** `shouldWarnToday` promises once per
   * DAY; held in React it would be once per *mount*, so somebody who opens the
   * app eleven times in an afternoon gets warned eleven times — and a warning
   * that appears every launch is one that stops being read before the day it
   * matters.
   */
  readonly lastWarnedMs?: number;
  /**
   * ⚠ Unused in beta and deliberately reserved. A storage format that GAINS a
   * top-level key later is a migration; one that has an unused key is not.
   */
  readonly license?: { readonly key: string; readonly email?: string; readonly addedAtMs: number };
}

export const EMPTY_STATE: PersistedState = { schema: 1 };

/**
 * What the first run must show, in order. Empty means the app starts normally —
 * which is the case that runs on every launch of an accepted install forever, so
 * it must cost nothing (`spec.md` §4.4).
 */
export type Step = "expired" | "eula" | "expiry-warning";

/**
 * What a check for a newer build came back with (`updates.md` §6).
 *
 * ⚠ **The app performs the check; this module only renders the answer.** Only
 * Draft has an updater today, the three apps reach it differently, and the
 * licence module must not import one app's plugin — so the outcome crosses the
 * `LicenseHost` seam as data.
 *
 * ⚠ `unavailable` is the ordinary case, not the exceptional one: in beta the
 * feed may not exist yet, the machine may be offline, and the programme will
 * eventually end. §6 is explicit that a failed check must never be a dead end.
 */
export type UpdateOutcome =
  | { readonly kind: "installing" }
  | { readonly kind: "up-to-date" }
  | { readonly kind: "unavailable"; readonly reason?: string };
