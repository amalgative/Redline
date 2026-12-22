/**
 * Plan Room ▸ Create and Join — `spec.md` §64.2: "joined like a Huddle — address, code,
 * password, name — with the same roles and the same honesty about what a name proves".
 *
 * ⚠ Who may CREATE is Huddle's rule and the same list (PLANROOM.md §3.1): a host code the
 * server's admin gave out. The code and the host key are shown ONCE; the host key is kept by
 * the app (`settings.collab.planrooms`) the moment the Plan Room exists.
 * ⚠ A refused join is shown in `planroomJoinRefusalMessage`'s words and NEVER retried.
 */

import { useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { checkServerInfo, sessionForServer, tokenForServer, useServerAuthStore } from "../../state/serverAuthStore";
import { describeCloudCapabilities } from "../../ipc/serverAuthClient";
import { serverBase } from "../../ipc/huddleClient";
import { buildCollabHandoffUrls, readSavedGuestName, saveGuestName } from "../../engine/interop/collabHandoff";
import { PlanroomSession, createPlanroom, joinPlanroom } from "../../ipc/planroomClient";
import { DEFAULT_STALE_DAYS, type JoinPlanroomRequest, type LockMode } from "../../ipc/planroomProtocol";
import { enterPlanroom, usePlanroomStore } from "../planroomSession";
import { Select } from "../common/Select";
import { Toggle } from "../common/Toggle";
import {
  INVITE_ONLY_EMPTY,
  LOCK_EXPLAINED,
  PLANROOM_CLOUD_NOT_AVAILABLE,
  PLANROOM_CODE_WARNING,
  PLANROOM_HOST_KEY_NOTE,
  PLANROOM_NAME_NOT_PROOF,
  rememberPlanroom,
} from "./planroomModel";
import { InviteCard, LanServerScanner, generateSessionPassword, loadSavedHostCode, saveHostCode } from "../huddles/collabSetupHelpers";
import { useModalEscape } from "../useModalEscape";

const network = (base: string) => (e: unknown) => ({
  ok: false as const, status: 0, reason: "network", message: `Could not reach ${base}: ${e instanceof Error ? e.message : String(e)}`,
});

export function CreatePlanroomDialog({ onClose, servers }: { onClose: () => void; servers: readonly string[] }) {
  const update = useSettingsStore((s) => s.update);
  const [server, setServer] = useState(servers[0] ?? "");
  const [hostCode, setHostCode] = useState(() => (servers[0] ? loadSavedHostCode(servers[0]) : ""));
  const [title, setTitle] = useState("");
  const [identity, setIdentity] = useState(() => (servers[0] ? sessionForServer(servers[0])?.identity || readSavedGuestName() : readSavedGuestName()));
  const [mode, setMode] = useState<"invite" | "open">("invite");
  const [openRole, setOpenRole] = useState<"view" | "markup">("markup");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [lockMode, setLockMode] = useState<LockMode>("drawing");
  const [keepAll, setKeepAll] = useState(true);
  const [days, setDays] = useState("365");

  const applyServer = (next: string) => {
    setServer(next);
    if (next.trim()) {
      const savedCode = loadSavedHostCode(next);
      if (savedCode) setHostCode(savedCode);
      const sessId = sessionForServer(next)?.identity;
      if (!identity.trim() && sessId) setIdentity(sessId);
    }
  };
  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ code: string; hostKey: string; inviteOnly: boolean } | null>(null);
  const createServerInfo = useServerAuthStore((s) => (server.trim() ? s.infos[serverBase(server)] : undefined));
  const createCloudCaps = describeCloudCapabilities(createServerInfo);

  const problem =
    !server.trim() ? "Choose the server the Plan Room lives on — its drawings are stored there."
    : !title.trim() ? "Give the Plan Room a title."
    : !identity.trim() ? "Say who you are — it is shown beside everything you check in."
    : null;

  const create = async () => {
    if (problem) return;
    setBusy(true);
    setError(null);
    const base = serverBase(server);
    const created = await createPlanroom(base, {
      title: title.trim(), identity: identity.trim(), mode, openRole, lockMode,
      retentionDays: keepAll ? null : Math.max(1, Math.min(3650, Number.parseInt(days, 10) || 365)),
      ...(hostCode.trim() ? { hostCode: hostCode.trim() } : {}),
      ...(password ? { password } : {}),
    }).catch(network(base));
    if (!created.ok) { setError(created.message); setBusy(false); return; }
    const { planroomId, code, hostKey } = created.value;
    if (hostCode.trim()) saveHostCode(base, hostCode.trim());
    saveGuestName(identity.trim());
    /* ⚠ Saved NOW, before the join — the host key is the host role. */
    update((st) => ({ ...st, collab: rememberPlanroom(st.collab, { planroomId, server: base, title: title.trim(), code, identity: identity.trim(), hostKey, role: "host", lastJoinedAt: Date.now() }) }));
    const creds: JoinPlanroomRequest = { code, identity: identity.trim(), hostKey, ...(password ? { password } : {}) };
    const authToken = tokenForServer(base) ?? undefined;
    const j = await joinPlanroom(base, creds, undefined, authToken).catch(network(base));
    setBusy(false);
    if (!j.ok) { setError(`The Plan Room was created, but joining it failed: ${j.message}`); return; }
    setMade({ code, hostKey, inviteOnly: mode === "invite" });
    void enterPlanroom(new PlanroomSession(base, creds, j.value, undefined, authToken));
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal modal--huddle" role="dialog" aria-modal="true" aria-label="Create a Plan Room" data-testid="planroom-create" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>Create a Plan Room</strong></header>
        {made === null ? (
          <div className="modal-body">
            <p className="hint" data-testid="planroom-cloud-note">
              {createCloudCaps.length > 0 ? `Cloud enabled: ${createCloudCaps.join(" · ")}` : PLANROOM_CLOUD_NOT_AVAILABLE}
            </p>
            <label className="frow">
              <span>Server</span>
              <input className="pnl-input" data-testid="planroom-create-server" list="planroom-servers" value={server} placeholder="review.firm.example:8788" onChange={(e) => applyServer(e.target.value)} />
              <datalist id="planroom-servers">{servers.map((s) => <option key={s} value={s} />)}</datalist>
            </label>
            <LanServerScanner knownUrls={servers} compact autoScan={!server.trim()} onPick={applyServer} />
            <p className="hint">The join code is generated automatically by the server when you click Create.</p>
            <label className="frow">
              <span>Host code</span>
              <input className="pnl-input" type="password" data-testid="planroom-create-hostcode" value={hostCode} placeholder="admin secret (optional)" onChange={(e) => setHostCode(e.target.value)} />
            </label>
            <p className="hint">Only needed if your server admin configured a host-authorization secret; remembered per server.</p>
            <label className="frow">
              <span>Title</span>
              <input className="pnl-input" data-testid="planroom-create-title" autoFocus value={title} placeholder="Tower B — drawings" onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="frow">
              <span>Your name</span>
              <input className="pnl-input" data-testid="planroom-create-identity" value={identity} placeholder="you@firm.example" onChange={(e) => setIdentity(e.target.value)} />
            </label>
            <details className="pnl-collapsible" data-testid="planroom-create-advanced">
              <summary className="pnl-subhead">Advanced options</summary>
              <label className="frow">
                <span>Who may join</span>
                <Select<"invite" | "open">
                  value={mode}
                  ariaLabel="Who may join"
                  onChange={setMode}
                  options={[{ value: "invite", label: "People I invite by email" }, { value: "open", label: "Anyone with the code" }]}
                />
              </label>
              {mode === "invite" ? <p className="hint" data-testid="planroom-create-invite-note">Nobody can join until you add them to the list — under People, in the panel, once it is created.</p> : null}
              {mode === "open" ? (
                <label className="frow">
                  <span>They can</span>
                  <Select<"view" | "markup">
                    value={openRole}
                    ariaLabel="Open-mode role"
                    onChange={setOpenRole}
                    options={[{ value: "markup", label: "Mark up, check out and in" }, { value: "view", label: "View only" }]}
                  />
                </label>
              ) : null}
              <label className="frow">
                <span>Check-out locks</span>
                <Select<LockMode>
                  value={lockMode}
                  ariaLabel="Check-out lock mode"
                  onChange={setLockMode}
                  options={[{ value: "drawing", label: "The drawing only" }, { value: "document", label: "The whole document" }]}
                />
              </label>
              <p className="hint" data-testid="planroom-create-lock-explained">{LOCK_EXPLAINED[lockMode]} A check-out can be made stricter, never looser.</p>
              <p className="hint">{`A check-out left for ${DEFAULT_STALE_DAYS} days is shown as stale, and then the host can break it. It is never released on its own.`}</p>
              <label className="frow">
                <span>Password</span>
                <span className="dlg-row-inline dlg-grow">
                  <input className="pnl-input dlg-grow" type={showPassword ? "text" : "password"} data-testid="planroom-create-password" value={password} placeholder="optional" onChange={(e) => setPassword(e.target.value)} />
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="planroom-create-gen-password"
                    onClick={() => {
                      setPassword(generateSessionPassword());
                      setShowPassword(true);
                    }}
                  >
                    Generate
                  </button>
                </span>
              </label>
              <Toggle label="Keep every version" checked={keepAll} onChange={setKeepAll} />
              {!keepAll ? (
                <label className="frow">
                  <span>Remove superseded versions after (days)</span>
                  <input className="pnl-input" data-testid="planroom-create-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
                </label>
              ) : null}
              {!keepAll ? <p className="hint">The current version is always kept, and so is any version a share link, a markup set or a Huddle still names.</p> : null}
            </details>
            {problem ? <p className="hint" data-testid="planroom-create-problem">{problem}</p> : null}
            {error ? <p className="pnl-note pnl-note--warn" data-testid="planroom-create-error">{error}</p> : null}
          </div>
        ) : (
          <div className="modal-body" data-testid="planroom-create-result">
            <label className="frow">
              <span>Join code</span>
              <code data-testid="planroom-create-code">{made.code}</code>
              <button type="button" className="tool" data-testid="planroom-create-copycode" onClick={() => void navigator.clipboard?.writeText(made.code)}>Copy</button>
              <button
                type="button"
                className="tool"
                data-testid="planroom-create-copyweb"
                onClick={() =>
                  void navigator.clipboard?.writeText(
                    buildCollabHandoffUrls({ kind: "planroom", server: serverBase(server), code: made.code }).webUrl,
                  )
                }
              >
                Copy Web Link
              </button>
            </label>
            <p className="pnl-note pnl-note--warn">{PLANROOM_CODE_WARNING}</p>
            <label className="frow">
              <span>Host key</span>
              <code data-testid="planroom-create-hostkey">{made.hostKey}</code>
              <button type="button" className="tool" data-testid="planroom-create-copykey" onClick={() => void navigator.clipboard?.writeText(made.hostKey)}>Copy</button>
            </label>
            <p className="hint">{PLANROOM_HOST_KEY_NOTE}</p>
            <InviteCard kind="planroom" server={serverBase(server)} code={made.code} />
            {made.inviteOnly ? <p className="pnl-note pnl-note--warn" data-testid="planroom-create-invite-only">{INVITE_ONLY_EMPTY}</p> : null}
            <p className="hint">{PLANROOM_NAME_NOT_PROOF}</p>
          </div>
        )}
        <footer className="modal-foot">
          <span className="spacer" />
          {made === null ? (
            <>
              <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
              <button
                className="btn"
                data-testid="planroom-create-go"
                onClick={() => void create()}
                disabled={busy || problem !== null}
                title={busy ? "Creating…" : problem ?? undefined}
              >
                {busy ? "Creating…" : "Create"}
              </button>
            </>
          ) : (
            <button className="btn" data-testid="planroom-create-done" onClick={onClose}>Done</button>
          )}
        </footer>
      </div>
    </div>
  );
}

export interface PlanroomJoinPrefill { server?: string; code?: string; identity?: string; hostKey?: string }

export function JoinPlanroomDialog({ onClose, servers, prefill = {} }: { onClose: () => void; servers: readonly string[]; prefill?: PlanroomJoinPrefill }) {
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
  const [hostKey, setHostKey] = useState(prefill.hostKey ?? "");
  const [asHost, setAsHost] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose);
  const [message, setMessage] = useState<string | null>(null);
  const joinServerInfo = useServerAuthStore((s) => (server.trim() ? s.infos[serverBase(server)] : undefined));
  const joinCloudCaps = describeCloudCapabilities(joinServerInfo);
  const ready = server.trim() !== "" && code.trim() !== "" && identity.trim() !== "";

  const join = async () => {
    if (!ready) return;
    setBusy(true);
    setMessage(null);
    const base = serverBase(server);
    void checkServerInfo(base).catch(() => undefined);
    const creds: JoinPlanroomRequest = {
      code: code.trim(), identity: identity.trim(),
      ...(password ? { password } : {}),
      ...(hostKey.trim() ? { hostKey: hostKey.trim() } : {}),
    };
    const authToken = tokenForServer(base) ?? undefined;
    const r = await joinPlanroom(base, creds, undefined, authToken).catch(network(base));
    setBusy(false);
    /* ⚠ Shown, never retried. The person decides what to change. */
    if (!r.ok) { setMessage(r.message); return; }
    const j = r.value;
    saveGuestName(identity.trim());
    update((st) => ({ ...st, collab: rememberPlanroom(st.collab, {
      planroomId: j.planroomId, server: base, title: j.title, code: code.trim(), identity: identity.trim(),
      /* ⚠ A typed host key is kept only once the server ACCEPTED it. */
      hostKey: j.role === "host" ? (hostKey.trim() || prefill.hostKey || "") : (prefill.hostKey ?? ""),
      role: j.role, lastJoinedAt: Date.now(),
    }) }));
    void enterPlanroom(new PlanroomSession(base, creds, j, undefined, authToken));
    /* ⚠ The server does not refuse a wrong host key — it joins you as whoever the code makes you. Say so. */
    if (hostKey.trim() && !prefill.hostKey && j.role !== "host") {
      usePlanroomStore.setState({ problem: `That host key was not accepted — you joined as ${j.role}.` });
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal modal--huddle" role="dialog" aria-modal="true" aria-label="Join a Plan Room" data-testid="planroom-join" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>Join a Plan Room</strong></header>
        <div className="modal-body">
          <p className="hint" data-testid="planroom-cloud-note">
            {joinCloudCaps.length > 0 ? `Cloud enabled: ${joinCloudCaps.join(" · ")}` : PLANROOM_CLOUD_NOT_AVAILABLE}
          </p>
          <label className="frow">
            <span>Server</span>
            <input className="pnl-input" data-testid="planroom-join-server" list="planroom-join-servers" value={server} placeholder="review.firm.example:8788" onChange={(e) => applyServer(e.target.value)} />
            <datalist id="planroom-join-servers">{servers.map((s) => <option key={s} value={s} />)}</datalist>
          </label>
          <LanServerScanner knownUrls={servers} compact autoScan={!server.trim()} onPick={applyServer} />
          <label className="frow">
            <span>Code</span>
            <input className="pnl-input" data-testid="planroom-join-code" autoFocus value={code} placeholder="ABCD-EFGH-JKMN" onChange={(e) => setCode(e.target.value)} />
          </label>
          <p className="hint">{PLANROOM_CODE_WARNING}</p>
          <label className="frow">
            <span>Password</span>
            <input className="pnl-input" type="password" data-testid="planroom-join-password" value={password} placeholder="if it has one" onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className="frow">
            <span>Your name</span>
            <input className="pnl-input" data-testid="planroom-join-identity" value={identity} placeholder="the address you were invited as" onChange={(e) => setIdentity(e.target.value)} />
          </label>
          {prefill.hostKey ? null : asHost ? (
            <label className="frow">
              <span>Host key</span>
              <input className="pnl-input" type="password" data-testid="planroom-join-hostkey" value={hostKey} placeholder="from the computer that created it" onChange={(e) => setHostKey(e.target.value)} />
            </label>
          ) : (
            <button type="button" className="pnl-linkbtn" data-testid="planroom-join-ashost" onClick={() => setAsHost(true)}>I am the host — I have the host key</button>
          )}
          {message ? <p className="pnl-note pnl-note--warn" data-testid="planroom-join-message">{message}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
          <button
            className="btn"
            data-testid="planroom-join-go"
            disabled={busy || !ready}
            title={busy ? "Joining…" : !ready ? "Enter server, code, and your name" : undefined}
            onClick={() => void join()}
          >
            {busy ? "Joining…" : "Join"}
          </button>
        </footer>
      </div>
    </div>
  );
}
