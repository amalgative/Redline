import { create } from "zustand";
import { MAX_HISTORY_TURNS, type HistoryTurn, type ImageAttachment } from "../engine/ai/runtime";
import { subscribeAiStream } from "../engine/ai/stream";
import { conductor, type DispatchResult } from "../engine/conductor/conductor";
import type { TurnEvent } from "../engine/ai/agent";
import { docRegistry } from "../engine/documents/registry";
import { pageSnapshotDataUrl } from "../engine/pages/pageSnapshot";
import { base64Of } from "../engine/ocr/pipeline";
import { extractSchedulesFromPage } from "../engine/schedule/extractSchedules";
import {
  buildSpecCrossCheckPrompt,
  buildSubmittalVsSpecPrompt,
  deterministicSubmittalVsSpecCheck,
  parseSpecCrossCheckFindings,
  runMultiSheetSpecPreCheck,
  type SpecFinding,
} from "../engine/ai/specCrossCheck";
import { runSheetQaAudit } from "../engine/ai/sheetQaAudit";
import { getMultiSheetTextsForCrossCheck, getSheetsForQaAudit } from "./aiSpecActions";
import { useDocumentsStore } from "./documentsStore";
import { useModel3DStore } from "./model3dStore";

/**
 * The AI panel's state (`spec_hard.md` §H1.5: *"replace the stub: transcript,
 * composer, tool-call cards"*).
 *
 * ⚠ **The logic lives here and not in the component**, for the same reason
 * `aiApprovalStore` gives: this repo has no jsdom and no React testing library,
 * so anything inside a component is testable only by scanning its source.
 * Everything that can be got wrong — the mode → action mapping, the transcript
 * mapping, a failed dispatch, a thrown dispatch, and clearing `running` on every
 * path — is in this file and tested properly.
 *
 * ⚠⚠ **The panel dispatches through the CONDUCTOR, never through
 * `aiRunProfile` directly.** §0.3 makes the conductor the one schema-validated
 * seam; going around it would give the panel a path the MCP bridge and the
 * Action Wizard do not have, and the profile id would stop being validated
 * against `PROFILE_IDS` on the way in.
 *
 * ⚠⚠ **This panel is NOT the approval gate.** `App.tsx` installs
 * `aiApprovalStore.request` as the host's `confirm` and mounts `ApprovalDialog`
 * unconditionally, because a dispatch can arrive from the MCP bridge with no
 * panel open. Nothing here may re-implement or bypass that — see §H1.3.
 */

/** The composer's mode when the question goes to the model with no tools. */
export const ASK_MODE = "ask";

export type ContextScope = "none" | "page" | "selection" | "markups" | "bim" | "schedules" | "visual";
export type AiEffort = "low" | "medium" | "high";
export type SpecAuditMode = "drawing" | "submittal" | "qa";

export interface CustomAiPromptPreset {
  id: string;
  label: string;
  prompt: string;
  scope: ContextScope;
  mode: string;
}

const CUSTOM_PROMPTS_KEY = "amalgative-redline:ai-prompts-v1";

function loadCustomPrompts(): CustomAiPromptPreset[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(CUSTOM_PROMPTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is CustomAiPromptPreset =>
          Boolean(x) &&
          typeof x.id === "string" &&
          typeof x.label === "string" &&
          typeof x.prompt === "string" &&
          typeof x.scope === "string" &&
          typeof x.mode === "string",
      )
      .slice(0, 30);
  } catch {
    return [];
  }
}

function saveCustomPrompts(presets: readonly CustomAiPromptPreset[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(CUSTOM_PROMPTS_KEY, JSON.stringify(presets.slice(0, 30)));
  } catch {
    // Storage quota or unavailable in headless tests.
  }
}

export const CONTEXT_SCOPES: readonly { value: ContextScope; label: string; title: string }[] = [
  { value: "none", label: "None", title: "Send prompt only (let profile tools fetch context if needed)" },
  { value: "page", label: "Page", title: "Attach extracted text from the active page" },
  { value: "selection", label: "Selection", title: "Attach the currently selected markups" },
  { value: "markups", label: "Markups", title: "Attach a summary of all markups in the document" },
  { value: "bim", label: "BIM / Pins", title: "Attach 3D model issue pins, viewpoints, sheet links, and selected markups" },
  { value: "schedules", label: "Schedules", title: "Attach extracted schedule tables from the active page" },
  { value: "visual", label: "Sheet Image", title: "Attach rendered current sheet image for AI visual plan review" },
];

export const AI_QUICK_PROMPTS: readonly {
  id: string;
  label: string;
  mode: string;
  scope: ContextScope;
  prompt: string;
}[] = [
  {
    id: "summarize-page",
    label: "Summarize Page",
    mode: "docExplainer",
    scope: "page",
    prompt: "Summarize the key notes, callouts, and technical requirements on the current sheet.",
  },
  {
    id: "audit-markups",
    label: "Audit Markups",
    mode: "markupAuditor",
    scope: "markups",
    prompt: "Audit the markups on this drawing for unresolved issues, missing subjects, or open items.",
  },
  {
    id: "draft-rfi",
    label: "Draft RFI",
    mode: "docExplainer",
    scope: "selection",
    prompt: "Draft a concise RFI based on the selected markups and active sheet context, including question and suggested resolution.",
  },
  {
    id: "draft-rfi-bim",
    label: "Coordinated BIM RFI",
    mode: "docExplainer",
    scope: "bim",
    prompt: "Draft a coordinated RFI summarizing open 3D BIM issue pins, clash locations, and related 2D markups with recommended resolution steps.",
  },
  {
    id: "group-punch-trade",
    label: "Group Punch List by Trade",
    mode: "markupAuditor",
    scope: "markups",
    prompt: "Group all open review markups into a punch list organized by construction trade (Architectural, Structural, Mechanical, Electrical, Plumbing, Fire Protection).",
  },
  {
    id: "normalize-schedule",
    label: "Normalize Schedule Table",
    mode: "docExplainer",
    scope: "schedules",
    prompt: "Normalize the extracted schedule tables: standardize headers, flag missing values or wrapped cells, and summarize total quantities by mark or type.",
  },
  {
    id: "action-items",
    label: "Extract Action Items",
    mode: "docExplainer",
    scope: "page",
    prompt: "Extract a checklist of concrete action items and deliverables from this sheet.",
  },
  {
    id: "check-scales",
    label: "Check Scale & Specs",
    mode: "docExplainer",
    scope: "page",
    prompt: "Identify drawing scale notes, units, codes, or spec references on the current page.",
  },
  {
    id: "visual-plan-review",
    label: "Visual Plan Review",
    mode: "docExplainer",
    scope: "visual",
    prompt: "Inspect this rendered drawing sheet image for missing callouts, overlapping notes, revision cloud updates, or coordination conflicts.",
  },
];

/**
 * One line of the transcript.
 *
 * ⚠ The four middle kinds mirror {@link TurnEvent} exactly, on purpose. §H1.6
 * gate 4 asks that *"the gate blocks `markup.delete` and the transcript shows
 * the blocked call"* — a transcript that folded `blocked` into `stopped`, or
 * dropped it, would make a refused agent and a well-behaved one look identical.
 */
export type TranscriptEntry =
  | { id: number; kind: "prompt"; text: string; mode: string }
  | { id: number; kind: "text"; text: string }
  | { id: number; kind: "tool"; name: string; input: Record<string, unknown>; ok: boolean; result: unknown }
  | { id: number; kind: "blocked"; name: string; input: Record<string, unknown>; reason: string }
  | { id: number; kind: "stopped"; reason: string }
  /** A dispatch that failed, or threw. Shown, never swallowed. */
  | { id: number; kind: "error"; text: string }
  /** Steps / changes / why it stopped, after a turn. */
  | { id: number; kind: "summary"; text: string };

let nextId = 1;
const id = () => nextId++;

/** Test seam: transcript ids are monotonic, so a test can pin them. */
export function resetTranscriptIds(): void {
  nextId = 1;
}

interface AiPanelStore {
  /** Oldest first — the panel renders it top to bottom. */
  entries: TranscriptEntry[];
  /** `ASK_MODE`, or a profile id from `PROFILE_IDS`. */
  mode: string;
  draft: string;
  /**
   * The assistant's text as it streams, before the turn finishes.
   *
   * ⚠ Cleared on `end` and replaced by the real transcript entries: this is a
   * PREVIEW, never the record. Leaving it up would show the answer twice — once
   * live and once as the committed line — and the two can differ, because the
   * transcript is built from the turn's events and this is raw provider text.
   */
  streaming: string;
  /**
   * The run this panel adopted, or null.
   *
   * ⚠ In the STORE as well as in the module-level `adopted`, because the panel
   * needs it to enable Cancel — and a component cannot read a module variable
   * reactively. The two are set together; `adopted` is what the subscriber
   * filters on, this is what the view renders from.
   */
  runId: string | null;
  /** Ask the running turn to stop. */
  cancel: (dispatch?: Dispatch) => Promise<void>;
  /**
   * A turn is in flight.
   *
   * ⚠ Load-bearing beyond the spinner: `send` refuses to start a second turn
   * while one is running. Two overlapping turns would put two requests in the
   * approval queue at once, and `ApprovalDialog` shows only `queue[0]` —
   * deliberately, because a stacked dialog lets a click answer the wrong
   * request.
   */
  running: boolean;
  contextScope: ContextScope;
  effort: AiEffort;
  pendingImage: (ImageAttachment & { dataUrl: string }) | null;
  setMode: (mode: string) => void;
  setDraft: (draft: string) => void;
  setContextScope: (scope: ContextScope) => void;
  setEffort: (effort: AiEffort) => void;
  setPendingImage: (img: (ImageAttachment & { dataUrl: string }) | null) => void;
  captureSheetImage: () => Promise<boolean>;
  clear: () => void;
  /** ⚠ `dispatch` is injectable so a turn can be tested without a key. */
  send: (dispatch?: Dispatch) => Promise<void>;
  sendQuickPrompt: (
    prompt: string,
    opts?: { mode?: string; scope?: ContextScope },
    dispatch?: Dispatch,
  ) => Promise<void>;
  placeAsNote: (text: string, dispatch?: Dispatch) => Promise<DispatchResult>;
  specMode: SpecAuditMode;
  specLabel: string;
  specText: string;
  submittalLabel: string;
  submittalText: string;
  specScope: "sheet" | "openDocs" | "set";
  specSheets: { sheetLabel: string; docId: string; page: number }[];
  specFindings: SpecFinding[];
  specBusy: boolean;
  specError: string | null;
  customPrompts: CustomAiPromptPreset[];
  setSpecMode: (mode: SpecAuditMode) => void;
  setSpecInput: (label: string, text: string) => void;
  setSubmittalInput: (label: string, text: string) => void;
  setSpecScope: (scope: "sheet" | "openDocs" | "set") => void;
  clearSpecInput: () => void;
  clearSubmittalInput: () => void;
  addCustomPrompt: (preset: Omit<CustomAiPromptPreset, "id">) => void;
  removeCustomPrompt: (id: string) => void;
  runSpecCrossCheck: (dispatch?: Dispatch) => Promise<void>;
}

export type Dispatch = (name: string, params: unknown) => Promise<DispatchResult>;

const defaultDispatch: Dispatch = (name, params) => conductor.dispatch(name, params);

/**
 * A finished `ai.runProfile` result as transcript lines.
 *
 * ⚠ The result arrives as `unknown` — `DispatchResult.result` is deliberately
 * untyped, because `dispatch` is the boundary an MCP client also crosses. So
 * every field is read defensively rather than asserted: a shape change upstream
 * must degrade to a visible line, not to a `TypeError` inside a React render.
 */
export function entriesFromTurn(result: unknown): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  const r = (result ?? {}) as Record<string, unknown>;
  const events = Array.isArray(r.events) ? (r.events as TurnEvent[]) : [];

  for (const ev of events) {
    switch (ev?.kind) {
      case "text":
        out.push({ id: id(), kind: "text", text: ev.text });
        break;
      case "tool":
        out.push({ id: id(), kind: "tool", name: ev.name, input: ev.input, ok: ev.ok, result: ev.result });
        break;
      case "blocked":
        out.push({ id: id(), kind: "blocked", name: ev.name, input: ev.input, reason: ev.reason });
        break;
      case "stopped":
        out.push({ id: id(), kind: "stopped", reason: ev.reason });
        break;
      // ⚠ A `default` that DROPS is how a new event kind ships invisibly. The
      // HANDOFF records a switch sweep that ignored `default:` and reported a
      // clean result; this one is loud instead, because an event the panel does
      // not understand is exactly the thing worth seeing.
      default:
        out.push({
          id: id(),
          kind: "error",
          text: `The assistant reported something this panel does not understand: ${JSON.stringify(ev)}`,
        });
    }
  }

  out.push({ id: id(), kind: "summary", text: turnSummary(r) });
  return out;
}

/**
 * ⚠ **`mutations` is stated in as many words, not implied.** §H1.3 makes undo
 * the backstop and §H1.6 gate 3 requires one ⌘Z to reverse the whole turn — a
 * user who cannot tell whether the drawing changed cannot know whether to press
 * it. `0` is worth saying too: "it read and answered" is a different outcome
 * from "it drew something", and silence looks the same as both.
 */
export function turnSummary(r: Record<string, unknown>): string {
  const steps = typeof r.steps === "number" ? r.steps : 0;
  const mutations = typeof r.mutations === "number" ? r.mutations : 0;
  const stop = typeof r.stopReason === "string" ? r.stopReason : "unknown";
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const changes =
    mutations === 0
      ? "no changes to the document"
      : `${plural(mutations, "change")} — one Undo reverses the whole turn`;
  return `${plural(steps, "step")} · ${changes} · stopped: ${STOP_WORDING[stop] ?? stop}`;
}

/**
 * ⚠ Plain words for the wire's stop reasons. `max_steps` and `max_tokens` in
 * particular read as success otherwise: the turn ended without an error and
 * without finishing, and the difference is the whole point of showing it.
 */
const STOP_WORDING: Record<string, string> = {
  end_turn: "finished",
  max_steps: "step limit reached — it was still going, and nothing further was run",
  max_tokens: "length limit reached — the answer is cut short",
  refusal: "the model refused",
  error: "error",
  cancelled: "cancelled",
};

/**
 * The run this panel is showing, or null.
 *
 * ⚠⚠ ONE run, adopted at its `start`. `stream.ts` is a global channel and an MCP
 * client's turn can genuinely overlap the panel's, so painting whatever arrived
 * last would show the panel someone else's prose. The panel adopts the first
 * `start` that arrives while IT is running and ignores every other run until
 * that one ends.
 */
let adopted: string | null = null;

/**
 * The conversation so far, as `ai.runProfile` wants it.
 *
 * ⚠⚠ Built from the TRANSCRIPT, which is the record, rather than kept as a
 * second list beside it. Two structures holding "what was said" drift the first
 * time one of them is cleared, and `clear()` already exists.
 *
 * ⚠ Only `prompt` (the user) and `text` (the assistant) become history. A
 * `tool` line is what the assistant DID, and the params carry text only — see
 * `HistoryTurn`. Feeding a tool line in as assistant prose would tell the model
 * it had said "markup.draw", which it did not.
 * ⚠ `error` and `stopped` lines are excluded too: they are the app talking about
 * the turn, not either party in it.
 *
 * ⚠ Trimmed to the LAST `MAX_HISTORY_TURNS`, and the cap refuses rather than
 * truncates on the action side — so the panel does the dropping deliberately and
 * visibly here, instead of discovering a zod error mid-conversation.
 */
function historyFrom(entries: TranscriptEntry[]): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  for (const e of entries) {
    if (e.kind === "prompt") out.push({ role: "user", text: e.text });
    else if (e.kind === "text") out.push({ role: "assistant", text: e.text });
  }
  return out.slice(-MAX_HISTORY_TURNS);
}

export const useAiPanelStore = create<AiPanelStore>((set, get) => ({
  entries: [],
  streaming: "",
  runId: null,
  mode: ASK_MODE,
  draft: "",
  running: false,
  contextScope: "none",
  effort: "high",
  pendingImage: null,
  specMode: "drawing",
  specLabel: "",
  specText: "",
  submittalLabel: "",
  submittalText: "",
  specScope: "sheet",
  specSheets: [],
  specFindings: [],
  specBusy: false,
  specError: null,
  customPrompts: loadCustomPrompts(),

  setMode: (mode) => set({ mode }),
  setDraft: (draft) => set({ draft }),
  setContextScope: (contextScope) => set({ contextScope }),
  setEffort: (effort) => set({ effort }),
  setPendingImage: (pendingImage) => set({ pendingImage }),
  captureSheetImage: async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return false;
    const page = active.currentPage ?? 0;
    const dataUrl = await pageSnapshotDataUrl(active.id, page, { includeMarkups: true, scale: 1.25 });
    if (!dataUrl) return false;
    const b64 = base64Of(dataUrl);
    if (!b64) return false;
    const mimeMatch = /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(dataUrl);
    const mediaType = (mimeMatch?.[1]?.toLowerCase() ?? "image/png") as "image/png" | "image/jpeg" | "image/webp";
    set({
      pendingImage: {
        mediaType,
        data: b64,
        dataUrl,
        label: `${active.name} · Page ${page + 1}`,
      },
    });
    return true;
  },
  clear: () => set({ entries: [], pendingImage: null }),

  /**
   * Ask the running turn to stop.
   *
   * ⚠⚠ Through the CONDUCTOR, like everything else this panel does — the same
   * §0.3 rule that keeps `send` off `aiRunProfile`. `ai.cancelRun` is therefore
   * reachable from the MCP bridge too, which is the point: "stop what you are
   * doing" is exactly an instruction an AI client should be able to carry out.
   *
   * ⚠ `running` is NOT cleared here. The turn ends on its own terms — the loop
   * notices the flag at its next step boundary and returns a `cancelled` stop
   * reason with a transcript — and clearing the spinner early would tell the
   * user it had stopped while it was still finishing a provider round-trip.
   *
   * ⚠ Takes the same injectable `dispatch` as `send`, so the refusal path is
   * testable without a conductor.
   */
  cancel: async (dispatch = defaultDispatch) => {
    const { runId } = get();
    if (!runId) return;
    await dispatch("ai.cancelRun", { runId });
  },

  send: async (dispatch = defaultDispatch) => {
    const { draft, mode, running, contextScope, effort, pendingImage } = get();
    const prompt = draft.trim();
    // ⚠ Both guards, and neither is cosmetic: an empty prompt fails `ai.ask`'s
    // `min(1)` at the schema and would render as an error the user caused by
    // pressing a button they should not have been offered.
    if (running || !prompt) return;

    const append = (...items: TranscriptEntry[]) => set((s) => ({ entries: [...s.entries, ...items] }));

    const history = historyFrom(get().entries);
    append({ id: id(), kind: "prompt", text: prompt, mode });
    set({ draft: "", running: true, streaming: "", runId: null });
    adopted = null;

    try {
      let imageAttach = pendingImage;
      if (!imageAttach && contextScope === "visual") {
        await get().captureSheetImage();
        imageAttach = get().pendingImage;
      }
      const imagesPart = imageAttach
        ? {
            images: [
              {
                mediaType: imageAttach.mediaType,
                data: imageAttach.data,
                ...(imageAttach.label ? { label: imageAttach.label } : {}),
              },
            ],
          }
        : {};
      if (imageAttach) set({ pendingImage: null });

      const ctxBlock =
        contextScope === "none" ? "" : await buildAttachedContext(contextScope, dispatch);
      const wirePrompt = ctxBlock ? `${ctxBlock}\n\n${prompt}` : prompt;
      const effortPart = effort !== "high" ? { effort } : {};
      const res =
        mode === ASK_MODE
          ? await dispatch("ai.ask", { prompt: wirePrompt, ...effortPart, ...imagesPart })
          : await dispatch("ai.runProfile", {
              profile: mode,
              prompt: wirePrompt,
              ...(history.length ? { history } : {}),
              ...effortPart,
              ...imagesPart,
            });

      if (!res.ok) {
        // ⚠ The WHOLE error string. `blockingReasons` concatenates every reason
        // a run cannot start, and `runtime.ts` says why both halves matter: a
        // summary here sends the user to fix one of two problems and discover
        // the other on the next attempt.
        append({ id: id(), kind: "error", text: res.error });
      } else if (mode === ASK_MODE) {
        append(...entriesFromAsk(res.result));
      } else {
        append(...entriesFromTurn(res.result));
      }
    } catch (err) {
      // ⚠ `dispatch` is documented never to throw, so this cannot fire today —
      // and it is not decoration: `aiPanelStore.test.ts` injects a throwing
      // dispatch and asserts both the line and that `running` clears. Without
      // it a future throw would leave the panel spinning for ever with no way
      // back, which is worse than any message.
      append({ id: id(), kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ running: false, streaming: "", runId: null });
    }
  },

  sendQuickPrompt: async (prompt, opts, dispatch = defaultDispatch) => {
    if (get().running) return;
    set({
      draft: prompt,
      ...(opts?.mode ? { mode: opts.mode } : {}),
      ...(opts?.scope ? { contextScope: opts.scope } : {}),
    });
    await get().send(dispatch);
  },

  placeAsNote: async (text, dispatch = defaultDispatch) => {
    const clean = text.trim().slice(0, 2000);
    if (!clean) return { ok: false, error: "Nothing to place on the sheet." };
    return await dispatch("markup.draw", {
      type: "callout",
      x: 72,
      y: 72,
      width: 240,
      height: 110,
      tipX: 54,
      tipY: 54,
      content: clean,
    });
  },

  setSpecMode: (specMode) => set({ specMode, specError: null }),
  setSpecInput: (specLabel, specText) => set({ specLabel, specText, specError: null }),
  setSubmittalInput: (submittalLabel, submittalText) => set({ submittalLabel, submittalText, specError: null }),
  setSpecScope: (specScope) => set({ specScope }),
  clearSpecInput: () =>
    set({
      specLabel: "",
      specText: "",
      submittalLabel: "",
      submittalText: "",
      specSheets: [],
      specFindings: [],
      specError: null,
    }),
  clearSubmittalInput: () => set({ submittalLabel: "", submittalText: "", specError: null }),
  addCustomPrompt: (preset) => {
    const label = preset.label.trim();
    const prompt = preset.prompt.trim();
    if (!label || !prompt) return;
    const item: CustomAiPromptPreset = {
      id: `cp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label: label.slice(0, 60),
      prompt: prompt.slice(0, 4000),
      scope: preset.scope,
      mode: preset.mode,
    };
    const next = [item, ...get().customPrompts].slice(0, 30);
    saveCustomPrompts(next);
    set({ customPrompts: next });
  },
  removeCustomPrompt: (presetId) => {
    const next = get().customPrompts.filter((p) => p.id !== presetId);
    saveCustomPrompts(next);
    set({ customPrompts: next });
  },
  runSpecCrossCheck: async (dispatch = defaultDispatch) => {
    const { specMode, specText, specLabel, submittalText, submittalLabel, specScope, specBusy } = get();
    if (specBusy) return;
    if (specMode === "qa") {
      set({ specBusy: true, specError: null });
      try {
        const sheets = await getSheetsForQaAudit(specScope);
        if (sheets.length === 0) {
          set({ specError: "Open a PDF document or set before running Sheet QA.", specFindings: [], specSheets: [] });
          return;
        }
        const sheetMeta = sheets.map((s) => ({ sheetLabel: s.sheetLabel, docId: s.docId, page: s.page }));
        const findings = runSheetQaAudit(sheets);
        set({ specFindings: findings, specSheets: sheetMeta });
      } catch (e) {
        set({ specError: e instanceof Error ? e.message : String(e) });
      } finally {
        set({ specBusy: false });
      }
      return;
    }

    if (specMode === "submittal") {
      if (!specText.trim() || !submittalText.trim()) {
        set({ specError: "Provide both specification text and submittal text to compare." });
        return;
      }
      set({ specBusy: true, specError: null });
      try {
        const subLbl = submittalLabel || "Submittal";
        const baseline = deterministicSubmittalVsSpecCheck(specText, submittalText, subLbl);
        set({
          specFindings: baseline,
          specSheets: [{ sheetLabel: subLbl, docId: "", page: 0 }],
        });
        const res = await dispatch("ai.ask", {
          prompt: buildSubmittalVsSpecPrompt(specText, submittalText, specLabel || "Specification", subLbl),
        });
        if (res.ok) {
          const text = typeof (res.result as { text?: unknown } | undefined)?.text === "string"
            ? (res.result as { text: string }).text
            : "";
          const aiFindings = parseSpecCrossCheckFindings(text).map((f) => ({ ...f, sheetLabel: subLbl }));
          if (aiFindings.length > 0) set({ specFindings: [...aiFindings, ...baseline] });
        }
      } catch (e) {
        set({ specError: e instanceof Error ? e.message : String(e) });
      } finally {
        set({ specBusy: false });
      }
      return;
    }

    if (!specText.trim()) {
      set({ specError: "Attach a spec PDF/TXT or paste a specification section first." });
      return;
    }
    set({ specBusy: true, specError: null });
    try {
      const sheets = await getMultiSheetTextsForCrossCheck(specScope);
      const sheetMeta = sheets.map((s) => ({ sheetLabel: s.sheetLabel, docId: s.docId, page: s.page }));
      const baseline = runMultiSheetSpecPreCheck(specText, sheets);
      set({ specFindings: baseline, specSheets: sheetMeta });
      const combinedText = sheets
        .map((s) => `=== ${s.sheetLabel} ===\n${s.sheetText}`)
        .join("\n\n")
        .slice(0, 8000);
      const res = await dispatch("ai.ask", {
        prompt: buildSpecCrossCheckPrompt(specText, combinedText, specLabel || "Specification"),
      });
      if (res.ok) {
        const text = typeof (res.result as { text?: unknown } | undefined)?.text === "string"
          ? (res.result as { text: string }).text
          : "";
        const aiFindings = parseSpecCrossCheckFindings(text);
        if (aiFindings.length > 0) set({ specFindings: aiFindings });
      }
    } catch (e) {
      // Keep deterministic baseline findings even when AI is unconfigured/offline.
      set({ specError: e instanceof Error ? e.message : String(e) });
    } finally {
      set({ specBusy: false });
    }
  },
}));

/** Gather optional document context cleanly through the conductor read seam. */
export async function buildAttachedContext(
  scope: ContextScope,
  dispatch: Dispatch,
): Promise<string | null> {
  if (scope === "none") return null;
  try {
    if (scope === "page") {
      const [viewRes, textRes] = await Promise.all([
        dispatch("view.get", {}),
        dispatch("page.getText", {}),
      ]);
      const pageNum =
        viewRes.ok && typeof (viewRes.result as { currentPage?: number })?.currentPage === "number"
          ? ((viewRes.result as { currentPage: number }).currentPage + 1)
          : 1;
      const text =
        textRes.ok && typeof (textRes.result as { text?: string })?.text === "string"
          ? (textRes.result as { text: string }).text.trim()
          : "";
      if (!text) return `[Active Page ${pageNum}: no selectable text found]`;
      return `[Active Page ${pageNum} Text]\n${text.slice(0, 6000)}`;
    }
    if (scope === "selection") {
      const scRes = await dispatch("scene.get", {});
      if (!scRes.ok) return null;
      const sc = scRes.result as { selection?: string[]; markups?: Record<string, unknown>[] };
      const selSet = new Set(sc.selection ?? []);
      const picked = (sc.markups ?? []).filter((m) => selSet.has(String(m.id ?? "")));
      if (picked.length === 0) return "[Selection: no markups currently selected]";
      return `[Selected Markups (${picked.length})]\n${JSON.stringify(picked, null, 2).slice(0, 6000)}`;
    }
    if (scope === "markups") {
      const mkRes = await dispatch("markup.list", {});
      if (!mkRes.ok) return null;
      const list = Array.isArray(mkRes.result) ? mkRes.result : [];
      if (list.length === 0) return "[Markups List: 0 markups on document]";
      const compact = list.slice(0, 60).map((m: Record<string, unknown>) => ({
        id: m.id,
        type: m.type,
        page: typeof m.page === "number" ? m.page + 1 : undefined,
        subject: m.subject,
        content: m.content,
        status: m.status,
        author: m.author,
      }));
      return `[Markups List (${list.length} total)]\n${JSON.stringify(compact, null, 2).slice(0, 6000)}`;
    }
    if (scope === "bim") {
      const activeDocId = useDocumentsStore.getState().activeDocId;
      const entries = activeDocId ? (useModel3DStore.getState().byDoc[activeDocId] ?? {}) : {};
      const modelEntries = Object.entries(entries).map(([modelName, entry]) => ({
        modelName,
        pins: (entry.pins ?? []).map((p) => ({
          id: p.id,
          title: p.title,
          status: p.status,
          elementName: p.elementName,
          notes: p.notes,
          linkedPage: p.linkedPage !== undefined ? p.linkedPage + 1 : undefined,
        })),
        viewpoints: entry.viewpoints.map((v) => v.name),
        sheetLinks: (entry.sheetLinks ?? []).map((s) => ({
          label: s.label,
          sheetLabel: s.sheetLabel,
          page: s.page + 1,
        })),
      }));
      const scRes = await dispatch("scene.get", {});
      const sc = scRes.ok ? (scRes.result as { selection?: string[]; markups?: Record<string, unknown>[] }) : null;
      const selSet = new Set(sc?.selection ?? []);
      const selectedMarkups = (sc?.markups ?? [])
        .filter((m) => selSet.has(String(m.id ?? "")))
        .slice(0, 15)
        .map((m) => ({
          id: m.id,
          type: m.type,
          page: typeof m.page === "number" ? m.page + 1 : undefined,
          subject: m.subject,
          content: m.content,
        }));
      if (modelEntries.length === 0 && selectedMarkups.length === 0) {
        return "[3D BIM Context: no 3D pins, viewpoints, or selected markups attached]";
      }
      return `[3D BIM Context]\n${JSON.stringify({ models: modelEntries, selectedMarkups }, null, 2).slice(0, 6000)}`;
    }
    if (scope === "schedules") {
      const doc = useDocumentsStore.getState().getActive();
      const rt = doc ? docRegistry.get(doc.id) : undefined;
      const pageIdx = Math.max(0, doc?.currentPage ?? 0);
      if (doc && rt) {
        const runs = await rt.renderer.getPageTextRuns(pageIdx);
        const subpathsRes = rt.renderer.getPageSubpaths ? await rt.renderer.getPageSubpaths(pageIdx) : { subpaths: [] };
        const tables = extractSchedulesFromPage(runs, subpathsRes.subpaths, pageIdx);
        if (tables.length > 0) {
          const md = tables
            .slice(0, 4)
            .map((t) => {
              const head = `| ${t.headers.join(" | ")} |`;
              const sep = `| ${t.headers.map(() => "---").join(" | ")} |`;
              const rows = t.rows.slice(0, 40).map((r) => `| ${r.join(" | ")} |`).join("\n");
              return `### ${t.title} (Page ${pageIdx + 1})\n${head}\n${sep}\n${rows}`;
            })
            .join("\n\n");
          return `[Extracted Page Schedules]\n${md.slice(0, 6000)}`;
        }
      }
      const textRes = await dispatch("page.getText", {});
      const text =
        textRes.ok && typeof (textRes.result as { text?: string })?.text === "string"
          ? (textRes.result as { text: string }).text.trim()
          : "";
      if (!text) return `[Extracted Page Schedules (Page ${pageIdx + 1}): no schedule tables or text found]`;
      return `[Extracted Page Schedules (raw text fallback, Page ${pageIdx + 1})]\n${text.slice(0, 6000)}`;
    }
  } catch {
    return null;
  }
  return null;
}

/** Export the AI transcript to readable Markdown. */
export function formatTranscriptMarkdown(entries: readonly TranscriptEntry[]): string {
  const lines: string[] = ["# AI Assistant Transcript", ""];
  for (const e of entries) {
    switch (e.kind) {
      case "prompt":
        lines.push(`## You (${e.mode})`, "", e.text, "");
        break;
      case "text":
        lines.push("## Assistant", "", e.text, "");
        break;
      case "tool":
        lines.push(`- **${e.ok ? "Ran" : "Failed"}** \`${e.name}\`: \`${JSON.stringify(e.input)}\``);
        break;
      case "blocked":
        lines.push(`- **Refused** \`${e.name}\` (${e.reason}): \`${JSON.stringify(e.input)}\``);
        break;
      case "stopped":
        lines.push(`> *Stopped:* ${e.reason}`, "");
        break;
      case "error":
        lines.push(`> **Error:** ${e.text}`, "");
        break;
      case "summary":
        lines.push(`*${e.text}*`, "");
        break;
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}

/**
 * An `ai.ask` answer as transcript lines.
 *
 * ⚠ §H1.2a rule 5: a refusal *"arrives as a normal HTTP 200 with empty or
 * partial content"*, and `AskResult` carries it in `message` with `stopReason:
 * "refusal"`. Rendering only `text` would show a blank assistant reply for a
 * model that stated a reason.
 */
export function entriesFromAsk(result: unknown): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  const r = (result ?? {}) as Record<string, unknown>;
  if (typeof r.text === "string" && r.text.trim()) out.push({ id: id(), kind: "text", text: r.text });
  if (typeof r.message === "string" && r.message.trim()) out.push({ id: id(), kind: "stopped", reason: r.message });
  // ⚠ The empty case is stated rather than left blank. An answer with no text
  // and no message is indistinguishable from a panel that failed to render one.
  if (!out.length) {
    out.push({
      id: id(),
      kind: "stopped",
      reason: "The model returned no text and gave no reason. Nothing was run.",
    });
  }
  return out;
}

/**
 * Wire the live stream into the panel.
 *
 * ⚠ Module scope, once — a subscription created inside the component would be
 * re-created on every render and, worse, would not exist while the panel is
 * closed, so a turn started from the MCP bridge would stream into nothing and
 * then appear all at once. The panel is a VIEW of this store, not its owner.
 *
 * ⚠ Guarded on `running`: an MCP turn with no panel involvement must not put
 * its prose in this panel's composer area. Only a run that starts while the
 * panel is running is adopted, and only that run's text is shown.
 */
subscribeAiStream((e) => {
  const st = useAiPanelStore.getState();
  if (e.kind === "start") {
    if (st.running && adopted === null) {
      adopted = e.runId;
      useAiPanelStore.setState({ runId: e.runId });
    }
    return;
  }
  if (e.runId !== adopted) return;
  if (e.kind === "text") useAiPanelStore.setState({ streaming: e.text });
  else {
    adopted = null;
    useAiPanelStore.setState({ streaming: "", runId: null });
  }
});
