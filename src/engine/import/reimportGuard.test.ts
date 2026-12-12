import { test } from "node:test";
import assert from "node:assert/strict";
import { claimRewrittenAnnots } from "./reimportGuard.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * The pure rule, in isolation. The real-file end of it is
 * `reimportGuard.preview.test.ts`, which drives the actual Preview-rewritten
 * PDF — this file pins the four conditions and, more importantly, the cases
 * where the rule must REFUSE to claim.
 */

function mk(id: string, subject: string, page = 0, type = "rectangle"): Markup {
  return {
    id, page, layerId: null, type, subject,
    x: 10, y: 10, width: 50, height: 50,
    strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "a", createdAt: 0,
  } as unknown as Markup;
}

test("an orphan whose subject matches a payload markup on its page is claimed", () => {
  const { skip, claimed } = claimRewrittenAnnots([mk("fresh-uuid", "rectangle")], [mk("m1", "rectangle")], new Set());
  assert.deepEqual([...skip], ["fresh-uuid"]);
  assert.equal(claimed[0]?.payloadId, "m1");
});

test("⚠⚠ an annotation carrying an UNKNOWN /NM still imports — that is the review round trip", () => {
  // Revu and Acrobat both write /NM. A reviewer's genuinely-new annotation
  // arrives with one, and swallowing it would lose their markup entirely. This
  // is the condition that makes the rule safe, so it gets the loudest test.
  const reviewer = mk("revu-nm-123", "rectangle");
  const { skip } = claimRewrittenAnnots([reviewer], [mk("m1", "rectangle")], new Set(["revu-nm-123"]));
  assert.equal(skip.size, 0, "an annotation with its own /NM was dropped");
});

test("⚠⚠ nothing is claimed in a document that carried no payload of ours", () => {
  // A PDF authored entirely in Preview: every annotation is legitimately
  // /NM-less, and claiming them would import NOTHING from it.
  const { skip } = claimRewrittenAnnots([mk("a", "rectangle"), mk("b", "note")], [], new Set());
  assert.equal(skip.size, 0);
});

test("⚠ the budget is one-to-one — two orphans cannot be swallowed by one markup", () => {
  const { skip } = claimRewrittenAnnots(
    [mk("o1", "rectangle"), mk("o2", "rectangle")],
    [mk("m1", "rectangle")],
    new Set(),
  );
  assert.equal(skip.size, 1, "one payload markup absorbed both orphans");
});

test("…and two payload markups DO absorb two orphans", () => {
  // The counterpart: the budget must not be so tight that a real duplicate pair
  // (three stacked rectangles all rewritten) keeps duplicating.
  const { skip } = claimRewrittenAnnots(
    [mk("o1", "rectangle"), mk("o2", "rectangle")],
    [mk("m1", "rectangle"), mk("m2", "rectangle")],
    new Set(),
  );
  assert.equal(skip.size, 2);
});

test("⚠ a subject match on a DIFFERENT page is not a match", () => {
  const { skip } = claimRewrittenAnnots([mk("o1", "rectangle", 3)], [mk("m1", "rectangle", 0)], new Set());
  assert.equal(skip.size, 0);
});

test("⚠ an empty subject is never claimed, on either side", () => {
  // Otherwise every subject-less orphan would match every subject-less markup,
  // which is the loosest possible rule wearing the clothes of the tightest.
  assert.equal(claimRewrittenAnnots([mk("o", "")], [mk("m1", "")], new Set()).skip.size, 0);
  assert.equal(claimRewrittenAnnots([mk("o", "rectangle")], [mk("m1", "")], new Set()).skip.size, 0);
  assert.equal(claimRewrittenAnnots([mk("o", "")], [mk("m1", "rectangle")], new Set()).skip.size, 0);
});

test("the claim ignores TYPE — a degraded re-import is exactly what must be caught", () => {
  // 4 of the 10 real orphans came back as a different type (callout → text,
  // highlight → rectangle, length/lengthdim → line). Requiring type equality
  // would miss precisely the ones that matter most.
  const { skip } = claimRewrittenAnnots(
    [mk("o", "callout", 0, "text")],
    [mk("m10", "callout", 0, "callout")],
    new Set(),
  );
  assert.deepEqual([...skip], ["o"]);
});
