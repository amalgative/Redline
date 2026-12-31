import { create } from "zustand";
import { MAX_HISTORY_TURNS, type HistoryTurn, type ImageAttachment } from "../engine/ai/runtime";
import { subscribeAiStream } from "../engine/ai/stream";
import { conductor, type DispatchResult } from "../engine/conductor/conductor";
import type { TurnEvent } from "../engine/ai/agent";
import { docRegistry } from "../engine/documents/registry";
import { pageRegionSnapshotDataUrl, pageSnapshotDataUrl } from "../engine/pages/pageSnapshot";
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
import { extractResultIds, summarizeToolCallsForHistory, type ToolCallSummaryInput } from "../engine/ai/aiHistory";
import {
  extractScheduleItemCounts,
  formatReconcileMarkdown,
  reconcileScheduleAndTakeoff,
  summarizeTakeoffMarkups,
  type ReconcileDelta,
} from "../engine/ai/takeoffReconcile";
import {
  auditSheetScales,
  compareDeclaredToCalibration,
  formatScaleAuditMarkdown,
  parseDeclaredScaleNotation,
  type ScaleSanityResult,
  type SheetScaleAuditRow,
  type SheetScaleAuditSummary,
} from "../engine/ai/scaleSanityCheck";
import {
  autoMatchAssembliesToMarkups,
  buildAssemblyExtractPrompt,
  parseAssemblyProposals,
  proposalToTakeoffAssembly,
  type AssemblyProposal,
} from "../engine/ai/assemblyProposal";
import {
  formatPreBidQaMarkdown,
  runPreBidTakeoffQa,
  type PreBidQaReport,
} from "../engine/ai/preBidTakeoffQa";
import { resolveAssemblies, rollupAssemblies } from "../engine/measure/assemblies";
import { computeBidRollup } from "../engine/measure/bidRollup";
import { captureQuantitySnapshot } from "../engine/measure/quantityAudit";
import {
  analyzeRevisionTakeoffImpact,
  buildChangeOrderNarrativePrompt,
  formatRevisionImpactMarkdown,
  type RevisionImpactReport,
} from "../engine/ai/revisionTakeoffImpact";
import {
  buildLegendAutoCountQueue,
  filterLegendHitsWithVisionDecisions,
  type LegendCountQueueItem,
} from "../engine/ai/legendAutoCountLoop";
import {
  bucketAutoCountByConfidence,
  buildAutoCountVerifyPrompt,
  buildAutoCountVisionPrompt,
  parseAutoCountVerifyDecisions,
} from "../engine/ai/autoCountProposal";
import {
  captureVisualTemplatePatch,
  runMultiSymbolVisualSearch,
  type VisualHit,
} from "../engine/search/visualSearch";
import {
  buildMultiSymbolAutoCountMarkups,
  type AutoCountConfig,
} from "../engine/search/visualGroup";
import { AddMarkupsCommand, DeleteMarkupsCommand, ModifyMarkupsCommand } from "../engine/commands/markupCommands";
import { history } from "../engine/commands/history";
import {
  decodeGrayPatch,
  encodeGrayPatch,
  saveSymbolToVisualTemplate,
} from "./visualTemplateStore";
import { useQuantityAuditStore } from "./quantityAuditStore";
import { useSpacesStore } from "./spacesStore";
import { resolvePageLabel, usePageModelStore } from "./pageModelStore";
import {
  formatBidQueryMarkdown,
  parseBidQuerySpec,
  runBidQuery,
  type BidQueryRow,
} from "../engine/ai/bidQueryHelper";
import {
  formatBatchSheetMarkdown,
  runBatchSheetPrompt,
  type BatchSheetProgress,
} from "../engine/ai/batchSheetPrompt";
import {
  buildLegendToolPrompt,
  legendProposalToToolPreset,
  parseLegendToolProposals,
  type LegendToolProposal,
} from "../engine/ai/legendTakeoffMap";
import { addMyToolsSection, addToMyTools } from "../engine/toolbox/toolbox";
import { useSettingsStore } from "./settingsStore";
import { useCalibrationStore } from "./calibrationStore";
import { sceneOf, useSceneStore } from "./sceneStore";
import { currentAuthor } from "./authorStore";
import { newId } from "../engine/scene/markup";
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
export type AiPanelTab = "chat" | "takeoff" | "qa";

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
    id: "reconcile-takeoff",
    label: "Reconcile Schedule ↔ Takeoff",
    mode: "takeoffAssistant",
    scope: "schedules",
    prompt: "Check measure.getScale first, then compare the sheet's schedule quantities against measure.list takeoff counts and report any missing or mismatched items.",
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
  /** Lightweight action receipt (no action footer, excluded from model history). */
  | { id: number; kind: "status"; text: string }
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
  /** Active AI workspace tab (`chat`, `takeoff`, or `qa`). */
  activeTab: AiPanelTab;
  setActiveTab: (tab: AiPanelTab) => void;
  /** Latest offline reconcile/bid Markdown snapshots for the Takeoff tab. */
  lastReconcileMd: string | null;
  lastBidMd: string | null;
  lastReconcileDeltas: ReconcileDelta[];
  lastBidRows: BidQueryRow[];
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
  startRegionCapture: () => void;
  captureRegionImage: (
    docId: string,
    page: number,
    rect: { minX: number; minY: number; maxX: number; maxY: number },
  ) => Promise<boolean>;
  handleAiRegionPicked: (
    docId: string,
    page: number,
    rect: { minX: number; minY: number; maxX: number; maxY: number },
  ) => Promise<boolean>;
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
  scaleSanity: ScaleSanityResult | null;
  runScaleSanityCheck: () => Promise<ScaleSanityResult | null>;
  applyDetectedScale: (dispatch?: Dispatch) => Promise<boolean>;
  scaleAudit: SheetScaleAuditSummary | null;
  scaleAuditBusy: boolean;
  clearScaleAudit: () => void;
  runSetScaleAudit: () => Promise<SheetScaleAuditSummary | null>;
  applyScaleAuditRows: (rows?: readonly SheetScaleAuditRow[], dispatch?: Dispatch) => Promise<{ applied: number; failed: number }>;
  assemblyProposals: AssemblyProposal[];
  clearAssemblyProposals: () => void;
  runAssemblyExtract: () => Promise<void>;
  saveAssemblyProposalsToLibrary: (indices: readonly number[]) => { saved: number; updated: number };
  autoAssignAssembliesToMarkups: (dispatch?: Dispatch) => Promise<{ assigned: number; failed: number }>;
  preBidQa: PreBidQaReport | null;
  preBidQaMd: string | null;
  clearPreBidQa: () => void;
  runPreBidQa: () => Promise<PreBidQaReport | null>;
  revisionImpact: RevisionImpactReport | null;
  revisionImpactMd: string | null;
  clearRevisionImpact: () => void;
  captureRevisionBaseline: (label?: string) => boolean;
  runRevisionImpactAudit: (compareDocId?: string) => RevisionImpactReport | null;
  selectImpactedRevisionMarkups: () => number;
  draftChangeOrderInChat: () => void;
  legendCountQueue: LegendCountQueueItem[];
  pendingLegendSampleKey: string | null;
  legendCountBusy: boolean;
  legendCountHits: VisualHit[];
  legendVisionDecisions: Record<string, boolean>;
  clearLegendCountQueue: () => void;
  startLegendSymbolSample: (key: string) => void;
  runLegendBatchAutoCount: () => Promise<number>;
  verifyLegendAutoCountWithVision: (dispatch?: Dispatch) => Promise<{ kept: number; rejected: number }>;
  placeLegendAutoCountHits: () => number;
  selectTakeoffGroup: (markupIds: readonly string[], label?: string) => number;
  bulkTagMarkups: (
    opts: { ids?: readonly string[]; assemblyId?: string; status?: string; layerName?: string; bidAlternate?: string },
    dispatch?: Dispatch,
  ) => Promise<{ updated: number }>;
  runScheduleTakeoffReconcile: () => Promise<void>;
  runBidQueryOffline: (query?: string) => void;
  batchPromptBusy: boolean;
  batchPromptProgress: BatchSheetProgress | null;
  runBatchPromptAcrossSheets: (prompt?: string, dispatch?: Dispatch) => Promise<void>;
  cancelBatchPrompt: () => void;
  runLegendToolExtract: () => Promise<void>;
  legendProposals: LegendToolProposal[];
  clearScaleSanity: () => void;
  clearLegendProposals: () => void;
  applyLegendProposalsToMyTools: (indices: readonly number[]) => { added: number; skipped: number };
  // ── Competitive Leapfrog Wave (Tracks 1–5) ────────────────────────────────
  autoRoomProposals: import("../engine/measure/autoRoomRun").AutoRoomProposal[];
  autoRoomBusy: boolean;
  hoveredAutoRoomId: string | null;
  setHoveredAutoRoomId: (id: string | null) => void;
  scanAutoRooms: () => Promise<number>;
  autoRoomGapClose: 2 | 4 | 7;
  setAutoRoomGapClose: (gap: 2 | 4 | 7) => void;
  selectAutoRoomProposalsMode: (mode: "named" | "all" | "none") => void;
  toggleAutoRoomProposal: (proposalId: string) => void;
  mergeCheckedAutoRooms: () => Promise<boolean>;
  clearAutoRoomProposals: () => void;
  applyAutoRooms: (opts: { createSpaces: boolean; createAreas: boolean; createWalls: boolean; deductOpenings?: boolean }) => { spaces: number; markups: number };
  autoCropLegendIcons: () => Promise<number>;
  addendumBusy: boolean;
  lastAddendumCsv: string | null;
  lastAddendumName: string | null;
  lastAddendumBytes: Uint8Array | null;
  lastAddendumRecordPkg: import("../engine/interop/recordBridge").RecordPromotionPackage | null;
  ingestAddendumPdf: (name: string, bytes: Uint8Array) => Promise<boolean>;
  broadcastAddendumToPlanroomAction: () => Promise<{ ok: boolean; message: string }>;
  broadcastAddendumToRecordAction: () => Promise<{ ok: boolean; message: string }>;
  broadcastAddendumToSequenceAction: () => Promise<{ ok: boolean; message: string }>;
  bimReconcile: import("../engine/model3d/bimReconcile2d3d").BimReconcileReport | null;
  bimReconcileMd: string | null;
  runBimReconcile: () => Promise<number>;
  clearBimReconcile: () => void;
  isolateBimReconcileRow: (rowKey: string) => { markups: number; focused3d: boolean };
  exportBimReconcileCsvText: () => Promise<string | null>;
  exportAiaSovCsvText: (opts?: { regionalFactor?: number; retainagePct?: number }) => Promise<string | null>;
  exportAiaSovXlsxBytes: (opts?: { regionalFactor?: number; retainagePct?: number }) => Promise<Uint8Array | null>;
  generateScopeProposalInChat: () => Promise<string | null>;
  drawingGraph: import("../engine/links/drawingGraph").DrawingKnowledgeGraph | null;
  drawingGraphMd: string | null;
  runDrawingGraphQa: () => Promise<number>;
  clearDrawingGraphQa: () => void;
  // ── Competitive Leapfrog v2 (Tracks 1, 3, 4, 5) ───────────────────────────
  vectorTraceMode: import("../engine/measure/vectorAutoTrace").VectorTraceMode;
  vectorTraceCandidates: import("../engine/measure/vectorAutoTrace").VectorTraceResult[];
  vectorTraceBusy: boolean;
  vectorTraceArmed: boolean;
  hoveredVectorTrace: {
    page: number;
    points: readonly { x: number; y: number }[];
    isClosed: boolean;
    recommendedKind: "polylength" | "area";
    label: string;
  } | null;
  setVectorTraceMode: (mode: import("../engine/measure/vectorAutoTrace").VectorTraceMode) => void;
  setVectorTraceArmed: (armed: boolean) => void;
  previewVectorTraceAtPoint: (page: number, point: { x: number; y: number } | null) => Promise<void>;
  scanVectorTraceCandidates: () => Promise<number>;
  calloutVectorFilter: import("../engine/measure/calloutVectorAutoTakeoff").CalloutTakeoffCategory | "all";
  setCalloutVectorFilter: (f: import("../engine/measure/calloutVectorAutoTakeoff").CalloutTakeoffCategory | "all") => void;
  calloutVectorSummaryMd: string | null;
  autoTraceFromCallouts: () => Promise<{ created: number }>;
  scheduleAutoCountMd: string | null;
  runScheduleEquipmentAutoCount: () => Promise<{ placed: number; tagTypes: number }>;
  alternatesRoomPivotMd: string | null;
  runAlternatesAndRoomPivot: () => Promise<{ alternates: number; rooms: number; netTotal: number }>;
  submittalRegisterMd: string | null;
  runExtractSubmittalRegister: () => Promise<{ sections: number; divisions: number }>;
  syncSubmittalRegisterToSequence: () => Promise<{ ok: boolean; message: string }>;
  guidedAutoTakeoffBusy: boolean;
  lastAutoTakeoffSummary: string | null;
  lastAutoTakeoffMarkupIds: string[];
  runGuidedSheetAutoTakeoff: () => Promise<{ discipline: string; summary: string }>;
  undoLastAutoTakeoff: () => void;
  // ── Wave 16: Batch Set Auto-Takeoff, Partitions, Slip-Sheet Re-Snap & Estimating Bench ──
  batchTakeoffRunning: boolean;
  batchTakeoffCancelRequested: boolean;
  batchTakeoffProgress: { current: number; total: number; currentSheet: string } | null;
  batchTakeoffDisciplines: import("../engine/measure/guidedSheetTakeoff").SheetDiscipline[];
  batchTakeoffResults: import("../engine/measure/batchSheetTakeoff").BatchSheetRunEntry[];
  toggleBatchTakeoffDiscipline: (d: import("../engine/measure/guidedSheetTakeoff").SheetDiscipline) => void;
  cancelBatchAutoTakeoff: () => void;
  runBatchSetAutoTakeoff: (opts?: { maxSheets?: number }) => Promise<import("../engine/measure/batchSheetTakeoff").BatchSheetRunEntry[]>;
  selectBatchSheetMarkups: (page: number) => void;
  undoBatchSheetTakeoff: (page: number) => void;
  runInteriorWallPartitionTakeoff: () => Promise<{ created: number; totalLf: number }>;
  slipSheetBusy: boolean;
  slipSheetOverlayEnabled: boolean;
  toggleSlipSheetOverlay: () => void;
  slipSheetMatches: import("../engine/ai/slipSheetResnap").SlipSheetMatchResult | null;
  slipSheetResnapItems: import("../engine/ai/slipSheetResnap").ResnapPreviewItem[];
  runSlipSheetMatchAndResnapPreview: () => Promise<{ matchedSheets: number; resnapCandidates: number }>;
  applySlipSheetResnap: (markupId?: string) => Promise<number>;
  exteriorElevationSummaryMd: string | null;
  electricalSummaryMd: string | null;
  plumbingSlopeSummaryMd: string | null;
  runExteriorElevationTakeoff: () => Promise<{ facades: number; cutouts: number; netSqFt: number }>;
  runElectricalTakeoff: () => Promise<{ devices: number; conduitRuns: number; wireLf: number }>;
  runPlumbingSlopeTakeoff: () => Promise<{ dwvRuns: number; domesticRuns: number; totalPipeLf: number }>;
  estimatingBenchOpen: boolean;
  estimatingBenchTab: "leveling" | "sov" | "pivot";
  openEstimatingBench: (tab?: "leveling" | "sov" | "pivot") => void;
  closeEstimatingBench: () => void;
  setEstimatingBenchTab: (tab: "leveling" | "sov" | "pivot") => void;
  clearTradeResult: (
    key:
      | "callout"
      | "scheduleCount"
      | "mep"
      | "earthwork"
      | "structural"
      | "scheduleFinish"
      | "carbon6d"
      | "alternates"
      | "submittals"
      | "elevation"
      | "electrical"
      | "plumbingSlope",
  ) => void;
  traceVectorAtPoint: (point: { x: number; y: number }, opts?: { appendToSelected?: boolean }) => Promise<boolean>;
  applyVectorTraceCandidate: (traceId: string, kindOverride?: "polylength" | "area") => boolean;
  clearVectorTraceCandidates: () => void;
  // ── Competitive Leapfrog v3 + Suite 5D Integration (Tracks 1–5) ───────────
  mepNetworkSummaryMd: string | null;
  detectMepFittingsAndRisers: () => Promise<{ fittings: number; risers: number }>;
  syncSovToSequence: () => Promise<{ ok: boolean; message: string }>;
  syncBidLevelingToSequence: () => Promise<{ ok: boolean; message: string }>;
  pullRateBookFromSequence: () => Promise<{ ok: boolean; updated: number; message: string }>;
  bidInviteCsiFilter: string;
  setBidInviteCsiFilter: (csi: string) => void;
  exportTradeBidInviteZipBytes: () => Promise<{ zipBytes: Uint8Array; filename: string; sheetCount: number; lineCount: number } | null>;
  exportRevisionVisualBinderPdfBytes: () => Promise<Uint8Array | null>;
  exportRevisionChangeOrderXlsxBytes: () => Promise<Uint8Array | null>;
  // ── Competitive Leapfrog v4 + Closed-Loop 5D Suite (Tracks 1–5) ───────────
  pullPayAppFromSequence: (opts?: { rollForwardPeriod?: boolean }) => Promise<{ ok: boolean; updated: number; message: string }>;
  pullAwardsFromSequence: () => Promise<{ ok: boolean; updated: number; message: string }>;
  earthworkSummaryMd: string | null;
  runEarthworkAndSlopeTakeoff: () => Promise<{ earthworkZones: number; slopedRoofs: number }>;
  scheduleTakeoffMd: string | null;
  runScheduleDrivenRoomTakeoff: () => Promise<{ roomsMatched: number; markupsCreated: number }>;
  typicalMultipliers: import("../engine/measure/typicalFloorMatrix").TypicalMultiplierEntry[];
  scanTypicalMultipliers: () => Promise<number>;
  setTypicalMultiplierValue: (entryId: string, multiplier: number) => void;
  applyTypicalMultipliers: () => number;
  clearTypicalMultipliers: () => void;
  exportTradeTakeoffPlanPdfBytes: () => Promise<{ pdfBytes: Uint8Array; filename: string; stampedSheetCount: number; legendRowCount: number } | null>;
  // ── Competitive Leapfrog v5: 6D Carbon, Structural, Set Master & Turnover ──
  carbon6dMd: string | null;
  lowCarbonAlternate: boolean;
  setLowCarbonAlternate: (v: boolean) => void;
  runCarbon6dRollup: () => Promise<{ totalTCo2e: number; savedPct: number }>;
  exportCarbon6dXlsxBytes: () => Promise<Uint8Array | null>;
  syncCarbon6dToSequence: () => Promise<{ ok: boolean; message: string }>;
  structuralSummaryMd: string | null;
  runStructuralTakeoff: () => Promise<{ elements: number; concreteCy: number; rebarTons: number; steelTons: number }>;
  exportSetMaster5dXlsxBytes: () => Promise<{ bytes: Uint8Array; filename: string; docCount: number } | null>;
  exportPreconTurnoverZipBytes: () => Promise<{ zipBytes: Uint8Array; filename: string; fileCount: number } | null>;
  takeoffStageFilter: "all" | "scaleQa" | "autoTakeoff" | "bim5d6d" | "bidsRevs";
  collapsedTakeoffCards: Record<string, boolean>;
  setTakeoffStageFilter: (stage: "all" | "scaleQa" | "autoTakeoff" | "bim5d6d" | "bidsRevs") => void;
  toggleTakeoffCardCollapsed: (cardId: string) => void;
  subQuotes: import("../engine/measure/bidLeveling").SubcontractorQuote[];
  bidLeveling: import("../engine/measure/bidLeveling").BidLevelingMatrix | null;
  bidLevelingMd: string | null;
  importSubQuoteCsv: (bidderName: string, csvText: string) => Promise<boolean>;
  removeSubQuote: (bidderId: string) => Promise<void>;
  clearSubQuotes: () => void;
  recomputeBidLeveling: () => Promise<number>;
  exportBidLevelingXlsxBytes: () => Promise<Uint8Array | null>;
  fieldProgressPct: number;
  fieldStoredMaterials: number;
  fieldCsiDivision: string;
  setFieldProgressInput: (patch: { pct?: number; stored?: number; csi?: string }) => void;
  applyFieldProgressToSelection: () => number;
  placeFieldProgressPin: (opts?: { x?: number; y?: number; note?: string }) => boolean;
  stampSubmittalCoverSheet: (disposition?: import("../engine/ai/submittalStamp").SubmittalDisposition) => Promise<{ ok: boolean; label: string }>;
  promoteSubmittalToRecord: (disposition?: import("../engine/ai/submittalStamp").SubmittalDisposition) => Promise<{ ok: boolean; message: string; payload?: import("../engine/ai/submittalStamp").SubmittalRecordPromotionPayload }>;
}

let batchAbort: AbortController | null = null;
let cachedPageSubpaths: {
  key: string;
  subpaths: readonly import("../engine/geometry/contentPoints").SubpathBounds[];
} | null = null;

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
  let pendingTools: ToolCallSummaryInput[] = [];
  const flushTools = () => {
    if (pendingTools.length === 0) return;
    const summary = summarizeToolCallsForHistory(pendingTools);
    pendingTools = [];
    if (!summary) return;
    const prev = out[out.length - 1];
    if (prev && prev.role === "assistant") {
      prev.text = `${prev.text}\n${summary}`;
    } else {
      out.push({ role: "assistant", text: summary });
    }
  };

  for (const e of entries) {
    if (e.kind === "prompt") {
      flushTools();
      out.push({ role: "user", text: e.text });
    } else if (e.kind === "tool") {
      pendingTools.push({
        action: e.name,
        ok: e.ok,
        ids: extractResultIds(e.result),
      });
    } else if (e.kind === "blocked") {
      pendingTools.push({
        action: e.name,
        ok: false,
        refused: true,
      });
    } else if (e.kind === "text") {
      const summary = pendingTools.length > 0 ? summarizeToolCallsForHistory(pendingTools) : "";
      pendingTools = [];
      out.push({
        role: "assistant",
        text: summary ? `${summary}\n${e.text}` : e.text,
      });
    }
  }
  flushTools();
  return out.slice(-MAX_HISTORY_TURNS);
}

export const useAiPanelStore = create<AiPanelStore>((set, get) => ({
  entries: [],
  activeTab: "chat",
  lastReconcileMd: null,
  lastBidMd: null,
  lastReconcileDeltas: [],
  lastBidRows: [],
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
  scaleSanity: null,
  scaleAudit: null,
  scaleAuditBusy: false,
  assemblyProposals: [],
  preBidQa: null,
  preBidQaMd: null,
  revisionImpact: null,
  revisionImpactMd: null,
  legendCountQueue: [],
  pendingLegendSampleKey: null,
  legendCountBusy: false,
  legendCountHits: [],
  legendVisionDecisions: {},
  legendProposals: [],
  batchPromptBusy: false,
  batchPromptProgress: null,

  setActiveTab: (activeTab) => set({ activeTab }),
  clearScaleSanity: () => set({ scaleSanity: null }),
  clearScaleAudit: () => set({ scaleAudit: null }),
  clearAssemblyProposals: () => set({ assemblyProposals: [] }),
  clearPreBidQa: () => set({ preBidQa: null, preBidQaMd: null }),
  clearRevisionImpact: () => set({ revisionImpact: null, revisionImpactMd: null }),
  clearLegendCountQueue: () =>
    set({
      legendCountQueue: [],
      pendingLegendSampleKey: null,
      legendCountHits: [],
      legendVisionDecisions: {},
    }),
  clearLegendProposals: () => set({ legendProposals: [] }),

  applyLegendProposalsToMyTools: (indices) => {
    const proposals = get().legendProposals;
    if (proposals.length === 0 || indices.length === 0) return { added: 0, skipped: 0 };
    const selected = [...new Set(indices)]
      .filter((idx) => idx >= 0 && idx < proposals.length)
      .map((idx) => proposals[idx]!);
    if (selected.length === 0) return { added: 0, skipped: 0 };

    const section = "Legend Takeoff";
    addMyToolsSection(section, "toolbox");
    const existingNames = new Set(
      useSettingsStore.getState().settings.customTools.map((t) => t.name.trim().toLowerCase()),
    );

    let added = 0;
    let skipped = 0;
    for (const p of selected) {
      const preset = legendProposalToToolPreset(p);
      const key = preset.name.trim().toLowerCase();
      if (existingNames.has(key)) {
        skipped++;
        continue;
      }
      const baseTool: "count" | "length" | "area" =
        p.measureType === "volume" ? "area" : p.measureType;
      addToMyTools({
        id: "",
        name: preset.name,
        baseTool,
        style: {},
        subject: preset.subject,
        label: preset.tag,
        section,
        ...(p.measureType === "volume" ? { depth: 1 } : {}),
      });
      existingNames.add(key);
      added++;
    }

    if (added > 0) {
      const queuedNew = buildLegendAutoCountQueue(selected);
      set((s) => {
        const existingKeys = new Set(s.legendCountQueue.map((q) => q.key));
        const mergedQueue = [
          ...s.legendCountQueue,
          ...queuedNew.filter((q) => !existingKeys.has(q.key)),
        ];
        return {
          legendProposals: [],
          legendCountQueue: mergedQueue,
          entries: [
            ...s.entries,
            {
              id: id(),
              kind: "status",
              text: `Added ${added} takeoff tool${added === 1 ? "" : "s"} to My Tools ▸ ${section}${skipped > 0 ? ` (${skipped} duplicate${skipped === 1 ? "" : "s"} skipped)` : ""}.`,
            },
          ],
        };
      });
    } else if (skipped > 0) {
      set((s) => ({
        entries: [
          ...s.entries,
          {
            id: id(),
            kind: "status",
            text: `Skipped ${skipped} duplicate tool${skipped === 1 ? "" : "s"} already in My Tools.`,
          },
        ],
      }));
    }
    return { added, skipped };
  },

  cancelBatchPrompt: () => {
    batchAbort?.abort();
  },

  runBatchPromptAcrossSheets: async (prompt, dispatch = defaultDispatch) => {
    const q = (prompt ?? get().draft).trim();
    if (!q || get().batchPromptBusy) return;
    const sheetsRaw = await getSheetsForQaAudit("openDocs");
    if (sheetsRaw.length === 0) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Open at least one PDF before running a batch sheet prompt." }],
      }));
      return;
    }
    const sheets = sheetsRaw.map((sh) => ({
      docId: sh.docId,
      page: sh.page,
      sheetLabel: sh.sheetLabel,
      text: sh.sheetText,
    }));
    batchAbort = new AbortController();
    set({ batchPromptBusy: true, batchPromptProgress: { done: 0, total: sheets.length, current: sheets[0]!.sheetLabel } });
    try {
      const { results, cancelled } = await runBatchSheetPrompt(
        sheets,
        q,
        async (sheet, p) => {
          const res = await dispatch("ai.ask", {
            prompt: `${p}\n\nSheet ${sheet.sheetLabel}:\n${sheet.text.slice(0, 6000)}`,
          });
          if (!res.ok) throw new Error(res.error ?? "Dispatch failed");
          return typeof (res.result as { text?: unknown } | undefined)?.text === "string"
            ? (res.result as { text: string }).text
            : "";
        },
        {
          signal: batchAbort.signal,
          onProgress: (prog) => set({ batchPromptProgress: prog }),
        },
      );
      set((s) => ({
        entries: [
          ...s.entries,
          { id: id(), kind: "prompt", text: `Batch (${results.length}/${sheets.length} sheets): ${q}`, mode: ASK_MODE },
          { id: id(), kind: "text", text: formatBatchSheetMarkdown(q, results, cancelled) },
        ],
      }));
    } finally {
      batchAbort = null;
      set({ batchPromptBusy: false, batchPromptProgress: null });
    }
  },

  runLegendToolExtract: async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Open a PDF sheet containing a legend first." }],
      }));
      return;
    }
    const page = active.currentPage ?? 0;
    const rt = docRegistry.get(active.id);
    let legendText = "";
    try {
      const runs = await rt?.renderer.getPageTextRuns(page);
      if (Array.isArray(runs)) legendText = runs.map((r) => r.str).join(" ");
    } catch {
      legendText = "";
    }
    const lastText = [...get().entries].reverse().find((e) => e.kind === "text")?.text ?? "";
    const existing = parseLegendToolProposals(lastText);
    if (existing.length > 0) {
      const lines = [
        `### Parsed ${existing.length} Legend Tool Proposal${existing.length === 1 ? "" : "s"}`,
        ``,
        `| Symbol | Code | Type | Unit | Discipline |`,
        `| --- | --- | --- | --- | --- |`,
        ...existing.map((p) => `| ${p.symbolName} | ${p.code || "—"} | ${p.measureType} | ${p.unit} | ${p.discipline} |`),
      ];
      set((s) => ({
        legendProposals: existing,
        entries: [...s.entries, { id: id(), kind: "text", text: lines.join("\n") }],
      }));
      return;
    }
    set({ mode: "takeoffAssistant", draft: buildLegendToolPrompt(legendText), activeTab: "chat" });
  },

  applyDetectedScale: async (dispatch = defaultDispatch) => {
    const active = useDocumentsStore.getState().getActive();
    const target = get().scaleSanity?.declared.find(
      (d) => d.kind !== "nts" && typeof d.unitsPerPt === "number" && d.unitsPerPt > 0 && d.unit,
    );
    if (!active || !target || !target.unitsPerPt || !target.unit) return false;
    const page = active.currentPage ?? 0;
    const pointsDistance = 72;
    const realDistance = Number((target.unitsPerPt * 72).toFixed(6));
    const res = await dispatch("measure.setScale", {
      docId: active.id,
      scope: "page",
      page,
      pointsDistance,
      realDistance,
      unit: target.unit,
      name: target.raw,
    });
    if (!res.ok) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: res.error }],
      }));
      return false;
    }
    await get().runScaleSanityCheck();
    set((s) => ({
      entries: [
        ...s.entries,
        { id: id(), kind: "status", text: `Applied detected scale ${target.raw} to page ${page + 1}.` },
      ],
    }));
    return true;
  },

  runSetScaleAudit: async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set({ scaleAudit: null });
      return null;
    }
    const rt = docRegistry.get(active.id);
    const rtLabels = rt?.pageLabels ?? [];
    usePageModelStore.getState().modelOf(active.id);
    const pageLimit = Math.min(active.pageCount, 100);
    set({ scaleAuditBusy: true });
    try {
      const inputs = [];
      for (let page = 0; page < pageLimit; page++) {
        let text = "";
        try {
          const runs = await rt?.renderer.getPageTextRuns(page);
          if (Array.isArray(runs)) text = runs.map((r) => r.str).join(" ");
        } catch {
          text = "";
        }
        const sheetLabel = resolvePageLabel(active.id, page, rtLabels) || `p.${page + 1}`;
        const calibration = useCalibrationStore.getState().resolve(active.id, page) ?? null;
        inputs.push({ docId: active.id, page, sheetLabel, text, calibration });
      }
      const summary = auditSheetScales(inputs);
      const curRow = summary.rows.find((r) => r.page === (active.currentPage ?? 0));
      set((s) => ({
        scaleAudit: summary,
        scaleSanity: curRow ? curRow.result : s.scaleSanity,
        entries: [
          ...s.entries,
          { id: id(), kind: "prompt", text: `Set-Wide Scale Audit (${summary.rows.length} sheets)`, mode: "takeoffAssistant" },
          { id: id(), kind: "text", text: formatScaleAuditMarkdown(summary) },
        ],
      }));
      return summary;
    } finally {
      set({ scaleAuditBusy: false });
    }
  },

  applyScaleAuditRows: async (rows, dispatch = defaultDispatch) => {
    const active = useDocumentsStore.getState().getActive();
    const candidates = (rows ?? get().scaleAudit?.rows ?? []).filter(
      (r) => r.applicableScale && typeof r.applicableScale.unitsPerPt === "number" && r.applicableScale.unitsPerPt > 0 && r.applicableScale.unit,
    );
    if (!active || candidates.length === 0) return { applied: 0, failed: 0 };

    let applied = 0;
    let failed = 0;
    for (const row of candidates) {
      const sc = row.applicableScale!;
      const res = await dispatch("measure.setScale", {
        docId: row.docId || active.id,
        scope: "page",
        page: row.page,
        pointsDistance: 72,
        realDistance: Number((sc.unitsPerPt! * 72).toFixed(6)),
        unit: sc.unit!,
        name: sc.raw,
      });
      if (res.ok) applied++;
      else failed++;
    }

    if (dispatch === defaultDispatch && applied > 0) {
      const updatedRows = (get().scaleAudit?.rows ?? []).map((r) => {
        if (!candidates.some((c) => c.docId === r.docId && c.page === r.page)) return r;
        const cal = useCalibrationStore.getState().resolve(r.docId || active.id, r.page);
        return {
          ...r,
          result: compareDeclaredToCalibration(r.result.declared, cal),
          applicableScale: null,
        };
      });
      const actionableCount = updatedRows.filter((r) => r.applicableScale !== null).length;
      const okCount = updatedRows.filter((r) => r.result.status === "ok" || r.result.status === "no_notation").length;
      const uncalibratedNoScaleCount = updatedRows.filter((r) => r.result.status === "uncalibrated" && !r.applicableScale).length;
      const ntsCount = updatedRows.filter((r) => r.result.status === "nts").length;
      const multiScaleCount = updatedRows.filter((r) => r.result.status === "multi_scale").length;
      set({
        scaleAudit: get().scaleAudit
          ? { rows: updatedRows, okCount, actionableCount, uncalibratedNoScaleCount, ntsCount, multiScaleCount }
          : null,
      });
      await get().runScaleSanityCheck();
    }

    set((s) => ({
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Applied detected scales to ${applied} sheet${applied === 1 ? "" : "s"}${failed > 0 ? ` (${failed} failed)` : ""}.`,
        },
      ],
    }));
    return { applied, failed };
  },

  runAssemblyExtract: async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Open a PDF sheet with wall-type/spec details first." }],
      }));
      return;
    }
    const lastText = [...get().entries].reverse().find((e) => e.kind === "text")?.text ?? "";
    const parsed = parseAssemblyProposals(lastText);
    if (parsed.length > 0) {
      set((s) => ({
        assemblyProposals: parsed,
        entries: [
          ...s.entries,
          { id: id(), kind: "status", text: `Parsed ${parsed.length} assembly proposal${parsed.length === 1 ? "" : "s"} — review and save to library.` },
        ],
      }));
      return;
    }
    const page = active.currentPage ?? 0;
    const rt = docRegistry.get(active.id);
    let sourceText = "";
    try {
      const runs = await rt?.renderer.getPageTextRuns(page);
      if (Array.isArray(runs)) sourceText = runs.map((r) => r.str).join(" ");
    } catch {
      sourceText = "";
    }
    set({ mode: "takeoffAssistant", draft: buildAssemblyExtractPrompt(sourceText), activeTab: "chat" });
  },

  saveAssemblyProposalsToLibrary: (indices) => {
    const proposals = get().assemblyProposals;
    if (proposals.length === 0 || indices.length === 0) return { saved: 0, updated: 0 };
    const selected = [...new Set(indices)]
      .filter((idx) => idx >= 0 && idx < proposals.length)
      .map((idx) => proposals[idx]!);
    if (selected.length === 0) return { saved: 0, updated: 0 };

    const cur = useSettingsStore.getState().settings.takeoffAssemblies ?? [];
    const next = cur.map((a) => ({ ...a, components: a.components.map((c) => ({ ...c })) }));
    let saved = 0;
    let updated = 0;
    for (const p of selected) {
      const asm = {
        ...proposalToTakeoffAssembly(p),
        components: p.components.map((c) => ({ ...c })),
      };
      const existingIdx = next.findIndex((x) => x.id === asm.id);
      if (existingIdx >= 0) {
        next[existingIdx] = asm;
        updated++;
      } else {
        next.push(asm);
        saved++;
      }
    }
    useSettingsStore.getState().update((s) => ({ ...s, takeoffAssemblies: next }));
    set((s) => ({
      assemblyProposals: [],
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Saved ${saved} new and updated ${updated} takeoff assembl${saved + updated === 1 ? "y" : "ies"} in Library.`,
        },
      ],
    }));
    return { saved, updated };
  },

  autoAssignAssembliesToMarkups: async (dispatch = defaultDispatch) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Open a PDF before auto-assigning assemblies." }],
      }));
      return { assigned: 0, failed: 0 };
    }
    const markups = useSceneStore.getState().scenes[active.id]?.markups ?? [];
    const custom = useSettingsStore.getState().settings.takeoffAssemblies ?? [];
    const assemblies = resolveAssemblies(custom);
    const matches = autoMatchAssembliesToMarkups(markups, assemblies);
    if (matches.length === 0) {
      set((s) => ({
        entries: [
          ...s.entries,
          { id: id(), kind: "status", text: "No unassigned takeoff markups matched available assemblies." },
        ],
      }));
      return { assigned: 0, failed: 0 };
    }
    let assigned = 0;
    let failed = 0;
    for (const match of matches) {
      const res = await dispatch("markup.modify", {
        docId: active.id,
        id: match.markupId,
        patch: { assemblyId: match.assemblyId },
      });
      if (res.ok) assigned++;
      else failed++;
    }
    set((s) => ({
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Auto-assigned assemblies to ${assigned} markup${assigned === 1 ? "" : "s"}${failed > 0 ? ` (${failed} failed)` : ""}.`,
        },
      ],
    }));
    return { assigned, failed };
  },

  runPreBidQa: async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Open a PDF before running Pre-Bid Takeoff QA." }],
      }));
      return null;
    }
    const page = active.currentPage ?? 0;
    const rt = docRegistry.get(active.id);
    const rtLabels = rt?.pageLabels ?? [];
    usePageModelStore.getState().modelOf(active.id);
    const sheetLabels: Record<number, string> = {};
    for (let i = 0; i < Math.min(active.pageCount, 200); i++) {
      sheetLabels[i] = resolvePageLabel(active.id, i, rtLabels) || `p.${i + 1}`;
    }

    let reconcile = null;
    try {
      if (rt) {
        const runs = await rt.renderer.getPageTextRuns(page);
        if (runs.length > 0) {
          const subpathsRes = rt.renderer.getPageSubpaths ? await rt.renderer.getPageSubpaths(page) : { subpaths: [] };
          const tables = extractSchedulesFromPage(runs, subpathsRes.subpaths, page);
          const schedItems = extractScheduleItemCounts(tables);
          if (schedItems.length > 0) {
            const markups = useSceneStore.getState().scenes[active.id]?.markups ?? [];
            reconcile = reconcileScheduleAndTakeoff(schedItems, summarizeTakeoffMarkups(markups));
          }
        }
      }
    } catch {
      reconcile = null;
    }

    const markups = useSceneStore.getState().scenes[active.id]?.markups ?? [];
    const spaces = useSpacesStore.getState().ofDoc(active.id).spaces;
    const calibration = useCalibrationStore.getState().ofDoc(active.id);
    const report = runPreBidTakeoffQa({
      markups,
      spaces,
      calibration,
      scaleAudit: get().scaleAudit,
      reconcile,
      sheetLabels,
    });
    const md = formatPreBidQaMarkdown(report);
    set((s) => ({
      preBidQa: report,
      preBidQaMd: md,
      entries: [
        ...s.entries,
        { id: id(), kind: "prompt", text: "Pre-Bid Takeoff QA", mode: "takeoffAssistant" },
        { id: id(), kind: "text", text: md },
      ],
    }));
    return report;
  },

  captureRevisionBaseline: (label) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Open a PDF before saving a revision baseline." }],
      }));
      return false;
    }
    const markups = useSceneStore.getState().scenes[active.id]?.markups ?? [];
    const cal = useCalibrationStore.getState().ofDoc(active.id);
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies ?? []);
    const bom = rollupAssemblies(markups, assemblies, cal);
    const bidSummary = computeBidRollup(bom, markups, {
      groupBy: "subject",
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
    });
    const existing = useQuantityAuditStore.getState().ofDoc(active.id);
    const snapLabel = label?.trim() || `Baseline ${existing.length + 1}`;
    const snap = captureQuantitySnapshot({
      label: snapLabel,
      phase: "Revision",
      reason: "manual",
      markups,
      calibration: cal,
      bidSummary,
    });
    useQuantityAuditStore.getState().appendSnapshot(active.id, snap);
    set((s) => ({
      entries: [...s.entries, { id: id(), kind: "status", text: `Saved revision baseline "${snapLabel}" (${markups.length} markups).` }],
    }));
    return true;
  },

  runRevisionImpactAudit: (compareDocId) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Open a PDF before analyzing revision impact." }],
      }));
      return null;
    }
    const markups = useSceneStore.getState().scenes[active.id]?.markups ?? [];
    const cal = useCalibrationStore.getState().ofDoc(active.id);
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies ?? []);
    const rtLabels = docRegistry.get(active.id)?.pageLabels ?? [];
    usePageModelStore.getState().modelOf(active.id);
    const sheetLabels: Record<number, string> = {};
    for (let i = 0; i < Math.min(active.pageCount, 200); i++) {
      sheetLabels[i] = resolvePageLabel(active.id, i, rtLabels) || `p.${i + 1}`;
    }

    const otherDoc =
      compareDocId && compareDocId !== active.id
        ? useDocumentsStore.getState().documents.find((d) => d.id === compareDocId)
        : undefined;
    const snapshots = useQuantityAuditStore.getState().ofDoc(active.id);
    const baseline = otherDoc ? null : (snapshots.length > 0 ? snapshots[snapshots.length - 1]! : null);
    const report = analyzeRevisionTakeoffImpact({
      markups,
      calibration: cal,
      assemblies,
      baseline,
      otherDocMarkups: otherDoc ? (useSceneStore.getState().scenes[otherDoc.id]?.markups ?? []) : undefined,
      otherDocCalibration: otherDoc ? useCalibrationStore.getState().ofDoc(otherDoc.id) : null,
      otherDocLabel: otherDoc?.name,
      sheetLabels,
    });
    const md = formatRevisionImpactMarkdown(report);
    set((s) => ({
      revisionImpact: report,
      revisionImpactMd: md,
      entries: [
        ...s.entries,
        { id: id(), kind: "prompt", text: "Revision / Addendum Impact Analysis", mode: "takeoffAssistant" },
        { id: id(), kind: "text", text: md },
      ],
    }));
    return report;
  },

  selectImpactedRevisionMarkups: () => {
    const ids = (get().revisionImpact?.impactedMarkups ?? []).map((m) => m.markupId);
    return get().selectTakeoffGroup(ids, "impacted revision takeoffs");
  },

  draftChangeOrderInChat: () => {
    const report = get().revisionImpact;
    if (!report) return;
    set({
      draft: buildChangeOrderNarrativePrompt(report),
      mode: "docExplainer",
      activeTab: "chat",
    });
  },

  startLegendSymbolSample: (key) => {
    set({ pendingLegendSampleKey: key });
    useSceneStore.getState().setActiveTool("airegion");
  },

  runLegendBatchAutoCount: async () => {
    const active = useDocumentsStore.getState().getActive();
    const sampled = get().legendCountQueue.filter(
      (q) => q.sampled && q.patchWidth && q.patchHeight && q.patchGrayBase64,
    );
    if (!active || sampled.length === 0) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "status", text: "Sample at least one legend symbol before scanning sheets." }],
      }));
      return 0;
    }
    const symbols = sampled.map((q) => ({
      id: q.templateSymbolId ?? q.key,
      gray: decodeGrayPatch({
        patchWidth: q.patchWidth!,
        patchHeight: q.patchHeight!,
        patchGrayBase64: q.patchGrayBase64!,
      }),
    }));
    const pages = Array.from({ length: Math.min(active.pageCount, 50) }, (_, i) => i);
    set({ legendCountBusy: true, legendCountHits: [], legendVisionDecisions: {} });
    const collected: VisualHit[] = [];
    try {
      await new Promise<void>((resolve) => {
        runMultiSymbolVisualSearch(
          active.id,
          symbols,
          pages,
          { sensitivity: 0.72, rotations: false, searchMarkups: false, color: null },
          {
            onHits: (hits) => collected.push(...hits),
            onProgress: () => {},
            onDone: () => resolve(),
          },
        );
      });
      set((s) => ({
        legendCountHits: collected,
        entries: [
          ...s.entries,
          { id: id(), kind: "status", text: `Legend scan found ${collected.length} candidate hit${collected.length === 1 ? "" : "s"} across ${pages.length} sheet${pages.length === 1 ? "" : "s"}.` },
        ],
      }));
      return collected.length;
    } finally {
      set({ legendCountBusy: false });
    }
  },

  verifyLegendAutoCountWithVision: async (dispatch = defaultDispatch) => {
    const active = useDocumentsStore.getState().getActive();
    const hits = get().legendCountHits;
    if (!active || hits.length === 0) return { kept: 0, rejected: 0 };
    const buckets = bucketAutoCountByConfidence(hits);
    if (buckets.medium.length === 0) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "status", text: "No borderline candidates require vision verification." }],
      }));
      return { kept: buckets.high.length, rejected: 0 };
    }

    const medium = buckets.medium.slice(0, 8);
    const refUrl = get().legendCountQueue.find((q) => q.sampled && q.previewDataUrl)?.previewDataUrl;
    const crops = [];
    if (refUrl) {
      for (const h of medium) {
        const pad = 8;
        const rect = {
          minX: h.bounds.minX - pad,
          minY: h.bounds.minY - pad,
          maxX: h.bounds.maxX + pad,
          maxY: h.bounds.maxY + pad,
        };
        const url = await pageRegionSnapshotDataUrl(active.id, h.page, rect, {
          includeMarkups: false,
          scale: 2,
          maxDim: 256,
        });
        if (url) {
          crops.push({
            hitId: h.id,
            page: h.page,
            score: h.score,
            dataUrl: url,
            mediaType: "image/png" as const,
          });
        }
      }
    }

    const visionPayload =
      refUrl && crops.length > 0
        ? buildAutoCountVisionPrompt({ dataUrl: refUrl, mediaType: "image/png" }, crops, "legend symbol")
        : null;
    const res = await dispatch("ai.ask", {
      prompt: visionPayload ? visionPayload.prompt : buildAutoCountVerifyPrompt(medium, "legend symbol"),
      ...(visionPayload ? { images: visionPayload.images } : {}),
    });
    if (!res.ok) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: res.error }],
      }));
      return { kept: hits.length, rejected: 0 };
    }
    const rawText =
      typeof (res.result as { text?: unknown } | undefined)?.text === "string"
        ? (res.result as { text: string }).text
        : "";
    const parsed = parseAutoCountVerifyDecisions(rawText, new Set(medium.map((h) => h.id)));
    const nextDec: Record<string, boolean> = { ...get().legendVisionDecisions };
    for (const [k, v] of parsed.entries()) nextDec[k] = v;
    const filtered = filterLegendHitsWithVisionDecisions(hits, new Map(Object.entries(nextDec)));
    set((s) => ({
      legendVisionDecisions: nextDec,
      entries: [
        ...s.entries,
        { id: id(), kind: "status", text: `Vision verify reviewed ${parsed.size} borderline hit${parsed.size === 1 ? "" : "s"} — ${filtered.kept.length} kept, ${filtered.rejectedCount} rejected.` },
      ],
    }));
    return { kept: filtered.kept.length, rejected: filtered.rejectedCount };
  },

  placeLegendAutoCountHits: () => {
    const active = useDocumentsStore.getState().getActive();
    const hits = get().legendCountHits;
    if (!active || hits.length === 0) return 0;
    const decisions = new Map(Object.entries(get().legendVisionDecisions));
    const { kept } = filterLegendHitsWithVisionDecisions(hits, decisions);
    if (kept.length === 0) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "status", text: "No kept legend hits left to place." }],
      }));
      return 0;
    }
    const bySymbol = new Map<string, AutoCountConfig>();
    for (const q of get().legendCountQueue) {
      const symKey = q.templateSymbolId ?? q.key;
      bySymbol.set(symKey, {
        subject: q.symbolName,
        ...(q.code ? { label: q.code } : {}),
        color: q.color,
        countStyle: "dot",
        groupAsOne: false,
      });
    }
    const fallback: AutoCountConfig = {
      subject: "Legend Count",
      color: "#1e88e5",
      countStyle: "dot",
      groupAsOne: false,
    };
    const created = buildMultiSymbolAutoCountMarkups(kept, bySymbol, fallback, () => null);
    if (created.length > 0) {
      history.execute(new AddMarkupsCommand(active.id, created));
    }
    set((s) => ({
      legendCountHits: [],
      legendVisionDecisions: {},
      entries: [
        ...s.entries,
        { id: id(), kind: "status", text: `Placed ${created.length} auto-count markup${created.length === 1 ? "" : "s"} from legend queue (one Undo reverses).` },
      ],
    }));
    return created.length;
  },

  selectTakeoffGroup: (markupIds, label) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active || markupIds.length === 0) return 0;
    const scene = useSceneStore.getState().scenes[active.id];
    if (!scene) return 0;
    const wanted = new Set(markupIds);
    const matched = scene.markups.filter((m) => wanted.has(m.id));
    if (matched.length === 0) return 0;
    useDocumentsStore.getState().setCurrentPage(active.id, matched[0]!.page ?? 0);
    useSceneStore.getState().setSelection(active.id, matched.map((m) => m.id));
    set((s) => ({
      entries: [
        ...s.entries,
        { id: id(), kind: "status", text: `Selected ${matched.length} markup${matched.length === 1 ? "" : "s"}${label ? ` (${label})` : ""}.` },
      ],
    }));
    return matched.length;
  },

  bulkTagMarkups: async (opts, dispatch = defaultDispatch) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return { updated: 0 };
    const scene = useSceneStore.getState().scenes[active.id];
    const ids = opts.ids?.length ? [...opts.ids] : [...(scene?.selection ?? [])];
    if (ids.length === 0) return { updated: 0 };

    let updated = 0;
    const layerName = opts.layerName?.trim() ?? "";
    if (layerName) {
      const existing = scene?.layers.find((l) => l.name.trim().toLowerCase() === layerName.toLowerCase());
      let layerId: string | null = existing?.id ?? null;
      if (!layerId) {
        const created = await dispatch("layer.create", { docId: active.id, name: layerName });
        if (created.ok && typeof (created.result as { id?: unknown } | undefined)?.id === "string") {
          layerId = (created.result as { id: string }).id;
        }
      }
      if (layerId) {
        const assignRes = await dispatch("layer.assign", { docId: active.id, markupIds: ids, layerId });
        if (assignRes.ok) updated = Math.max(updated, ids.length);
      }
    }

    const patch: Record<string, unknown> = {};
    if (opts.assemblyId) patch.assemblyId = opts.assemblyId;
    if (opts.status !== undefined && opts.status !== "__keep__") patch.status = opts.status;
    if (Object.keys(patch).length > 0) {
      let modified = 0;
      for (const mkId of ids) {
        const res = await dispatch("markup.modify", { docId: active.id, id: mkId, patch });
        if (res.ok) modified++;
      }
      updated = Math.max(updated, modified);
    }

    if (opts.bidAlternate !== undefined && opts.bidAlternate !== "__keep__") {
      const latestScene = useSceneStore.getState().scenes[active.id];
      const altVal = opts.bidAlternate.trim();
      const befores: import("../engine/scene/markup").Markup[] = [];
      const afters: import("../engine/scene/markup").Markup[] = [];
      for (const mkId of ids) {
        const mk = latestScene?.markups.find((m) => m.id === mkId);
        if (!mk) continue;
        const nextCustom = { ...(mk.custom ?? {}) };
        if (!altVal) delete nextCustom.bidAlternate;
        else nextCustom.bidAlternate = altVal;
        befores.push(mk);
        afters.push({ ...mk, custom: nextCustom });
      }
      if (befores.length > 0) {
        history.execute(new ModifyMarkupsCommand(active.id, befores, afters));
        updated = Math.max(updated, befores.length);
      }
    }

    set((s) => ({
      entries: [
        ...s.entries,
        { id: id(), kind: "status", text: `Updated tags on ${updated} selected markup${updated === 1 ? "" : "s"}.` },
      ],
    }));
    return { updated };
  },

  runScaleSanityCheck: async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set({ scaleSanity: null });
      return null;
    }
    const page = active.currentPage ?? 0;
    const rt = docRegistry.get(active.id);
    let pageText = "";
    try {
      const runs = await rt?.renderer.getPageTextRuns(page);
      if (Array.isArray(runs)) {
        pageText = runs.map((r) => r.str).join(" ");
      }
    } catch {
      pageText = "";
    }
    const declared = parseDeclaredScaleNotation(pageText);
    const cal = useCalibrationStore.getState().resolve(active.id, page);
    const result = compareDeclaredToCalibration(declared, cal);
    set({ scaleSanity: result });
    return result;
  },

  runScheduleTakeoffReconcile: async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Open a PDF before reconciling schedule vs. takeoff." }],
      }));
      return;
    }
    const page = active.currentPage ?? 0;
    const rt = docRegistry.get(active.id);
    let tables: ReturnType<typeof extractSchedulesFromPage> = [];
    try {
      if (rt) {
        const runs = await rt.renderer.getPageTextRuns(page);
        if (runs.length > 0) {
          const subpathsRes = rt.renderer.getPageSubpaths ? await rt.renderer.getPageSubpaths(page) : { subpaths: [] };
          tables = extractSchedulesFromPage(runs, subpathsRes.subpaths, page);
        }
      }
    } catch {
      tables = [];
    }
    const schedItems = extractScheduleItemCounts(tables);
    const markups = useSceneStore.getState().scenes[active.id]?.markups ?? [];
    const takeoffItems = summarizeTakeoffMarkups(markups);
    const report = reconcileScheduleAndTakeoff(schedItems, takeoffItems);
    const scaleCheck = await get().runScaleSanityCheck();
    const md = [
      formatReconcileMarkdown(report),
      ...(scaleCheck ? ["", `**Scale check (p.${page + 1}):** ${scaleCheck.message}`] : []),
    ].join("\n");
    set((s) => ({
      lastReconcileMd: md,
      lastReconcileDeltas: report.deltas,
      entries: [
        ...s.entries,
        { id: id(), kind: "prompt", text: `Reconcile Schedule ↔ Takeoff (p.${page + 1})`, mode: "takeoffAssistant" },
        { id: id(), kind: "text", text: md },
      ],
    }));
  },

  runBidQueryOffline: (query = "Break down takeoff by label with 10% waste") => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Open a PDF before running a takeoff breakdown." }],
      }));
      return;
    }
    const spec = parseBidQuerySpec(query);
    const markups = useSceneStore.getState().scenes[active.id]?.markups ?? [];
    const report = runBidQuery(markups, spec);
    const md = formatBidQueryMarkdown(report);
    set((s) => ({
      lastBidMd: md,
      lastBidRows: report.rows,
      entries: [
        ...s.entries,
        { id: id(), kind: "prompt", text: query, mode: "takeoffAssistant" },
        { id: id(), kind: "text", text: md },
      ],
    }));
  },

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
  startRegionCapture: () => {
    useSceneStore.getState().setActiveTool("airegion");
  },
  captureRegionImage: async (docId, page, rect) => {
    const active = useDocumentsStore.getState().documents.find((d) => d.id === docId);
    const dataUrl = await pageRegionSnapshotDataUrl(docId, page, rect, { includeMarkups: true, scale: 2.5 });
    if (!dataUrl) {
      set((s) => ({
        entries: [...s.entries, { id: id(), kind: "error", text: "Could not capture the selected region." }],
      }));
      return false;
    }
    const b64 = base64Of(dataUrl);
    if (!b64) return false;
    const mimeMatch = /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(dataUrl);
    const mediaType = (mimeMatch?.[1]?.toLowerCase() ?? "image/png") as "image/png" | "image/jpeg" | "image/webp";
    const label = `${active?.name ?? "Sheet"} · Page ${page + 1} (Crop)`;
    set((s) => ({
      activeTab: "chat",
      pendingImage: { mediaType, data: b64, dataUrl, label },
      entries: [...s.entries, { id: id(), kind: "status", text: `Attached cropped region from page ${page + 1}.` }],
    }));
    return true;
  },
  handleAiRegionPicked: async (docId, page, rect) => {
    const sampleKey = get().pendingLegendSampleKey;
    if (!sampleKey) {
      return get().captureRegionImage(docId, page, rect);
    }
    const item = get().legendCountQueue.find((q) => q.key === sampleKey);
    if (!item) {
      set({ pendingLegendSampleKey: null });
      return get().captureRegionImage(docId, page, rect);
    }
    const captured = await captureVisualTemplatePatch(docId, page, rect, { searchMarkups: false });
    if (!captured) {
      set((s) => ({
        pendingLegendSampleKey: null,
        entries: [...s.entries, { id: id(), kind: "error", text: `Could not capture template sample for "${item.symbolName}".` }],
      }));
      return false;
    }
    const enc = encodeGrayPatch(captured.gray);
    const saved = saveSymbolToVisualTemplate("Legend Auto-Count", {
      subject: item.symbolName,
      label: item.code,
      color: item.color,
      countStyle: "dot",
      groupAsOne: false,
      previewDataUrl: captured.previewDataUrl,
      patchWidth: enc.width,
      patchHeight: enc.height,
      patchGrayBase64: enc.base64,
    });
    const savedSym = saved.symbols.find((sy) => sy.subject.toLowerCase() === item.symbolName.toLowerCase());
    set((s) => ({
      pendingLegendSampleKey: null,
      activeTab: "takeoff",
      legendCountQueue: s.legendCountQueue.map((q) =>
        q.key === sampleKey
          ? {
              ...q,
              sampled: true,
              ...(captured.previewDataUrl ? { previewDataUrl: captured.previewDataUrl } : {}),
              templateSymbolId: savedSym?.id ?? q.key,
              patchWidth: enc.width,
              patchHeight: enc.height,
              patchGrayBase64: enc.base64,
            }
          : q,
      ),
      entries: [...s.entries, { id: id(), kind: "status", text: `Sampled legend symbol "${item.symbolName}" from page ${page + 1}.` }],
    }));
    return true;
  },
  clear: () =>
    set({
      entries: [],
      pendingImage: null,
      lastReconcileMd: null,
      lastBidMd: null,
      lastReconcileDeltas: [],
      lastBidRows: [],
      scaleAudit: null,
      assemblyProposals: [],
      preBidQa: null,
      preBidQaMd: null,
      revisionImpact: null,
      revisionImpactMd: null,
      legendCountHits: [],
      legendVisionDecisions: {},
      autoRoomProposals: [],
      lastAddendumCsv: null,
      bimReconcile: null,
      bimReconcileMd: null,
      drawingGraph: null,
      drawingGraphMd: null,
    }),

  // ── Competitive Leapfrog Wave (Tracks 1–5) ────────────────────────────────
  autoRoomProposals: [],
  autoRoomBusy: false,
  hoveredAutoRoomId: null,
  setHoveredAutoRoomId: (hoveredAutoRoomId) => set({ hoveredAutoRoomId }),
  autoRoomGapClose: 2,
  setAutoRoomGapClose: (autoRoomGapClose) => set({ autoRoomGapClose }),
  selectAutoRoomProposalsMode: (mode) =>
    set((s) => ({
      autoRoomProposals: s.autoRoomProposals.map((p) => ({
        ...p,
        selected:
          mode === "all"
            ? true
            : mode === "none"
              ? false
              : !/^Room \d+(?: \(\d+\))?$/i.test(p.name.trim()),
      })),
    })),
  scanAutoRooms: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return 0;
    const page = Math.max(0, doc.currentPage ?? 0);
    set({ autoRoomBusy: true });
    try {
      const [{ runAutoRoomTakeoff }, { useSpacesStore }, { useCalibrationStore }] = await Promise.all([
        import("../engine/measure/autoRoomRun"),
        import("./spacesStore"),
        import("./calibrationStore"),
      ]);
      const existingSpaces = useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [];
      const calibration = useCalibrationStore.getState().byDoc[doc.id] ?? null;
      const proposals = await runAutoRoomTakeoff(doc.id, page, {
        calibration,
        existingSpaces,
        segmentOptions: { gapClose: get().autoRoomGapClose },
      });
      set((s) => ({
        autoRoomProposals: proposals,
        autoRoomBusy: false,
        entries: [
          ...s.entries,
          {
            id: id(),
            kind: "status",
            text:
              proposals.length > 0
                ? `Auto-Room scan found ${proposals.length} enclosed room${proposals.length === 1 ? "" : "s"} on page ${page + 1}.`
                : `Auto-Room scan found no enclosed rooms on page ${page + 1}.`,
          },
        ],
      }));
      return proposals.length;
    } catch {
      set({ autoRoomBusy: false });
      return 0;
    }
  },
  toggleAutoRoomProposal: (proposalId) =>
    set((s) => ({
      autoRoomProposals: s.autoRoomProposals.map((p) =>
        p.id === proposalId ? { ...p, selected: !p.selected } : p,
      ),
    })),
  mergeCheckedAutoRooms: async () => {
    const cur = get().autoRoomProposals;
    if (cur.filter((p) => p.selected).length < 2) return false;
    const { mergeAutoRoomProposals } = await import("../engine/measure/autoRoomRun");
    const next = mergeAutoRoomProposals(cur);
    if (next.length === cur.length) return false;
    set((s) => ({
      autoRoomProposals: next,
      hoveredAutoRoomId: null,
      entries: [
        ...s.entries,
        { id: id(), kind: "status", text: `Merged selected rooms into "${next.find((r) => r.selected)?.name ?? "Room"}".` },
      ],
    }));
    return true;
  },
  clearAutoRoomProposals: () => set({ autoRoomProposals: [], hoveredAutoRoomId: null }),
  applyAutoRooms: (opts) => {
    const doc = useDocumentsStore.getState().getActive();
    const proposals = get().autoRoomProposals.filter((p) => p.selected);
    if (!doc || proposals.length === 0) return { spaces: 0, markups: 0 };
    const page = proposals[0]!.page;
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    // Synchronous build using inline logic matching `buildAutoRoomTakeoffArtifacts`
    const PALETTE = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#4f46e5", "#0d9488"];
    const now = Date.now();
    let spacesAdded = 0;
    const newMarkups: import("../engine/scene/markup").Markup[] = [];
    const author = currentAuthor();
    proposals.forEach((p, idx) => {
      const color = PALETTE[idx % PALETTE.length]!;
      if (opts.createSpaces) {
        useSpacesStore.getState().add(doc.id, {
          id: newId(),
          name: p.name,
          page,
          points: p.polygon.map((pt) => ({ ...pt })),
          color,
        });
        spacesAdded++;
      }
      if (opts.createAreas) {
        newMarkups.push({
          id: newId(),
          type: "area",
          page,
          layerId: sc.activeLayerId,
          author,
          createdAt: now,
          subject: `Floor Area — ${p.name}`,
          custom: { label: p.name },
          comments: `Auto-Room Takeoff (${p.areaLabel})`,
          strokeColor: color,
          fillColor: color,
          strokeWidth: 1.5,
          strokeOpacity: 0.9,
          fillOpacity: 0.14,
          lineStyle: "solid",
          points: p.polygon.map((pt) => ({ ...pt })),
        });
      }
      if (opts.createWalls) {
        const closed = [...p.polygon.map((pt) => ({ ...pt })), { ...p.polygon[0]! }];
        newMarkups.push({
          id: newId(),
          type: "polylength",
          page,
          layerId: sc.activeLayerId,
          author,
          createdAt: now,
          subject: `Wall Perimeter — ${p.name}`,
          custom: { label: `${p.name} Walls` },
          comments:
            opts.deductOpenings && p.openingGaps > 0
              ? `Auto-Wall Perimeter (${p.openingGaps} opening${p.openingGaps === 1 ? "" : "s"} deducted)`
              : `Auto-Wall Perimeter (${p.perimeterLabel})`,
          strokeColor: color,
          fillColor: "transparent",
          strokeWidth: 2,
          strokeOpacity: 0.95,
          fillOpacity: 0,
          lineStyle: "solid",
          closed: true,
          points: closed,
        });
      }
    });
    if (newMarkups.length > 0) {
      history.execute(new AddMarkupsCommand(doc.id, newMarkups, "Auto-Room Takeoff"));
      useSceneStore.getState().setSelection(doc.id, newMarkups.map((m) => m.id));
    }
    set((s) => ({
      autoRoomProposals: [],
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Applied Auto-Room takeoff: ${spacesAdded} space${spacesAdded === 1 ? "" : "s"}, ${newMarkups.length} markup${newMarkups.length === 1 ? "" : "s"}.`,
        },
      ],
    }));
    return { spaces: spacesAdded, markups: newMarkups.length };
  },
  autoCropLegendIcons: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const queue = get().legendCountQueue;
    if (!doc || queue.length === 0) return 0;
    const page = Math.max(0, doc.currentPage ?? 0);
    const { runAutoCropLegendQueue } = await import("../engine/ai/legendAutoCrop");
    const res = await runAutoCropLegendQueue(doc.id, page, queue);
    set((s) => ({
      legendCountQueue: res.queue,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Auto-cropped ${res.croppedCount} legend symbol icon${res.croppedCount === 1 ? "" : "s"} on page ${page + 1}.`,
        },
      ],
    }));
    return res.croppedCount;
  },
  addendumBusy: false,
  lastAddendumCsv: null,
  lastAddendumName: null,
  lastAddendumBytes: null,
  lastAddendumRecordPkg: null,
  ingestAddendumPdf: async (name, bytes) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return false;
    const rt = docRegistry.get(doc.id);
    if (!rt) return false;
    set({ addendumBusy: true });
    try {
      const [{ runAddendumAutopilot }, { replaceDocumentBytes }, { useCalibrationStore }, { resolveAssemblies }] =
        await Promise.all([
          import("../engine/ai/addendumAutopilot"),
          import("../engine/documents/registry"),
          import("./calibrationStore"),
          import("../engine/measure/assemblies"),
        ]);
      const sc = sceneOf(useSceneStore.getState(), doc.id);
      const calibration = useCalibrationStore.getState().byDoc[doc.id] ?? null;
      const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
      const baseLabels: string[] = [];
      for (let i = 0; i < doc.pageCount; i++) {
        baseLabels.push(resolvePageLabel(doc.id, i, rt.pageLabels));
      }
      const res = await runAddendumAutopilot({
        documentName: doc.name,
        baseBytes: new Uint8Array(rt.pdfBytes),
        addendumName: name,
        addendumBytes: bytes,
        currentMarkups: sc.markups,
        calibration,
        assemblies,
        baseLabels,
      });
      await replaceDocumentBytes(doc.id, res.bytes);
      set((s) => ({
        addendumBusy: false,
        revisionImpact: res.impact,
        revisionImpactMd: res.summaryMarkdown,
        lastAddendumCsv: res.changeOrderCsv,
        lastAddendumName: res.addendumName,
        lastAddendumBytes: res.bytes,
        lastAddendumRecordPkg: res.recordPackage,
        entries: [
          ...s.entries,
          {
            id: id(),
            kind: "status",
            text: `Addendum "${name}" ingested: ${res.replacedCount} sheet${res.replacedCount === 1 ? "" : "s"} replaced, ${res.cloudsAdded} cloud${res.cloudsAdded === 1 ? "" : "s"}, ${res.impact.impactedMarkups.length} impacted takeoff${res.impact.impactedMarkups.length === 1 ? "" : "s"}.`,
          },
        ],
      }));
      return true;
    } catch (err) {
      set((s) => ({
        addendumBusy: false,
        entries: [
          ...s.entries,
          { id: id(), kind: "error", text: `Addendum ingest failed: ${err instanceof Error ? err.message : String(err)}` },
        ],
      }));
      return false;
    }
  },
  broadcastAddendumToPlanroomAction: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    const pdfBytes = get().lastAddendumBytes ?? (rt ? new Uint8Array(rt.pdfBytes) : null);
    if (!doc || !pdfBytes) {
      return { ok: false, message: "Open a PDF document first." };
    }
    const { publishAddendumToPlanroom } = await import("../engine/ai/addendumSuiteBroadcast");
    const imp = get().revisionImpact;
    const res = await publishAddendumToPlanroom({
      localDocId: doc.id,
      fileName: doc.name,
      pdfBytes,
      addendumName: get().lastAddendumName ?? "Revision Update",
      impactedCount: imp?.impactedMarkups.length ?? 0,
      costDelta: imp?.costDelta ?? null,
    });
    set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: res.message }] }));
    return res;
  },
  broadcastAddendumToRecordAction: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const imp = get().revisionImpact;
    if (!doc || !imp) return { ok: false, message: "Run Revision Impact or Ingest Addendum first." };
    let pkg = get().lastAddendumRecordPkg;
    if (!pkg && imp.impactedMarkups.length > 0) {
      const { promoteMarkupsToRecordBundle } = await import("../engine/interop/recordBridge");
      const sc = sceneOf(useSceneStore.getState(), doc.id);
      const ids = new Set(imp.impactedMarkups.map((it) => it.markupId));
      pkg = promoteMarkupsToRecordBundle(
        sc.markups.filter((m) => ids.has(m.id)),
        { documentName: doc.name, issueType: "rfi", revision: get().lastAddendumName ?? "current" },
      );
    }
    const { broadcastAddendumToRecord } = await import("../engine/ai/addendumSuiteBroadcast");
    const collab = useSettingsStore.getState().settings.collab;
    const serverUrl = collab?.pairedServers?.[0] ?? collab?.rooms?.[0]?.url ?? "";
    const res = await broadcastAddendumToRecord({
      serverUrl,
      workspace: "default",
      recordPackage: pkg,
    });
    set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: res.message }] }));
    return res;
  },
  broadcastAddendumToSequenceAction: async () => {
    const imp = get().revisionImpact;
    if (!imp) return { ok: false, message: "Run Revision Impact or Ingest Addendum first." };
    const { broadcastAddendumToSequence } = await import("../engine/ai/addendumSuiteBroadcast");
    const collab = useSettingsStore.getState().settings.collab;
    const serverUrl = collab?.pairedServers?.[0] ?? collab?.rooms?.[0]?.url ?? "";
    const res = await broadcastAddendumToSequence({
      serverUrl,
      token: "",
      roomId: "",
      sheetId: "",
      addendumName: get().lastAddendumName ?? "Addendum",
      impact: imp,
    });
    set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: res.message }] }));
    return res;
  },
  bimReconcile: null,
  bimReconcileMd: null,
  runBimReconcile: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return 0;
    const [{ reconcile2dAnd3dTakeoff, formatBimReconcileMarkdown }, { useModel3DStore }, { useCalibrationStore }] =
      await Promise.all([
        import("../engine/model3d/bimReconcile2d3d"),
        import("./model3dStore"),
        import("./calibrationStore"),
      ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const calibration = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const spaces = useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [];
    const bimRoots = useModel3DStore.getState().activeRootsByDoc[doc.id] ?? [];
    const report = reconcile2dAnd3dTakeoff({
      markups: sc.markups,
      bimRoots,
      calibration,
      spaces,
    });
    const md = formatBimReconcileMarkdown(report);
    set((s) => ({
      bimReconcile: report,
      bimReconcileMd: md,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `2D ↔ 3D Reconciliation: ${report.matchedCount} matched, ${report.varianceCount} variance, ${report.bimOnlyCount} BIM-only, ${report.twoDOnlyCount} 2D-only.`,
        },
      ],
    }));
    return report.rows.length;
  },
  clearBimReconcile: () => set({ bimReconcile: null, bimReconcileMd: null }),
  isolateBimReconcileRow: (rowKey) => {
    const doc = useDocumentsStore.getState().getActive();
    const rep = get().bimReconcile;
    if (!doc || !rep) return { markups: 0, focused3d: false };
    const row = rep.rows.find((r) => r.key === rowKey);
    if (!row) return { markups: 0, focused3d: false };
    if (row.markupIds.length > 0) {
      const sc = sceneOf(useSceneStore.getState(), doc.id);
      const firstMk = sc.markups.find((m) => m.id === row.markupIds[0]);
      if (firstMk && typeof firstMk.page === "number") {
        useDocumentsStore.getState().setCurrentPage(doc.id, firstMk.page);
      }
      useSceneStore.getState().setSelection(doc.id, row.markupIds);
    }
    let focused3d = false;
    if (row.bimNodeIds.length > 0) {
      useModel3DStore.getState().setPendingFocus({
        docId: doc.id,
        elementId: row.bimNodeIds[0],
        isolate: true,
      });
      focused3d = true;
    }
    return { markups: row.markupIds.length, focused3d };
  },
  exportBimReconcileCsvText: async () => {
    const rep = get().bimReconcile;
    if (!rep) return null;
    const { exportBimReconcileCsv } = await import("../engine/model3d/bimReconcile2d3d");
    return exportBimReconcileCsv(rep);
  },
  exportAiaSovCsvText: async (opts) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return null;
    const [
      { resolveAssemblies, rollupAssemblies },
      { computeBidRollup },
      { buildAiaG703Schedule, exportAiaG703Csv },
      { summarizeFieldProgress },
      { useCalibrationStore },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/bidRollup"),
      import("../engine/measure/bidWorkbook5d"),
      import("../engine/measure/fieldProgress"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const bom = rollupAssemblies(sc.markups, assemblies, cal);
    const rollup = computeBidRollup(bom, sc.markups, {
      groupBy: "csi",
      overheadPct: 10,
      profitPct: 5,
      taxPct: 0,
      spaces: useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [],
    });
    const fieldSummary = summarizeFieldProgress(sc.markups);
    const sov = buildAiaG703Schedule(rollup, {
      projectTitle: doc.name,
      ...(opts?.regionalFactor !== undefined ? { regionalFactor: opts.regionalFactor } : {}),
      ...(opts?.retainagePct !== undefined ? { retainagePct: opts.retainagePct } : {}),
      ...(fieldSummary.taggedCount > 0 ? { progressByKey: fieldSummary.progressByKey } : {}),
    });
    return exportAiaG703Csv(sov);
  },
  exportAiaSovXlsxBytes: async (opts) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return null;
    const [
      { resolveAssemblies },
      { buildAiaG703Schedule, buildAiaG702G703Xlsx, computeAlternateBidBreakouts },
      { computeBidAlternatesAndRoomPivot },
      { summarizeFieldProgress },
      { useCalibrationStore },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/bidWorkbook5d"),
      import("../engine/measure/bidAlternatesAndRoomPivot"),
      import("../engine/measure/fieldProgress"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const spaces = useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [];
    const breakout = computeAlternateBidBreakouts({
      markups: sc.markups,
      assemblies,
      calibration: cal,
      layers: sc.layers,
      spaces,
      overheadPct: 10,
      profitPct: 5,
      taxPct: 0,
    });
    const fieldSummary = summarizeFieldProgress(sc.markups);
    const sov = buildAiaG703Schedule(breakout.baseRollup, {
      projectTitle: doc.name,
      ...(opts?.regionalFactor !== undefined ? { regionalFactor: opts.regionalFactor } : {}),
      ...(opts?.retainagePct !== undefined ? { retainagePct: opts.retainagePct } : {}),
      ...(fieldSummary.taggedCount > 0 ? { progressByKey: fieldSummary.progressByKey } : {}),
    });
    const roomPivot = computeBidAlternatesAndRoomPivot({
      markups: sc.markups,
      spaces: useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [],
      assemblies,
      calibration: cal,
      overheadPct: 10,
      profitPct: 5,
      taxPct: 0,
    });
    return buildAiaG702G703Xlsx(sov, {
      alternates: breakout.alternates.map((a) => ({
        name: a.name,
        kind: a.kind,
        total: a.rollup.grandTotal,
      })),
      rooms: roomPivot.rooms,
    });
  },
  generateScopeProposalInChat: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return null;
    const [{ resolveAssemblies, rollupAssemblies }, { computeBidRollup }, { generateScopeClarifications }, { useCalibrationStore }] =
      await Promise.all([
        import("../engine/measure/assemblies"),
        import("../engine/measure/bidRollup"),
        import("../engine/measure/bidWorkbook5d"),
        import("./calibrationStore"),
      ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const bom = rollupAssemblies(sc.markups, assemblies, cal);
    const rollup = computeBidRollup(bom, sc.markups, {
      groupBy: "csi",
      overheadPct: 10,
      profitPct: 5,
      taxPct: 0,
      spaces: useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [],
    });
    const md = generateScopeClarifications({
      summary: rollup,
      qaReport: get().preBidQa,
      bimReconcile: get().bimReconcile,
      projectTitle: doc.name,
    });
    set((s) => ({
      activeTab: "chat",
      entries: [...s.entries, { id: id(), kind: "text", text: md }],
    }));
    return md;
  },
  drawingGraph: null,
  drawingGraphMd: null,
  runDrawingGraphQa: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return 0;
    const rt = docRegistry.get(doc.id);
    const [{ buildDrawingKnowledgeGraph, formatDrawingGraphMarkdown }, { useLinksStore }] =
      await Promise.all([
        import("../engine/links/drawingGraph"),
        import("./linksStore"),
      ]);
    const pageLabels: string[] = [];
    const pageRuns: { page: number; runs: import("../engine/render/PdfRenderer").TextRun[] }[] = [];
    const maxPages = Math.min(doc.pageCount, 40);
    for (let p = 0; p < maxPages; p++) {
      pageLabels.push(resolvePageLabel(doc.id, p, rt?.pageLabels));
      if (rt?.renderer.getPageTextRuns) {
        const runs = await rt.renderer.getPageTextRuns(p).catch(() => []);
        pageRuns.push({ page: p, runs });
      }
    }
    const lk = useLinksStore.getState().ofDoc(doc.id);
    const graph = buildDrawingKnowledgeGraph({
      pageRuns,
      pageLabels,
      pageCount: doc.pageCount,
      existingLinks: lk.hyperlinks,
      places: lk.places,
    });
    const md = formatDrawingGraphMarkdown(graph);
    set((s) => ({
      drawingGraph: graph,
      drawingGraphMd: md,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Drawing Graph QA: ${graph.edges.length} cross-sheet links, ${graph.orphanDetailPages.length} orphan detail sheets, ${graph.deadCallouts.length} broken callouts.`,
        },
      ],
    }));
    return graph.edges.length;
  },
  clearDrawingGraphQa: () => set({ drawingGraph: null, drawingGraphMd: null }),

  // ── Competitive Leapfrog v2 (Tracks 1, 3, 4, 5) ───────────────────────────
  vectorTraceMode: "auto",
  vectorTraceCandidates: [],
  vectorTraceBusy: false,
  calloutVectorFilter: "all",
  setCalloutVectorFilter: (calloutVectorFilter) => set({ calloutVectorFilter }),
  calloutVectorSummaryMd: null,
  scheduleAutoCountMd: null,
  alternatesRoomPivotMd: null,
  submittalRegisterMd: null,
  guidedAutoTakeoffBusy: false,
  lastAutoTakeoffSummary: null,
  lastAutoTakeoffMarkupIds: [],
  batchTakeoffRunning: false,
  batchTakeoffCancelRequested: false,
  batchTakeoffProgress: null,
  batchTakeoffDisciplines: ["architectural", "elevation", "structural", "mechanical", "plumbing", "electrical", "civil"],
  batchTakeoffResults: [],
  slipSheetBusy: false,
  slipSheetOverlayEnabled: true,
  toggleSlipSheetOverlay: () => set((s) => ({ slipSheetOverlayEnabled: !s.slipSheetOverlayEnabled })),
  slipSheetMatches: null,
  slipSheetResnapItems: [],
  exteriorElevationSummaryMd: null,
  electricalSummaryMd: null,
  plumbingSlopeSummaryMd: null,
  estimatingBenchOpen: false,
  estimatingBenchTab: "leveling",
  openEstimatingBench: (tab) =>
    set((s) => ({ estimatingBenchOpen: true, estimatingBenchTab: tab ?? s.estimatingBenchTab })),
  closeEstimatingBench: () => set({ estimatingBenchOpen: false }),
  setEstimatingBenchTab: (estimatingBenchTab) => set({ estimatingBenchTab }),
  toggleBatchTakeoffDiscipline: (d) =>
    set((s) => {
      const has = s.batchTakeoffDisciplines.includes(d);
      const next = has
        ? s.batchTakeoffDisciplines.filter((x) => x !== d)
        : [...s.batchTakeoffDisciplines, d];
      return { batchTakeoffDisciplines: next.length ? next : [d] };
    }),
  cancelBatchAutoTakeoff: () => set({ batchTakeoffCancelRequested: true }),
  runBatchSetAutoTakeoff: async (opts) => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return [];
    const { planBatchSetTakeoff, formatBatchTakeoffMarkdown } = await import("../engine/measure/batchSheetTakeoff");
    const pageCount = doc.pageCount ?? rt.pageLabels?.length ?? 1;
    const sheets: { page: number; label: string; text: string }[] = [];
    for (let p = 0; p < pageCount; p++) {
      const label = rt.pageLabels?.[p] ?? `Page ${p + 1}`;
      const runs = rt.renderer.getPageTextRuns ? await rt.renderer.getPageTextRuns(p).catch(() => []) : [];
      const text = Array.isArray(runs) ? runs.map((r) => r.str).join(" ") : "";
      sheets.push({ page: p, label, text });
    }
    const plan = planBatchSetTakeoff(sheets, get().batchTakeoffDisciplines);
    const eligible = plan.filter((item) => item.eligible);
    const capped = opts?.maxSheets ? eligible.slice(0, opts.maxSheets) : eligible;

    set({
      batchTakeoffRunning: true,
      batchTakeoffCancelRequested: false,
      batchTakeoffResults: [],
      batchTakeoffProgress: { current: 0, total: capped.length, currentSheet: capped[0]?.sheetLabel ?? "" },
    });

    const results: import("../engine/measure/batchSheetTakeoff").BatchSheetRunEntry[] = [];
    for (let i = 0; i < capped.length; i++) {
      if (get().batchTakeoffCancelRequested) break;
      const item = capped[i]!;
      set({
        batchTakeoffProgress: { current: i + 1, total: capped.length, currentSheet: item.sheetLabel },
      });
      useDocumentsStore.getState().setCurrentPage(doc.id, item.page);
      const beforeIds = new Set(sceneOf(useSceneStore.getState(), doc.id).markups.map((m) => m.id));
      try {
        const res = await get().runGuidedSheetAutoTakeoff();
        const afterIds = sceneOf(useSceneStore.getState(), doc.id)
          .markups.filter((m) => !beforeIds.has(m.id))
          .map((m) => m.id);
        results.push({
          page: item.page,
          sheetLabel: item.sheetLabel,
          discipline: item.discipline,
          summary: res.summary,
          markupIds: afterIds,
          status: "done",
        });
      } catch (err) {
        results.push({
          page: item.page,
          sheetLabel: item.sheetLabel,
          discipline: item.discipline,
          summary: err instanceof Error ? err.message : String(err),
          markupIds: [],
          status: "error",
        });
      }
      set({ batchTakeoffResults: [...results] });
    }

    const md = formatBatchTakeoffMarkdown(results);
    set((s) => ({
      batchTakeoffRunning: false,
      batchTakeoffCancelRequested: false,
      batchTakeoffProgress: null,
      entries: [...s.entries, { id: id(), kind: "text", text: `### Batch Full-Set Auto-Takeoff\n\n${md}` }],
    }));
    const placedTotal = results.reduce((sum, r) => sum + r.markupIds.length, 0);
    void import("./notificationsStore").then(({ useNotificationsStore }) => {
      useNotificationsStore.getState().pushNotification({
        docId: doc.id,
        severity: "info",
        source: "ai",
        message: `Batch Auto-Takeoff finished ${results.length} sheet(s) (${placedTotal} markup(s) placed).`,
        actionId: "openAi",
        actionLabel: "Open AI",
        replyChannel: {
          kind: "ai",
          placeholder: "Follow up with AI Assistant…",
        },
      });
    });
    return results;
  },
  selectBatchSheetMarkups: (page) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return;
    const entry = get().batchTakeoffResults.find((r) => r.page === page);
    useDocumentsStore.getState().setCurrentPage(doc.id, page);
    if (entry && entry.markupIds.length > 0) {
      useSceneStore.getState().setSelection(doc.id, entry.markupIds);
    }
  },
  undoBatchSheetTakeoff: (page) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return;
    const entry = get().batchTakeoffResults.find((r) => r.page === page);
    if (!entry || entry.markupIds.length === 0) return;
    history.execute(new DeleteMarkupsCommand(doc.id, entry.markupIds));
    set((s) => ({
      batchTakeoffResults: s.batchTakeoffResults.map((r) =>
        r.page === page ? { ...r, markupIds: [], status: "skipped", summary: "Undone" } : r,
      ),
    }));
  },
  runInteriorWallPartitionTakeoff: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return { created: 0, totalLf: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    const [{ detectInteriorWallPartitions, buildWallPartitionMarkups }, { useCalibrationStore }] = await Promise.all([
      import("../engine/measure/partitionAndCutoutTakeoff"),
      import("./calibrationStore"),
    ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const [subRes, rawRuns, pageSize] = await Promise.all([
      rt.renderer.getPageSubpaths
        ? rt.renderer.getPageSubpaths(page, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 }).catch(() => null)
        : Promise.resolve(null),
      rt.renderer.getPageTextRuns ? rt.renderer.getPageTextRuns(page).catch(() => []) : Promise.resolve([]),
      Promise.resolve(rt.renderer.pageSize ? rt.renderer.pageSize(page) : null),
    ]);
    const subpaths = subRes?.subpaths ?? [];
    if (!subpaths.length) return { created: 0, totalLf: 0 };
    const proposals = detectInteriorWallPartitions(subpaths, Array.isArray(rawRuns) ? rawRuns : [], cal, page, {
      pageSize,
    });
    if (!proposals.length) return { created: 0, totalLf: 0 };
    const markups = buildWallPartitionMarkups(proposals, page);
    history.execute(new AddMarkupsCommand(doc.id, markups, "Trace Interior Wall Partitions"));
    useSceneStore.getState().setSelection(doc.id, markups.map((m) => m.id));
    const totalLf = proposals.reduce((s, p) => s + p.lengthFt, 0);
    set({
      lastAutoTakeoffSummary: `${markups.length} wall partition(s) traced (${Math.round(totalLf)} LF)`,
      lastAutoTakeoffMarkupIds: markups.map((m) => m.id),
    });
    return { created: markups.length, totalLf };
  },
  runSlipSheetMatchAndResnapPreview: async () => {
    const docs = useDocumentsStore.getState().documents;
    const active = useDocumentsStore.getState().getActive();
    const rt = active ? docRegistry.get(active.id) : undefined;
    if (!active || !rt) return { matchedSheets: 0, resnapCandidates: 0 };
    set({ slipSheetBusy: true });
    try {
      const [{ matchSlipSheetPages, computeTitleblockAlignmentOffset, resnapMarkupToRevisedVectors }, { useCalibrationStore }] =
        await Promise.all([
          import("../engine/ai/slipSheetResnap"),
          import("./calibrationStore"),
        ]);
      const otherDoc = docs.find((d) => d.id !== active.id) ?? null;
      const otherRt = otherDoc ? docRegistry.get(otherDoc.id) : undefined;
      const activePages = Array.from({ length: active.pageCount ?? rt.pageLabels?.length ?? 1 }, (_, p) => ({
        page: p,
        label: rt.pageLabels?.[p] ?? `Page ${p + 1}`,
      }));
      const otherPages = otherDoc && otherRt
        ? Array.from({ length: otherDoc.pageCount ?? otherRt.pageLabels?.length ?? 1 }, (_, p) => ({
            page: p,
            label: otherRt.pageLabels?.[p] ?? `Page ${p + 1}`,
          }))
        : activePages;

      const matches = matchSlipSheetPages(activePages, otherPages);
      const revRt = otherRt ?? rt;
      const revPageMap = new Map(matches.matched.map((m) => [m.oldPage, m.newPage]));
      const impactedIds = new Set((get().revisionImpact?.impactedMarkups ?? []).map((m) => m.markupId));
      const allMarkups = sceneOf(useSceneStore.getState(), active.id).markups;
      const targetMarkups = impactedIds.size > 0
        ? allMarkups.filter((m) => impactedIds.has(m.id))
        : allMarkups.filter((m) => m.type === "area" || m.type === "polylength" || m.type === "length");
      const cal = useCalibrationStore.getState().byDoc[active.id] ?? null;

      const pagesNeeded = new Set(targetMarkups.map((m) => m.page ?? 0));
      const candidates: import("../engine/ai/slipSheetResnap").ResnapPreviewItem[] = [];
      for (const oldPage of pagesNeeded) {
        const revPage = revPageMap.get(oldPage) ?? oldPage;
        const [oldRuns, revRuns, subRes, pageSize] = await Promise.all([
          rt.renderer.getPageTextRuns ? rt.renderer.getPageTextRuns(oldPage).catch(() => []) : Promise.resolve([]),
          revRt.renderer.getPageTextRuns ? revRt.renderer.getPageTextRuns(revPage).catch(() => []) : Promise.resolve([]),
          revRt.renderer.getPageSubpaths
            ? revRt.renderer.getPageSubpaths(revPage, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 }).catch(() => null)
            : Promise.resolve(null),
          Promise.resolve(revRt.renderer.pageSize ? revRt.renderer.pageSize(revPage) : null),
        ]);
        const subpaths = subRes?.subpaths ?? [];
        if (!subpaths.length) continue;
        const offset = otherRt
          ? computeTitleblockAlignmentOffset(Array.isArray(oldRuns) ? oldRuns : [], Array.isArray(revRuns) ? revRuns : [])
          : { dx: 0, dy: 0, anchorCount: 0 };
        for (const m of targetMarkups) {
          if ((m.page ?? 0) !== oldPage) continue;
          const item = resnapMarkupToRevisedVectors(m, subpaths, {
            dx: offset.dx,
            dy: offset.dy,
            pageSize,
            calibration: cal,
          });
          if (item) candidates.push(item);
        }
      }

      set({
        slipSheetBusy: false,
        slipSheetOverlayEnabled: true,
        slipSheetMatches: matches,
        slipSheetResnapItems: candidates,
      });
      return { matchedSheets: matches.matched.length, resnapCandidates: candidates.length };
    } catch {
      set({ slipSheetBusy: false });
      return { matchedSheets: 0, resnapCandidates: 0 };
    }
  },
  runExteriorElevationTakeoff: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return { facades: 0, cutouts: 0, netSqFt: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    const [{ analyzeExteriorElevationTakeoff }, { useCalibrationStore }] = await Promise.all([
      import("../engine/measure/multiTradeAutoTakeoff"),
      import("./calibrationStore"),
    ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const [subRes, rawRuns, pageSize] = await Promise.all([
      rt.renderer.getPageSubpaths
        ? rt.renderer.getPageSubpaths(page, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 }).catch(() => null)
        : Promise.resolve(null),
      rt.renderer.getPageTextRuns ? rt.renderer.getPageTextRuns(page).catch(() => []) : Promise.resolve([]),
      Promise.resolve(rt.renderer.pageSize ? rt.renderer.pageSize(page) : null),
    ]);
    const res = analyzeExteriorElevationTakeoff(
      subRes?.subpaths ?? [],
      Array.isArray(rawRuns) ? rawRuns : [],
      cal,
      page,
      { pageSize },
    );
    if (res.markups.length > 0) {
      history.execute(new AddMarkupsCommand(doc.id, res.markups, "Exterior Siding / Elevation Auto-Takeoff"));
      useSceneStore.getState().setSelection(doc.id, res.markups.map((m) => m.id));
    }
    set({
      exteriorElevationSummaryMd: res.summaryMd,
      lastAutoTakeoffSummary: `${res.facadeCount} facade(s) · ${res.netCladdingSqFt.toFixed(0)} SF net cladding`,
      lastAutoTakeoffMarkupIds: res.markups.map((m) => m.id),
    });
    return { facades: res.facadeCount, cutouts: res.openingCutoutCount, netSqFt: res.netCladdingSqFt };
  },
  runElectricalTakeoff: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return { devices: 0, conduitRuns: 0, wireLf: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    const [{ analyzeElectricalAndFireAlarmTakeoff }, { useCalibrationStore }] = await Promise.all([
      import("../engine/measure/multiTradeAutoTakeoff"),
      import("./calibrationStore"),
    ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const [subRes, rawRuns] = await Promise.all([
      rt.renderer.getPageSubpaths
        ? rt.renderer.getPageSubpaths(page, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 }).catch(() => null)
        : Promise.resolve(null),
      rt.renderer.getPageTextRuns ? rt.renderer.getPageTextRuns(page).catch(() => []) : Promise.resolve([]),
    ]);
    const res = analyzeElectricalAndFireAlarmTakeoff(
      subRes?.subpaths ?? [],
      Array.isArray(rawRuns) ? rawRuns : [],
      cal,
      page,
    );
    if (res.markups.length > 0) {
      history.execute(new AddMarkupsCommand(doc.id, res.markups, "Electrical & Fire-Alarm Auto-Takeoff"));
      useSceneStore.getState().setSelection(doc.id, res.markups.map((m) => m.id));
    }
    set({
      electricalSummaryMd: res.summaryMd,
      lastAutoTakeoffSummary: `${res.deviceCount} devices · ${res.conduitRuns} runs (${res.totalWireLf.toFixed(0)} LF wire)`,
      lastAutoTakeoffMarkupIds: res.markups.map((m) => m.id),
    });
    return { devices: res.deviceCount, conduitRuns: res.conduitRuns, wireLf: res.totalWireLf };
  },
  runPlumbingSlopeTakeoff: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return { dwvRuns: 0, domesticRuns: 0, totalPipeLf: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    const [{ analyzePlumbingSlopeAndFixtureTakeoff }, { useCalibrationStore }] = await Promise.all([
      import("../engine/measure/multiTradeAutoTakeoff"),
      import("./calibrationStore"),
    ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const [subRes, rawRuns] = await Promise.all([
      rt.renderer.getPageSubpaths
        ? rt.renderer.getPageSubpaths(page, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 }).catch(() => null)
        : Promise.resolve(null),
      rt.renderer.getPageTextRuns ? rt.renderer.getPageTextRuns(page).catch(() => []) : Promise.resolve([]),
    ]);
    const res = analyzePlumbingSlopeAndFixtureTakeoff(
      subRes?.subpaths ?? [],
      Array.isArray(rawRuns) ? rawRuns : [],
      cal,
      page,
    );
    if (res.markups.length > 0) {
      history.execute(new AddMarkupsCommand(doc.id, res.markups, "Plumbing DWV & Domestic Pipe Auto-Takeoff"));
      useSceneStore.getState().setSelection(doc.id, res.markups.map((m) => m.id));
    }
    set({
      plumbingSlopeSummaryMd: res.summaryMd,
      lastAutoTakeoffSummary: `${res.dwvRuns} DWV · ${res.domesticRuns} domestic (${res.totalPipeLf.toFixed(0)} LF)`,
      lastAutoTakeoffMarkupIds: res.markups.map((m) => m.id),
    });
    return { dwvRuns: res.dwvRuns, domesticRuns: res.domesticRuns, totalPipeLf: res.totalPipeLf };
  },
  applySlipSheetResnap: async (markupId) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return 0;
    const all = get().slipSheetResnapItems;
    const targets = markupId ? all.filter((x) => x.markupId === markupId) : all;
    if (!targets.length) return 0;
    const scene = sceneOf(useSceneStore.getState(), active.id);
    const byId = new Map(scene.markups.map((m) => [m.id, m]));
    const befores: import("../engine/scene/markup").Markup[] = [];
    const afters: import("../engine/scene/markup").Markup[] = [];
    for (const t of targets) {
      const cur = byId.get(t.markupId);
      if (!cur) continue;
      befores.push(cur);
      afters.push(t.updatedMarkup);
    }
    if (!befores.length) return 0;
    history.execute(new ModifyMarkupsCommand(active.id, befores, afters));
    const appliedIds = new Set(befores.map((b) => b.id));
    set((s) => ({
      slipSheetResnapItems: s.slipSheetResnapItems.filter((x) => !appliedIds.has(x.markupId)),
    }));
    try {
      get().runRevisionImpactAudit();
    } catch {
      /* ignore audit error if no clouds exist */
    }
    return befores.length;
  },
  setVectorTraceMode: (vectorTraceMode) => set({ vectorTraceMode }),
  clearTradeResult: (key) => {
    if (key === "callout") set({ calloutVectorSummaryMd: null });
    else if (key === "scheduleCount") set({ scheduleAutoCountMd: null });
    else if (key === "mep") set({ mepNetworkSummaryMd: null });
    else if (key === "earthwork") set({ earthworkSummaryMd: null });
    else if (key === "structural") set({ structuralSummaryMd: null });
    else if (key === "scheduleFinish") set({ scheduleTakeoffMd: null });
    else if (key === "carbon6d") set({ carbon6dMd: null });
    else if (key === "alternates") set({ alternatesRoomPivotMd: null });
    else if (key === "submittals") set({ submittalRegisterMd: null });
    else if (key === "elevation") set({ exteriorElevationSummaryMd: null });
    else if (key === "electrical") set({ electricalSummaryMd: null });
    else if (key === "plumbingSlope") set({ plumbingSlopeSummaryMd: null });
  },
  undoLastAutoTakeoff: () => {
    if (history.canUndo()) {
      history.undo();
      set({ lastAutoTakeoffSummary: null, lastAutoTakeoffMarkupIds: [] });
    }
  },
  runGuidedSheetAutoTakeoff: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return { discipline: "general", summary: "Open a PDF document first." };
    const page = Math.max(0, doc.currentPage ?? 0);
    set({ guidedAutoTakeoffBusy: true });
    try {
      const { detectSheetDiscipline } = await import("../engine/measure/guidedSheetTakeoff");
      const sheetLabel = rt.pageLabels?.[page] ?? `Page ${page + 1}`;
      const runs = rt.renderer.getPageTextRuns ? await rt.renderer.getPageTextRuns(page).catch(() => []) : [];
      const pageText = Array.isArray(runs) ? runs.map((r) => r.str).join(" ") : "";
      const detected = detectSheetDiscipline(sheetLabel, pageText);

      // Always run scale sanity first
      await get().runScaleSanityCheck().catch(() => {});
      const notes: string[] = [`${detected.label} (${sheetLabel})`];
      const beforeIds = new Set(sceneOf(useSceneStore.getState(), doc.id).markups.map((m) => m.id));

      if (detected.discipline === "architectural") {
        const rooms = await get().scanAutoRooms();
        if (rooms > 0) {
          const applied = get().applyAutoRooms({ createSpaces: true, createAreas: false, createWalls: false });
          const sched = await get().runScheduleDrivenRoomTakeoff();
          notes.push(`${applied.spaces} rooms → ${sched.markupsCreated} finish markups`);
        } else {
          const traced = await get().scanVectorTraceCandidates();
          notes.push(`${traced} CAD runs scanned`);
        }
      } else if (detected.discipline === "elevation") {
        const elev = await get().runExteriorElevationTakeoff();
        notes.push(`${elev.facades} facade(s), ${elev.cutouts} cutouts, ${elev.netSqFt.toFixed(0)} SF net cladding`);
      } else if (detected.discipline === "electrical") {
        const elec = await get().runElectricalTakeoff();
        notes.push(`${elec.devices} devices, ${elec.conduitRuns} runs, ${elec.wireLf.toFixed(0)} LF wire`);
      } else if (detected.discipline === "structural") {
        const prevFilter = get().calloutVectorFilter;
        set({ calloutVectorFilter: "structural-steel" });
        const callouts = await get().autoTraceFromCallouts();
        set({ calloutVectorFilter: prevFilter });
        const struct = await get().runStructuralTakeoff();
        notes.push(`${callouts.created} steel traced, ${struct.concreteCy.toFixed(1)} CY, ${struct.steelTons.toFixed(2)} T steel`);
      } else if (detected.discipline === "mechanical" || detected.discipline === "plumbing") {
        const counted = await get().runScheduleEquipmentAutoCount();
        const prevFilter = get().calloutVectorFilter;
        set({ calloutVectorFilter: detected.discipline === "plumbing" ? "mep-pipe" : "mep-duct" });
        const callouts = await get().autoTraceFromCallouts();
        set({ calloutVectorFilter: prevFilter });
        if (detected.discipline === "plumbing") {
          const pl = await get().runPlumbingSlopeTakeoff();
          notes.push(`${counted.placed} fixtures, ${pl.dwvRuns} DWV, ${pl.domesticRuns} dom (${pl.totalPipeLf.toFixed(0)} LF)`);
        } else {
          const mep = await get().detectMepFittingsAndRisers();
          notes.push(`${counted.placed} tags counted, ${callouts.created} runs traced, ${mep.fittings} fittings`);
        }
      } else if (detected.discipline === "civil") {
        const ew = await get().runEarthworkAndSlopeTakeoff();
        notes.push(`${ew.earthworkZones} grading zones, ${ew.slopedRoofs} slopes`);
      } else {
        const traced = await get().scanVectorTraceCandidates();
        const counted = await get().runScheduleEquipmentAutoCount();
        notes.push(`${traced} CAD runs, ${counted.placed} schedule tags`);
      }

      const afterMarkups = sceneOf(useSceneStore.getState(), doc.id).markups;
      const placedIds = afterMarkups.filter((m) => !beforeIds.has(m.id)).map((m) => m.id);
      const summary = notes.join(" · ");
      set((s) => ({
        guidedAutoTakeoffBusy: false,
        lastAutoTakeoffSummary: summary,
        lastAutoTakeoffMarkupIds: placedIds,
        entries: [...s.entries, { id: id(), kind: "status", text: `Auto-Takeoff: ${summary}` }],
      }));
      return { discipline: detected.discipline, summary };
    } catch (err) {
      const msg = `Auto-Takeoff failed: ${err instanceof Error ? err.message : String(err)}`;
      set((s) => ({
        guidedAutoTakeoffBusy: false,
        entries: [...s.entries, { id: id(), kind: "error", text: msg }],
      }));
      return { discipline: "general", summary: msg };
    }
  },
  autoTraceFromCallouts: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return { created: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    set({ vectorTraceBusy: true });
    try {
      const [{ autoTraceMarkupsFromCallouts }, { useCalibrationStore }] = await Promise.all([
        import("../engine/measure/calloutVectorAutoTakeoff"),
        import("./calibrationStore"),
      ]);
      const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
      const [subRes, rawRuns, pageSize] = await Promise.all([
        rt.renderer.getPageSubpaths
          ? rt.renderer.getPageSubpaths(page, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 })
          : Promise.resolve({ subpaths: [] }),
        rt.renderer.getPageTextRuns ? rt.renderer.getPageTextRuns(page).catch(() => []) : Promise.resolve([]),
        rt.renderer.pageSize ? rt.renderer.pageSize(page).catch(() => null) : Promise.resolve(null),
      ]);
      const sc = sceneOf(useSceneStore.getState(), doc.id);
      const res = autoTraceMarkupsFromCallouts({
        textRuns: Array.isArray(rawRuns) ? rawRuns : [],
        subpaths: subRes.subpaths,
        page,
        calibration: cal,
        author: currentAuthor(),
        layerId: sc.activeLayerId,
        categoryFilter: get().calloutVectorFilter,
        pageSize,
      });
      if (res.markups.length > 0) {
        history.execute(new AddMarkupsCommand(doc.id, res.markups, "Callout-to-Vector Auto-Takeoff"));
        useSceneStore.getState().setSelection(doc.id, res.markups.map((m) => m.id));
      }
      set((s) => ({
        vectorTraceBusy: false,
        calloutVectorSummaryMd: res.summaryMd,
        lastAutoTakeoffSummary:
          res.markups.length > 0
            ? `Auto-Traced ${res.markups.length} markup${res.markups.length === 1 ? "" : "s"} from CAD callouts`
            : s.lastAutoTakeoffSummary,
        lastAutoTakeoffMarkupIds: res.markups.length > 0 ? res.markups.map((m) => m.id) : s.lastAutoTakeoffMarkupIds,
        entries: [
          ...s.entries,
          {
            id: id(),
            kind: "status",
            text: `Callout-to-Vector Auto-Takeoff snapped ${res.markups.length} markup${res.markups.length === 1 ? "" : "s"} on page ${page + 1}.`,
          },
        ],
      }));
      return { created: res.markups.length };
    } catch (err) {
      set((s) => ({
        vectorTraceBusy: false,
        entries: [
          ...s.entries,
          {
            id: id(),
            kind: "error",
            text: `Callout-to-Vector Auto-Takeoff failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
      }));
      return { created: 0 };
    }
  },
  runScheduleEquipmentAutoCount: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt || !rt.renderer.getPageTextRuns) return { placed: 0, tagTypes: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    const { parseEquipmentAndFixtureSchedules, autoCountScheduledTagsOnPlan } = await import(
      "../engine/measure/scheduleEquipmentAutoCount"
    );
    const limit = Math.min(doc.pageCount || 1, 70);
    const schedulePages: { page: number; textRuns: import("../engine/render/PdfRenderer").TextRun[] }[] = [];
    const planRuns = await rt.renderer.getPageTextRuns(page).catch(() => []);
    for (let p = 0; p < limit; p++) {
      if (p === page) continue;
      const runs = await rt.renderer.getPageTextRuns(p).catch(() => []);
      if (runs.length === 0) continue;
      const joined = runs.map((r) => r.str).join(" ");
      if (/\b(?:DOOR|PLUMBING\s+FIXTURE|FAN|EQUIPMENT|AIR\s+TERMINAL|DIFFUSER|MECHANICAL)\s+SCHEDULE\b/i.test(joined)) {
        schedulePages.push({ page: p, textRuns: runs });
      }
    }
    const scheduleItems = parseEquipmentAndFixtureSchedules(schedulePages);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const res = autoCountScheduledTagsOnPlan({
      scheduleItems,
      planTextRuns: planRuns,
      page,
      author: currentAuthor(),
      layerId: sc.activeLayerId,
    });
    if (res.markups.length > 0) {
      history.execute(new AddMarkupsCommand(doc.id, res.markups, "Schedule Equipment Auto-Count"));
      useSceneStore.getState().setSelection(doc.id, res.markups.map((m) => m.id));
    }
    set((s) => ({
      scheduleAutoCountMd: res.summaryMd,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Schedule Auto-Count placed ${res.totalPlaced} count${res.totalPlaced === 1 ? "" : "s"} across ${res.rows.length} tag type${res.rows.length === 1 ? "" : "s"} on page ${page + 1}.`,
        },
      ],
    }));
    return { placed: res.totalPlaced, tagTypes: res.rows.length };
  },
  runAlternatesAndRoomPivot: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { alternates: 0, rooms: 0, netTotal: 0 };
    const [{ resolveAssemblies }, { computeBidAlternatesAndRoomPivot }, { useCalibrationStore }] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/bidAlternatesAndRoomPivot"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const spaces = useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [];
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const res = computeBidAlternatesAndRoomPivot({
      markups: sc.markups,
      spaces,
      assemblies,
      calibration: cal,
      overheadPct: 10,
      profitPct: 5,
      taxPct: 0,
    });
    set({ alternatesRoomPivotMd: res.summaryMd });
    return { alternates: res.alternates.length, rooms: res.rooms.length, netTotal: res.netAdjustedGrandTotal };
  },
  runExtractSubmittalRegister: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc) return { sections: 0, divisions: 0 };
    const { extractCsiSubmittalRegister } = await import("../engine/ai/submittalRegisterExtractor");
    const sources: { label: string; text: string }[] = [];
    const specTxt = get().specText?.trim();
    if (specTxt) sources.push({ label: "Attached Spec", text: specTxt });
    if (rt?.renderer.getPageTextRuns) {
      const limit = Math.min(doc.pageCount || 1, 70);
      for (let p = 0; p < limit; p++) {
        const runs = await rt.renderer.getPageTextRuns(p).catch(() => []);
        if (runs.length === 0) continue;
        const txt = runs.map((r) => r.str).join(" ");
        if (/\b\d{2}\s+\d{2}\s+\d{2}\b/.test(txt)) {
          sources.push({ label: rt.pageLabels?.[p] || `p.${p + 1}`, text: txt });
        }
      }
    }
    const res = extractCsiSubmittalRegister({ sources });
    set((s) => ({
      submittalRegisterMd: res.summaryMd,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Extracted ${res.items.length} CSI submittal section${res.items.length === 1 ? "" : "s"} across ${res.divisionsCovered.length} division${res.divisionsCovered.length === 1 ? "" : "s"}.`,
        },
      ],
    }));
    return { sections: res.items.length, divisions: res.divisionsCovered.length };
  },
  syncSubmittalRegisterToSequence: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc) return { ok: false, message: "Open a PDF document first." };
    const [
      { extractCsiSubmittalRegister, buildSubmittalRegisterSequencePayload },
      { upsertSequenceGrid },
      { loadStoredSequenceTarget, defaultSequenceServerUrl, tokenForSequenceServer },
    ] = await Promise.all([
      import("../engine/ai/submittalRegisterExtractor"),
      import("../ipc/sequenceClient"),
      import("../ui/SendToSequenceDialog"),
    ]);
    const sources: { label: string; text: string }[] = [];
    const specTxt = get().specText?.trim();
    if (specTxt) sources.push({ label: "Attached Spec", text: specTxt });
    if (rt?.renderer.getPageTextRuns) {
      const limit = Math.min(doc.pageCount || 1, 70);
      for (let p = 0; p < limit; p++) {
        const runs = await rt.renderer.getPageTextRuns(p).catch(() => []);
        if (runs.length === 0) continue;
        const txt = runs.map((r) => r.str).join(" ");
        if (/\b\d{2}\s+\d{2}\s+\d{2}\b/.test(txt)) {
          sources.push({ label: rt.pageLabels?.[p] || `p.${p + 1}`, text: txt });
        }
      }
    }
    const reg = extractCsiSubmittalRegister({ sources });
    if (reg.items.length === 0) return { ok: false, message: "No CSI submittal sections found to sync." };
    const stored = loadStoredSequenceTarget();
    const serverUrl = stored.serverUrl || defaultSequenceServerUrl();
    const roomId = stored.roomId?.trim();
    if (!roomId) return { ok: false, message: "Configure a Sequence Room ID in Collaboration ▸ Sequence first." };
    try {
      const payload = buildSubmittalRegisterSequencePayload(reg, { projectTitle: doc.name });
      await upsertSequenceGrid(serverUrl, tokenForSequenceServer(serverUrl), roomId, payload);
      const msg = `Synced ${reg.items.length} CSI submittal sections to Sequence (${roomId}).`;
      set((s) => ({ submittalRegisterMd: reg.summaryMd, entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, message: msg };
    } catch (err) {
      const msg = `Submittal Register sync failed: ${err instanceof Error ? err.message : String(err)}`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "error", text: msg }] }));
      return { ok: false, message: msg };
    }
  },
  scanVectorTraceCandidates: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return 0;
    const page = Math.max(0, doc.currentPage ?? 0);
    set({ vectorTraceBusy: true });
    try {
      const [{ tracePageVectorCandidates }, { useCalibrationStore }] = await Promise.all([
        import("../engine/measure/vectorAutoTrace"),
        import("./calibrationStore"),
      ]);
      const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
      const [subRes, pageSize] = await Promise.all([
        rt.renderer.getPageSubpaths
          ? rt.renderer.getPageSubpaths(page, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 })
          : Promise.resolve({ subpaths: [] }),
        rt.renderer.pageSize ? rt.renderer.pageSize(page).catch(() => null) : Promise.resolve(null),
      ]);
      const candidates = tracePageVectorCandidates(subRes.subpaths, {
        mode: get().vectorTraceMode,
        calibration: cal,
        page,
        pageSize,
      });
      set((s) => ({
        vectorTraceBusy: false,
        vectorTraceCandidates: candidates,
        entries: [
          ...s.entries,
          {
            id: id(),
            kind: "status",
            text: `Vector Auto-Trace found ${candidates.length} CAD contour${candidates.length === 1 ? "" : "s"} on page ${page + 1}.`,
          },
        ],
      }));
      return candidates.length;
    } catch (err) {
      set((s) => ({
        vectorTraceBusy: false,
        entries: [
          ...s.entries,
          { id: id(), kind: "error", text: `Vector Auto-Trace failed: ${err instanceof Error ? err.message : String(err)}` },
        ],
      }));
      return 0;
    }
  },
  vectorTraceArmed: false,
  hoveredVectorTrace: null,
  setVectorTraceArmed: (armed) =>
    set({
      vectorTraceArmed: armed,
      ...(armed ? {} : { hoveredVectorTrace: null }),
    }),
  previewVectorTraceAtPoint: async (page, point) => {
    if (!point || !get().vectorTraceArmed) {
      if (get().hoveredVectorTrace !== null) set({ hoveredVectorTrace: null });
      return;
    }
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return;
    const cacheKey = `${doc.id}:${page}`;
    let subpaths = cachedPageSubpaths?.key === cacheKey ? cachedPageSubpaths.subpaths : null;
    if (!subpaths) {
      const subRes = rt.renderer.getPageSubpaths
        ? await rt.renderer.getPageSubpaths(page, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 })
        : { subpaths: [] };
      subpaths = subRes.subpaths;
      cachedPageSubpaths = { key: cacheKey, subpaths };
    }
    const [{ traceVectorFromPoint }, { useCalibrationStore }] = await Promise.all([
      import("../engine/measure/vectorAutoTrace"),
      import("./calibrationStore"),
    ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const traced = traceVectorFromPoint(subpaths, point, {
      mode: get().vectorTraceMode,
      calibration: cal,
      page,
    });
    const prev = get().hoveredVectorTrace;
    if (!traced) {
      if (prev !== null) set({ hoveredVectorTrace: null });
      return;
    }
    if (prev && prev.page === page && prev.label === traced.label && prev.points.length === traced.points.length) {
      return;
    }
    set({
      hoveredVectorTrace: {
        page,
        points: traced.points,
        isClosed: traced.isClosed,
        recommendedKind: traced.recommendedKind,
        label: traced.label,
      },
    });
  },
  traceVectorAtPoint: async (point, opts) => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return false;
    const page = Math.max(0, doc.currentPage ?? 0);
    const [{ traceVectorFromPoint, buildAutoTraceMarkup, appendBranchToPolylength }, { useCalibrationStore }] =
      await Promise.all([
        import("../engine/measure/vectorAutoTrace"),
        import("./calibrationStore"),
      ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const cacheKey = `${doc.id}:${page}`;
    let subpaths = cachedPageSubpaths?.key === cacheKey ? cachedPageSubpaths.subpaths : null;
    if (!subpaths) {
      const subRes = rt.renderer.getPageSubpaths
        ? await rt.renderer.getPageSubpaths(page, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 })
        : { subpaths: [] };
      subpaths = subRes.subpaths;
      cachedPageSubpaths = { key: cacheKey, subpaths };
    }
    const traced = traceVectorFromPoint(subpaths, point, {
      mode: get().vectorTraceMode,
      calibration: cal,
      page,
    });
    if (!traced) return false;
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    if (opts?.appendToSelected && sc.selection.length === 1) {
      const sel = sc.markups.find((m) => m.id === sc.selection[0] && m.page === page);
      if (sel && sel.type === "polylength") {
        const merged = appendBranchToPolylength(sel, traced);
        history.execute(new ModifyMarkupsCommand(doc.id, [sel], [merged]));
        return true;
      }
    }
    const markup = buildAutoTraceMarkup(traced, {
      page,
      author: currentAuthor(),
      layerId: sc.activeLayerId,
    });
    history.execute(new AddMarkupsCommand(doc.id, [markup], "Vector Auto-Trace"));
    useSceneStore.getState().setSelection(doc.id, [markup.id]);
    return true;
  },

  mepNetworkSummaryMd: null,
  detectMepFittingsAndRisers: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { fittings: 0, risers: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const [{ analyzeMepLinearNetwork, formatMepNetworkMarkdown }, { useCalibrationStore }] = await Promise.all([
      import("../engine/measure/mepNetworkTakeoff"),
      import("./calibrationStore"),
    ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const rt = docRegistry.get(doc.id);
    let textRuns: { str: string; x: number; y: number; width?: number; height?: number }[] = [];
    if (rt?.renderer.getPageTextRuns) {
      try {
        const rawText = await rt.renderer.getPageTextRuns(page);
        if (Array.isArray(rawText)) {
          textRuns = rawText.map((t) => ({
            str: String(t.str ?? ""),
            x: Number(t.x ?? 0),
            y: Number(t.y ?? 0),
            width: Number(t.width ?? 0),
            height: Number(t.height ?? 0),
          }));
        }
      } catch {
        /* ignore text extraction failures */
      }
    }
    const result = analyzeMepLinearNetwork({
      markups: sc.markups,
      page,
      selectedIds: sc.selection.length > 0 ? sc.selection : undefined,
      textRuns,
      calibration: cal,
      author: currentAuthor(),
      layerId: sc.activeLayerId,
    });
    if (result.fittingMarkups.length > 0) {
      history.execute(new AddMarkupsCommand(doc.id, result.fittingMarkups, "MEP Fittings Auto-Takeoff"));
    }
    if (result.runUpdates.length > 0) {
      history.execute(
        new ModifyMarkupsCommand(
          doc.id,
          result.runUpdates.map((u) => u.before),
          result.runUpdates.map((u) => u.after),
        ),
      );
    }
    const md = formatMepNetworkMarkdown(result);
    set((s) => ({
      mepNetworkSummaryMd: md,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `MEP Network Takeoff: ${result.fittings.length} fitting${result.fittings.length === 1 ? "" : "s"} & ${result.countsByKind.riser} riser${result.countsByKind.riser === 1 ? "" : "s"} across ${result.analyzedRuns} run${result.analyzedRuns === 1 ? "" : "s"}.`,
        },
      ],
    }));
    return { fittings: result.fittings.length, risers: result.countsByKind.riser };
  },

  syncSovToSequence: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { ok: false, message: "Open a PDF document first." };
    const [
      { resolveAssemblies, rollupAssemblies },
      { computeBidRollup },
      { buildAiaG703Schedule },
      { summarizeFieldProgress },
      { buildSequenceSovUpsertPayload },
      { upsertSequenceGrid },
      { loadStoredSequenceTarget, defaultSequenceServerUrl, tokenForSequenceServer },
      { useCalibrationStore },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/bidRollup"),
      import("../engine/measure/bidWorkbook5d"),
      import("../engine/measure/fieldProgress"),
      import("../engine/measure/sequence5dSync"),
      import("../ipc/sequenceClient"),
      import("../ui/SendToSequenceDialog"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const bom = rollupAssemblies(sc.markups, assemblies, cal);
    const rollup = computeBidRollup(bom, sc.markups, {
      groupBy: "csi",
      overheadPct: 10,
      profitPct: 5,
      taxPct: 0,
      spaces: useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [],
    });
    const { progressByKey } = summarizeFieldProgress(sc.markups);
    const schedule = buildAiaG703Schedule(rollup, { projectTitle: doc.name, progressByKey });
    const target = loadStoredSequenceTarget();
    const serverUrl = target.serverUrl.trim() || defaultSequenceServerUrl();
    const roomId = target.roomId.trim();
    const sheetId = target.sheetId.trim() || "sov-5d";
    const payload = buildSequenceSovUpsertPayload(schedule, sc.markups, { sheetId, docName: doc.name });
    if (!roomId) {
      const msg = `Prepared ${payload.rows.length} SOV rows for Sequence (${sheetId}). Configure a Sequence Room in Send to Sequence to sync live.`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, message: msg };
    }
    try {
      const res = await upsertSequenceGrid(serverUrl, tokenForSequenceServer(serverUrl), roomId, payload);
      const msg = `Synced ${res.upserted} 5D SOV row${res.upserted === 1 ? "" : "s"} to Sequence (${res.mode}).`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, message: msg };
    } catch (err) {
      const msg = `Sequence SOV sync failed: ${err instanceof Error ? err.message : String(err)}`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "error", text: msg }] }));
      return { ok: false, message: msg };
    }
  },

  syncBidLevelingToSequence: async () => {
    let matrix = get().bidLeveling;
    if (!matrix && get().subQuotes.length > 0) {
      await get().recomputeBidLeveling();
      matrix = get().bidLeveling;
    }
    if (!matrix) return { ok: false, message: "Import subcontractor quotes first." };
    const doc = useDocumentsStore.getState().getActive();
    const [
      { buildSequenceBidLevelingUpsertPayload },
      { upsertSequenceGrid },
      { loadStoredSequenceTarget, defaultSequenceServerUrl, tokenForSequenceServer },
    ] = await Promise.all([
      import("../engine/measure/sequence5dSync"),
      import("../ipc/sequenceClient"),
      import("../ui/SendToSequenceDialog"),
    ]);
    const target = loadStoredSequenceTarget();
    const serverUrl = target.serverUrl.trim() || defaultSequenceServerUrl();
    const roomId = target.roomId.trim();
    const sheetId = target.sheetId.trim() || "bid-leveling";
    const payload = buildSequenceBidLevelingUpsertPayload(matrix, { sheetId, docName: doc?.name });
    if (!roomId) {
      const msg = `Prepared ${payload.rows.length} bid-leveling rows for Sequence. Configure a Sequence Room to sync live.`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, message: msg };
    }
    try {
      const res = await upsertSequenceGrid(serverUrl, tokenForSequenceServer(serverUrl), roomId, payload);
      const msg = `Pushed ${res.upserted} bid-leveling row${res.upserted === 1 ? "" : "s"} to Sequence (${res.mode}).`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, message: msg };
    } catch (err) {
      const msg = `Sequence Bid Leveling sync failed: ${err instanceof Error ? err.message : String(err)}`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "error", text: msg }] }));
      return { ok: false, message: msg };
    }
  },

  pullRateBookFromSequence: async () => {
    const [
      { resolveAssemblies },
      { applyUnitRatesToAssemblies },
      { extractUnitRatePackFromSequenceSnapshot },
      { readSequenceSheet },
      { loadStoredSequenceTarget, defaultSequenceServerUrl, tokenForSequenceServer },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/unitRates"),
      import("../engine/measure/sequence5dSync"),
      import("../ipc/sequenceClient"),
      import("../ui/SendToSequenceDialog"),
    ]);
    const target = loadStoredSequenceTarget();
    const serverUrl = target.serverUrl.trim() || defaultSequenceServerUrl();
    const roomId = target.roomId.trim();
    const sheetId = target.sheetId.trim() || "rate-book";
    if (!roomId) {
      const msg = "Configure a Sequence Room & Rate Book sheet in Send to Sequence first.";
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: false, updated: 0, message: msg };
    }
    try {
      const snap = await readSequenceSheet(serverUrl, tokenForSequenceServer(serverUrl), { roomId, sheetId });
      const pack = extractUnitRatePackFromSequenceSnapshot(snap);
      const current = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
      const applied = applyUnitRatesToAssemblies(current, pack);
      if (applied.matchedCount > 0) {
        useSettingsStore.getState().update((s) => ({
          ...s,
          takeoffAssemblies: applied.assemblies.map((a) => ({ ...a, components: [...a.components] })),
        }));
      }
      const msg = `Pulled ${pack.rates.length} rate${pack.rates.length === 1 ? "" : "s"} from Sequence (${applied.matchedCount} assembly component${applied.matchedCount === 1 ? "" : "s"} updated).`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, updated: applied.matchedCount, message: msg };
    } catch (err) {
      const msg = `Pull Sequence Rate Book failed: ${err instanceof Error ? err.message : String(err)}`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "error", text: msg }] }));
      return { ok: false, updated: 0, message: msg };
    }
  },

  bidInviteCsiFilter: "all",
  setBidInviteCsiFilter: (bidInviteCsiFilter) => set({ bidInviteCsiFilter }),
  exportTradeBidInviteZipBytes: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return null;
    const [
      { resolveAssemblies, rollupAssemblies },
      { computeBidRollup },
      { buildAiaG703Schedule },
      { buildTradeBidInviteZip },
      { useCalibrationStore },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/bidRollup"),
      import("../engine/measure/bidWorkbook5d"),
      import("../engine/measure/bidInvitePackage"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const bom = rollupAssemblies(sc.markups, assemblies, cal);
    const rollup = computeBidRollup(bom, sc.markups, {
      groupBy: "csi",
      overheadPct: 10,
      profitPct: 5,
      taxPct: 0,
      spaces: useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [],
    });
    const schedule = buildAiaG703Schedule(rollup, { projectTitle: doc.name });
    const csiFilter = get().bidInviteCsiFilter;
    const collab = useSettingsStore.getState().settings.collab;
    const planRoomUrl = collab?.planrooms?.[0]?.server;
    const res = await buildTradeBidInviteZip({
      pdfBytes: new Uint8Array(rt.pdfBytes),
      projectTitle: doc.name,
      csiFilter,
      schedule,
      markups: sc.markups,
      assemblies,
      calibration: cal,
      specExcerpt: get().specText || undefined,
      planRoomInviteUrl: planRoomUrl,
    });
    const safeTag = csiFilter && csiFilter !== "all" ? `csi-${csiFilter.replace(/[^0-9a-z]+/gi, "")}` : "all-trades";
    return {
      zipBytes: res.zipBytes,
      filename: `bid-invite-${safeTag}.zip`,
      sheetCount: res.sheetCount,
      lineCount: res.lineCount,
    };
  },

  exportRevisionVisualBinderPdfBytes: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const report = get().revisionImpact;
    if (!doc || !report) return null;
    const [
      { buildRevisionVisualBinderPdf },
      { buildRedlineMarkupJumpUrl },
      { pageRegionSnapshotDataUrl },
      { markupBounds },
    ] = await Promise.all([
      import("../engine/ai/revisionVisualBinder"),
      import("../engine/measure/sequence5dSync"),
      import("../engine/pages/pageSnapshot"),
      import("../engine/scene/markup"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const byId = new Map(sc.markups.map((m) => [m.id, m]));
    const snapshots = [];
    for (const item of report.impactedMarkups.slice(0, 8)) {
      let pngDataUrl: string | undefined;
      const m = byId.get(item.markupId);
      const b = m ? markupBounds(m) : null;
      if (b && typeof document !== "undefined") {
        try {
          const pad = 36;
          const snap = await pageRegionSnapshotDataUrl(
            doc.id,
            item.page,
            { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad },
            { includeMarkups: true, scale: 1.8, maxDim: 640 },
          );
          if (snap) pngDataUrl = snap;
        } catch {
          /* skip crop in headless environments */
        }
      }
      snapshots.push({
        label: item.label,
        sheetLabel: item.sheetLabel,
        page: item.page,
        markupId: item.markupId,
        kind: item.diffKinds.join(", ") || "changed",
        pngDataUrl,
        jumpUrl: buildRedlineMarkupJumpUrl({ markupId: item.markupId, page: item.page, docName: doc.name }),
      });
    }
    return await buildRevisionVisualBinderPdf({
      projectTitle: doc.name,
      docName: doc.name,
      report,
      snapshots,
    });
  },

  exportRevisionChangeOrderXlsxBytes: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const report = get().revisionImpact;
    if (!doc || !report) return null;
    const { buildRevisionChangeOrderXlsx } = await import("../engine/ai/revisionVisualBinder");
    return buildRevisionChangeOrderXlsx({ projectTitle: doc.name, report });
  },

  // ── Competitive Leapfrog v4 + Closed-Loop 5D Suite (Tracks 1–5) ───────────
  pullPayAppFromSequence: async (opts) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { ok: false, updated: 0, message: "Open a PDF document first." };
    const [
      { extractPayAppRollForwardFromSequenceSnapshot },
      { readSequenceSheet },
      { loadStoredSequenceTarget, defaultSequenceServerUrl, tokenForSequenceServer },
    ] = await Promise.all([
      import("../engine/measure/sequence5dSync"),
      import("../ipc/sequenceClient"),
      import("../ui/SendToSequenceDialog"),
    ]);
    const target = loadStoredSequenceTarget();
    const serverUrl = target.serverUrl.trim() || defaultSequenceServerUrl();
    const roomId = target.roomId.trim();
    const sheetId = target.sheetId.trim() || "sov-5d";
    if (!roomId) {
      const msg = "Configure a Sequence Room & SOV sheet in Send to Sequence first.";
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: false, updated: 0, message: msg };
    }
    try {
      const snap = await readSequenceSheet(serverUrl, tokenForSequenceServer(serverUrl), { roomId, sheetId });
      const sc = sceneOf(useSceneStore.getState(), doc.id);
      const pulled = extractPayAppRollForwardFromSequenceSnapshot(snap, sc.markups, opts);
      if (pulled.markupUpdates.length > 0) {
        history.execute(
          new ModifyMarkupsCommand(
            doc.id,
            pulled.markupUpdates.map((u) => u.before),
            pulled.markupUpdates.map((u) => u.after),
          ),
        );
      }
      const msg = `Pulled ${pulled.rows.length} Pay-App row${pulled.rows.length === 1 ? "" : "s"} from Sequence (${pulled.markupUpdates.length} markup${pulled.markupUpdates.length === 1 ? "" : "s"} rolled forward).`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, updated: pulled.markupUpdates.length, message: msg };
    } catch (err) {
      const msg = `Pull Sequence Pay-App failed: ${err instanceof Error ? err.message : String(err)}`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "error", text: msg }] }));
      return { ok: false, updated: 0, message: msg };
    }
  },

  pullAwardsFromSequence: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { ok: false, updated: 0, message: "Open a PDF document first." };
    const [
      { extractAwardedSubQuotesFromSequenceSnapshot },
      { readSequenceSheet },
      { loadStoredSequenceTarget, defaultSequenceServerUrl, tokenForSequenceServer },
    ] = await Promise.all([
      import("../engine/measure/sequence5dSync"),
      import("../ipc/sequenceClient"),
      import("../ui/SendToSequenceDialog"),
    ]);
    const target = loadStoredSequenceTarget();
    const serverUrl = target.serverUrl.trim() || defaultSequenceServerUrl();
    const roomId = target.roomId.trim();
    const sheetId = target.sheetId.trim() || "bid-leveling";
    if (!roomId) {
      const msg = "Configure a Sequence Room & Bid Leveling sheet in Send to Sequence first.";
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: false, updated: 0, message: msg };
    }
    try {
      const snap = await readSequenceSheet(serverUrl, tokenForSequenceServer(serverUrl), { roomId, sheetId });
      const sc = sceneOf(useSceneStore.getState(), doc.id);
      const pulled = extractAwardedSubQuotesFromSequenceSnapshot(snap, sc.markups);
      if (pulled.quotes.length > 0) {
        set({ subQuotes: pulled.quotes.slice(0, 5) });
        await get().recomputeBidLeveling();
      }
      if (pulled.markupUpdates.length > 0) {
        history.execute(
          new ModifyMarkupsCommand(
            doc.id,
            pulled.markupUpdates.map((u) => u.before),
            pulled.markupUpdates.map((u) => u.after),
          ),
        );
      }
      const msg = `Pulled ${pulled.awards.length} awarded CSI line${pulled.awards.length === 1 ? "" : "s"} ($${pulled.totalAwarded.toFixed(2)}) from Sequence.`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, updated: pulled.awards.length, message: msg };
    } catch (err) {
      const msg = `Pull Sequence Awards failed: ${err instanceof Error ? err.message : String(err)}`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "error", text: msg }] }));
      return { ok: false, updated: 0, message: msg };
    }
  },

  earthworkSummaryMd: null,
  runEarthworkAndSlopeTakeoff: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { earthworkZones: 0, slopedRoofs: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const [{ analyzeEarthworkAndRoofSlope, formatEarthworkAndSlopeMarkdown }, { useCalibrationStore }] =
      await Promise.all([
        import("../engine/measure/earthworkAndSlopeTakeoff"),
        import("./calibrationStore"),
      ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const rt = docRegistry.get(doc.id);
    let textRuns: { str: string; x: number; y: number; width?: number; height?: number }[] = [];
    if (rt?.renderer.getPageTextRuns) {
      try {
        const raw = await rt.renderer.getPageTextRuns(page);
        if (Array.isArray(raw)) {
          textRuns = raw.map((t) => ({
            str: String(t.str ?? ""),
            x: Number(t.x ?? 0),
            y: Number(t.y ?? 0),
            width: Number(t.width ?? 0),
            height: Number(t.height ?? 0),
          }));
        }
      } catch {
        /* ignore text extraction failures */
      }
    }
    const res = analyzeEarthworkAndRoofSlope({
      markups: sc.markups,
      page,
      selectedIds: sc.selection.length > 0 ? sc.selection : undefined,
      textRuns,
      calibration: cal,
    });
    if (res.markupUpdates.length > 0) {
      history.execute(
        new ModifyMarkupsCommand(
          doc.id,
          res.markupUpdates.map((u) => u.before),
          res.markupUpdates.map((u) => u.after),
        ),
      );
    }
    const md = formatEarthworkAndSlopeMarkdown(res);
    set((s) => ({
      earthworkSummaryMd: md,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Earthwork & Slope Takeoff: ${res.earthworkZones.length} grading zone${res.earthworkZones.length === 1 ? "" : "s"}, ${res.slopedRoofs.length} pitched roof${res.slopedRoofs.length === 1 ? "" : "s"}.`,
        },
      ],
    }));
    return { earthworkZones: res.earthworkZones.length, slopedRoofs: res.slopedRoofs.length };
  },

  scheduleTakeoffMd: null,
  runScheduleDrivenRoomTakeoff: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { roomsMatched: 0, markupsCreated: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const spaces = useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [];
    const [{ generateScheduleDrivenRoomTakeoffs, formatScheduleTakeoffMarkdown }, { useCalibrationStore }] =
      await Promise.all([
        import("../engine/measure/scheduleDrivenTakeoff"),
        import("./calibrationStore"),
      ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const rt = docRegistry.get(doc.id);
    let textRuns: { str: string; x: number; y: number; width?: number; height?: number }[] = [];
    if (rt?.renderer.getPageTextRuns) {
      try {
        const raw = await rt.renderer.getPageTextRuns(page);
        if (Array.isArray(raw)) {
          textRuns = raw.map((t) => ({
            str: String(t.str ?? ""),
            x: Number(t.x ?? 0),
            y: Number(t.y ?? 0),
            width: Number(t.width ?? 0),
            height: Number(t.height ?? 0),
          }));
        }
      } catch {
        /* ignore text extraction failures */
      }
    }
    let res = generateScheduleDrivenRoomTakeoffs({
      spaces,
      existingMarkups: sc.markups,
      textRuns,
      page,
      calibration: cal,
      author: currentAuthor(),
      layerId: sc.activeLayerId,
    });
    // Cross-sheet schedule lookup: commercial architectural sets place the Floor Plan
    // (e.g. A-121) and Room Finish / Door Schedules (e.g. A-171 / A-601) on different sheets.
    if (res.matchedRooms.length === 0 && (doc.pageCount ?? 1) > 1 && rt?.renderer.getPageTextRuns) {
      const limit = Math.min(doc.pageCount, 60);
      const priority: number[] = [];
      const fallback: number[] = [];
      for (let p = 0; p < limit; p++) {
        if (p === page) continue;
        const lbl = rt.pageLabels?.[p] ?? "";
        if (/FINISH|SCHED|INTERIOR|DOOR|A-17|A-60|I-60/i.test(lbl)) priority.push(p);
        else fallback.push(p);
      }
      const combinedRuns = [...textRuns];
      let addedSchedulePages = 0;
      for (const candPage of [...priority, ...fallback]) {
        try {
          const runs = await rt.renderer.getPageTextRuns(candPage);
          if (!Array.isArray(runs) || runs.length === 0) continue;
          const joined = runs.map((r) => r.str).join(" ");
          if (!/\b(ROOM\s*FINISH\s*SCHEDULE|FINISH\s*SCHEDULE|DOOR\s*SCHEDULE)\b/i.test(joined)) continue;
          addedSchedulePages++;
          const yShift = addedSchedulePages * 10_000;
          for (const t of runs) {
            combinedRuns.push({
              str: String(t.str ?? ""),
              x: Number(t.x ?? 0),
              y: Number(t.y ?? 0) + yShift,
              width: Number(t.width ?? 0),
              height: Number(t.height ?? 0),
            });
          }
          if (addedSchedulePages >= 3) break;
        } catch {
          /* skip unreadable sheet */
        }
      }
      if (addedSchedulePages > 0) {
        res = generateScheduleDrivenRoomTakeoffs({
          spaces,
          existingMarkups: sc.markups,
          textRuns: combinedRuns,
          page,
          calibration: cal,
          author: currentAuthor(),
          layerId: sc.activeLayerId,
        });
      }
    }
    if (res.markups.length > 0) {
      history.execute(new AddMarkupsCommand(doc.id, res.markups, "Schedule-Driven Finish Takeoff"));
    }
    const md = formatScheduleTakeoffMarkdown(res);
    set((s) => ({
      scheduleTakeoffMd: md,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Schedule-Driven Finish Takeoff: matched ${res.matchedRooms.length} room${res.matchedRooms.length === 1 ? "" : "s"}, created ${res.markups.length} markup${res.markups.length === 1 ? "" : "s"}.`,
        },
      ],
    }));
    return { roomsMatched: res.matchedRooms.length, markupsCreated: res.markups.length };
  },

  typicalMultipliers: [],
  scanTypicalMultipliers: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return 0;
    const { detectTypicalMultipliers } = await import("../engine/measure/typicalFloorMatrix");
    const spaces = useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [];
    const rt = docRegistry.get(doc.id);
    const totalPages = Math.min(doc.pageCount || 1, 24);
    const pages: { page: number; sheetLabel: string; textRuns: { str: string }[] }[] = [];
    for (let pg = 0; pg < totalPages; pg++) {
      let runs: { str: string }[] = [];
      if (rt?.renderer.getPageTextRuns) {
        try {
          const raw = await rt.renderer.getPageTextRuns(pg);
          if (Array.isArray(raw)) {
            runs = raw.slice(0, 120).map((t) => ({
              str: String(t.str ?? ""),
            }));
          }
        } catch {
          /* ignore */
        }
      }
      pages.push({ page: pg, sheetLabel: rt?.pageLabels?.[pg] ?? `Sheet ${pg + 1}`, textRuns: runs });
    }
    const found = detectTypicalMultipliers({ pages, spaces });
    set({ typicalMultipliers: found });
    return found.length;
  },
  setTypicalMultiplierValue: (entryId, multiplier) => {
    const clean = Number.isFinite(multiplier) && multiplier >= 1 ? Math.min(500, Math.round(multiplier * 100) / 100) : 1;
    set((s) => ({
      typicalMultipliers: s.typicalMultipliers.map((e) => (e.id === entryId ? { ...e, multiplier: clean } : e)),
    }));
  },
  applyTypicalMultipliers: () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return 0;
    const entries = get().typicalMultipliers;
    if (entries.length === 0) return 0;
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const spaces = useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [];
    let touched = 0;
    void import("../engine/measure/typicalFloorMatrix").then(({ applyTypicalMultipliersToMarkups }) => {
      const res = applyTypicalMultipliersToMarkups(sc.markups, spaces, entries);
      touched = res.touchedCount;
      if (res.after.length > 0) {
        history.execute(new ModifyMarkupsCommand(doc.id, res.before, res.after));
      }
      set((s) => ({
        entries: [
          ...s.entries,
          {
            id: id(),
            kind: "status",
            text: `Applied Typical-Floor / Unit multipliers to ${res.touchedCount} takeoff markup${res.touchedCount === 1 ? "" : "s"}.`,
          },
        ],
      }));
    });
    return touched;
  },
  clearTypicalMultipliers: () => set({ typicalMultipliers: [] }),

  exportTradeTakeoffPlanPdfBytes: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return null;
    const [{ buildTradeTakeoffPlanPdf }, { resolveAssemblies }, { useCalibrationStore }] = await Promise.all([
      import("../engine/measure/tradeTakeoffPlanPdf"),
      import("../engine/measure/assemblies"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const res = await buildTradeTakeoffPlanPdf({
      pdfBytes: new Uint8Array(rt.pdfBytes),
      projectTitle: doc.name,
      docName: doc.name,
      markups: sc.markups,
      assemblies,
      calibration: cal,
      onlyTakenOffSheets: true,
    });
    return {
      pdfBytes: res.pdfBytes,
      filename: `${doc.name.replace(/\.pdf$/i, "")}-takeoff-plan.pdf`,
      stampedSheetCount: res.stampedSheetCount,
      legendRowCount: res.legendRowCount,
    };
  },

  // ── Competitive Leapfrog v5: 6D Carbon, Structural, Set Master & Turnover ──
  carbon6dMd: null,
  lowCarbonAlternate: false,
  setLowCarbonAlternate: (lowCarbonAlternate) => set({ lowCarbonAlternate }),
  runCarbon6dRollup: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { totalTCo2e: 0, savedPct: 0 };
    const [
      { resolveAssemblies, rollupAssemblies },
      { computeEmbodiedCarbon6dReport, formatEmbodiedCarbon6dMarkdown },
      { useCalibrationStore },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/embodiedCarbon6d"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const bom = rollupAssemblies(sc.markups, assemblies, cal);
    const report = computeEmbodiedCarbon6dReport({
      projectTitle: doc.name,
      bom,
      markups: sc.markups,
      lowCarbonAlternate: get().lowCarbonAlternate,
    });
    const md = formatEmbodiedCarbon6dMarkdown(report);
    set((s) => ({
      carbon6dMd: md,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `6D Embodied Carbon: ${report.totalTCo2e.toFixed(2)} tCO2e across ${report.elements.length} UNIFORMAT II element${report.elements.length === 1 ? "" : "s"} (${report.savedPct.toFixed(1)}% low-carbon reduction potential).`,
        },
      ],
    }));
    return { totalTCo2e: report.totalTCo2e, savedPct: report.savedPct };
  },
  exportCarbon6dXlsxBytes: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return null;
    const [
      { resolveAssemblies, rollupAssemblies },
      { computeEmbodiedCarbon6dReport, buildEmbodiedCarbon6dXlsx },
      { useCalibrationStore },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/embodiedCarbon6d"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const bom = rollupAssemblies(sc.markups, assemblies, cal);
    const report = computeEmbodiedCarbon6dReport({
      projectTitle: doc.name,
      bom,
      markups: sc.markups,
      lowCarbonAlternate: get().lowCarbonAlternate,
    });
    return buildEmbodiedCarbon6dXlsx(report);
  },
  syncCarbon6dToSequence: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { ok: false, message: "Open a PDF document first." };
    const [
      { resolveAssemblies, rollupAssemblies },
      { computeEmbodiedCarbon6dReport, buildSequenceEnergyAuditUpsertPayload },
      { upsertSequenceGrid },
      { loadStoredSequenceTarget, defaultSequenceServerUrl, tokenForSequenceServer },
      { useCalibrationStore },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/embodiedCarbon6d"),
      import("../ipc/sequenceClient"),
      import("../ui/SendToSequenceDialog"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const bom = rollupAssemblies(sc.markups, assemblies, cal);
    const report = computeEmbodiedCarbon6dReport({
      projectTitle: doc.name,
      bom,
      markups: sc.markups,
      lowCarbonAlternate: get().lowCarbonAlternate,
    });
    const target = loadStoredSequenceTarget();
    const serverUrl = target.serverUrl.trim() || defaultSequenceServerUrl();
    const roomId = target.roomId.trim();
    const sheetId = target.sheetId.trim() || "energy-audit-6d";
    const payload = buildSequenceEnergyAuditUpsertPayload(report, sheetId);
    if (!roomId) {
      const msg = `Prepared ${payload.rows.length} UNIFORMAT II 6D Carbon rows for Sequence. Configure a Sequence Room to sync live.`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, message: msg };
    }
    try {
      const res = await upsertSequenceGrid(serverUrl, tokenForSequenceServer(serverUrl), roomId, payload);
      const msg = `Synced ${res.upserted} UNIFORMAT II 6D Carbon row${res.upserted === 1 ? "" : "s"} to Sequence (${res.mode}).`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, message: msg };
    } catch (err) {
      const msg = `Sequence 6D Carbon sync failed: ${err instanceof Error ? err.message : String(err)}`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "error", text: msg }] }));
      return { ok: false, message: msg };
    }
  },

  structuralSummaryMd: null,
  runStructuralTakeoff: async () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { elements: 0, concreteCy: 0, rebarTons: 0, steelTons: 0 };
    const page = Math.max(0, doc.currentPage ?? 0);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const [{ analyzeStructuralConcreteAndSteel, formatStructuralTakeoffMarkdown }, { useCalibrationStore }] =
      await Promise.all([
        import("../engine/measure/structuralConcreteTakeoff"),
        import("./calibrationStore"),
      ]);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const rt = docRegistry.get(doc.id);
    let textRuns: { str: string; x: number; y: number; width?: number; height?: number }[] = [];
    if (rt?.renderer.getPageTextRuns) {
      try {
        const raw = await rt.renderer.getPageTextRuns(page);
        if (Array.isArray(raw)) {
          textRuns = raw.map((t) => ({
            str: String(t.str ?? ""),
            x: Number(t.x ?? 0),
            y: Number(t.y ?? 0),
            width: Number(t.width ?? 0),
            height: Number(t.height ?? 0),
          }));
        }
      } catch {
        /* ignore */
      }
    }
    const res = analyzeStructuralConcreteAndSteel({
      markups: sc.markups,
      page,
      selectedIds: sc.selection.length > 0 ? sc.selection : undefined,
      textRuns,
      calibration: cal,
    });
    if (res.markupUpdates.length > 0) {
      history.execute(
        new ModifyMarkupsCommand(
          doc.id,
          res.markupUpdates.map((u) => u.before),
          res.markupUpdates.map((u) => u.after),
        ),
      );
    }
    const md = formatStructuralTakeoffMarkdown(res);
    set((s) => ({
      structuralSummaryMd: md,
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Structural Takeoff: ${res.totalConcreteCy.toFixed(1)} CY conc, ${res.totalFormworkSfca.toFixed(0)} SFCA, ${res.totalRebarTons.toFixed(2)} T rebar, ${res.totalSteelTons.toFixed(2)} T steel.`,
        },
      ],
    }));
    return {
      elements: res.rows.length,
      concreteCy: res.totalConcreteCy,
      rebarTons: res.totalRebarTons,
      steelTons: res.totalSteelTons,
    };
  },

  exportSetMaster5dXlsxBytes: async () => {
    const docs = useDocumentsStore.getState().documents;
    if (docs.length === 0) return null;
    const [
      { resolveAssemblies },
      { buildSetMaster5dRollup, buildSetMaster5dXlsx },
      { useCalibrationStore },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/sets/setMaster5dWorkbook"),
      import("./calibrationStore"),
    ]);
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const calByDoc = useCalibrationStore.getState().byDoc;
    const spacesByDoc = useSpacesStore.getState().byDoc;
    const sceneState = useSceneStore.getState();

    const master = buildSetMaster5dRollup({
      setName: docs.length > 1 ? `Set Master (${docs.length} PDFs)` : docs[0]!.name,
      docs: docs.map((d) => ({
        docId: d.id,
        docName: d.name,
        markups: sceneOf(sceneState, d.id).markups,
        calibration: calByDoc[d.id] ?? null,
        spaces: spacesByDoc[d.id]?.spaces ?? [],
      })),
      assemblies,
      lowCarbonAlternate: get().lowCarbonAlternate,
    });
    return {
      bytes: buildSetMaster5dXlsx(master),
      filename: "set-master-5d-6d-workbook.xlsx",
      docCount: master.docCount,
    };
  },

  exportPreconTurnoverZipBytes: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const rt = doc ? docRegistry.get(doc.id) : undefined;
    if (!doc || !rt) return null;
    const [{ resolveAssemblies }, { buildPreconTurnoverZip }, { useCalibrationStore }] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/preconTurnoverPackage"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const spaces = useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [];
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const res = await buildPreconTurnoverZip({
      pdfBytes: new Uint8Array(rt.pdfBytes),
      projectTitle: doc.name,
      docName: doc.name,
      markups: sc.markups,
      spaces,
      assemblies,
      calibration: cal,
      subQuotes: get().subQuotes,
      qaMarkdown: get().preBidQaMd,
      lowCarbonAlternate: get().lowCarbonAlternate,
    });
    return {
      zipBytes: res.zipBytes,
      filename: `${doc.name.replace(/\.pdf$/i, "")}-precon-turnover.zip`,
      fileCount: res.fileCount,
    };
  },
  takeoffStageFilter: "all",
  collapsedTakeoffCards: {},
  setTakeoffStageFilter: (takeoffStageFilter) => set({ takeoffStageFilter }),
  toggleTakeoffCardCollapsed: (cardId) =>
    set((s) => ({
      collapsedTakeoffCards: {
        ...s.collapsedTakeoffCards,
        [cardId]: !s.collapsedTakeoffCards[cardId],
      },
    })),
  applyVectorTraceCandidate: (traceId, kindOverride) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return false;
    const found = get().vectorTraceCandidates.find((c) => c.id === traceId);
    if (!found) return false;
    const page = Math.max(0, doc.currentPage ?? 0);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    void import("../engine/measure/vectorAutoTrace").then(({ buildAutoTraceMarkup }) => {
      const markup = buildAutoTraceMarkup(found, {
        page,
        author: currentAuthor(),
        layerId: sc.activeLayerId,
        ...(kindOverride ? { kindOverride } : {}),
      });
      history.execute(new AddMarkupsCommand(doc.id, [markup], "Apply Vector Auto-Trace"));
      useSceneStore.getState().setSelection(doc.id, [markup.id]);
    });
    return true;
  },
  clearVectorTraceCandidates: () => set({ vectorTraceCandidates: [] }),

  subQuotes: [],
  bidLeveling: null,
  bidLevelingMd: null,
  importSubQuoteCsv: async (bidderName, csvText) => {
    const { parseSubcontractorQuoteCsv } = await import("../engine/measure/bidLeveling");
    const quote = parseSubcontractorQuoteCsv(bidderName, csvText);
    if (quote.lines.length === 0) return false;
    set((s) => ({
      subQuotes: [...s.subQuotes.filter((q) => q.bidderName.toLowerCase() !== quote.bidderName.toLowerCase()), quote].slice(0, 5),
    }));
    await get().recomputeBidLeveling();
    return true;
  },
  removeSubQuote: async (bidderId) => {
    set((s) => ({ subQuotes: s.subQuotes.filter((q) => q.id !== bidderId) }));
    if (get().subQuotes.length === 0) {
      set({ bidLeveling: null, bidLevelingMd: null });
    } else {
      await get().recomputeBidLeveling();
    }
  },
  clearSubQuotes: () => set({ subQuotes: [], bidLeveling: null, bidLevelingMd: null }),
  recomputeBidLeveling: async () => {
    const doc = useDocumentsStore.getState().getActive();
    const quotes = get().subQuotes;
    if (!doc || quotes.length === 0) {
      set({ bidLeveling: null, bidLevelingMd: null });
      return 0;
    }
    const [
      { resolveAssemblies, rollupAssemblies },
      { computeBidRollup },
      { buildAiaG703Schedule },
      { buildBidLevelingMatrix, formatBidLevelingMarkdown },
      { useCalibrationStore },
    ] = await Promise.all([
      import("../engine/measure/assemblies"),
      import("../engine/measure/bidRollup"),
      import("../engine/measure/bidWorkbook5d"),
      import("../engine/measure/bidLeveling"),
      import("./calibrationStore"),
    ]);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const cal = useCalibrationStore.getState().byDoc[doc.id] ?? null;
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    const bom = rollupAssemblies(sc.markups, assemblies, cal);
    const rollup = computeBidRollup(bom, sc.markups, {
      groupBy: "csi",
      overheadPct: 10,
      profitPct: 5,
      taxPct: 0,
      spaces: useSpacesStore.getState().byDoc[doc.id]?.spaces ?? [],
    });
    const baseline = buildAiaG703Schedule(rollup, { projectTitle: doc.name });
    const matrix = buildBidLevelingMatrix(baseline, quotes);
    const md = formatBidLevelingMarkdown(matrix);
    set({ bidLeveling: matrix, bidLevelingMd: md });
    return matrix.rows.length;
  },
  exportBidLevelingXlsxBytes: async () => {
    let matrix = get().bidLeveling;
    if (!matrix && get().subQuotes.length > 0) {
      await get().recomputeBidLeveling();
      matrix = get().bidLeveling;
    }
    if (!matrix) return null;
    const { buildBidLevelingXlsx } = await import("../engine/measure/bidLeveling");
    return buildBidLevelingXlsx(matrix);
  },

  fieldProgressPct: 50,
  fieldStoredMaterials: 0,
  fieldCsiDivision: "09",
  setFieldProgressInput: (patch) =>
    set((s) => ({
      fieldProgressPct: patch.pct !== undefined ? Math.max(0, Math.min(100, patch.pct)) : s.fieldProgressPct,
      fieldStoredMaterials: patch.stored !== undefined ? Math.max(0, patch.stored) : s.fieldStoredMaterials,
      fieldCsiDivision: patch.csi !== undefined ? patch.csi : s.fieldCsiDivision,
    })),
  applyFieldProgressToSelection: () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return 0;
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const selSet = new Set(sc.selection);
    const targets = sc.markups.filter((m) => selSet.has(m.id));
    if (targets.length === 0) return 0;
    const { fieldProgressPct, fieldStoredMaterials, fieldCsiDivision } = get();
    const afters = targets.map((m) => ({
      ...m,
      status: fieldProgressPct >= 100 ? "Completed" : "In Progress",
      custom: {
        ...(m.custom ?? {}),
        percentComplete: String(fieldProgressPct),
        storedMaterials: String(fieldStoredMaterials),
        ...(fieldCsiDivision.trim() ? { csiDivision: fieldCsiDivision.trim() } : {}),
      },
    }));
    history.execute(new ModifyMarkupsCommand(doc.id, targets, afters));
    set((s) => ({
      entries: [
        ...s.entries,
        {
          id: id(),
          kind: "status",
          text: `Updated ${targets.length} markup${targets.length === 1 ? "" : "s"} to ${fieldProgressPct}% complete (Stored: $${fieldStoredMaterials.toFixed(2)}).`,
        },
      ],
    }));
    return targets.length;
  },
  placeFieldProgressPin: (opts) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return false;
    const page = Math.max(0, doc.currentPage ?? 0);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const { fieldProgressPct, fieldStoredMaterials, fieldCsiDivision } = get();
    void import("../engine/measure/fieldProgress").then(({ buildFieldProgressPhotoPin }) => {
      const pin = buildFieldProgressPhotoPin({
        page,
        x: opts?.x ?? 140,
        y: opts?.y ?? 240,
        author: currentAuthor(),
        layerId: sc.activeLayerId,
        percentComplete: fieldProgressPct,
        storedMaterials: fieldStoredMaterials,
        csiDivision: fieldCsiDivision,
        note: opts?.note,
      });
      history.execute(new AddMarkupsCommand(doc.id, [pin], "Place Field Progress Photo Pin"));
      useSceneStore.getState().setSelection(doc.id, [pin.id]);
    });
    return true;
  },

  stampSubmittalCoverSheet: async (dispositionOverride) => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) return { ok: false, label: "Open a submittal PDF first." };
    const { specFindings, specLabel, submittalLabel } = get();
    const { recommendSubmittalDisposition, buildSubmittalCoverStampMarkups } = await import(
      "../engine/ai/submittalStamp"
    );
    const disposition = dispositionOverride ?? recommendSubmittalDisposition(specFindings);
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const stampMarkups = buildSubmittalCoverStampMarkups({
      disposition,
      findings: specFindings,
      specLabel,
      submittalLabel,
      author: currentAuthor(),
      layerId: sc.activeLayerId,
      page: 0,
    });
    history.execute(new AddMarkupsCommand(doc.id, stampMarkups, `Submittal Stamp (${disposition})`));
    useDocumentsStore.getState().setCurrentPage(doc.id, 0);
    useSceneStore.getState().setSelection(doc.id, stampMarkups.map((m) => m.id));
    const label = disposition.replace(/-/g, " ").toUpperCase();
    set((s) => ({
      entries: [
        ...s.entries,
        { id: id(), kind: "status", text: `Stamped submittal cover sheet (page 1) as ${label}.` },
      ],
    }));
    return { ok: true, label };
  },
  promoteSubmittalToRecord: async (dispositionOverride) => {
    const { specFindings, specLabel, submittalLabel } = get();
    const { recommendSubmittalDisposition, buildSubmittalRecordPayload } = await import(
      "../engine/ai/submittalStamp"
    );
    const disposition = dispositionOverride ?? recommendSubmittalDisposition(specFindings);
    const payload = buildSubmittalRecordPayload({
      disposition,
      findings: specFindings,
      specLabel,
      submittalLabel,
      author: currentAuthor(),
    });
    const collab = useSettingsStore.getState().settings.collab;
    const serverUrl = collab?.pairedServers?.[0] ?? collab?.rooms?.[0]?.url ?? "";
    if (!serverUrl) {
      const msg = `Prepared Record submittal package (${payload.dispositionLabel}, ${payload.items.length} items). Pair an Amalgative Server to push live.`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, message: msg, payload };
    }
    try {
      const url = `${serverUrl.replace(/\/+$/, "")}/record/workspaces/default/submittals`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const msg = res.ok
        ? `Pushed ${payload.dispositionLabel} submittal review (${payload.items.length} items) to Amalgative Record.`
        : `Record server returned HTTP ${res.status}; review payload prepared locally.`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: res.ok, message: msg, payload };
    } catch {
      const msg = `Prepared Record submittal review (${payload.dispositionLabel}, ${payload.items.length} items) offline.`;
      set((s) => ({ entries: [...s.entries, { id: id(), kind: "status", text: msg }] }));
      return { ok: true, message: msg, payload };
    }
  },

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
        const added = entriesFromAsk(res.result);
        append(...added);
        const firstText = added.find((e) => e.kind === "text");
        if (firstText && "text" in firstText && firstText.text.trim()) {
          const preview = firstText.text.replace(/\s+/g, " ").trim().slice(0, 140);
          void import("./notificationsStore").then(({ useNotificationsStore }) => {
            useNotificationsStore.getState().pushNotification({
              severity: "info",
              source: "ai",
              message: `AI Assistant: ${preview}${firstText.text.length > 140 ? "…" : ""}`,
              actionId: "openAi",
              actionLabel: "Open AI",
              replyChannel: { kind: "ai", placeholder: "Reply to AI Assistant…" },
            });
          });
        }
      } else {
        const added = entriesFromTurn(res.result);
        append(...added);
        const firstText = added.find((e) => e.kind === "text");
        if (firstText && "text" in firstText && firstText.text.trim()) {
          const preview = firstText.text.replace(/\s+/g, " ").trim().slice(0, 140);
          void import("./notificationsStore").then(({ useNotificationsStore }) => {
            useNotificationsStore.getState().pushNotification({
              severity: "info",
              source: "ai",
              message: `AI Assistant: ${preview}${firstText.text.length > 140 ? "…" : ""}`,
              actionId: "openAi",
              actionLabel: "Open AI",
              replyChannel: { kind: "ai", placeholder: "Reply to AI Assistant…" },
            });
          });
        }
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
      case "status":
        lines.push(`- *${e.text}*`, "");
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
