/**
 * Configurable Submittal Review stamps (`Track F3`).
 *
 * Produces composite AEC review-block `CustomTool` definitions ready to drop
 * straight into `settingsStore.settings.customTools` (the Stamp Collection).
 */

import type { Markup, RectangleMarkup, TextMarkup } from "../scene/markup";
import type { CustomTool } from "../settings/schema";

export type SubmittalReviewAction =
  | "approved"
  | "approved-as-noted"
  | "revise-and-resubmit"
  | "rejected"
  | "for-record-only";

export interface SubmittalReviewStampConfig {
  id?: string;
  name?: string;
  companyName: string;
  action: SubmittalReviewAction;
  specSection?: string;
  submittalNo?: string;
  reviewerName?: string;
  dateText?: string;
  width?: number;
  height?: number;
}

export interface SubmittalReviewPreset {
  action: SubmittalReviewAction;
  label: string;
  shortLabel: string;
  color: string;
}

export const SUBMITTAL_REVIEW_PRESETS: readonly SubmittalReviewPreset[] = [
  { action: "approved", label: "Approved", shortLabel: "APPROVED", color: "#15803d" },
  { action: "approved-as-noted", label: "Approved as Noted", shortLabel: "APPROVED AS NOTED", color: "#b45309" },
  { action: "revise-and-resubmit", label: "Revise & Resubmit", shortLabel: "REVISE & RESUBMIT", color: "#c2410c" },
  { action: "rejected", label: "Rejected", shortLabel: "REJECTED", color: "#b91c1c" },
  { action: "for-record-only", label: "For Record Only", shortLabel: "FOR RECORD ONLY", color: "#1d4ed8" },
];

export function submittalActionPreset(action: SubmittalReviewAction): SubmittalReviewPreset {
  return SUBMITTAL_REVIEW_PRESETS.find((p) => p.action === action) ?? SUBMITTAL_REVIEW_PRESETS[0]!;
}

export function buildSubmittalReviewStampTool(cfg: SubmittalReviewStampConfig): CustomTool {
  const preset = submittalActionPreset(cfg.action);
  const w = Math.max(180, cfg.width ?? 220);
  const h = Math.max(130, cfg.height ?? 148);
  const now = Date.now();
  const company = cfg.companyName.trim() || "REVIEWING FIRM";
  const spec = cfg.specSection?.trim() || "—";
  const subNo = cfg.submittalNo?.trim() || "—";
  const reviewer = cfg.reviewerName?.trim() || "{user}";
  const dateText = cfg.dateText?.trim() || "{date}";

  const rows = SUBMITTAL_REVIEW_PRESETS.map((p) => `${p.action === cfg.action ? "[X]" : "[ ]"} ${p.label}`);
  const bodyLines = [
    company.toUpperCase(),
    "────────────────────────────",
    ...rows,
    "────────────────────────────",
    `Spec: ${spec}   Submittal: ${subNo}`,
    `By: ${reviewer}   Date: ${dateText}`,
  ];

  const box: RectangleMarkup = {
    id: "rev-box",
    type: "rectangle",
    page: 0,
    layerId: "layer-default",
    author: "",
    createdAt: now,
    subject: "Submittal Review",
    strokeColor: preset.color,
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#ffffff",
    fillOpacity: 1,
    lineStyle: "solid",
    x: 0,
    y: 0,
    width: w,
    height: h,
  };

  const text: TextMarkup = {
    id: "rev-text",
    type: "text",
    page: 0,
    layerId: "layer-default",
    author: "",
    createdAt: now,
    subject: "Submittal Review",
    strokeColor: preset.color,
    strokeWidth: 0,
    strokeOpacity: 1,
    noStroke: true,
    fillColor: null,
    fillOpacity: 0,
    lineStyle: "solid",
    x: 10,
    y: 8,
    width: Math.max(16, w - 20),
    height: Math.max(16, h - 16),
    content: bodyLines.join("\n"),
    fontFamily: "Helvetica",
    fontSize: 9,
    textColor: preset.color,
    bold: false,
    italic: false,
    underline: false,
    align: "left",
    vAlign: "top",
    autoSize: false,
    lineHeight: 1.25,
  };

  const toolId = cfg.id?.trim() || `stamp-submittal-${cfg.action}-${now.toString(36)}`;
  const toolName = cfg.name?.trim() || `Submittal: ${preset.label}`;
  const markups: Markup[] = [box, text];

  return {
    id: toolId,
    name: toolName,
    baseTool: "group",
    style: { strokeColor: preset.color, strokeWidth: 2, strokeOpacity: 1 },
    subject: "Submittal Review",
    section: "Stamps",
    markups,
  };
}
