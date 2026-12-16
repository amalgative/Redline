/**
 * Huddles ▸ a finished Huddle ▸ Downloads — `spec.md` §63.8. Every attendee, either form
 * of every document, and the report; produced on THIS computer from the round's final
 * markups (`downloadRun.ts`), so the flattened form is there even when the host did not
 * make one.
 *
 * ⚠ The delete date is said here too — §63.8: "every download page says the date plainly".
 */

import { useEffect, useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { produceHuddleArchive } from "../../engine/huddle/archive";
import { pickSaveAnyFile, pickSavePdf, writeFileBytes } from "../../ipc/commands";
import type { HuddleSession } from "../../ipc/huddleClient";
import { mayTake, type HuddleRole, type HuddleStateFrame } from "../../ipc/huddleProtocol";
import { produceDownload, type DownloadWhat } from "./downloadRun";
import { formatDay } from "./huddlesModel";
import { useModalEscape } from "../useModalEscape";

const keyOf = (w: DownloadWhat) => (w.kind === "document" ? `${w.docId}:${w.form}` : `report:${w.format}`);

export function HuddleDownloadsDialog({ session, huddle, onClose }: { session: HuddleSession; huddle: HuddleStateFrame; onClose: () => void }) {
  useModalEscape(true, onClose);
  const units = useSettingsStore((s) => s.settings.units);
  const [status, setStatus] = useState<Record<string, string>>({});
  const [links, setLinks] = useState<{ id: string; recipient: string | null; round: number | null; artifact: string | null; accessCount: number; revokedAt: number | null }[] | null>(null);
  const [linkMsg, setLinkMsg] = useState<string | null>(null);
  const [rotatedUrl, setRotatedUrl] = useState<string | null>(null);
  const canManageLinks = mayTake(huddle.role as HuddleRole, "finish");
  const docs = huddle.documents.filter((d) => d.status !== "removed").sort((a, b) => a.position - b.position);

  const loadLinks = async () => {
    if (!canManageLinks) return;
    const r = await session.listLinks();
    if (r.ok) setLinks(r.value.links);
    else if (r.status !== 403) setLinkMsg(r.message);
  };
  useEffect(() => {
    void loadLinks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [huddle.huddleId, canManageLinks]);

  const revokeDownloadLink = async (id: string) => {
    setLinkMsg(null);
    const r = await session.revokeLink(id);
    if (!r.ok) { setLinkMsg(r.message); return; }
    void loadLinks();
  };

  const rotateDownloadLink = async (l: { id: string; recipient: string | null; round: number | null; artifact: string | null }) => {
    if (!l.recipient) {
      setLinkMsg("Only recipient-addressed download links can be rotated.");
      return;
    }
    setLinkMsg(null);
    setRotatedUrl(null);
    const rev = await session.revokeLink(l.id);
    if (!rev.ok) { setLinkMsg(rev.message); return; }
    const minted = await session.mintLinks({
      recipients: [l.recipient],
      ...(l.round ? { round: l.round } : {}),
      ...(l.artifact ? { artifacts: [l.artifact] } : {}),
      send: false,
    });
    if (!minted.ok) {
      setLinkMsg(minted.message);
      void loadLinks();
      return;
    }
    const created = minted.value.links[0];
    if (created) {
      const url = created.url ?? `${session.base}${created.path}`;
      setRotatedUrl(url);
    }
    void loadLinks();
  };

  const get = async (what: DownloadWhat) => {
    const key = keyOf(what);
    setStatus((s) => ({ ...s, [key]: "producing…" }));
    const out = await produceDownload(session, huddle, what, {
      units, generated: new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short" }).format(Date.now()),
    }, produceHuddleArchive).catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    if (!out.ok) { setStatus((s) => ({ ...s, [key]: out.message })); return; }
    const path = out.mime === "application/pdf" ? await pickSavePdf(out.name) : await pickSaveAnyFile(out.name);
    if (!path) { setStatus((s) => ({ ...s, [key]: "" })); return; }
    try {
      await writeFileBytes(path, out.bytes, out.mime);
      setStatus((s) => ({ ...s, [key]: "saved" }));
    } catch (e) {
      setStatus((s) => ({ ...s, [key]: `could not be saved: ${e instanceof Error ? e.message : String(e)}` }));
    }
  };

  const button = (what: DownloadWhat, label: string) => (
    <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-dl" data-what={keyOf(what)} disabled={status[keyOf(what)] === "producing…"} onClick={() => void get(what)}>{label}</button>
  );
  const note = (what: DownloadWhat) => (status[keyOf(what)] ? <span className="hint" data-testid="huddle-dl-status" data-what={keyOf(what)}>{status[keyOf(what)]}</span> : null);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Downloads — ${huddle.title}`} data-testid="huddle-downloads" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>{`Downloads — ${huddle.title}, round ${huddle.round}`}</strong></header>
        <div className="modal-body">
          <p className="hint" data-testid="huddle-dl-date">
            {huddle.purgeAt ? `Downloads stop working on ${formatDay(huddle.purgeAt)}.` : "Kept until the host deletes it."}
          </p>
          <ul className="pnl-list">
            {docs.map((d) => {
              const a: DownloadWhat = { kind: "document", docId: d.docId, form: "annotated" };
              const f: DownloadWhat = { kind: "document", docId: d.docId, form: "flattened" };
              return (
                <li key={d.docId} className="huddle-row" data-testid="huddle-dl-row" data-doc={d.docId}>
                  <span>{d.name}</span>
                  {button(a, "With editable markups")}
                  {button(f, "Flattened")}
                  {note(a)}{note(f)}
                </li>
              );
            })}
            <li className="huddle-row" data-testid="huddle-dl-row" data-doc="report">
              <span title="Every markup in every document">Markup report</span>
              {button({ kind: "report", format: "csv" }, "CSV")}
              {button({ kind: "report", format: "pdf" }, "PDF")}
              {note({ kind: "report", format: "csv" })}{note({ kind: "report", format: "pdf" })}
            </li>
          </ul>
          {canManageLinks && links !== null && (
            <>
              <div className="pnl-subhead" style={{ marginTop: 10 }}><span>Published Download Links</span></div>
              {rotatedUrl && (
                <div className="pnl-note" data-testid="huddle-dl-rotated">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <code>{rotatedUrl}</code>
                    <button type="button" className="tool" onClick={() => void navigator.clipboard?.writeText(rotatedUrl)}>Copy</button>
                  </div>
                </div>
              )}
              {links.length === 0 ? (
                <p className="hint">No published download links yet.</p>
              ) : (
                <ul className="pnl-list" data-testid="huddle-dl-links">
                  {links.map((l) => (
                    <li key={l.id} className="huddle-row" data-revoked={l.revokedAt ? "yes" : "no"}>
                      <span>
                        {[
                          l.recipient ?? "Link",
                          l.artifact ?? "artifact",
                          l.round ? `round ${l.round}` : null,
                          `opened ${l.accessCount}×`,
                          l.revokedAt ? `revoked ${formatDay(l.revokedAt)}` : null,
                        ].filter(Boolean).join(" · ")}
                      </span>
                      {!l.revokedAt && (
                        <>
                          {l.recipient && (
                            <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-dl-rotate" onClick={() => void rotateDownloadLink(l)}>
                              Rotate
                            </button>
                          )}
                          <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-dl-revoke" onClick={() => void revokeDownloadLink(l.id)}>
                            Revoke
                          </button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {linkMsg ? <p className="pnl-note pnl-note--warn">{linkMsg}</p> : null}
            </>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="btn" data-testid="huddle-dl-close" onClick={onClose}>Done</button>
        </footer>
      </div>
    </div>
  );
}
