import { useEffect, useState } from "react";
import { useT } from "./useT";
import { useSettingsStore } from "../state/settingsStore";
import { confirmAction } from "../state/confirmStore";
import { conductor } from "../engine/conductor/conductor";
import { pickTextFile, saveTextViaPicker } from "../ipc/commands";
import { parseMacro, unknownSteps } from "../engine/macro/macro";
import { dryRunMacroBatch, effectStepNote, macroBatchProblem, type MacroBatchDryRunReport } from "../engine/batch/batchMacro";
import { daemonRefusedSteps } from "../engine/batch/hotFolder";
import {
  BUILTIN_MACRO_STARTERS,
  addMacroStep,
  deleteMacroStep,
  deleteSavedMacro,
  duplicateSavedMacro,
  moveMacroStep,
  reorderMacroStep,
  saveMacroToLibrary,
  savedMacroToMacro,
  toggleMacroStep,
  updateMacroStepParams,
  updateSavedMacro,
} from "../engine/macro/scriptLibrary";
import { Toggle } from "./common/Toggle";
import { Select } from "./common/Select";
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
  const tr = useT();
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
  const [dragStepIdx, setDragStepIdx] = useState<number | null>(null);
  const [dryRun, setDryRun] = useState<MacroBatchDryRunReport | null>(null);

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
      <div className="modal modal-wide modal-wide--auto" role="dialog" aria-modal="true" aria-label={tr("dlg.scriptMgr.title")} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.scriptMgr.title")}</strong>
        </header>
        <div className="modal-body dlg-body">
          <div className="dlg-toolbar dlg-section">
            {rec.recording ? (
              <>
                <span className="hint">
                  <strong>● Recording</strong> — {rec.steps} step{rec.steps === 1 ? "" : "s"} captured
                </span>
                <input
                  type="text"
                  className="pnl-inp dlg-grow"
                  value={recName}
                  aria-label="Recorded macro name"
                  placeholder="Script name…"
                  onChange={(e) => setRecName(e.target.value)}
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
                <span className="hint dlg-grow">
                  Record conductor edits (markup styles, transforms, headers, batches) into reusable multi-file scripts.
                </span>
                <div className="dlg-row-inline--wrap">
                  <button className="btn" onClick={() => void startRecording()}>
                    ● Record New Script
                  </button>
                  <button
                    type="button"
                    className="tool"
                    data-testid="script-new-blank-btn"
                    onClick={() => {
                      const saved = saveMacroToLibrary({ version: 1, name: "New Script", steps: [] });
                      setSelectedId(saved.id);
                      setDryRun(null);
                      setStatus({ kind: "ok", text: "Created new blank script." });
                    }}
                  >
                    + New Blank Script
                  </button>
                  <Select<string>
                    value=""
                    ariaLabel="Load starter script"
                    onChange={(val) => {
                      const idx = Number(val);
                      if (!Number.isInteger(idx) || idx < 0 || idx >= BUILTIN_MACRO_STARTERS.length) return;
                      const starter = BUILTIN_MACRO_STARTERS[idx]!;
                      const saved = saveMacroToLibrary(starter);
                      setSelectedId(saved.id);
                      setDryRun(null);
                      setStatus({ kind: "ok", text: `Loaded starter “${saved.name}”.` });
                    }}
                    options={[
                      { value: "", label: "Starters…" },
                      ...BUILTIN_MACRO_STARTERS.map((st, idx) => ({ value: String(idx), label: st.name })),
                    ]}
                  />
                  <button className="tool" onClick={() => void importJson()}>
                    Import .json…
                  </button>
                </div>
              </>
            )}
          </div>

          {status && (
            <p className={`hint${status.kind === "warn" ? " warn" : ""}`}>
              {status.text}
            </p>
          )}

          <div className="combine-layout">
            <div>
              <p className="hint">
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
                        <span className="dlg-foot-meta">
                          {item.steps.length} step{item.steps.length === 1 ? "" : "s"}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            <div className="dlg-card">
              {!selected || !macroObj ? (
                <p className="hint">Select a saved script on the left to inspect steps, edit, or run it.</p>
              ) : (
                <div className="dlg-body dlg-form">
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

                  <div className="dlg-row-inline--wrap">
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
                    <button
                      type="button"
                      className="tool"
                      data-testid="script-dry-run-btn"
                      onClick={() => {
                        setDryRun(dryRunMacroBatch(macroObj, ["Active document"], (n) => conductor.has(n)));
                      }}
                    >
                      Dry Run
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
                    <button className="tool danger" onClick={() => void handleDelete()}>Delete</button>
                  </div>

                  {dryRun && (
                    <div className="dlg-card" data-testid="script-dry-run-report">
                      <p className="hint" style={{ margin: 0 }}>
                        <strong>Dry Run Preview:</strong> {dryRun.activeSteps.length} active step(s),{" "}
                        {dryRun.skippedSteps.length} disabled
                        {dryRun.unknownSteps.length ? `, ${dryRun.unknownSteps.length} unknown` : ""}
                        {dryRun.effectSteps.length ? `, ${dryRun.effectSteps.length} non-undoable` : ""}.
                      </p>
                    </div>
                  )}
                  <p className="hint"><strong>Steps ({selected.steps.length})</strong></p>
                  <div className="dlg-row-inline">
                    <div className="dlg-grow">
                      <Select<string>
                        value={newStepAction}
                        ariaLabel="Action to append to script"
                        onChange={setNewStepAction}
                        options={(actionOptions.length > 0 ? actionOptions : [{ name: "page.rotate", title: "Rotate Page" }]).map((a) => ({
                          value: a.name,
                          label: a.name,
                        }))}
                      />
                    </div>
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
                    <div className="dlg-scroll">
                      <ol className="pnl-list" style={{ listStyle: "none", paddingLeft: 0 }}>
                        {selected.steps.map((st, idx) => (
                          <li
                            key={`${idx}-${st.name}`}
                            draggable
                            onDragStart={() => setDragStepIdx(idx)}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => {
                              e.preventDefault();
                              if (dragStepIdx !== null && dragStepIdx !== idx) {
                                reorderMacroStep(selected.id, dragStepIdx, idx);
                              }
                              setDragStepIdx(null);
                            }}
                            onDragEnd={() => setDragStepIdx(null)}
                            style={st.disabled ? { opacity: 0.55 } : undefined}
                          >
                            <div className="dlg-row-inline">
                              <input
                                type="checkbox"
                                checked={!st.disabled}
                                aria-label={`Enable step ${idx + 1} (${st.name})`}
                                onChange={() => toggleMacroStep(selected.id, idx)}
                              />
                              <span className="dlg-grow pnl-text-ellipsis" title={JSON.stringify(st.params ?? {})}>
                                <strong>{idx + 1}. {st.name}</strong>
                                {st.disabled ? " (skipped)" : ""}
                                {st.params !== undefined && (
                                  <span className="dlg-foot-meta">
                                    {" "}{JSON.stringify(st.params)}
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
                            <div className="dlg-body">
                              <textarea
                                rows={3}
                                className="dlg-textarea"
                                aria-label={`Step ${idx + 1} JSON params`}
                                value={editingParamsJson}
                                onChange={(e) => setEditingParamsJson(e.target.value)}
                              />
                              <div className="dlg-row-inline">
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
                    </div>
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
