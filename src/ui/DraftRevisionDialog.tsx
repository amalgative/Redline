import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { PDFDocument } from "pdf-lib";
import { SlipSheetVisualPreview } from "./SlipSheetVisualPreview";
import { useModalEscape } from "./useModalEscape";
import { readDraftPlotPdfMeta } from "../engine/interop/draftPdfMeta";
import {
  detectIncomingDraftRevision,
  planDraftRevisionRoundTrip,
} from "../engine/interop/draftRevisionPipeline";
import { docRegistry, replaceDocumentBytes } from "../engine/documents/registry";
import { useDocumentsStore } from "../state/documentsStore";
import { EMPTY_SCENE, useSceneStore } from "../state/sceneStore";
import { currentAuthor } from "../state/authorStore";
import { AddMarkupsCommand } from "../engine/commands/markupCommands";
import { history as cmdHistory } from "../engine/commands/history";

interface Props {
  open: boolean;
  initialBytes?: Uint8Array | null;
  initialName?: string | null;
  onDone: (message: string) => void;
  onClose: () => void;
}

/**
 * Automated Draft Revision Round-Trip dialog (`Track F2`).
 * Opens incoming Draft-plotted PDF revisions directly in Swipe diff mode,
 * previews sheet calibration metadata, migrates markups across geometry changes,
 * queues open pickups for Back-Check, and flags overlapping diff conflicts.
 */
export function DraftRevisionDialog({ open, initialBytes = null, initialName = null, onDone, onClose }: Props) {
  const tr = useT();
  const activeDoc = useDocumentsStore((s) => s.getActive());
  const docId = activeDoc?.id ?? null;
  const markups = useSceneStore((s) => (docId ? s.scenes[docId]?.markups : undefined) ?? EMPTY_SCENE.markups);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [newBytes, setNewBytes] = useState<Uint8Array | null>(initialBytes);
  const [newName, setNewName] = useState<string>(initialName ?? "");
  const [revisionLabel, setRevisionLabel] = useState("Rev B");
  const [migrateMarkups, setMigrateMarkups] = useState(true);
  const [queueBackChecks, setQueueBackChecks] = useState(true);
  const [flagConflicts, setFlagConflicts] = useState(true);
  const [draftMetaText, setDraftMetaText] = useState<string | null>(null);
  const [oldPageSize, setOldPageSize] = useState<{ width: number; height: number }>({ width: 612, height: 792 });
  const [newPageSize, setNewPageSize] = useState<{ width: number; height: number }>({ width: 612, height: 792 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useModalEscape(open && !busy, onClose);

  useEffect(() => {
    if (!open) return;
    if (initialBytes) setNewBytes(initialBytes);
    if (initialName) setNewName(initialName);
  }, [open, initialBytes, initialName]);

  const oldBytes = useMemo(() => {
    if (!open || !docId) return null;
    const rt = docRegistry.get(docId);
    return rt ? new Uint8Array(rt.pdfBytes.slice(0)) : null;
  }, [open, docId]);

  useEffect(() => {
    if (!open || !oldBytes) return;
    void PDFDocument.load(oldBytes)
      .then((d) => {
        if (d.getPageCount() > 0) setOldPageSize(d.getPage(0).getSize());
      })
      .catch(() => {});
  }, [open, oldBytes]);

  useEffect(() => {
    if (!open || !newBytes) {
      setDraftMetaText(null);
      return;
    }
    void PDFDocument.load(newBytes)
      .then((d) => {
        if (d.getPageCount() > 0) setNewPageSize(d.getPage(0).getSize());
      })
      .catch(() => {});
    void readDraftPlotPdfMeta(newBytes)
      .then((meta) => {
        if (meta) {
          const sheets = meta.sheets?.length ?? 0;
          const firstSheet = meta.sheets?.[0]?.name;
          setDraftMetaText(`Draft plot v1 detected · ${sheets} sheet${sheets === 1 ? "" : "s"} · ${meta.units}${firstSheet ? ` · ${firstSheet}` : ""}`);
        } else {
          setDraftMetaText("Standard PDF revision (no embedded Draft metadata).");
        }
      })
      .catch(() => setDraftMetaText(null));
  }, [open, newBytes]);

  if (!open) return null;

  const plan = planDraftRevisionRoundTrip({
    oldMarkups: markups,
    oldPageSize,
    newPageSize,
    revisionLabel: revisionLabel.trim() || "Revised",
    author: currentAuthor() || "Reviewer",
    migrateMarkups,
    queueBackChecks,
    flagConflicts,
  });

  const handlePickFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const changed = detectIncomingDraftRevision(
      { path: activeDoc?.name ?? "", size: oldBytes?.byteLength ?? 0 },
      { path: file.name, size: bytes.byteLength },
    );
    if (!changed) {
      setDraftMetaText("Selected file matches current document size and name.");
    }
    setNewBytes(bytes);
    setNewName(file.name);
  };

  const applyRevision = async () => {
    if (!docId || !newBytes || busy) return;
    setBusy(true);
    setError(null);
    try {
      await replaceDocumentBytes(docId, newBytes);
      if (queueBackChecks && plan.backCheckQueue.length > 0) {
        cmdHistory.execute(new AddMarkupsCommand(docId, plan.backCheckQueue));
      }
      onDone(
        `Applied ${newName || revisionLabel}: ${plan.summary.migratedCount} markup(s) checked, ${plan.summary.backCheckAddedCount} back-check item(s) queued.`,
      );
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div
        className="modal modal--wide"
        data-testid="draft-revision-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.draftRev.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.draftRev.title")}</strong>
          {activeDoc ? <span className="hint">{activeDoc.name}</span> : null}
        </header>
        <div className="modal-body dlg-body dlg-form">
          <div className="sigreq-row">
            <button
              type="button"
              className="tool"
              data-testid="draft-rev-pick-file"
              onClick={() => fileRef.current?.click()}
            >
              {newName ? `Revision: ${newName}` : "Choose Revised Draft PDF…"}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,application/pdf"
              className="pnl-hidden-file"
              onChange={(e) => {
                void handlePickFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <label className="frow">
              <span>Revision Label</span>
              <input
                type="text"
                data-testid="draft-rev-label"
                value={revisionLabel}
                onChange={(e) => setRevisionLabel(e.target.value)}
              />
            </label>
          </div>
          {draftMetaText ? <p className="hint">{draftMetaText}</p> : null}

          <div className="dlg-check-grid">
            <label className="dlg-check">
              <input type="checkbox" checked={migrateMarkups} onChange={(e) => setMigrateMarkups(e.target.checked)} />
              <span>Migrate markups ({plan.summary.migratedCount})</span>
            </label>
            <label className="dlg-check">
              <input type="checkbox" checked={queueBackChecks} onChange={(e) => setQueueBackChecks(e.target.checked)} />
              <span>Queue open pickups for Back-Check ({plan.summary.openPickupCount})</span>
            </label>
            <label className="dlg-check">
              <input type="checkbox" checked={flagConflicts} onChange={(e) => setFlagConflicts(e.target.checked)} />
              <span>Flag diff-overlapping conflicts</span>
            </label>
          </div>

          <SlipSheetVisualPreview
            oldBytes={oldBytes}
            newBytes={newBytes}
            oldLabel={activeDoc?.name ?? "Current"}
            newLabel={newName || revisionLabel}
            testIdPrefix="draft-rev"
            initialMode="swipe"
          />

          {error ? <p className="err">{error}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="dlg-foot-meta">
            {plan.summary.resized ? "Page resized — auto-scaling enabled" : "Matching page size"}
          </span>
          <span className="spacer" />
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            {tr("submittal.cancel")}
          </button>
          <button
            type="button"
            className="btn"
            data-testid="draft-rev-apply"
            disabled={busy || !docId || !newBytes}
            onClick={() => void applyRevision()}
          >
            Apply Revision &amp; Queue Back-Checks
          </button>
        </footer>
      </div>
    </div>
  );
}
