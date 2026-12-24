import { test } from "node:test";
import assert from "node:assert/strict";
import {
  auditBrokenCallouts,
  buildSpecBookCrossLinks,
  exportCalloutAuditCsv,
  indexSpecBookSections,
  repairBrokenLinks,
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

test("auditBrokenCallouts resolves sheet labels, flags case mismatch, and repairBrokenLinks repairs/removes", () => {
  const existingLinks = [
    { id: "l-page", page: 0, x: 0, y: 0, width: 10, height: 10, title: "See A-401", action: { kind: "jumpPage" as const, page: 12, zoom: "inherit" as const } },
    { id: "l-case", page: 0, x: 20, y: 0, width: 10, height: 10, title: "Pump", action: { kind: "jumpPlace" as const, place: "pump detail" } },
    { id: "l-empty", page: 0, x: 40, y: 0, width: 10, height: 10, title: "Dead file", action: { kind: "openFile" as const, path: "" } },
  ];
  const report = auditBrokenCallouts({
    pageRuns: [
      {
        page: 0,
        runs: [
          { str: "SEE 3/A401 AND ELEV 2/A-201", x: 10, y: 10, width: 180, height: 10 },
          { str: "ALSO N/A-999 AND 4/S-888", x: 10, y: 30, width: 160, height: 10 },
        ],
      },
    ],
    pageLabels: ["A-101 Floor Plan", "A-401 Details", "A-201 Elevations"],
    pageCount: 3,
    places: [{ id: "p1", name: "Pump Detail", page: 1, x: 10, y: 10 }],
    existingLinks,
  });
  // A401 and A-201 resolve cleanly against full page labels; A-999 and S-888 flagged.
  assert.equal(report.missingSheetCount, 2);
  assert.equal(report.brokenLinkCount, 3);

  const repairedOnly = repairBrokenLinks(existingLinks, report.findings, "repair");
  assert.equal(repairedOnly.repaired, 2);
  assert.equal(repairedOnly.removed, 0);
  assert.deepEqual(repairedOnly.links[0]?.action, { kind: "jumpPage", page: 1, zoom: "inherit" });
  assert.deepEqual(repairedOnly.links[1]?.action, { kind: "jumpPlace", place: "Pump Detail" });
  assert.equal(repairedOnly.links.length, 3);

  const both = repairBrokenLinks(existingLinks, report.findings, "both");
  assert.equal(both.repaired, 2);
  assert.equal(both.removed, 1);
  assert.equal(both.links.length, 2);

  const removedOnly = repairBrokenLinks(existingLinks, report.findings, "remove");
  assert.equal(removedOnly.removed, 3);
  assert.equal(removedOnly.links.length, 0);
});

test("auditBrokenCallouts flags missing sheet referenced by Draft See index/sheet back-ref", () => {
  const report = auditBrokenCallouts({
    pageRuns: [
      {
        page: 0,
        runs: [{ str: "See 2/A-999 and See 1/A-201", x: 10, y: 10, width: 180, height: 10 }],
      },
    ],
    pageLabels: ["A-101 Plan", "A-201 Elevations"],
    pageCount: 2,
    places: [],
    existingLinks: [],
  });
  assert.equal(report.missingSheetCount, 1);
  assert.equal(report.findings[0]?.label, "Missing sheet A-999");
  assert.match(report.findings[0]?.detail ?? "", /See 2\/A-999/);
});
