// ⚠ VENDORED from amalgative-support/updater/src/ui/UpdatesSettingsView.tsx - DO NOT EDIT HERE.
// Fix it there and re-run: node updater/tools/sync.mjs "<this app>"
// Drift is caught by: node updater/tools/sync.mjs "<this app>" --check
import type { ReactNode } from "react";
import { DD, DT, FACTS } from "./facts";
import { explicitResult, type UpdateState, type UpdaterText } from "../core/policy";
import type { InstallSource } from "../core/host";

/**
 * Settings ▸ Updates — the read-out half of `updates.md` §5.1: *"Last checked,
 * current version, and a link to the release notes."*
 *
 * ⚠ **The two CONTROLS §5.1 asks for are deliberately not here.** The
 * automatic-check switch is an ordinary settings row and "Check for Updates…"
 * is an action pointing at the same registry command the Help menu points at.
 * Both go through machinery the host's settings panel already has, which keeps
 * this surface a VIEW rather than a second way to change the same two things
 * (§0.1's rule against dual forms). An app taking this module wires those two
 * itself; nothing here needs to know how.
 *
 * ⚠⚠ **No English, no app imports** — `ui/common`'s rule. `explicitResult` is
 * called HERE rather than by the host, because deciding what the status
 * sentence says is `core/policy.ts`'s job and a host that assembled it would be
 * a second copy of that decision.
 */
export interface UpdatesSettingsText {
  readonly installed: string;
  readonly lastChecked: string;
  /**
   * ⚠ **"Not yet" is the honest answer and it is not a fault.** The store starts
   * at `lastCheckedMs: null` every launch because §5 checks at app start
   * regardless, so a user opening Settings in the first seconds of a session
   * sees this, and it is true.
   */
  readonly notYetThisSession: string;
  readonly status: string;
  readonly updateChannel: string;
  readonly channelBeta: string;
  readonly channelNote: string;
  readonly releaseNotes: string;
  readonly cannotUpdate: string;
}

export interface UpdatesSettingsProps {
  readonly text: UpdatesSettingsText;
  /** ⚠ The POLICY's words, not this surface's — `explicitResult` takes them. */
  readonly policyText: UpdaterText;
  readonly state: UpdateState;
  readonly source: InstallSource;
  readonly installedVersion: string;
  /**
   * §5.1 asks for the channel to be *"visible only in a beta build"*.
   *
   * ⚠⚠ **This is NOT the Beta/Release selector §5.1 also asks for, and the
   * absence is deliberate rather than unfinished.** The feed URL is baked in at
   * BUILD time and `@tauri-apps/plugin-updater`'s `CheckOptions` has no endpoint
   * field, so nothing the running app can do changes which feed it asks. A
   * dropdown here would be a control that moves and changes nothing — worse than
   * its absence, because the user would believe they had opted out.
   */
  readonly isBetaChannel: boolean;
  /**
   * ⚠ Said out loud when false. `isSupported()` is false in a browser build, and
   * a settings page showing "not yet this session" forever with no explanation
   * reads as a broken updater rather than as a browser build.
   */
  readonly isSupported: boolean;
  /** ⚠ Passed in, never written here — the host owns every URL it knows. */
  readonly downloadUrl: string;
  /** ⚠ The host's locale formatting; this module has no date policy. */
  readonly formatDateTime: (ms: number) => string;
}

export function UpdatesSettingsView(props: UpdatesSettingsProps): ReactNode {
  const {
    text,
    policyText,
    state,
    source,
    installedVersion,
    isBetaChannel,
    isSupported,
    downloadUrl,
    formatDateTime,
  } = props;

  return (
    <div>
      <dl style={FACTS}>
        <dt style={DT}>{text.installed}</dt>
        <dd style={DD}>{installedVersion}</dd>
        <dt style={DT}>{text.lastChecked}</dt>
        <dd style={DD}>
          {state.lastCheckedMs === null
            ? text.notYetThisSession
            : formatDateTime(state.lastCheckedMs)}
        </dd>
        <dt style={DT}>{text.status}</dt>
        <dd style={DD}>{explicitResult(state, installedVersion, policyText, source)}</dd>
        {isBetaChannel && (
          <>
            <dt style={DT}>{text.updateChannel}</dt>
            <dd style={DD}>
              {text.channelBeta}
              <span className="hint"> {text.channelNote}</span>
            </dd>
          </>
        )}
        <dt style={DT}>{text.releaseNotes}</dt>
        <dd style={DD}>
          <a href={downloadUrl} target="_blank" rel="noreferrer">
            {downloadUrl}
          </a>
        </dd>
      </dl>
      {!isSupported && <p className="hint">{text.cannotUpdate}</p>}
    </div>
  );
}
