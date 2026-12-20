import test from "node:test";
import assert from "node:assert/strict";
import { detectIncomingDraftRevision, planDraftRevisionRoundTrip } from "./draftRevisionPipeline";
import { PICKUP_STATUS_FOR_PICKUP } from "./draftPickups";
import { SLIP_CONFLICT_TAG } from "../batch/slipConflictQueue";
import type { Markup, RectangleMarkup } from "../scene/markup";
import type { CompareSummary } from "../compare/compareRun";

function rectMarkup(id: string, x: number, y: number, width: number, height: number, extra: Partial<RectangleMarkup> = {}): RectangleMarkup {
  return {
    id,
    type: "rectangle",
    page: 0,
    layerId: "default",
    x,
    y,
    width,
    height,
    bounds: { minX: x, minY: y, maxX: x + width, maxY: y + height },
    author: "A",
    createdAt: 1,
    modifiedAt: 1,
    style: {
      strokeColor: "#ff0000",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 0,
      lineStyle: "solid",
    },
    ...extra,
  } as unknown as RectangleMarkup;
}

test("detectIncomingDraftRevision prefers sha256 then mtimeMs then size", () => {
  assert.equal(
    detectIncomingDraftRevision(
      { path: "/a.pdf", size: 10, mtimeMs: 100, sha256: "abc" },
      { path: "/a.pdf", size: 10, mtimeMs: 200, sha256: "abc" },
    ),
    false,
  );
  assert.equal(
    detectIncomingDraftRevision(
      { path: "/a.pdf", size: 10, mtimeMs: 100, sha256: "abc" },
      { path: "/a.pdf", size: 10, mtimeMs: 100, sha256: "def" },
    ),
    true,
  );
  assert.equal(
    detectIncomingDraftRevision(
      { path: "/a.pdf", size: 10, mtimeMs: 100 },
      { path: "/a.pdf", size: 10, mtimeMs: 150 },
    ),
    true,
  );
  assert.equal(
    detectIncomingDraftRevision(
      { path: "/a.pdf", size: 10 },
      { path: "/a.pdf", size: 12 },
    ),
    true,
  );
});

test("planDraftRevisionRoundTrip migrates resized markups, flags diff conflicts, and queues back-checks", () => {
  const m1 = rectMarkup("m1", 100, 100, 40, 20, { status: PICKUP_STATUS_FOR_PICKUP, comments: "Check duct" });
  const m2 = rectMarkup("m2", 400, 400, 40, 20, { status: "Closed" });
  const diff: CompareSummary = {
    pages: [
      {
        pair: { original: 0, revised: 0, label: "A-101" },
        markups: [rectMarkup("diff-1", 190, 190, 100, 100)],
        added: 1,
        removed: 0,
        changed: 0,
      },
    ],
    cancelled: false,
    toleranceUsed: 2,
  } as unknown as CompareSummary;

  const plan = planDraftRevisionRoundTrip({
    oldMarkups: [m1 as unknown as Markup, m2 as unknown as Markup],
    oldPageSize: { width: 500, height: 500 },
    newPageSize: { width: 1000, height: 1000 },
    revisionLabel: "Rev B",
    diffResult: diff,
    author: "QA",
    now: 5000,
  });

  assert.equal(plan.summary.resized, true);
  assert.equal(plan.summary.migratedCount, 2);
  assert.equal(plan.summary.openPickupCount, 1);
  assert.equal(plan.summary.backCheckAddedCount, 1);
  assert.deepEqual(plan.conflictIds, ["m1"]);
  assert.ok(plan.migratedMarkups[0]!.comments?.includes(SLIP_CONFLICT_TAG));
  const migratedRect = plan.migratedMarkups[0] as unknown as RectangleMarkup;
  assert.equal(Math.round(migratedRect.x), 200);
});
