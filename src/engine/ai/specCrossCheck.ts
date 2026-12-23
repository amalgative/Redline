import type { SpecManifest } from "../interop/amspec";

export type SpecFindingSeverity = "critical" | "warning" | "info";

export interface SpecFinding {
  id: string;
  severity: SpecFindingSeverity;
  specSection: string;
  title: string;
  requirement: string;
  drawingEvidence: string;
  trade: string;
  suggestedAction: string;
  source: "ai" | "local";
  sheetLabel?: string;
  docId?: string;
  page?: number;
}

export interface MultiSheetSpecInput {
  docId: string;
  page: number;
  sheetLabel: string;
  sheetText: string;
}

export interface SpecMatrixSheetSummary {
  sheetLabel: string;
  docId?: string;
  page?: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  status: "fail" | "warn" | "pass";
}

const SECTION_RX = /\b(?:SECTION\s+)?(\d{2}[\s-]?\d{2}[\s-]?\d{2}(?:\.\d+)?)\b/i;
const STD_RX = /\b(?:ASTM\s+[A-Z]\s?\d+[A-Z0-9-]*|UL\s+\d+[A-Z0-9-]*|NFPA\s+\d+|ASHRAE\s+\d+(?:\.\d+)?|ICC\s+[A-Z0-9]+|ADA\s+\d+|AISC\s+\d+)\b/gi;
const RATING_RX = /\b(\d+(?:\.\d+)?\s*(?:-|\s)?(?:hr|hour|ga|gauge|psi|mil|psf|cfm|kW|V|A)\b)/gi;

function inferTrade(text: string): string {
  const s = text.toLowerCase();
  if (/\b(hvac|duct|diffuser|ashrae|cfm|vav|damper)\b/.test(s)) return "Mechanical";
  if (/\b(electrical|panel|conduit|nfpa\s*70|volt|amp|breaker|lighting)\b/.test(s)) return "Electrical";
  if (/\b(plumb|pipe|sanitary|water|valve|sprinkler|nfpa\s*13)\b/.test(s)) return "Plumbing / FP";
  if (/\b(concrete|rebar|psi|steel|aisc|beam|column|structural|weld)\b/.test(s)) return "Structural";
  if (/\b(fire|ul|gypsum|drywall|rated|smoke|partition|door|glazing)\b/.test(s)) return "Architectural";
  return "General";
}

/** Build a structured prompt comparing a specification excerpt against the active drawing sheet. */
export function buildSpecCrossCheckPrompt(
  specText: string,
  sheetText: string,
  specLabel = "Attached Specification",
): string {
  const specSlice = specText.trim().slice(0, 6000);
  const sheetSlice = sheetText.trim().slice(0, 5000);
  return [
    `Compare the specification (${specLabel}) against the active drawing sheet text and notes.`,
    "Identify missing callouts, rating/standard mismatches, or conflicts.",
    "Return numbered findings using EXACTLY these labeled lines per item:",
    "1. [CRITICAL|WARNING|INFO] <Short Title>",
    "Spec Section: <CSI section or General>",
    "Requirement: <exact spec requirement>",
    "Drawing: <what the sheet shows or states missing>",
    "Trade: <Architectural|Structural|Mechanical|Electrical|Plumbing / FP|General>",
    "Action: <recommended RFI question or punch action>",
    "",
    "--- SPECIFICATION ---",
    specSlice || "(empty)",
    "",
    "--- ACTIVE SHEET TEXT ---",
    sheetSlice || "(no extracted text on sheet)",
  ].join("\n");
}

function parseSeverity(raw: string | undefined): SpecFindingSeverity {
  const s = (raw ?? "").toLowerCase();
  if (s.includes("critical") || s.includes("high") || s.includes("conflict")) return "critical";
  if (s.includes("info") || s.includes("note") || s.includes("low")) return "info";
  return "warning";
}

/** Parse structured AI cross-check markdown output into typed `SpecFinding` items. */
export function parseSpecCrossCheckFindings(aiOutput: string): SpecFinding[] {
  const clean = aiOutput.trim();
  if (!clean) return [];
  const blocks = clean
    .split(/\n(?=\s*(?:\d+[.)]|[-*])\s+)/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);
  const out: SpecFinding[] = [];
  blocks.forEach((block, idx) => {
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const first = (lines[0] ?? "").replace(/^(?:\d+[.)]|[-*])\s+/, "");
    const sevMatch = first.match(/^\[?(CRITICAL|WARNING|INFO|HIGH|LOW)\]?:?\s*(.*)$/i);
    const title = (sevMatch?.[2] ?? first).replace(/\*\*/g, "").trim();
    if (!title || title.length < 4) return;
    const field = (label: string): string => {
      const rx = new RegExp(`^\\*{0,2}${label}\\*{0,2}:\\s*(.+)$`, "i");
      for (const ln of lines.slice(1)) {
        const m = ln.match(rx);
        if (m?.[1]) return m[1].trim();
      }
      return "";
    };
    const specSection = field("Spec Section") || SECTION_RX.exec(block)?.[1] || "General";
    const requirement = field("Requirement") || title;
    const drawingEvidence = field("Drawing") || "Verify callout on active sheet.";
    const trade = field("Trade") || inferTrade(block);
    const suggestedAction = field("Action") || `Confirm compliance with ${specSection} on sheet.`;
    out.push({
      id: `ai-spec-${idx + 1}`,
      severity: parseSeverity(sevMatch?.[1] ?? field("Severity")),
      specSection,
      title: title.slice(0, 120),
      requirement,
      drawingEvidence,
      trade,
      suggestedAction,
      source: "ai",
    });
  });
  return out;
}

/**
 * Deterministic offline Spec vs. Drawing pre-check comparing CSI sections,
 * ASTM/UL/NFPA/ASHRAE standards, and numeric ratings against active sheet text.
 */
export function deterministicSpecPreCheck(specText: string, sheetText: string): SpecFinding[] {
  const spec = specText.trim();
  if (!spec) return [];
  const sheetLower = sheetText.toLowerCase();
  const section = SECTION_RX.exec(spec)?.[1]?.replace(/\s+/g, " ") ?? "General";
  const trade = inferTrade(spec);
  const findings: SpecFinding[] = [];
  const seen = new Set<string>();

  const push = (
    severity: SpecFindingSeverity,
    title: string,
    requirement: string,
    drawingEvidence: string,
    suggestedAction: string,
  ) => {
    const key = title.toLowerCase();
    if (seen.has(key) || findings.length >= 12) return;
    seen.add(key);
    findings.push({
      id: `local-spec-${findings.length + 1}`,
      severity,
      specSection: section,
      title,
      requirement,
      drawingEvidence,
      trade,
      suggestedAction,
      source: "local",
    });
  };

  if (section !== "General" && !sheetLower.includes(section.toLowerCase()) && !sheetLower.includes(section.replace(/\s+/g, ""))) {
    push(
      "warning",
      `CSI ${section} not referenced on sheet`,
      `Specification covers Section ${section}.`,
      sheetText.trim() ? `Active sheet text does not cite ${section}.` : "No extractable text found on active sheet.",
      `Confirm whether sheet keynote or schedule should reference Section ${section}.`,
    );
  }

  STD_RX.lastIndex = 0;
  let stdMatch: RegExpExecArray | null;
  while ((stdMatch = STD_RX.exec(spec)) !== null) {
    const std = stdMatch[0].replace(/\s+/g, " ").trim();
    const norm = std.toLowerCase().replace(/\s+/g, "");
    const sheetNorm = sheetLower.replace(/\s+/g, "");
    if (!sheetNorm.includes(norm)) {
      push(
        "critical",
        `Missing standard callout: ${std}`,
        `Specification requires compliance with ${std}.`,
        `No mention of ${std} found on the active sheet.`,
        `Verify ${std} compliance in sheet notes or issue an RFI for clarification.`,
      );
    }
  }

  RATING_RX.lastIndex = 0;
  let rMatch: RegExpExecArray | null;
  while ((rMatch = RATING_RX.exec(spec)) !== null) {
    const rating = rMatch[1].replace(/\s+/g, " ").trim();
    const numOnly = rating.match(/^\d+(?:\.\d+)?/)?.[0] ?? "";
    if (!sheetLower.includes(rating.toLowerCase()) && (!numOnly || !sheetLower.includes(numOnly))) {
      push(
        "warning",
        `Verify rating/value: ${rating}`,
        `Specification calls for ${rating}.`,
        `Value ${rating} does not appear on the active sheet.`,
        `Confirm ${rating} is scheduled on the drawing or coordinated with adjacent sheets.`,
      );
    }
  }

  if (findings.length === 0) {
    push(
      "info",
      `No obvious text mismatches for Section ${section}`,
      `Checked CSI section headers, standards, and ratings against active sheet.`,
      `Key referenced tokens were present or no conflicting tokens detected.`,
      `Run with a connected AI provider for semantic detail/scope verification.`,
    );
  }

  return findings;
}

/**
 * Run deterministic spec pre-check across multiple sheets/documents and deduplicate
 * identical `(sheetLabel, severity, title)` findings.
 */
export function runMultiSheetSpecPreCheck(
  specText: string,
  sheets: readonly MultiSheetSpecInput[],
): SpecFinding[] {
  if (!specText.trim() || sheets.length === 0) return [];
  const out: SpecFinding[] = [];
  const seen = new Set<string>();
  for (const sheet of sheets) {
    const raw = deterministicSpecPreCheck(specText, sheet.sheetText);
    for (const f of raw) {
      const key = `${sheet.sheetLabel.toLowerCase()}|${f.severity}|${f.title.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        ...f,
        id: `local-${sheet.docId}-${sheet.page}-${out.length + 1}`,
        sheetLabel: sheet.sheetLabel,
        docId: sheet.docId,
        page: sheet.page,
      });
    }
  }
  return out;
}

/** Aggregate per-sheet pass/warn/fail compliance chips from multi-sheet spec findings. */
export function summarizeSpecMatrix(
  findings: readonly SpecFinding[],
  sheets?: readonly { sheetLabel: string; docId?: string; page?: number }[],
): SpecMatrixSheetSummary[] {
  const map = new Map<string, SpecMatrixSheetSummary>();
  if (sheets) {
    for (const s of sheets) {
      map.set(s.sheetLabel, {
        sheetLabel: s.sheetLabel,
        docId: s.docId,
        page: s.page,
        criticalCount: 0,
        warningCount: 0,
        infoCount: 0,
        status: "pass",
      });
    }
  }
  for (const f of findings) {
    const lbl = f.sheetLabel || "Active Sheet";
    let entry = map.get(lbl);
    if (!entry) {
      entry = {
        sheetLabel: lbl,
        docId: f.docId,
        page: f.page,
        criticalCount: 0,
        warningCount: 0,
        infoCount: 0,
        status: "pass",
      };
      map.set(lbl, entry);
    }
    if (f.severity === "critical") entry.criticalCount++;
    else if (f.severity === "warning") entry.warningCount++;
    else entry.infoCount++;
  }
  for (const entry of map.values()) {
    entry.status = entry.criticalCount > 0 ? "fail" : entry.warningCount > 0 ? "warn" : "pass";
  }
  return [...map.values()];
}

/** Format a `SpecFinding` into markdown accepted by `createRfiFromAiDraft` / `createPunchFromAiDraft`. */
export function formatFindingAsDraftText(f: SpecFinding): string {
  return [
    `**Title:** ${f.title}`,
    `**Spec Section:** ${f.specSection}`,
    `**Trade:** ${f.trade}`,
    `**Question:** ${f.requirement} On the active sheet: ${f.drawingEvidence}`,
    `**Suggested Resolution:** ${f.suggestedAction}`,
  ].join("\n");
}

/** Build a structured prompt comparing a project specification against a vendor submittal cut sheet. */
export function buildSubmittalVsSpecPrompt(
  specText: string,
  submittalText: string,
  specLabel = "Project Specification",
  submittalLabel = "Submittal",
): string {
  return [
    `Compare the vendor submittal (${submittalLabel}) against the governing specification (${specLabel}).`,
    "Flag deviations in material standards, ratings, capacities, or missing certifications.",
    "Return numbered findings using EXACTLY these labeled lines per item:",
    "1. [CRITICAL|WARNING|INFO] <Short Title>",
    "Spec Section: <CSI section or General>",
    "Requirement: <exact spec requirement>",
    "Drawing: <what the submittal shows or omits>",
    "Trade: <Architectural|Structural|Mechanical|Electrical|Plumbing / FP|General>",
    "Action: <Revise & Resubmit / Rejected / Approved as Noted action>",
    "",
    "--- SPECIFICATION ---",
    specText.trim().slice(0, 6000) || "(empty)",
    "",
    "--- SUBMITTAL ---",
    submittalText.trim().slice(0, 6000) || "(empty)",
  ].join("\n");
}

function normalizeUnit(unitRaw: string): string {
  const u = unitRaw.toLowerCase().trim();
  if (u === "hour" || u === "hr") return "hr";
  if (u === "gauge" || u === "ga") return "ga";
  return u;
}

function extractUnitValues(text: string): Map<string, number[]> {
  const map = new Map<string, number[]>();
  const rx = /\b(\d+(?:\.\d+)?)\s*(?:-|\s)?(hr|hour|ga|gauge|psi|mil|psf|cfm|kW|V|A)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const num = Number(m[1]);
    if (!Number.isFinite(num)) continue;
    const unit = normalizeUnit(m[2]!);
    const list = map.get(unit) ?? [];
    if (!list.includes(num)) list.push(num);
    map.set(unit, list);
  }
  return map;
}

/**
 * Deterministic offline Spec vs. Submittal check comparing CSI section tags,
 * referenced standards, and numeric performance ratings (flagging value conflicts as critical).
 */
export function deterministicSubmittalVsSpecCheck(
  specText: string,
  submittalText: string,
  submittalLabel = "Submittal",
): SpecFinding[] {
  const spec = specText.trim();
  const sub = submittalText.trim();
  if (!spec || !sub) return [];

  const subLower = sub.toLowerCase();
  const subNorm = subLower.replace(/\s+/g, "");
  const section = SECTION_RX.exec(spec)?.[1]?.replace(/\s+/g, " ") ?? "General";
  const trade = inferTrade(`${spec} ${sub}`);
  const findings: SpecFinding[] = [];
  const seen = new Set<string>();

  const push = (
    severity: SpecFindingSeverity,
    title: string,
    requirement: string,
    drawingEvidence: string,
    suggestedAction: string,
  ) => {
    const key = title.toLowerCase();
    if (seen.has(key) || findings.length >= 16) return;
    seen.add(key);
    findings.push({
      id: `local-submittal-${findings.length + 1}`,
      severity,
      specSection: section,
      title,
      requirement,
      drawingEvidence,
      trade,
      suggestedAction,
      source: "local",
      sheetLabel: submittalLabel,
    });
  };

  if (section !== "General" && !subLower.includes(section.toLowerCase()) && !subNorm.includes(section.replace(/\s+/g, "").toLowerCase())) {
    push(
      "warning",
      `Submittal omits CSI ${section}`,
      `Specification governs Section ${section}.`,
      `${submittalLabel} does not cite Section ${section}.`,
      "Confirm product data package covers the correct CSI section or note in review stamp.",
    );
  }

  STD_RX.lastIndex = 0;
  let stdMatch: RegExpExecArray | null;
  while ((stdMatch = STD_RX.exec(spec)) !== null) {
    const std = stdMatch[0].replace(/\s+/g, " ").trim();
    const norm = std.toLowerCase().replace(/\s+/g, "");
    if (!subNorm.includes(norm)) {
      push(
        "critical",
        `Missing certification/standard: ${std}`,
        `Specification requires compliance with ${std}.`,
        `${submittalLabel} does not document ${std}.`,
        `Mark Revise & Resubmit pending ${std} test report or UL listing.`,
      );
    }
  }

  const specRatings = extractUnitValues(spec);
  const subRatings = extractUnitValues(sub);
  for (const [unit, specVals] of specRatings.entries()) {
    const subVals = subRatings.get(unit) ?? [];
    for (const sv of specVals) {
      if (subVals.includes(sv)) continue;
      if (subVals.length > 0) {
        push(
          "critical",
          `Rating conflict (${unit}): spec ${sv} ${unit} vs submittal ${subVals.join(", ")} ${unit}`,
          `Specification requires ${sv} ${unit}.`,
          `${submittalLabel} lists ${subVals.map((v) => `${v} ${unit}`).join(", ")}.`,
          `Revise & Resubmit to match ${sv} ${unit} or issue substitution request.`,
        );
      } else {
        push(
          "warning",
          `Unverified rating in submittal: ${sv} ${unit}`,
          `Specification requires ${sv} ${unit}.`,
          `${submittalLabel} does not explicitly state a ${unit} value.`,
          `Verify ${sv} ${unit} on manufacturer cut sheet before approval.`,
        );
      }
    }
  }

  if (findings.length === 0) {
    push(
      "info",
      `Submittal aligns with key tokens in Section ${section}`,
      "Checked CSI section, referenced standards, and numeric ratings.",
      `${submittalLabel} cites matching standards and values.`,
      "Connect an AI provider for clause-by-clause semantic submittal review.",
    );
  }

  return findings;
}

/**
 * Convert an Amalgative `SpecManifest` (from Draft / Record) into typed `SpecFinding`s
 * for the AI/Spec compliance matrix without requiring an LLM call.
 */
export function specManifestFindings(manifest: SpecManifest): SpecFinding[] {
  const out: SpecFinding[] = [];
  for (const o of manifest.orphanedRefs) {
    out.push({
      id: `manifest-orphan-${out.length + 1}`,
      severity: "critical",
      specSection: o.specItemId,
      title: `Orphaned ${o.targetKind} spec ref: ${o.label}`,
      requirement: `Referenced spec item "${o.specItemId}" must exist in .amspec.`,
      drawingEvidence: `${o.targetKind} "${o.label}" (${o.typeId}) points to missing spec ID "${o.specItemId}".`,
      trade: "General",
      suggestedAction: "Re-link this type/layer to an active .amspec item or restore the missing section.",
      source: "local",
    });
  }
  for (const u of manifest.unassignedTypes) {
    out.push({
      id: `manifest-unassigned-type-${out.length + 1}`,
      severity: "warning",
      specSection: "Unassigned",
      title: `Unassigned BIM type: ${u.name}`,
      requirement: "Every modeled BIM type should map to an active specification section.",
      drawingEvidence: `${u.category} type "${u.name}" (${u.elementCount} element${u.elementCount === 1 ? "" : "s"}) has no specItemId.`,
      trade: inferTrade(`${u.category} ${u.name}`),
      suggestedAction: "Assign a CSI/UniFormat specification item to this type in Draft.",
      source: "local",
    });
  }
  for (const m of manifest.unassignedMaterials) {
    out.push({
      id: `manifest-unassigned-mat-${out.length + 1}`,
      severity: "warning",
      specSection: "Unassigned",
      title: `Unassigned material: ${m.material}`,
      requirement: "Wall/assembly materials should map to a specification item.",
      drawingEvidence: `Material "${m.material}" is used by ${m.typeIds.length} type${m.typeIds.length === 1 ? "" : "s"} without a spec reference.`,
      trade: inferTrade(m.material),
      suggestedAction: "Assign a matching spec section to the material layer.",
      source: "local",
    });
  }
  for (const id of manifest.unusedSpecIds) {
    out.push({
      id: `manifest-unused-${out.length + 1}`,
      severity: "info",
      specSection: id,
      title: `Unused spec section: ${id}`,
      requirement: "Track specification items with no modeled BIM assignment.",
      drawingEvidence: `Spec item "${id}" is not assigned to any type or layer in this manifest.`,
      trade: "General",
      suggestedAction: "Verify whether this section is covered by 2D drawings or should be marked excluded.",
      source: "local",
    });
  }
  return out;
}
