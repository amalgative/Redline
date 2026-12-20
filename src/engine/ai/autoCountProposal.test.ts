import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bucketAutoCountByConfidence,
  buildAutoCountVerifyPrompt,
  filterAndSelectAutoCountHits,
  parseAutoCountVerifyDecisions,
  summarizeAutoCountProposal,
  visualHitKey,
} from "./autoCountProposal.ts";
import type { VisualHit } from "../search/visualSearch.ts";

const makeHit = (page: number, x: number, score: number): VisualHit => ({
  id: `h-${page}-${x}`,
  docId: "d1",
  page,
  score,
  rotation: 0,
  thumbnail: "",
  bounds: { minX: x, minY: 10, maxX: x + 20, maxY: 30 },
});

test("filterAndSelectAutoCountHits filters score and excludes rejected candidates", () => {
  const h1 = makeHit(0, 10, 0.92);
  const h2 = makeHit(0, 50, 0.81);
  const h3 = makeHit(1, 90, 0.65);
  const excluded = new Set<string>([visualHitKey(h2)]);

  const { candidates, selected } = filterAndSelectAutoCountHits([h1, h2, h3], {
    minScore: 0.75,
    excludedKeys: excluded,
  });
  assert.equal(candidates.length, 2);
  assert.equal(selected.length, 1);
  assert.equal(selected[0], h1);

  const summary = summarizeAutoCountProposal(candidates, selected);
  assert.equal(summary.total, 2);
  assert.equal(summary.selected, 1);
  assert.equal(summary.excluded, 1);
  assert.equal(summary.pageCount, 1);
  assert.equal(summary.maxScore, 0.92);
  assert.equal(summary.minScore, 0.81);
});

test("bucketAutoCountByConfidence, prompt builder, and tolerant JSON decision parser work", () => {
  const high = makeHit(0, 10, 0.91);
  const med1 = makeHit(0, 40, 0.78);
  const med2 = makeHit(0, 80, 0.69);
  const low = makeHit(1, 20, 0.55);

  const buckets = bucketAutoCountByConfidence([high, med1, med2, low]);
  assert.equal(buckets.high.length, 1);
  assert.equal(buckets.medium.length, 2);
  assert.equal(buckets.low.length, 1);

  const prompt = buildAutoCountVerifyPrompt(buckets.medium, "Duplex Outlet");
  assert.ok(prompt.includes("Duplex Outlet"));
  assert.ok(prompt.includes(med1.id));

  const valid = new Set([med1.id, med2.id]);
  const decisions = parseAutoCountVerifyDecisions(
    `Here are the checks:\n\`\`\`json\n{"${med1.id}": true, "${med2.id}": false, "bogus": false}\n\`\`\``,
    valid,
  );
  assert.equal(decisions.get(med1.id), true);
  assert.equal(decisions.get(med2.id), false);
  assert.equal(decisions.has("bogus"), false);
});
