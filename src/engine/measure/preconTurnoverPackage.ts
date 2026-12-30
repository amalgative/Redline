import { buildZip } from "../export/zipArchive";
import type { Markup } from "../scene/markup";
import type { Space } from "../spaces/spaces";
import { rollupAssemblies, serializeAssembliesJson, type TakeoffAssembly } from "./assemblies";
import {
  buildBidLevelingMatrix,
  buildBidLevelingXlsx,
  formatBidLevelingMarkdown,
  type SubcontractorQuote,
} from "./bidLeveling";
import { computeBidRollup } from "./bidRollup";
import { buildAiaG702G703Xlsx, buildAiaG703Schedule } from "./bidWorkbook5d";
import type { DocCalibration } from "./calibration";
import {
  buildEmbodiedCarbon6dXlsx,
  computeEmbodiedCarbon6dReport,
  formatEmbodiedCarbon6dMarkdown,
} from "./embodiedCarbon6d";
import { summarizeFieldProgress } from "./fieldProgress";
import { buildTradeTakeoffPlanPdf } from "./tradeTakeoffPlanPdf";
import { exportUnitRatesJson } from "./unitRates";

export interface PreconTurnoverOptions {
  pdfBytes: Uint8Array;
  projectTitle: string;
  docName: string;
  markups: readonly Markup[];
  spaces: readonly Space[];
  assemblies: readonly TakeoffAssembly[];
  calibration: DocCalibration | null;
  subQuotes?: readonly SubcontractorQuote[];
  qaMarkdown?: string | null;
  lowCarbonAlternate?: boolean;
}

export interface PreconTurnoverResult {
  zipBytes: Uint8Array;
  fileCount: number;
  totalScheduledValue: number;
  totalTCo2e: number;
}

/**
 * 1-click Precon-to-Operations Turnover Package (`.zip`) bundling:
 * 1. `01-annotated-takeoff-plans.pdf` (color-coded overlays + per-sheet legends & `/URI` links)
 * 2. `02-aia-g702-g703-5d-sov.xlsx` (3-tab formula-driven 5D SOV)
 * 3. `03-uniformat-6d-carbon.xlsx` (2-tab UNIFORMAT II Embodied Carbon workbook)
 * 4. `04-subcontractor-bid-leveling.xlsx` + `04-bid-award-summary.md` (when quotes are loaded)
 * 5. `05-precon-turnover-brief.md` (Executive PM/Superintendent handover brief + QA notes)
 * 6. `06-project-assemblies-and-rates.json` (Locked assemblies + `.amrates.json` unit rates)
 */
export async function buildPreconTurnoverZip(
  opts: PreconTurnoverOptions,
): Promise<PreconTurnoverResult> {
  const bom = rollupAssemblies(opts.markups, opts.assemblies, opts.calibration);
  const rollup = computeBidRollup(bom, opts.markups, {
    groupBy: "csi",
    overheadPct: 10,
    profitPct: 5,
    taxPct: 0,
    spaces: opts.spaces,
  });
  const { progressByKey } = summarizeFieldProgress(opts.markups);
  const schedule = buildAiaG703Schedule(rollup, {
    projectTitle: opts.projectTitle,
    progressByKey,
  });
  const carbon = computeEmbodiedCarbon6dReport({
    projectTitle: opts.projectTitle,
    bom,
    markups: opts.markups,
    lowCarbonAlternate: opts.lowCarbonAlternate,
  });

  const takeoffPlan = await buildTradeTakeoffPlanPdf({
    pdfBytes: opts.pdfBytes,
    projectTitle: opts.projectTitle,
    docName: opts.docName,
    markups: opts.markups,
    assemblies: opts.assemblies,
    calibration: opts.calibration,
    onlyTakenOffSheets: true,
  });

  const sovXlsx = buildAiaG702G703Xlsx(schedule);
  const carbonXlsx = buildEmbodiedCarbon6dXlsx(carbon);

  const enc = new TextEncoder();
  const files: { name: string; data: Uint8Array }[] = [
    { name: "01-annotated-takeoff-plans.pdf", data: takeoffPlan.pdfBytes },
    { name: "02-aia-g702-g703-5d-sov.xlsx", data: sovXlsx },
    { name: "03-uniformat-6d-carbon.xlsx", data: carbonXlsx },
  ];

  let awardSummaryMd = "";
  if (opts.subQuotes && opts.subQuotes.length > 0) {
    const matrix = buildBidLevelingMatrix(schedule, opts.subQuotes);
    files.push({ name: "04-subcontractor-bid-leveling.xlsx", data: buildBidLevelingXlsx(matrix) });
    awardSummaryMd = formatBidLevelingMarkdown(matrix);
    files.push({ name: "04-bid-award-summary.md", data: enc.encode(awardSummaryMd) });
  }

  const dateStr = new Date().toISOString().slice(0, 10);
  const briefLines = [
    `# Precon-to-Operations Turnover Brief — ${opts.projectTitle}`,
    "",
    `- **Source Drawing**: ${opts.docName}`,
    `- **Issued**: ${dateStr}`,
    `- **Stamped Takeoff Plan Sheets**: ${takeoffPlan.stampedSheetCount} (${takeoffPlan.legendRowCount} trade legend rows)`,
    `- **5D Scheduled Contract Value**: $${schedule.totalScheduledValue.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    `- **6D Embodied Carbon (A1–A3)**: ${carbon.totalTCo2e.toFixed(2)} tCO2e (Low-Carbon Alt: ${carbon.lowCarbonTotalTCo2e.toFixed(2)} tCO2e)`,
    "",
    "## Included Turnover Deliverables",
    "1. `01-annotated-takeoff-plans.pdf` — Color-coded takeoff plans with per-sheet legends and `amalgative-redline://` deep links.",
    "2. `02-aia-g702-g703-5d-sov.xlsx` — Formula-driven 3-tab AIA G702/G703 Schedule of Values & 5D Cost Split.",
    "3. `03-uniformat-6d-carbon.xlsx` — UNIFORMAT II 6D Embodied Carbon & component GWP breakdown.",
    ...(opts.subQuotes && opts.subQuotes.length > 0
      ? ["4. `04-subcontractor-bid-leveling.xlsx` — Leveled subcontractor bid matrix & apparent low summary."]
      : []),
    "5. `06-project-assemblies-and-rates.json` — Locked parametric assemblies and unit-rate provenance.",
    "",
    formatEmbodiedCarbon6dMarkdown(carbon),
  ];
  if (opts.qaMarkdown?.trim()) {
    briefLines.push("", "## Pre-Bid QA & Risk Notes", "", opts.qaMarkdown.trim());
  }
  files.push({ name: "05-precon-turnover-brief.md", data: enc.encode(briefLines.join("\n")) });

  const provenanceJson = JSON.stringify(
    {
      projectTitle: opts.projectTitle,
      exportedAt: dateStr,
      assemblies: JSON.parse(serializeAssembliesJson(opts.assemblies)),
      unitRates: JSON.parse(exportUnitRatesJson(opts.assemblies, { name: `${opts.projectTitle} Rates` })),
    },
    null,
    2,
  );
  files.push({ name: "06-project-assemblies-and-rates.json", data: enc.encode(provenanceJson) });

  const zipBytes = buildZip(files);
  return {
    zipBytes,
    fileCount: files.length,
    totalScheduledValue: schedule.totalScheduledValue,
    totalTCo2e: carbon.totalTCo2e,
  };
}
