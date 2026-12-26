import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildZip } from "../export/zipArchive";
import {
  CD_SET_PACKAGE_FORMAT,
  SUBMITTAL_PACKAGE_FORMAT,
  SUBMITTAL_PACKAGE_VERSION,
  formatSubmittalPackageForReview,
  formatSubmittalTransmittalNote,
  parseSubmittalManifest,
  parseSubmittalPackageZip,
} from "./submittalPackage";

const ENC = new TextEncoder();
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const DRAFT_SUBMITTAL = join(ROOT, "..", "Amalgative Draft", "src", "bim", "io", "submittalPackage.ts");
const DRAFT_CD_SET = join(ROOT, "..", "Amalgative Draft", "src", "bim", "io", "cdSetPackage.ts");
const RECORD_HANDOFF = join(ROOT, "..", "Amalgative Record", "src", "ipc", "draft-handoff.ts");
const SEQ_SUBMITTAL = join(ROOT, "..", "Amalgative Sequence", "src", "io", "export", "submittalPackageZip.ts");

test("parseSubmittalPackageZip parses Draft v0.9.25 submittal bundle with .amspec book", async () => {
  const manifest = {
    format: SUBMITTAL_PACKAGE_FORMAT,
    version: SUBMITTAL_PACKAGE_VERSION,
    projectName: "Riverfront Clinic",
    projectNumber: "26-104",
    generatedAt: "2026-12-24T12:00:00.000Z",
    counts: { levels: 2, elements: 48, views: 6, sheets: 2, specItems: 1, takeoffGrandTotal: 12450 },
  };
  const specBook = {
    format: "amalgative-spec",
    schemaVersion: 1,
    classification: "csi-masterformat",
    project: { name: "Riverfront Clinic", number: "26-104" },
    updatedAt: "2026-12-24T12:00:00.000Z",
    items: [
      {
        id: "spec-1",
        code: "03 30 00",
        division: "03",
        title: "Cast-in-Place Concrete",
        keynote: "CIP",
        status: "active",
        mode: "outline",
        metadata: { fireRating: "2 hr" },
      },
    ],
  };

  const zip = buildZip([
    { name: "manifest.json", data: ENC.encode(JSON.stringify(manifest)) },
    { name: "quantity-takeoff.csv", data: ENC.encode("Category,Qty\nWall,12\n") },
    { name: "sheets-index.csv", data: ENC.encode('Number,Name,Viewports\nA1.01,"Floor Plan, Level 1",3\nS1.01,Foundation,2\n') },
    { name: "elements-summary.csv", data: ENC.encode("Category,Count\nDoor,14\nWall,34\n") },
    { name: "spec-book.amspec.json", data: ENC.encode(JSON.stringify(specBook)) },
    { name: "submittal-log.csv", data: ENC.encode("Code,Title\n03 30 00,Cast-in-Place Concrete\n") },
  ]);

  const parsed = await parseSubmittalPackageZip(zip);
  assert.equal(parsed.manifest.projectName, "Riverfront Clinic");
  assert.equal(parsed.manifest.counts.takeoffGrandTotal, 12450);
  assert.equal(parsed.sheets.length, 2);
  assert.equal(parsed.sheets[0]?.name, "Floor Plan, Level 1");
  assert.equal(parsed.sheets[0]?.viewports, 3);
  assert.deepEqual(parsed.elementSummary, [
    { category: "Door", count: 14 },
    { category: "Wall", count: 34 },
  ]);
  assert.equal(parsed.specBook?.items.length, 1);
  assert.equal(parsed.specBook?.items[0]?.code, "03 30 00");
  assert.ok(parsed.quantityTakeoffCsv?.includes("Wall,12"));
  assert.ok(parsed.submittalLogCsv?.includes("03 30 00"));

  const note = formatSubmittalTransmittalNote(parsed);
  assert.match(note, /Riverfront Clinic \(26-104\)/);
  assert.match(note, /Sheets \(2\): A1\.01, S1\.01/);
  assert.match(note, /Submittal log entries: 1/);

  const review = formatSubmittalPackageForReview(parsed);
  assert.equal(review.pages, 1);
  assert.match(review.text, /03 30 00/);
  assert.match(review.text, /Cast-in-Place Concrete/);

  const noSpecZip = buildZip([
    { name: "manifest.json", data: ENC.encode(JSON.stringify({ ...manifest, counts: { ...manifest.counts, specItems: 0 } })) },
    { name: "sheets-index.csv", data: ENC.encode("Number,Name,Viewports\nA1.01,Level 1,2\n") },
  ]);
  const noSpecParsed = await parseSubmittalPackageZip(noSpecZip);
  const noSpecReview = formatSubmittalPackageForReview(noSpecParsed);
  assert.equal(noSpecReview.pages, 1);
  assert.match(noSpecReview.text, /Sheets Index:/);
  assert.match(noSpecReview.text, /A1\.01: Level 1/);
});

test("parseSubmittalManifest rejects unknown format or version", () => {
  assert.throws(() => parseSubmittalManifest({ format: "other", version: 1 }), /Unsupported Draft package format/);
  assert.throws(
    () => parseSubmittalManifest({ format: SUBMITTAL_PACKAGE_FORMAT, version: 9 }),
    /Unsupported submittal package version/,
  );
});

test("submittalPackage entry names match Amalgative Draft when sibling repo is present", (t) => {
  if (!existsSync(DRAFT_SUBMITTAL)) {
    t.skip("Sibling Amalgative Draft checkout not present (standalone CI)");
    return;
  }
  const draftSrc = readFileSync(DRAFT_SUBMITTAL, "utf8");
  assert.match(draftSrc, new RegExp(`format:\\s*"${SUBMITTAL_PACKAGE_FORMAT}"`));
  assert.match(draftSrc, new RegExp(`version:\\s*${SUBMITTAL_PACKAGE_VERSION}\\b`));
  for (const name of [
    "manifest.json",
    "quantity-takeoff.csv",
    "sheets-index.csv",
    "elements-summary.csv",
    "spec-book.amspec.json",
    "submittal-log.csv",
  ]) {
    assert.ok(draftSrc.includes(`"${name}"`), `Draft submittalPackage.ts missing entry "${name}"`);
  }
});

test("parseSubmittalPackageZip parses Sequence v0.9.42 submittal bundle with finish schedule and PDFs", async () => {
  const manifest = {
    format: SUBMITTAL_PACKAGE_FORMAT,
    version: SUBMITTAL_PACKAGE_VERSION,
    generator: "amalgative-sequence",
    projectName: "Harbor Lobby",
    projectNumber: "SEQ-42",
    generatedAt: "2026-12-24T15:00:00.000Z",
    counts: { levels: 0, elements: 3, views: 2, sheets: 2, specItems: 1, takeoffGrandTotal: 4200 },
  };
  const zip = buildZip([
    { name: "manifest.json", data: ENC.encode(JSON.stringify(manifest)) },
    { name: "sheets-index.csv", data: ENC.encode("Number,Name,Viewports\nID-1,Lobby Board,1\n") },
    { name: "submittal-log.csv", data: ENC.encode("Number,Title,Revision,Date,Status\nID-1,Lobby Board,A,2026-12-24,Open\n") },
    { name: "finish-schedule.csv", data: ENC.encode("Key,Item\nF-1,Oak Slat Panel\n") },
    { name: "transmittal-cover.pdf", data: ENC.encode("%PDF-1.4\n%stub\n") },
    { name: "design-board-sheets.pdf", data: ENC.encode("%PDF-1.4\n%stub2\n") },
  ]);
  const parsed = await parseSubmittalPackageZip(zip);
  assert.equal(parsed.manifest.generator, "amalgative-sequence");
  assert.ok(parsed.finishScheduleCsv?.includes("Oak Slat Panel"));
  assert.deepEqual(
    parsed.bundledPdfs.map((p) => p.name),
    ["design-board-sheets.pdf", "transmittal-cover.pdf"],
  );
  assert.match(formatSubmittalTransmittalNote(parsed), /Bundled PDFs: 2\./);
  assert.match(formatSubmittalPackageForReview(parsed).text, /Finish Schedule:/);
});

test("submittalPackage entry names match Amalgative Sequence when sibling repo is present", (t) => {
  if (!existsSync(SEQ_SUBMITTAL)) {
    t.skip("Sibling Amalgative Sequence checkout not present (standalone CI)");
    return;
  }
  const seqSrc = readFileSync(SEQ_SUBMITTAL, "utf8");
  assert.match(seqSrc, new RegExp(`SEQUENCE_SUBMITTAL_PACKAGE_FORMAT\\s*=\\s*"${SUBMITTAL_PACKAGE_FORMAT}"`));
  assert.match(seqSrc, new RegExp(`SEQUENCE_SUBMITTAL_PACKAGE_VERSION\\s*=\\s*${SUBMITTAL_PACKAGE_VERSION}\\b`));
  for (const name of [
    "manifest.json",
    "sheets-index.csv",
    "submittal-log.csv",
    "finish-schedule.csv",
    "transmittal-cover.pdf",
    "design-board-sheets.pdf",
  ]) {
    assert.ok(seqSrc.includes(`"${name}"`), `Sequence submittalPackageZip.ts missing entry "${name}"`);
  }
});

test("parseSubmittalPackageZip parses Draft 0.9.30 Full CD Set ZIP with schedules and PDFs", async () => {
  const manifest = {
    format: CD_SET_PACKAGE_FORMAT,
    version: SUBMITTAL_PACKAGE_VERSION,
    projectName: "Civic Library",
    projectNumber: "26-305",
    generatedAt: "2026-12-26T18:00:00.000Z",
    counts: { levels: 3, elements: 112, views: 9, sheets: 4, specItems: 0, takeoffGrandTotal: 45000 },
    files: ["sheets-index.csv", "schedules/doors.csv", "schedules/rooms.csv", "sheets-set.pdf", "project-manual.pdf", "manifest.json"],
  };
  const zip = buildZip([
    { name: "manifest.json", data: ENC.encode(JSON.stringify(manifest)) },
    { name: "sheets-index.csv", data: ENC.encode("Number,Name,Viewports\nA1.01,Level 1 Plan,2\nA2.01,Elevations,4\n") },
    { name: "schedules/doors.csv", data: ENC.encode("Mark,Type,Level\nD101,Single,L1\nD102,Double,L1\n") },
    { name: "schedules/rooms.csv", data: ENC.encode("Number,Name,Level\n101,Lobby,L1\n") },
    { name: "sheets-set.pdf", data: ENC.encode("%PDF-1.4\n%sheets\n") },
    { name: "project-manual.pdf", data: ENC.encode("%PDF-1.4\n%manual\n") },
  ]);
  const parsed = await parseSubmittalPackageZip(zip);
  assert.equal(parsed.packageKind, "cd-set");
  assert.equal(parsed.manifest.format, CD_SET_PACKAGE_FORMAT);
  assert.equal(parsed.sheets.length, 2);
  assert.deepEqual(parsed.scheduleCounts, { doors: 2, rooms: 1 });
  assert.ok(parsed.sheetsPdf && parsed.sheetsPdf.byteLength > 0);
  assert.ok(parsed.specManualPdf && parsed.specManualPdf.byteLength > 0);
  assert.equal(parsed.bundledPdfs.length, 2);
  assert.match(formatSubmittalTransmittalNote(parsed), /Draft CD Set/);
  assert.match(formatSubmittalTransmittalNote(parsed), /doors \(2\)/);
  assert.match(formatSubmittalPackageForReview(parsed).text, /Draft CD Set: Civic Library/);
});

test("CD Set ZIP format and entries match Amalgative Draft and Record when sibling repos are present", (t) => {
  if (!existsSync(DRAFT_CD_SET)) {
    t.skip("Sibling Amalgative Draft checkout not present (standalone CI)");
    return;
  }
  const draftSrc = readFileSync(DRAFT_CD_SET, "utf8");
  assert.match(draftSrc, new RegExp(`format:\\s*"${CD_SET_PACKAGE_FORMAT}"`));
  for (const name of [
    "manifest.json",
    "quantity-takeoff.csv",
    "sheets-index.csv",
    "elements-summary.csv",
    "schedules/doors.csv",
    "schedules/windows.csv",
    "schedules/rooms.csv",
    "schedules/walls.csv",
    "sheets-set.pdf",
    "spec-book.amspec.json",
    "submittal-log.csv",
    "project-manual.pdf",
  ]) {
    assert.ok(draftSrc.includes(`"${name}"`), `Draft cdSetPackage.ts missing entry "${name}"`);
  }
  if (existsSync(RECORD_HANDOFF)) {
    const recordSrc = readFileSync(RECORD_HANDOFF, "utf8");
    assert.match(recordSrc, new RegExp(`CD_SET_FORMAT\\s*=\\s*['"]${CD_SET_PACKAGE_FORMAT}['"]`));
  }
});
