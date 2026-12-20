import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSpecCrossCheckPrompt,
  buildSubmittalVsSpecPrompt,
  deterministicSpecPreCheck,
  deterministicSubmittalVsSpecCheck,
  formatFindingAsDraftText,
  parseSpecCrossCheckFindings,
  runMultiSheetSpecPreCheck,
  summarizeSpecMatrix,
} from "./specCrossCheck";

test("deterministicSpecPreCheck flags missing CSI section, standards, and ratings", () => {
  const spec = "SECTION 09 29 00 Gypsum Board. Assembly shall comply with ASTM C1396 and UL 263 for a 2-hr fire rating.";
  const sheet = "PARTITION TYPE A1: 5/8\" gypsum wallboard both sides.";
  const findings = deterministicSpecPreCheck(spec, sheet);
  assert.ok(findings.some((f) => f.specSection === "09 29 00"));
  assert.ok(findings.some((f) => f.title.includes("ASTM C1396") && f.severity === "critical"));
  assert.ok(findings.some((f) => f.title.includes("UL 263") && f.severity === "critical"));
  assert.ok(findings.some((f) => f.title.includes("2-hr")));
});

test("parseSpecCrossCheckFindings parses structured numbered AI output", () => {
  const ai = [
    "1. [CRITICAL] Missing 2-hr Fire Barrier Tag",
    "Spec Section: 09 29 00",
    "Requirement: Corridor wall must achieve 2-hr rating per UL 263.",
    "Drawing: Sheet A-101 shows 1-hr partition.",
    "Trade: Architectural",
    "Action: Issue RFI to confirm corridor wall assembly.",
    "",
    "2. [INFO] Confirm Sealant Manufacturer",
    "Spec Section: 07 92 00",
    "Requirement: Approved elastomeric joint sealant.",
    "Drawing: Detail calls out sealant without spec tag.",
    "Trade: General",
    "Action: Add keynote to detail 3/A-501.",
  ].join("\n");
  const parsed = parseSpecCrossCheckFindings(ai);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.severity, "critical");
  assert.equal(parsed[0]?.specSection, "09 29 00");
  assert.equal(parsed[0]?.trade, "Architectural");
  assert.equal(parsed[1]?.severity, "info");
  const draft = formatFindingAsDraftText(parsed[0]!);
  assert.ok(draft.includes("**Spec Section:** 09 29 00"));
  const prompt = buildSpecCrossCheckPrompt("spec", "sheet", "Div 09");
  assert.ok(prompt.includes("Div 09"));
});

test("runMultiSheetSpecPreCheck tags sheets and summarizeSpecMatrix computes fail/warn/pass status", () => {
  const spec = "SECTION 09 29 00 Gypsum Board. Comply with ASTM C1396 2-hr rating.";
  const sheets = [
    { docId: "d1", page: 0, sheetLabel: "A101", sheetText: "09 29 00 ASTM C1396 2-hr partition" },
    { docId: "d1", page: 1, sheetLabel: "A102", sheetText: "Generic corridor wall plan" },
  ];
  const findings = runMultiSheetSpecPreCheck(spec, sheets);
  assert.ok(findings.some((f) => f.sheetLabel === "A102" && f.severity === "critical"));
  const matrix = summarizeSpecMatrix(findings, sheets);
  assert.equal(matrix.length, 2);
  assert.equal(matrix.find((m) => m.sheetLabel === "A101")?.status, "pass");
  assert.equal(matrix.find((m) => m.sheetLabel === "A102")?.status, "fail");
});

test("deterministicSubmittalVsSpecCheck flags missing standards and numeric rating conflicts", () => {
  const spec = "SECTION 03 30 00 Cast-in-Place Concrete. 4000 psi minimum per ASTM C94 and 2-hr rated assembly.";
  const submittal = "Concrete Mix Submittal: 3000 psi normal weight mix.";
  const findings = deterministicSubmittalVsSpecCheck(spec, submittal, "Mix-01.pdf");
  assert.ok(findings.some((f) => f.severity === "critical" && f.title.includes("ASTM C94")));
  assert.ok(findings.some((f) => f.severity === "critical" && f.title.includes("Rating conflict (psi)")));
  assert.ok(findings.some((f) => f.severity === "warning" && f.title.includes("2 hr")));
  const prompt = buildSubmittalVsSpecPrompt(spec, submittal, "Div 03", "Mix-01.pdf");
  assert.ok(prompt.includes("Mix-01.pdf"));
  assert.ok(prompt.includes("Div 03"));
});
