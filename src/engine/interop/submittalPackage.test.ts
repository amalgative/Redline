import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildZip } from "../export/zipArchive";
import {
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
  assert.throws(() => parseSubmittalManifest({ format: "other", version: 1 }), /Unsupported submittal package format/);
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
