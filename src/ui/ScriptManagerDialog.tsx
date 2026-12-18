import { useEffect, useState } from "react";
import { useSettingsStore } from "../state/settingsStore";
import { confirmAction } from "../state/confirmStore";
import { conductor } from "../engine/conductor/conductor";
import { pickTextFile, saveTextViaPicker } from "../ipc/commands";
import { parseMacro, unknownSteps } from "../engine/macro/macro";
import { effectStepNote, macroBatchProblem } from "../engine/batch/batchMacro";
import { daemonRefusedSteps } from "../engine/batch/hotFolder";
import {
  addMacroStep,
  deleteMacroStep,
  deleteSavedMacro,
  duplicateSavedMacro,
  moveMacroStep,
  saveMacroToLibrary,
  savedMacroToMacro,
  updateMacroStepParams,
  updateSavedMacro,
} from "../engine/macro/scriptLibrary";
import { Toggle } from "./common/Toggle";
import { useModalEscape } from "./useModalEscape";

interface Props {
  open: boolean;
  hasDoc: boolean;
  onClose: () => void;
  onRunBatch: (macroJson: string, continueOnError: boolean) => void;
}

interface RecordingStatus {
  recording: boolean;
  steps: number;
}

/**
 * Automate ▸ Script Manager… — Record, organize, inspect, reorder steps,
 * replay on the active PDF, or launch multi-PDF batch runs (`spec.md` §39).
 */
export function ScriptManagerDialog({ open, hasDoc, onClose, onRunBatch }: Props) {
  const savedMacros = useSettingsStore((s) => s.settings.savedMacros);
  const [selectedId, setSelectedId] = useState<string>("");
  const [rec, setRec] = useState<RecordingStatus>({ recording: false, steps: 0 });
  const [recName, setRecName] = useState("Recorded Script");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const actionOptions = conductor
    .list()
    .filter((a) => a.kind !== "read" && !a.name.startsWith("macro."))
    .sort((a, b) => a.name.localeCompare(b.name));
  const [newStepAction, setNewStepAction] = useState<string>(() =>
    actionOptions.some((a) => a.name === "page.rotate") ? "page.rotate" : actionOptions[0]?.name ?? "page.rotate",
  );
  const [editingStepIdx, setEditingStepIdx] = useState<number | null>(null);
  const [editingParamsJson, setEditingParamsJson] = useState<string>("{}");

  const selected = savedMacros.find((m) => m.id === selectedId) ?? savedMacros[0] ?? null;

  useEffect(() => {
    if (!open) return;
    setStatus(null);
    const refresh = () => {
      void conductor
        .dispatch("macro.recordingStatus", {})
        .then((res) => {
          if (res.ok) setRec(res.result as RecordingStatus);
        })
        .catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 1200);
    return () => clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (selected && selected.id !== selectedId) setSelectedId(selected.id);
  }, [selected, selectedId]);

  useModalEscape(open && !busy, onClose);
  if (!open) return null;

  const startRecording = async () => {
    setStatus(null);
    try {
      const res = await conductor.dispatch("macro.startRecording", {});
      if (!res.ok) {
        setStatus({ kind: "warn", text: res.error });
        return;
      }
      setRec({ recording: true, steps: 0 });
      setStatus({
        kind: "ok",
        text: "Recording started. Close this dialog while performing edits on the drawing, then reopen Script Manager to Stop & Save.",
      });
    } catch (e) {
      setStatus({ kind: "warn", text: e instanceof Error ? e.message : String(e) });
    }
  };

  const stopRecording = async (discard: boolean) => {
    setStatus(null);
    try {
      const disp = await conductor.dispatch("macro.finishRecording", {
        ...(discard ? { discard: true } : { name: recName.trim() || "Recorded Script" }),
      });
      if (!disp.ok) {
        setStatus({ kind: "warn", text: disp.error });
        return;
      }
      const res = disp.result as { macro?: string; discarded?: boolean; steps?: number };
      setRec({ recording: false, steps: 0 });
      if (discard || !res.macro) {
        setStatus({ kind: "ok", text: "Recording discarded." });
        return;
      }
      const parsed = parseMacro(res.macro);
      if (!parsed.ok) {
        setStatus({ kind: "warn", text: parsed.error });
        return;
      }
      const saved = saveMacroToLibrary(parsed.macro);
      setSelectedId(saved.id);
      setStatus({ kind: "ok", text: `Saved “${saved.name}” (${saved.steps.length} step${saved.steps.length === 1 ? "" : "s"}).` });
    } catch (e) {
      setStatus({ kind: "warn", text: e instanceof Error ? e.message : String(e) });
    }
  };

  const importJson = async () => {
    setStatus(null);
    const text = await pickTextFile(".json,application/json");
    if (!text) return;
    const parsed = parseMacro(text);
    if (!parsed.ok) {
      setStatus({ kind: "warn", text: parsed.error });
      return;
    }
    const saved = saveMacroToLibrary(parsed.macro);
    setSelectedId(saved.id);
    setStatus({ kind: "ok", text: `Imported “${saved.name}” (${saved.steps.length} step${saved.steps.length === 1 ? "" : "s"}).` });
  };

  const runOnActive = async () => {
    if (!selected || !hasDoc || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const macroObj = savedMacroToMacro(selected);
      const disp = await conductor.dispatch("macro.run", {
        macro: JSON.stringify(macroObj),
        continueOnError: selected.continueOnError,
      });
      if (!disp.ok) {
        setStatus({ kind: "warn", text: disp.error });
        return;
      }
      const report = disp.result as { steps?: { ok?: boolean; error?: string }[] };
      const ran = report.steps?.length ?? macroObj.steps.length;
      const failed = report.steps?.filter((s) => s.ok === false).length ?? 0;
      setStatus({
        kind: failed > 0 ? "warn" : "ok",
        text:
          failed > 0
            ? `Finished “${selected.name}” with ${failed} failed step${failed === 1 ? "" : "s"} out of ${ran}.`
            : `Ran “${selected.name}” (${ran} step${ran === 1 ? "" : "s"}) on the active document (one Undo reverses all undoable edits).`,
      });
    } catch (e) {
      setStatus({ kind: "warn", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const exportSelected = async () => {
    if (!selected) return;
    const slug = selected.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") || "script";
    await saveTextViaPicker(`${slug}.macro.json`, "json", JSON.stringify(savedMacroToMacro(selected), null, 2) + "\n", "application/json");
  };

  const handleDelete = async () => {
    if (!selected) return;
    const ok = await confirmAction({
      message: `Delete saved script “${selected.name}”?`,
      confirmLabel: "Delete",
    });
    if (ok) {
      deleteSavedMacro(selected.id);
      setStatus({ kind: "ok", text: `Deleted “${selected.name}”.` });
    }
  };

  const macroObj = selected ? savedMacroToMacro(selected) : null;
  const unknown = macroObj ? unknownSteps(macroObj) : [];
  const effectNote = macroObj ? effectStepNote(macroObj) : null;
  const batchProb = macroObj ? macroBatchProblem(macroObj, (n) => conductor.has(n)) : null;
  const daemonRefused = macroObj ? daemonRefusedSteps(macroObj) : [];

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label="Script Manager" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>Script Manager</strong>
        </header>
        <div className="modal-body">
          <div className="frow" style={{ flexWrap: "wrap", gap: 8, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
            {rec.recording ? (
              <>
                <span className="hint">
                  <strong>● Recording</strong> — {rec.steps} step{rec.steps === 1 ? "" : "s"} captured
                </span>
                <input
                  type="text"
                  value={recName}
                  aria-label="Recorded macro name"
                  placeholder="Script name…"
                  onChange={(e) => setRecName(e.target.value)}
                  style={{ flex: 1, minWidth: 160 }}
                />
                <button className="btn" onClick={() => void stopRecording(false)}>
                  Stop &amp; Save
                </button>
                <button className="tool" onClick={() => void stopRecording(true)}>
                  Discard
                </button>
              </>
            ) : (
              <>
                <span className="hint" style={{ margin: 0, flex: 1 }}>
                  Record conductor edits (markup styles, transforms, headers, batches) into reusable multi-file scripts.
                </span>
                <button className="btn" onClick={() => void startRecording()}>
                  ● Record New Script
                </button>
                <button className="tool" onClick={() => void importJson()}>
                  Import .json…
                </button>
              </>
            )}
          </div>

          {status && (
            <p className={`hint${status.kind === "warn" ? " warn" : ""}`} style={{ marginTop: 8 }}>
              {status.text}
            </p>
          )}

          <div className="combine-layout" style={{ marginTop: 8 }}>
            <div>
              <p className="hint" style={{ marginTop: 0 }}>
                <strong>Saved Scripts ({savedMacros.length})</strong>
              </p>
              {savedMacros.length === 0 ? (
                <p className="hint">No saved scripts yet. Record a macro or import a `.json` script file.</p>
              ) : (
                <ol className="combine-list">
                  {savedMacros.map((item) => {
                    const active = selected?.id === item.id;
                    return (
                      <li
                        key={item.id}
                        className={`combine-row${active ? " active" : ""}`}
                        onClick={() => setSelectedId(item.id)}
                      >
                        <span className="combine-name">
                          {item.name}
                        </span>
                        <span className="hint" style={{ margin: 0, fontSize: 11 }}>
                          {item.steps.length} step{item.steps.length === 1 ? "" : "s"}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            <div className="combine-preview" style={{ alignItems: "stretch", textAlign: "left" }}>
              {!selected || !macroObj ? (
                <p className="hint">Select a saved script on the left to inspect steps, edit, or run it.</p>
              ) : (
                <div style={{ width: "100%" }}>
                  <label className="frow">
                    <span>Name</span>
                    <input
                      type="text"
                      value={selected.name}
                      aria-label="Script name"
                      onChange={(e) => updateSavedMacro(selected.id, { name: e.target.value })}
                    />
                  </label>
                  <Toggle
                    label="Carry on after a step fails"
                    checked={selected.continueOnError}
                    onChange={(next) => updateSavedMacro(selected.id, { continueOnError: next })}
                  />
                  {unknown.length > 0 && (
                    <p className="hint warn">
                      Unknown actions in this build: {unknown.map((u) => `${u.name} (step ${u.index + 1})`).join(", ")}.
                    </p>
                  )}
                  {batchProb && <p className="hint warn">{batchProb}</p>}
                  {effectNote && <p className="hint">{effectNote}</p>}
                  {daemonRefused.length > 0 && (
                    <p className="hint">
                      Note for Hot Folders: {daemonRefused.length} interactive/secret step{daemonRefused.length === 1 ? "" : "s"} ({daemonRefused.map((d) => d.name).join(", ")}) cannot run unattended in a Hot Folder daemon.
                    </p>
                  )}

                  <div className="pnl-btnrow" style={{ margin: "10px 0", flexWrap: "wrap" }}>
                    <button
                      className="btn"
                      disabled={!hasDoc || busy || selected.steps.length === 0 || unknown.length > 0}
                      title={!hasDoc ? "Open a PDF first" : undefined}
                      onClick={() => void runOnActive()}
                    >
                      {busy ? "Running…" : "Run on Active PDF"}
                    </button>
                    <button
                      className="tool"
                      disabled={busy || selected.steps.length === 0 || !!batchProb}
                      title={batchProb ?? "Run this script over multiple PDFs"}
                      onClick={() => {
                        onClose();
                        onRunBatch(JSON.stringify(macroObj, null, 2), selected.continueOnError);
                      }}
                    >
                      Run Batch…
                    </button>
                    <button className="tool" onClick={() => void exportSelected()}>Export .json</button>
                    <button
                      className="tool"
                      onClick={() => {
                        const copy = duplicateSavedMacro(selected.id);
                        if (copy) setSelectedId(copy.id);
                      }}
                    >
                      Duplicate
                    </button>
                    <button className="tool" onClick={() => void handleDelete()}>Delete</button>
                  </div>

                  <p className="hint"><strong>Steps ({selected.steps.length})</strong></p>
                  <div className="pnl-btnrow" style={{ marginBottom: 8 }}>
                    <select
                      className="pnl-select"
                      data-testid="macro-add-step-select"
                      aria-label="Action to append to script"
                      value={newStepAction}
                      onChange={(e) => setNewStepAction(e.target.value)}
                    >
                      {(actionOptions.length > 0 ? actionOptions : [{ name: "page.rotate", title: "Rotate Page" }]).map((a) => (
                        <option key={a.name} value={a.name}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="tool"
                      data-testid="macro-add-step-btn"
                      onClick={() => {
                        addMacroStep(selected.id, newStepAction, {});
                        setStatus({ kind: "ok", text: `Added step "${newStepAction}".` });
                      }}
                    >
                      + Add Step
                    </button>
                  </div>
                  {selected.steps.length === 0 ? (
                    <p className="hint">This script has no steps.</p>
                  ) : (
                    <ol className="pnl-list" style={{ maxHeight: 220, overflowY: "auto" }}>
                      {selected.steps.map((st, idx) => (
                        <li key={`${idx}-${st.name}`} style={{ marginBottom: 6 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={JSON.stringify(st.params ?? {})}>
                              <strong>{idx + 1}. {st.name}</strong>
                              {st.params !== undefined && (
                                <span className="hint" style={{ marginLeft: 6, fontSize: 11 }}>
                                  {JSON.stringify(st.params)}
                                </span>
                              )}
                            </span>
                            <button
                              type="button"
                              className="tool"
                              data-testid={`macro-step-edit-${idx}`}
                              aria-label={`Edit step ${idx + 1} params`}
                              onClick={() => {
                                if (editingStepIdx === idx) {
                                  setEditingStepIdx(null);
                                } else {
                                  setEditingStepIdx(idx);
                                  setEditingParamsJson(JSON.stringify(st.params ?? {}, null, 2));
                                }
                              }}
                            >
                              {editingStepIdx === idx ? "Close" : "Edit"}
                            </button>
                            <button
                              type="button"
                              className="tool"
                              disabled={idx === 0}
                              aria-label={`Move step ${idx + 1} up`}
                              onClick={() => moveMacroStep(selected.id, idx, -1)}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="tool"
                              disabled={idx === selected.steps.length - 1}
                              aria-label={`Move step ${idx + 1} down`}
                              onClick={() => moveMacroStep(selected.id, idx, 1)}
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="tool"
                              aria-label={`Remove step ${idx + 1}`}
                              onClick={() => {
                                if (editingStepIdx === idx) setEditingStepIdx(null);
                                deleteMacroStep(selected.id, idx);
                              }}
                            >
                              ×
                            </button>
                          </div>
                          {editingStepIdx === idx && (
                            <div style={{ marginTop: 4 }}>
                              <textarea
                                rows={3}
                                style={{ width: "100%", fontFamily: "monospace", fontSize: 11 }}
                                aria-label={`Step ${idx + 1} JSON params`}
                                value={editingParamsJson}
                                onChange={(e) => setEditingParamsJson(e.target.value)}
                              />
                              <div className="pnl-btnrow" style={{ marginTop: 4 }}>
                                <button
                                  type="button"
                                  className="tool"
                                  data-testid={`macro-step-save-${idx}`}
                                  onClick={() => {
                                    try {
                                      const parsed = JSON.parse(editingParamsJson || "{}") as unknown;
                                      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                                        setStatus({ kind: "warn", text: "Step params must be a JSON object." });
                                        return;
                                      }
                                      updateMacroStepParams(selected.id, idx, parsed as Record<string, unknown>);
                                      setEditingStepIdx(null);
                                      setStatus({ kind: "ok", text: `Updated step ${idx + 1} params.` });
                                    } catch (err) {
                                      setStatus({
                                        kind: "warn",
                                        text: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
                                      });
                                    }
                                  }}
                                >
                                  Save Params
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={busy}>Done</button>
        </footer>
      </div>
    </div>
  );
}
