/**
 * Settings ▸ Connections ▸ Server: Email 6-digit OTP / Magic-Link and OIDC/SSO
 * account sign-in for Amalgative Server.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { redlineHost } from "../../licensing/redlineHost";
import {
  hasTauri,
  serverAuthBeginLoopback,
  serverAuthCancelLoopback,
  serverAuthWaitLoopback,
} from "../../ipc/commands";
import { serverBase } from "../../ipc/huddleClient";
import {
  buildServerLoginUrl,
  davUrlsForServer,
  describeCloudCapabilities,
  disabledServerServices,
  isServerServiceEnabled,
  startEmailAuth,
  startOidcAuth,
  type ServerOwnSession,
} from "../../ipc/serverAuthClient";
import {
  checkServerAuthConfig,
  listOwnServerSessions,
  setPendingOidcServer,
  setServerSessionToken,
  signOutOtherServerDevices,
  signOutServerAuth,
  useServerAuthStore,
  verifyEmailSignIn,
} from "../../state/serverAuthStore";
import { useSettingsStore } from "../../state/settingsStore";
import { LanServerScanner } from "../huddles/collabSetupHelpers";

export function ServerAccountSection() {
  const collab = useSettingsStore((s) => s.settings.collab);
  const pkiRelayUrl = useSettingsStore((s) => s.settings.pkiRelayUrl);
  const updateSettings = useSettingsStore((s) => s.update);
  const infos = useServerAuthStore((s) => s.infos);
  const configs = useServerAuthStore((s) => s.configs);
  const sessions = useServerAuthStore((s) => s.sessions);
  const pendingCallbackToken = useServerAuthStore((s) => s.pendingCallbackToken);

  const knownServers = useMemo(
    () =>
      [
        ...new Set(
          [
            ...collab.huddles.map((h) => h.server),
            ...collab.planrooms.map((p) => p.server),
            ...collab.rooms.map((r) => r.url.replace(/^ws/i, "http")),
            ...(collab.pairedServers ?? []),
            ...Object.keys(sessions),
          ].filter(Boolean),
        ),
      ],
    [collab.huddles, collab.planrooms, collab.rooms, collab.pairedServers, sessions],
  );

  const [server, setServer] = useState(knownServers[0] ?? "");
  const [email, setEmail] = useState("");
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [manualToken, setManualToken] = useState("");
  const [ownSessions, setOwnSessions] = useState<ServerOwnSession[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [loopbackWaiting, setLoopbackWaiting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const waitingRef = useRef(false);

  useEffect(() => {
    waitingRef.current = loopbackWaiting;
  }, [loopbackWaiting]);

  useEffect(() => {
    return () => {
      if (waitingRef.current && hasTauri()) {
        void serverAuthCancelLoopback().catch(() => {});
      }
    };
  }, []);

  const normalized = server.trim() ? serverBase(server) : "";
  const info = normalized ? infos[normalized] : undefined;
  const cfg = normalized ? configs[normalized] : undefined;
  const activeSession = normalized ? sessions[normalized] : undefined;
  const serverRelayTarget = normalized ? `${normalized}/pki` : "";
  const usingServerRelay =
    !!serverRelayTarget && pkiRelayUrl.trim().replace(/\/+$/, "") === serverRelayTarget;

  const inspectServer = async () => {
    if (!normalized) return;
    setBusy(true);
    setStatusMsg(null);
    const r = await checkServerAuthConfig(normalized).catch((e: unknown) => ({
      ok: false as const,
      status: 0,
      reason: "network",
      message: `Could not reach ${normalized}: ${e instanceof Error ? e.message : String(e)}`,
    }));
    setBusy(false);
    if (!r.ok) {
      setStatusMsg(r.message);
      return;
    }
    if (r.value.mode === "off") {
      setStatusMsg("Server authentication is off (join-code mode).");
    }
  };

  const sendOtp = async () => {
    if (!normalized || !email.trim()) return;
    setBusy(true);
    setStatusMsg(null);
    const r = await startEmailAuth(normalized, email.trim()).catch((e: unknown) => ({
      ok: false as const,
      status: 0,
      reason: "network",
      message: e instanceof Error ? e.message : String(e),
    }));
    setBusy(false);
    if (!r.ok) {
      setStatusMsg(r.message);
      return;
    }
    setChallengeId(r.value.challengeId);
    setStatusMsg(`Sent a 6-digit code to ${email.trim()}.`);
  };

  const verifyOtp = async () => {
    if (!normalized || !challengeId || !email.trim() || !otpCode.trim()) return;
    setBusy(true);
    setStatusMsg(null);
    const r = await verifyEmailSignIn(normalized, challengeId, email.trim(), otpCode.trim()).catch((e: unknown) => ({
      ok: false as const,
      status: 0,
      reason: "network",
      message: e instanceof Error ? e.message : String(e),
    }));
    setBusy(false);
    if (!r.ok) {
      setStatusMsg(r.message);
      return;
    }
    setChallengeId(null);
    setOtpCode("");
    setStatusMsg(`Signed in as ${r.value.session.identity}.`);
  };

  const launchSso = async () => {
    if (!normalized) return;
    setBusy(true);
    setStatusMsg(null);
    const webRedirect =
      !hasTauri() && typeof window !== "undefined" && /^https?:$/i.test(window.location.protocol)
        ? `${window.location.origin}${window.location.pathname}`
        : undefined;
    const r = await startOidcAuth(normalized, webRedirect).catch((e: unknown) => ({
      ok: false as const,
      status: 0,
      reason: "network",
      message: e instanceof Error ? e.message : String(e),
    }));
    setBusy(false);
    if (!r.ok) {
      setStatusMsg(r.message);
      return;
    }
    setPendingOidcServer(normalized);
    if (webRedirect && typeof window !== "undefined") {
      window.location.assign(r.value.authorizeUrl);
    } else {
      await redlineHost.openExternal(r.value.authorizeUrl);
      setStatusMsg("Complete SSO in your browser, then paste the ams_ session token below if not redirected back.");
    }
  };

  const cancelBrowserLoopback = async () => {
    if (!hasTauri()) return;
    await serverAuthCancelLoopback().catch(() => {});
    setLoopbackWaiting(false);
    setBusy(false);
    setStatusMsg("Browser sign-in cancelled. You can retry or paste a token below.");
  };

  const launchBrowserLogin = async () => {
    if (!normalized) return;
    setStatusMsg(null);
    if (hasTauri()) {
      setBusy(true);
      setLoopbackWaiting(true);
      try {
        const { redirectUri } = await serverAuthBeginLoopback();
        const url = buildServerLoginUrl(normalized, redirectUri);
        await redlineHost.openExternal(url);
        setStatusMsg("Waiting for browser sign-in… Complete sign-in in your browser, or click Cancel.");
        const token = await serverAuthWaitLoopback(300);
        setLoopbackWaiting(false);
        setBusy(false);
        await applyToken(token);
      } catch (e) {
        setLoopbackWaiting(false);
        setBusy(false);
        const msg = e instanceof Error ? e.message : String(e);
        setStatusMsg(`${msg} You can still paste an ams_ session token below.`);
      }
      return;
    }
    const loopbackRedirect =
      typeof window !== "undefined" &&
      window.location.protocol === "http:" &&
      (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
        ? `${window.location.origin}${window.location.pathname}`
        : undefined;
    const url = buildServerLoginUrl(normalized, loopbackRedirect);
    if (loopbackRedirect && typeof window !== "undefined") {
      setPendingOidcServer(normalized);
      window.location.assign(url);
      return;
    }
    if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
    setStatusMsg("Complete sign-in in your browser, then paste the ams_ session token below.");
  };

  const loadDevices = async () => {
    if (!normalized) return;
    setBusy(true);
    setStatusMsg(null);
    const r = await listOwnServerSessions(normalized).catch((e: unknown) => ({
      ok: false as const,
      status: 0,
      reason: "network",
      message: e instanceof Error ? e.message : String(e),
    }));
    setBusy(false);
    if (!r.ok) {
      setStatusMsg(r.message);
      return;
    }
    setOwnSessions(r.value);
  };

  const signOutOthers = async () => {
    if (!normalized) return;
    setBusy(true);
    setStatusMsg(null);
    const r = await signOutOtherServerDevices(normalized).catch((e: unknown) => ({
      ok: false as const,
      status: 0,
      reason: "network",
      message: e instanceof Error ? e.message : String(e),
    }));
    setBusy(false);
    if (!r.ok) {
      setStatusMsg(r.message);
      return;
    }
    setStatusMsg(`Signed out ${r.value.revoked} other device${r.value.revoked === 1 ? "" : "s"}.`);
    const refreshed = await listOwnServerSessions(normalized).catch(() => null);
    if (refreshed?.ok) setOwnSessions(refreshed.value);
  };

  const applyToken = async (tok: string) => {
    if (!normalized || !tok.trim()) return;
    setBusy(true);
    setStatusMsg(null);
    const r = await setServerSessionToken(normalized, tok.trim()).catch((e: unknown) => ({
      ok: false as const,
      status: 0,
      reason: "network",
      message: e instanceof Error ? e.message : String(e),
    }));
    setBusy(false);
    if (!r.ok) {
      setStatusMsg(r.message);
      return;
    }
    setManualToken("");
    setStatusMsg(`Signed in as ${r.value.session.identity}.`);
  };

  return (
    <div data-testid="server-account-section" style={{ marginTop: 12 }}>
      <h4>Server Account (Email OTP / SSO)</h4>
      <p className="hint">
        Server capabilities, Web PKI CORS relay, and optional verified identity for Amalgative Server.
      </p>
      <div className="frow">
        <span style={{ whiteSpace: "nowrap" }}>Server</span>
      </div>
      <div className="pnl-toolbar">
        <input
          type="url"
          className="pnl-search-input"
          list="amed-known-collab-servers"
          placeholder="https://collab.firm.example"
          data-testid="server-auth-url"
          value={server}
          onChange={(e) => {
            setServer(e.target.value);
            setOwnSessions(null);
          }}
        />
        <button
          type="button"
          className="tool"
          data-testid="server-auth-check"
          disabled={busy || !normalized}
          onClick={() => void inspectServer()}
        >
          Check
        </button>
      </div>
      <LanServerScanner
        knownUrls={knownServers}
        compact
        onPick={(url) => {
          setServer(url);
          setOwnSessions(null);
          void checkServerAuthConfig(serverBase(url)).catch(() => {});
        }}
      />
      <datalist id="amed-known-collab-servers">
        {knownServers.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>

      {info && (
        <div className="pnl-note" data-testid="server-v0212-capabilities">
          <span>
            Connected
            {info.signRequests?.enabled && isServerServiceEnabled(info, "redline") ? " · Sign Requests" : ""}
            {info.resumableUploads?.enabled
              ? ` · Resumable Uploads (${Math.round((info.resumableUploads.maxChunkBytes ?? 4 * 1024 * 1024) / (1024 * 1024))} MB chunks)`
              : ""}
            {info.mdns?.enabled ? " · LAN mDNS" : ""}
            {info.mailIntegration?.enabled && isServerServiceEnabled(info, "mailDav") ? " · Mail Integration" : ""}
          </span>
          {disabledServerServices(info).length > 0 && (
            <span className="hint" data-testid="server-disabled-services" style={{ marginLeft: 8 }}>
              Disabled: {disabledServerServices(info).join(", ")}
            </span>
          )}
          {info.connectUri && (
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="server-copy-connect-uri"
              style={{ marginLeft: 8 }}
              onClick={() => {
                void navigator.clipboard?.writeText(info.connectUri!);
                setStatusMsg("Copied pairing URI.");
              }}
            >
              Copy Connect URI
            </button>
          )}
          {info.mailIntegration?.enabled && isServerServiceEnabled(info, "mailDav") && normalized && (() => {
            const dav = davUrlsForServer(normalized, info);
            return (
              <>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="server-copy-caldav"
                  style={{ marginLeft: 6 }}
                  onClick={() => {
                    void navigator.clipboard?.writeText(dav.caldavUrl);
                    setStatusMsg("Copied CalDAV URL.");
                  }}
                >
                  Copy CalDAV
                </button>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="server-copy-carddav"
                  style={{ marginLeft: 6 }}
                  onClick={() => {
                    void navigator.clipboard?.writeText(dav.carddavUrl);
                    setStatusMsg("Copied CardDAV URL.");
                  }}
                >
                  Copy CardDAV
                </button>
              </>
            );
          })()}
        </div>
      )}

      {pendingCallbackToken && normalized ? (
        <div className="pnl-note" data-testid="server-auth-pending-token">
          <span>An SSO sign-in token was returned in the URL fragment. </span>
          <button type="button" className="tool" disabled={busy} onClick={() => void applyToken(pendingCallbackToken)}>
            Activate for {normalized}
          </button>
        </div>
      ) : null}

      {activeSession ? (
        <>
          <div className="frow" data-testid="server-auth-signedin">
            <span>Signed in</span>
            <span className="hint">
              {activeSession.session.identity} ({activeSession.session.provider.toUpperCase()}) · expires{" "}
              {new Date(activeSession.session.expiresAt).toLocaleDateString()}
            </span>
            <button
              type="button"
              className="tool"
              data-testid="server-auth-sessions-btn"
              disabled={busy}
              onClick={() => void loadDevices()}
            >
              Devices
            </button>
            <button
              type="button"
              className="tool"
              data-testid="server-auth-logout-others"
              disabled={busy}
              onClick={() => void signOutOthers()}
            >
              Sign out other devices
            </button>
            <button
              type="button"
              className="tool"
              data-testid="server-auth-signout"
              disabled={busy}
              onClick={() => {
                void signOutServerAuth(normalized).then(() => {
                  setOwnSessions(null);
                  setStatusMsg("Signed out.");
                });
              }}
            >
              Sign out
            </button>
          </div>
          {ownSessions ? (
            <div className="hint" data-testid="server-auth-sessions-list">
              {ownSessions.length === 0
                ? "No active sessions reported."
                : ownSessions.map((s) => (
                    <div key={s.id}>
                      {s.current ? "This device" : "Other device"} · {s.provider.toUpperCase()} · last seen{" "}
                      {new Date(s.lastSeen).toLocaleString()}
                    </div>
                  ))}
            </div>
          ) : null}
        </>
      ) : null}

      {info ? (
        <>
          <div className="hint" data-testid="server-info-summary">
            {info.name ?? "Amalgative Server"} · Web PKI CORS Relay:{" "}
            {info.pkiRelay?.enabled ? "enabled" : "disabled"}
          </div>
          {describeCloudCapabilities(info).length > 0 ? (
            <div className="hint" data-testid="server-cloud-capabilities">
              Cloud extensions: {describeCloudCapabilities(info).join(" · ")}
            </div>
          ) : null}
          {info.pkiRelay?.enabled ? (
            <div className="frow" data-testid="server-pki-relay-row">
              <span>Web PKI Relay</span>
              <span className="hint">{serverRelayTarget}</span>
              <button
                type="button"
                className="tool"
                data-testid="server-pki-relay-use"
                disabled={usingServerRelay}
                onClick={() => updateSettings((st) => ({ ...st, pkiRelayUrl: serverRelayTarget }))}
              >
                {usingServerRelay ? "Using relay" : "Use as Web PKI Relay"}
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {cfg && cfg.mode !== "off" ? (
        <>
          <div className="hint" data-testid="server-auth-mode">
            Auth mode: {cfg.mode}
            {cfg.allowedDomains.length ? ` · domains: ${cfg.allowedDomains.join(", ")}` : ""}
          </div>

          {cfg.emailEnabled && !activeSession ? (
            <>
              <div className="frow">
                <span>Email OTP</span>
                <input
                  type="email"
                  placeholder="name@firm.example"
                  data-testid="server-auth-email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <button
                  type="button"
                  className="tool"
                  data-testid="server-auth-send-otp"
                  disabled={busy || !email.trim()}
                  onClick={() => void sendOtp()}
                >
                  Send code
                </button>
              </div>
              {challengeId ? (
                <div className="frow">
                  <span>6-digit code</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="123456"
                    data-testid="server-auth-code"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn"
                    data-testid="server-auth-verify-otp"
                    disabled={busy || !otpCode.trim()}
                    onClick={() => void verifyOtp()}
                  >
                    Verify
                  </button>
                </div>
              ) : null}
            </>
          ) : null}

          {cfg.oidcEnabled && !activeSession ? (
            <div className="frow">
              <span>Single Sign-On</span>
              <button
                type="button"
                className="btn"
                data-testid="server-auth-oidc"
                disabled={busy}
                onClick={() => void launchSso()}
              >
                Sign in with SSO…
              </button>
            </div>
          ) : null}

          {!activeSession ? (
            <>
              <div className="frow">
                <span>Browser sign-in</span>
                <button
                  type="button"
                  className="tool"
                  data-testid="server-auth-browser-login"
                  disabled={busy}
                  onClick={() => void launchBrowserLogin()}
                >
                  {loopbackWaiting ? "Waiting for browser…" : "Sign in in Browser…"}
                </button>
                {loopbackWaiting ? (
                  <button
                    type="button"
                    className="tool"
                    data-testid="server-auth-browser-cancel"
                    onClick={() => void cancelBrowserLoopback()}
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
              <div className="frow">
                <span>Session token</span>
                <input
                  type="password"
                  placeholder="ams_…"
                  data-testid="server-auth-token-input"
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                />
                <button
                  type="button"
                  className="tool"
                  data-testid="server-auth-token-save"
                  disabled={busy || !manualToken.trim().startsWith("ams_")}
                  onClick={() => void applyToken(manualToken)}
                >
                  Use token
                </button>
              </div>
            </>
          ) : null}
        </>
      ) : null}

      {statusMsg ? (
        <p className="hint" data-testid="server-auth-status">
          {statusMsg}
        </p>
      ) : null}
    </div>
  );
}
