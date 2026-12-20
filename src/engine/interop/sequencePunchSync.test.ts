import test from "node:test";
import assert from "node:assert/strict";
import type { PunchItem } from "../flags/punchList";
import type { SequenceSheetSnapshot } from "../../ipc/sequenceClient";
import {
  computeSequenceProgressUpdates,
  punchStatusToPercent,
  sequenceSnapshotTo4DStatusDoc,
} from "./sequencePunchSync";

const SAMPLE_SHEET: SequenceSheetSnapshot = {
  roomId: "r1",
  sheetId: "s1",
  title: "Master Schedule",
  columns: [
    { id: "c-task", name: "Task Name", index: 0 },
    { id: "c-start", name: "Start", index: 1 },
    { id: "c-finish", name: "Finish", index: 2 },
    { id: "c-pct", name: "% Complete", index: 3 },
    { id: "c-status", name: "Status", index: 4 },
  ],
  rows: [
    { id: "row-1", index: 0 },
    { id: "row-2", index: 1 },
  ],
  grid: [
    ["Level 1 Framing", "2026-12-01", "2026-12-10", "10", "In Progress"],
    ["Supply Duct Rough-in", "2026-12-05", "2026-12-20", "0", "Not Started"],
  ],
};

function punch(overrides: Partial<PunchItem>): PunchItem {
  return {
    id: "p1",
    number: "P-01",
    title: "Level 1 Framing",
    trade: "Structural",
    priority: "medium",
    punchStatus: "closed",
    page: 0,
    x: 10,
    y: 20,
    comments: "",
    photos: [],
    assignee: "",
    dueDate: "",
    createdAt: 1000,
    ...overrides,
  };
}

test("punchStatusToPercent maps all punch workflow states monotonically", () => {
  assert.equal(punchStatusToPercent("open"), 0);
  assert.equal(punchStatusToPercent("in_progress"), 35);
  assert.equal(punchStatusToPercent("ready_for_review"), 75);
  assert.equal(punchStatusToPercent("verified"), 95);
  assert.equal(punchStatusToPercent("closed"), 100);
});

test("computeSequenceProgressUpdates matches punches to rows and writes % Complete and Status", () => {
  const res = computeSequenceProgressUpdates(
    [
      punch({ id: "p1", title: "Level 1 Framing", punchStatus: "closed" }),
      punch({ id: "p2", title: "Supply Duct", trade: "HVAC", punchStatus: "ready_for_review" }),
      punch({ id: "p3", title: "Unrelated Landscape", trade: "Civil", punchStatus: "open" }),
    ],
    SAMPLE_SHEET,
  );
  assert.equal(res.matchedCount, 2);
  assert.equal(res.skippedCount, 1);
  assert.ok(res.writes.some((w) => w.rowId === "row-1" && w.columnId === "c-pct" && w.value === 100));
  assert.ok(res.writes.some((w) => w.rowId === "row-1" && w.columnId === "c-status" && w.value === "Complete"));
  assert.ok(res.writes.some((w) => w.rowId === "row-2" && w.columnId === "c-pct" && w.value === 75));
});

test("sequenceSnapshotTo4DStatusDoc overlays live punch completion onto 4D schedule entries", () => {
  const doc = sequenceSnapshotTo4DStatusDoc(SAMPLE_SHEET, [
    punch({ id: "p1", title: "Level 1 Framing", punchStatus: "closed" }),
  ]);
  assert.equal(doc.entries.length, 2);
  assert.equal(doc.entries[0]?.percentComplete, 100);
  assert.equal(doc.entries[0]?.status, "complete");
  assert.equal(doc.entries[1]?.percentComplete, 0);
  assert.equal(doc.entries[1]?.status, "notStarted");
});
