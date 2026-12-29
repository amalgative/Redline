import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../useT";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import { useDockOrientation } from "./useDockOrientation";
import { useShell } from "../shell/ShellContext";
import { Select } from "../common/Select";
import { allProfiles } from "../../engine/ai/profiles";
import { modelFor } from "../../engine/ai/gateway";
import { blockingReasons, currentAiEnv } from "../../engine/ai/runtime";
import {
  createPunchFromAiDraft,
  createPunchesFromSpecFindings,
  createRfiFromAiDraft,
  createRfisFromSpecFindings,
  exportEnrichedRfiPdfFromAiDraft,
} from "../../state/aiDraftActions";
import { formatFindingAsDraftText, summarizeSpecMatrix } from "../../engine/ai/specCrossCheck";
import { extractTextFromSpecFile, exportComplianceMatrixToDisk } from "../../state/aiSpecActions";
import { saveTextViaPicker } from "../../ipc/commands";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useSecretsStore } from "../../state/secretsStore";
import { AiMarkdown } from "../ai/AiMarkdown";
import {
  AI_QUICK_PROMPTS,
  ASK_MODE,
  CONTEXT_SCOPES,
  formatTranscriptMarkdown,
  useAiPanelStore,
  type AiEffort,
  type SpecAuditMode,
  type TranscriptEntry,
} from "../../state/aiPanelStore";

/**
 * AI panel — the assistant's surface (`spec_hard.md` §H1.5: *"replace the stub:
 * transcript, composer, tool-call cards"*). It drives the
 * {@link ../../engine/conductor/conductor AppConductor} — the same
 * schema-validated seam MCP uses — and runs the AEC agent profiles
 * (`spec_hard.md` §H1.4 — Auto-Drafter / Markup Auditor / Doc Explainer).
 *
 * ⚠⚠ **This panel is not the approval gate, and must never become one.** §H1.3's
 * confirmation is installed from `App.tsx` and `ApprovalDialog` is mounted
 * unconditionally, because a dispatch can arrive from the MCP bridge or an
 * Action Wizard macro with no panel open at all — *"an approval UI that only
 * exists while a panel is mounted is not a gate"*. A second one here would
 * answer requests the real dialog is showing. `aiPanelStore.test.ts` asserts
 * this file names none of that machinery.
 *
 * ⚠ **All the logic is in `state/aiPanelStore`**, on `aiApprovalStore`'s
 * discipline: no jsdom and no React testing library in this repo, so anything
 * left in a component is testable only by scanning its source.
 *
 * ⚠ **Every className here EXISTS in `tokens.css`** and a test asserts it.
 * Nothing type-checks a className — an invented one renders as an unstyled box
 * and passes all five gates. `tokens.css` is shared byte-for-byte with
 * `amalgative_draft`, so a new rule would be a second commit in a second repo;
 * this reuses what is there.
 *
 * **Deliberate gaps, stated rather than left to look finished:**
 *   - ~~**No cancel.**~~ ✅ **Closed 2026-08-04** — by adding exactly the run
 *     registry this note called for. `runtime.ts` keys it on the `runId`
 *     `stream.ts` already publishes, and `ai.cancelRun` is a conductor action,
 *     so the MCP bridge can stop a turn too. ⚠ It stops at the next STEP
 *     boundary: the provider round-trip in flight finishes first, because the
 *     HTTP call lives in Rust and is not abortable from here. ⚠ It does not
 *     undo — the turn's edits stay applied, reversible as one ⌘Z.
 *     The original note, for the record: `runAgentTurn` accepts a `signal`, but
 *     `ai.runProfile`'s params are a zod object crossing the MCP wire and an
 *     abort handle is not expressible there. Adding cancel means adding a
 *     run registry to `runtime.ts`, which is a decision, not an oversight.
 *   - ~~**No token-by-token streaming.**~~ ✅ **Closed 2026-08-04.** The tokens
 *     were always there — Rust emits `ai://delta` and every adapter accumulates
 *     it — but the stream state is `unknown` at the adapter seam, so nothing
 *     outside could read it. `Adapter.textSoFar` exposes it, `AiSendContext`
 *     carries an `onText`, and `engine/ai/stream.ts` is the side channel that
 *     reaches this panel WITHOUT it having to bypass the conductor.
 *   - ~~**No conversation.**~~ ✅ **Closed 2026-08-04.** `RunProfileParams`
 *     takes a `history` — the earlier exchanges as TEXT, oldest first — and the
 *     panel builds it from the transcript, which is the record, rather than
 *     keeping a second list beside it.
 *     ⚠ TEXT, not the provider's block shape: `tool_use`/`tool_result` ids must
 *     pair exactly, and an MCP client replaying them by hand would build a
 *     request the provider rejects or, worse, one it accepts with mismatched
 *     ids. So the assistant sees what it SAID, not what it DID — "do that again
 *     on the next sheet" works, but it cannot inspect the arguments of a call it
 *     made two turns ago.
 *     ⚠ `Ask` deliberately keeps no memory: its own summary is "One question",
 *     and giving it one quietly would make two modes that look different behave
 *     the same.
 */

/** What the composer is pointed at: a bare question, or one of the profiles. */
const MODES = [
  {
    value: ASK_MODE,
    label: "Ask",
    summary: "Single question — no tools or document access.",
  },
  ...allProfiles().map((p) => ({ value: p.id, label: p.name, summary: p.summary })),
];

const EFFORT_OPTS: { value: AiEffort; label: string }[] = [
  { value: "low", label: "Low effort" },
  { value: "medium", label: "Medium effort" },
  { value: "high", label: "High effort" },
];

export function AiPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  useDockOrientation(api, wrapRef);
  const shell = useShell();

  const entries = useAiPanelStore((s) => s.entries);
  const mode = useAiPanelStore((s) => s.mode);
  const draft = useAiPanelStore((s) => s.draft);
  const running = useAiPanelStore((s) => s.running);
  const streaming = useAiPanelStore((s) => s.streaming);
  const runId = useAiPanelStore((s) => s.runId);
  const contextScope = useAiPanelStore((s) => s.contextScope);
  const effort = useAiPanelStore((s) => s.effort);
  const pendingImage = useAiPanelStore((s) => s.pendingImage);
  const cancel = useAiPanelStore((s) => s.cancel);
  const setMode = useAiPanelStore((s) => s.setMode);
  const setDraft = useAiPanelStore((s) => s.setDraft);
  const setContextScope = useAiPanelStore((s) => s.setContextScope);
  const setEffort = useAiPanelStore((s) => s.setEffort);
  const setPendingImage = useAiPanelStore((s) => s.setPendingImage);
  const captureSheetImage = useAiPanelStore((s) => s.captureSheetImage);
  const clear = useAiPanelStore((s) => s.clear);
  const send = useAiPanelStore((s) => s.send);
  const sendQuickPrompt = useAiPanelStore((s) => s.sendQuickPrompt);
  const placeAsNote = useAiPanelStore((s) => s.placeAsNote);
  const specMode = useAiPanelStore((s) => s.specMode);
  const specLabel = useAiPanelStore((s) => s.specLabel);
  const specText = useAiPanelStore((s) => s.specText);
  const submittalLabel = useAiPanelStore((s) => s.submittalLabel);
  const submittalText = useAiPanelStore((s) => s.submittalText);
  const specScope = useAiPanelStore((s) => s.specScope);
  const specSheets = useAiPanelStore((s) => s.specSheets);
  const specFindings = useAiPanelStore((s) => s.specFindings);
  const specBusy = useAiPanelStore((s) => s.specBusy);
  const specError = useAiPanelStore((s) => s.specError);
  const customPrompts = useAiPanelStore((s) => s.customPrompts);
  const setSpecMode = useAiPanelStore((s) => s.setSpecMode);
  const setSpecInput = useAiPanelStore((s) => s.setSpecInput);
  const setSubmittalInput = useAiPanelStore((s) => s.setSubmittalInput);
  const setSpecScope = useAiPanelStore((s) => s.setSpecScope);
  const clearSpecInput = useAiPanelStore((s) => s.clearSpecInput);
  const clearSubmittalInput = useAiPanelStore((s) => s.clearSubmittalInput);
  const addCustomPrompt = useAiPanelStore((s) => s.addCustomPrompt);
  const removeCustomPrompt = useAiPanelStore((s) => s.removeCustomPrompt);
  const runSpecCrossCheck = useAiPanelStore((s) => s.runSpecCrossCheck);
  const [specOpen, setSpecOpen] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [presetLabel, setPresetLabel] = useState("");
  const [specSheetFilter, setSpecSheetFilter] = useState<string | null>(null);
  const specMatrix = useMemo(
    () => summarizeSpecMatrix(specFindings, specSheets),
    [specFindings, specSheets],
  );
  const shownSpecFindings = useMemo(
    () => (specSheetFilter ? specFindings.filter((f) => (f.sheetLabel || "Active Sheet") === specSheetFilter) : specFindings),
    [specFindings, specSheetFilter],
  );
  const specFileRef = useRef<HTMLInputElement>(null);
  const submittalFileRef = useRef<HTMLInputElement>(null);
  const hasDoc = useDocumentsStore((s) => s.activeDocId !== null);

  // ⚠ Subscribed so the reasons re-read when the user fixes one in Settings.
  // `currentAiEnv` reads three stores; two of them are these, and the third
  // (the installed host) cannot change without an App remount.
  const ai = useSettingsStore((s) => s.settings.ai);
  const present = useSecretsStore((s) => s.present);
  const loaded = useSecretsStore((s) => s.loaded);
  const refreshSecrets = useSecretsStore((s) => s.refresh);
  // ⚠ Presence is read from Rust once, here: a panel that has never asked shows
  // "no key saved" for a key that is on disk. `has()` is optimistic until then
  // for the same reason, so this only ever makes the answer more accurate.
  useEffect(() => {
    if (!loaded) void refreshSecrets();
  }, [loaded, refreshSecrets]);
  const reasons = useMemo(() => blockingReasons(currentAiEnv()), [ai, present, loaded]);

  const active = MODES.find((m) => m.value === mode);
  const activeModel = modelFor(ai) || "Unset model";
  const blocked = reasons.length > 0;
  const canSend = !blocked && !running && draft.trim().length > 0;

  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Newest at the bottom once a transcript exists; never scroll past initial preflight guidance.
    if (entries.length === 0 && !running && !streaming) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries.length, running, streaming]);

  return (
    <div ref={wrapRef} className="pnl-wrap">
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.ai" /></span>
        <div className="pnl-actions">
          {entries.length > 0 && (
            <>
              <button
                type="button"
                className="pnl-head-btn"
                data-testid="ai-export-btn"
                title="Export transcript as Markdown"
                onClick={() => void saveTextViaPicker("ai-transcript.md", "md", formatTranscriptMarkdown(entries), "text/markdown")}
              >
                Export
              </button>
              <button type="button" className="pnl-head-btn" onClick={clear} title="Clear the transcript">
                Clear
              </button>
            </>
          )}
          <button
            type="button"
            className="pnl-head-btn"
            data-testid="ai-settings-btn"
            title="AI Settings"
            onClick={() => shell.openSettings({ group: "Connections", sub: "AI" })}
          >
            Settings
          </button>
        </div>
      </div>

      <div className="pnl-body">
        <div className="ai-meta-bar" data-testid="ai-meta-bar">
          <span className="ai-model-chip" title={`${ai.provider} · ${activeModel}`}>
            {ai.provider} · {activeModel}
          </span>
          <Select<AiEffort>
            value={effort}
            ariaLabel="Reasoning effort"
            options={EFFORT_OPTS}
            onChange={setEffort}
          />
        </div>

        <div className="pnl-field">
          <Select
            value={mode}
            ariaLabel="Assistant mode"
            options={MODES.map((m) => ({ value: m.value, label: m.label }))}
            onChange={setMode}
          />
        </div>
        {active && <p className="pnl-note">{active.summary}</p>}

        <div className="ai-chip-row" role="group" aria-label="Attached context scope" data-testid="ai-context-scope">
          <span className="pnl-ctx-label">Context</span>
          {CONTEXT_SCOPES.map((sc) => (
            <button
              key={sc.value}
              type="button"
              className={`ai-chip${contextScope === sc.value ? " ai-chip--active" : ""}`}
              aria-pressed={contextScope === sc.value}
              title={sc.title}
              data-testid={`ai-scope-${sc.value}`}
              onClick={() => setContextScope(sc.value)}
            >
              {sc.label}
            </button>
          ))}
          <button
            type="button"
            className="ai-chip"
            data-testid="ai-attach-sheet-image"
            disabled={!hasDoc || running}
            title="Capture a snapshot of the active sheet to attach with your prompt"
            onClick={() => void captureSheetImage()}
          >
            Capture Sheet
          </button>
        </div>
        {pendingImage && (
          <div className="sigreq-row" data-testid="ai-visual-preview">
            <img
              src={pendingImage.dataUrl}
              alt={pendingImage.label}
              style={{ maxWidth: 64, maxHeight: 42, borderRadius: 4, objectFit: "cover" }}
            />
            <span className="hint">{pendingImage.label}</span>
            <button
              type="button"
              className="tool"
              onClick={() => setPendingImage(null)}
            >
              Remove Image
            </button>
          </div>
        )}

        {/* ⚠ The ONLY scrolling region, and the reasons live inside it with the
            transcript. `.pnl-body` is itself `overflow-y: auto`, so leaving a
            tall block above the composer scrolls the whole panel and pushes
            Send below the fold — measured on screen, with all three blocking
            reasons showing. Inline `flex`/`minHeight`/`overflowY` rather than a
            new class, for `ApprovalDialog`'s reason: `tokens.css` is shared
            byte-for-byte with `amalgative_draft`. */}
        <div
          ref={scrollRef}
          className="pnl-scroll"
          style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto" }}
        >
          {/* Not a greyed button with no explanation: `preflight` returns
              reasons precisely so the panel can show them, and a dead control
              the user cannot account for is a bug this app has shipped once. */}
          {blocked && (
            <div className="pnl-section">
              <span className="pnl-subhead">{tr("ai.notConfigured")}</span>
              <ul className="pnl-list">
                {reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <button
                type="button"
                className="pnl-btn"
                onClick={() => shell.openSettings({ group: "Connections", sub: "AI" })}
              >
                Open AI Settings…
              </button>
            </div>
          )}
          {/* ⚠ Suppressed while blocked: "Ask a question…" under a list of
              reasons it cannot answer one is an instruction that contradicts
              the paragraph above it. */}
          {entries.length === 0 ? (
            !blocked && (
              <>
                <p className="pnl-empty-msg">
                  Ask a question, pick a quick action, or select an AEC profile. Each turn undoes in one step.
                </p>
                <div className="ai-prompt-chips" data-testid="ai-quick-prompts">
                  {AI_QUICK_PROMPTS.map((qp) => (
                    <button
                      key={qp.id}
                      type="button"
                      className="ai-prompt-chip"
                      disabled={running}
                      title={qp.prompt}
                      onClick={() => void sendQuickPrompt(qp.prompt, { mode: qp.mode, scope: qp.scope })}
                    >
                      {qp.label}
                    </button>
                  ))}
                </div>
              </>
            )
          ) : (
            <ul className="pnl-hist" role="list">
              {entries.map((e) => (
                <li key={e.id}>
                  <Entry entry={e} hasDoc={hasDoc} onPlaceNote={(text) => void placeAsNote(text)} />
                </li>
              ))}
            </ul>
          )}
          {/* ⚠ The live text REPLACES the "Thinking…" line rather than sitting
              under it: two progress affordances for one turn read as two things
              happening. The note stays for the gap before the first token,
              which on a reasoning model can be most of the turn. */}
          {running && !streaming && (
            <p className="pnl-note">Thinking…</p>
          )}
          {running && streaming && (
            /* ⚠ The SAME classes a committed transcript row uses. This panel's
               rule is that every className here already exists in `tokens.css`
               and a test asserts it — an invented one renders as an unstyled
               box and passes all five gates. `ai-msg--assistant` was exactly
               that mistake, caught by grepping the stylesheet rather than by
               any compiler. */
            <div className="pnl-hist-row">
              <span className="pnl-hist-main">
                {/* ⚠ Marked in TEXT, not by styling alone: the committed line
                    that replaces this looks the same, and a reader has to be
                    able to tell a partial answer from a finished one. */}
                <span className="pnl-hist-label">Writing…</span>
                <AiMarkdown text={streaming} />
              </span>
            </div>
          )}
          <div className="pnl-section ai-spec-box" data-testid="ai-spec-crosscheck">
            <div className="pnl-row-wrap">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="ai-spec-toggle"
                onClick={() => setSpecOpen((v) => !v)}
              >
                {specOpen ? "▾ Spec vs. Drawing Cross-Check" : "▸ Spec vs. Drawing Cross-Check"}
              </button>
              {specFindings.length > 0 && (
                <span className="hint">{specFindings.length} finding{specFindings.length === 1 ? "" : "s"}</span>
              )}
            </div>
            {specOpen && (
              <>
                <div className="pnl-row-wrap">
                  <span data-testid="ai-spec-mode">
                    <Select<SpecAuditMode>
                      className="pnl-input"
                      ariaLabel="QA audit mode"
                      value={specMode}
                      onChange={(next) => {
                        setSpecSheetFilter(null);
                        setSpecMode(next);
                      }}
                      options={[
                        { value: "drawing", label: tr("ai.modeDrawing") },
                        { value: "submittal", label: tr("ai.modeSubmittal") },
                        { value: "qa", label: tr("ai.modeQa") },
                      ]}
                    />
                  </span>
                </div>
                {specMode !== "qa" && (
                  <>
                    <div className="pnl-row-wrap">
                      <input
                        ref={specFileRef}
                        type="file"
                        accept=".pdf,.txt,.md,.amspec,.json"
                        className="sr-only"
                        data-testid="ai-spec-file-input"
                        onChange={(ev) => {
                          const file = ev.target.files?.[0];
                          ev.target.value = "";
                          if (!file) return;
                          void extractTextFromSpecFile(file)
                            .then((out) => setSpecInput(out.label, out.text))
                            .catch((err) =>
                              useAiPanelStore.setState({
                                specError: err instanceof Error ? err.message : String(err),
                              }),
                            );
                        }}
                      />
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => specFileRef.current?.click()}
                      >
                        Attach Spec PDF/TXT/.amspec…
                      </button>
                      {specLabel && <span className="hint">{specLabel}</span>}
                      {(specText || submittalText || specFindings.length > 0) && (
                        <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={clearSpecInput}>
                          Clear
                        </button>
                      )}
                    </div>
                    <textarea
                      className="pnl-input"
                      rows={3}
                      data-testid="ai-spec-textarea"
                      aria-label="Specification text for cross-check"
                      placeholder="Paste a spec section (e.g. SECTION 09 29 00… ASTM C1396, 2-hr UL 263) or attach a PDF…"
                      value={specText}
                      onChange={(ev) => setSpecInput(specLabel || "Pasted Spec", ev.target.value)}
                    />
                  </>
                )}
                {specMode === "submittal" && (
                  <>
                    <div className="pnl-row-wrap">
                      <input
                        ref={submittalFileRef}
                        type="file"
                        accept=".pdf,.txt,.md"
                        className="sr-only"
                        data-testid="ai-submittal-file-input"
                        onChange={(ev) => {
                          const file = ev.target.files?.[0];
                          ev.target.value = "";
                          if (!file) return;
                          void extractTextFromSpecFile(file)
                            .then((out) => setSubmittalInput(out.label, out.text))
                            .catch((err) =>
                              useAiPanelStore.setState({
                                specError: err instanceof Error ? err.message : String(err),
                              }),
                            );
                        }}
                      />
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => submittalFileRef.current?.click()}
                      >
                        Attach Submittal PDF/TXT…
                      </button>
                      {submittalLabel && <span className="hint">{submittalLabel}</span>}
                      {submittalText && (
                        <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={clearSubmittalInput}>
                          Clear Submittal
                        </button>
                      )}
                    </div>
                    <textarea
                      className="pnl-input"
                      rows={3}
                      data-testid="ai-submittal-textarea"
                      aria-label="Submittal cut sheet text"
                      placeholder="Paste vendor submittal data or attach PDF/TXT…"
                      value={submittalText}
                      onChange={(ev) => setSubmittalInput(submittalLabel || "Pasted Submittal", ev.target.value)}
                    />
                    {(() => {
                      const reqs = specText
                        .split(/\r?\n/)
                        .filter((ln) => /^Submittals:\s+/i.test(ln.trim()))
                        .flatMap((ln) => ln.trim().replace(/^Submittals:\s+/i, "").split(";"))
                        .map((s) => s.trim())
                        .filter(Boolean);
                      if (reqs.length === 0) return null;
                      const hay = submittalText.toLowerCase();
                      return (
                        <div className="pnl-row-wrap" data-testid="ai-submittal-checklist">
                          {reqs.map((r, i) => {
                            const hit = hay.length > 0 && hay.includes(r.toLowerCase());
                            return (
                              <span
                                key={`${r}-${i}`}
                                className={`ai-chip${hit ? " ai-chip--active" : ""}`}
                                title={hit ? "Matched in attached submittal text" : "Missing from attached submittal text"}
                              >
                                {hit ? "✓" : "○"} {r}
                              </span>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </>
                )}
                <div className="pnl-row-wrap">
                  {specMode !== "submittal" && (
                    <span data-testid="ai-spec-scope">
                      <Select<"sheet" | "openDocs" | "set">
                        className="pnl-input"
                        ariaLabel="Spec cross-check scope"
                        value={specScope}
                        onChange={(next) => {
                          setSpecSheetFilter(null);
                          setSpecScope(next);
                        }}
                        options={[
                          { value: "sheet", label: "Scope: Active Sheet" },
                          { value: "openDocs", label: "Scope: All Open Docs" },
                          { value: "set", label: "Scope: Current Set" },
                        ]}
                      />
                    </span>
                  )}
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    data-testid="ai-spec-run"
                    disabled={
                      specBusy ||
                      (specMode === "drawing" && !specText.trim()) ||
                      (specMode === "submittal" && (!specText.trim() || !submittalText.trim()))
                    }
                    onClick={() => {
                      setSpecSheetFilter(null);
                      void runSpecCrossCheck();
                    }}
                  >
                    {specBusy ? "Checking…" : specMode === "qa" ? "Run Sheet QA" : "Run Cross-Check"}
                  </button>
                  {specError && <span className="hint">{specError}</span>}
                </div>
                {specMatrix.length > 0 && (
                  <div className="ai-spec-matrix" data-testid="ai-spec-matrix">
                    {specMatrix.map((row) => (
                      <button
                        key={row.sheetLabel}
                        type="button"
                        className={`ai-spec-matrix-chip ai-spec-matrix-chip--${row.status}`}
                        onClick={() => {
                          setSpecSheetFilter((cur) => (cur === row.sheetLabel ? null : row.sheetLabel));
                          if (row.docId) {
                            useDocumentsStore.getState().setActiveDoc(row.docId);
                            if (row.page !== undefined) useDocumentsStore.getState().setCurrentPage(row.docId, row.page);
                          }
                        }}
                        title={`${row.criticalCount} critical, ${row.warningCount} warning, ${row.infoCount} info`}
                      >
                        {row.sheetLabel}: {row.status.toUpperCase()}
                      </button>
                    ))}
                  </div>
                )}
                {specFindings.length > 0 && (
                  <>
                    {specFindings.some((f) => f.severity !== "info") && (
                      <div className="pnl-row-wrap">
                        <button
                          type="button"
                          className="pnl-btn2 pnl-btn2--sm"
                          data-testid="ai-spec-bulk-rfi"
                          onClick={() => createRfisFromSpecFindings(shownSpecFindings)}
                        >
                          Create All RFIs
                        </button>
                        <button
                          type="button"
                          className="pnl-btn2 pnl-btn2--sm"
                          data-testid="ai-spec-bulk-punch"
                          onClick={() => createPunchesFromSpecFindings(shownSpecFindings)}
                        >
                          Add All Punches
                        </button>
                        <button
                          type="button"
                          className="pnl-btn2 pnl-btn2--sm"
                          data-testid="ai-matrix-export-xlsx"
                          onClick={() => {
                            void exportComplianceMatrixToDisk("xlsx", {
                              title: "Submittal Compliance Matrix",
                              specName: specLabel || undefined,
                              summaries: specMatrix,
                              findings: shownSpecFindings,
                            });
                          }}
                        >
                          Export .xlsx
                        </button>
                        <button
                          type="button"
                          className="pnl-btn2 pnl-btn2--sm"
                          data-testid="ai-matrix-export-pdf"
                          onClick={() => {
                            void exportComplianceMatrixToDisk("pdf", {
                              title: "Submittal Compliance Matrix",
                              specName: specLabel || undefined,
                              summaries: specMatrix,
                              findings: shownSpecFindings,
                            });
                          }}
                        >
                          Export .pdf
                        </button>
                        {specSheetFilter && (
                          <button
                            type="button"
                            className="pnl-btn2 pnl-btn2--sm"
                            onClick={() => setSpecSheetFilter(null)}
                          >
                            Show All
                          </button>
                        )}
                      </div>
                    )}
                    <div className="pnl-list" data-testid="ai-spec-findings">
                      {shownSpecFindings.map((f) => (
                        <div key={f.id} className="ai-spec-finding">
                          <div className="pnl-row-wrap">
                            <span className={`ai-spec-sev ai-spec-sev--${f.severity}`}>
                              {f.severity}
                            </span>
                            <strong>{f.title}</strong>
                            <span className="hint">
                              {f.sheetLabel ? `${f.sheetLabel} · ` : ""}
                              {f.specSection} · {f.source === "ai" ? "AI" : "Local"}
                            </span>
                          </div>
                          <p className="hint">{f.requirement}</p>
                          <p className="hint">{f.drawingEvidence}</p>
                          <div className="ai-entry-actions">
                            <button
                              type="button"
                              className="pnl-btn2 pnl-btn2--sm"
                              data-testid="ai-spec-finding-rfi"
                              onClick={() => createRfiFromAiDraft(formatFindingAsDraftText(f))}
                            >
                              Create RFI
                            </button>
                            <button
                              type="button"
                              className="pnl-btn2 pnl-btn2--sm"
                              data-testid="ai-spec-finding-punch"
                              onClick={() => createPunchFromAiDraft(formatFindingAsDraftText(f))}
                            >
                              Add Punch
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
          <div className="pnl-section ai-presets-box">
            <div className="pnl-row-wrap">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="ai-presets-toggle"
                onClick={() => setPresetsOpen((v) => !v)}
              >
                {presetsOpen ? "▾ Saved Prompts" : "▸ Saved Prompts"}
              </button>
              {customPrompts.length > 0 && (
                <span className="hint">{customPrompts.length}</span>
              )}
            </div>
            {presetsOpen && (
              <>
                <div className="pnl-row-wrap">
                  <input
                    type="text"
                    className="pnl-input"
                    placeholder="Preset name (uses draft below)"
                    aria-label="Saved prompt name"
                    value={presetLabel}
                    onChange={(ev) => setPresetLabel(ev.target.value)}
                  />
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="ai-preset-save"
                    disabled={!presetLabel.trim() || !draft.trim()}
                    onClick={() => {
                      addCustomPrompt({
                        label: presetLabel,
                        prompt: draft,
                        scope: contextScope,
                        mode,
                      });
                      setPresetLabel("");
                    }}
                  >
                    Save Prompt
                  </button>
                </div>
                <div className="ai-presets-list" data-testid="ai-presets-list">
                  {customPrompts.length === 0 ? (
                    <span className="hint">No saved prompts yet.</span>
                  ) : (
                    customPrompts.map((cp) => (
                      <div key={cp.id} className="ai-preset-row">
                        <button
                          type="button"
                          className="ai-prompt-chip"
                          disabled={running}
                          title={cp.prompt}
                          onClick={() => void sendQuickPrompt(cp.prompt, { mode: cp.mode, scope: cp.scope })}
                        >
                          {cp.label}
                        </button>
                        <button
                          type="button"
                          className="pnl-btn2 pnl-btn2--sm"
                          aria-label={`Delete preset ${cp.label}`}
                          onClick={() => removeCustomPrompt(cp.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* ⚠ `flex: 0 0 auto` — a flex child shrinks by default, and the
            textarea is the tallest thing here, so without it the composer is
            what gives way when the transcript is long. */}
        <div className="pnl-composer" style={{ flex: "0 0 auto" }}>
          <textarea
            className="pnl-input"
            placeholder={blocked ? "Configure AI in Settings…" : tr("ai.askPlaceholder")}
            rows={3}
            value={draft}
            disabled={blocked || running}
            aria-label="AI prompt"
            onChange={(ev) => setDraft(ev.target.value)}
            onKeyDown={(ev) => {
              // ⌘/Ctrl+Enter sends; a bare Enter is a newline, because a prompt
              // describing a drawing is routinely several lines.
              if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
                ev.preventDefault();
                if (canSend) void send();
              }
            }}
          />
          <div className="ai-composer-foot">
            <span>{draft.length} chars · Ctrl+Enter to send</span>
            {running ? (
              <button
                className="pnl-btn"
                disabled={!runId}
                title="Stop current response"
                onClick={() => void cancel()}
              >
                Stop
              </button>
            ) : (
              <button
                className="pnl-btn"
                disabled={!canSend}
                aria-disabled={!canSend}
                onClick={() => void send()}
              >
                Send
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * One transcript line.
 *
 * ⚠ **A tool card shows the RESOLVED PARAMS**, the same discipline
 * `ApprovalDialog` follows for the same reason (§H1.3): the model saying *"I'll
 * tidy up a few strays"* while dispatching `markup.delete` with 400 ids is the
 * failure to design against, and a transcript that recorded the prose instead
 * would leave no way to find out afterwards what actually ran.
 */
function Entry({
  entry,
  hasDoc,
  onPlaceNote,
}: {
  entry: TranscriptEntry;
  hasDoc: boolean;
  onPlaceNote: (text: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [placed, setPlaced] = useState(false);
  const [rfiDone, setRfiDone] = useState(false);
  const [punchDone, setPunchDone] = useState(false);

  const createRfiFromEntry = (text: string) => {
    createRfiFromAiDraft(text);
    setRfiDone(true);
    setTimeout(() => setRfiDone(false), 1800);
  };

  const createPunchFromEntry = (text: string) => {
    if (!createPunchFromAiDraft(text)) return;
    setPunchDone(true);
    setTimeout(() => setPunchDone(false), 1800);
  };
  switch (entry.kind) {
    case "prompt":
      return (
        <div className="pnl-hist-row">
          <span className="pnl-hist-main">
            <span className="pnl-hist-label">You</span>
            <span className="pnl-hist-detail pnl-hist-detail--wrap">{entry.text}</span>
          </span>
        </div>
      );
    case "text":
      return (
        <div className="pnl-hist-row">
          <span className="pnl-hist-main">
            <AiMarkdown text={entry.text} />
          </span>
          <div className="ai-entry-actions">
            {hasDoc && (
              <>
                <button
                  type="button"
                  className="pnl-head-btn"
                  title="Place this answer on the current sheet as a callout note"
                  onClick={() => {
                    onPlaceNote(entry.text);
                    setPlaced(true);
                    setTimeout(() => setPlaced(false), 1500);
                  }}
                >
                  {placed ? "Placed" : "Note"}
                </button>
                <button
                  type="button"
                  className="pnl-head-btn"
                  data-testid="ai-create-rfi"
                  title="Draft a structured RFI entry in the RFI Log from this answer"
                  onClick={() => createRfiFromEntry(entry.text)}
                >
                  {rfiDone ? "RFI Added" : "Create RFI"}
                </button>
                <button
                  type="button"
                  className="pnl-head-btn"
                  data-testid="ai-draft-rfi-pdf"
                  title="Export an enriched RFI PDF with extracted CSI spec and sheet citations"
                  onClick={() => void exportEnrichedRfiPdfFromAiDraft(entry.text)}
                >
                  RFI PDF
                </button>
                <button
                  type="button"
                  className="pnl-head-btn"
                  data-testid="ai-create-punch"
                  title="Create a Punch List flag on the current sheet from this answer"
                  onClick={() => createPunchFromEntry(entry.text)}
                >
                  {punchDone ? "Punch Added" : "Add Punch"}
                </button>
              </>
            )}
            <button
              type="button"
              className="pnl-head-btn"
              title="Copy response"
              onClick={() => {
                void navigator.clipboard?.writeText(entry.text);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      );
    case "tool":
      return (
        <div className="pnl-hist-row">
          <span className="pnl-hist-main">
            <span className="pnl-hist-label">
              {entry.ok ? "Ran" : "Failed"} · {entry.name}
            </span>
            <Params value={entry.input} />
            {!entry.ok && <span className="pnl-hist-detail pnl-hist-detail--wrap">{String(entry.result)}</span>}
          </span>
        </div>
      );
    case "blocked":
      return (
        <div className="pnl-hist-row">
          <span className="pnl-hist-main">
            <span className="pnl-hist-label">Refused · {entry.name}</span>
            <Params value={entry.input} />
            <span className="pnl-hist-detail pnl-hist-detail--wrap">{entry.reason}</span>
          </span>
        </div>
      );
    case "stopped":
      return (
        <div className="pnl-hist-row">
          <span className="pnl-hist-main">
            <span className="pnl-hist-detail pnl-hist-detail--wrap">{entry.reason}</span>
          </span>
        </div>
      );
    case "error":
      return (
        <div className="pnl-hist-row">
          <span className="pnl-hist-main">
            <span className="pnl-hist-label">Error</span>
            <span className="pnl-hist-detail pnl-hist-detail--wrap">{entry.text}</span>
          </span>
        </div>
      );
    case "summary":
      return <p className="pnl-note">{entry.text}</p>;
  }
}

/**
 * The parameters an action was called with, verbatim.
 *
 * ⚠ A BARE `<pre>` with inline styles, for the reason `ApprovalDialog` records:
 * the obvious `className="pnl-pre"` exists nowhere in `tokens.css` and would
 * render unstyled while passing all five gates, and adding a rule means a second
 * commit in `amalgative_draft`. Inline styles are type-checked and scoped.
 *
 * ⚠ `overflow: auto` matters — `markup.delete` with 400 ids is §H1.3's own
 * example, and a params block that overflows hides what actually ran.
 */
function Params({ value }: { value: Record<string, unknown> }) {
  if (!value || Object.keys(value).length === 0) return null;
  return (
    <details style={{ marginTop: 2 }}>
      <summary style={{ cursor: "pointer", fontSize: "0.85em", opacity: 0.78 }}>
        Parameters ({Object.keys(value).length})
      </summary>
      <pre
        style={{
          maxHeight: "12em",
          overflow: "auto",
          margin: "2px 0 0",
          fontSize: "0.85em",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          opacity: 0.85,
        }}
      >
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  );
}
