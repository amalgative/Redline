/**
 * Huddles ▸ Reopen for round N+1 — `spec.md` §63.11. Host only; the panel offers it to
 * no one else, and the server refuses anyone else.
 *
 * - It says what reopening DOES before it does it: markups editable again, the previous
 *   round's archive and downloads unchanged, the delete date cleared.
 * - ⚠ "Tell the invitees" sends the join code in the mail, so this session's own code
 *   rides along (the server keeps only its hash). With no mail set up, or an address the
 *   server may not mail, the text comes back to copy — §63.8: it degrades, never pretends.
 */

import { useState } from "react";
import type { HuddleSession } from "../../ipc/huddleClient";
import type { HuddleStateFrame } from "../../ipc/huddleProtocol";
import { Toggle } from "../common/Toggle";
import { reopenText } from "./huddlesModel";
import { useModalEscape } from "../useModalEscape";

type Mail = { to: string; sent: boolean; reason?: string; text?: string };

export function ReopenHuddleDialog({ session, huddle, onClose }: { session: HuddleSession; huddle: HuddleStateFrame; onClose: () => void }) {
  const [tell, setTell] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose);
  const [problem, setProblem] = useState<string | null>(null);
  const [unsent, setUnsent] = useState<Mail[] | null>(null);

  const reopen = async () => {
    setBusy(true);
    setProblem(null);
    const r = await session.reopen(tell ? { code: session.joinCode, send: true } : {});
    setBusy(false);
    if (!r.ok) { setProblem(r.message); return; }
    /* ⚠ The server's text when it wrote one; ours when it could not (no public URL) —
       never an empty box to copy. */
    const own = reopenText({ title: huddle.title, server: session.base, code: session.joinCode, round: r.value.round, from: session.identity });
    const notSent = ((r.value.mail ?? []) as Mail[]).filter((m) => !m.sent).map((m) => ({ ...m, text: m.text ?? own }));
    if (notSent.length) setUnsent(notSent);
    else onClose();
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Reopen for round ${huddle.round + 1}`} data-testid="huddle-reopen-dialog" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>{`Reopen for round ${huddle.round + 1}`}</strong></header>
        <div className="modal-body">
          <p className="hint" data-testid="huddle-reopen-explain">
            {`Everyone can mark up again. Round ${huddle.round}'s archive and downloads stay exactly as they are, and the delete date is cleared.`}
          </p>
          {unsent === null ? (
            <Toggle label="Email the invited attendees that it has reopened" checked={tell} onChange={setTell} disabled={busy} />
          ) : (
            <div data-testid="huddle-reopen-unsent">
              <p className="pnl-note">Reopened. Some invitees were not emailed — send them this yourself:</p>
              {unsent.map((m) => (
                <details key={m.to} open>
                  <summary>{`${m.to}${m.reason ? ` — ${m.reason}` : ""}`}</summary>
                  <pre className="hint">{m.text ?? ""}</pre>
                </details>
              ))}
            </div>
          )}
          {problem ? <p className="pnl-note pnl-note--warn" data-testid="huddle-reopen-problem">{problem}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          {unsent === null ? (
            <>
              <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
              <button className="btn" data-testid="huddle-reopen-go" disabled={busy} onClick={() => void reopen()}>{busy ? "Reopening…" : "Reopen"}</button>
            </>
          ) : (
            <button className="btn" data-testid="huddle-reopen-done" onClick={onClose}>Done</button>
          )}
        </footer>
      </div>
    </div>
  );
}
