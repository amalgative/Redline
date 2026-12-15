/**
 * Huddles ▸ Finish the Huddle — `spec.md` §63.7. Host only; the panel offers it to no one
 * else, and the server refuses anyone else.
 *
 * ⚠ It says it is two steps, because the second can take minutes: everything FREEZES at
 * once on the server, then THIS computer produces the archive. If it is closed mid-way the
 * Huddle stays Finishing — frozen, nothing lost — and "Resume" picks it up; the host may
 * also cancel back to Open. The run itself is `finishRun.ts`.
 */

import { useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { produceHuddleArchive, artifactManifest } from "../../engine/huddle/archive";
import type { HuddleSession } from "../../ipc/huddleClient";
import type { HuddleStateFrame } from "../../ipc/huddleProtocol";
import { Toggle } from "../common/Toggle";
import { runFinish, type FinishEvent, type FinishOutcome } from "./finishRun";
import { LINKS_REACH, formatDay } from "./huddlesModel";
import { useModalEscape } from "../useModalEscape";

const STEP_WORDS: Record<FinishEvent["step"], string> = {
  retention: "Setting how long it is kept",
  freeze: "Freezing every document",
  gather: "Fetching",
  render: "Producing",
  upload: "Uploading",
  complete: "Finishing on the server",
  mail: "Emailing attendees",
};

export function FinishHuddleDialog({ session, huddle, onClose }: { session: HuddleSession; huddle: HuddleStateFrame; onClose: () => void }) {
  const units = useSettingsStore((s) => s.settings.units);
  const resuming = huddle.state === "finishing";
  const [flattened, setFlattened] = useState(false);
  const [keep, setKeep] = useState(false);
  const [days, setDays] = useState("30");
  const [email, setEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose);
  const [log, setLog] = useState<FinishEvent[]>([]);
  const [outcome, setOutcome] = useState<FinishOutcome | null>(null);

  const run = async () => {
    setBusy(true);
    setOutcome(null);
    setLog([]);
    const out = await runFinish(
      session,
      huddle,
      {
        flattened, email, units,
        retentionDays: keep ? null : Math.max(1, Math.min(3650, Number.parseInt(days, 10) || 30)),
        generated: new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short" }).format(Date.now()),
      },
      { produce: produceHuddleArchive, manifestOf: artifactManifest },
      (e) => setLog((l) => {
        /* One line per (step, name): an upload's progress replaces its own line. */
        const i = l.findIndex((x) => x.step === e.step && x.name === e.name);
        return i < 0 ? [...l, e] : l.map((x, j) => (j === i ? e : x));
      }),
    ).catch((e: unknown) => ({ kind: "stopped" as const, step: "complete" as const, failed: [], message: e instanceof Error ? e.message : String(e) }));
    setOutcome(out);
    setBusy(false);
  };

  const cancelFinish = async () => {
    setBusy(true);
    const r = await session.cancelFinish();
    setBusy(false);
    if (r.ok) onClose();
    else setOutcome({ kind: "stopped", step: "freeze", failed: [], message: r.message });
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={resuming ? "Resume finishing" : "Finish the Huddle"} data-testid="huddle-finish" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>{resuming ? "Resume finishing" : "Finish the Huddle"}</strong></header>
        <div className="modal-body">
          <p className="hint" data-testid="huddle-finish-explain">
            {resuming
              ? "This Huddle is already frozen. Producing the archive continues from here."
              : "Two steps: first every document becomes read-only for everybody, at once; then this computer produces the archive — which can take minutes. If it is interrupted, the Huddle stays frozen and you can resume."}
          </p>
          <Toggle label="Also produce flattened copies" checked={flattened} onChange={setFlattened} disabled={busy} />
          <Toggle label="Keep until I delete it" checked={keep} onChange={setKeep} disabled={busy} />
          {!keep ? (
            <label className="frow">
              <span>Delete after (days)</span>
              <input className="pnl-input" data-testid="huddle-finish-days" inputMode="numeric" value={days} disabled={busy} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
            </label>
          ) : null}
          <Toggle label="Email the invited attendees their download links" checked={email} onChange={setEmail} disabled={busy} />
          <p className="hint" data-testid="huddle-finish-links-reach">{LINKS_REACH}</p>

          {log.length ? (
            <ul className="pnl-list" data-testid="huddle-finish-log">
              {log.map((e, i) => (
                <li key={`${e.step}:${e.name ?? ""}:${i}`} className="huddle-row" data-testid="huddle-finish-step" data-step={e.step} data-status={e.status}>
                  <span>{`${STEP_WORDS[e.step]}${e.name ? ` ${e.name}` : ""}`}</span>
                  <span className="hint">
                    {e.status === "failed" ? e.message : e.status === "done" ? "done" : e.progress !== undefined ? `${Math.round(e.progress * 100)}%` : "…"}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}

          {outcome?.kind === "stopped" ? (
            <p className="pnl-note pnl-note--warn" data-testid="huddle-finish-stopped">{outcome.message}</p>
          ) : null}
          {outcome?.kind === "finished" ? (
            <div data-testid="huddle-finish-done">
              <p className="pnl-note">
                {outcome.purgeAt ? `Finished. Downloads stop working on ${formatDay(outcome.purgeAt)}.` : "Finished. It is kept until you delete it."}
              </p>
              {outcome.mail.filter((m) => !m.sent).map((m) => (
                <details key={m.to} data-testid="huddle-finish-unsent">
                  <summary>{`Not emailed to ${m.to}${m.reason ? ` — ${m.reason}` : ""}. Copy the text:`}</summary>
                  <pre className="hint">{m.text ?? ""}</pre>
                </details>
              ))}
            </div>
          ) : null}
        </div>
        <footer className="modal-foot">
          {(resuming || outcome?.kind === "stopped") && outcome?.kind !== "finished" ? (
            <button className="tool" data-testid="huddle-finish-cancel" disabled={busy} onClick={() => void cancelFinish()}>Cancel finish — back to Open</button>
          ) : null}
          <span className="spacer" />
          {outcome?.kind === "finished" ? (
            <button className="btn" data-testid="huddle-finish-close" onClick={onClose}>Done</button>
          ) : (
            <>
              <button className="tool" onClick={onClose} disabled={busy}>Close</button>
              <button className="btn" data-testid="huddle-finish-go" disabled={busy} onClick={() => void run()}>
                {busy ? "Working…" : outcome?.kind === "stopped" ? "Try again" : resuming ? "Resume" : "Finish"}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
