/**
 * Huddles ▸ Join a Huddle — `spec.md` §63.3.
 *
 * A server address and a code (and the password, and your name — the address you were
 * invited as, in invite mode). A refusal is shown in `joinRefusalMessage`'s words and is
 * ⚠ NEVER retried by the app: it is an answer, not an outage. A wrong code and a Huddle that
 * never existed read identically, because the server answers them identically.
 *
 * §A3.3: when the Huddle requires a proved address, the dialog offers "Email me a code",
 * then takes the six digits; the device token that earns is kept for later joins.
 */

import { useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { checkServerInfo, sessionForServer, tokenForServer, useServerAuthStore } from "../../state/serverAuthStore";
import { describeCloudCapabilities } from "../../ipc/serverAuthClient";
import { readSavedGuestName, saveGuestName } from "../../engine/interop/collabHandoff";
import { HuddleSession, joinHuddle, serverBase } from "../../ipc/huddleClient";
import type { JoinHuddleRequest } from "../../ipc/huddleProtocol";
import { enterHuddle, useHuddleStore } from "../huddleSession";
import { CLOUD_NOT_AVAILABLE, HUDDLE_CODE_WARNING, rememberHuddle } from "./huddlesModel";
import { LanServerScanner } from "./collabSetupHelpers";
import { useModalEscape } from "../useModalEscape";

export interface JoinPrefill {
  server?: string;
  code?: string;
  identity?: string;
  hostKey?: string;
  deviceToken?: string;
}

export function JoinHuddleDialog({ onClose, servers, prefill = {} }: { onClose: () => void; servers: readonly string[]; prefill?: JoinPrefill }) {
  const update = useSettingsStore((s) => s.update);
  const initialServer = prefill.server ?? servers[0] ?? "";
  const [server, setServer] = useState(initialServer);
  const [code, setCode] = useState(prefill.code ?? "");
  const [password, setPassword] = useState("");
  const [identity, setIdentity] = useState(
    () => prefill.identity || (initialServer ? sessionForServer(initialServer)?.identity || "" : "") || readSavedGuestName(),
  );
  const applyServer = (next: string) => {
    setServer(next);
    if (!identity.trim() && next.trim()) {
      const s = sessionForServer(next)?.identity;
      if (s) setIdentity(s);
    }
  };
  /* §A3.4 — the host key, typed: hosting from a second computer, or after the admin re-keyed
     the Huddle. Prefilled (and hidden) when My Huddles already holds it. */
  const [hostKey, setHostKey] = useState(prefill.hostKey ?? "");
  const [asHost, setAsHost] = useState(false);
  const [verifyCode, setVerifyCode] = useState("");
  const [needsCode, setNeedsCode] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose);
  const [message, setMessage] = useState<string | null>(null);
  const serverInfo = useServerAuthStore((s) => (server.trim() ? s.infos[serverBase(server)] : undefined));
  const cloudCaps = describeCloudCapabilities(serverInfo);

  const ready = server.trim() !== "" && code.trim() !== "" && identity.trim() !== "";

  const creds = (extra: Partial<JoinHuddleRequest> = {}): JoinHuddleRequest => ({
    code: code.trim(),
    identity: identity.trim(),
    ...(password ? { password } : {}),
    ...(hostKey.trim() ? { hostKey: hostKey.trim() } : {}),
    ...(prefill.deviceToken ? { verification: prefill.deviceToken } : {}),
    ...extra,
  });

  const attempt = async (extra: Partial<JoinHuddleRequest> = {}) => {
    if (!ready) return;
    setBusy(true);
    setMessage(null);
    const base = serverBase(server);
    void checkServerInfo(base).catch(() => undefined);
    const req = creds(extra);
    const authToken = tokenForServer(base) ?? undefined;
    const r = await joinHuddle(base, req, undefined, authToken).catch((e: unknown) => ({
      ok: false as const, status: 0, reason: "network", message: `Could not reach ${base}: ${e instanceof Error ? e.message : String(e)}`,
    }));
    setBusy(false);
    if (!r.ok) {
      /* ⚠ Shown, never retried. The person decides what to change. */
      setMessage(r.message);
      if (r.reason === "verification-required" || r.reason === "verification-failed") setNeedsCode(true);
      return;
    }
    if (r.value.kind === "codeSent") {
      setSent(true);
      setNeedsCode(true);
      setMessage(`A code was sent to ${identity.trim()}. Type it below.`);
      return;
    }
    const join = r.value.join;
    saveGuestName(identity.trim());
    update((st) => ({ ...st, collab: rememberHuddle(st.collab, {
      huddleId: join.huddleId, server: base, title: join.title, code: code.trim(), identity: identity.trim(),
      /* ⚠ A typed host key is kept only once the server has ACCEPTED it — a wrong one must
         not be saved and offered on every later join. */
      hostKey: join.role === "host" ? (hostKey.trim() || prefill.hostKey || "") : (prefill.hostKey ?? ""), deviceToken: join.deviceToken ?? prefill.deviceToken ?? "",
      role: join.role, state: join.state, round: join.round, lastJoinedAt: Date.now(),
      /* §63.5 — who else was there at this join; the live frame takes over from here. */
      ...(join.othersHere !== undefined ? { here: join.othersHere, hereAt: Date.now() } : {}),
      /* §63.5 — who hosts it, when the server says (1.2.0+); the live frame may add it later. */
      ...(join.host ? { host: join.host } : {}),
    }) }));
    /* The session renews its ticket with these — minus a spent one-time code. */
    const { verificationCode: _once, sendVerificationCode: _ask, ...renewable } = req;
    enterHuddle(new HuddleSession(base, renewable, join, undefined, authToken), identity.trim());
    /* ⚠ The server does not refuse a wrong host key — it joins you as whoever the code makes
       you. Say so, or a person believes they are hosting. */
    if (hostKey.trim() && !prefill.hostKey && join.role !== "host") {
      useHuddleStore.setState({ problem: `That host key was not accepted — you joined as ${join.role}. Ask the person who started the Huddle, or your server admin, for the current one.` });
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal modal--huddle" role="dialog" aria-modal="true" aria-label="Join a Huddle" data-testid="huddle-join" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>Join a Huddle</strong></header>
        <div className="modal-body">
          <p className="hint" data-testid="huddle-cloud-note">
            {cloudCaps.length > 0 ? `Cloud enabled: ${cloudCaps.join(" · ")}` : CLOUD_NOT_AVAILABLE}
          </p>
          <label className="frow">
            <span>Server</span>
            <input className="pnl-input" data-testid="huddle-join-server" list="huddle-join-servers" value={server} placeholder="review.firm.example:8788" onChange={(e) => applyServer(e.target.value)} />
            <datalist id="huddle-join-servers">{servers.map((s) => <option key={s} value={s} />)}</datalist>
          </label>
          <LanServerScanner knownUrls={servers} compact autoScan={!server.trim()} onPick={applyServer} />
          <label className="frow">
            <span>Code</span>
            <input className="pnl-input" data-testid="huddle-join-code" autoFocus value={code} placeholder="ABCD-EFGH-JKMN" onChange={(e) => setCode(e.target.value)} />
          </label>
          <p className="hint">{HUDDLE_CODE_WARNING}</p>
          <label className="frow">
            <span>Password</span>
            <input className="pnl-input" type="password" data-testid="huddle-join-password" value={password} placeholder="if it has one" onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className="frow">
            <span>Your name</span>
            <input className="pnl-input" data-testid="huddle-join-identity" value={identity} placeholder="the address you were invited as" onChange={(e) => setIdentity(e.target.value)} />
          </label>
          {prefill.hostKey ? null : asHost ? (
            <label className="frow">
              <span>Host key</span>
              <input className="pnl-input" type="password" data-testid="huddle-join-hostkey" value={hostKey} placeholder="from the computer that started it, or your admin" onChange={(e) => setHostKey(e.target.value)} />
            </label>
          ) : (
            <button type="button" className="pnl-linkbtn" data-testid="huddle-join-ashost" onClick={() => setAsHost(true)}>I am the host — I have the host key</button>
          )}
          {needsCode ? (
            <>
              <label className="frow">
                <span>Emailed code</span>
                <input className="pnl-input" data-testid="huddle-join-verify" inputMode="numeric" value={verifyCode} placeholder="6 digits" onChange={(e) => setVerifyCode(e.target.value.replace(/[^\d ]/g, ""))} />
              </label>
              <div className="pnl-btnrow">
                <button type="button" className="tool" data-testid="huddle-join-sendcode" disabled={busy || !ready} onClick={() => void attempt({ sendVerificationCode: true })}>
                  {sent ? "Send another code" : "Email me a code"}
                </button>
              </div>
            </>
          ) : null}
          {message ? <p className="pnl-note pnl-note--warn" data-testid="huddle-join-message">{message}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
          <button
            className="btn"
            data-testid="huddle-join-go"
            disabled={busy || !ready || (needsCode && sent && verifyCode.replace(/\D/g, "").length !== 6)}
            title={
              busy
                ? "Joining…"
                : !ready
                  ? "Enter server, code, and your name"
                  : needsCode && sent && verifyCode.replace(/\D/g, "").length !== 6
                    ? "Enter the 6-digit emailed verification code"
                    : undefined
            }
            onClick={() => void attempt(needsCode && verifyCode.replace(/\D/g, "").length === 6 ? { verificationCode: verifyCode.replace(/\D/g, "") } : {})}
          >
            {busy ? "Joining…" : "Join"}
          </button>
        </footer>
      </div>
    </div>
  );
}
