import { newId, type Markup, type RectangleMarkup, type TextMarkup } from "../scene/markup";
import type { SpecFinding } from "./specCrossCheck";

export type SubmittalDisposition =
  | "approved"
  | "approved-as-noted"
  | "revise-and-resubmit"
  | "rejected";

interface DispositionTheme {
  label: string;
  stroke: string;
  fill: string;
  textColor: string;
}

const DISPOSITION_THEMES: Record<SubmittalDisposition, DispositionTheme> = {
  approved: {
    label: "APPROVED",
    stroke: "#15803d",
    fill: "#f0fdf4",
    textColor: "#14532d",
  },
  "approved-as-noted": {
    label: "APPROVED AS NOTED",
    stroke: "#b45309",
    fill: "#fffbeb",
    textColor: "#78350f",
  },
  "revise-and-resubmit": {
    label: "REVISE & RESUBMIT",
    stroke: "#c2410c",
    fill: "#fff7ed",
    textColor: "#7c2d12",
  },
  rejected: {
    label: "REJECTED",
    stroke: "#b91c1c",
    fill: "#fef2f2",
    textColor: "#7f1d1d",
  },
};

/**
 * Recommend a submittal disposition from the parsed spec-vs-submittal findings.
 */
export function recommendSubmittalDisposition(findings: readonly SpecFinding[]): SubmittalDisposition {
  const criticals = findings.filter((f) => f.severity === "critical").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  if (criticals > 0) return "revise-and-resubmit";
  if (warnings > 0) return "approved-as-noted";
  return "approved";
}

/**
 * Build a cover-sheet submittal review stamp (border frame + disposition banner +
 * reviewer/date/CSI metadata + numbered review comments) placed on `page` (default 0)
 * ready for `AddMarkupsCommand`.
 */
export function buildSubmittalCoverStampMarkups(opts: {
  disposition: SubmittalDisposition;
  findings: readonly SpecFinding[];
  specLabel?: string;
  submittalLabel?: string;
  author: string;
  layerId?: string | null;
  page?: number;
  pageWidthPt?: number;
  pageHeightPt?: number;
}): Markup[] {
  const theme = DISPOSITION_THEMES[opts.disposition];
  const now = Date.now();
  const dateStr = new Date(now).toISOString().slice(0, 10);
  const page = opts.page ?? 0;
  const pageW = opts.pageWidthPt ?? 612;
  const pageH = opts.pageHeightPt ?? 792;

  const stampW = Math.min(310, Math.max(220, pageW - 72));
  const actionable = opts.findings.filter((f) => f.severity !== "info").slice(0, 6);
  const commentLines = actionable.map(
    (f, idx) => `${idx + 1}. [${f.severity.toUpperCase()}] ${f.title} — ${f.suggestedAction}`,
  );
  const stampH = Math.min(260, 96 + commentLines.length * 18);
  const x = Math.max(24, pageW - stampW - 32);
  const y = Math.max(24, pageH - stampH - 32);

  const csiSection = opts.findings.find((f) => f.specSection && f.specSection !== "General")?.specSection ?? "General";
  const groupId = `submittal-stamp-${now.toString(36)}`;

  const frame: RectangleMarkup = {
    id: newId(),
    type: "rectangle",
    page,
    layerId: opts.layerId ?? null,
    author: opts.author,
    createdAt: now,
    strokeColor: theme.stroke,
    strokeWidth: 2.5,
    strokeOpacity: 1,
    fillColor: theme.fill,
    fillOpacity: 0.94,
    lineStyle: "solid",
    subject: `Submittal Review: ${theme.label}`,
    status: theme.label,
    x,
    y,
    width: stampW,
    height: stampH,
    groupId,
    custom: {
      submittalDisposition: opts.disposition,
      specSection: csiSection,
      submittalLabel: opts.submittalLabel || "Submittal",
      findingCount: String(actionable.length),
    },
  };

  const bodyLines = [
    `SUBMITTAL REVIEW — ${theme.label}`,
    `Spec: ${opts.specLabel || csiSection} · Submittal: ${opts.submittalLabel || "Attached"}`,
    `Reviewed by: ${opts.author} · Date: ${dateStr}`,
    ...(commentLines.length > 0 ? ["", "Review Comments:", ...commentLines] : ["", "No deviations identified against referenced specification."]),
  ];

  const textBox: TextMarkup = {
    id: newId(),
    type: "text",
    page,
    layerId: opts.layerId ?? null,
    author: opts.author,
    createdAt: now,
    strokeColor: theme.stroke,
    strokeWidth: 0,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 0,
    lineStyle: "solid",
    subject: `Submittal Comments (${theme.label})`,
    comments: bodyLines.join("\n"),
    status: theme.label,
    x: x + 8,
    y: y + 8,
    width: stampW - 16,
    height: stampH - 16,
    content: bodyLines.join("\n"),
    fontFamily: "Helvetica",
    fontSize: 9.5,
    textColor: theme.textColor,
    bold: false,
    italic: false,
    underline: false,
    align: "left",
    lineHeight: 1.25,
    autoSize: false,
    groupId,
    custom: {
      submittalDisposition: opts.disposition,
      specSection: csiSection,
    },
  };

  return [frame, textBox];
}

export interface SubmittalRecordPromotionPayload {
  schema: "amalgative.record.submittal-review.v1";
  disposition: SubmittalDisposition;
  dispositionLabel: string;
  specLabel: string;
  submittalLabel: string;
  reviewedBy: string;
  reviewedAt: string;
  criticalCount: number;
  warningCount: number;
  items: {
    id: string;
    severity: SpecFinding["severity"];
    specSection: string;
    title: string;
    requirement: string;
    suggestedAction: string;
  }[];
}

/**
 * Build a structured Amalgative Record submittal review payload for 1-click
 * handoff / obligation tracking.
 */
export function buildSubmittalRecordPayload(opts: {
  disposition: SubmittalDisposition;
  findings: readonly SpecFinding[];
  specLabel?: string;
  submittalLabel?: string;
  author: string;
}): SubmittalRecordPromotionPayload {
  return {
    schema: "amalgative.record.submittal-review.v1",
    disposition: opts.disposition,
    dispositionLabel: DISPOSITION_THEMES[opts.disposition].label,
    specLabel: opts.specLabel || "Specification",
    submittalLabel: opts.submittalLabel || "Submittal",
    reviewedBy: opts.author,
    reviewedAt: new Date().toISOString(),
    criticalCount: opts.findings.filter((f) => f.severity === "critical").length,
    warningCount: opts.findings.filter((f) => f.severity === "warning").length,
    items: opts.findings.map((f) => ({
      id: f.id,
      severity: f.severity,
      specSection: f.specSection,
      title: f.title,
      requirement: f.requirement,
      suggestedAction: f.suggestedAction,
    })),
  };
}
