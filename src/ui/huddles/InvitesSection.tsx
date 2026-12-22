/**
 * Who may join — the invite list, the mode, and §A3.3's verification switch.
 * `spec.md` §63.2 step 5, §63.4, §63.8 (email), §63.9; `docs/COLLAB_PLAN.md` H1.7.
 *
 * - Manage and the host invite and change roles BELOW Manage; granting Manage — or
 *   changing or removing a Manage invitee — is the host's alone. The list hides what a
 *   role cannot do; the server refuses it regardless.
 * - ⚠ An invitation is MAILED when the server has email and the person may be mailed;
 *   otherwise it comes back as TEXT to copy (§63.8: "the feature degrades; it never
 *   pretends"). The join code rides along from this session's own join — the server
 *   keeps only its hash, so it cannot write the invitation without it.
 * - ⚠⚠ Open → Invite disconnects everyone connected who is not on the list, so the
 *   switch first shows WHO, and waits for a second click.
 */

import { useCallback, useEffect, useState } from "react";
import type { HuddleSession } from "../../ipc/huddleClient";
import { mayTake, type HuddleInviteRole, type HuddleRole } from "../../ipc/huddleProtocol";
import { Select } from "../common/Select";
import { Toggle } from "../common/Toggle";
import { NAME_NOT_PROOF, VERIFY_COST, invitationText, roleLabel } from "./huddlesModel";
import { InviteCard } from "./collabSetupHelpers";

type Invite = { email: string; role: string; invitedAt: number; verified: boolean };
type MailOutcome = { to: string; sent: boolean; reason?: string; text?: string; subject?: string };

/**
 * `liveMode` is the control room's `huddleState.mode`: when anyone changes the mode, the
 * frame moves and the list reloads — no second source of truth in this component.
 */
export function InvitesSection({ session, role, title, liveMode, attendeeCount, notProofShown = false }: { session: HuddleSession; role: HuddleRole; title: string; liveMode: string; attendeeCount: number; notProofShown?: boolean }) {
  const host = mayTake(role, "grantManage");
  const [invites, setInvites] = useState<Invite[]>([]);
  const [mode, setMode] = useState<"invite" | "open">("invite");
  const [email, setEmail] = useState("");
  const [newRole, setNewRole] = useState<HuddleInviteRole>("markup");
  const [message, setMessage] = useState<string | null>(null);
  const [copyable, setCopyable] = useState<MailOutcome | null>(null);
  const [pendingMode, setPendingMode] = useState<{ mode: "invite" | "open"; names: string[] } | null>(null);
  /* ⚠ null = UNKNOWN (a server older than servers@f97fb82 does not say) — never shown as off. */
  const [verify, setVerify] = useState<boolean | null>(null);
  const [openRole, setOpenRole] = useState<"view" | "markup">("markup");

  const load = useCallback(async () => {
    const r = await session.listInvites();
    if (r.ok) {
      setInvites(r.value.invites);
      setMode(r.value.mode === "open" ? "open" : "invite");
      setOpenRole(r.value.openRole === "view" ? "view" : "markup");
      setVerify(typeof r.value.requireVerification === "boolean" ? r.value.requireVerification : null);
    } else setMessage(r.message);
  }, [session]);
  /* Reload when the mode or the people in the room move — a removal elsewhere, a switch. */
  useEffect(() => { void load(); }, [load, liveMode, attendeeCount]);

  const add = async () => {
    setMessage(null);
    setCopyable(null);
    const r = await session.invite({ email: email.trim(), role: newRole, code: session.joinCode });
    if (!r.ok) { setMessage(r.message); return; }
    const mail = r.value.mail as MailOutcome | undefined;
    if (mail && !mail.sent) {
      /* ⚠ The server's own text when it wrote one; ours only when it could not (no public
         URL, a template that failed) — never nothing to copy. */
      setCopyable({ ...mail, text: mail.text ?? invitationText({ title, server: session.base, code: session.joinCode, role: newRole, from: session.identity }) });
    }
    else setMessage(`Invited ${email.trim()}${mail?.sent ? " — the invitation was emailed." : "."}`);
    setEmail("");
    await load();
  };

  const change = async (who: string, to: HuddleInviteRole) => {
    const r = await session.invite({ email: who, role: to });
    setMessage(r.ok ? null : r.message);
    await load();
  };

  const remove = async (who: string) => {
    const r = await session.uninvite(who);
    setMessage(r.ok ? (r.value.disconnected.length ? `Removed ${who}; disconnected: ${r.value.disconnected.join(", ")}.` : `Removed ${who}.`) : r.message);
    await load();
  };

  const switchMode = async (to: "invite" | "open", confirm = false, role?: "view" | "markup") => {
    const r = await session.setMode({ mode: to, ...(role ? { openRole: role } : {}), ...(confirm ? { confirm: true } : {}) });
    if (!r.ok && r.status === 409) {
      const names = ((r.body as { wouldDisconnect?: string[] } | undefined)?.wouldDisconnect) ?? [];
      setPendingMode({ mode: to, names });
      return;
    }
    setPendingMode(null);
    setMessage(r.ok ? (r.value.disconnected.length ? `Now invitation-only; disconnected: ${r.value.disconnected.join(", ")}.` : null) : r.message);
    await load();
  };

  const roles: HuddleInviteRole[] = host ? ["view", "markup", "manage"] : ["view", "markup"];

  return (
    <div data-testid="huddle-invites">
      <div className="pnl-subhead"><span>Who may join</span></div>
      <label className="frow">
        <span>Mode</span>
        <Select<"invite" | "open">
          value={mode}
          ariaLabel="Who may join"
          onChange={(m) => void switchMode(m)}
          options={[{ value: "invite", label: "People I invite by email" }, { value: "open", label: "Anyone with the code" }]}
        />
      </label>
      {mode === "open" ? (
        <label className="frow">
          <span>Joining with the code gives</span>
          <Select<"view" | "markup">
            value={openRole}
            ariaLabel="Role for people who join with the code"
            onChange={(r) => void switchMode("open", false, r)}
            options={[{ value: "view", label: roleLabel("view") }, { value: "markup", label: roleLabel("markup") }]}
          />
        </label>
      ) : null}
      {pendingMode ? (
        <div className="pnl-note pnl-note--warn" data-testid="huddle-mode-warning">
          {`Switching to invitation-only disconnects ${pendingMode.names.join(", ")} — they are not on the list.`}
          <div className="pnl-btnrow">
            <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-mode-confirm" onClick={() => void switchMode(pendingMode.mode, true)}>Switch and disconnect them</button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => setPendingMode(null)}>Keep it open</button>
          </div>
        </div>
      ) : null}
      {host ? (
        <Toggle
          label="Invitees must confirm their email address"
          note={verify === null ? "unknown on this server" : "needs email on the server"}
          checked={verify === true}
          onChange={(v) => void session.setVerification(v).then((r) => { if (r.ok) setVerify(v); else setMessage(r.message); })}
        />
      ) : null}

      {host ? <p className="hint" data-testid="huddle-verify-cost">{VERIFY_COST}</p> : null}
      {/* ⚠ Said ONCE: the panel's people list already says it when anyone there is
          unverified, and a host saw it twice (screenshots). */}
      {verify !== true && !notProofShown ? <p className="hint" data-testid="huddle-invite-not-proof">{NAME_NOT_PROOF}</p> : null}
      <ul className="pnl-list" data-testid="huddle-invite-list">
        {invites.map((i) => {
          const locked = i.role === "manage" && !host;
          return (
            <li key={i.email} className="huddle-row" data-testid="huddle-invite-row" data-email={i.email} data-role={i.role}>
              <span>{i.email}</span>
              {locked ? <span className="hint">{roleLabel(i.role)}</span> : (
                <Select<HuddleInviteRole>
                  value={i.role as HuddleInviteRole}
                  ariaLabel={`Role of ${i.email}`}
                  onChange={(r) => void change(i.email, r)}
                  options={roles.map((r) => ({ value: r, label: roleLabel(r) }))}
                />
              )}
              <span className="hint">{i.verified ? "confirmed" : "not confirmed"}</span>
              {!locked ? (
                <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="huddle-invite-remove" onClick={() => void remove(i.email)}>Remove</button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="huddle-row">
        <input className="pnl-input" data-testid="huddle-invite-email" placeholder="name@firm.example" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Select<HuddleInviteRole> value={newRole} ariaLabel="Role for the new invitee" onChange={setNewRole} options={roles.map((r) => ({ value: r, label: roleLabel(r) }))} />
        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-invite-add" disabled={email.trim() === ""} onClick={() => void add()}>Invite</button>
      </div>
      {copyable ? (
        <div data-testid="huddle-invite-copyable">
          <p className="pnl-note">{`Not emailed${copyable.reason ? ` — ${copyable.reason}` : ""}. Send them this yourself:`}</p>
          <InviteCard kind="huddle" server={session.base} code={session.joinCode} inviteText={copyable.text ?? ""} />
          <pre className="hint" data-testid="huddle-invite-text">{copyable.text ?? ""}</pre>
          <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="huddle-invite-copy" onClick={() => void navigator.clipboard?.writeText(copyable.text ?? "")}>Copy</button>
        </div>
      ) : null}
      {message ? <p className="pnl-note" data-testid="huddle-invite-message">{message}</p> : null}
    </div>
  );
}
