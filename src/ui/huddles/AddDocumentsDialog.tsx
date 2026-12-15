/**
 * Huddles ▸ the document manager ▸ Add documents… — `spec.md` §63.5 ("add, remove, rename,
 * reorder"). Manage and the host; the server refuses anyone else.
 *
 * The same upload as Start (`uploadToHuddle.ts`): per-document progress, a Retry for one
 * that failed without re-sending the rest, and the content hash + carry-back base recorded
 * for each copy that lands. ⚠ The Huddle's own bound copies are not offered — adding a
 * Huddle document to itself would make a duplicate under a new id.
 */

import { useMemo, useRef, useState } from "react";
import { useDocumentsStore } from "../../state/documentsStore";
import { pickDocuments } from "../../ipc/commands";
import { docIdFor, type HuddleSession } from "../../ipc/huddleClient";
import type { HuddleStateFrame } from "../../ipc/huddleProtocol";
import { useHuddleStore } from "../huddleSession";
import { Toggle } from "../common/Toggle";
import { uploadSummary, type UploadRow } from "./huddlesModel";
import { diskSource, openDocumentSource, uploadToHuddle, type UploadSource } from "./uploadToHuddle";
import { useModalEscape } from "../useModalEscape";

export function AddDocumentsDialog({ session, huddle, onClose }: { session: HuddleSession; huddle: HuddleStateFrame; onClose: () => void }) {
  const documents = useDocumentsStore((s) => s.documents);
  const rooms = useHuddleStore((s) => s.rooms);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [disk, setDisk] = useState<UploadSource[]>([]);
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose);
  const sourceOf = useRef(new Map<string, UploadSource>());

  const huddleCopies = useMemo(() => new Set(Object.values(rooms).map((r) => r.localDocId)), [rooms]);
  const mine = documents.filter((d) => !huddleCopies.has(d.id));
  const sources = [...mine.filter((d) => picked[d.id]).map(openDocumentSource), ...disk];

  const setRow = (docId: string) => (patch: Partial<UploadRow>) => setRows((rs) => rs.map((r) => (r.docId === docId ? { ...r, ...patch } : r)));

  const add = async () => {
    setBusy(true);
    /* ⚠ Ids are allocated against the Huddle's EXISTING documents, so an added A-101 never
       lands on top of the one already there. */
    const taken = huddle.documents.map((d) => d.docId);
    const planned = sources.map((src) => {
      const docId = docIdFor(src.name, taken);
      taken.push(docId);
      return { row: { docId, name: src.name, phase: "waiting" as const, progress: 0 }, src };
    });
    sourceOf.current = new Map(planned.map((p) => [p.row.docId, p.src]));
    setRows(planned.map((p) => p.row));
    for (const p of planned) await uploadToHuddle(session, p.row, p.src, huddle.title, setRow(p.row.docId));
    setBusy(false);
  };

  const retry = (row: UploadRow) => {
    const src = sourceOf.current.get(row.docId);
    if (src) void uploadToHuddle(session, row, src, huddle.title, setRow(row.docId));
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Add documents to ${huddle.title}`} data-testid="huddle-add" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>{`Add documents to ${huddle.title}`}</strong></header>
        <div className="modal-body">
          {rows.length === 0 ? (
            <div data-testid="huddle-add-docs">
              {mine.length ? mine.map((d) => (
                <Toggle key={d.id} label={d.name} checked={!!picked[d.id]} onChange={(v) => setPicked((p) => ({ ...p, [d.id]: v }))} />
              )) : <p className="hint">No other documents are open.</p>}
              {disk.map((d) => <p key={d.key} className="hint" data-testid="huddle-add-diskfile">{d.name}</p>)}
              <button type="button" className="tool" data-testid="huddle-add-choose" onClick={() => void pickDocuments().then((ps) => setDisk((cur) => [...cur, ...ps.map(diskSource)]))}>Choose files…</button>
            </div>
          ) : (
            <>
              <ul className="pnl-list" data-testid="huddle-add-uploads">
                {rows.map((r) => (
                  <li key={r.docId} className="huddle-row" data-testid="huddle-add-upload" data-phase={r.phase}>
                    <span>{r.name}</span>
                    <span className="hint">{r.phase === "uploading" ? `${Math.round(r.progress * 100)}%` : r.phase === "failed" ? r.message : r.phase === "done" ? (r.message ?? "added") : "waiting"}</span>
                    {r.phase === "failed" ? <button type="button" className="tool" data-testid="huddle-add-retry" onClick={() => retry(r)}>Retry</button> : null}
                  </li>
                ))}
              </ul>
              <p className="hint" data-testid="huddle-add-summary">{uploadSummary(rows)}</p>
            </>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          {rows.length === 0 ? (
            <>
              <button className="tool" onClick={onClose}>Cancel</button>
              <button
                className="btn"
                data-testid="huddle-add-go"
                disabled={sources.length === 0}
                title={sources.length === 0 ? "Select or choose at least one PDF first" : undefined}
                onClick={() => void add()}
              >
                {`Add ${sources.length || ""}`.trim()}
              </button>
            </>
          ) : (
            <button className="btn" data-testid="huddle-add-done" disabled={busy} onClick={onClose}>Done</button>
          )}
        </footer>
      </div>
    </div>
  );
}
