/**
 * The Plan Room's file dialogs — `spec.md` §64.1 (add), §64.3 (check-out, check-in, break).
 *
 * ⚠⚠ Every refusal shown here is the SERVER's sentence, unedited: for a lock it names the
 * holder and since when (§64.3 — a refusal that does not generates a phone call every time).
 * ⚠ Uploads report progress per file and hash what they send (the client does both).
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { SlipSheetVisualPreview } from "../SlipSheetVisualPreview";
import { useModalEscape } from "../useModalEscape";
import { useDocumentsStore } from "../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { replaceDocumentBytes } from "../../engine/documents/registry";
import type { Markup } from "../../engine/scene/markup";
import { pickDocuments } from "../../ipc/commands";
import { classifyUploadFailure, formatUploadBytes, type UploadFailureKind } from "../../ipc/planroomClient";
import { lockModeAllowed, type LockMode, type PlanroomFileSummary } from "../../ipc/planroomProtocol";
import {
  currentPlanroomSession,
  fetchVersionBytes,
  flushFileRoom,
  refreshPlanroom,
  updatePlanroomRoomVersion,
  usePlanroomStore,
} from "../planroomSession";
import { diskSource, openDocumentSource, type UploadSource } from "../huddles/uploadToHuddle";
import { Select } from "../common/Select";
import { Toggle } from "../common/Toggle";
import { FLUSH_BEFORE_CHECKIN, LOCK_EXPLAINED, checkoutLine } from "./planroomModel";

type Row = {
  key: string;
  name: string;
  phase: "waiting" | "uploading" | "done" | "failed";
  progress: number;
  loaded?: number;
  total?: number | null;
  message?: string;
  failureKind?: UploadFailureKind;
  hint?: string;
  diagSummary?: string;
};

/** Sources from the open documents (as toggles) and from disk. */
function useSources() {
  const documents = useDocumentsStore((s) => s.documents);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [disk, setDisk] = useState<UploadSource[]>([]);
  const sources = useMemo(() => [...documents.filter((d) => picked[d.id]).map(openDocumentSource), ...disk], [documents, picked, disk]);
  const choose = async () => {
    const paths = await pickDocuments();
    setDisk((cur) => [...cur, ...paths.map(diskSource)]);
  };
  const clear = () => { setPicked({}); setDisk([]); };
  return { documents, picked, setPicked, disk, sources, choose, clear };
}

/* ── Add files (Manage) ───────────────────────────────────────────────────── */

export function AddFilesDialog({ folder, onClose }: { folder: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const src = useSources();
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const sourceOf = useMemo(() => new Map<string, UploadSource>(), []);

  useModalEscape(!busy, onClose, { capture: true });
  useEffect(() => {
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, []);

  const uploadOne = async (row: Row, s: UploadSource) => {
    const session = currentPlanroomSession();
    const set = (patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === row.key ? { ...r, ...patch } : r)));
    if (!session) { set({ phase: "failed", message: "Not in a Plan Room." }); return; }
    set({ phase: "uploading", progress: 0, loaded: 0, total: null, message: undefined, failureKind: undefined, hint: undefined });
    try {
      const bytes = await s.bytes();
      let diagSummary: string | undefined;
      const r = await session.addFile(folder, row.name, bytes, {
        ...(note.trim() ? { note: note.trim() } : {}),
        onProgress: (f, loaded, total) => set({ progress: f, loaded, total }),
        onDiagnostics: (d) => {
          const mbps = (d.throughputBps / (1024 * 1024)).toFixed(1);
          const offload = d.presignedOffloadDetected ? " · S3/R2" : "";
          const retry = d.retryCount > 0 ? ` · ${d.retryCount} retry` : "";
          diagSummary = `${d.chunkCount} ch · ${mbps} MB/s${retry}${offload}`;
        },
      });
      if (r.ok) {
        set({ phase: "done", progress: 1, diagSummary });
      } else {
        const info = classifyUploadFailure(r.status, r.message);
        set({ phase: "failed", message: r.message, failureKind: info.kind, hint: info.hint, diagSummary });
      }
    } catch (e) {
      const msg = `${row.name}: ${e instanceof Error ? e.message : String(e)}`;
      const info = classifyUploadFailure(0, msg);
      set({ phase: "failed", message: msg, failureKind: info.kind, hint: info.hint });
    }
  };

  const go = async () => {
    setBusy(true);
    const planned = src.sources.map((s) => ({ row: { key: s.key, name: s.name, phase: "waiting" as const, progress: 0 }, s }));
    for (const p of planned) sourceOf.set(p.row.key, p.s);
    setRows(planned.map((p) => p.row));
    for (const p of planned) await uploadOne(p.row, p.s);
    setBusy(false);
    void refreshPlanroom();
  };

  const retryAllFailed = async () => {
    const failedRows = rows.filter((r) => r.phase === "failed" && sourceOf.has(r.key));
    if (!failedRows.length || busy) return;
    setBusy(true);
    for (const r of failedRows) {
      const s = sourceOf.get(r.key);
      if (s) await uploadOne(r, s);
    }
    setBusy(false);
    void refreshPlanroom();
  };

  const done = rows.filter((r) => r.phase === "done").length;
  const failed = rows.filter((r) => r.phase === "failed").length;
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Add files to ${folder}`}
        data-testid="planroom-add"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>{`Add files to ${folder}`}</strong></header>
        <div className="modal-body">
          {rows.length === 0 ? (
            <>
              <div data-testid="planroom-add-docs">
                {src.documents.length === 0 && src.disk.length === 0 ? <p className="hint">No documents open. Choose files, or open some first.</p> : null}
                {src.documents.map((d) => <Toggle key={d.id} label={d.name} checked={!!src.picked[d.id]} onChange={(v) => src.setPicked((p) => ({ ...p, [d.id]: v }))} />)}
                {src.disk.map((d) => <p key={d.key} className="hint" data-testid="planroom-add-diskfile">{d.name}</p>)}
                <button type="button" className="tool" data-testid="planroom-add-choose" onClick={() => void src.choose()}>Choose files…</button>
              </div>
              <label className="frow">
                <span>Note</span>
                <input className="pnl-input" data-testid="planroom-add-note" value={note} placeholder="optional — e.g. issued for coordination" onChange={(e) => setNote(e.target.value)} />
              </label>
              <p className="hint">Each file becomes version 1. A name already in this folder is refused — rename one of them first.</p>
            </>
          ) : (
            <>
              <ul className="pnl-list" data-testid="planroom-add-uploads">
                {rows.map((r) => {
                  const byteText = r.phase === "uploading" ? formatUploadBytes(r.loaded, r.total) : "";
                  return (
                    <li key={r.key} className="huddle-row" data-testid="planroom-add-upload" data-phase={r.phase}>
                      <div className="planroom-upload-col">
                        <span>{r.name}</span>
                        {r.phase === "uploading" ? (
                          <div className="planroom-progress" aria-label={`Upload progress for ${r.name}`}>
                            <div className="planroom-progress-bar" style={{ width: `${Math.round(r.progress * 100)}%` }} />
                          </div>
                        ) : null}
                        {r.phase === "failed" && r.hint ? (
                          <span className="pnl-note err" data-testid="planroom-upload-error-hint">{r.hint}</span>
                        ) : null}
                      </div>
                      <span className="hint">
                        {r.phase === "uploading"
                          ? `${Math.round(r.progress * 100)}%${byteText ? ` · ${byteText}` : ""}`
                          : r.phase === "done"
                            ? `added as v1${r.diagSummary ? ` (${r.diagSummary})` : ""}`
                            : r.phase === "failed"
                              ? r.message
                              : "waiting"}
                      </span>
                      {r.phase === "failed" && sourceOf.get(r.key) ? (
                        <button type="button" className="tool" data-testid="planroom-add-retry" onClick={() => void uploadOne(r, sourceOf.get(r.key)!).then(() => refreshPlanroom())}>Retry</button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              <p className="hint" data-testid="planroom-add-summary">
                {failed ? `${done} of ${rows.length} added — ${failed} failed.` : done === rows.length ? `All ${rows.length} added.` : `Uploading ${done + 1} of ${rows.length}…`}
              </p>
            </>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          {rows.length === 0 ? (
            <>
              <button className="tool" onClick={onClose}>Cancel</button>
              <button className="btn" data-testid="planroom-add-go" disabled={src.sources.length === 0} onClick={() => void go()}>Add</button>
            </>
          ) : (
            <>
              {failed > 0 && !busy ? (
                <button type="button" className="tool" data-testid="planroom-add-retry-all" onClick={() => void retryAllFailed()}>
                  Retry All Failed
                </button>
              ) : null}
              <button className="btn" data-testid="planroom-add-done" disabled={busy} onClick={onClose}>Done</button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}

/* ── Check out (Markup) ───────────────────────────────────────────────────── */

export function CheckOutDialog({ file, setting, onClose }: { file: PlanroomFileSummary; setting: LockMode; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<LockMode>(setting);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useModalEscape(!busy, onClose, { capture: true });
  useEffect(() => {
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, []);
  const go = async () => {
    setBusy(true);
    setMessage(null);
    const r = await currentPlanroomSession()?.checkout(file.fileId, { mode, ...(note.trim() ? { note: note.trim() } : {}) });
    setBusy(false);
    void refreshPlanroom();
    /* ⚠ The server's sentence — it names the holder. */
    if (r && !r.ok) { setMessage(r.message); return; }
    onClose();
  };
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Check out ${file.name}`}
        data-testid="planroom-checkout"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>{`Check out ${file.name}`}</strong></header>
        <div className="modal-body">
          <label className="frow">
            <span>Lock</span>
            <Select<LockMode>
              value={mode}
              ariaLabel="Lock mode for this check-out"
              onChange={setMode}
              /* ⚠ Only as strict or stricter than the Plan Room's setting — never looser (§64.3). */
              options={(["drawing", "document"] as const).filter((m) => lockModeAllowed(setting, m)).map((m) => ({ value: m, label: m === "drawing" ? "The drawing only" : "The whole document" }))}
            />
          </label>
          <p className="hint" data-testid="planroom-checkout-explained">{LOCK_EXPLAINED[mode]}</p>
          {setting === "document" ? <p className="hint">This Plan Room locks the whole document on check-out; a check-out cannot loosen that.</p> : null}
          <label className="frow">
            <span>Note</span>
            <input className="pnl-input" data-testid="planroom-checkout-note" value={note} placeholder="optional — what you are changing" onChange={(e) => setNote(e.target.value)} />
          </label>
          <p className="hint">Everyone sees who has it and since when. Check in to publish a new version, or undo the check-out to abandon it.</p>
          {message ? <p className="pnl-note pnl-note--warn" data-testid="planroom-checkout-message">{message}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn" data-testid="planroom-checkout-go" disabled={busy} onClick={() => void go()}>{busy ? "Checking out…" : "Check out"}</button>
        </footer>
      </div>
    </div>
  );
}

/* ── Check in (the holder) ────────────────────────────────────────────────── */

export function CheckInDialog({ file, initialSlipSheet = false, onClose }: { file: PlanroomFileSummary; initialSlipSheet?: boolean; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const src = useSources();
  const roomOpen = usePlanroomStore((s) => !!s.rooms[file.fileId]);
  const [note, setNote] = useState("");
  const [slipSheet, setSlipSheet] = useState(() => initialSlipSheet && file.currentVersion >= 1);
  const [matchByLabel, setMatchByLabel] = useState(true);
  const [keepSuperseded, setKeepSuperseded] = useState(true);
  const [compare, setCompare] = useState(() => roomOpen && file.currentVersion >= 1);
  const [addClouds, setAddClouds] = useState(false);
  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose, { capture: true });
  useEffect(() => {
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, []);
  const [progress, setProgress] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [errorHint, setErrorHint] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [slipQtyDeltas, setSlipQtyDeltas] = useState<import("../../engine/measure/quantityAudit").QuantityDeltaRow[] | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewPairs, setPreviewPairs] = useState<import("../../engine/compare/slipSheetPreview").SlipSheetPair[]>([]);
  const [previewPairIdx, setPreviewPairIdx] = useState(0);
  const [previewStats, setPreviewStats] = useState<string | null>(null);
  const [previewBytes, setPreviewBytes] = useState<{ oldBytes: Uint8Array; newBytes: Uint8Array } | null>(null);
  const previewCacheRef = useRef<{
    fileId: string;
    version: number;
    incomingName: string;
    curBytes: Uint8Array;
    newBytes: Uint8Array;
    curLabels: (string | null)[];
    newLabels: (string | null)[];
    curCount: number;
    newCount: number;
  } | null>(null);
  const one = src.sources.length === 1 ? src.sources[0]! : null;
  const whole = file.checkout?.mode === "document";

  useEffect(() => {
    setPreviewOpen(false);
    setPreviewPairs([]);
    setPreviewStats(null);
    setPreviewBytes(null);
    previewCacheRef.current = null;
  }, [one?.name, matchByLabel, slipSheet]);

  useEffect(() => {
    if (!previewOpen || !slipSheet || !one || file.currentVersion < 1) return;
    let cancelled = false;
    setPreviewBusy(true);
    setPreviewStats(null);
    void (async () => {
      try {
        let cached = previewCacheRef.current;
        if (!cached || cached.fileId !== file.fileId || cached.version !== file.currentVersion || cached.incomingName !== one.name) {
          const [cur, incomingBytes, { PDFDocument }, { readPdfPageLabels }] = await Promise.all([
            fetchVersionBytes(file.fileId, file.currentVersion, file.pdfHash),
            one.bytes(),
            import("pdf-lib"),
            import("../../engine/batch/batchSlipSheet"),
          ]);
          if (cancelled) return;
          if (!cur.ok) {
            setPreviewStats(`Could not load v${file.currentVersion}: ${cur.message}`);
            return;
          }
          const [origDoc, revDoc] = await Promise.all([
            PDFDocument.load(cur.bytes, { updateMetadata: false, ignoreEncryption: true }),
            PDFDocument.load(incomingBytes, { updateMetadata: false, ignoreEncryption: true }),
          ]);
          if (cancelled) return;
          cached = {
            fileId: file.fileId,
            version: file.currentVersion,
            incomingName: one.name,
            curBytes: cur.bytes,
            newBytes: incomingBytes,
            curLabels: readPdfPageLabels(origDoc),
            newLabels: readPdfPageLabels(revDoc),
            curCount: origDoc.getPageCount(),
            newCount: revDoc.getPageCount(),
          };
          previewCacheRef.current = cached;
        }
        if (!cached) return;
        const { planSlipSheetPairs } = await import("../../engine/compare/slipSheetPreview");
        const plan = planSlipSheetPairs(cached.curLabels, cached.curCount, cached.newLabels, cached.newCount, matchByLabel);
        if (cancelled) return;
        setPreviewPairs(plan.pairs);
        if (!plan.pairs.length) {
          setPreviewStats("No matching pages found to preview.");
          setPreviewBytes(null);
          return;
        }
        setPreviewBytes({ oldBytes: cached.curBytes, newBytes: cached.newBytes });
      } catch (e) {
        if (!cancelled) setPreviewStats(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setPreviewBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [previewOpen, slipSheet, one, file.fileId, file.currentVersion, file.pdfHash, matchByLabel]);

  const go = async () => {
    const session = currentPlanroomSession();
    if (!session || !one) return;
    setBusy(true);
    setMessage(null);
    /* ⚠⚠ Under a whole-document lock, the holder's markups reach the room BEFORE the check-in
       (PLANROOM.md §10) — the check-in carries only the PDF, and after it the lock is gone. */
    setProgress("Sending your markups to the Plan Room…");
    const flushed = await flushFileRoom(file.fileId);
    if (!flushed.ok && whole) { setBusy(false); setProgress(null); setMessage(flushed.message); return; }
    try {
      const incomingBytes = await one.bytes();
      let bytes = incomingBytes;
      let slipNote = "";
      if (slipSheet && file.currentVersion >= 1) {
        setProgress(`Preparing slip-sheet against v${file.currentVersion}…`);
        const cur = await fetchVersionBytes(file.fileId, file.currentVersion, file.pdfHash);
        if (!cur.ok) {
          setProgress(null);
          setMessage(`Could not load current v${file.currentVersion} for slip-sheet: ${cur.message}`);
          return;
        }
        const [{ PDFDocument }, { readPdfPageLabels, slipSheetDocument }, { planSlipSheetPairs }] = await Promise.all([
          import("pdf-lib"),
          import("../../engine/batch/batchSlipSheet"),
          import("../../engine/compare/slipSheetPreview"),
        ]);
        const [origDoc, revDoc] = await Promise.all([
          PDFDocument.load(cur.bytes, { updateMetadata: false, ignoreEncryption: true }),
          PDFDocument.load(incomingBytes, { updateMetadata: false, ignoreEncryption: true }),
        ]);
        const origLabels = readPdfPageLabels(origDoc);
        const revLabels = readPdfPageLabels(revDoc);
        const replacement = { name: one.name, bytes: incomingBytes };
        const matched = planSlipSheetPairs(
          origLabels,
          origDoc.getPageCount(),
          revLabels,
          revDoc.getPageCount(),
          matchByLabel,
        );
        const plan: import("../../engine/batch/batchSlipSheet").PageReplacementPlan[] = matched.pairs.map((p) => ({
          targetPage: p.curPage,
          replacement,
          replacementPage: p.newPage,
        }));
        if (plan.length > 0) {
          const out = await slipSheetDocument(cur.bytes, plan, {
            keepSuperseded,
            preserveMarkups: true,
          });
          bytes = out.bytes;
          setSlipQtyDeltas(out.quantityDelta?.length ? out.quantityDelta : null);
          slipNote = `Slip-sheeted ${out.replaced} sheet${out.replaced === 1 ? "" : "s"} (${out.kept} kept${out.supersededAdded ? `, ${out.supersededAdded} SUPERSEDED` : ""}).`;
        }
      }
      const combinedNote = [note.trim(), slipNote].filter(Boolean).join(" · ");
      setErrorHint(null);
      setUploadPct(0);
      setProgress("Uploading 0%");
      const r = await session.checkin(file.fileId, bytes, {
        ...(combinedNote ? { note: combinedNote } : {}),
        onProgress: (f, loaded, total) => {
          setUploadPct(f);
          const byteText = formatUploadBytes(loaded, total);
          setProgress(`Uploading ${Math.round(f * 100)}%${byteText ? ` (${byteText})` : ""}`);
        },
      });
      setUploadPct(null);
      if (!r.ok) {
        setProgress(null);
        setMessage(r.message);
        setErrorHint(classifyUploadFailure(r.status, r.message).hint);
        return;
      }
      if (r.value.unchanged) {
        setProgress(null);
        setResult("Those are the same bytes as the current version, so no version was made. The check-out is released.");
        return;
      }

      const nextVersion = r.value.version ?? file.currentVersion + 1;
      const room = usePlanroomStore.getState().rooms[file.fileId];
      if (!room) {
        setProgress(null);
        setResult(`Checked in as v${nextVersion}. The check-out is released.`);
        return;
      }

      setProgress(`Slip-sheeting open copy to v${nextVersion}…`);
      await replaceDocumentBytes(room.localDocId, bytes.slice().buffer as ArrayBuffer);
      updatePlanroomRoomVersion(file.fileId, nextVersion);

      if (!compare || file.currentVersion < 1) {
        setProgress(null);
        setResult(`Checked in as v${nextVersion} and slip-sheeted open copy. The check-out is released.`);
        return;
      }

      try {
        setProgress(`Comparing v${file.currentVersion} and v${nextVersion}…`);
        const prev = await fetchVersionBytes(file.fileId, file.currentVersion, file.pdfHash);
        if (!prev.ok) {
          setProgress(null);
          setResult(
            `Checked in as v${nextVersion} and slip-sheeted open copy (compare skipped: ${prev.message}). The check-out is released.`,
          );
          return;
        }
        const [{ bytesSource }, { runCompare }, { analyzeCheckinImpact, buildAffectedMarkupPatches, describeCheckinImpact }] =
          await Promise.all([
            import("../../engine/compare/rasterSource"),
            import("../../engine/compare/compareRun"),
            import("../../engine/planroom/checkinCompare"),
          ]);
        const orig = await bytesSource(prev.bytes);
        const rev = await bytesSource(bytes);
        let summary;
        try {
          const count = Math.min(orig.pageCount, rev.pageCount);
          const pages = Array.from({ length: count }, (_, i) => ({ original: i, revised: i }));
          summary = await new Promise<import("../../engine/compare/compareRun").CompareSummary>((resolve) => {
            runCompare(
              {
                original: orig,
                revised: rev,
                pages,
                author: session.identity || "Plan Room",
              },
              {
                onProgress: (done, total) => setProgress(`Comparing page ${Math.min(done + 1, total)} of ${total}…`),
                onDone: resolve,
              },
            );
          });
        } finally {
          orig.dispose();
          rev.dispose();
        }
        const sceneState = useSceneStore.getState();
        const existingMarkups = sceneOf(sceneState, room.localDocId).markups;
        const vLabel = `v${nextVersion}`;
        const impact = analyzeCheckinImpact(summary, existingMarkups, { versionLabel: vLabel });
        const patches = buildAffectedMarkupPatches(existingMarkups, impact.affected, vLabel);
        const byId = new Map(existingMarkups.map((m) => [m.id, m]));
        for (const p of patches) {
          const cur = byId.get(p.id);
          if (cur) sceneState.replaceMarkup(room.localDocId, { ...cur, ...p.patch } as Markup);
        }
        let cloudsAdded = 0;
        if (addClouds && impact.clouds.length > 0) {
          sceneState.insertMarkups(room.localDocId, impact.clouds);
          cloudsAdded = impact.clouds.length;
        }
        setProgress(null);
        setResult(
          describeCheckinImpact(impact, {
            version: nextVersion,
            slipSheeted: true,
            flaggedCount: patches.length,
            cloudsAdded,
          }),
        );
      } catch (cmpErr) {
        setProgress(null);
        const reason = cmpErr instanceof Error ? cmpErr.message : String(cmpErr);
        setResult(
          `Checked in as v${nextVersion} and slip-sheeted open copy (compare unavailable: ${reason}). The check-out is released.`,
        );
      }
    } catch (e) {
      setProgress(null);
      setMessage(`${one.name}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
      void refreshPlanroom();
    }
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Check in ${file.name}`}
        data-testid="planroom-checkin"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>{`Check in ${file.name}`}</strong></header>
        {result === null ? (
          <div className="modal-body">
            <p className="hint">Choose the new PDF — a file on disk, or a document open here. It becomes the next version, v{file.currentVersion + 1}.</p>
            <div data-testid="planroom-checkin-docs">
              {src.documents.map((d) => <Toggle key={d.id} label={d.name} checked={!!src.picked[d.id]} onChange={(v) => src.setPicked((p) => ({ ...(v ? {} : p), [d.id]: v }))} />)}
              {src.disk.map((d) => <p key={d.key} className="hint" data-testid="planroom-checkin-diskfile">{d.name}</p>)}
              <button type="button" className="tool" data-testid="planroom-checkin-choose" onClick={() => { src.clear(); void src.choose(); }}>Choose the new PDF…</button>
            </div>
            {src.sources.length > 1 ? <p className="pnl-note pnl-note--warn">Choose ONE PDF — a check-in is one new version of one file.</p> : null}
            <label className="frow">
              <span>Note</span>
              <input className="pnl-input" data-testid="planroom-checkin-note" value={note} placeholder="what changed" onChange={(e) => setNote(e.target.value)} />
            </label>
            {file.currentVersion >= 1 ? (
              <>
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    data-testid="planroom-checkin-slipsheet"
                    checked={slipSheet}
                    disabled={busy}
                    onChange={(e) => setSlipSheet(e.target.checked)}
                  />
                  {`Slip-Sheet revision onto v${file.currentVersion} (preserve markups & unaffected sheets)`}
                </label>
                {slipSheet ? (
                  <>
                    <label className="pnl-check">
                      <input
                        type="checkbox"
                        checked={matchByLabel}
                        disabled={busy}
                        onChange={(e) => setMatchByLabel(e.target.checked)}
                      />
                      Match sheets by page label (fallback to page number)
                    </label>
                    <label className="pnl-check">
                      <input
                        type="checkbox"
                        checked={keepSuperseded}
                        disabled={busy}
                        onChange={(e) => setKeepSuperseded(e.target.checked)}
                      />
                      Keep replaced sheets marked SUPERSEDED
                    </label>
                    {one ? (
                      <div className="slipsheet-preview-box">
                        <div className="slipsheet-preview-head">
                          <button
                            type="button"
                            className="tool"
                            disabled={busy}
                            data-testid="planroom-checkin-preview-diff"
                            onClick={() => setPreviewOpen((v) => !v)}
                          >
                            {previewOpen ? "Hide Visual Diff" : "Preview Visual Diff…"}
                          </button>
                          {previewOpen && previewPairs.length > 0 && (
                            <>
                              <button
                                type="button"
                                className="tool"
                                disabled={previewBusy || previewPairIdx <= 0}
                                onClick={() => setPreviewPairIdx((i) => Math.max(0, i - 1))}
                              >
                                Prev
                              </button>
                              <span className="hint">{previewPairIdx + 1}/{previewPairs.length}</span>
                              <button
                                type="button"
                                className="tool"
                                disabled={previewBusy || previewPairIdx >= previewPairs.length - 1}
                                onClick={() => setPreviewPairIdx((i) => Math.min(previewPairs.length - 1, i + 1))}
                              >
                                Next
                              </button>
                            </>
                          )}
                        </div>
                        {previewOpen && (
                          previewBusy ? (
                            <p className="hint">Loading sheets…</p>
                          ) : previewStats ? (
                            <p className="hint">{previewStats}</p>
                          ) : previewBytes && previewPairs.length > 0 ? (() => {
                            const pair = previewPairs[Math.min(previewPairIdx, previewPairs.length - 1)]!;
                            return (
                              <SlipSheetVisualPreview
                                oldBytes={previewBytes.oldBytes}
                                newBytes={previewBytes.newBytes}
                                oldPage={pair.curPage}
                                newPage={pair.newPage}
                                oldLabel={pair.curLabel}
                                newLabel={pair.newLabel}
                                testIdPrefix="slipsheet"
                              />
                            );
                          })() : null
                        )}
                      </div>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
            {roomOpen && file.currentVersion >= 1 ? (
              <>
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    data-testid="planroom-checkin-compare"
                    checked={compare}
                    disabled={busy}
                    onChange={(e) => setCompare(e.target.checked)}
                  />
                  {`Compare with v${file.currentVersion} & flag markups over changed areas`}
                </label>
                {compare ? (
                  <label className="pnl-check">
                    <input
                      type="checkbox"
                      data-testid="planroom-checkin-clouds"
                      checked={addClouds}
                      disabled={busy}
                      onChange={(e) => setAddClouds(e.target.checked)}
                    />
                    Add revision clouds for changed regions
                  </label>
                ) : null}
              </>
            ) : null}
            {whole ? <p className="hint" data-testid="planroom-checkin-flush-note">{FLUSH_BEFORE_CHECKIN}</p> : null}
            {progress ? (
              <div className="planroom-upload-col">
                <p className="hint" data-testid="planroom-checkin-progress">{progress}</p>
                {uploadPct !== null ? (
                  <div className="planroom-progress">
                    <div className="planroom-progress-bar" style={{ width: `${Math.round(uploadPct * 100)}%` }} />
                  </div>
                ) : null}
              </div>
            ) : null}
            {message ? <p className="pnl-note pnl-note--warn" data-testid="planroom-checkin-message">{message}</p> : null}
            {errorHint ? <p className="pnl-note err" data-testid="planroom-upload-error-hint">{errorHint}</p> : null}
          </div>
        ) : (
          <div className="modal-body">
            <p data-testid="planroom-checkin-result">{result}</p>
            {slipQtyDeltas && slipQtyDeltas.length > 0 ? (
              <div className="pnl-section" data-testid="slipsheet-qty-delta">
                <div className="pnl-subhead">Quantity Delta ({slipQtyDeltas.length})</div>
                <ul className="pnl-list">
                  {slipQtyDeltas.slice(0, 10).map((d) => (
                    <li key={d.key}>
                      {d.subject}: {d.beforeQty} → {d.afterQty} {d.unit} ({d.delta >= 0 ? "+" : ""}{d.delta}, {d.status})
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
        <footer className="modal-foot">
          <span className="spacer" />
          {result === null ? (
            <>
              <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
              <button className="btn" data-testid="planroom-checkin-go" disabled={busy || !one} onClick={() => void go()}>{busy ? "Checking in…" : "Check in"}</button>
            </>
          ) : (
            <button className="btn" data-testid="planroom-checkin-done" onClick={onClose}>Done</button>
          )}
        </footer>
      </div>
    </div>
  );
}

/* ── Break a check-out (host) ─────────────────────────────────────────────── */

/**
 * ⚠⚠ TWO steps, the server's: the warning is ASKED FOR and shown before anything is broken,
 * and the confirm names the holder that warning named — a lock that changed hands meanwhile is
 * refused rather than broken blind (PLANROOM.md §9.1).
 */
export function BreakLockDialog({ file, onClose }: { file: PlanroomFileSummary; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [preview, setPreview] = useState<{ holder: string; line: string; warning: string } | null>(null);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  useModalEscape(!(busy && preview !== null), onClose, { capture: true });
  useEffect(() => {
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, []);
  useEffect(() => {
    let live = true;
    void currentPlanroomSession()?.breakPreview(file.fileId).then((r) => {
      if (!live) return;
      setBusy(false);
      if (!r.ok) { setMessage(r.message); return; }
      setPreview({ holder: r.value.checkout.holder, line: checkoutLine(r.value.checkout), warning: r.value.warning });
    });
    return () => { live = false; };
  }, [file.fileId]);
  const go = async () => {
    if (!preview) return;
    setBusy(true);
    const r = await currentPlanroomSession()?.breakCheckout(file.fileId, preview.holder);
    setBusy(false);
    void refreshPlanroom();
    if (r && !r.ok) { setMessage(r.message); setPreview(null); return; }
    onClose();
  };
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Break the check-out of ${file.name}`}
        data-testid="planroom-break"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>{`Break the check-out of ${file.name}`}</strong></header>
        <div className="modal-body">
          {preview ? (
            <>
              <p data-testid="planroom-break-holder">{preview.line}</p>
              <p className="pnl-note pnl-note--warn" data-testid="planroom-break-warning">{preview.warning}</p>
              <p className="hint">A lock never runs out on its own; breaking it is deliberate, and it is recorded with your name.</p>
            </>
          ) : busy ? <p className="hint">Asking the server who holds it…</p> : null}
          {message ? <p className="pnl-note pnl-note--warn" data-testid="planroom-break-message">{message}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy && preview !== null}>Cancel</button>
          <button className="btn" data-testid="planroom-break-go" disabled={busy || !preview} onClick={() => void go()}>{preview ? `Break ${preview.holder}'s check-out` : "Break"}</button>
        </footer>
      </div>
    </div>
  );
}

/* ── One line of text: a new folder, a rename, a move ─────────────────────── */

export function PlanroomPromptDialog(a: {
  title: string; label: string; initial: string; go: string; hint?: string; testid: string;
  onSubmit: (value: string) => Promise<string | null>; onClose: () => void;
}) {
  const [value, setValue] = useState(a.initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useModalEscape(!busy, a.onClose, { capture: true });
  const submit = async () => {
    setBusy(true);
    setMessage(null);
    const err = await a.onSubmit(value.trim());
    setBusy(false);
    if (err) { setMessage(err); return; }
    void refreshPlanroom();
    a.onClose();
  };
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : a.onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={a.title}
        data-testid={a.testid}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>{a.title}</strong></header>
        <div className="modal-body">
          <label className="frow">
            <span>{a.label}</span>
            <input className="pnl-input" data-testid={`${a.testid}-input`} autoFocus value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && value.trim()) void submit(); }} />
          </label>
          {a.hint ? <p className="hint">{a.hint}</p> : null}
          {message ? <p className="pnl-note pnl-note--warn" data-testid={`${a.testid}-message`}>{message}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={a.onClose} disabled={busy}>Cancel</button>
          <button className="btn" data-testid={`${a.testid}-go`} disabled={busy || !value.trim()} onClick={() => void submit()}>{a.go}</button>
        </footer>
      </div>
    </div>
  );
}

export function MoveFileDialog({
  file,
  folders,
  onSubmit,
  onClose,
}: {
  file: PlanroomFileSummary;
  folders: readonly string[];
  onSubmit: (folder: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [folder, setFolder] = useState(file.folder);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useModalEscape(!busy, onClose, { capture: true });
  useEffect(() => {
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, []);
  const options = [...new Set(["/", ...folders])].sort((a, b) => a.localeCompare(b));
  const submit = async () => {
    setBusy(true);
    setMessage(null);
    const err = await onSubmit(folder);
    setBusy(false);
    if (err) { setMessage(err); return; }
    void refreshPlanroom();
    onClose();
  };
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Move ${file.name}`}
        data-testid="planroom-move"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>{`Move ${file.name}`}</strong></header>
        <div className="modal-body">
          <label className="frow">
            <span>To folder</span>
            <Select<string>
              value={folder}
              ariaLabel="Destination folder"
              onChange={setFolder}
              options={options.map((p) => ({ value: p, label: p === "/" ? "Root (/)" : p }))}
            />
          </label>
          {message ? <p className="pnl-note pnl-note--warn" data-testid="planroom-move-message">{message}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn" data-testid="planroom-move-go" disabled={busy || folder === file.folder} onClick={() => void submit()}>Move</button>
        </footer>
      </div>
    </div>
  );
}

export function MoveFolderDialog({
  path,
  folders,
  onSubmit,
  onClose,
}: {
  path: string;
  folders: readonly string[];
  onSubmit: (to: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const slash = path.lastIndexOf("/");
  const initialParent = slash <= 0 ? "/" : path.slice(0, slash);
  const initialName = slash >= 0 ? path.slice(slash + 1) : path;
  const [parent, setParent] = useState(initialParent);
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useModalEscape(!busy, onClose, { capture: true });
  const parentOptions = [...new Set(["/", ...folders])]
    .filter((p) => p !== path && !p.startsWith(`${path}/`))
    .sort((a, b) => a.localeCompare(b));
  const cleanName = name.trim().replace(/^\/+|\/+$/g, "");
  const dest = `${parent === "/" ? "" : parent}/${cleanName}`;
  const submit = async () => {
    if (!cleanName) return;
    setBusy(true);
    setMessage(null);
    const err = await onSubmit(dest);
    setBusy(false);
    if (err) { setMessage(err); return; }
    void refreshPlanroom();
    onClose();
  };
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Rename or move ${path}`}
        data-testid="planroom-movefolder"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>{`Rename or move ${path}`}</strong></header>
        <div className="modal-body">
          <label className="frow">
            <span>Parent folder</span>
            <Select<string>
              value={parent}
              ariaLabel="Parent folder"
              onChange={setParent}
              options={parentOptions.map((p) => ({ value: p, label: p === "/" ? "Root (/)" : p }))}
            />
          </label>
          <label className="frow">
            <span>Folder name</span>
            <input
              className="pnl-input"
              data-testid="planroom-movefolder-input"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && cleanName && dest !== path) void submit();
              }}
            />
          </label>
          {message ? <p className="pnl-note pnl-note--warn" data-testid="planroom-movefolder-message">{message}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn" data-testid="planroom-movefolder-go" disabled={busy || !cleanName || dest === path} onClick={() => void submit()}>Move</button>
        </footer>
      </div>
    </div>
  );
}

