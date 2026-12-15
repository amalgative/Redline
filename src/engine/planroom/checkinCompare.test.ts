import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STYLE, type RectangleMarkup } from "../scene/markup";
import type { CompareSummary } from "../compare/compareRun";
import { analyzeCheckinImpact, buildAffectedMarkupPatches, describeCheckinImpact } from "./checkinCompare";

function rect(id: string, page: number, x: number, y: number, width: number, height: number, subject = "Comment"): RectangleMarkup {
  return {
    ...DEFAULT_STYLE,
    id,
    type: "rectangle",
    page,
    layerId: null,
    x,
    y,
    width,
    height,
    author: "Tester",
    createdAt: 1000,
    subject,
  };
}

function fakeSummary(clouds: RectangleMarkup[], added = 1, removed = 1, changed = 0): CompareSummary {
  const pages = new Map<number, RectangleMarkup[]>();
  for (const c of clouds) {
    const list = pages.get(c.page) ?? [];
    list.push(c);
    pages.set(c.page, list);
  }
  return {
    cancelled: false,
    toleranceUsed: 2,
    pages: [...pages.entries()].map(([p, ms]) => ({
      pair: { original: p, revised: p },
      markups: ms,
      added,
      removed,
      changed,
      droppedRegions: 0,
      offPageRegions: 0,
      sizeMismatch: null,
      skipped: false,
    })),
  };
}

test("analyzeCheckinImpact detects overlapping markups within margin and ignores compare clouds", () => {
  const diffCloud = rect("cmp1", 0, 100, 100, 80, 60, "Compare difference");
  const summary = fakeSummary([diffCloud], 1, 0, 0);

  const existing = [
    rect("m-overlap", 0, 120, 110, 40, 20, "Callout"),
    rect("m-near", 0, 183, 120, 30, 20, "Note"), // within 4pt margin of maxX=180
    rect("m-far", 0, 300, 300, 40, 20, "Far"),
    rect("m-other-page", 1, 120, 110, 40, 20, "OtherPage"),
    rect("m-old-checkin", 0, 110, 110, 40, 20, "Check-in v1 change"),
  ];

  const impact = analyzeCheckinImpact(summary, existing, { versionLabel: "v2" });
  assert.deepEqual(
    impact.affected.map((a) => a.id),
    ["m-overlap", "m-near"],
  );
  assert.equal(impact.unaffectedCount, 2);
  assert.equal(impact.clouds.length, 1);
  assert.equal(impact.clouds[0]!.subject, "Check-in v2 change");
  assert.notEqual(impact.clouds[0]!.id, "cmp1");
});

test("buildAffectedMarkupPatches flags affected markups idempotently without losing existing comments", () => {
  const m1 = { ...rect("m1", 0, 100, 100, 50, 50), comments: "Verify beam size." };
  const m2 = rect("m2", 0, 110, 110, 50, 50);
  const affected = [
    { id: "m1", page: 0, overlappingRegions: 1 },
    { id: "m2", page: 0, overlappingRegions: 2 },
  ];

  const first = buildAffectedMarkupPatches([m1, m2], affected, "v4");
  assert.equal(first.length, 2);
  assert.equal(first[0]!.patch.status, "Review");
  assert.match(first[0]!.patch.comments!, /^Verify beam size\.\n\[Check-in v4\]/);
  assert.equal(first[1]!.patch.comments, "[Check-in v4] Drawing changed under this markup.");

  // Re-running after applying patches produces zero new patches (idempotent).
  const applied = [
    { ...m1, ...first[0]!.patch },
    { ...m2, ...first[1]!.patch },
  ];
  assert.deepEqual(buildAffectedMarkupPatches(applied, affected, "v4"), []);
});

test("describeCheckinImpact handles changed regions, clean sheets, and singular/plural", () => {
  const zero = analyzeCheckinImpact({ cancelled: false, toleranceUsed: 2, pages: [] }, []);
  assert.match(
    describeCheckinImpact(zero, { version: 2, slipSheeted: true, flaggedCount: 0, cloudsAdded: 0 }),
    /Checked in as v2 and slip-sheeted open copy\. No drawing changes found vs previous version\. The check-out is released\./,
  );

  const cloud = rect("c", 0, 10, 10, 20, 20);
  const one = analyzeCheckinImpact(fakeSummary([cloud], 1, 0, 0), [rect("m1", 0, 15, 15, 10, 10)]);
  assert.match(
    describeCheckinImpact(one, { version: 3, slipSheeted: true, flaggedCount: 1, cloudsAdded: 1 }),
    /1 changed region detected\. 1 markup flagged for Review\. Added 1 change cloud\./,
  );
});
