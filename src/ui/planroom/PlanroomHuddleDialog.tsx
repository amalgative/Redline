/**
 * Plan Room ▸ Start a Huddle — `spec.md` §64.4: "Start a Huddle from selected files … The
 * Huddle records which version it is reviewing", and when it finishes its markups come back
 * as a markup set ON THAT VERSION — never as a new version.
 *
 * ⚠⚠ It needs this server's HOST CODE even of a Plan Room host (PLANROOM.md §9.1): the call's
 * bearer is the Plan Room ticket, so the admin token cannot ride with it, and a Plan Room role
 * is not the server's permission to start reviews. The dialog says so beside the field.
 * ⚠ No re-upload: each Huddle document IS the version's bytes on the server.
 * ⚠ The Huddle's join code and host key are shown ONCE, and the host key is kept in My Huddles
 * at once — the Huddles panel is where the review happens.
 */

import { useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { tokenForServer } from "../../state/serverAuthStore";
import { HuddleSession, joinHuddle } from "../../ipc/huddleClient";
import type { PlanroomFileSummary } from "../../ipc/planroomProtocol";
import { currentPlanroomSession, loadHistory } from "../planroomSession";
import { enterHuddle } from "../huddleSession";
import { rememberHuddle, HUDDLE_CODE_WARNING, HOST_KEY_NOTE } from "../huddles/huddlesModel";
import { Select } from "../common/Select";
import { Toggle } from "../common/Toggle";
import { HUDDLE_NEEDS_HOST_CODE } from "./planroomModel";
import { useModalEscape } from "../useModalEscape";

export function PlanroomHuddleDialog({ files, pinned, onClose }: { files: PlanroomFileSummary[]; pinned?: { fileId: string; version: number }; onClose: () => void }) {
  const update = useSettingsStore((s) => s.update);
  const [title, setTitle] = useState("");
  const [hostCode, setHostCode] = useState("");
  const [picked, setPicked] = useState<Record<string, boolean>>(pinned ? { [pinned.fileId]: true } : {});
  const [mode, setMode] = useState<"invite" | "open">("invite");
  const [openRole, setOpenRole] = useState<"view" | "markup">("markup");
  const [keep, setKeep] = useState(false);
  const [days, setDays] = useState("30");
  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose);
  const [message, setMessage] = useState<string | null>(null);
  const [made, setMade] = useState<{ code: string; hostKey: string; documents: string[]; failed: string[] } | null>(null);

  const chosen = files.filter((f) => picked[f.fileId]);
  const versionOf = (f: PlanroomFileSummary) => (pinned && pinned.fileId === f.fileId ? pinned.version : f.currentVersion);
  const problem = !title.trim() ? "Give the Huddle a title." : !hostCode.trim() ? "Type this server's host code." : chosen.length === 0 ? "Choose at least one file." : null;

  const start = async () => {
    const session = currentPlanroomSession();
    if (!session || problem) return;
    setBusy(true);
    setMessage(null);
    const r = await session.startHuddle({
      title: title.trim(), hostCode: hostCode.trim(), mode, openRole,
      files: chosen.map((f) => ({ fileId: f.fileId, version: versionOf(f) })),
      retentionDays: keep ? null : Math.max(1, Math.min(3650, Number.parseInt(days, 10) || 30)),
    });
    if (!r.ok) { setBusy(false); setMessage(r.status === 403 && /not-a-host/.test(r.reason) ? "That host code does not allow starting a Huddle on this server." : r.message); return; }
    const h = r.value;
    const identity = session.identity;
    /* ⚠ Kept NOW, before anything else can fail — the host key is the host role. */
    update((st) => ({ ...st, collab: rememberHuddle(st.collab, {
      huddleId: h.huddleId, server: session.base, title: title.trim(), code: h.code, identity, hostKey: h.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now(),
    }) }));
    const authToken = tokenForServer(session.base) ?? undefined;
    const j = await joinHuddle(session.base, { code: h.code, identity, hostKey: h.hostKey }, undefined, authToken);
    setBusy(false);
    if (j.ok && j.value.kind === "joined") enterHuddle(new HuddleSession(session.base, { code: h.code, identity, hostKey: h.hostKey }, j.value.join, undefined, authToken), identity);
    else setMessage(`The Huddle was started, but joining it failed: ${j.ok ? "a verification code was asked for" : j.message}. It is in Huddles ▸ My Huddles.`);
    const nameOf = (id: string) => files.find((f) => f.fileId === id)?.name ?? id;
    setMade({
      code: h.code, hostKey: h.hostKey,
      documents: h.documents.map((d) => d.name),
      failed: (h.failed ?? []).map((f) => `${nameOf(f.fileId)} v${f.version}: ${f.reason}`),
    });
    for (const f of chosen) void loadHistory(f.fileId);
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal modal--huddle" role="dialog" aria-modal="true" aria-label="Start a Huddle from these drawings" data-testid="planroom-huddle" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>Start a Huddle from these drawings</strong></header>
        {made === null ? (
          <div className="modal-body">
            <label className="frow">
              <span>Title</span>
              <input className="pnl-input" data-testid="planroom-huddle-title" autoFocus value={title} placeholder="Level 2 coordination" onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="frow">
              <span>Host code</span>
              <input className="pnl-input" data-testid="planroom-huddle-hostcode" value={hostCode} placeholder="from the server's admin" onChange={(e) => setHostCode(e.target.value)} />
            </label>
            <p className="hint" data-testid="planroom-huddle-hostcode-note">{HUDDLE_NEEDS_HOST_CODE}</p>
            <div className="frow"><span>Files — each at the version shown</span></div>
            <div data-testid="planroom-huddle-files">
              {files.map((f) => <Toggle key={f.fileId} label={`${f.name} (v${versionOf(f)})`} checked={!!picked[f.fileId]} onChange={(v) => setPicked((p) => ({ ...p, [f.fileId]: v }))} />)}
            </div>
            <p className="hint">When the Huddle finishes, its markups come back here as a markup set on the version it reviewed. They never make a new version — the drawing did not change.</p>
            <label className="frow">
              <span>Who may join</span>
              <Select<"invite" | "open"> value={mode} ariaLabel="Who may join the Huddle" onChange={setMode}
                options={[{ value: "invite", label: "People I invite by email" }, { value: "open", label: "Anyone with the code" }]} />
            </label>
            {mode === "open" ? (
              <label className="frow">
                <span>They can</span>
                <Select<"view" | "markup"> value={openRole} ariaLabel="Huddle open-mode role" onChange={setOpenRole}
                  options={[{ value: "markup", label: "Mark up" }, { value: "view", label: "View only" }]} />
              </label>
            ) : null}
            <Toggle label="Keep the Huddle until I delete it" checked={keep} onChange={setKeep} />
            {!keep ? (
              <label className="frow">
                <span>Delete after (days, from the finish)</span>
                <input className="pnl-input" data-testid="planroom-huddle-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
              </label>
            ) : null}
            {problem ? <p className="hint" data-testid="planroom-huddle-problem">{problem}</p> : null}
            {message ? <p className="pnl-note pnl-note--warn" data-testid="planroom-huddle-message">{message}</p> : null}
          </div>
        ) : (
          <div className="modal-body" data-testid="planroom-huddle-result">
            <p data-testid="planroom-huddle-docs">{`Reviewing: ${made.documents.join(", ")}`}</p>
            {made.failed.length ? <p className="pnl-note pnl-note--warn" data-testid="planroom-huddle-failed">{`Not added: ${made.failed.join("; ")}`}</p> : null}
            <label className="frow">
              <span>Join code</span>
              <code data-testid="planroom-huddle-code">{made.code}</code>
              <button type="button" className="tool" onClick={() => void navigator.clipboard?.writeText(made.code)}>Copy</button>
            </label>
            <p className="pnl-note pnl-note--warn">{HUDDLE_CODE_WARNING}</p>
            <label className="frow">
              <span>Host key</span>
              <code data-testid="planroom-huddle-hostkey">{made.hostKey}</code>
              <button type="button" className="tool" onClick={() => void navigator.clipboard?.writeText(made.hostKey)}>Copy</button>
            </label>
            <p className="hint">{HOST_KEY_NOTE}</p>
            <p className="hint">It is open in the Huddles panel, and kept in My Huddles.</p>
            {message ? <p className="pnl-note pnl-note--warn" data-testid="planroom-huddle-message">{message}</p> : null}
          </div>
        )}
        <footer className="modal-foot">
          <span className="spacer" />
          {made === null ? (
            <>
              <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
              <button
                className="btn"
                data-testid="planroom-huddle-go"
                disabled={busy || problem !== null}
                title={busy ? "Starting…" : problem ?? undefined}
                onClick={() => void start()}
              >
                {busy ? "Starting…" : "Start the Huddle"}
              </button>
            </>
          ) : (
            <button className="btn" data-testid="planroom-huddle-done" onClick={onClose}>Done</button>
          )}
        </footer>
      </div>
    </div>
  );
}
