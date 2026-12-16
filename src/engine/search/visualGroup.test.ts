import assert from "node:assert/strict";
import { test } from "node:test";
import { LABEL_KEY } from "../scene/markupLabel";
import type { VisualHit } from "./visualSearch";
import {
  buildAutoCountMarkups,
  filterVisualHitsByMinScore,
  groupVisualHits,
} from "./visualGroup";

function hit(
  id: string,
  page: number,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  score: number,
): VisualHit {
  return { id, docId: "doc-1", page, bounds, score, rotation: 0, thumbnail: null };
}

test("filterVisualHitsByMinScore filters hits cleanly", () => {
  const hits = [
    hit("a", 0, { minX: 10, minY: 10, maxX: 20, maxY: 20 }, 0.92),
    hit("b", 0, { minX: 30, minY: 10, maxX: 40, maxY: 20 }, 0.75),
    hit("c", 1, { minX: 10, minY: 10, maxX: 20, maxY: 20 }, 0.68),
  ];
  assert.deepEqual(filterVisualHitsByMinScore(hits, 0).map((h) => h.id), ["a", "b", "c"]);
  assert.deepEqual(filterVisualHitsByMinScore(hits, 0.75).map((h) => h.id), ["a", "b"]);
  assert.deepEqual(filterVisualHitsByMinScore(hits, 0.9).map((h) => h.id), ["a"]);
});

test("groupVisualHits groups by page ascending and sorts by page geometry or score", () => {
  const hits = [
    hit("p2-low", 2, { minX: 10, minY: 10, maxX: 30, maxY: 30 }, 0.95),
    hit("p0-bottom", 0, { minX: 10, minY: 100, maxX: 30, maxY: 120 }, 0.99),
    hit("p0-top-right", 0, { minX: 200, minY: 500, maxX: 220, maxY: 520 }, 0.72),
    hit("p0-top-left", 0, { minX: 50, minY: 500, maxX: 70, maxY: 520 }, 0.84),
  ];

  const byPage = groupVisualHits(hits, "page");
  assert.deepEqual(byPage.map((g) => g.page), [0, 2]);
  assert.deepEqual(
    byPage[0]!.hits.map((h) => h.id),
    ["p0-top-left", "p0-top-right", "p0-bottom"],
  );

  const byScore = groupVisualHits(hits, "score");
  assert.deepEqual(byScore.map((g) => g.page), [0, 2]);
  assert.deepEqual(
    byScore[0]!.hits.map((h) => h.id),
    ["p0-bottom", "p0-top-left", "p0-top-right"],
  );

  // Hits across multiple open documents keep per-document page groups separate.
  const multiDoc: VisualHit[] = [
    hit("d1-p0", 0, { minX: 10, minY: 10, maxX: 20, maxY: 20 }, 0.9),
    { ...hit("d2-p0", 0, { minX: 10, minY: 10, maxX: 20, maxY: 20 }, 0.85), docId: "doc-2" },
    { ...hit("d2-p1", 1, { minX: 10, minY: 10, maxX: 20, maxY: 20 }, 0.8), docId: "doc-2" },
  ];
  const multiGrouped = groupVisualHits(multiDoc, "page");
  assert.deepEqual(
    multiGrouped.map((g) => `${g.docId}:${g.page}`),
    ["doc-1:0", "doc-2:0", "doc-2:1"],
  );
});

test("buildAutoCountMarkups applies takeoff metadata, label, style, and optional shared groupId", () => {
  const hits = [
    hit("h1", 0, { minX: 10, minY: 20, maxX: 30, maxY: 60 }, 0.91),
    hit("h2", 2, { minX: 100, minY: 200, maxX: 140, maxY: 240 }, 0.88),
  ];

  const grouped = buildAutoCountMarkups(
    hits,
    {
      subject: " Duplex Receptacle ",
      label: " E-1 ",
      color: "#1e88e5",
      countStyle: "checkmark",
      groupAsOne: true,
      author: "drafter",
    },
    (page) => `layer-${page}`,
    { stamp: 1000, groupId: "grp-1", makeId: (i) => `m-${i}` },
  );

  assert.equal(grouped.length, 2);
  assert.equal(grouped[0]!.id, "m-0");
  assert.equal(grouped[0]!.x, 20);
  assert.equal(grouped[0]!.y, 40);
  assert.equal(grouped[0]!.layerId, "layer-0");
  assert.equal(grouped[0]!.subject, "Duplex Receptacle");
  assert.equal(grouped[0]!.strokeColor, "#1e88e5");
  assert.equal(grouped[0]!.countStyle, "checkmark");
  assert.equal(grouped[0]!.author, "drafter");
  assert.equal(grouped[0]!.groupId, "grp-1");
  assert.equal(grouped[0]!.custom?.[LABEL_KEY], "E-1");

  assert.equal(grouped[1]!.id, "m-1");
  assert.equal(grouped[1]!.page, 2);
  assert.equal(grouped[1]!.x, 120);
  assert.equal(grouped[1]!.y, 220);
  assert.equal(grouped[1]!.layerId, "layer-2");
  assert.equal(grouped[1]!.groupId, "grp-1");

  const ungrouped = buildAutoCountMarkups(
    [hits[0]!],
    {
      subject: "   ",
      label: "   ",
      color: "#e5484d",
      groupAsOne: true,
    },
    () => null,
    { stamp: 2000 },
  );
  assert.equal(ungrouped.length, 1);
  assert.equal(ungrouped[0]!.subject, "Visual search");
  assert.equal(ungrouped[0]!.groupId, undefined);
  assert.equal(ungrouped[0]!.custom, undefined);
});
