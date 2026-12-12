// ⚠ VENDORED from amalgative-support/licence/src/core/acceptance.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import { DEFAULT_LICENSE_TEXT, formatDate, type LicenseText } from "./text.ts";
import type { AcceptanceRecord, BuildInfo, Eula, PersistedState } from "./types.ts";

/** What the gate collected. Both fields are optional by design (`spec.md` §0.2). */
export interface AcceptanceInput {
  readonly name?: string | null;
  readonly email?: string | null;
}

/** Trim, and treat blank as absent so `""` never reaches the record. */
function clean(v: string | null | undefined): string | null {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
}

/**
 * Build the record for an agreement the user has just accepted.
 *
 * ⚠ The sha256 comes from the EULA that was actually SHOWN, not from a version
 * string. If the two ever disagree, the hash is right and the version is
 * decoration.
 */
export function makeAcceptance(
  eula: Eula,
  build: BuildInfo,
  input: AcceptanceInput,
  nowMs: number,
): AcceptanceRecord {
  return {
    eulaId: eula.id,
    eulaVersion: eula.version,
    sha256: eula.sha256,
    acceptedAtMs: nowMs,
    acceptedByName: clean(input.name),
    acceptedByEmail: clean(input.email),
    appVersion: build.canonical,
    platform: build.platform,
  };
}

/** The state to persist after acceptance, preserving everything else. */
export function withAcceptance(state: PersistedState, acceptance: AcceptanceRecord): PersistedState {
  return { ...state, schema: 1, acceptance };
}

/**
 * A one-line human summary for Help ▸ EULA and Settings ▸ Licence.
 *
 * ⚠ This footer is the POINT of the Help menu entry: the question someone opens
 * it to answer is usually "what did I agree to, and when" (`spec.md` §6.2).
 */
export function acceptanceSummary(
  a: AcceptanceRecord | undefined,
  /**
   * ⚠ Was a bare `locale = "en-GB"` that every caller let default — so the one
   * locale nobody chose formatted every date in three applications. It arrives
   * inside `LicenseText` now, beside the words it appears among.
   */
  text: LicenseText = DEFAULT_LICENSE_TEXT,
): string {
  if (!a) return text.notYetAccepted;
  const when = formatDate(a.acceptedAtMs, text);
  const who = a.acceptedByName ?? a.acceptedByEmail;
  return who ? text.acceptedBy(when, who, a.eulaVersion) : text.acceptedOn(when, a.eulaVersion);
}
