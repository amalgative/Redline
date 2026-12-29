import { useEffect, useState } from "react";
import { useT } from "./useT";
import {
  appendSequenceTaskRow,
  attachSequenceMedia,
  importRedlineMarkupsToSequence,
  readSequenceSheet,
  type SequenceSheetSnapshot,
} from "../ipc/sequenceClient";
import { useServerAuthStore } from "../state/serverAuthStore";
import { serverBase } from "../ipc/huddleClient";
import { useSettingsStore } from "../state/settingsStore";
import { useDocumentsStore } from "../state/documentsStore";
import { sceneOf, useSceneStore } from "../state/sceneStore";
import { buildDraftPickupPackage } from "../engine/interop/draftPickups";
import { pageSnapshotDataUrl } from "../engine/pages/pageSnapshot";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";

const LS_SEQ_LINK = "amalgative-sequence-link";

export interface SendToSequenceInitial {
  title: string;
  notes?: string;
  markupId?: string;
  page?: number;
}

interface StoredTarget {
  serverUrl: string;
  roomId: string;
  sheetId: string;
}

export function loadStoredSequenceTarget(): StoredTarget {
  try {
    const raw = localStorage.getItem(LS_SEQ_LINK);
    if (raw) {
      const p = JSON.parse(raw) as Partial<StoredTarget>;
      if (p.serverUrl || p.roomId || p.sheetId) {
        return {
          serverUrl: p.serverUrl ?? "",
          roomId: p.roomId ?? "",
          sheetId: p.sheetId ?? "",
        };
      }
    }
  } catch {
    /* ignore storage error */
  }
  return { serverUrl: "", roomId: "", sheetId: "" };
}

function loadStoredTarget(): StoredTarget {
  return loadStoredSequenceTarget();
}

export function saveStoredSequenceTarget(target: StoredTarget): void {
  try {
    localStorage.setItem(LS_SEQ_LINK, JSON.stringify(target));
  } catch {
    /* ignore storage error */
  }
}

export function tokenForSequenceServer(serverUrl: string): string {
  const clean = serverBase(serverUrl.trim() || defaultSequenceServerUrl());
  return useServerAuthStore.getState().sessions[clean]?.token ?? "";
}

export function defaultSequenceServerUrl(): string {
  const sessions = useServerAuthStore.getState().sessions;
  const firstSession = Object.keys(sessions)[0];
  if (firstSession) return firstSession;
  const collab = useSettingsStore.getState().settings.collab;
  return collab.planrooms[0]?.server || collab.huddles[0]?.server || "http://localhost:8080";
}

interface Props {
  open: boolean;
  initial: SendToSequenceInitial | null;
  onClose: () => void;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
}

export function SendToSequenceDialog({ open, initial, onClose, onDone, onError }: Props) {
  const tr = useT();
  const [serverUrl, setServerUrl] = useState("");
  const [roomId, setRoomId] = useState("");
  const [sheetId, setSheetId] = useState("");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [statusLabel, setStatusLabel] = useState("Open");
  const [snapshot, setSnapshot] = useState<SequenceSheetSnapshot | null>(null);
  const [nameColId, setNameColId] = useState("");
  const [notesColId, setNotesColId] = useState("");
  const [statusColId, setStatusColId] = useState("");
  const [pushTarget, setPushTarget] = useState<"row" | "newKanbanSheet" | "moodboard">("row");
  const [attachSnapshot, setAttachSnapshot] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const saved = loadStoredTarget();
    setServerUrl(saved.serverUrl || defaultSequenceServerUrl());
    setRoomId(saved.roomId);
    setSheetId(saved.sheetId);
    setTitle(initial?.title ?? "");
    const refPart = initial?.page !== undefined ? `Sheet page ${initial.page + 1}` : "";
    setNotes([refPart, initial?.notes].filter(Boolean).join(" — "));
    setStatusLabel("Open");
    setSnapshot(null);
    setPushTarget("row");
    setAttachSnapshot(false);
    setBusy(false);
  }, [open, initial]);

  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  const tokenForServer = () => tokenForSequenceServer(serverUrl);

  const handleLoadColumns = async () => {
    if (!serverUrl.trim() || !roomId.trim() || !sheetId.trim() || busy) return;
    setBusy(true);
    try {
      saveStoredSequenceTarget({ serverUrl: serverUrl.trim(), roomId: roomId.trim(), sheetId: sheetId.trim() });
      const snap = await readSequenceSheet(serverUrl, tokenForServer(), { roomId, sheetId });
      setSnapshot(snap);
      const taskCol = snap.columns.find((c) => /task|name|title/i.test(c.name)) ?? snap.columns[0];
      const nCol = snap.columns.find((c) => /note|desc|comment/i.test(c.name));
      const sCol = snap.columns.find((c) => /status|state/i.test(c.name));
      if (taskCol) setNameColId(taskCol.id);
      if (nCol) setNotesColId(nCol.id);
      if (sCol) setStatusColId(sCol.id);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async () => {
    const needsSheet = pushTarget === "row";
    if (!serverUrl.trim() || !title.trim() || busy) return;
    if (needsSheet && (!roomId.trim() || !sheetId.trim())) return;
    setBusy(true);
    try {
      saveStoredSequenceTarget({ serverUrl: serverUrl.trim(), roomId: roomId.trim(), sheetId: sheetId.trim() });
      const docState = useDocumentsStore.getState();
      const activeDoc = docState.documents.find((d) => d.id === docState.activeDocId) ?? null;
      const docName = activeDoc?.name ?? "document.pdf";
      const pageIdx = initial?.page ?? activeDoc?.currentPage ?? 0;

      let snapshotUrl: string | null = null;
      if (attachSnapshot && activeDoc) {
        snapshotUrl = await pageSnapshotDataUrl(activeDoc.id, pageIdx, { includeMarkups: true, scale: 1.0 });
        if (snapshotUrl && snapshotUrl.length > 1_200_000) {
          snapshotUrl = await pageSnapshotDataUrl(activeDoc.id, pageIdx, { includeMarkups: true, scale: 0.5 });
        }
      }

      if (pushTarget === "row") {
        const cells: Record<string, string | number | boolean | null> = {};
        cells[nameColId || "taskName"] = title.trim();
        if (notes.trim()) cells[notesColId || "notes"] = notes.trim();
        if (statusLabel.trim()) cells[statusColId || "status"] = statusLabel.trim();
        const added = await appendSequenceTaskRow(serverUrl, tokenForServer(), {
          roomId,
          sheetId,
          cells,
        });
        if (snapshotUrl) {
          await attachSequenceMedia(serverUrl, tokenForServer(), {
            ...(added.rowId ? { rowId: added.rowId } : {}),
            src: snapshotUrl,
            page: pageIdx + 1,
            name: `${docName} p.${pageIdx + 1}.png`,
            caption: title.trim(),
          });
        }
        onDone(`Added '${title.trim()}' to Amalgative Sequence${snapshotUrl ? " with snapshot" : ""}.`);
      } else {
        const markups = activeDoc ? sceneOf(useSceneStore.getState(), activeDoc.id).markups : [];
        const scoped = initial?.markupId
          ? markups.filter((m) => m.id === initial.markupId)
          : markups.filter((m) => m.page === pageIdx);
        const pkg = buildDraftPickupPackage(scoped.length > 0 ? scoped : markups, docName);
        const imp = await importRedlineMarkupsToSequence(serverUrl, tokenForServer(), {
          payload: JSON.stringify(pkg),
          sourceDoc: docName,
          target: pushTarget,
          sheetName: title.trim(),
        });
        if (snapshotUrl) {
          await attachSequenceMedia(serverUrl, tokenForServer(), {
            src: snapshotUrl,
            page: pageIdx + 1,
            name: `${docName} p.${pageIdx + 1}.png`,
            caption: title.trim(),
          });
        }
        const label = pushTarget === "moodboard" ? "Studio Mood Board" : "Kanban Sheet";
        const countPart = imp.imported ?? imp.created ?? pkg.count;
        onDone(`Pushed ${countPart} item${countPart === 1 ? "" : "s"} to Sequence ${label}${snapshotUrl ? " with snapshot" : ""}.`);
      }
      onClose();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const colOpts = (snapshot?.columns ?? []).map((c) => ({ value: c.id, label: c.name }));

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal"
        data-testid="send-to-sequence-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.sendSeq.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.sendSeq.title")}</strong>
          <span className="hint">Create a live schedule or punch-board task via Server MCP</span>
        </header>
        <div className="modal-body dlg-body dlg-form">
          <label className="frow">
            <span>Server URL</span>
            <input
              type="url"
              className="pnl-inp"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="https://server.example.com"
            />
          </label>
          <div className="frow">
            <span>Room &amp; Sheet</span>
            <div className="dlg-row-inline">
              <input
                type="text"
                className="pnl-inp dlg-grow"
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
                placeholder="Room / Plan Room ID"
                aria-label="Sequence room ID"
              />
              <input
                type="text"
                className="pnl-inp dlg-grow"
                value={sheetId}
                onChange={(e) => setSheetId(e.target.value)}
                placeholder="Sheet ID"
                aria-label="Sequence sheet ID"
              />
              <button
                type="button"
                className="tool"
                disabled={busy || !roomId.trim() || !sheetId.trim()}
                onClick={() => void handleLoadColumns()}
              >
                Load Columns
              </button>
            </div>
          </div>
          <label className="frow">
            <span>Task / Punch Title</span>
            <input
              type="text"
              className="pnl-inp"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Verify slab penetration & infill"
            />
          </label>
          <label className="frow">
            <span>Sheet / Context Notes</span>
            <input
              type="text"
              className="pnl-inp"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Sheet reference or field note"
            />
          </label>
          <label className="frow">
            <span>Status</span>
            <Select<string>
              value={statusLabel}
              ariaLabel="Initial task status"
              onChange={setStatusLabel}
              options={[
                { value: "Open", label: "Open" },
                { value: "In Progress", label: "In Progress" },
                { value: "For Pickup", label: "For Pickup" },
                { value: "Back-Check", label: "Ready for Back-Check" },
              ]}
            />
          </label>
          {colOpts.length > 0 && pushTarget === "row" && (
            <div className="dlg-check-grid--3">
              <Select<string> value={nameColId} ariaLabel="Title column" onChange={setNameColId} options={colOpts} />
              <Select<string> value={notesColId} ariaLabel="Notes column" onChange={setNotesColId} options={[{ value: "", label: "(auto notes)" }, ...colOpts]} />
              <Select<string> value={statusColId} ariaLabel="Status column" onChange={setStatusColId} options={[{ value: "", label: "(auto status)" }, ...colOpts]} />
            </div>
          )}
          <label className="frow">
            <span>Destination</span>
            <span data-testid="seq-push-target">
              <Select<"row" | "newKanbanSheet" | "moodboard">
                className="pnl-inp"
                ariaLabel="Sequence destination"
                value={pushTarget}
                disabled={busy}
                onChange={setPushTarget}
                options={[
                  { value: "row", label: "Sheet Row (Server MCP)" },
                  { value: "newKanbanSheet", label: "New Kanban Sheet (Desktop MCP)" },
                  { value: "moodboard", label: "Studio Mood Board (Desktop MCP)" },
                ]}
              />
            </span>
          </label>
          <div className="dlg-section">
            <label className="dlg-check">
              <input
                type="checkbox"
                data-testid="seq-attach-snapshot"
                checked={attachSnapshot}
                disabled={busy}
                onChange={(e) => setAttachSnapshot(e.target.checked)}
              />
              <span>Attach current sheet snapshot (PNG)</span>
            </label>
          </div>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !title.trim() || (pushTarget === "row" && (!roomId.trim() || !sheetId.trim()))}
            onClick={() => void handleSubmit()}
          >
            {busy ? "Sending…" : pushTarget === "row" ? "Create Task in Sequence" : "Push to Sequence"}
          </button>
        </footer>
      </div>
    </div>
  );
}
