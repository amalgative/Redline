import { useEffect, useState } from "react";
import { redlineHost } from "../../licensing/redlineHost";
import { useSettingsStore } from "../../state/settingsStore";
import {
  hasTauri,
  docusignBeginConnect,
  docusignCompleteConnect,
  docusignDisconnect,
  docusignRestore,
  docusignSession,
  type DocusignSession,
} from "../../ipc/commands";

/**
 * DocuSign — connect an account, and see which one — `spec_hard.md` §H6b.
 *
 * ## ⚠⚠ THE INTEGRATION KEY IS PUBLIC BY DESIGN, AND THIS FIELD SAYS SO
 *
 * In a PKCE flow the client ID ships in every desktop binary and anyone can read
 * it out; PKCE is what replaces the secret a desktop app cannot keep. A user who
 * thinks they are pasting a password will store it like one and be reluctant to
 * change it, so the sentence is part of the control.
 *
 * ## ⚠⚠⚠ WHAT THIS PANEL MUST SAY OUT LOUD
 *
 * - **Demo sends nothing to real people; production emails clients.** One
 *   checkbox, and both report success.
 * - **OS keychain storage (§H6b.2).** Refresh tokens are stored in the OS
 *   credential store (never `settings.json`); `remembered` reports whether
 *   saving succeeded so the UI tells the user if the connection is session-only.
 */
export function DocusignSettings() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const [session, setSession] = useState<DocusignSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const desktop = hasTauri();
  const desktopReason = desktop ? undefined : "DocuSign accounts require the Amalgative Redline desktop app.";

  useEffect(() => {
    // ⚠ Failure is SILENT here and only here: in a browser build there is no
    // Tauri, and an error banner on a settings page the user merely opened
    // would report a missing capability as a fault.
    docusignSession().then(setSession).catch(() => setSession(null));
  }, []);

  /**
   * Bring back a connection saved in the OS keychain.
   *
   * ⚠⚠ **A BUTTON, NOT AN EFFECT.** Doing it when the panel opens would reach
   * DocuSign the moment a user looked at their settings — telling them when this
   * person sits down, which is exactly the privacy fact that makes revocation
   * checking a button rather than a side effect of opening a file.
   */
  const restore = async () => {
    setBusy(true);
    setNote(null);
    try {
      const s = await docusignRestore(settings.docusignIntegrationKey, settings.docusignProduction);
      setSession(s);
      setNote(
        s.connected
          ? `Reconnected to the saved ${s.environment} account.`
          : "There is no saved DocuSign connection for this environment.",
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    setBusy(true);
    setNote(null);
    try {
      const start = await docusignBeginConnect(
        settings.docusignIntegrationKey,
        settings.docusignProduction,
      );
      /* ⚠⚠ The SYSTEM browser. The user is typing a password for a signing
         service and belongs where the address bar and their password manager
         are; a consent screen inside our chrome is indistinguishable from one
         we drew. */
      await redlineHost.openExternal(start.url);
      setNote("Waiting for DocuSign in your browser…");
      const done = await docusignCompleteConnect();
      setSession(await docusignSession());
      setNote(
        done.remembered === false
          ? `Connected to ${done.accountName} (${done.environment}) — session only (OS keychain unavailable).`
          : `Connected to ${done.accountName} (${done.environment}) — saved in OS keychain.`,
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h4 style={{ margin: "16px 0 4px" }}>DocuSign</h4>
      <label className="frow">
        <span>Integration key</span>
        <input
          type="text"
          value={settings.docusignIntegrationKey}
          placeholder="from your DocuSign developer account"
          onChange={(e) => update((st) => ({ ...st, docusignIntegrationKey: e.target.value }))}
        />
      </label>
      <p className="hint" style={{ paddingTop: 4, paddingBottom: 8 }}>
        Public client ID (not a secret); create one in a DocuSign developer account.
      </p>
      <div className="frow">
        <span>Redirect URI</span>
        <div style={{ display: "flex", gap: 6, flex: 1, minWidth: 0 }}>
          <input
            type="text"
            readOnly
            aria-label="DocuSign OAuth Redirect URI"
            value="http://127.0.0.1:53682/callback"
          />
          <button
            type="button"
            className="tool"
            onClick={() => {
              void navigator.clipboard?.writeText("http://127.0.0.1:53682/callback");
              setNote("Copied http://127.0.0.1:53682/callback to clipboard.");
            }}
          >
            Copy
          </button>
        </div>
      </div>
      <ol className="hint" style={{ margin: "4px 0 8px", paddingLeft: 18 }}>
        <li>Create a DocuSign App / Integration Key configured for Authorization Code Grant (PKCE, no client secret required).</li>
        <li>Add the Redirect URI above to your DocuSign app settings.</li>
        <li>Paste the Integration Key above and click Connect….</li>
      </ol>
      {/* ⚠⚠⚠ ONE CHECKBOX BETWEEN A TEST AND AN EMAIL TO A CLIENT, and both
          report success. Demo is the default and the sentence says why. */}
      <label className="frow">
        <span>Send from the production account</span>
        <input
          type="checkbox"
          checked={settings.docusignProduction}
          onChange={(e) => update((st) => ({ ...st, docusignProduction: e.target.checked }))}
        />
      </label>
      <p className="hint" style={{ paddingTop: 4, paddingBottom: 8 }}>
        Off uses DocuSign’s demo sandbox (no emails sent). On sends live envelopes to real recipients and cannot be recalled.
      </p>
      <div className="btn-row">
        <button
          type="button"
          className="tool"
          disabled={!desktop || busy || !settings.docusignIntegrationKey.trim()}
          title={
            desktopReason ??
            (settings.docusignIntegrationKey.trim()
              ? "Sign in to DocuSign in your browser"
              : "Enter an integration key first")
          }
          onClick={() => void connect()}
        >
          {session?.connected ? "Reconnect" : "Connect…"}
        </button>
        {/* ⚠ `id.untrust` taught this: a control that can only connect is not a
            control, and signing out on a shared machine is the case it is for. */}
        {/* ⚠ Enabled even when nothing is connected in THIS process: the point
            is to bring back a connection saved in the keychain from a previous
            run, which is precisely the case where `session.connected` is false. */}
        <button
          type="button"
          className="tool"
          disabled={!desktop || busy || !settings.docusignIntegrationKey.trim()}
          title={desktopReason ?? "Bring back a connection saved on this computer, without signing in again"}
          onClick={() => void restore()}
        >
          Use saved connection
        </button>
        <button
          type="button"
          className="tool"
          disabled={!desktop || busy || !session?.connected}
          title={desktopReason ?? "Forget this connection, and remove the saved credential from this computer"}
          onClick={() => void docusignDisconnect().then(setSession)}
        >
          Disconnect
        </button>
      </div>
      <p className="hint" style={{ paddingTop: 6 }}>
        {session?.connected
          ? `Connected — account ${session.accountId} (${session.environment}).`
          : "No DocuSign account connected."}{" "}
        Credentials stay in your OS keychain (never exported with settings); Disconnect removes them.
      </p>
      {note && (
        <p className="hint" style={{ paddingTop: 6 }}>
          {note}
        </p>
      )}
    </>
  );
}
