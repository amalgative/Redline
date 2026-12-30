import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractScheduleItemCounts,
  formatReconcileMarkdown,
  reconcileScheduleAndTakeoff,
  summarizeTakeoffMarkups,
} from "./takeoffReconcile.ts";
import {
  compareDeclaredToCalibration,
  parseDeclaredScaleNotation,
} from "./scaleSanityCheck.ts";
import { splitCitations } from "./aiCitations.ts";
import { estimatePromptTokens } from "./contextMeter.ts";
import { extractResultIds, summarizeToolCallsForHistory } from "./aiHistory.ts";
import { buildAutoCountVisionPrompt } from "./autoCountProposal.ts";
import type { ExtractedSchedule } from "../schedule/extractSchedules.ts";
import type { Markup } from "../scene/markup.ts";

test("takeoffReconcile matches schedules against placed takeoff markups and sorts gaps first", () => {
  const tables: ExtractedSchedule[] = [
    {
      id: "t1",
      pageIndex: 1,
      title: "Door Schedule",
      bbox: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      headers: ["MARK", "QTY", "DESCRIPTION"],
      rows: [
        ["D-1", "4", "Single Flush"],
        ["D-2", "2", "Double Glass"],
        ["D-3", "1", "Overhead"],
      ],
      source: "grid",
      confidence: 0.9,
    },
  ];
  const sched = extractScheduleItemCounts(tables);
  assert.equal(sched.length, 3);
  const mk = (id: string, subject: string, count?: number): Markup =>
    ({
      id,
      type: "count",
      page: 0,
      subject,
      ...(count !== undefined ? { count } : {}),
    }) as unknown as Markup;
  const takeoff = summarizeTakeoffMarkups([
    mk("m1", "D-1", 4),
    mk("m2", "D-2", 1),
    mk("m3", "EXTRA", 1),
  ]);
  const report = reconcileScheduleAndTakeoff(sched, takeoff);
  assert.deepEqual(report.deltas.map((d) => `${d.label}:${d.status}`), [
    "D-3:missing_takeoff",
    "D-2:short",
    "EXTRA:unscheduled",
    "D-1:matched",
  ]);
  assert.equal(report.summary.matched, 1);
  assert.equal(report.summary.short, 1);
  assert.equal(report.summary.missingTakeoff, 1);
  assert.equal(report.summary.unscheduled, 1);
  const md = formatReconcileMarkdown(report);
  assert.match(md, /#markup:m2/);
  assert.match(md, /p\.2/);
});

test("scaleSanityCheck parses imperial, metric, and NTS notations and flags mismatch", () => {
  const arch = parseDeclaredScaleNotation('FLOOR PLAN  SCALE: 1/4" = 1\'-0"');
  assert.equal(arch.length, 1);
  assert.equal(arch[0]!.unit, "foot");
  const expectedFtPerPt = 1 / (0.25 * 72);
  const ok = compareDeclaredToCalibration(arch, {
    scaleX: expectedFtPerPt,
    scaleY: expectedFtPerPt,
    isAnisotropic: false,
    unit: "foot",
  });
  assert.equal(ok.status, "ok");

  const mismatch = compareDeclaredToCalibration(arch, {
    scaleX: expectedFtPerPt * 2,
    scaleY: expectedFtPerPt * 2,
    isAnisotropic: false,
    unit: "foot",
  });
  assert.equal(mismatch.status, "mismatch");
  assert.match(mismatch.message, /100\.0%/);

  const metric = parseDeclaredScaleNotation("SCALE 1:100");
  assert.equal(metric.length, 1);
  assert.equal(metric[0]!.unit, "meter");
  const nts = parseDeclaredScaleNotation("DIAGRAM - N.T.S.");
  assert.equal(compareDeclaredToCalibration(nts, null).status, "nts");
  assert.equal(compareDeclaredToCalibration(arch, null).status, "uncalibrated");
});

test("splitCitations extracts sheet numbers and #markup deep links while skipping non-sheets", () => {
  const segs = splitCitations("See A-101, S-201.2 and #markup:m42 (per ISO-32000 & RFI-01).");
  const cites = segs.filter((s) => s.type === "cite").map((s) => s.cite);
  assert.deepEqual(cites, [
    { kind: "sheet", sheet: "A-101", label: "A-101" },
    { kind: "sheet", sheet: "S-201.2", label: "S-201.2" },
    { kind: "markup", id: "m42", label: "#markup:m42" },
  ]);
});

test("estimatePromptTokens flags local context windows earlier than cloud", () => {
  const local = estimatePromptTokens({ draftText: "x".repeat(20000), imageCount: 2, isLocalModel: true });
  assert.equal(local.level, "warn");
  assert.match(local.label, /2 img/);
  const cloud = estimatePromptTokens({ draftText: "x".repeat(20000), imageCount: 2, isLocalModel: false });
  assert.equal(cloud.level, "ok");
});

test("aiHistory extracts IDs and caps compact tool-call summary", () => {
  assert.deepEqual(extractResultIds({ id: "m1", ids: ["m2", "m3"] }), ["m1", "m2", "m3"]);
  const line = summarizeToolCallsForHistory([
    { action: "measure.getScale", ok: true },
    { action: "measure.draw", ok: true, ids: ["m1", "m2"] },
    { action: "markup.delete", ok: false, refused: true },
  ]);
  assert.match(line, /^\[tools: measure\.getScale->ok; measure\.draw->ok \(ids: m1, m2\); markup\.delete->refused\]$/);
});

test("buildAutoCountVisionPrompt attaches reference crop first and caps candidates", () => {
  const out = buildAutoCountVisionPrompt(
    { dataUrl: "data:image/png;base64,REF", mediaType: "image/png" },
    Array.from({ length: 15 }, (_, i) => ({
      hitId: `h${i}`,
      page: 0,
      score: 0.72,
      dataUrl: `data:image/png;base64,C${i}`,
      mediaType: "image/png" as const,
    })),
    "Duplex Outlet",
  );
  assert.equal(out.includedIds.length, 12);
  assert.equal(out.images.length, 13);
  assert.equal(out.images[0]!.data, "REF");
  assert.match(out.prompt, /Image #1 is the reference symbol crop for "Duplex Outlet"/);
});
