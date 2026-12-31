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
import { pickSaveAnyFile, saveTextViaPicker, writeFileBytes } from "../../ipc/commands";
import { bus } from "../../ipc/bus";
import { useDocumentsStore } from "../../state/documentsStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useSecretsStore } from "../../state/secretsStore";
import { AiMarkdown } from "../ai/AiMarkdown";
import type { AiCitation } from "../../engine/ai/aiCitations";
import { estimatePromptTokens } from "../../engine/ai/contextMeter";
import type { BidGroupBy } from "../../engine/ai/bidQueryHelper";
import { hasMarkdownTable, markdownToCsv } from "../../engine/ai/markdownTableCsv";
import { sendPlanroomChat, usePlanroomStore } from "../planroomSession";
import { resolvePageLabel, usePageModelStore } from "../../state/pageModelStore";
import { useSceneStore } from "../../state/sceneStore";
import { useQuantityAuditStore } from "../../state/quantityAuditStore";
import { resolveAssemblies } from "../../engine/measure/assemblies";
import { filterLegendHitsWithVisionDecisions } from "../../engine/ai/legendAutoCountLoop";
import { docRegistry } from "../../engine/documents/registry";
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
 * (`spec_hard.md` §H1.4 — Auto-Drafter / Markup Auditor / Doc Explainer /
 * Takeoff Assistant).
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
 * `tokens.css` is shared byte-for-byte with `amalgative_draft`, so a new rule
 * would be a second commit in a second repo; this reuses what is there.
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

const CARD_STYLE = {
  padding: 8,
  borderRadius: 5,
  border: "1px solid var(--border)",
  background: "var(--bg-elev)",
  minWidth: 0,
} as const;

const EMPTY_IDS: string[] = [];
const EMPTY_SNAPS: never[] = [];

export function AiPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  useDockOrientation(api, wrapRef);
  const shell = useShell();

  const entries = useAiPanelStore((s) => s.entries);
  const activeTab = useAiPanelStore((s) => s.activeTab);
  const setActiveTab = useAiPanelStore((s) => s.setActiveTab);
  const lastReconcileMd = useAiPanelStore((s) => s.lastReconcileMd);
  const lastBidMd = useAiPanelStore((s) => s.lastBidMd);
  const lastBidRows = useAiPanelStore((s) => s.lastBidRows);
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
  const startRegionCapture = useAiPanelStore((s) => s.startRegionCapture);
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
  const scaleSanity = useAiPanelStore((s) => s.scaleSanity);
  const runScaleSanityCheck = useAiPanelStore((s) => s.runScaleSanityCheck);
  const applyDetectedScale = useAiPanelStore((s) => s.applyDetectedScale);
  const scaleAudit = useAiPanelStore((s) => s.scaleAudit);
  const scaleAuditBusy = useAiPanelStore((s) => s.scaleAuditBusy);
  const clearScaleAudit = useAiPanelStore((s) => s.clearScaleAudit);
  const runSetScaleAudit = useAiPanelStore((s) => s.runSetScaleAudit);
  const applyScaleAuditRows = useAiPanelStore((s) => s.applyScaleAuditRows);
  const assemblyProposals = useAiPanelStore((s) => s.assemblyProposals);
  const clearAssemblyProposals = useAiPanelStore((s) => s.clearAssemblyProposals);
  const runAssemblyExtract = useAiPanelStore((s) => s.runAssemblyExtract);
  const saveAssemblyProposalsToLibrary = useAiPanelStore((s) => s.saveAssemblyProposalsToLibrary);
  const autoAssignAssembliesToMarkups = useAiPanelStore((s) => s.autoAssignAssembliesToMarkups);
  const preBidQa = useAiPanelStore((s) => s.preBidQa);
  const preBidQaMd = useAiPanelStore((s) => s.preBidQaMd);
  const clearPreBidQa = useAiPanelStore((s) => s.clearPreBidQa);
  const runPreBidQa = useAiPanelStore((s) => s.runPreBidQa);
  const revisionImpact = useAiPanelStore((s) => s.revisionImpact);
  const revisionImpactMd = useAiPanelStore((s) => s.revisionImpactMd);
  const clearRevisionImpact = useAiPanelStore((s) => s.clearRevisionImpact);
  const captureRevisionBaseline = useAiPanelStore((s) => s.captureRevisionBaseline);
  const runRevisionImpactAudit = useAiPanelStore((s) => s.runRevisionImpactAudit);
  const selectImpactedRevisionMarkups = useAiPanelStore((s) => s.selectImpactedRevisionMarkups);
  const draftChangeOrderInChat = useAiPanelStore((s) => s.draftChangeOrderInChat);
  const legendCountQueue = useAiPanelStore((s) => s.legendCountQueue);
  const pendingLegendSampleKey = useAiPanelStore((s) => s.pendingLegendSampleKey);
  const legendCountBusy = useAiPanelStore((s) => s.legendCountBusy);
  const legendCountHits = useAiPanelStore((s) => s.legendCountHits);
  const legendVisionDecisions = useAiPanelStore((s) => s.legendVisionDecisions);
  const clearLegendCountQueue = useAiPanelStore((s) => s.clearLegendCountQueue);
  const startLegendSymbolSample = useAiPanelStore((s) => s.startLegendSymbolSample);
  const runLegendBatchAutoCount = useAiPanelStore((s) => s.runLegendBatchAutoCount);
  const verifyLegendAutoCountWithVision = useAiPanelStore((s) => s.verifyLegendAutoCountWithVision);
  const placeLegendAutoCountHits = useAiPanelStore((s) => s.placeLegendAutoCountHits);
  const selectTakeoffGroup = useAiPanelStore((s) => s.selectTakeoffGroup);
  const bulkTagMarkups = useAiPanelStore((s) => s.bulkTagMarkups);
  const runScheduleTakeoffReconcile = useAiPanelStore((s) => s.runScheduleTakeoffReconcile);
  const runBidQueryOffline = useAiPanelStore((s) => s.runBidQueryOffline);
  const batchPromptBusy = useAiPanelStore((s) => s.batchPromptBusy);
  const batchPromptProgress = useAiPanelStore((s) => s.batchPromptProgress);
  const runBatchPromptAcrossSheets = useAiPanelStore((s) => s.runBatchPromptAcrossSheets);
  const cancelBatchPrompt = useAiPanelStore((s) => s.cancelBatchPrompt);
  const runLegendToolExtract = useAiPanelStore((s) => s.runLegendToolExtract);
  const legendProposals = useAiPanelStore((s) => s.legendProposals);
  const clearScaleSanity = useAiPanelStore((s) => s.clearScaleSanity);
  const clearLegendProposals = useAiPanelStore((s) => s.clearLegendProposals);
  const applyLegendProposalsToMyTools = useAiPanelStore((s) => s.applyLegendProposalsToMyTools);
  const autoRoomProposals = useAiPanelStore((s) => s.autoRoomProposals);
  const autoRoomBusy = useAiPanelStore((s) => s.autoRoomBusy);
  const autoRoomGapClose = useAiPanelStore((s) => s.autoRoomGapClose);
  const setAutoRoomGapClose = useAiPanelStore((s) => s.setAutoRoomGapClose);
  const selectAutoRoomProposalsMode = useAiPanelStore((s) => s.selectAutoRoomProposalsMode);
  const setHoveredAutoRoomId = useAiPanelStore((s) => s.setHoveredAutoRoomId);
  const scanAutoRooms = useAiPanelStore((s) => s.scanAutoRooms);
  const toggleAutoRoomProposal = useAiPanelStore((s) => s.toggleAutoRoomProposal);
  const mergeCheckedAutoRooms = useAiPanelStore((s) => s.mergeCheckedAutoRooms);
  const clearAutoRoomProposals = useAiPanelStore((s) => s.clearAutoRoomProposals);
  const applyAutoRooms = useAiPanelStore((s) => s.applyAutoRooms);
  const autoCropLegendIcons = useAiPanelStore((s) => s.autoCropLegendIcons);
  const addendumBusy = useAiPanelStore((s) => s.addendumBusy);
  const lastAddendumCsv = useAiPanelStore((s) => s.lastAddendumCsv);
  const ingestAddendumPdf = useAiPanelStore((s) => s.ingestAddendumPdf);
  const broadcastAddendumToPlanroomAction = useAiPanelStore((s) => s.broadcastAddendumToPlanroomAction);
  const broadcastAddendumToRecordAction = useAiPanelStore((s) => s.broadcastAddendumToRecordAction);
  const broadcastAddendumToSequenceAction = useAiPanelStore((s) => s.broadcastAddendumToSequenceAction);
  const bimReconcile = useAiPanelStore((s) => s.bimReconcile);
  const bimReconcileMd = useAiPanelStore((s) => s.bimReconcileMd);
  const runBimReconcile = useAiPanelStore((s) => s.runBimReconcile);
  const clearBimReconcile = useAiPanelStore((s) => s.clearBimReconcile);
  const isolateBimReconcileRow = useAiPanelStore((s) => s.isolateBimReconcileRow);
  const exportBimReconcileCsvText = useAiPanelStore((s) => s.exportBimReconcileCsvText);
  const exportAiaSovCsvText = useAiPanelStore((s) => s.exportAiaSovCsvText);
  const exportAiaSovXlsxBytes = useAiPanelStore((s) => s.exportAiaSovXlsxBytes);
  const generateScopeProposalInChat = useAiPanelStore((s) => s.generateScopeProposalInChat);
  const drawingGraph = useAiPanelStore((s) => s.drawingGraph);
  const drawingGraphMd = useAiPanelStore((s) => s.drawingGraphMd);
  const runDrawingGraphQa = useAiPanelStore((s) => s.runDrawingGraphQa);
  const clearDrawingGraphQa = useAiPanelStore((s) => s.clearDrawingGraphQa);
  const vectorTraceMode = useAiPanelStore((s) => s.vectorTraceMode);
  const vectorTraceCandidates = useAiPanelStore((s) => s.vectorTraceCandidates);
  const vectorTraceBusy = useAiPanelStore((s) => s.vectorTraceBusy);
  const calloutVectorFilter = useAiPanelStore((s) => s.calloutVectorFilter);
  const setCalloutVectorFilter = useAiPanelStore((s) => s.setCalloutVectorFilter);
  const calloutVectorSummaryMd = useAiPanelStore((s) => s.calloutVectorSummaryMd);
  const autoTraceFromCallouts = useAiPanelStore((s) => s.autoTraceFromCallouts);
  const scheduleAutoCountMd = useAiPanelStore((s) => s.scheduleAutoCountMd);
  const runScheduleEquipmentAutoCount = useAiPanelStore((s) => s.runScheduleEquipmentAutoCount);
  const alternatesRoomPivotMd = useAiPanelStore((s) => s.alternatesRoomPivotMd);
  const runAlternatesAndRoomPivot = useAiPanelStore((s) => s.runAlternatesAndRoomPivot);
  const submittalRegisterMd = useAiPanelStore((s) => s.submittalRegisterMd);
  const runExtractSubmittalRegister = useAiPanelStore((s) => s.runExtractSubmittalRegister);
  const syncSubmittalRegisterToSequence = useAiPanelStore((s) => s.syncSubmittalRegisterToSequence);
  const guidedAutoTakeoffBusy = useAiPanelStore((s) => s.guidedAutoTakeoffBusy);
  const lastAutoTakeoffSummary = useAiPanelStore((s) => s.lastAutoTakeoffSummary);
  const lastAutoTakeoffMarkupIds = useAiPanelStore((s) => s.lastAutoTakeoffMarkupIds);
  const runGuidedSheetAutoTakeoff = useAiPanelStore((s) => s.runGuidedSheetAutoTakeoff);
  const undoLastAutoTakeoff = useAiPanelStore((s) => s.undoLastAutoTakeoff);
  const batchTakeoffRunning = useAiPanelStore((s) => s.batchTakeoffRunning);
  const batchTakeoffProgress = useAiPanelStore((s) => s.batchTakeoffProgress);
  const batchTakeoffDisciplines = useAiPanelStore((s) => s.batchTakeoffDisciplines);
  const batchTakeoffResults = useAiPanelStore((s) => s.batchTakeoffResults);
  const toggleBatchTakeoffDiscipline = useAiPanelStore((s) => s.toggleBatchTakeoffDiscipline);
  const cancelBatchAutoTakeoff = useAiPanelStore((s) => s.cancelBatchAutoTakeoff);
  const runBatchSetAutoTakeoff = useAiPanelStore((s) => s.runBatchSetAutoTakeoff);
  const selectBatchSheetMarkups = useAiPanelStore((s) => s.selectBatchSheetMarkups);
  const undoBatchSheetTakeoff = useAiPanelStore((s) => s.undoBatchSheetTakeoff);
  const runInteriorWallPartitionTakeoff = useAiPanelStore((s) => s.runInteriorWallPartitionTakeoff);
  const slipSheetBusy = useAiPanelStore((s) => s.slipSheetBusy);
  const slipSheetOverlayEnabled = useAiPanelStore((s) => s.slipSheetOverlayEnabled);
  const toggleSlipSheetOverlay = useAiPanelStore((s) => s.toggleSlipSheetOverlay);
  const slipSheetMatches = useAiPanelStore((s) => s.slipSheetMatches);
  const slipSheetResnapItems = useAiPanelStore((s) => s.slipSheetResnapItems);
  const runSlipSheetMatchAndResnapPreview = useAiPanelStore((s) => s.runSlipSheetMatchAndResnapPreview);
  const applySlipSheetResnap = useAiPanelStore((s) => s.applySlipSheetResnap);
  const exteriorElevationSummaryMd = useAiPanelStore((s) => s.exteriorElevationSummaryMd);
  const electricalSummaryMd = useAiPanelStore((s) => s.electricalSummaryMd);
  const plumbingSlopeSummaryMd = useAiPanelStore((s) => s.plumbingSlopeSummaryMd);
  const runExteriorElevationTakeoff = useAiPanelStore((s) => s.runExteriorElevationTakeoff);
  const runElectricalTakeoff = useAiPanelStore((s) => s.runElectricalTakeoff);
  const runPlumbingSlopeTakeoff = useAiPanelStore((s) => s.runPlumbingSlopeTakeoff);
  const openEstimatingBench = useAiPanelStore((s) => s.openEstimatingBench);
  const clearTradeResult = useAiPanelStore((s) => s.clearTradeResult);
  const tradeResultsRef = useRef<HTMLDivElement | null>(null);
  const vectorTraceArmed = useAiPanelStore((s) => s.vectorTraceArmed);
  const setVectorTraceMode = useAiPanelStore((s) => s.setVectorTraceMode);
  const setVectorTraceArmed = useAiPanelStore((s) => s.setVectorTraceArmed);
  const scanVectorTraceCandidates = useAiPanelStore((s) => s.scanVectorTraceCandidates);
  const applyVectorTraceCandidate = useAiPanelStore((s) => s.applyVectorTraceCandidate);
  const clearVectorTraceCandidates = useAiPanelStore((s) => s.clearVectorTraceCandidates);
  const mepNetworkSummaryMd = useAiPanelStore((s) => s.mepNetworkSummaryMd);
  const detectMepFittingsAndRisers = useAiPanelStore((s) => s.detectMepFittingsAndRisers);
  const syncSovToSequence = useAiPanelStore((s) => s.syncSovToSequence);
  const syncBidLevelingToSequence = useAiPanelStore((s) => s.syncBidLevelingToSequence);
  const pullRateBookFromSequence = useAiPanelStore((s) => s.pullRateBookFromSequence);
  const bidInviteCsiFilter = useAiPanelStore((s) => s.bidInviteCsiFilter);
  const setBidInviteCsiFilter = useAiPanelStore((s) => s.setBidInviteCsiFilter);
  const exportTradeBidInviteZipBytes = useAiPanelStore((s) => s.exportTradeBidInviteZipBytes);
  const exportRevisionVisualBinderPdfBytes = useAiPanelStore((s) => s.exportRevisionVisualBinderPdfBytes);
  const exportRevisionChangeOrderXlsxBytes = useAiPanelStore((s) => s.exportRevisionChangeOrderXlsxBytes);
  const pullPayAppFromSequence = useAiPanelStore((s) => s.pullPayAppFromSequence);
  const pullAwardsFromSequence = useAiPanelStore((s) => s.pullAwardsFromSequence);
  const earthworkSummaryMd = useAiPanelStore((s) => s.earthworkSummaryMd);
  const runEarthworkAndSlopeTakeoff = useAiPanelStore((s) => s.runEarthworkAndSlopeTakeoff);
  const scheduleTakeoffMd = useAiPanelStore((s) => s.scheduleTakeoffMd);
  const runScheduleDrivenRoomTakeoff = useAiPanelStore((s) => s.runScheduleDrivenRoomTakeoff);
  const typicalMultipliers = useAiPanelStore((s) => s.typicalMultipliers);
  const scanTypicalMultipliers = useAiPanelStore((s) => s.scanTypicalMultipliers);
  const setTypicalMultiplierValue = useAiPanelStore((s) => s.setTypicalMultiplierValue);
  const applyTypicalMultipliers = useAiPanelStore((s) => s.applyTypicalMultipliers);
  const clearTypicalMultipliers = useAiPanelStore((s) => s.clearTypicalMultipliers);
  const exportTradeTakeoffPlanPdfBytes = useAiPanelStore((s) => s.exportTradeTakeoffPlanPdfBytes);
  const carbon6dMd = useAiPanelStore((s) => s.carbon6dMd);
  const lowCarbonAlternate = useAiPanelStore((s) => s.lowCarbonAlternate);
  const setLowCarbonAlternate = useAiPanelStore((s) => s.setLowCarbonAlternate);
  const runCarbon6dRollup = useAiPanelStore((s) => s.runCarbon6dRollup);
  const exportCarbon6dXlsxBytes = useAiPanelStore((s) => s.exportCarbon6dXlsxBytes);
  const syncCarbon6dToSequence = useAiPanelStore((s) => s.syncCarbon6dToSequence);
  const structuralSummaryMd = useAiPanelStore((s) => s.structuralSummaryMd);
  const runStructuralTakeoff = useAiPanelStore((s) => s.runStructuralTakeoff);
  const exportSetMaster5dXlsxBytes = useAiPanelStore((s) => s.exportSetMaster5dXlsxBytes);
  const exportPreconTurnoverZipBytes = useAiPanelStore((s) => s.exportPreconTurnoverZipBytes);
  const takeoffStageFilter = useAiPanelStore((s) => s.takeoffStageFilter);
  const setTakeoffStageFilter = useAiPanelStore((s) => s.setTakeoffStageFilter);
  const showStage = (stage: "scaleQa" | "autoTakeoff" | "bim5d6d" | "bidsRevs") =>
    takeoffStageFilter === "all" || takeoffStageFilter === stage;
  const subQuotes = useAiPanelStore((s) => s.subQuotes);
  const bidLeveling = useAiPanelStore((s) => s.bidLeveling);
  const bidLevelingMd = useAiPanelStore((s) => s.bidLevelingMd);
  const importSubQuoteCsv = useAiPanelStore((s) => s.importSubQuoteCsv);
  const removeSubQuote = useAiPanelStore((s) => s.removeSubQuote);
  const clearSubQuotes = useAiPanelStore((s) => s.clearSubQuotes);
  const exportBidLevelingXlsxBytes = useAiPanelStore((s) => s.exportBidLevelingXlsxBytes);
  const fieldProgressPct = useAiPanelStore((s) => s.fieldProgressPct);
  const fieldStoredMaterials = useAiPanelStore((s) => s.fieldStoredMaterials);
  const fieldCsiDivision = useAiPanelStore((s) => s.fieldCsiDivision);
  const setFieldProgressInput = useAiPanelStore((s) => s.setFieldProgressInput);
  const applyFieldProgressToSelection = useAiPanelStore((s) => s.applyFieldProgressToSelection);
  const placeFieldProgressPin = useAiPanelStore((s) => s.placeFieldProgressPin);
  const stampSubmittalCoverSheet = useAiPanelStore((s) => s.stampSubmittalCoverSheet);
  const promoteSubmittalToRecord = useAiPanelStore((s) => s.promoteSubmittalToRecord);
  const inPlanroom = usePlanroomStore((s) => s.phase === "in");

  const [docRev, setDocRev] = useState(0);
  void docRev;
  useEffect(() => {
    const bump = () => setDocRev((n) => n + 1);
    const offBytes = bus.on("document:bytesChanged", bump);
    const offPages = bus.on("pages:changed", bump);
    return () => {
      offBytes();
      offPages();
    };
  }, []);

  const [autoRoomSpaces, setAutoRoomSpaces] = useState(true);
  const [autoRoomAreas, setAutoRoomAreas] = useState(true);
  const [autoRoomWalls, setAutoRoomWalls] = useState(true);
  const addendumFileRef = useRef<HTMLInputElement | null>(null);
  const subQuoteFileRef = useRef<HTMLInputElement | null>(null);

  const [contextPickerOpen, setContextPickerOpen] = useState(false);
  const [specOpen, setSpecOpen] = useState(true);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [presetLabel, setPresetLabel] = useState("");
  const [specSheetFilter, setSpecSheetFilter] = useState<string | null>(null);
  const [bidGroupBy, setBidGroupBy] = useState<BidGroupBy>("label");
  const [bidWastePct, setBidWastePct] = useState("10");
  const [legendChecked, setLegendChecked] = useState<Set<number>>(() => new Set());
  const [asmChecked, setAsmChecked] = useState<Set<number>>(() => new Set());
  const [citeNotice, setCiteNotice] = useState<string | null>(null);
  const [reconcileCopied, setReconcileCopied] = useState(false);
  const [bidCopied, setBidCopied] = useState(false);
  const [qaCopied, setQaCopied] = useState(false);
  const [revCopied, setRevCopied] = useState(false);
  const [revCompareDocId, setRevCompareDocId] = useState("");
  const [bulkAssemblyId, setBulkAssemblyId] = useState("");
  const [bulkStatus, setBulkStatus] = useState("__keep__");
  const [bulkAlternate, setBulkAlternate] = useState("__keep__");
  const [bulkLayerName, setBulkLayerName] = useState("");
  const citeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setLegendChecked(new Set(legendProposals.map((_, idx) => idx)));
  }, [legendProposals]);
  useEffect(() => {
    setAsmChecked(new Set(assemblyProposals.map((_, idx) => idx)));
  }, [assemblyProposals]);
  useEffect(() => () => {
    if (citeTimerRef.current !== null) window.clearTimeout(citeTimerRef.current);
  }, []);

  const flashCiteNotice = (msg: string) => {
    setCiteNotice(msg);
    if (citeTimerRef.current !== null) window.clearTimeout(citeTimerRef.current);
    citeTimerRef.current = window.setTimeout(() => {
      setCiteNotice(null);
      citeTimerRef.current = null;
    }, 3500);
  };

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

  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const openDocs = useDocumentsStore((s) => s.documents);
  const activePage = useDocumentsStore((s) => {
    const doc = s.documents.find((d) => d.id === s.activeDocId);
    return doc?.currentPage ?? 0;
  });
  const hasDoc = activeDocId !== null;
  const selectedIds = useSceneStore((s) =>
    activeDocId ? (s.scenes[activeDocId]?.selection ?? EMPTY_IDS) : EMPTY_IDS,
  );
  const customAssemblies = useSettingsStore((s) => s.settings.takeoffAssemblies);
  const markupStatuses = useSettingsStore((s) => s.settings.markupStatuses);
  const allAssemblies = useMemo(() => resolveAssemblies(customAssemblies), [customAssemblies]);
  const revSnapshots = useQuantityAuditStore((s) => (activeDocId ? (s.byDoc[activeDocId] ?? EMPTY_SNAPS) : EMPTY_SNAPS));
  const otherDocs = useMemo(
    () => openDocs.filter((d) => d.id !== activeDocId),
    [openDocs, activeDocId],
  );
  const legendHitSummary = useMemo(
    () =>
      filterLegendHitsWithVisionDecisions(
        legendCountHits,
        new Map(Object.entries(legendVisionDecisions)),
      ),
    [legendCountHits, legendVisionDecisions],
  );
  const sampledQueueCount = useMemo(
    () => legendCountQueue.filter((q) => q.sampled).length,
    [legendCountQueue],
  );
  const activeDocCal = useCalibrationStore((s) => (activeDocId ? s.byDoc[activeDocId] : undefined));
  const activeCal = activeDocCal ? (activeDocCal.pages[activePage] ?? activeDocCal.default ?? undefined) : undefined;
  const firstNumericScale = scaleSanity?.declared.find(
    (d) => d.kind !== "nts" && typeof d.unitsPerPt === "number" && d.unitsPerPt > 0 && d.unit,
  );
  useEffect(() => {
    clearScaleSanity();
  }, [activeDocId, activePage, clearScaleSanity]);

  // ⚠ Subscribed so the reasons re-read when the user fixes one in Settings.
  const ai = useSettingsStore((s) => s.settings.ai);
  const present = useSecretsStore((s) => s.present);
  const loaded = useSecretsStore((s) => s.loaded);
  const refreshSecrets = useSecretsStore((s) => s.refresh);
  useEffect(() => {
    if (!loaded) void refreshSecrets();
  }, [loaded, refreshSecrets]);
  const reasons = useMemo(() => blockingReasons(currentAiEnv()), [ai, present, loaded]);

  const active = MODES.find((m) => m.value === mode);
  const activeModel = modelFor(ai) || "Unset model";
  const activeScopeLabel = CONTEXT_SCOPES.find((sc) => sc.value === contextScope)?.label ?? "None";
  const blocked = reasons.length > 0;
  const canSend = !blocked && !running && draft.trim().length > 0;
  const isLocalModel = ai.provider === "ollama" || ai.provider === "lmstudio";
  const tokenEst = useMemo(
    () =>
      estimatePromptTokens({
        draftText: draft,
        contextText: contextScope === "none" ? "" : "x".repeat(contextScope === "page" ? 2800 : 1400),
        historyText: entries
          .filter((e) => e.kind === "prompt" || e.kind === "text")
          .map((e) => e.text)
          .join("\n"),
        imageCount: pendingImage ? 1 : 0,
        isLocalModel,
      }),
    [draft, contextScope, entries, pendingImage, isLocalModel],
  );

  const handleCite = (cite: AiCitation) => {
    const activeDoc = useDocumentsStore.getState().getActive();
    if (!activeDoc) return;
    if (cite.kind === "markup") {
      const sc = useSceneStore.getState().scenes[activeDoc.id];
      const mk = sc?.markups.find((m) => m.id === cite.id);
      if (mk) {
        useDocumentsStore.getState().setCurrentPage(activeDoc.id, mk.page);
        useSceneStore.getState().setSelection(activeDoc.id, [mk.id]);
        flashCiteNotice(`Selected markup ${mk.id} on p.${mk.page + 1}.`);
      } else {
        flashCiteNotice(`Markup ${cite.id} not found on active document.`);
      }
      return;
    }
    const want = cite.sheet.toLowerCase().replace(/[^a-z0-9]/g, "");
    const rtLabels = docRegistry.get(activeDoc.id)?.pageLabels ?? [];
    usePageModelStore.getState().modelOf(activeDoc.id);
    for (let i = 0; i < activeDoc.pageCount; i++) {
      const rawLbl = resolvePageLabel(activeDoc.id, i, rtLabels);
      const lbl = rawLbl.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (lbl === want || lbl.endsWith(want)) {
        useDocumentsStore.getState().setCurrentPage(activeDoc.id, i);
        flashCiteNotice(`Jumped to sheet ${rawLbl} (p.${i + 1}).`);
        return;
      }
    }
    flashCiteNotice(`Sheet ${cite.sheet} not found in active document.`);
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (activeTab !== "chat") return;
    if (entries.length === 0 && !running && !streaming) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeTab, entries.length, running, streaming]);

  const takeoffBadgeCount = legendProposals.length + assemblyProposals.length;
  const takeoffBadge =
    takeoffBadgeCount > 0
      ? ` (${takeoffBadgeCount})`
      : (scaleSanity && (scaleSanity.status === "uncalibrated" || scaleSanity.status === "mismatch")) ||
          (preBidQa && preBidQa.counts.critical > 0)
        ? " •"
        : "";
  const qaBadge = specFindings.length > 0 ? ` (${specFindings.length})` : "";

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
                title={tr("ai.exportMdTitle")}
                onClick={() => void saveTextViaPicker("ai-transcript.md", "md", formatTranscriptMarkdown(entries), "text/markdown")}
              >
                Export
              </button>
              <button type="button" className="pnl-head-btn" onClick={clear} title={tr("ai.clearTitle")}>
                Clear
              </button>
            </>
          )}
          <button
            type="button"
            className="pnl-head-btn"
            data-testid="ai-settings-btn"
            title={tr("ai.settingsTitle")}
            onClick={() => shell.openSettings({ group: "Connections", sub: "AI" })}
          >
            Settings
          </button>
        </div>
      </div>

      <div
        className="pnl-mode-row"
        role="tablist"
        aria-label={tr("ai.tabsAria")}
        data-testid="ai-tabs"
        style={{ display: "flex", gap: 2, padding: "0 6px", borderBottom: "1px solid var(--border)", flex: "0 0 auto" }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "chat"}
          data-testid="ai-tab-chat"
          className={`tool${activeTab === "chat" ? " sel" : ""}`}
          style={{ flex: "1 1 0", justifyContent: "center", padding: "5px 6px", fontSize: "0.9em" }}
          onClick={() => setActiveTab("chat")}
        >
          {tr("ai.tabChat")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "takeoff"}
          data-testid="ai-tab-takeoff"
          className={`tool${activeTab === "takeoff" ? " sel" : ""}`}
          style={{ flex: "1 1 0", justifyContent: "center", padding: "5px 6px", fontSize: "0.9em" }}
          onClick={() => setActiveTab("takeoff")}
        >
          {tr("ai.tabTakeoff")}{takeoffBadge}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "qa"}
          data-testid="ai-tab-qa"
          className={`tool${activeTab === "qa" ? " sel" : ""}`}
          style={{ flex: "1 1 0", justifyContent: "center", padding: "5px 6px", fontSize: "0.9em" }}
          onClick={() => setActiveTab("qa")}
        >
          {tr("ai.tabQa")}{qaBadge}
        </button>
      </div>

      {citeNotice && (
        <div
          style={{
            padding: "4px 8px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-elev)",
            flex: "0 0 auto",
          }}
        >
          <p className="pnl-note" data-testid="ai-cite-notice" role="status" aria-live="polite" style={{ margin: 0 }}>
            {citeNotice}
          </p>
        </div>
      )}

      {activeTab === "chat" && (
        <div className="pnl-body">
          <div className="ai-meta-bar" data-testid="ai-meta-bar">
            <div style={{ flex: "1 1 auto", minWidth: 0 }}>
              <Select
                value={mode}
                ariaLabel="Assistant mode"
                options={MODES.map((m) => ({ value: m.value, label: m.label }))}
                onChange={setMode}
              />
            </div>
            <div style={{ flex: "0 0 auto" }}>
              <Select<AiEffort>
                value={effort}
                ariaLabel="Reasoning effort"
                options={EFFORT_OPTS}
                onChange={setEffort}
              />
            </div>
          </div>

          <div
            className="ai-chip-row"
            data-testid="ai-context-bar"
            style={{ borderBottom: "1px solid var(--border)" }}
          >
            <button
              type="button"
              data-testid="ai-context-toggle"
              aria-expanded={contextPickerOpen}
              title={tr("ai.contextToggleTitle")}
              className={`ai-chip${contextScope !== "none" || contextPickerOpen ? " ai-chip--active" : ""}`}
              onClick={() => setContextPickerOpen((v) => !v)}
            >
              <span className="pnl-ctx-label">Context</span>:{" "}
              {activeScopeLabel} {contextPickerOpen ? "▴" : "▾"}
            </button>
            <button
              type="button"
              className={`ai-chip${pendingImage ? " ai-chip--active" : ""}`}
              data-testid="ai-attach-sheet-image"
              disabled={!hasDoc || running}
              title={tr("ai.captureSheetTitle")}
              onClick={() => void captureSheetImage()}
            >
              {pendingImage ? "Sheet Attached" : "Attach Sheet"}
            </button>
            <button
              type="button"
              className="ai-chip"
              data-testid="ai-crop-region-btn"
              disabled={!hasDoc || running}
              title={tr("ai.cropRegionTitle")}
              onClick={startRegionCapture}
            >
              Crop Region
            </button>
            <span
              className="ai-model-chip"
              style={{ marginInlineStart: "auto", fontSize: "0.75em", opacity: 0.72 }}
              title={`${ai.provider} · ${activeModel}`}
            >
              {blocked ? "Offline" : activeModel}
            </span>
          </div>

          {contextPickerOpen && (
            <div
              className="ai-chip-row"
              role="group"
              aria-label={tr("ai.contextScopeAria")}
              data-testid="ai-context-scope"
              style={{ borderBottom: "1px solid var(--border)", background: "var(--bg-sunken)" }}
            >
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
            </div>
          )}

          <div
            ref={scrollRef}
            className="pnl-scroll"
            style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: "6px 8px" }}
          >
            {blocked && (
              <div
                data-testid="ai-offline-banner"
                style={{ ...CARD_STYLE, marginBottom: 8 }}
              >
                <p className="pnl-note" style={{ margin: 0 }}>
                  AI chat offline — Takeoff &amp; QA tabs work locally.
                </p>
                <div className="pnl-row-wrap" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="ai-open-takeoff-btn"
                    onClick={() => setActiveTab("takeoff")}
                  >
                    {tr("ai.offlineOpenTakeoff")}
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    onClick={() => shell.openSettings({ group: "Connections", sub: "AI" })}
                  >
                    Open AI Settings…
                  </button>
                </div>
                <details style={{ marginTop: 5 }} data-testid="ai-offline-details">
                  <summary style={{ cursor: "pointer", fontSize: "0.82em", opacity: 0.78 }}>
                    Why offline? ({reasons.length})
                  </summary>
                  <ul className="pnl-list" style={{ marginTop: 4 }}>
                    {reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </details>
              </div>
            )}

            {active && <p className="pnl-note" style={{ margin: "0 0 6px" }}>{active.summary}</p>}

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
              <ul
                className="pnl-hist"
                role="list"
                style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}
              >
                {entries.map((e) => (
                  <li key={e.id} style={{ minWidth: 0 }}>
                    <Entry
                      entry={e}
                      hasDoc={hasDoc}
                      inPlanroom={inPlanroom}
                      onPlaceNote={(text) => void placeAsNote(text)}
                      onCite={handleCite}
                    />
                  </li>
                ))}
              </ul>
            )}

            {running && !streaming && (
              <p className="pnl-note">Thinking…</p>
            )}
            {running && streaming && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "stretch",
                  border: "1px solid var(--border)",
                  borderRadius: 5,
                  padding: "7px 8px",
                  minWidth: 0,
                }}
              >
                <span className="pnl-hist-main">
                  <span className="pnl-hist-label">Writing…</span>
                  <AiMarkdown text={streaming} onCite={handleCite} />
                </span>
              </div>
            )}
          </div>

          <div className="pnl-composer" style={{ flex: "0 0 auto" }}>
            {pendingImage && (
              <div
                data-testid="ai-visual-preview"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  marginBottom: 4,
                  minWidth: 0,
                }}
              >
                <img
                  src={pendingImage.dataUrl}
                  alt={pendingImage.label}
                  style={{ width: 32, height: 22, borderRadius: 3, objectFit: "cover", flex: "0 0 auto", border: "1px solid var(--border)" }}
                />
                <span
                  className="hint"
                  style={{ flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  title={pendingImage.label}
                >
                  {pendingImage.label}
                </span>
                <button
                  type="button"
                  className="pnl-head-btn"
                  onClick={() => setPendingImage(null)}
                >
                  ×
                </button>
              </div>
            )}
            <textarea
              className="pnl-input"
              placeholder={blocked ? "Configure AI in Settings…" : tr("ai.askPlaceholder")}
              rows={2}
              value={draft}
              disabled={blocked || running}
              aria-label={tr("ai.promptAria")}
              onChange={(ev) => setDraft(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
                  ev.preventDefault();
                  if (canSend) void send();
                }
              }}
            />
            <div className="ai-composer-foot" style={{ flexWrap: "wrap" }}>
              <span
                data-testid="ai-token-meter"
                style={{ minWidth: 0, overflowWrap: "anywhere" }}
                title={tokenEst.warning ?? `Estimated payload: ${tokenEst.textTokens} text tok + ${tokenEst.imageTokens} img tok`}
              >
                {tokenEst.label}
                {tokenEst.level !== "ok" ? " ⚠" : ""} · Ctrl+Enter to send
              </span>
              {running ? (
                <button
                  className="pnl-btn"
                  disabled={!runId}
                  title={tr("ai.stopTitle")}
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
      )}

      {activeTab === "takeoff" && (
        <div
          className="pnl-scroll"
          data-testid="ai-takeoff-tab"
          style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column" }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {/* 0. Selected Markups Bulk-Tag Bar */}
          {selectedIds.length > 0 && (
            <div data-testid="ai-bulk-tag-bar" style={{ ...CARD_STYLE, borderInlineStart: "2px solid var(--accent)" }}>
              <div className="pnl-subhead">
                <span>Selected ({selectedIds.length})</span>
                <button
                  type="button"
                  className="pnl-head-btn"
                  onClick={() => {
                    if (activeDocId) useSceneStore.getState().setSelection(activeDocId, []);
                  }}
                >
                  Clear
                </button>
              </div>
              <div className="pnl-btnrow pnl-btnrow--wrap">
                <Select<string>
                  value={bulkAssemblyId}
                  ariaLabel={tr("ai.bulkAssemblyAria")}
                  options={[
                    { value: "", label: "Assembly…" },
                    ...allAssemblies.map((a) => ({ value: a.id, label: a.name })),
                  ]}
                  onChange={setBulkAssemblyId}
                />
                <Select<string>
                  value={bulkStatus}
                  ariaLabel={tr("ai.bulkStatusAria")}
                  options={[
                    { value: "__keep__", label: "Status…" },
                    { value: "", label: "(None)" },
                    ...markupStatuses.map((st) => ({ value: st, label: st })),
                  ]}
                  onChange={setBulkStatus}
                />
                <Select<string>
                  value={bulkAlternate}
                  ariaLabel={tr("ai.bulkAlternateAria")}
                  options={[
                    { value: "__keep__", label: "Bid Scope…" },
                    { value: "", label: "Base Bid" },
                    { value: "Alt 1", label: "Add Alt 1" },
                    { value: "Alt 2", label: "Add Alt 2" },
                    { value: "Alt 3", label: "Add Alt 3" },
                    { value: "Deduct Alt 1", label: "Deduct Alt 1" },
                    { value: "Option A", label: "Option A" },
                  ]}
                  onChange={setBulkAlternate}
                />
              </div>
              <div className="pnl-btnrow">
                <input
                  type="text"
                  className="pnl-input"
                  placeholder={tr("ai.bulkLayerPlaceholder")}
                  aria-label={tr("ai.bulkLayerAria")}
                  value={bulkLayerName}
                  onChange={(ev) => setBulkLayerName(ev.target.value)}
                />
                <button
                  type="button"
                  className="pnl-btn"
                  data-testid="ai-bulk-tag-apply"
                  title={tr("ai.bulkApplyTitle")}
                  disabled={!bulkAssemblyId && bulkStatus === "__keep__" && bulkAlternate === "__keep__" && !bulkLayerName.trim()}
                  onClick={() => {
                    void bulkTagMarkups({
                      ids: selectedIds,
                      ...(bulkAssemblyId ? { assemblyId: bulkAssemblyId } : {}),
                      ...(bulkStatus !== "__keep__" ? { status: bulkStatus } : {}),
                      ...(bulkAlternate !== "__keep__" ? { bidAlternate: bulkAlternate } : {}),
                      ...(bulkLayerName.trim() ? { layerName: bulkLayerName.trim() } : {}),
                    }).then((res) => {
                      if (res.updated > 0) {
                        flashCiteNotice(`Tagged ${res.updated} selected markup${res.updated === 1 ? "" : "s"}.`);
                        setBulkLayerName("");
                        setBulkAlternate("__keep__");
                      }
                    });
                  }}
                >
                  Apply Tags
                </button>
              </div>
            </div>
          )}

          {/* Workflow Stage Filter Bar (sticky at top of Takeoff tab) */}
          <div
            data-testid="ai-takeoff-stage-bar"
            style={{
              position: "sticky",
              top: 0,
              zIndex: 2,
              background: "var(--surface)",
              paddingTop: 4,
              paddingBottom: 6,
              borderBottom: "1px solid var(--border)",
            }}
          >
            <div className="pnl-row-wrap">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "scaleQa", label: "1. Scale & QA" },
                  { id: "autoTakeoff", label: "2. Auto-Takeoff" },
                  { id: "bim5d6d", label: "3. 5D/6D & BIM" },
                  { id: "bidsRevs", label: "4. Bids & Revs" },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  className={takeoffStageFilter === st.id ? "pnl-btn pnl-btn--sm" : "ai-chip"}
                  data-testid={`ai-stage-${st.id}`}
                  onClick={() => setTakeoffStageFilter(st.id)}
                >
                  {st.label}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 4, marginTop: 4, alignItems: "center" }}>
              <button
                type="button"
                className="pnl-btn pnl-btn--sm"
                data-testid="ai-guided-takeoff-btn"
                disabled={!hasDoc || guidedAutoTakeoffBusy}
                title="Detect sheet discipline (Arch/Struct/MEP/Civil) and run the matching Auto-Takeoff pipeline in 1 click"
                style={{ flex: "1 1 auto" }}
                onClick={() => {
                  void runGuidedSheetAutoTakeoff().then((r) => {
                    flashCiteNotice(`Auto-Takeoff: ${r.summary}`);
                  });
                }}
              >
                {guidedAutoTakeoffBusy ? "Running Auto-Takeoff…" : "Auto-Takeoff This Sheet"}
              </button>
            </div>
            {lastAutoTakeoffSummary && (
              <div
                data-testid="ai-last-autotakeoff-bar"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  marginTop: 4,
                  fontSize: "0.8em",
                  color: "var(--text-muted)",
                }}
              >
                <span style={{ flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {lastAutoTakeoffSummary}
                </span>
                {lastAutoTakeoffMarkupIds.length > 0 && (
                  <button
                    type="button"
                    className="pnl-head-btn"
                    onClick={() => {
                      const doc = useDocumentsStore.getState().getActive();
                      if (doc) useSceneStore.getState().setSelection(doc.id, lastAutoTakeoffMarkupIds);
                    }}
                  >
                    Select ({lastAutoTakeoffMarkupIds.length})
                  </button>
                )}
                <button type="button" className="pnl-head-btn" onClick={undoLastAutoTakeoff}>
                  Undo
                </button>
              </div>
            )}
            {(takeoffStageFilter === "all" || takeoffStageFilter === "autoTakeoff") && (
              <details data-testid="ai-batch-set-takeoff" style={{ marginTop: 6 }}>
                <summary className="pnl-subhead" style={{ cursor: "pointer" }}>
                  <span>Batch Full-Set Auto-Takeoff</span>
                  {batchTakeoffResults.length > 0 && (
                    <span className="hint">{batchTakeoffResults.length} sheets</span>
                  )}
                </summary>
                <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
                    {(
                      [
                        ["architectural", "Arch"],
                        ["elevation", "Elev"],
                        ["structural", "Struct"],
                        ["mechanical", "Mech"],
                        ["plumbing", "Plumb"],
                        ["electrical", "Elec"],
                        ["civil", "Civil"],
                      ] as const
                    ).map(([id, lbl]) => {
                      const active = batchTakeoffDisciplines.includes(id);
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`pnl-head-btn${active ? " is-active" : ""}`}
                          aria-pressed={active}
                          onClick={() => toggleBatchTakeoffDiscipline(id)}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                  <div className="pnl-btnrow">
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-batch-set-run-btn"
                      disabled={!hasDoc || batchTakeoffRunning}
                      onClick={() => {
                        void runBatchSetAutoTakeoff().then((rows) => {
                          flashCiteNotice(`Batch Auto-Takeoff finished ${rows.length} sheet(s).`);
                        });
                      }}
                    >
                      {batchTakeoffRunning && batchTakeoffProgress
                        ? `${batchTakeoffProgress.current}/${batchTakeoffProgress.total}…`
                        : "Auto-Takeoff Set"}
                    </button>
                    {batchTakeoffRunning && (
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={cancelBatchAutoTakeoff}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                  {batchTakeoffResults.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: 160, overflowY: "auto" }}>
                      {batchTakeoffResults.map((r) => (
                        <div
                          key={r.page}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 4,
                            fontSize: "0.78em",
                            borderTop: "1px solid var(--border)",
                            paddingTop: 2,
                          }}
                        >
                          <span style={{ flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {r.sheetLabel} ({r.markupIds.length})
                          </span>
                          <button
                            type="button"
                            className="pnl-head-btn"
                            onClick={() => selectBatchSheetMarkups(r.page)}
                          >
                            Jump
                          </button>
                          {r.markupIds.length > 0 && (
                            <button
                              type="button"
                              className="pnl-head-btn"
                              onClick={() => undoBatchSheetTakeoff(r.page)}
                            >
                              Undo
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            )}
          </div>

          {/* 1. Sheet Scale Card */}
          {showStage("scaleQa") && (
          <div data-testid="ai-takeoff-scale-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Sheet Scale</span>
              {scaleAudit && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  data-testid="ai-scale-audit-dismiss"
                  aria-label={tr("ai.scaleAuditDismissAria")}
                  onClick={clearScaleAudit}
                >
                  ×
                </button>
              )}
            </div>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-scale-check-btn"
                disabled={!hasDoc || running || scaleAuditBusy}
                title={tr("ai.scaleCheckTitle")}
                onClick={() => void runScaleSanityCheck()}
              >
                Check Scale
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-scale-audit-all-btn"
                disabled={!hasDoc || running || scaleAuditBusy}
                title={tr("ai.scaleAuditAllTitle")}
                onClick={() => void runSetScaleAudit()}
              >
                {scaleAuditBusy ? "Scanning…" : "Audit All"}
              </button>
            </div>
            <div
              className={activeCal ? "pnl-scale" : "pnl-scale pnl-scale-off"}
              data-testid="ai-active-scale"
              style={{ borderRadius: 3 }}
            >
              {!hasDoc
                ? "No document open"
                : activeCal
                  ? `${activeCal.name || "Calibrated"} (${activeCal.unit})`
                  : `Page ${activePage + 1}: Uncalibrated`}
            </div>
            {scaleSanity && (
              <div
                data-testid="ai-scale-sanity-wrap"
                style={{ display: "flex", flexDirection: "row", alignItems: "flex-start", gap: 6, flexWrap: "nowrap" }}
              >
                <p
                  className={`pnl-note${scaleSanity.status === "mismatch" || scaleSanity.status === "uncalibrated" ? " pnl-note--warn" : ""}`}
                  data-testid="ai-scale-sanity-note"
                  role="status"
                  aria-live="polite"
                  style={{ flex: "1 1 auto", minWidth: 0, margin: 0 }}
                >
                  {scaleSanity.message}
                </p>
                <button
                  type="button"
                  className="pnl-head-btn"
                  data-testid="ai-scale-dismiss"
                  aria-label={tr("ai.dismissScaleAria")}
                  onClick={clearScaleSanity}
                >
                  ×
                </button>
              </div>
            )}
            {scaleSanity &&
              (scaleSanity.status === "uncalibrated" || scaleSanity.status === "mismatch") &&
              firstNumericScale && (
                <div className="pnl-btnrow">
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    data-testid="ai-scale-apply-btn"
                    title={tr("ai.applyScaleTitle")}
                    onClick={() => void applyDetectedScale()}
                  >
                    Apply {firstNumericScale.raw} to Page
                  </button>
                </div>
              )}
            {scaleAudit && (
              <div
                data-testid="ai-scale-audit-list"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  paddingTop: 6,
                  borderTop: "1px solid var(--border)",
                  minWidth: 0,
                }}
              >
                <div className="pnl-row-wrap">
                  <span className="hint" style={{ flex: "1 1 auto", minWidth: 0 }}>
                    {scaleAudit.rows.length} sheet{scaleAudit.rows.length === 1 ? "" : "s"} · {scaleAudit.okCount} ok · {scaleAudit.actionableCount} fixable
                  </span>
                  {scaleAudit.actionableCount > 0 && (
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      data-testid="ai-scale-audit-apply-all"
                      title={tr("ai.scaleApplyAllTitle")}
                      onClick={() => void applyScaleAuditRows()}
                    >
                      Apply All ({scaleAudit.actionableCount})
                    </button>
                  )}
                </div>
                {scaleAudit.rows.map((row) => {
                  const badgeClass =
                    row.result.status === "mismatch" || row.result.status === "uncalibrated"
                      ? "ai-spec-sev ai-spec-sev--critical"
                      : row.result.status === "nts" || row.result.status === "multi_scale"
                        ? "ai-spec-sev ai-spec-sev--warning"
                        : "ai-spec-matrix-chip ai-spec-matrix-chip--pass";
                  return (
                    <div
                      key={`${row.docId}-${row.page}`}
                      className="pnl-row-wrap"
                      style={{ fontSize: "0.86em", minWidth: 0 }}
                    >
                      <button
                        type="button"
                        className="ai-chip"
                        onClick={() => {
                          useDocumentsStore.getState().setActiveDoc(row.docId);
                          useDocumentsStore.getState().setCurrentPage(row.docId, row.page);
                        }}
                      >
                        {row.sheetLabel}
                      </button>
                      <span className={badgeClass}>
                        {row.result.status}
                      </span>
                      <span className="hint" style={{ flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere" }}>
                        {row.result.declared[0]?.raw ?? "—"}
                      </span>
                      {row.applicableScale && (
                        <button
                          type="button"
                          className="pnl-btn2 pnl-btn2--sm"
                          data-testid="ai-scale-audit-apply-one"
                          title={tr("ai.scaleApplyRowTitle")}
                          onClick={() => void applyScaleAuditRows([row])}
                        >
                          Apply
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          )}

          {/* 2. Pre-Bid Takeoff QA Card */}
          {showStage("scaleQa") && (
          <div data-testid="ai-takeoff-qa-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Pre-Bid Takeoff QA</span>
              {preBidQa && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  aria-label={tr("ai.preBidQaDismissAria")}
                  onClick={clearPreBidQa}
                >
                  ×
                </button>
              )}
            </div>
            <div className="pnl-btnrow">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-prebid-qa-btn"
                disabled={!hasDoc || running}
                title={tr("ai.preBidQaTitle")}
                onClick={() => void runPreBidQa()}
              >
                Run Pre-Bid QA
              </button>
            </div>
            {preBidQa && preBidQaMd ? (
              <>
                <div className="pnl-row-wrap">
                  <span
                    className={
                      preBidQa.counts.critical > 0
                        ? "ai-spec-sev ai-spec-sev--critical"
                        : "ai-spec-matrix-chip ai-spec-matrix-chip--pass"
                    }
                  >
                    {preBidQa.counts.critical} critical
                  </span>
                  <span className="ai-spec-sev ai-spec-sev--warning">{preBidQa.counts.warning} warning</span>
                  <span className="ai-spec-sev ai-spec-sev--info">{preBidQa.counts.info} info</span>
                </div>
                <AiMarkdown text={preBidQaMd} onCite={handleCite} />
                {preBidQa.findings.some((f) => f.markupIds.length > 0) && (
                  <div className="pnl-row-wrap">
                    {preBidQa.findings
                      .filter((f) => f.markupIds.length > 0)
                      .slice(0, 6)
                      .map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className="ai-chip"
                          data-testid="ai-qa-select-group"
                          onClick={() => {
                            const n = selectTakeoffGroup(f.markupIds, f.category);
                            if (n > 0) flashCiteNotice(`Selected ${n} markup${n === 1 ? "" : "s"} (${f.category}).`);
                          }}
                        >
                          Select {f.category} ({f.markupIds.length})
                        </button>
                      ))}
                  </div>
                )}
                <div style={{ paddingTop: 4, borderTop: "1px solid var(--border)" }}>
                  <div className="pnl-btnrow pnl-btnrow--wrap">
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-prebid-qa-csv"
                      title={tr("ai.exportCsvTitle")}
                      onClick={() => void saveTextViaPicker("prebid-takeoff-qa.csv", "csv", markdownToCsv(preBidQaMd), "text/csv")}
                    >
                      Export CSV
                    </button>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      title={tr("ai.copyTitle")}
                      onClick={() => {
                        void navigator.clipboard?.writeText(preBidQaMd);
                        setQaCopied(true);
                        setTimeout(() => setQaCopied(false), 1500);
                      }}
                    >
                      {qaCopied ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <p className="hint">
                Checks uncalibrated scales, duplicates, empty Spaces, zero-depth volumes, unassigned assemblies, and schedule gaps (offline).
              </p>
            )}
          </div>
          )}

          {/* 3. Schedule / Takeoff Reconcile Card */}
          {showStage("scaleQa") && (
          <div data-testid="ai-takeoff-reconcile-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Schedule / Takeoff</span>
            </div>
            <div className="pnl-btnrow">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-reconcile-takeoff-btn"
                disabled={!hasDoc || running}
                title={tr("ai.reconcileTitle")}
                onClick={() => void runScheduleTakeoffReconcile()}
              >
                Reconcile Schedule
              </button>
            </div>
            {lastReconcileMd ? (
              <>
                <AiMarkdown text={lastReconcileMd} onCite={handleCite} />
                <div style={{ paddingTop: 4, borderTop: "1px solid var(--border)" }}>
                  <div className="pnl-btnrow pnl-btnrow--wrap">
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-reconcile-csv"
                      title={tr("ai.exportCsvTitle")}
                      onClick={() => void saveTextViaPicker("reconcile.csv", "csv", markdownToCsv(lastReconcileMd), "text/csv")}
                    >
                      Export CSV
                    </button>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      title={tr("ai.copyTitle")}
                      onClick={() => {
                        void navigator.clipboard?.writeText(lastReconcileMd);
                        setReconcileCopied(true);
                        setTimeout(() => setReconcileCopied(false), 1500);
                      }}
                    >
                      {reconcileCopied ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <p className="hint">
                Compares extracted PDF schedules against placed takeoff markups (works offline).
              </p>
            )}
          </div>
          )}

          {/* 4. Bid Breakdown Card */}
          {showStage("bim5d6d") && (
          <div data-testid="ai-bid-bar" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Bid Breakdown</span>
            </div>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <Select<BidGroupBy>
                value={bidGroupBy}
                ariaLabel={tr("ai.bidGroupAria")}
                options={[
                  { value: "label", label: "Label" },
                  { value: "page", label: "Page" },
                  { value: "layer", label: "Layer" },
                  { value: "type", label: "Type" },
                  { value: "subject", label: "Subject" },
                ]}
                onChange={setBidGroupBy}
              />
              <Select<string>
                value={bidWastePct}
                ariaLabel={tr("ai.bidWasteAria")}
                options={[
                  { value: "0", label: "0% waste" },
                  { value: "5", label: "5% waste" },
                  { value: "10", label: "10% waste" },
                  { value: "15", label: "15% waste" },
                  { value: "20", label: "20% waste" },
                ]}
                onChange={setBidWastePct}
              />
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="ai-bid-run-btn"
                title={tr("ai.bidBreakdownTitle")}
                disabled={!hasDoc}
                onClick={() =>
                  runBidQueryOffline(
                    `Break down takeoff by ${bidGroupBy} with ${bidWastePct}% waste`,
                  )
                }
              >
                Run
              </button>
            </div>
            {lastBidMd ? (
              <>
                <AiMarkdown text={lastBidMd} onCite={handleCite} />
                {lastBidRows.some((r) => r.markupIds.length > 0) && (
                  <div className="pnl-row-wrap">
                    {lastBidRows
                      .filter((r) => r.markupIds.length > 0)
                      .slice(0, 8)
                      .map((r) => (
                        <button
                          key={r.group}
                          type="button"
                          className="ai-chip"
                          data-testid="ai-bid-select-group"
                          onClick={() => {
                            const n = selectTakeoffGroup(r.markupIds, r.group);
                            if (n > 0) flashCiteNotice(`Selected ${n} markup${n === 1 ? "" : "s"} (${r.group}).`);
                          }}
                        >
                          {r.group} ({r.markupIds.length})
                        </button>
                      ))}
                  </div>
                )}
                <div style={{ paddingTop: 4, borderTop: "1px solid var(--border)" }}>
                  <div className="pnl-btnrow pnl-btnrow--wrap">
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-bid-csv"
                      title={tr("ai.exportCsvTitle")}
                      onClick={() => void saveTextViaPicker("bid-breakdown.csv", "csv", markdownToCsv(lastBidMd), "text/csv")}
                    >
                      Export CSV
                    </button>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      title={tr("ai.copyTitle")}
                      onClick={() => {
                        void navigator.clipboard?.writeText(lastBidMd);
                        setBidCopied(true);
                        setTimeout(() => setBidCopied(false), 1500);
                      }}
                    >
                      {bidCopied ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <p className="hint">
                Roll up placed takeoff totals by group with configurable waste % (works offline).
              </p>
            )}
          </div>
          )}

          {/* 5. Revision & Addendum Autopilot Card */}
          {showStage("bidsRevs") && (
          <div data-testid="ai-takeoff-revision-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Revision &amp; Addendum</span>
              {revisionImpact && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  aria-label={tr("ai.revDismissAria")}
                  onClick={clearRevisionImpact}
                >
                  ×
                </button>
              )}
            </div>
            <input
              ref={addendumFileRef}
              type="file"
              accept=".pdf"
              className="sr-only"
              data-testid="ai-addendum-file-input"
              onChange={(ev) => {
                const file = ev.target.files?.[0];
                ev.target.value = "";
                if (!file) return;
                void file.arrayBuffer().then((buf) => ingestAddendumPdf(file.name, new Uint8Array(buf)));
              }}
            />
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-rev-baseline-btn"
                disabled={!hasDoc}
                title={tr("ai.revBaselineTitle")}
                onClick={() => {
                  if (captureRevisionBaseline()) flashCiteNotice("Saved revision baseline snapshot.");
                }}
              >
                Save Baseline
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-rev-run-btn"
                disabled={!hasDoc}
                title={tr("ai.revRunTitle")}
                onClick={() => runRevisionImpactAudit(revCompareDocId || undefined)}
              >
                Analyze
              </button>
            </div>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-addendum-ingest"
                disabled={!hasDoc || addendumBusy}
                title={tr("ai.addendumIngestTitle")}
                onClick={() => addendumFileRef.current?.click()}
              >
                {addendumBusy ? "Ingesting Addendum…" : "Ingest Addendum PDF…"}
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-slip-sheet-match"
                disabled={!hasDoc || slipSheetBusy}
                title="Match sheet numbers across revisions and preview CAD wall re-snap deltas"
                onClick={() => {
                  void runSlipSheetMatchAndResnapPreview().then((r) => {
                    flashCiteNotice(`Matched ${r.matchedSheets} sheet(s) · ${r.resnapCandidates} re-snap candidate(s).`);
                  });
                }}
              >
                {slipSheetBusy ? "Matching…" : "Slip-Sheet Match"}
              </button>
            </div>
            {(slipSheetMatches || slipSheetResnapItems.length > 0) && (
              <div style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: "0.8em" }}>
                {slipSheetMatches && (
                  <div className="pnl-subhead">
                    <span>
                      Matched {slipSheetMatches.matched.length} · +{slipSheetMatches.added.length} / −{slipSheetMatches.removed.length}
                    </span>
                    {slipSheetResnapItems.length > 0 && (
                      <>
                        <button
                          type="button"
                          className="pnl-head-btn"
                          data-testid="ai-resnap-overlay-toggle"
                          onClick={toggleSlipSheetOverlay}
                        >
                          {slipSheetOverlayEnabled ? "Hide Diff" : "Show Diff"}
                        </button>
                        <button
                          type="button"
                          className="pnl-head-btn"
                          data-testid="ai-resnap-all-btn"
                          onClick={() => {
                            void applySlipSheetResnap().then((n) => {
                              flashCiteNotice(`Re-snapped ${n} markup(s) to revised CAD walls.`);
                            });
                          }}
                        >
                          Re-Snap All ({slipSheetResnapItems.length})
                        </button>
                      </>
                    )}
                  </div>
                )}
                {slipSheetResnapItems.slice(0, 6).map((item) => (
                  <div
                    key={item.markupId}
                    style={{ display: "flex", alignItems: "center", gap: 4, borderTop: "1px solid var(--border)", paddingTop: 2 }}
                  >
                    <span style={{ flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      <strong>{item.label}</strong> · {item.deltaLabel}
                    </span>
                    <button
                      type="button"
                      className="pnl-head-btn"
                      onClick={() => {
                        void applySlipSheetResnap(item.markupId).then((n) => {
                          if (n > 0) flashCiteNotice(`Re-snapped ${item.label}.`);
                        });
                      }}
                    >
                      Re-Snap
                    </button>
                  </div>
                ))}
              </div>
            )}
            {(otherDocs.length > 0 || revSnapshots.length > 0) && (
              <div className="pnl-row-wrap">
                {otherDocs.length > 0 && (
                  <Select<string>
                    value={revCompareDocId}
                    ariaLabel={tr("ai.revCompareDocAria")}
                    options={[
                      { value: "", label: `Saved Baseline (${revSnapshots.length})` },
                      ...otherDocs.map((d) => ({ value: d.id, label: `vs. ${d.name}` })),
                    ]}
                    onChange={setRevCompareDocId}
                  />
                )}
                {otherDocs.length === 0 && revSnapshots.length > 0 && (
                  <span className="hint">{revSnapshots.length} baseline{revSnapshots.length === 1 ? "" : "s"} saved</span>
                )}
              </div>
            )}
            {revisionImpact && revisionImpactMd ? (
              <>
                <div className="pnl-row-wrap">
                  <span className="ai-spec-sev ai-spec-sev--info">
                    {revisionImpact.diffCloudCount} cloud{revisionImpact.diffCloudCount === 1 ? "" : "s"}
                  </span>
                  <span
                    className={
                      revisionImpact.impactedMarkups.length > 0
                        ? "ai-spec-sev ai-spec-sev--warning"
                        : "ai-spec-matrix-chip ai-spec-matrix-chip--pass"
                    }
                  >
                    {revisionImpact.impactedMarkups.length} impacted
                  </span>
                  {revisionImpact.costDelta !== null && (
                    <span className="ai-spec-sev ai-spec-sev--info">
                      {revisionImpact.costDelta > 0 ? "+" : ""}${revisionImpact.costDelta.toFixed(2)}
                    </span>
                  )}
                </div>
                <AiMarkdown text={revisionImpactMd} onCite={handleCite} />
                <div style={{ paddingTop: 4, borderTop: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 4 }}>
                  <div className="pnl-btnrow pnl-btnrow--wrap">
                    {revisionImpact.impactedMarkups.length > 0 && (
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        data-testid="ai-rev-select-btn"
                        onClick={() => {
                          const n = selectImpactedRevisionMarkups();
                          if (n > 0) flashCiteNotice(`Selected ${n} impacted markup${n === 1 ? "" : "s"}.`);
                        }}
                      >
                        Select Impacted
                      </button>
                    )}
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-rev-draft-co-btn"
                      onClick={draftChangeOrderInChat}
                    >
                      Draft CO
                    </button>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-addendum-export-csv"
                      title={tr("ai.exportCsvTitle")}
                      onClick={() =>
                        void saveTextViaPicker(
                          "addendum-change-order.csv",
                          "csv",
                          lastAddendumCsv ?? markdownToCsv(revisionImpactMd),
                          "text/csv",
                        )
                      }
                    >
                      CSV
                    </button>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-rev-visual-pdf"
                      title={tr("ai.revVisualPdfTitle")}
                      onClick={() => {
                        void exportRevisionVisualBinderPdfBytes().then(async (bytes) => {
                          if (!bytes) return;
                          const dest = await pickSaveAnyFile("addendum-visual-co-binder.pdf");
                          if (dest) {
                            await writeFileBytes(dest, bytes);
                            flashCiteNotice("Exported Executive Revision Visual CO Binder (PDF).");
                          } else if (typeof document !== "undefined") {
                            const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "application/pdf" });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = "addendum-visual-co-binder.pdf";
                            a.click();
                            URL.revokeObjectURL(url);
                            flashCiteNotice("Downloaded Executive Revision Visual CO Binder (PDF).");
                          }
                        });
                      }}
                    >
                      Visual CO PDF
                    </button>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-rev-co-xlsx"
                      title={tr("ai.revCoXlsxTitle")}
                      onClick={() => {
                        void exportRevisionChangeOrderXlsxBytes().then(async (bytes) => {
                          if (!bytes) return;
                          const dest = await pickSaveAnyFile("addendum-change-order.xlsx");
                          if (dest) {
                            await writeFileBytes(dest, bytes);
                            flashCiteNotice("Exported Change-Order Delta spreadsheet workbook (.xlsx).");
                          } else if (typeof document !== "undefined") {
                            const blob = new Blob([bytes.buffer as ArrayBuffer], {
                              type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = "addendum-change-order.xlsx";
                            a.click();
                            URL.revokeObjectURL(url);
                            flashCiteNotice("Downloaded Change-Order Delta spreadsheet workbook (.xlsx).");
                          }
                        });
                      }}
                    >
                      CO .xlsx
                    </button>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      title={tr("ai.copyTitle")}
                      onClick={() => {
                        void navigator.clipboard?.writeText(revisionImpactMd);
                        setRevCopied(true);
                        setTimeout(() => setRevCopied(false), 1500);
                      }}
                    >
                      {revCopied ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <div className="pnl-btnrow pnl-btnrow--wrap">
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-addendum-pub-planroom"
                      title={tr("ai.addendumPubPlanroomTitle")}
                      onClick={() => void broadcastAddendumToPlanroomAction().then((r) => flashCiteNotice(r.message))}
                    >
                      Plan Room
                    </button>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-addendum-pub-record"
                      title={tr("ai.addendumPubRecordTitle")}
                      onClick={() => void broadcastAddendumToRecordAction().then((r) => flashCiteNotice(r.message))}
                    >
                      Record RFIs
                    </button>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-addendum-pub-sequence"
                      title={tr("ai.addendumPubSequenceTitle")}
                      onClick={() => void broadcastAddendumToSequenceAction().then((r) => flashCiteNotice(r.message))}
                    >
                      Sequence
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <p className="hint">
                Intersects Compare/addendum clouds with takeoffs to report impacted items, cost deltas, and Suite broadcasts.
              </p>
            )}
          </div>
          )}

          {/* 6. Assemblies Builder & Auto-Assign Card */}
          {showStage("bim5d6d") && (
          <div data-testid="ai-takeoff-assemblies-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Assemblies</span>
              {assemblyProposals.length > 0 && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  data-testid="ai-asm-dismiss-btn"
                  aria-label={tr("ai.asmDismissAria")}
                  onClick={clearAssemblyProposals}
                >
                  ×
                </button>
              )}
            </div>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-asm-extract-btn"
                disabled={!hasDoc || running}
                title={tr("ai.asmExtractTitle")}
                onClick={() => void runAssemblyExtract()}
              >
                Extract / Parse
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-asm-assign-btn"
                disabled={!hasDoc || running}
                title={tr("ai.asmAssignTitle")}
                onClick={() => void autoAssignAssembliesToMarkups()}
              >
                Auto-Assign
              </button>
            </div>
            {assemblyProposals.length > 0 ? (
              <div data-testid="ai-asm-proposals" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <strong style={{ fontSize: "0.9em" }}>
                  Proposed ({asmChecked.size}/{assemblyProposals.length})
                </strong>
                {assemblyProposals.map((p, idx) => (
                  <label key={`${p.id}-${idx}`} className="pnl-row-wrap">
                    <input
                      type="checkbox"
                      checked={asmChecked.has(idx)}
                      onChange={(ev) => {
                        setAsmChecked((prev) => {
                          const next = new Set(prev);
                          if (ev.target.checked) next.add(idx);
                          else next.delete(idx);
                          return next;
                        });
                      }}
                    />
                    <span style={{ flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere" }}>{p.name}</span>
                    <span className="hint">{p.components.length} comp</span>
                  </label>
                ))}
                <div className="pnl-btnrow">
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    data-testid="ai-asm-save-btn"
                    disabled={asmChecked.size === 0}
                    onClick={() => saveAssemblyProposalsToLibrary([...asmChecked])}
                  >
                    Save to Library
                  </button>
                </div>
              </div>
            ) : (
              <div className="pnl-row-wrap">
                <p className="hint" style={{ flex: "1 1 auto", minWidth: 0 }}>
                  Extract wall-type assemblies from AI or auto-assign library assemblies offline.
                </p>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  disabled={!hasDoc || running}
                  title={tr("ai.cropRegionTitle")}
                  onClick={startRegionCapture}
                >
                  Crop Detail
                </button>
              </div>
            )}
          </div>
          )}

          {/* 7. Legend -> My Tools & Auto-Count Card */}
          {showStage("autoTakeoff") && (
          <div data-testid="ai-takeoff-legend-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Legend &amp; Auto-Count</span>
              {(legendProposals.length > 0 || legendCountQueue.length > 0) && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  data-testid="ai-legend-dismiss-btn"
                  aria-label={tr("ai.legendDismissAria")}
                  onClick={() => {
                    clearLegendProposals();
                    clearLegendCountQueue();
                  }}
                >
                  ×
                </button>
              )}
            </div>
            <div className="pnl-btnrow">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-legend-tools-btn"
                disabled={!hasDoc || running}
                title={tr("ai.legendToolsTitle")}
                onClick={() => void runLegendToolExtract()}
              >
                Extract / Parse Legend
              </button>
            </div>
            {legendProposals.length > 0 ? (
              <div data-testid="ai-legend-proposals" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <strong style={{ fontSize: "0.9em" }}>
                  Legend Tools ({legendChecked.size}/{legendProposals.length})
                </strong>
                {legendProposals.map((p, idx) => (
                  <label key={`${p.symbolName}-${idx}`} className="pnl-row-wrap">
                    <input
                      type="checkbox"
                      checked={legendChecked.has(idx)}
                      onChange={(ev) => {
                        setLegendChecked((prev) => {
                          const next = new Set(prev);
                          if (ev.target.checked) next.add(idx);
                          else next.delete(idx);
                          return next;
                        });
                      }}
                    />
                    <span style={{ flex: "1 1 auto" }}>{p.symbolName}</span>
                    <span className="hint">{p.measureType}</span>
                  </label>
                ))}
                <div className="pnl-btnrow">
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    data-testid="ai-legend-apply-btn"
                    disabled={legendChecked.size === 0}
                    onClick={() => applyLegendProposalsToMyTools([...legendChecked])}
                  >
                    Add Selected to My Tools
                  </button>
                </div>
              </div>
            ) : (
              <p className="hint">
                Parses JSON legend proposals from the latest AI reply, or drafts a prompt in Chat.
              </p>
            )}
            {legendCountQueue.length > 0 && (
              <div
                data-testid="ai-legend-autocount"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 5,
                  paddingTop: 6,
                  marginTop: 4,
                  borderTop: "1px solid var(--border)",
                  minWidth: 0,
                }}
              >
                <strong style={{ fontSize: "0.88em" }}>
                  Auto-Count Queue ({sampledQueueCount}/{legendCountQueue.length} sampled)
                </strong>
                {legendCountQueue.map((q) => (
                  <div
                    key={q.key}
                    className="pnl-row-wrap"
                    style={{ minWidth: 0 }}
                  >
                    {q.previewDataUrl ? (
                      <img
                        src={q.previewDataUrl}
                        alt={q.symbolName}
                        style={{ width: 24, height: 18, objectFit: "cover", borderRadius: 2, border: "1px solid var(--border)", flex: "0 0 auto" }}
                      />
                    ) : (
                      <span
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: 2,
                          background: q.color,
                          flex: "0 0 auto",
                        }}
                      />
                    )}
                    <span style={{ flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere", fontSize: "0.86em" }}>
                      {q.symbolName}{q.code ? ` (${q.code})` : ""}
                    </span>
                    <button
                      type="button"
                      className={`pnl-btn2 pnl-btn2--sm${pendingLegendSampleKey === q.key ? " active" : ""}`}
                      data-testid="ai-legend-sample-btn"
                      title={tr("ai.legendSampleTitle")}
                      onClick={() => startLegendSymbolSample(q.key)}
                    >
                      {pendingLegendSampleKey === q.key ? "Sampling…" : q.sampled ? "Re-sample" : "Sample"}
                    </button>
                  </div>
                ))}
                <div className="pnl-btnrow pnl-btnrow--wrap">
                  <button
                    type="button"
                    className="pnl-btn2"
                    data-testid="ai-legend-autocrop"
                    title={tr("ai.legendAutoCropTitle")}
                    disabled={!hasDoc || legendCountBusy}
                    onClick={() => {
                      void autoCropLegendIcons().then((n) => {
                        flashCiteNotice(
                          n > 0
                            ? `Auto-cropped ${n} legend icon${n === 1 ? "" : "s"}.`
                            : "No unsampled legend rows matched text on this sheet.",
                        );
                      });
                    }}
                  >
                    Auto-Crop Icons
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2"
                    data-testid="ai-legend-scan-btn"
                    title={tr("ai.legendScanTitle")}
                    disabled={!hasDoc || legendCountBusy || sampledQueueCount === 0}
                    onClick={() => void runLegendBatchAutoCount()}
                  >
                    {legendCountBusy ? "Scanning…" : "Scan Sheets"}
                  </button>
                </div>
                {legendCountHits.length > 0 && (
                  <div className="pnl-btnrow pnl-btnrow--wrap">
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-legend-verify-btn"
                      title={tr("ai.legendVerifyTitle")}
                      disabled={blocked || running}
                      onClick={() => void verifyLegendAutoCountWithVision()}
                    >
                      Vision Verify
                    </button>
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      data-testid="ai-legend-place-btn"
                      disabled={legendHitSummary.kept.length === 0}
                      onClick={() => {
                        const placed = placeLegendAutoCountHits();
                        if (placed > 0) flashCiteNotice(`Placed ${placed} auto-count markup${placed === 1 ? "" : "s"}.`);
                      }}
                    >
                      Place Counts ({legendHitSummary.kept.length})
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
          )}

          {/* 8. Full-Floor Auto-Room & Wall Takeoff Card (Track 1 & Track 2) */}
          {showStage("autoTakeoff") && (
          <div data-testid="ai-auto-room-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Auto-Room &amp; Wall Takeoff</span>
              {autoRoomProposals.length > 0 && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  aria-label={tr("ai.autoRoomDismissAria")}
                  onClick={clearAutoRoomProposals}
                >
                  ×
                </button>
              )}
            </div>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <span style={{ flex: "1 1 92px", minWidth: 82 }}>
                <Select
                  className="pnl-input"
                  ariaLabel="Doorway gap-close sensitivity"
                  value={String(autoRoomGapClose)}
                  onChange={(v) => setAutoRoomGapClose((Number(v) === 7 ? 7 : Number(v) === 4 ? 4 : 2) as 2 | 4 | 7)}
                  options={[
                    { value: "2", label: "Gap: Tight (2px)" },
                    { value: "4", label: "Gap: Std (4px)" },
                    { value: "7", label: "Gap: Wide (7px)" },
                  ]}
                />
              </span>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-auto-room-scan"
                disabled={!hasDoc || autoRoomBusy}
                title={tr("ai.autoRoomScanTitle")}
                onClick={() => void scanAutoRooms()}
              >
                {autoRoomBusy ? "Scanning Rooms…" : "Scan Floor Plan Rooms"}
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-finish-schedule-apply"
                disabled={!hasDoc}
                title={tr("ai.finishScheduleApplyTitle")}
                onClick={() => {
                  void runScheduleDrivenRoomTakeoff().then((r) => {
                    flashCiteNotice(`Matched ${r.roomsMatched} room${r.roomsMatched === 1 ? "" : "s"}, created ${r.markupsCreated} finish takeoff${r.markupsCreated === 1 ? "" : "s"}.`);
                  });
                }}
              >
                Apply Finish Schedule
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-typical-detect-btn"
                disabled={!hasDoc}
                title={tr("ai.typicalDetectTitle")}
                onClick={() => {
                  void scanTypicalMultipliers().then((n) => {
                    flashCiteNotice(
                      n > 0
                        ? `Detected ${n} Typical-Floor / Unit multiplier${n === 1 ? "" : "s"}.`
                        : "No Typical-Floor or repeating Unit-Type multipliers detected.",
                    );
                  });
                }}
              >
                Detect Typical ×
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-trace-wall-partitions-btn"
                disabled={!hasDoc}
                title="Detect parallel double-line interior wall partitions, snap to centerline, and match P1/W2/1-HR tags"
                onClick={() => {
                  void runInteriorWallPartitionTakeoff().then((r) => {
                    flashCiteNotice(
                      r.created > 0
                        ? `Traced ${r.created} wall partition(s) (${Math.round(r.totalLf)} LF).`
                        : "No double-line wall partitions detected on this sheet.",
                    );
                  });
                }}
              >
                Trace Wall Partitions
              </button>
            </div>
            {scheduleTakeoffMd && (
              <AiMarkdown
                text={scheduleTakeoffMd}
                onCite={handleCite}
                onClear={() => clearTradeResult("scheduleFinish")}
              />
            )}
            {typicalMultipliers.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 4, borderTop: "1px solid var(--border)" }}>
                <div className="pnl-subhead">
                  <span>Typical Floors &amp; Units</span>
                  <button type="button" className="pnl-head-btn" onClick={clearTypicalMultipliers}>×</button>
                </div>
                {typicalMultipliers.slice(0, 8).map((tm) => (
                  <div key={tm.id} className="pnl-row-wrap" style={{ fontSize: "0.84em", minWidth: 0 }}>
                    <span style={{ flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere" }}>{tm.label}</span>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 3, flex: "0 0 64px" }}>
                      <span>×</span>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        className="pnl-input"
                        aria-label={tr("ai.typicalMultAria")}
                        value={tm.multiplier}
                        onChange={(e) => setTypicalMultiplierValue(tm.id, Number(e.target.value))}
                      />
                    </label>
                  </div>
                ))}
                <div className="pnl-btnrow">
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    data-testid="ai-typical-apply-btn"
                    title={tr("ai.typicalApplyTitle")}
                    onClick={() => {
                      applyTypicalMultipliers();
                      flashCiteNotice("Applied Typical-Floor / Unit multipliers to takeoff markups.");
                    }}
                  >
                    Apply × Multipliers
                  </button>
                </div>
              </div>
            )}
            {autoRoomProposals.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div className="pnl-row-wrap" style={{ fontSize: "0.85em" }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <input type="checkbox" checked={autoRoomSpaces} onChange={(e) => setAutoRoomSpaces(e.target.checked)} />
                    Spaces
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <input type="checkbox" checked={autoRoomAreas} onChange={(e) => setAutoRoomAreas(e.target.checked)} />
                    Floor Area
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <input type="checkbox" checked={autoRoomWalls} onChange={(e) => setAutoRoomWalls(e.target.checked)} />
                    Walls (LF)
                  </label>
                </div>
                <div className="pnl-row-wrap">
                  <button type="button" className="ai-chip" onClick={() => selectAutoRoomProposalsMode("named")}>
                    Named Only
                  </button>
                  <button type="button" className="ai-chip" onClick={() => selectAutoRoomProposalsMode("all")}>
                    All ({autoRoomProposals.length})
                  </button>
                  <button type="button" className="ai-chip" onClick={() => selectAutoRoomProposalsMode("none")}>
                    None
                  </button>
                </div>
                {autoRoomProposals.slice(0, 12).map((rm) => (
                  <label
                    key={rm.id}
                    className="pnl-row-wrap"
                    style={{ fontSize: "0.84em", minWidth: 0, cursor: "pointer" }}
                    onMouseEnter={() => setHoveredAutoRoomId(rm.id)}
                    onMouseLeave={() => setHoveredAutoRoomId(null)}
                  >
                    <input
                      type="checkbox"
                      checked={rm.selected}
                      onChange={() => toggleAutoRoomProposal(rm.id)}
                    />
                    <span style={{ flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere" }}>
                      <strong>{rm.name}</strong> · {rm.areaLabel} · {rm.perimeterLabel}
                    </span>
                  </label>
                ))}
                <div className="pnl-btnrow pnl-btnrow--wrap">
                  <button
                    type="button"
                    className="pnl-btn2"
                    data-testid="ai-auto-room-merge"
                    title={tr("ai.autoRoomMergeTitle")}
                    disabled={autoRoomProposals.filter((r) => r.selected).length < 2}
                    onClick={() => void mergeCheckedAutoRooms()}
                  >
                    Merge Checked
                  </button>
                  <button
                    type="button"
                    className="pnl-btn"
                    data-testid="ai-auto-room-apply"
                    disabled={!autoRoomProposals.some((r) => r.selected) || (!autoRoomSpaces && !autoRoomAreas && !autoRoomWalls)}
                    onClick={() => {
                      const out = applyAutoRooms({
                        createSpaces: autoRoomSpaces,
                        createAreas: autoRoomAreas,
                        createWalls: autoRoomWalls,
                        deductOpenings: true,
                      });
                      flashCiteNotice(`Created ${out.spaces} space${out.spaces === 1 ? "" : "s"} & ${out.markups} markup${out.markups === 1 ? "" : "s"}.`);
                    }}
                  >
                    Apply ({autoRoomProposals.filter((r) => r.selected).length})
                  </button>
                </div>
              </div>
            ) : (
              <p className="hint">
                Segments enclosed floor-plan rooms offline, auto-names from interior text, and builds Spaces, Area SF, and Wall LF.
              </p>
            )}
          </div>
          )}

          {/* 9. 2D / 3D BIM Reconciliation & 5D Bid Workbook Card (Track 3) */}
          {showStage("bim5d6d") && (
          <div data-testid="ai-bim-5d-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>2D / 3D &amp; 5D Bid Workbook</span>
              {bimReconcile && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  aria-label={tr("ai.bimReconcileDismissAria")}
                  onClick={clearBimReconcile}
                >
                  ×
                </button>
              )}
            </div>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-bim-reconcile-run"
                disabled={!hasDoc}
                title={tr("ai.bimReconcileTitle")}
                onClick={() => void runBimReconcile()}
              >
                Reconcile 2D / 3D
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-generate-scope"
                disabled={!hasDoc}
                title={tr("ai.generateScopeTitle")}
                onClick={() => void generateScopeProposalInChat()}
              >
                Scope Proposal
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-open-est-bench-sov"
                disabled={!hasDoc}
                title="Open full-width Estimating & Bid-Leveling Bench (5D SOV, Alternates, OH&P, Retainage)"
                onClick={() => openEstimatingBench("sov")}
              >
                Open Estimating Bench
              </button>
            </div>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-export-sov-xlsx"
                disabled={!hasDoc}
                title={tr("ai.exportSovXlsxTitle")}
                onClick={() => {
                  void exportAiaSovXlsxBytes().then(async (bytes) => {
                    if (!bytes) return;
                    const dest = await pickSaveAnyFile("aia-g702-g703-sov.xlsx");
                    if (dest) {
                      await writeFileBytes(dest, bytes);
                      flashCiteNotice("Exported 3-tab AIA G702/G703 spreadsheet (.xlsx).");
                    } else if (typeof document !== "undefined") {
                      const blob = new Blob([bytes.buffer as ArrayBuffer], {
                        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = "aia-g702-g703-sov.xlsx";
                      a.click();
                      URL.revokeObjectURL(url);
                      flashCiteNotice("Downloaded AIA G702/G703 spreadsheet (.xlsx).");
                    }
                  });
                }}
              >
                G702/G703 .xlsx
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-export-sov-csv"
                disabled={!hasDoc}
                title={tr("ai.exportSovTitle")}
                onClick={() => {
                  void exportAiaSovCsvText().then((csv) => {
                    if (csv) void saveTextViaPicker("aia-g703-sov.csv", "csv", csv, "text/csv");
                  });
                }}
              >
                G703 SOV CSV
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-sync-sequence-sov"
                disabled={!hasDoc}
                title={tr("ai.syncSequenceSovTitle")}
                onClick={() => void syncSovToSequence().then((r) => flashCiteNotice(r.message))}
              >
                Sync Sequence SOV
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-pull-sequence-rates"
                title={tr("ai.pullSequenceRatesTitle")}
                onClick={() => void pullRateBookFromSequence().then((r) => flashCiteNotice(r.message))}
              >
                Pull Sequence Rates
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-pull-sequence-payapp"
                disabled={!hasDoc}
                title={tr("ai.pullSequencePayAppTitle")}
                onClick={() => void pullPayAppFromSequence().then((r) => flashCiteNotice(r.message))}
              >
                Pull Pay-App
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-export-takeoff-plan-pdf"
                disabled={!hasDoc}
                title={tr("ai.exportTakeoffPlanPdfTitle")}
                onClick={() => {
                  void exportTradeTakeoffPlanPdfBytes().then(async (res) => {
                    if (!res) return;
                    const dest = await pickSaveAnyFile(res.filename);
                    if (dest) {
                      await writeFileBytes(dest, res.pdfBytes);
                      flashCiteNotice(`Exported Takeoff Plan PDF (${res.stampedSheetCount} sheet${res.stampedSheetCount === 1 ? "" : "s"}, ${res.legendRowCount} legend rows).`);
                    } else if (typeof document !== "undefined") {
                      const blob = new Blob([res.pdfBytes.buffer as ArrayBuffer], { type: "application/pdf" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = res.filename;
                      a.click();
                      URL.revokeObjectURL(url);
                      flashCiteNotice(`Downloaded Takeoff Plan PDF (${res.stampedSheetCount} sheet${res.stampedSheetCount === 1 ? "" : "s"}).`);
                    }
                  });
                }}
              >
                Takeoff Plan PDF
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-carbon-6d-run"
                disabled={!hasDoc}
                title={tr("ai.carbon6dRunTitle")}
                onClick={() => void runCarbon6dRollup().then((r) => flashCiteNotice(`6D Embodied Carbon: ${r.totalTCo2e.toFixed(2)} tCO2e.`))}
              >
                6D Carbon Audit
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-carbon-6d-xlsx"
                disabled={!hasDoc}
                title={tr("ai.carbon6dXlsxTitle")}
                onClick={() => {
                  void exportCarbon6dXlsxBytes().then(async (bytes) => {
                    if (!bytes) return;
                    const dest = await pickSaveAnyFile("uniformat-6d-carbon.xlsx");
                    if (dest) {
                      await writeFileBytes(dest, bytes);
                      flashCiteNotice("Exported UNIFORMAT II 6D Carbon spreadsheet workbook (.xlsx).");
                    } else if (typeof document !== "undefined") {
                      const blob = new Blob([bytes.buffer as ArrayBuffer], {
                        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = "uniformat-6d-carbon.xlsx";
                      a.click();
                      URL.revokeObjectURL(url);
                      flashCiteNotice("Downloaded UNIFORMAT II 6D Carbon spreadsheet workbook (.xlsx).");
                    }
                  });
                }}
              >
                6D Carbon .xlsx
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-sync-sequence-6d"
                disabled={!hasDoc}
                title={tr("ai.syncSequence6dTitle")}
                onClick={() => void syncCarbon6dToSequence().then((r) => flashCiteNotice(r.message))}
              >
                Sync 6D Sequence
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-set-master-xlsx"
                disabled={!hasDoc}
                title={tr("ai.setMasterXlsxTitle")}
                onClick={() => {
                  void exportSetMaster5dXlsxBytes().then(async (res) => {
                    if (!res) return;
                    const dest = await pickSaveAnyFile(res.filename);
                    if (dest) {
                      await writeFileBytes(dest, res.bytes);
                      flashCiteNotice(`Exported Set Master 5D/6D workbook (${res.docCount} PDF${res.docCount === 1 ? "" : "s"}).`);
                    } else if (typeof document !== "undefined") {
                      const blob = new Blob([res.bytes.buffer as ArrayBuffer], {
                        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = res.filename;
                      a.click();
                      URL.revokeObjectURL(url);
                      flashCiteNotice(`Downloaded Set Master 5D/6D workbook (${res.docCount} PDFs).`);
                    }
                  });
                }}
              >
                Set Master .xlsx
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-precon-turnover-zip"
                disabled={!hasDoc}
                title={tr("ai.preconTurnoverZipTitle")}
                onClick={() => {
                  void exportPreconTurnoverZipBytes().then(async (res) => {
                    if (!res) return;
                    const dest = await pickSaveAnyFile(res.filename);
                    if (dest) {
                      await writeFileBytes(dest, res.zipBytes);
                      flashCiteNotice(`Exported Precon Turnover .zip (${res.fileCount} deliverables).`);
                    } else if (typeof document !== "undefined") {
                      const blob = new Blob([res.zipBytes.buffer as ArrayBuffer], { type: "application/zip" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = res.filename;
                      a.click();
                      URL.revokeObjectURL(url);
                      flashCiteNotice(`Downloaded Precon Turnover .zip (${res.fileCount} deliverables).`);
                    }
                  });
                }}
              >
                Turnover .zip
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-alternates-room-pivot"
                disabled={!hasDoc}
                title="Compare Base Bid vs. Add/Deduct Alternates and Cost by Room / Space"
                onClick={() => {
                  void runAlternatesAndRoomPivot().then((r) => {
                    flashCiteNotice(`Base/Alternates (${r.alternates}) & ${r.rooms} room${r.rooms === 1 ? "" : "s"} rolled up.`);
                  });
                }}
              >
                Alternates &amp; Rooms
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-submittal-register-btn"
                disabled={!hasDoc}
                title="Extract CSI MasterFormat Submittal Register from spec & sheet notes"
                onClick={() => {
                  void runExtractSubmittalRegister().then((r) => {
                    flashCiteNotice(`Extracted ${r.sections} CSI submittal section${r.sections === 1 ? "" : "s"} across ${r.divisions} division${r.divisions === 1 ? "" : "s"}.`);
                  });
                }}
              >
                Submittal Register
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-submittal-sync-seq"
                disabled={!hasDoc}
                title="Push extracted CSI Submittal Register to Amalgative Sequence"
                onClick={() => void syncSubmittalRegisterToSequence().then((r) => flashCiteNotice(r.message))}
              >
                Submittals → Sequence
              </button>
            </div>
            <div className="pnl-row-wrap" style={{ fontSize: "0.84em" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <input
                  type="checkbox"
                  checked={lowCarbonAlternate}
                  onChange={(e) => setLowCarbonAlternate(e.target.checked)}
                />
                Low-Carbon Alternate (High-SCM / Recycled Steel)
              </label>
            </div>
            {carbon6dMd && (
              <AiMarkdown text={carbon6dMd} onCite={handleCite} onClear={() => clearTradeResult("carbon6d")} />
            )}
            {alternatesRoomPivotMd && (
              <AiMarkdown text={alternatesRoomPivotMd} onCite={handleCite} onClear={() => clearTradeResult("alternates")} />
            )}
            {submittalRegisterMd && (
              <AiMarkdown text={submittalRegisterMd} onCite={handleCite} onClear={() => clearTradeResult("submittals")} />
            )}
            {/* Field Progress Walk & Pay-App % Complete Loop (Track 4) */}
            <div
              data-testid="ai-field-progress-row"
              style={{ paddingTop: 6, marginTop: 4, borderTop: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 4 }}
            >
              <div className="pnl-subhead">
                <span>Field Progress Walk (% Complete)</span>
              </div>
              <div className="pnl-row-wrap" style={{ fontSize: "0.84em" }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: "1 1 76px", minWidth: 68 }}>
                  <span>%</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    className="pnl-input"
                    data-testid="ai-field-pct-input"
                    aria-label={tr("ai.fieldPctAria")}
                    value={fieldProgressPct}
                    onChange={(e) => setFieldProgressInput({ pct: Number(e.target.value) })}
                  />
                </label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: "1 1 96px", minWidth: 86 }}>
                  <span>Stored $</span>
                  <input
                    type="number"
                    min={0}
                    className="pnl-input"
                    data-testid="ai-field-stored-input"
                    aria-label={tr("ai.fieldStoredAria")}
                    value={fieldStoredMaterials}
                    onChange={(e) => setFieldProgressInput({ stored: Number(e.target.value) })}
                  />
                </label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: "0 1 72px", minWidth: 62 }}>
                  <span>CSI</span>
                  <input
                    type="text"
                    className="pnl-input"
                    data-testid="ai-field-csi-input"
                    aria-label={tr("ai.fieldCsiAria")}
                    value={fieldCsiDivision}
                    onChange={(e) => setFieldProgressInput({ csi: e.target.value })}
                  />
                </label>
              </div>
              <div className="pnl-btnrow pnl-btnrow--wrap">
                <button
                  type="button"
                  className="pnl-btn2"
                  data-testid="ai-field-tag-sel"
                  disabled={!hasDoc || selectedIds.length === 0}
                  title={tr("ai.fieldTagSelTitle")}
                  onClick={() => {
                    const n = applyFieldProgressToSelection();
                    if (n > 0) flashCiteNotice(`Tagged ${n} markup${n === 1 ? "" : "s"} at ${fieldProgressPct}% complete.`);
                  }}
                >
                  Tag Selected %
                </button>
                <button
                  type="button"
                  className="pnl-btn2"
                  data-testid="ai-field-photo-pin"
                  disabled={!hasDoc}
                  title={tr("ai.fieldPhotoPinTitle")}
                  onClick={() => {
                    if (placeFieldProgressPin()) flashCiteNotice(`Placed ${fieldProgressPct}% Field Progress Photo Pin.`);
                  }}
                >
                  Place Photo Pin
                </button>
              </div>
            </div>

            {bimReconcile && bimReconcileMd ? (
              <>
                <div className="pnl-row-wrap">
                  <span className="ai-spec-matrix-chip ai-spec-matrix-chip--pass">
                    {bimReconcile.matchedCount} MATCHED
                  </span>
                  {bimReconcile.varianceCount > 0 && (
                    <span className="ai-spec-sev ai-spec-sev--warning">{bimReconcile.varianceCount} variance</span>
                  )}
                  {bimReconcile.bimOnlyCount > 0 && (
                    <span className="ai-spec-sev ai-spec-sev--info">{bimReconcile.bimOnlyCount} 3D-only</span>
                  )}
                </div>
                <AiMarkdown text={bimReconcileMd} onCite={handleCite} />
                {bimReconcile.rows.length > 0 && (
                  <div className="pnl-btnrow pnl-btnrow--wrap">
                    {bimReconcile.rows.slice(0, 6).map((row) => (
                      <button
                        key={row.key}
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        data-testid="ai-bim-reconcile-isolate"
                        title={tr("ai.bimIsolateRowTitle")}
                        onClick={() => {
                          const res = isolateBimReconcileRow(row.key);
                          flashCiteNotice(
                            `Isolated ${row.category}: ${res.markups} 2D markup${res.markups === 1 ? "" : "s"}${res.focused3d ? " + 3D BIM focus" : ""}.`,
                          );
                        }}
                      >
                        Isolate: {row.category}
                      </button>
                    ))}
                  </div>
                )}
                <div style={{ paddingTop: 4, borderTop: "1px solid var(--border)" }}>
                  <div className="pnl-btnrow pnl-btnrow--wrap">
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      title={tr("ai.exportCsvTitle")}
                      onClick={() => {
                        void exportBimReconcileCsvText().then((csv) => {
                          if (csv) void saveTextViaPicker("bim-2d-3d-reconcile.csv", "csv", csv, "text/csv");
                        });
                      }}
                    >
                      Export CSV
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <p className="hint">
                Compare 2D sheet takeoff against loaded 3D BIM/IFC quantities, export formula-driven AIA G702/G703 .xlsx, or draft Scope Clarifications.
              </p>
            )}
          </div>
          )}

          {/* 10. Vector-Native Auto-Trace Takeoff Card (Leapfrog v2 Track 1) */}
          {showStage("autoTakeoff") && (
          <div data-testid="ai-vector-trace-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Vector Auto-Trace</span>
              {vectorTraceCandidates.length > 0 && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  aria-label={tr("ai.vectorTraceDismissAria")}
                  onClick={clearVectorTraceCandidates}
                >
                  ×
                </button>
              )}
            </div>
            <div className="pnl-row-wrap">
              <span data-testid="ai-vector-trace-mode">
                <Select<"auto" | "polylength" | "area">
                  className="pnl-input"
                  ariaLabel={tr("ai.vectorTraceModeAria")}
                  value={vectorTraceMode}
                  onChange={setVectorTraceMode}
                  options={[
                    { value: "auto", label: "Mode: Auto" },
                    { value: "polylength", label: "Mode: Polylength" },
                    { value: "area", label: "Mode: Area" },
                  ]}
                />
              </span>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-vector-trace-scan"
                disabled={!hasDoc || vectorTraceBusy}
                title={tr("ai.vectorTraceScanTitle")}
                onClick={() => void scanVectorTraceCandidates()}
              >
                {vectorTraceBusy ? "Tracing…" : "Scan Vector Runs"}
              </button>
              <span style={{ flex: "1 1 92px", minWidth: 82 }}>
                <Select
                  className="pnl-input"
                  ariaLabel="Callout trade filter"
                  value={calloutVectorFilter}
                  onChange={(v) =>
                    setCalloutVectorFilter(
                      v as "all" | "structural-steel" | "mep-duct" | "mep-pipe" | "roof-slope",
                    )
                  }
                  options={[
                    { value: "all", label: "Callouts: All" },
                    { value: "structural-steel", label: "Steel (W/HSS)" },
                    { value: "mep-duct", label: "HVAC Ducts" },
                    { value: "mep-pipe", label: "Pipes" },
                    { value: "roof-slope", label: "Roof Slopes" },
                  ]}
                />
              </span>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-callout-vector-btn"
                disabled={!hasDoc || vectorTraceBusy}
                title="Snap structural steel (W/HSS), MEP duct/pipe, and roof slope callouts directly to underlying CAD vectors"
                onClick={() => {
                  void autoTraceFromCallouts().then((r) => {
                    flashCiteNotice(`Auto-traced ${r.created} markup${r.created === 1 ? "" : "s"} from CAD callouts.`);
                    tradeResultsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                  });
                }}
              >
                Auto-Trace Callouts
              </button>
              <button
                type="button"
                className={vectorTraceArmed ? "pnl-btn" : "pnl-btn2"}
                data-testid="ai-vector-trace-pick"
                disabled={!hasDoc}
                title={tr("ai.vectorTracePickTitle")}
                onClick={() => setVectorTraceArmed(!vectorTraceArmed)}
              >
                {vectorTraceArmed ? "Picking on Sheet" : "Pick on Sheet"}
              </button>
            </div>
            <details className="pnl-collapsible" open>
              <summary className="pnl-subhead">Specialty Trade Analyzers</summary>
              <div className="pnl-btnrow pnl-btnrow--wrap">
                <button
                  type="button"
                  className="pnl-btn2"
                  data-testid="ai-schedule-autocount-btn"
                  disabled={!hasDoc}
                  title="Auto-count Door, Plumbing Fixture, and Mechanical Equipment schedule tags across the active floor plan"
                  onClick={() => {
                    void runScheduleEquipmentAutoCount().then((r) => {
                      flashCiteNotice(`Auto-counted ${r.placed} tag${r.placed === 1 ? "" : "s"} across ${r.tagTypes} schedule type${r.tagTypes === 1 ? "" : "s"}.`);
                      tradeResultsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    });
                  }}
                >
                  Count Schedule Tags
                </button>
                <button
                  type="button"
                  className="pnl-btn2"
                  data-testid="ai-mep-detect-btn"
                  disabled={!hasDoc}
                  title={tr("ai.mepDetectTitle")}
                  onClick={() => {
                    void detectMepFittingsAndRisers().then((r) => {
                      flashCiteNotice(`Detected ${r.fittings} MEP fitting${r.fittings === 1 ? "" : "s"} & ${r.risers} riser${r.risers === 1 ? "" : "s"}.`);
                      tradeResultsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    });
                  }}
                >
                  MEP Fittings &amp; Risers
                </button>
                <button
                  type="button"
                  className="pnl-btn2"
                  data-testid="ai-earthwork-slope-btn"
                  disabled={!hasDoc}
                  title={tr("ai.earthworkSlopeTitle")}
                  onClick={() => {
                    void runEarthworkAndSlopeTakeoff().then((r) => {
                      flashCiteNotice(`Analyzed ${r.earthworkZones} grading zone${r.earthworkZones === 1 ? "" : "s"} & ${r.slopedRoofs} pitched roof${r.slopedRoofs === 1 ? "" : "s"}.`);
                      tradeResultsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    });
                  }}
                >
                  Cut/Fill &amp; Roof Slope
                </button>
                <button
                  type="button"
                  className="pnl-btn2"
                  data-testid="ai-structural-takeoff-btn"
                  disabled={!hasDoc}
                  title={tr("ai.structuralTakeoffTitle")}
                  onClick={() => {
                    void runStructuralTakeoff().then((r) => {
                      flashCiteNotice(`Structural: ${r.concreteCy.toFixed(1)} CY, ${r.rebarTons.toFixed(2)} T rebar, ${r.steelTons.toFixed(2)} T steel.`);
                      tradeResultsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    });
                  }}
                >
                  Concrete / Rebar / Steel
                </button>
                <button
                  type="button"
                  className="pnl-btn2"
                  data-testid="ai-elevation-siding-btn"
                  disabled={!hasDoc}
                  title="Trace exterior building elevation cladding envelopes, subtract window/door cutouts, and measure flashing trim LF"
                  onClick={() => {
                    void runExteriorElevationTakeoff().then((r) => {
                      flashCiteNotice(`Elevation: ${r.facades} facade(s), ${r.cutouts} cutouts, ${r.netSqFt.toFixed(0)} SF net cladding.`);
                      tradeResultsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    });
                  }}
                >
                  Exterior Siding / Elevation
                </button>
                <button
                  type="button"
                  className="pnl-btn2"
                  data-testid="ai-electrical-takeoff-btn"
                  disabled={!hasDoc}
                  title="Auto-count luminaires/panels/fire-alarm devices and trace branch conduit home-runs with wire-tick multipliers"
                  onClick={() => {
                    void runElectricalTakeoff().then((r) => {
                      flashCiteNotice(`Electrical: ${r.devices} devices, ${r.conduitRuns} runs, ${r.wireLf.toFixed(0)} LF wire.`);
                      tradeResultsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    });
                  }}
                >
                  Electrical &amp; Home-Runs
                </button>
                <button
                  type="button"
                  className="pnl-btn2"
                  data-testid="ai-plumbing-slope-btn"
                  disabled={!hasDoc}
                  title="Classify domestic CW/HW vs sloped gravity DWV sanitary/storm piping with fixture stub-out risers"
                  onClick={() => {
                    void runPlumbingSlopeTakeoff().then((r) => {
                      flashCiteNotice(`Plumbing: ${r.dwvRuns} DWV, ${r.domesticRuns} domestic (${r.totalPipeLf.toFixed(0)} LF).`);
                      tradeResultsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    });
                  }}
                >
                  Plumbing DWV &amp; Slope
                </button>
              </div>
            </details>
            {vectorTraceArmed && (
              <p className="hint">
                Click any CAD line or room on the sheet to trace · Shift+Click to branch · Esc to exit.
              </p>
            )}
            <div ref={tradeResultsRef}>
              {calloutVectorSummaryMd && (
                <AiMarkdown text={calloutVectorSummaryMd} onCite={handleCite} onClear={() => clearTradeResult("callout")} />
              )}
              {scheduleAutoCountMd && (
                <AiMarkdown text={scheduleAutoCountMd} onCite={handleCite} onClear={() => clearTradeResult("scheduleCount")} />
              )}
              {mepNetworkSummaryMd && (
                <AiMarkdown text={mepNetworkSummaryMd} onCite={handleCite} onClear={() => clearTradeResult("mep")} />
              )}
              {earthworkSummaryMd && (
                <AiMarkdown text={earthworkSummaryMd} onCite={handleCite} onClear={() => clearTradeResult("earthwork")} />
              )}
              {structuralSummaryMd && (
                <AiMarkdown text={structuralSummaryMd} onCite={handleCite} onClear={() => clearTradeResult("structural")} />
              )}
              {exteriorElevationSummaryMd && (
                <AiMarkdown text={exteriorElevationSummaryMd} onCite={handleCite} onClear={() => clearTradeResult("elevation")} />
              )}
              {electricalSummaryMd && (
                <AiMarkdown text={electricalSummaryMd} onCite={handleCite} onClear={() => clearTradeResult("electrical")} />
              )}
              {plumbingSlopeSummaryMd && (
                <AiMarkdown text={plumbingSlopeSummaryMd} onCite={handleCite} onClear={() => clearTradeResult("plumbingSlope")} />
              )}
            </div>
            {vectorTraceCandidates.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {vectorTraceCandidates.slice(0, 8).map((trc) => (
                  <div key={trc.id} className="pnl-row-wrap" style={{ fontSize: "0.84em", minWidth: 0 }}>
                    <span style={{ flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere" }}>
                      <strong>{trc.recommendedKind === "area" ? "Area" : "Run"}</strong> · {trc.label} ({trc.segmentCount} segs)
                    </span>
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="ai-vector-trace-apply"
                      onClick={() => {
                        if (applyVectorTraceCandidate(trc.id)) {
                          flashCiteNotice(`Placed auto-traced ${trc.recommendedKind} (${trc.label}).`);
                        }
                      }}
                    >
                      Place
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="hint">
                Follows connected CAD vector walls, pipes, ducts, and closed boundaries into calibrated Polylength or Area markups.
              </p>
            )}
          </div>
          )}

          {/* 11. Subcontractor Bid Leveling Matrix Card (Leapfrog v2 Track 3) */}
          {showStage("bidsRevs") && (
          <div data-testid="ai-bid-leveling-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Subcontractor Bid Leveling</span>
              {subQuotes.length > 0 && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  aria-label={tr("ai.bidLevelingDismissAria")}
                  onClick={clearSubQuotes}
                >
                  ×
                </button>
              )}
            </div>
            <input
              ref={subQuoteFileRef}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              data-testid="ai-sub-quote-input"
              onChange={(ev) => {
                const file = ev.target.files?.[0];
                ev.target.value = "";
                if (!file) return;
                const bidderName = file.name.replace(/\.csv$/i, "");
                void file.text().then(async (txt) => {
                  const ok = await importSubQuoteCsv(bidderName, txt);
                  flashCiteNotice(
                    ok
                      ? `Imported subcontractor quote "${bidderName}".`
                      : `No valid quote rows found in "${file.name}".`,
                  );
                });
              }}
            />
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-sub-quote-import"
                disabled={!hasDoc}
                title={tr("ai.subQuoteImportTitle")}
                onClick={() => subQuoteFileRef.current?.click()}
              >
                Import Sub CSV…
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-bid-leveling-xlsx"
                disabled={!hasDoc || !bidLeveling}
                title={tr("ai.bidLevelingXlsxTitle")}
                onClick={() => {
                  void exportBidLevelingXlsxBytes().then(async (bytes) => {
                    if (!bytes) return;
                    const dest = await pickSaveAnyFile("bid-leveling-matrix.xlsx");
                    if (dest) {
                      await writeFileBytes(dest, bytes);
                      flashCiteNotice("Exported Bid Leveling spreadsheet workbook (.xlsx).");
                    } else if (typeof document !== "undefined") {
                      const blob = new Blob([bytes.buffer as ArrayBuffer], {
                        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = "bid-leveling-matrix.xlsx";
                      a.click();
                      URL.revokeObjectURL(url);
                      flashCiteNotice("Downloaded Bid Leveling spreadsheet workbook (.xlsx).");
                    }
                  });
                }}
              >
                Leveling .xlsx
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-bid-leveling-sequence"
                disabled={!hasDoc || !bidLeveling}
                title={tr("ai.bidLevelingSequenceTitle")}
                onClick={() => void syncBidLevelingToSequence().then((r) => flashCiteNotice(r.message))}
              >
                Sync Sequence
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-open-est-bench-leveling"
                disabled={!hasDoc}
                title="Open full-width Bid Leveling & Estimating Bench"
                onClick={() => openEstimatingBench("leveling")}
              >
                Open Estimating Bench
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-pull-sequence-awards"
                disabled={!hasDoc}
                title={tr("ai.pullSequenceAwardsTitle")}
                onClick={() => void pullAwardsFromSequence().then((r) => flashCiteNotice(r.message))}
              >
                Pull Awards
              </button>
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-bid-invite-zip"
                disabled={!hasDoc}
                title={tr("ai.bidInviteZipTitle")}
                onClick={() => {
                  void exportTradeBidInviteZipBytes().then(async (res) => {
                    if (!res) return;
                    const dest = await pickSaveAnyFile(res.filename);
                    if (dest) {
                      await writeFileBytes(dest, res.zipBytes);
                      flashCiteNotice(`Exported Bid Invite .zip (${res.sheetCount} sheet${res.sheetCount === 1 ? "" : "s"}, ${res.lineCount} items).`);
                    } else if (typeof document !== "undefined") {
                      const blob = new Blob([res.zipBytes.buffer as ArrayBuffer], { type: "application/zip" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = res.filename;
                      a.click();
                      URL.revokeObjectURL(url);
                      flashCiteNotice(`Downloaded Bid Invite .zip (${res.sheetCount} sheet${res.sheetCount === 1 ? "" : "s"}).`);
                    }
                  });
                }}
              >
                Bid Invite .zip
              </button>
            </div>
            <div className="pnl-row-wrap" style={{ fontSize: "0.84em" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: "1 1 110px", minWidth: 96 }}>
                <span>Invite CSI</span>
                <input
                  type="text"
                  className="pnl-input"
                  data-testid="ai-bid-invite-csi"
                  value={bidInviteCsiFilter}
                  onChange={(e) => setBidInviteCsiFilter(e.target.value)}
                  placeholder="all or 09"
                />
              </label>
            </div>
            {subQuotes.length > 0 && (
              <div className="pnl-row-wrap" style={{ fontSize: "0.84em" }}>
                {subQuotes.map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    className="ai-chip"
                    title="Click to remove bidder quote"
                    onClick={() => void removeSubQuote(q.id)}
                  >
                    {q.bidderName} ({q.lines.length}) ×
                  </button>
                ))}
              </div>
            )}
            {bidLeveling && bidLevelingMd ? (
              <AiMarkdown text={bidLevelingMd} onCite={handleCite} />
            ) : (
              <p className="hint">
                Import 2–5 subcontractor CSV quotes against Redline&apos;s 5D baseline to flag scope gaps, &gt;15% outliers, and export a formula-driven .xlsx matrix.
              </p>
            )}
          </div>
          )}
          </div>
        </div>
      )}

      {activeTab === "qa" && (
        <div
          className="pnl-scroll"
          data-testid="ai-qa-tab"
          style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column" }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {/* Drawing Knowledge Graph & Callouts Card (Track 5) */}
          <div data-testid="ai-drawing-graph-card" style={CARD_STYLE}>
            <div className="pnl-subhead">
              <span>Drawing Knowledge Graph</span>
              {drawingGraph && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  aria-label={tr("ai.drawingGraphDismissAria")}
                  onClick={clearDrawingGraphQa}
                >
                  ×
                </button>
              )}
            </div>
            <div className="pnl-btnrow">
              <button
                type="button"
                className="pnl-btn2"
                data-testid="ai-drawing-graph-run"
                disabled={!hasDoc}
                title={tr("ai.drawingGraphRunTitle")}
                onClick={() => void runDrawingGraphQa()}
              >
                Scan Cross-Sheet Callouts
              </button>
            </div>
            {drawingGraph && drawingGraphMd ? (
              <>
                <div className="pnl-row-wrap">
                  <span className="ai-spec-sev ai-spec-sev--info">{drawingGraph.edges.length} links</span>
                  <span
                    className={
                      drawingGraph.deadCallouts.length > 0
                        ? "ai-spec-sev ai-spec-sev--warning"
                        : "ai-spec-matrix-chip ai-spec-matrix-chip--pass"
                    }
                  >
                    {drawingGraph.deadCallouts.length} broken
                  </span>
                  {drawingGraph.orphanDetailPages.length > 0 && (
                    <span className="ai-spec-sev ai-spec-sev--warning">
                      {drawingGraph.orphanDetailPages.length} orphan detail{drawingGraph.orphanDetailPages.length === 1 ? "" : "s"}
                    </span>
                  )}
                </div>
                <AiMarkdown text={drawingGraphMd} onCite={handleCite} />
              </>
            ) : (
              <p className="hint">
                Indexes cross-sheet detail callouts, back-references, orphan detail sheets, and broken targets (offline).
              </p>
            )}
          </div>
          <div className="ai-spec-box" data-testid="ai-spec-crosscheck">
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
                      aria-label={tr("ai.specTextAria")}
                      placeholder={tr("ai.specPlaceholder")}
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
                      aria-label={tr("ai.submittalAria")}
                      placeholder={tr("ai.submittalPlaceholder")}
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
                  {specMode === "submittal" && (
                    <div
                      data-testid="ai-submittal-stamp-bar"
                      className="pnl-btnrow pnl-btnrow--wrap"
                      style={{ paddingTop: 4, borderTop: "1px solid var(--border)" }}
                    >
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        data-testid="ai-submittal-stamp-approved"
                        disabled={!hasDoc}
                        title={tr("ai.submittalStampTitle")}
                        onClick={() =>
                          void stampSubmittalCoverSheet("approved").then((r) =>
                            flashCiteNotice(r.ok ? `Stamped cover sheet: ${r.label}.` : r.label),
                          )
                        }
                      >
                        Stamp: Approved
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        data-testid="ai-submittal-stamp-noted"
                        disabled={!hasDoc}
                        title={tr("ai.submittalStampTitle")}
                        onClick={() =>
                          void stampSubmittalCoverSheet("approved-as-noted").then((r) =>
                            flashCiteNotice(r.ok ? `Stamped cover sheet: ${r.label}.` : r.label),
                          )
                        }
                      >
                        As Noted
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        data-testid="ai-submittal-stamp-revise"
                        disabled={!hasDoc}
                        title={tr("ai.submittalStampTitle")}
                        onClick={() =>
                          void stampSubmittalCoverSheet("revise-and-resubmit").then((r) =>
                            flashCiteNotice(r.ok ? `Stamped cover sheet: ${r.label}.` : r.label),
                          )
                        }
                      >
                        Revise &amp; Resubmit
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        data-testid="ai-submittal-push-record"
                        title={tr("ai.submittalRecordTitle")}
                        onClick={() =>
                          void promoteSubmittalToRecord().then((r) => flashCiteNotice(r.message))
                        }
                      >
                        Push to Record
                      </button>
                    </div>
                  )}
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

          <div className="ai-presets-box" style={CARD_STYLE}>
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
                    placeholder={tr("ai.presetNamePlaceholder")}
                    aria-label={tr("ai.presetNameAria")}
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
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="ai-batch-sheets-btn"
                    title={tr("ai.batchSheetsTitle")}
                    disabled={!hasDoc || blocked || running || (!draft.trim() && !batchPromptBusy)}
                    onClick={() => {
                      if (batchPromptBusy) cancelBatchPrompt();
                      else void runBatchPromptAcrossSheets(draft.trim());
                    }}
                  >
                    {batchPromptBusy
                      ? `Cancel (${batchPromptProgress?.done ?? 0}/${batchPromptProgress?.total ?? 0})`
                      : "Batch All Sheets"}
                  </button>
                </div>
                {batchPromptBusy && batchPromptProgress && (
                  <p className="pnl-note" role="status" aria-live="polite" data-testid="ai-batch-progress">
                    Running sheet {batchPromptProgress.done + 1} of {batchPromptProgress.total}: {batchPromptProgress.current}
                  </p>
                )}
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
                          onClick={() => {
                            setActiveTab("chat");
                            void sendQuickPrompt(cp.prompt, { mode: cp.mode, scope: cp.scope });
                          }}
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
        </div>
      )}
    </div>
  );
}

/**
 * One transcript line.
 *
 * ⚠ **A tool card shows the RESOLVED PARAMS**, the same discipline
 * `ApprovalDialog` follows for the same reason (§H1.3).
 */
function Entry({
  entry,
  hasDoc,
  inPlanroom,
  onPlaceNote,
  onCite,
}: {
  entry: TranscriptEntry;
  hasDoc: boolean;
  inPlanroom?: boolean;
  onPlaceNote: (text: string) => void;
  onCite?: (cite: AiCitation) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const tr = useT();
  const [placed, setPlaced] = useState(false);
  const [rfiDone, setRfiDone] = useState(false);
  const [punchDone, setPunchDone] = useState(false);
  const [pinned, setPinned] = useState(false);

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
        <div
          style={{
            display: "flex",
            border: "1px solid var(--border)",
            borderInlineStart: "2px solid var(--accent)",
            borderRadius: 5,
            padding: "6px 8px",
            background: "var(--bg-elev)",
          }}
        >
          <span className="pnl-hist-main">
            <span className="pnl-hist-label">You</span>
            <span className="pnl-hist-detail pnl-hist-detail--wrap">{entry.text}</span>
          </span>
        </div>
      );
    case "text": {
      const hasTable = hasMarkdownTable(entry.text);
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "stretch",
            gap: 6,
            border: "1px solid var(--border)",
            borderRadius: 5,
            padding: "7px 8px",
            background: "var(--bg-panel)",
            minWidth: 0,
          }}
        >
          <span className="pnl-hist-main">
            <AiMarkdown text={entry.text} onCite={onCite} />
          </span>
          <div style={{ paddingTop: 4, borderTop: "1px solid var(--border)" }}>
          <div className="ai-entry-actions" style={{ flexWrap: "wrap" }}>
            <button
              type="button"
              className="pnl-head-btn"
              title={tr("ai.copyTitle")}
              onClick={() => {
                void navigator.clipboard?.writeText(entry.text);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
            {hasTable && (
              <button
                type="button"
                className="pnl-head-btn"
                data-testid="ai-export-csv"
                title={tr("ai.exportCsvTitle")}
                onClick={() => void saveTextViaPicker("ai-table.csv", "csv", markdownToCsv(entry.text), "text/csv")}
              >
                CSV
              </button>
            )}
            {(hasDoc || inPlanroom) && (
              <button
                type="button"
                className="pnl-head-btn"
                data-testid="ai-entry-more"
                aria-expanded={actionsOpen}
                title={tr("ai.moreActionsTitle")}
                onClick={() => setActionsOpen((v) => !v)}
              >
                {actionsOpen ? "Actions ▴" : "Actions ▾"}
              </button>
            )}
          </div>
          </div>
          {actionsOpen && (hasDoc || inPlanroom) && (
            <div className="ai-entry-actions" style={{ flexWrap: "wrap" }}>
              {hasDoc && (
                <>
                  <button
                    type="button"
                    className="pnl-head-btn"
                    title={tr("ai.toCalloutTitle")}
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
                    title={tr("ai.draftRfiTitle")}
                    onClick={() => createRfiFromEntry(entry.text)}
                  >
                    {rfiDone ? "RFI Added" : "Create RFI"}
                  </button>
                  <button
                    type="button"
                    className="pnl-head-btn"
                    data-testid="ai-draft-rfi-pdf"
                    title={tr("ai.exportRfiTitle")}
                    onClick={() => void exportEnrichedRfiPdfFromAiDraft(entry.text)}
                  >
                    RFI PDF
                  </button>
                  <button
                    type="button"
                    className="pnl-head-btn"
                    data-testid="ai-create-punch"
                    title={tr("ai.toPunchTitle")}
                    onClick={() => createPunchFromEntry(entry.text)}
                  >
                    {punchDone ? "Punch Added" : "Add Punch"}
                  </button>
                </>
              )}
              {inPlanroom && (
                <button
                  type="button"
                  className="pnl-head-btn"
                  data-testid="ai-pin-planroom"
                  title={tr("ai.pinPlanroomTitle")}
                  onClick={() => {
                    const snippet = entry.text.replace(/\s+/g, " ").trim().slice(0, 480);
                    void sendPlanroomChat(`[AI Summary] ${snippet}`, { tagCurrentPage: true }).then((err) => {
                      if (!err) {
                        setPinned(true);
                        setTimeout(() => setPinned(false), 1800);
                      }
                    });
                  }}
                >
                  {pinned ? "Pinned" : "Pin to Room"}
                </button>
              )}
            </div>
          )}
        </div>
      );
    }
    case "status":
      return (
        <div
          data-testid="ai-entry-status"
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            background: "var(--bg-sunken)",
            fontSize: "0.85em",
            color: "var(--text-dim)",
          }}
        >
          {entry.text}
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
 * `overflow: auto` matters — `markup.delete` with 400 ids is §H1.3's own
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
