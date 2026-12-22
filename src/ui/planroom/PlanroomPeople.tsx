/**
 * The Plan Room's PEOPLE and SETTINGS — `spec.md` §64.2 ("joined like a Huddle … with the same
 * roles and the same honesty about what a name proves"), §63.9; servers `docs/PLANROOM.md`
 * §3, §6. `huddles/InvitesSection.tsx` is the model, and this file differs from it only where
 * the Plan Room's server does:
 *
 * - ⚠⚠ A Plan Room is created INVITATION-ONLY by default, so without this section nobody but its
 *   host can join one. Manage and the host invite and change roles below Manage; granting
 *   Manage — or changing or removing someone who has it — is the host's alone (the server's
 *   rule, `PLANROOM_ACTIONS.grantManage`; the list hides it, the server refuses it).
 * - ⚠ NOTHING IS MAILED in P1 (servers Q-P5): every invitation comes back as TEXT to copy.
 * - ⚠⚠ Open → Invite: the server switches AT ONCE and drops everyone not on the list (it has no
 *   confirm step, unlike a Huddle's 409). So the panel asks FIRST, naming the people the
 *   server's own record shows joining with the code alone.
 * - There is no live roster of a Plan Room in P1, so "People" is the list plus the server's
 *   RECORD of joins ("last joined …"), each name marked as typed, never proven (§63.9).
 * - Settings and Delete are the host's (`settings`, `delete`).
 */

import { useCallback, useEffect, useState } from "react";
import type { PlanroomSession } from "../../ipc/planroomClient";
import { mayTakePlanroom, type LockMode, type PlanroomInviteRole, type PlanroomRole, type PlanroomSummary } from "../../ipc/planroomProtocol";
import { confirmAction } from "../../state/confirmStore";
import { useServerAuthStore } from "../../state/serverAuthStore";
import { useSettingsStore } from "../../state/settingsStore";
import { resolveOidcRolePolicy } from "../../engine/collab/oidcRoles";
import { leavePlanroom, refreshPlanroom, usePlanroomStore } from "../planroomSession";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { InviteCard } from "../huddles/collabSetupHelpers";
import { Select } from "../common/Select";
import { Toggle } from "../common/Toggle";
import {
  INVITE_ONLY_EMPTY,
  LOCK_EXPLAINED,
  PLANROOM_NAME_NOT_PROOF,
  deletePlanroomMessage,
  forgetPlanroom,
  formatDate,
  planroomInvitationText,
  planroomPeople,
  planroomRoleLabel,
  wouldLoseAccess,
  type PlanroomEvent,
  type PlanroomPerson,
} from "./planroomModel";

type Invite = { email: string; role: string; invitedAt: number };

export function PlanroomPeopleSection({ session, summary }: { session: PlanroomSession; summary: PlanroomSummary }) {
  const role = summary.role as PlanroomRole;
  const host = mayTakePlanroom(role, "grantManage");
  const serverInfo = useServerAuthStore((s) => s.infos[session.base]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [mode, setMode] = useState<"invite" | "open">(summary.mode);
  const [openRole, setOpenRole] = useState<"view" | "markup">("markup");
  const [events, setEvents] = useState<PlanroomEvent[]>([]);
  const [email, setEmail] = useState("");
  const [newRole, setNewRole] = useState<PlanroomInviteRole>("markup");
  const [message, setMessage] = useState<string | null>(null);
  const [copyable, setCopyable] = useState<{ to: string; text: string } | null>(null);
  const [pendingClose, setPendingClose] = useState<string[] | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

  const load = useCallback(async () => {
    const [i, e] = await Promise.all([session.listInvites(), session.events()]);
    if (i.ok) {
      setInvites(i.value.invites);
      setMode(i.value.mode === "open" ? "open" : "invite");
      setOpenRole(i.value.openRole === "view" ? "view" : "markup");
    } else setMessage(i.message);
    if (e.ok) setEvents(e.value.events);
  }, [session]);
  /* Reload with every re-read of the tree (15 s, and after each action): a join, a switch elsewhere. */
  useEffect(() => { void load(); }, [load, summary]);

  const people: PlanroomPerson[] = planroomPeople(invites, events);
  const roles: PlanroomInviteRole[] = host ? ["view", "markup", "manage"] : ["view", "markup"];
  const textFor = (r: string) => planroomInvitationText({ title: summary.title, server: session.base, code: session.joinCode, role: r, from: session.identity });

  const add = async () => {
    setMessage(null);
    setCopyable(null);
    const who = email.trim();
    const r = await session.invite({ email: who, role: newRole, code: session.joinCode });
    if (!r.ok) { setMessage(r.message); return; }
    const mail = r.value.mail;
    if (mail && !mail.sent) {
      setCopyable({ to: who, text: mail.text || textFor(newRole) });
    } else if (!mail) {
      setCopyable({ to: who, text: textFor(newRole) });
    } else {
      setMessage(`Invited ${who} — the invitation was emailed.`);
    }
    setEmail("");
    await load();
  };
  const change = async (who: string, to: PlanroomInviteRole) => {
    const r = await session.invite({ email: who, role: to });
    setMessage(r.ok ? null : r.message);
    await load();
  };
  const remove = async (who: string) => {
    const r = await session.uninvite(who);
    setMessage(r.ok ? (r.value.disconnected.length ? `Removed ${who} — disconnected now: ${r.value.disconnected.join(", ")}.` : `Removed ${who}. They can no longer join.`) : r.message);
    await load();
  };
  const switchMode = async (to: "invite" | "open", role?: "view" | "markup", confirmed = false) => {
    /* ⚠⚠ The server does not ask: ask here, naming who loses access. */
    if (to === "invite" && mode === "open" && !confirmed) {
      setPendingClose(wouldLoseAccess(people));
      return;
    }
    setPendingClose(null);
    const r = await session.setMode({ mode: to, ...(role ? { openRole: role } : {}) });
    setMessage(r.ok ? (r.value.disconnected.length ? `Now invitation-only — disconnected: ${r.value.disconnected.join(", ")}.` : null) : r.message);
    await load();
    void refreshPlanroom();
  };

  const rowItems = (p: PlanroomPerson): ContextMenuItem[] => {
    const locked = p.role === "manage" && !host;
    if (!p.invited) return [
      ...(!locked && p.role !== "host" ? [{ label: "Invite by this name (Markup)", onClick: () => void change(p.name, "markup") }] : []),
    ];
    return [
      ...(!locked ? roles.filter((r) => r !== p.role).map((r) => ({ label: `Make ${planroomRoleLabel(r)}`, onClick: () => void change(p.name, r) })) : []),
      { label: "Copy the invitation", onClick: () => void navigator.clipboard?.writeText(textFor(p.role)) },
      ...(!locked ? [{ label: "Remove from the list", separatorBefore: true, onClick: () => void remove(p.name) }] : []),
    ];
  };

  return (
    <div data-testid="planroom-people">
      <div className="pnl-subhead"><span>People</span></div>
      <label className="frow">
        <span>Who may join</span>
        <Select<"invite" | "open">
          value={mode}
          ariaLabel="Who may join the Plan Room"
          onChange={(m) => void switchMode(m)}
          options={[{ value: "invite", label: "People I invite by email" }, { value: "open", label: "Anyone with the code" }]}
        />
      </label>
      {mode === "open" ? (
        <label className="frow">
          <span>Joining with the code gives</span>
          <Select<"view" | "markup">
            value={openRole}
            ariaLabel="Role for people who join the Plan Room with the code"
            onChange={(r) => void switchMode("open", r)}
            options={[{ value: "view", label: planroomRoleLabel("view") }, { value: "markup", label: planroomRoleLabel("markup") }]}
          />
        </label>
      ) : null}
      {pendingClose ? (
        <div className="pnl-note pnl-note--warn" data-testid="planroom-mode-warning">
          {pendingClose.length
            ? `Invitation-only takes effect at once: ${pendingClose.join(", ")} ${pendingClose.length === 1 ? "has" : "have"} joined before and ${pendingClose.length === 1 ? "is" : "are"} not on the list, so they lose access — anyone of them connected now is disconnected.`
            : "Invitation-only takes effect at once: anyone connected who is not on the list is disconnected."}
          <div className="pnl-btnrow pnl-btnrow--wrap">
            <button type="button" className="pnl-btn pnl-btn--sm" data-testid="planroom-mode-confirm" onClick={() => void switchMode("invite", undefined, true)}>Make it invitation-only</button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => setPendingClose(null)}>Keep it open</button>
          </div>
        </div>
      ) : null}
      {mode === "invite" && invites.length === 0 ? <p className="pnl-note pnl-note--warn" data-testid="planroom-invite-empty">{INVITE_ONLY_EMPTY}</p> : null}
      <p className="hint" data-testid="planroom-people-not-proof">{PLANROOM_NAME_NOT_PROOF}</p>

      <ul className="pnl-list" data-testid="planroom-people-list">
        {people.map((p) => {
          const isHost = p.role === "host";
          const policy = resolveOidcRolePolicy({
            serverInfo,
            roleSource: p.roleSource,
            verified: p.verified,
          });
          const locked = (p.role === "manage" && !host) || !policy.canOverrideLocally;
          return (
            <li key={p.name} className="huddle-row" data-testid="planroom-person" data-name={p.name} data-role={p.role} data-invited={p.invited ? "yes" : "no"}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, items: rowItems(p) }); }}>
              <span>{p.name}</span>
              {p.invited && !locked ? (
                <Select<PlanroomInviteRole>
                  value={p.role as PlanroomInviteRole}
                  ariaLabel={`Role of ${p.name}`}
                  onChange={(r) => void change(p.name, r)}
                  options={roles.map((r) => ({ value: r, label: planroomRoleLabel(r) }))}
                />
              ) : (
                <span className="hint" title={policy.lockReason ?? undefined}>
                  {planroomRoleLabel(p.role)}
                  {!policy.canOverrideLocally ? " (OIDC)" : ""}
                </span>
              )}
              {/* ⚠⚠ §63.9 — the badge IS the honesty. The host is proven by the host key. */}
              {(() => {
                const label = isHost
                  ? "proven by the host key"
                  : policy.badge
                    ? policy.badge
                    : serverInfo?.capabilities?.cloud?.oidcRoleMapping && !isHost
                      ? "OIDC Group Role"
                      : "unverified — name as typed";
                const cls = isHost || policy.badge || serverInfo?.capabilities?.cloud?.oidcRoleMapping ? "hint" : "pnl-note--warn";
                return <span className={cls} data-testid="planroom-person-proof" title={policy.lockReason ?? undefined}>{label}</span>;
              })()}
              <span className="hint" data-testid="planroom-person-seen">{`${p.invited ? "on the list" : p.role === "host" ? "the host" : "not on the list"}${p.lastJoined ? ` · last joined ${formatDate(p.lastJoined)}` : " · not joined yet"}`}</span>
              {p.invited && !locked ? (
                <button type="button" className="pnl-btn2 pnl-btn2--sm danger" data-testid="planroom-person-remove" onClick={() => void remove(p.name)}>Remove</button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="huddle-row">
        <input className="pnl-input" data-testid="planroom-invite-email" placeholder="name@firm.example" value={email} onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && email.trim()) void add(); }} />
        <Select<PlanroomInviteRole> value={newRole} ariaLabel="Role for the new invitee" onChange={setNewRole} options={roles.map((r) => ({ value: r, label: planroomRoleLabel(r) }))} />
        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="planroom-invite-add" disabled={email.trim() === ""} onClick={() => void add()}>Invite</button>
      </div>
      {copyable ? (
        <div data-testid="planroom-invite-copyable">
          <p className="pnl-note">{`${copyable.to} is on the list. The server could not send email — send them this yourself:`}</p>
          <InviteCard kind="planroom" server={session.base} code={session.joinCode} inviteText={copyable.text} />
          <pre className="hint" data-testid="planroom-invite-text">{copyable.text}</pre>
          <div className="pnl-btnrow pnl-btnrow--wrap">
            <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-invite-copy" onClick={() => void navigator.clipboard?.writeText(copyable.text)}>Copy</button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => setCopyable(null)}>Done</button>
          </div>
        </div>
      ) : null}
      {message ? <p className="pnl-note" data-testid="planroom-people-message">{message}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
    </div>
  );
}

/**
 * The host's settings — whatever `POST /planrooms/:id/settings` takes — and Delete…
 * ⚠ The password is write-only here: the server keeps a hash and the tree does not say whether
 * one is set, so the section says what it knows (from its own last change) and nothing more.
 */
export function PlanroomSettingsSection({ session, summary }: { session: PlanroomSession; summary: PlanroomSummary }) {
  const update = useSettingsStore((s) => s.update);
  const [title, setTitle] = useState(summary.title);
  const [lockMode, setLockMode] = useState<LockMode>(summary.lockMode);
  const [keepAll, setKeepAll] = useState(summary.retentionDays === null);
  const [days, setDays] = useState(String(summary.retentionDays ?? 365));
  const [stale, setStale] = useState(String(summary.staleDays));
  const [password, setPassword] = useState("");
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (extra: { password?: string | null } = {}) => {
    setBusy(true);
    setMessage(null);
    const r = await session.settings({
      title: title.trim() || summary.title,
      lockMode,
      retentionDays: keepAll ? null : Math.max(1, Math.min(3650, Number.parseInt(days, 10) || 365)),
      staleDays: Math.max(1, Math.min(365, Number.parseInt(stale, 10) || 7)),
      ...extra,
    });
    setBusy(false);
    if (!r.ok) { setMessage(r.message); return; }
    setHasPassword(r.value.hasPassword);
    setPassword("");
    setMessage(extra.password === null ? "Saved — the password is removed." : extra.password ? "Saved — the new password is needed to join from now on." : "Saved.");
    void refreshPlanroom();
  };

  const del = async () => {
    const ok = await confirmAction({ message: deletePlanroomMessage(summary.title), confirmLabel: "Delete the Plan Room" });
    if (!ok) return;
    const r = await session.remove();
    if (!r.ok) { setMessage(r.message); return; }
    const id = session.planroomId;
    update((s) => ({ ...s, collab: forgetPlanroom(s.collab, id) }));
    leavePlanroom();
    usePlanroomStore.setState({ problem: `"${summary.title}" was deleted, for everyone. It is gone from My Plan Rooms.` });
  };

  return (
    <div data-testid="planroom-settings">
      <div className="pnl-subhead"><span>Settings (host)</span></div>
      <label className="frow">
        <span>Title</span>
        <input className="pnl-input" data-testid="planroom-settings-title" value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="frow">
        <span>Check-outs lock</span>
        <Select<LockMode>
          value={lockMode}
          ariaLabel="Default lock mode for check-outs"
          onChange={setLockMode}
          options={[{ value: "drawing", label: "The drawing only" }, { value: "document", label: "The whole document" }]}
        />
      </label>
      <p className="hint">{LOCK_EXPLAINED[lockMode]} Check-outs already taken keep the lock they were taken with.</p>
      <Toggle label="Keep every version" checked={keepAll} onChange={setKeepAll} />
      {!keepAll ? (
        <label className="frow">
          <span>Remove superseded versions after (days)</span>
          <input className="pnl-input" data-testid="planroom-settings-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
        </label>
      ) : null}
      {!keepAll ? <p className="hint">Counted from when a version was superseded. The current version, and any a share link, a markup set or a Huddle names, are always kept.</p> : null}
      <label className="frow">
        <span>A check-out is stale after (days)</span>
        <input className="pnl-input" data-testid="planroom-settings-stale" inputMode="numeric" value={stale} onChange={(e) => setStale(e.target.value.replace(/\D/g, ""))} />
      </label>
      <p className="hint">Stale means you can break it. A check-out is never released on its own.</p>
      <div className="pnl-btnrow">
        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="planroom-settings-save" disabled={busy} onClick={() => void save()}>Save settings</button>
      </div>
      <label className="frow">
        <span>New password</span>
        <input className="pnl-input" type="password" data-testid="planroom-settings-password" value={password} placeholder="to join, as well as the code" onChange={(e) => setPassword(e.target.value)} />
      </label>
      <p className="hint" data-testid="planroom-settings-password-state">
        {hasPassword === null ? "The server keeps only a fingerprint of a password, so this screen cannot show whether one is set." : hasPassword ? "A password is set." : "No password is set."}
      </p>
      <div className="pnl-btnrow pnl-btnrow--wrap">
        <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-settings-setpassword" disabled={busy || !password} onClick={() => void save({ password })}>Set the password</button>
        <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-settings-clearpassword" disabled={busy || hasPassword === false} onClick={() => void save({ password: null })}>Remove the password</button>
      </div>
      {message ? <p className="pnl-note" data-testid="planroom-settings-message">{message}</p> : null}
      <div className="pnl-btnrow">
        <button type="button" className="pnl-btn2 pnl-btn2--sm danger" data-testid="planroom-delete" onClick={() => void del()}>Delete the Plan Room…</button>
      </div>
    </div>
  );
}
