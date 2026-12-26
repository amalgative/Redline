import { useEffect, useState } from "react";
import { useT } from "./useT";
import { newId } from "../engine/scene/markup";
import { useSettingsStore } from "../state/settingsStore";
import type { SavedHotFolder } from "../engine/settings/schema";
import { confirmAction } from "../state/confirmStore";
import { conductor } from "../engine/conductor/conductor";
import { hasTauri, pickFolder, pickSaveAnyFile, readTextFile } from "../ipc/commands";
import { hotFolderFs } from "../ipc/hotFolderFs";
import { macroBatchHost } from "../engine/batch/batchMacro";
import {
  hotFolder,
  hotFolderConfigProblem,
  startHotFolder,
  stopHotFolder,
  sweepHotFolder,
  type HotFolderLogEntry,
  type HotFolderState,
} from "../engine/batch/hotFolder";
import {
  deleteHotFolderConfig,
  parseHotFolderLogLines,
  savedHotFolderToConfig,
  savedMacroToWorkflow,
  upsertHotFolderConfig,
} from "../engine/macro/scriptLibrary";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";

interface Props {
  open: boolean;
  onClose: () => void;
  onOpenScriptManager: () => void;
}

function emptyDraft(defaultWorkflowId: string): SavedHotFolder {
  return {
    id: `hf-${newId()}`,
    name: "New Hot Folder",
    workflowId: defaultWorkflowId,
    watchPath: "",
    successPath: "",
    processedPath: "",
    errorPath: "",
    logPath: "",
    sweepMs: 10_000,
    maxBytes: 512 * 1024 * 1024,
  };
}

/**
 * Automate ▸ Hot Folders… — configure and control desktop directory-watching
 * automation daemons (`spec.md` §55.0).
 */
export function HotFoldersDialog({ open, onClose, onOpenScriptManager }: Props) {
  const tr = useT();
  const hotFolders = useSettingsStore((s) => s.settings.hotFolders);
  const savedMacros = useSettingsStore((s) => s.settings.savedMacros);
  const [selectedId, setSelectedId] = useState<string>("");
  const [draft, setDraft] = useState<SavedHotFolder | null>(null);
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const [logEntries, setLogEntries] = useState<HotFolderLogEntry[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setNotice(null);
    setLogEntries(null);
    if (hotFolders.length > 0) {
      const target = hotFolders.find((h) => h.id === selectedId) ?? hotFolders[0];
      setSelectedId(target.id);
      setDraft({ ...target });
    } else {
      setDraft(null);
    }
    const timer = setInterval(() => setTick((t) => t + 1), 1500);
    return () => clearInterval(timer);
  }, [open, hotFolders.length]);

  useModalEscape(open && !busy, onClose);
  if (!open) return null;

  const selectItem = (item: SavedHotFolder) => {
    setSelectedId(item.id);
    setDraft({ ...item });
    setLogEntries(null);
    setNotice(null);
  };

  const createNew = () => {
    const fresh = emptyDraft(savedMacros[0]?.id ?? "");
    upsertHotFolderConfig(fresh);
    setSelectedId(fresh.id);
    setDraft({ ...fresh });
    setLogEntries(null);
    setNotice(null);
  };

  const desktop = hasTauri();
  const handle = draft ? hotFolder(draft.id) : undefined;
  const liveState: HotFolderState | undefined = handle?.state;
  const linkedMacro = draft ? savedMacros.find((m) => m.id === draft.workflowId) : undefined;
  const workflow = linkedMacro ? savedMacroToWorkflow(linkedMacro) : null;
  const problem =
    draft && desktop
      ? hotFolderConfigProblem(savedHotFolderToConfig(draft), workflow, (n) => conductor.has(n))
      : null;

  const saveDraft = () => {
    if (!draft) return;
    upsertHotFolderConfig(draft);
    setNotice({ kind: "ok", text: `Saved “${draft.name}”.` });
  };

  const startWatch = () => {
    if (!draft || !workflow || problem) return;
    const host = macroBatchHost();
    if (!host) {
      setNotice({ kind: "warn", text: "Document worker host is not ready yet." });
      return;
    }
    upsertHotFolderConfig(draft);
    try {
      startHotFolder(savedHotFolderToConfig(draft), workflow, { fs: hotFolderFs, host }, (n: string) =>
        conductor.has(n),
      );
      setTick((t) => t + 1);
      setNotice({ kind: "ok", text: `Started watching “${draft.watchPath}”.` });
    } catch (e) {
      setNotice({ kind: "warn", text: e instanceof Error ? e.message : String(e) });
    }
  };

  const stopWatch = () => {
    if (!draft) return;
    stopHotFolder(draft.id);
    setTick((t) => t + 1);
    setNotice({ kind: "ok", text: `Stopped “${draft.name}”.` });
  };

  const sweepOnce = async () => {
    if (!draft || !workflow || problem || busy) return;
    const host = macroBatchHost();
    if (!host) {
      setNotice({ kind: "warn", text: "Document worker host is not ready yet." });
      return;
    }
    setBusy(true);
    setNotice(null);
    upsertHotFolderConfig(draft);
    try {
      const sweepState: HotFolderState = {
        configId: draft.id,
        workflowId: workflow.id,
        running: true,
        startedAt: Date.now(),
        sweeps: 0,
        processed: 0,
        failed: 0,
        waiting: 0,
        lastSweepAt: null,
        lastError: null,
      };
      const res = await sweepHotFolder(
        savedHotFolderToConfig(draft),
        workflow,
        { fs: hotFolderFs, host },
        sweepState,
      );
      setNotice({
        kind: res.failed > 0 ? "warn" : "ok",
        text: `Sweep complete: ${res.processed} processed, ${res.failed} failed, ${res.waiting} still copying/waiting.`,
      });
    } catch (e) {
      setNotice({ kind: "warn", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const loadLog = async () => {
    if (!draft?.logPath) return;
    try {
      const text = await readTextFile(draft.logPath);
      setLogEntries(parseHotFolderLogLines(text, 25));
    } catch (e) {
      setNotice({ kind: "warn", text: e instanceof Error ? e.message : String(e) });
    }
  };

  const removeCurrent = async () => {
    if (!draft) return;
    const ok = await confirmAction({
      message: `Delete Hot Folder configuration “${draft.name}”? (No files in your folders are deleted.)`,
      confirmLabel: "Delete",
    });
    if (!ok) return;
    if (handle) stopHotFolder(draft.id);
    deleteHotFolderConfig(draft.id);
    const remaining = hotFolders.filter((h) => h.id !== draft.id);
    if (remaining[0]) selectItem(remaining[0]);
    else setDraft(null);
  };

  const browseFolder = async (field: "watchPath" | "successPath" | "processedPath" | "errorPath") => {
    if (!draft) return;
    const picked = await pickFolder();
    if (picked) setDraft({ ...draft, [field]: picked });
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal modal-wide modal-wide--auto" role="dialog" aria-modal="true" aria-label={tr("dlg.hotFolders.title")} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.hotFolders.title")}</strong>
        </header>
        <div className="modal-body dlg-body">
          {!desktop && (
            <p className="hint warn">
              Hot Folders continuously watch local folders and move processed PDFs without overwriting — this requires the desktop app. Saved configurations are read-only on the web.
            </p>
          )}
          <div className="combine-layout">
            <div className="dlg-body">
              <div className="dlg-toolbar">
                <strong>Configurations ({hotFolders.length})</strong>
                <button className="tool" onClick={createNew} disabled={busy}>+ New</button>
              </div>
              {hotFolders.length === 0 ? (
                <p className="hint">No hot folders yet. Click + New to watch a folder and run a saved script on dropped PDFs.</p>
              ) : (
                <ol className="combine-list">
                  {hotFolders.map((item) => {
                    const st = hotFolder(item.id)?.state;
                    const active = draft?.id === item.id;
                    return (
                      <li
                        key={item.id}
                        className={`combine-row${active ? " active" : ""}`}
                        onClick={() => selectItem(item)}
                      >
                        <span className="combine-name">
                          {item.name}
                        </span>
                        <span className="dlg-foot-meta">
                          {st?.running ? `● Watching (${st.processed} ok)` : "Stopped"}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
              <div className="dlg-row-inline">
                <button className="tool" onClick={() => { onClose(); onOpenScriptManager(); }}>
                  Open Script Manager…
                </button>
              </div>
            </div>

            <div className="dlg-card">
              {!draft ? (
                <p className="hint">Select or create a Hot Folder configuration.</p>
              ) : (
                <div className="dlg-body dlg-form">
                  <label className="frow">
                    <span>Name</span>
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </label>
                  <label className="frow">
                    <span>Linked Script</span>
                    <Select<string>
                      value={draft.workflowId}
                      ariaLabel="Linked script"
                      onChange={(v) => setDraft({ ...draft, workflowId: v })}
                      options={[
                        { value: "", label: savedMacros.length ? "Choose a script…" : "No saved scripts — create one first" },
                        ...savedMacros.map((m) => ({ value: m.id, label: `${m.name} (${m.steps.length} steps)` })),
                      ]}
                    />
                  </label>

                  {(
                    [
                      ["watchPath", "Watch folder"],
                      ["successPath", "Output folder"],
                      ["processedPath", "Processed folder"],
                      ["errorPath", "Error folder"],
                    ] as const
                  ).map(([field, label]) => (
                    <label className="frow" key={field}>
                      <span>{label}</span>
                      <span className="dlg-row-inline">
                        <input
                          type="text"
                          className="dlg-grow"
                          value={draft[field]}
                          placeholder="Absolute path…"
                          onChange={(e) => setDraft({ ...draft, [field]: e.target.value })}
                        />
                        {desktop && (
                          <button type="button" className="tool" onClick={() => void browseFolder(field)}>
                            Browse…
                          </button>
                        )}
                      </span>
                    </label>
                  ))}

                  <label className="frow">
                    <span>Audit log (.jsonl)</span>
                    <span className="dlg-row-inline">
                      <input
                        type="text"
                        className="dlg-grow"
                        value={draft.logPath}
                        placeholder="Absolute path to audit .jsonl…"
                        onChange={(e) => setDraft({ ...draft, logPath: e.target.value })}
                      />
                      {desktop && (
                        <button
                          type="button"
                          className="tool"
                          onClick={() => void pickSaveAnyFile("hotfolder-audit.jsonl").then((p) => { if (p) setDraft({ ...draft, logPath: p }); })}
                        >
                          Browse…
                        </button>
                      )}
                    </span>
                  </label>

                  <label className="frow">
                    <span>Sweep interval (sec)</span>
                    <input
                      type="number"
                      className="dlg-num-sm"
                      min={1}
                      max={3600}
                      value={Math.round((draft.sweepMs || 10_000) / 1000)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          sweepMs: Math.max(1000, Math.min(3_600_000, (Number(e.target.value) || 10) * 1000)),
                        })
                      }
                    />
                  </label>

                  {problem && <p className="hint warn">{problem}</p>}
                  {liveState && (
                    <p className="hint">
                      <strong>Status:</strong> {liveState.running ? "Watching" : "Stopped"} — sweeps {liveState.sweeps}, processed {liveState.processed}, failed {liveState.failed}, waiting {liveState.waiting}
                      {liveState.lastError ? ` (error: ${liveState.lastError})` : ""}.
                    </p>
                  )}
                  {notice && <p className={`hint${notice.kind === "warn" ? " warn" : ""}`}>{notice.text}</p>}

                  <div className="dlg-row-inline--wrap">
                    <button className="tool" onClick={saveDraft} disabled={busy}>Save Config</button>
                    {desktop &&
                      (liveState?.running ? (
                        <button className="btn" onClick={stopWatch} disabled={busy}>Stop Watching</button>
                      ) : (
                        <button className="btn" onClick={startWatch} disabled={!!problem || busy}>Start Watching</button>
                      ))}
                    {desktop && (
                      <button className="tool" onClick={() => void sweepOnce()} disabled={!!problem || busy || liveState?.running}>
                        {busy ? "Sweeping…" : "Sweep Once"}
                      </button>
                    )}
                    {desktop && draft.logPath && (
                      <button className="tool" onClick={() => void loadLog()} disabled={busy}>View Log</button>
                    )}
                    <button className="tool danger" onClick={() => void removeCurrent()} disabled={busy}>Delete</button>
                  </div>

                  {logEntries && (
                    <div className="dlg-section">
                      <p className="hint"><strong>Recent Audit Log ({logEntries.length})</strong></p>
                      {logEntries.length === 0 ? (
                        <p className="hint">Log is empty or unreadable.</p>
                      ) : (
                        <div className="dlg-scroll">
                          <ul className="pnl-list">
                          {logEntries.map((e, i) => (
                            <li key={`${e.at}-${i}`}>
                              [{e.at.slice(11, 19)}] <strong>{e.event}</strong>
                              {e.input ? ` ${e.input}` : ""}
                              {e.verdict ? ` → ${e.verdict}` : ""}
                              {e.error ? ` — ${e.error}` : e.message ? ` — ${e.message}` : ""}
                            </li>
                          ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={busy}>{tr("settings.done")}</button>
        </footer>
      </div>
    </div>
  );
}
