import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  BUILTIN_PREFLIGHT_PROFILES,
  exportPreflightReportCsv,
  parsePreflightProfileJson,
  runPreflightProfile,
  serializePreflightProfile,
  type PreflightProfile,
} from "./profiles";

test("runPreflightProfile applies box checks and ruleOverrides while preserving notChecked", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const bytes = await doc.save();

  const profile: PreflightProfile = {
    id: "custom-press",
    name: "Custom Press Profile",
    baseStandard: "pdfx1a",
    requireTrimBox: true,
    requireBleedBox: true,
    ruleOverrides: {
      "box.trimMissing": "off",
      "box.bleedMissing": "fail",
    },
  };

  const report = await runPreflightProfile(bytes, profile);
  assert.equal(report.profileId, "custom-press");
  assert.ok(report.notChecked.length > 0, "notChecked must stay populated honestly");
  assert.equal(report.conformant, false);
  assert.equal(report.suppressedCount, 1);
  assert.ok(!report.findings.some((f) => f.rule === "box.trimMissing"));
  assert.ok(report.findings.some((f) => f.rule === "box.bleedMissing" && f.severity === "fail"));

  const csv = exportPreflightReportCsv(report, "brochure.pdf");
  assert.match(csv, /Document,Profile,Standard,Rule,Severity,Message,Detail/);
  assert.match(csv, /box\.bleedMissing,fail/);
  assert.match(csv, /not-checked/);
});

test("serializePreflightProfile and parsePreflightProfileJson round-trip custom profiles", () => {
  const src = BUILTIN_PREFLIGHT_PROFILES[0]!;
  const json = serializePreflightProfile({ ...src, id: "user-1", name: "Shop Press" });
  const parsed = parsePreflightProfileJson(json);
  assert.ok(parsed);
  assert.equal(parsed.id, "user-1");
  assert.equal(parsed.name, "Shop Press");
  assert.equal(parsed.baseStandard, "pdfx1a");
  assert.equal(parsed.requireBleedBox, true);
  assert.equal(parsed.builtIn, undefined);
  assert.equal(parsePreflightProfileJson("{bad json"), null);
  assert.equal(parsePreflightProfileJson(JSON.stringify({ name: "X", baseStandard: "invalid" })), null);
});
