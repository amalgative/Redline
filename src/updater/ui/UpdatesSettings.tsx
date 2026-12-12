import { useState } from "react";
import { useUpdaterStore } from "../../state/updaterStore";
import { useSettingsStore } from "../../state/settingsStore";
import { explicitResult } from "../core/policy";
import { sourceOf } from "../core/host";
import { DEFAULT_UPDATER_TEXT, DEFAULT_UPDATES_SETTINGS_TEXT } from "../defaultText";
import { redlineHost } from "../../licensing/redlineHost";
import { bus } from "../../ipc/bus";
import { UpdatesSettingsView } from "./UpdatesSettingsView";

/**
 * Settings ▸ General ▸ Updates — Redline's binding for the vendored read-out, plus
 * the two controls the placeholder promised: the automatic-check switch and
 * "Check for updates now…".
 *
 * ⚠ It replaces a panel that said "coming soon" beside a disabled checkbox and a
 * disabled button (2026-09-14, the updater port).
 */
export function UpdatesSettings() {
  const state = useUpdaterStore();
  const autoCheck = useSettingsStore((s) => s.settings.updates.autoCheck);
  const [answer, setAnswer] = useState<string | null>(null);
  const supported = state.host.isSupported();

  const setAutoCheck = (on: boolean) =>
    useSettingsStore.getState().update((s) => ({ ...s, updates: { ...s.updates, autoCheck: on } }));

  const checkNow = async () => {
    setAnswer(null);
    await useUpdaterStore.getState().runCheck(Date.now(), autoCheck, true);
    const after = useUpdaterStore.getState();
    setAnswer(explicitResult(after, redlineHost.build.display, DEFAULT_UPDATER_TEXT, sourceOf(after.host)));
    if (after.stage === "available" || after.stage === "ready") bus.emit("updater:open", undefined);
  };

  return (
    <section data-updates-settings>
      <h4>Updates</h4>
      <UpdatesSettingsView
        text={DEFAULT_UPDATES_SETTINGS_TEXT}
        policyText={DEFAULT_UPDATER_TEXT}
        state={state}
        source={sourceOf(state.host)}
        installedVersion={redlineHost.build.display}
        isBetaChannel={redlineHost.build.channel === "beta"}
        isSupported={supported}
        downloadUrl={redlineHost.downloadUrl}
        formatDateTime={(ms) => new Date(ms).toLocaleString()}
      />
      <label className="frow">
        <span>Check for updates automatically</span>
        <input type="checkbox" checked={autoCheck} onChange={(e) => setAutoCheck(e.target.checked)} />
      </label>
      <p className="hint">
        At launch and every four hours. It asks dl.amalgative.com for this product's latest build, naming your platform (and, like any request, your IP address).
      </p>
      <button className="btn" disabled={!supported || state.stage === "checking"} onClick={() => void checkNow()}>
        Check for updates now…
      </button>
      {answer && (
        <p className="hint" role="status">
          {answer}
        </p>
      )}
    </section>
  );
}
