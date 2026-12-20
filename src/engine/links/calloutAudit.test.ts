import { test } from "node:test";
import assert from "node:assert/strict";
import {
  auditBrokenCallouts,
  buildSpecBookCrossLinks,
  exportCalloutAuditCsv,
  indexSpecBookSections,
} from "./calloutAudit.ts";

test("indexSpecBookSections and buildSpecBookCrossLinks create deduplicated CSI links", () => {
  const specPages = [
    { page: 0, runs: [{ str: "SECTION 09 29 00 GYPSUM BOARD", x: 10, y: 700, width: 180, height: 12 }] },
    { page: 4, runs: [{ str: "SECTION 23 05 00 COMMON WORK RESULTS FOR HVAC", x: 10, y: 700, width: 220, height: 12 }] },
  ];
  const targets = indexSpecBookSections(specPages, "/proj/specs.pdf");
  assert.equal(targets.length, 2);
  assert.equal(targets[0]!.code, "09 29 00");
  assert.equal(targets[1]!.page, 4);

  const drawingRuns = [
    { page: 1, runs: [{ str: "SEE 09 29 00 AND 23-05-00", x: 50, y: 200, width: 120, height: 10 }] },
  ];
  const links = buildSpecBookCrossLinks({
    pageRuns: drawingRuns,
    targets,
    sourceDocPath: "/proj/drawings.pdf",
  });
  assert.equal(links.length, 2);
  assert.equal(links[0]!.action.kind, "openFile");
  assert.equal(links[0]!.action.path, "specs.pdf");

  const dupes = buildSpecBookCrossLinks({
    pageRuns: drawingRuns,
    targets,
    sourceDocPath: "/proj/drawings.pdf",
    existingLinks: links,
  });
  assert.equal(dupes.length, 0);
});

test("auditBrokenCallouts flags missing sheets, missing specs, and broken links", () => {
  const specTargets = indexSpecBookSections([
    { page: 0, runs: [{ str: "SECTION 09 29 00 GYPSUM BOARD", x: 0, y: 0, width: 100, height: 10 }] },
  ]);
  const report = auditBrokenCallouts({
    pageRuns: [
      {
        page: 0,
        runs: [
          { str: "SEE 3/A-999 AND SECTION 07 21 00", x: 10, y: 10, width: 150, height: 10 },
          { str: "SEE SHEET A-101", x: 10, y: 30, width: 80, height: 10 },
        ],
      },
    ],
    pageLabels: ["A-101"],
    pageCount: 1,
    places: [],
    specTargets,
    existingLinks: [
      { id: "bad1", page: 0, x: 0, y: 0, width: 10, height: 10, action: { kind: "jumpPage", page: 9 } },
      { id: "bad2", page: 0, x: 0, y: 0, width: 10, height: 10, action: { kind: "jumpPlace", place: "Missing" } },
      { id: "bad3", page: 0, x: 0, y: 0, width: 10, height: 10, action: { kind: "openFile", path: "" } },
    ],
  });
  assert.equal(report.missingSheetCount, 1);
  assert.equal(report.missingSpecCount, 1);
  assert.equal(report.brokenLinkCount, 3);
  const csv = exportCalloutAuditCsv(report);
  assert.match(csv, /missing-sheet/);
  assert.match(csv, /missing-spec/);
  assert.match(csv, /broken-link/);
});
