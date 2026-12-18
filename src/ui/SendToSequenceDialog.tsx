import { useEffect, useState } from "react";
import { appendSequenceTaskRow, readSequenceSheet, type SequenceSheetSnapshot } from "../ipc/sequenceClient";
import { useServerAuthStore } from "../state/serverAuthStore";
import { serverBase } from "../ipc/huddleClient";
import { useSettingsStore } from "../state/settingsStore";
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
    if (!serverUrl.trim() || !roomId.trim() || !sheetId.trim() || !title.trim() || busy) return;
    setBusy(true);
    try {
      saveStoredSequenceTarget({ serverUrl: serverUrl.trim(), roomId: roomId.trim(), sheetId: sheetId.trim() });
      const cells: Record<string, string | number | boolean | null> = {};
      cells[nameColId || "taskName"] = title.trim();
      if (notes.trim()) cells[notesColId || "notes"] = notes.trim();
      if (statusLabel.trim()) cells[statusColId || "status"] = statusLabel.trim();
      await appendSequenceTaskRow(serverUrl, tokenForServer(), {
        roomId,
        sheetId,
        cells,
      });
      onDone(`Added '${title.trim()}' to Amalgative Sequence.`);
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
        aria-label="Send to Amalgative Sequence"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>Send to Amalgative Sequence</strong>
          <span className="hint">Create a live schedule or punch-board task via Server MCP</span>
        </header>
        <div className="modal-body" style={{ display: "grid", gap: 8 }}>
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
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 6, alignItems: "center" }}>
            <input
              type="text"
              className="pnl-inp"
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              placeholder="Room / Plan Room ID"
              aria-label="Sequence room ID"
            />
            <input
              type="text"
              className="pnl-inp"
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
          {colOpts.length > 0 && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 }}>
              <Select<string> value={nameColId} ariaLabel="Title column" onChange={setNameColId} options={colOpts} />
              <Select<string> value={notesColId} ariaLabel="Notes column" onChange={setNotesColId} options={[{ value: "", label: "(auto notes)" }, ...colOpts]} />
              <Select<string> value={statusColId} ariaLabel="Status column" onChange={setStatusColId} options={[{ value: "", label: "(auto status)" }, ...colOpts]} />
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !roomId.trim() || !sheetId.trim() || !title.trim()}
            onClick={() => void handleSubmit()}
          >
            {busy ? "Creating…" : "Create Task in Sequence"}
          </button>
        </footer>
      </div>
    </div>
  );
}
