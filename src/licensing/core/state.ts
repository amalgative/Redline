// ⚠ VENDORED from amalgative-support/licence/src/core/state.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import { EMPTY_STATE, type AcceptanceRecord, type PersistedState } from "./types.ts";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/**
 * Read an acceptance record defensively.
 *
 * ⚠ Every field is validated rather than cast. `license.json` is a plain file a
 * support conversation will ask someone to open, so a hand-edit is not an exotic
 * case — and a half-parsed record that kept a sha256 but lost its date would
 * make the gate behave in a way nobody could reproduce.
 */
function parseAcceptance(v: unknown): AcceptanceRecord | undefined {
  if (!isRecord(v)) return undefined;
  const eulaId = str(v.eulaId);
  const sha256 = str(v.sha256);
  const acceptedAtMs = typeof v.acceptedAtMs === "number" && Number.isFinite(v.acceptedAtMs) ? v.acceptedAtMs : null;
  // These three are what make the record mean anything. Without all of them it
  // is not a weaker record, it is not a record.
  if (!eulaId || !sha256 || acceptedAtMs === null) return undefined;
  return {
    eulaId,
    sha256,
    acceptedAtMs,
    eulaVersion: str(v.eulaVersion) ?? "unknown",
    acceptedByName: str(v.acceptedByName),
    acceptedByEmail: str(v.acceptedByEmail),
    appVersion: str(v.appVersion) ?? "unknown",
    platform: str(v.platform) ?? "unknown",
  };
}

/**
 * Parse `license.json`. **Never throws.**
 *
 * ⚠ Corrupt, truncated or absent all resolve to the empty state, which makes the
 * gate ask for consent again. That is the safe direction to fail: the cost is one
 * extra dialog, where the opposite error would let a build run un-accepted.
 */
export function parseState(json: string | null): PersistedState {
  if (!json) return EMPTY_STATE;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return EMPTY_STATE;
  }
  if (!isRecord(raw)) return EMPTY_STATE;
  const acceptance = parseAcceptance(raw.acceptance);
  const lastWarnedMs = typeof raw.lastWarnedMs === "number" && Number.isFinite(raw.lastWarnedMs) ? raw.lastWarnedMs : undefined;
  const license = isRecord(raw.license) && str(raw.license.key)
    ? {
        key: raw.license.key as string,
        email: str(raw.license.email) ?? undefined,
        addedAtMs: typeof raw.license.addedAtMs === "number" ? raw.license.addedAtMs : 0,
      }
    : undefined;
  return {
    schema: 1,
    ...(acceptance ? { acceptance } : {}),
    ...(lastWarnedMs !== undefined ? { lastWarnedMs } : {}),
    ...(license ? { license } : {}),
  };
}

/**
 * Serialise for disk: pretty-printed, keys sorted.
 *
 * ⚠ Sorted and indented because this is a file a person will be asked to open
 * during a support conversation — the same reason the settings files are.
 */
export function serialiseState(state: PersistedState): string {
  return JSON.stringify(state, Object.keys(flatten(state)).sort(), 2) + "\n";
}

function flatten(o: unknown, out: Record<string, true> = {}): Record<string, true> {
  if (!isRecord(o)) return out;
  for (const [k, v] of Object.entries(o)) {
    out[k] = true;
    flatten(v, out);
  }
  return out;
}
