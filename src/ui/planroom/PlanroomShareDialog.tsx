/**
 * Plan Room ▸ Share — `spec.md` §64.12: a link to ONE version of a file, with an expiry, an
 * optional password and no-download, revocable, with a count of how often it was opened.
 *
 * ⚠⚠ §63.9's honesty, said BEFORE a link is made: "no download" is a request, not a lock;
 * a link reaches only people who can reach this server; the count is a count, not a list of
 * who. ⚠ The link is shown ONCE — the server keeps only its fingerprint — so this dialog is
 * the only place it can be copied.
 */

import { useEffect, useState } from "react";
import { shareUrl, type ShareRow } from "../../ipc/planroomClient";
import type { PlanroomFileSummary } from "../../ipc/planroomProtocol";
import { currentPlanroomSession } from "../planroomSession";
import { Toggle } from "../common/Toggle";
import { NO_DOWNLOAD_IS_A_REQUEST, SHARE_COUNT_NOTE, SHARE_REACH, SHARE_TOKEN_ONCE, formatDate } from "./planroomModel";
import { useModalEscape } from "../useModalEscape";

const DAY = 86_400_000;

export function PlanroomShareDialog({ file, version, onClose }: { file: PlanroomFileSummary; version?: number; onClose: () => void }) {
  const v = version ?? file.currentVersion;
  const [expires, setExpires] = useState(true);
  const [days, setDays] = useState("14");
  const [password, setPassword] = useState("");
  const [noDownload, setNoDownload] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose);
  const [message, setMessage] = useState<string | null>(null);
  const [made, setMade] = useState<{ url: string; version: number } | null>(null);
  const [links, setLinks] = useState<ShareRow[] | null>(null);

  const reload = async () => {
    const r = await currentPlanroomSession()?.listShares();
    if (r?.ok) setLinks(r.value.shares.filter((s) => s.fileId === file.fileId));
    else if (r) setMessage(r.message);
  };
  useEffect(() => { void reload(); }, [file.fileId]);

  const create = async () => {
    const session = currentPlanroomSession();
    if (!session) return;
    setBusy(true);
    setMessage(null);
    const n = Math.max(1, Math.min(3650, Number.parseInt(days, 10) || 14));
    const r = await session.createShare({
      fileId: file.fileId, version: v, noDownload,
      ...(expires ? { expiresAt: Date.now() + n * DAY } : {}),
      ...(password ? { password } : {}),
    });
    setBusy(false);
    if (!r.ok) { setMessage(r.message); return; }
    setMade({ url: shareUrl(session.base, r.value), version: r.value.version });
    void reload();
  };

  const revoke = async (id: string) => {
    const r = await currentPlanroomSession()?.revokeShare(id);
    if (r && !r.ok) setMessage(r.message);
    void reload();
  };

  const rotate = async (l: ShareRow) => {
    const session = currentPlanroomSession();
    if (!session) return;
    setBusy(true);
    setMessage(null);
    const rev = await session.revokeShare(l.id);
    if (!rev.ok) {
      setBusy(false);
      setMessage(rev.message);
      void reload();
      return;
    }
    const n = Math.max(1, Math.min(3650, Number.parseInt(days, 10) || 14));
    const recreated = await session.createShare({
      fileId: file.fileId,
      version: l.version ?? v,
      noDownload: l.noDownload,
      ...(l.expiresAt ? { expiresAt: Date.now() + n * DAY } : {}),
    });
    setBusy(false);
    if (!recreated.ok) {
      setMessage(recreated.message);
      void reload();
      return;
    }
    setMade({ url: shareUrl(session.base, recreated.value), version: recreated.value.version });
    void reload();
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal modal--huddle" role="dialog" aria-modal="true" aria-label={`Share v${v} of ${file.name}`} data-testid="planroom-share" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>{`Share v${v} of ${file.name}`}</strong></header>
        <div className="modal-body">
          {/* ⚠⚠ Said first, before anything is made (§63.9). */}
          <p className="pnl-note pnl-note--warn" data-testid="planroom-share-reach">{SHARE_REACH}</p>
          {made === null ? (
            <>
              <p className="hint">{`The link opens v${v} and keeps opening v${v} after later check-ins — a link names one version, never "whatever is current".`}</p>
              <Toggle label="Expires" checked={expires} onChange={setExpires} />
              {expires ? (
                <label className="frow">
                  <span>After (days)</span>
                  <input className="pnl-input" data-testid="planroom-share-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
                </label>
              ) : null}
              <label className="frow">
                <span>Password</span>
                <input className="pnl-input" type="password" data-testid="planroom-share-password" value={password} placeholder="optional" onChange={(e) => setPassword(e.target.value)} />
              </label>
              <Toggle label="No download — open in the browser only" checked={noDownload} onChange={setNoDownload} />
              <p className="hint" data-testid="planroom-share-nodownload">{NO_DOWNLOAD_IS_A_REQUEST}</p>
            </>
          ) : (
            <div data-testid="planroom-share-result">
              <label className="frow">
                <span>Link</span>
                <code data-testid="planroom-share-url">{made.url}</code>
                <button type="button" className="tool" data-testid="planroom-share-copy" onClick={() => void navigator.clipboard?.writeText(made.url)}>Copy</button>
              </label>
              <p className="pnl-note pnl-note--warn" data-testid="planroom-share-once">{SHARE_TOKEN_ONCE}</p>
            </div>
          )}
          <div className="pnl-subhead"><span>Links to this file</span></div>
          <p className="hint" data-testid="planroom-share-count-note">{SHARE_COUNT_NOTE}</p>
          {links === null ? <p className="hint">Reading the links…</p> : links.length === 0 ? <p className="hint">None yet.</p> : (
            <ul className="pnl-list" data-testid="planroom-share-links">
              {links.map((l) => (
                <li key={l.id} className="huddle-row" data-testid="planroom-share-link" data-revoked={l.revokedAt ? "yes" : "no"}>
                  <span>
                    {`v${l.version ?? "?"} · opened ${l.accessCount} time${l.accessCount === 1 ? "" : "s"}`}
                    {l.expiresAt ? ` · expires ${formatDate(l.expiresAt)}` : " · no expiry"}
                    {l.hasPassword ? " · password" : ""}
                    {l.noDownload ? " · no download" : ""}
                    {l.revokedAt ? ` · revoked ${formatDate(l.revokedAt)}` : ""}
                  </span>
                  {!l.revokedAt ? (
                    <>
                      <button type="button" className="pnl-btn pnl-btn--sm" data-testid="planroom-share-rotate" disabled={busy} onClick={() => void rotate(l)}>Rotate</button>
                      <button type="button" className="pnl-btn pnl-btn--sm" data-testid="planroom-share-revoke" disabled={busy} onClick={() => void revoke(l.id)}>Revoke</button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {message ? <p className="pnl-note pnl-note--warn" data-testid="planroom-share-message">{message}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          {made === null ? (
            <>
              <button className="tool" onClick={onClose} disabled={busy}>Close</button>
              <button className="btn" data-testid="planroom-share-go" disabled={busy} onClick={() => void create()}>{busy ? "Making…" : "Make the link"}</button>
            </>
          ) : (
            <button className="btn" data-testid="planroom-share-done" onClick={onClose}>Done</button>
          )}
        </footer>
      </div>
    </div>
  );
}
