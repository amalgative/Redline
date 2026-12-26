import { useState } from "react";
import { useT } from "./useT";
import { Toggle } from "./common/Toggle";
import { Select } from "./common/Select";
import { hasTauri, pickSaveAnyFile, saveTextViaPicker, writeTextFile } from "../ipc/commands";
import { nativeSaveDirectoryAvailable } from "../ipc/browserFiles";
import { useSettingsStore } from "../state/settingsStore";
import { useSetsStore } from "../state/setsStore";
import { savedMacroToMacro } from "../engine/macro/scriptLibrary";
import { conductor } from "../engine/conductor/conductor";
import {
  buildMacroBatchReportCsv,
  buildMacroBatchReportJson,
  dryRunMacroBatch,
  effectStepNote,
  macroBatchProblem,
  type MacroBatchDryRunReport,
  type MacroBatchFileResult,
} from "../engine/batch/batchMacro";
import { parseMacro } from "../engine/macro/macro";
import { secretsNeeded } from "../engine/macro/secrets";
import { useModalEscape } from "./useModalEscape";

/**
 * **Automate ▸ Script… — the Action Wizard's multi-document runner**
 * (`Feature_list.md` §394: *"Scripts can be created and executed for multiple
 * PDFs, making it easy to manipulate PDFs and automate multi-step tasks"*;
 * §203; spec §39.0).
 *
 * The engine is `engine/batch/batchMacro.ts`; this is its door. Same flow as
 * `BatchDialog` — pick files → set options → pick an output folder → run →
 * report — and the report is the point there for the same reason it is here: a
 * run that quietly dropped two of forty files looks exactly like one that
 * worked.
 *
 * ## ⚠⚠ It is a SEPARATE dialog from `BatchDialog`, on purpose
 *
 * Every `BatchKind` is one operation with parameters, and `BatchDialog` is one
 * form that swaps its middle. A macro is not an operation — it is a LIST of
 * them, authored elsewhere, which this dialog must let the user READ before
 * running it over a folder. Folding it into the switch would have added a branch
 * with nothing in common with the other eleven, and `BatchDialog` is already the
 * file where a placeholder op made four dialogs describe a rotation they do not
 * perform.
 *
 * ## ⚠⚠ THE INSPECTION IS THE FEATURE, and it is live in EVERY build
 *
 * `BatchDialog` replaces its whole body with the desktop-only sentence, which is
 * right there: with no filesystem there is nothing to configure. Here the
 * degrade is narrower and deliberately so — **a macro is a document, and reading
 * one needs no filesystem at all.** So the macro field, the step list, the
 * unknown-action refusal, the not-undoable warning and the password notice all
 * work in the web preview; only the FILES half says it needs the desktop.
 *
 * ⚠ The four things shown before a run are not decoration. In order of how
 * expensive they are to discover afterwards:
 *
 *  1. **An action this build does not have** refuses the run outright. Nothing
 *     is written — the alternative is a folder in which each document ran a
 *     different part of the macro.
 *  2. **Steps an undo will not reverse** (`effectStepNote`), including the
 *     warning this cannot turn into a guard: a step with a fixed output path
 *     writes there once per file and overwrites itself.
 *  3. **Steps that will ask for a password**, because a batch that stops to
 *     prompt on file 17 of 40 is not distinguishable from one that runs
 *     straight through by looking at its steps.
 *  4. **What the run will actually do**, in one sentence, above the Run button.
 */

interface Props {
  open: boolean;
  /** Desktop-only: the web build has no real paths and nowhere to write. */
  available: boolean;
  files: string[];
  sourceLabel?: string | null;
  onPickFiles: () => void;
  onPickFolder?: () => void;
  onUseOpenSet?: () => void;
  onCancel?: () => void;
  /** The macro, as JSON text. Owned by the host so a run can re-read it. */
  macroText: string;
  onMacroText: (next: string) => void;
  /** Read a macro file from disk. Absent in the web build. */
  onLoadMacro?: () => void;
  onOpenScriptManager?: () => void;
  continueOnError: boolean;
  onContinueOnError: (next: boolean) => void;
  onClose: () => void;
  onRun: () => void;
  /** Set while a run is in flight, cleared when it finishes. */
  running: { index: number; total: number; name: string } | null;
  results: MacroBatchFileResult[] | null;
  summary: string | null;
}

export function MacroRunnerDialog({
  open, available, files, sourceLabel, onPickFiles, onPickFolder, onUseOpenSet, onCancel, macroText, onMacroText, onLoadMacro, onOpenScriptManager,
  continueOnError, onContinueOnError, onClose, onRun, running, results, summary,
}: Props) {
  const tr = useT();
  const savedMacros = useSettingsStore((s) => s.settings.savedMacros);
  const openSet = useSetsStore((s) => s.set);
  const [dryRun, setDryRun] = useState<MacroBatchDryRunReport | null>(null);
  const openSetDocCount = openSet
    ? new Set(openSet.entries.map((e) => e.path || e.docId || e.fileName)).size
    : 0;
  useModalEscape(open && !running, onClose);
  if (!open) return null;

  const text = macroText.trim();
  const parsed = text ? parseMacro(macroText) : null;
  const macro = parsed?.ok ? parsed.macro : null;
  /**
   * ⚠ The ENGINE's refusal, verbatim, not a second opinion about the same
   * macro. `batch.macro` throws this same sentence, so a user who reaches the
   * feature through the AI or MCP is told the same thing in the same words —
   * and a dialog that judged runnability for itself would be free to disagree
   * with the thing that actually runs.
   */
  const problem = macro ? macroBatchProblem(macro, (n) => conductor.has(n)) : null;
  const notUndoable = macro ? effectStepNote(macro) : null;
  const secrets = macro ? macro.steps.flatMap((step, i) => secretsNeeded(i, step)) : [];

  const canRun = available && files.length > 0 && !!macro && !problem && !running;
  const canWriteFolder = hasTauri() || nativeSaveDirectoryAvailable();

  return (
    <div className="modal-backdrop" onClick={running ? undefined : onClose}>
      <div className="modal dlg-modal--sm" role="dialog" aria-modal="true" aria-label={tr("dlg.macro.title")} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.macro.title")}</strong>
        </header>
        <div className="modal-body dlg-body dlg-form">
          <div className="frow">
            <span>Files</span>
            <span className="dlg-row-inline--wrap">
              <button className="tool" onClick={onPickFiles} disabled={!available || !!running}>
                Choose PDFs…
              </button>
              {onPickFolder && (
                <button
                  type="button"
                  className="tool"
                  data-testid="macro-batch-pick-folder"
                  disabled={!available || !!running}
                  onClick={onPickFolder}
                >
                  Choose Folder…
                </button>
              )}
              {onUseOpenSet && (
                <button
                  type="button"
                  className="tool"
                  data-testid="macro-batch-use-set"
                  disabled={!available || !!running || openSetDocCount === 0}
                  onClick={onUseOpenSet}
                >
                  Use Open Set{openSetDocCount > 0 ? ` (${openSetDocCount})` : ""}
                </button>
              )}
            </span>
          </div>
          {/* ⚠ The degrade is scoped to the half that needs a filesystem, and it
              says WHY rather than merely that something is unavailable — an
              empty dialog and one with dead controls both satisfy "it opened",
              and the second invites configuring a run that can never start. */}
          <p className="hint">
            {!available
              ? "Running a macro over a group of files needs the desktop app — the web preview " +
                "has no filesystem to read from or write to. The macro below can still be read " +
                "and checked."
              : files.length === 0
                ? "No files chosen yet."
                : `${files.length} file${files.length === 1 ? "" : "s"} selected${sourceLabel ? ` (${sourceLabel})` : ""}.`}
          </p>

          {savedMacros.length > 0 && (
            <label className="frow">
              <span>Saved script</span>
              <Select<string>
                value=""
                ariaLabel="Load saved script"
                onChange={(id) => {
                  const found = savedMacros.find((m) => m.id === id);
                  if (!found) return;
                  onMacroText(JSON.stringify(savedMacroToMacro(found), null, 2));
                  onContinueOnError(found.continueOnError);
                }}
                options={[
                  { value: "", label: "Choose a saved script…" },
                  ...savedMacros.map((m) => ({ value: m.id, label: `${m.name} (${m.steps.length} steps)` })),
                ]}
              />
            </label>
          )}

          <div className="frow">
            <span>Macro</span>
            <span className="dlg-row-inline--wrap">
              {onOpenScriptManager && (
                <button className="tool" onClick={() => { onClose(); onOpenScriptManager(); }} disabled={!!running}>
                  Manage Scripts…
                </button>
              )}
              {onLoadMacro && (
                <button className="tool" onClick={onLoadMacro} disabled={!!running}>
                  Load…
                </button>
              )}
              {macro && (
                <button
                  type="button"
                  className="tool"
                  data-testid="macro-export-json-btn"
                  disabled={!!running}
                  onClick={() => {
                    const slug = macro.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") || "script";
                    void saveTextViaPicker(`${slug}.macro.json`, "json", JSON.stringify(macro, null, 2) + "\n", "application/json");
                  }}
                >
                  Export .json
                </button>
              )}
            </span>
          </div>
          <textarea
            className="pnl-textarea"
            rows={6}
            spellCheck={false}
            aria-label="Macro JSON"
            placeholder='{"version": 1, "name": "…", "steps": [ … ]}'
            value={macroText}
            disabled={!!running}
            onChange={(e) => onMacroText(e.target.value)}
          />
          {/* ⚠⚠ A macro is a file a user can email, edit and version, so it is
              untrusted input and the failure has to name the problem — the same
              reason `parseMacro` does not simply let `JSON.parse` throw. */}
          {parsed && !parsed.ok && <p className="hint warn">{parsed.error}</p>}

          {macro && (
            <>
              <p className="hint">
                <strong>{macro.name}</strong> — {macro.steps.length}{" "}
                step{macro.steps.length === 1 ? "" : "s"}
                {macro.recordedOn ? `, recorded ${macro.recordedOn.slice(0, 10)}` : ""}.
              </p>
              {/* The steps themselves. A macro records action NAMES rather than
                  clicks precisely so that it can be read, and hiding the list
                  would throw away the property the format was chosen for. */}
              <ul className="pnl-list">
                {macro.steps.map((s, i) => (
                  <li key={`${i}-${s.name}`} style={s.disabled ? { opacity: 0.55 } : undefined}>
                    <span className="dlg-row-inline">
                      <input
                        type="checkbox"
                        checked={!s.disabled}
                        disabled={!!running}
                        aria-label={`Enable step ${i + 1}`}
                        onChange={() => {
                          const nextSteps = macro.steps.map((st, idx) =>
                            idx === i ? { ...st, ...(st.disabled ? { disabled: undefined } : { disabled: true }) } : st,
                          );
                          onMacroText(JSON.stringify({ ...macro, steps: nextSteps }, null, 2));
                        }}
                      />
                      <span className="dlg-grow">
                        {i + 1}. {s.name}
                        {s.disabled ? " (skipped)" : ""}
                        {conductor.has(s.name) ? "" : " — this build has no such action"}
                      </span>
                      <button
                        type="button"
                        className="tool"
                        disabled={!!running || i === 0}
                        aria-label={`Move step ${i + 1} up`}
                        onClick={() => {
                          const nextSteps = [...macro.steps];
                          [nextSteps[i - 1], nextSteps[i]] = [nextSteps[i]!, nextSteps[i - 1]!];
                          onMacroText(JSON.stringify({ ...macro, steps: nextSteps }, null, 2));
                        }}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="tool"
                        disabled={!!running || i === macro.steps.length - 1}
                        aria-label={`Move step ${i + 1} down`}
                        onClick={() => {
                          const nextSteps = [...macro.steps];
                          [nextSteps[i], nextSteps[i + 1]] = [nextSteps[i + 1]!, nextSteps[i]!];
                          onMacroText(JSON.stringify({ ...macro, steps: nextSteps }, null, 2));
                        }}
                      >
                        ↓
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
              {dryRun && (
                <div className="dlg-card" data-testid="macro-dry-run-report">
                  <p className="hint" style={{ margin: 0 }}>
                    <strong>Dry Run:</strong> {dryRun.activeSteps.length} active, {dryRun.skippedSteps.length} skipped across{" "}
                    {dryRun.targetCount} target(s).
                  </p>
                </div>
              )}
            </>
          )}

          {/* ⚠ `hint warn` is the app's own "this is wrong" line, not a new
              class. A class invented at a call site is how `.btn-danger` came to
              render as the primary action, twice. */}
          {problem && <p className="hint warn">{problem}</p>}
          {notUndoable && <p className="hint warn">{notUndoable}</p>}
          {secrets.length > 0 && (
            <p className="hint">
              ⚠ {secrets.length} step{secrets.length === 1 ? "" : "s"} will ask for a password —{" "}
              {secrets.map((s) => `step ${s.index + 1} (${s.field})`).join(", ")}. Macro files never
              store passwords, so you are asked <strong>once per file</strong>, and what you type is
              never written back into the macro.
            </p>
          )}

          <Toggle
            label="Carry on after a step fails"
            checked={continueOnError}
            onChange={onContinueOnError}
            disabled={!!running}
            /* ⚠⚠ The note is the whole decision, and it points the dangerous way
               round on purpose: stopping is safe and continuing is the risky
               option, because step 4 was recorded against the state step 3 would
               have produced. Off, a half-run document is NOT written at all. */
            note={
              continueOnError
                ? "A file is written even if some of its steps failed, with a note saying which. ⚠ Later steps were recorded against the state the failed one would have produced."
                : "A file stops at its first failed step and nothing is written for it — a document that ran 3 of 11 steps is indistinguishable afterwards from one that ran all 11."
            }
          />

          {/* ⚠ A refused run does not get a sentence describing it. That defect
              shipped in `BatchDialog` for every scoped op: a confident
              description of an operation the dialog had already refused, sitting
              directly under the red line saying so. */}
          <p className="hint">
            <strong>
              {problem || !macro
                ? "This run cannot start as it is set up"
                : `Run "${macro.name}" (${macro.steps.length} step${macro.steps.length === 1 ? "" : "s"}) over ${files.length} file${files.length === 1 ? "" : "s"}`}
              .
            </strong>{" "}
            {problem || !macro
              ? "Correct the macro above and Run becomes available."
              : canWriteFolder
                ? "Each file is opened, the steps are replayed into it, and the result is written to a folder you choose next — the originals are never modified."
                : "Each file is opened, the steps are replayed into it, and the result downloads as a separate PDF — the originals are never modified. Use a Chromium browser to save directly to a folder."}
          </p>

          {running && (
            <p className="hint">
              Processing {running.index + 1} of {running.total}: {running.name}
            </p>
          )}

          {results && (
            <div data-testid="macro-batch-report" className="opt-list">
              <div className="dlg-toolbar">
                <strong>{summary}</strong>
                {macro && (
                  <div className="dlg-row-inline">
                    <button
                      type="button"
                      className="tool"
                      data-testid="macro-batch-export-csv"
                      onClick={() => {
                        const csv = buildMacroBatchReportCsv(macro, { files: [], results });
                        const name = `${macro.name.replace(/[^\w.-]+/g, "_")}-batch-report.csv`;
                        void pickSaveAnyFile(name).then((target) =>
                          target ? writeTextFile(target, csv, "text/csv;charset=utf-8") : undefined,
                        );
                      }}
                    >
                      Export CSV
                    </button>
                    <button
                      type="button"
                      className="tool"
                      data-testid="macro-batch-export-json"
                      onClick={() => {
                        const json = buildMacroBatchReportJson(macro, { files: [], results });
                        const name = `${macro.name.replace(/[^\w.-]+/g, "_")}-batch-report.json`;
                        void pickSaveAnyFile(name).then((target) =>
                          target ? writeTextFile(target, json, "application/json") : undefined,
                        );
                      }}
                    >
                      Export JSON
                    </button>
                  </div>
                )}
              </div>
              <ul className="pnl-list">
                {results.map((r) => (
                  <li key={r.input}>
                    {r.error ? "✕" : r.outputs.length ? "✓" : "–"} {r.input}
                    {r.durationMs !== undefined ? ` (${r.durationMs} ms)` : ""}
                    {r.error ? ` — ${r.error}` : r.note ? ` — ${r.note}` : ""}
                    {r.steps.length > 0 && (
                      <div className="dlg-foot-meta">
                        {r.steps.map((s) => `${s.ok ? "✓" : "✕"} ${s.index + 1}.${s.name}`).join(" · ")}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          {running && onCancel ? (
            <button type="button" className="tool" data-testid="macro-batch-cancel" onClick={onCancel}>
              {tr("dlg.macro.cancelRun")}
            </button>
          ) : (
            <button className="tool" onClick={onClose} disabled={!!running}>
              {results ? tr("sigreq.close") : tr("submittal.cancel")}
            </button>
          )}
          <button
            type="button"
            className="tool"
            data-testid="macro-dry-run-btn"
            disabled={!macro || !!running}
            onClick={() => {
              if (!macro) return;
              setDryRun(dryRunMacroBatch(macro, files.length ? files : ["Active document"], (n) => conductor.has(n)));
            }}
          >
            Dry Run
          </button>
          <button
            className="btn"
            onClick={onRun}
            disabled={!canRun}
            title={
              running
                ? "Macro run in progress…"
                : !available
                  ? "Batch macro runs require the desktop app"
                  : files.length === 0
                    ? "Choose PDFs first"
                    : !macro
                      ? "Enter a valid macro JSON first"
                      : problem ?? undefined
            }
          >
            {running ? "Running…" : "Run"}
          </button>
        </footer>
      </div>
    </div>
  );
}
