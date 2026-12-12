import test from "node:test";
import assert from "node:assert/strict";
import { removeCoveredAnnots, type AnnotDescriptor, type AnnotRemovalResult } from "./removeAnnots.ts";
import type { Rect } from "./removeText.ts";

/**
 * §179 step 5c — annotation removal.
 *
 * ⚠ These are CONSTRUCTED inputs, and that is the point of them: a fixture only
 * holds the shapes its producer emitted, and the cases that decide this module's
 * correctness — a reply disjoint from its parent, a cycle in `/IRT`, a popup
 * covered on its own — are exactly the ones no fixture is guaranteed to contain.
 * `removeAnnots.fixture.test.ts` is the other half, and answers a different
 * question: whether real documents are shaped the way this module assumes.
 */

const at = (x0: number, y0: number, x1: number, y1: number): Rect => ({ x0, y0, x1, y1 });

let nextId = 0;
function annot(over: Partial<AnnotDescriptor> = {}): AnnotDescriptor {
  return {
    id: over.id ?? nextId++,
    subtype: "/FreeText",
    rect: at(0, 0, 10, 10),
    carriesText: true,
    ...over,
  };
}

const okOf = (r: AnnotRemovalResult) => {
  assert.equal(r.ok, true, `refused: ${(r as { reason?: string }).reason}`);
  return r as Extract<AnnotRemovalResult, { ok: true }>;
};
const refusalOf = (r: AnnotRemovalResult) => {
  assert.equal(r.ok, false, "expected a refusal");
  return (r as { reason: string }).reason;
};

/* ── the mark itself ─────────────────────────────────────────────────────── */

test("an annotation nowhere near a mark is KEPT", () => {
  const a = annot({ id: 1, rect: at(0, 0, 10, 10) });
  const r = okOf(removeCoveredAnnots([a], [at(500, 500, 510, 510)]));
  assert.deepEqual(r.removedIds, []);
  assert.equal(r.textRemoved, 0);
  assert.deepEqual(r.decisions, [{ id: 1, action: "keep" }]);
});

test("⚠⚠ an annotation under a mark is REMOVED WHOLE — /Contents, /RC and the appearance go together", () => {
  const a = annot({ id: 1, rect: at(0, 0, 10, 10) });
  const r = okOf(removeCoveredAnnots([a], [at(5, 5, 6, 6)]));
  assert.deepEqual(r.removedIds, [1]);
  assert.equal(r.textRemoved, 1);
  assert.deepEqual(r.decisions, [{ id: 1, action: "remove", cause: "covered" }]);
});

test("a mark that only OVERLAPS an annotation still removes it — over-cover, never under", () => {
  const a = annot({ id: 1, rect: at(0, 0, 10, 10) });
  const r = okOf(removeCoveredAnnots([a], [at(9, 9, 100, 100)]));
  assert.deepEqual(r.removedIds, [1]);
});

test("touching at an edge counts as meeting", () => {
  /* ⚠ The generous reading, deliberately. A mark flush against a comment's box
     is a mark the user drew over it; a strict inequality here would leave the
     words in the file on a rounding difference. */
  const a = annot({ id: 1, rect: at(0, 0, 10, 10) });
  assert.deepEqual(okOf(removeCoveredAnnots([a], [at(10, 5, 20, 6)])).removedIds, [1]);
  assert.deepEqual(okOf(removeCoveredAnnots([a], [at(10.5, 5, 20, 6)])).removedIds, []);
});

test("⚠ an annotation with NO text is still redacted — it is ink under a mark", () => {
  /*
   * ⚠⚠ `carriesText` must not gate REMOVAL. A /Square markup carries no words
   * and is still drawn on the page; leaving it because it has no /Contents would
   * be a redaction that removes the paper and keeps the drawing on top of it.
   *
   * ⚠⚠⚠ **THIS TEST USED TO ASSERT REMOVAL FOR A PARTIAL MARK TOO, AND THE OWNER
   * RULED OTHERWISE ON 2026-09-01: a mark that clips a corner TRIMS.** The
   * reasoning above is untouched and still holds — it is about not LEAVING the
   * drawing, and a trim does not leave it: the covered part goes. What changed
   * is that the uncovered part no longer goes with it.
   */
  const a = annot({ id: 1, subtype: "/Square", carriesText: false });

  /* Swallowed whole → removed, exactly as before. */
  const swallowed = okOf(removeCoveredAnnots([a], [at(-1, -1, 11, 11)]));
  assert.deepEqual(swallowed.removedIds, [1]);
  assert.deepEqual(swallowed.trimmedIds, []);
  assert.equal(swallowed.textRemoved, 0, "it is removed, but it carried no words to count");

  /* Only clipped → trimmed, and NOT removed. */
  const clipped = okOf(removeCoveredAnnots([a], [at(5, 5, 6, 6)]));
  assert.deepEqual(clipped.removedIds, [], "a mark clipping a corner must not delete the whole markup");
  assert.deepEqual(clipped.trimmedIds, [1]);
  assert.equal(clipped.decisions[0]?.action, "trim");
});

/**
 * ⚠⚠⚠ **WORDS HAVE NO GEOMETRY, SO AN ANNOTATION CARRYING THEM CANNOT BE
 * TRIMMED.** `/Contents` and `/RC` are single blobs — there is no "the part of a
 * comment under the mark". Trimming one would redact its DRAWING and leave every
 * word in the file while the page looked redacted.
 */
test("⚠⚠⚠ an annotation WITH words still goes whole, however little is covered", () => {
  const a = annot({ id: 1, subtype: "/Square", carriesText: true });
  const r = okOf(removeCoveredAnnots([a], [at(5, 5, 6, 6)]));
  assert.deepEqual(r.removedIds, [1]);
  assert.deepEqual(r.trimmedIds, []);
});

/**
 * ⚠⚠ The whitelist, from the other side. A `/Popup` is an invisible bubble with
 * no drawing to clip and a `/Widget`'s appearance is regenerated from its value,
 * so a viewer could undo a trim. Both still go whole — and the popup case is not
 * hypothetical: it is what caught the first draft, which trimmed anything
 * text-free that was not a widget.
 */
test("⚠⚠ a subtype with no drawing of its own is removed, not trimmed", () => {
  for (const subtype of ["/Popup", "/Widget", "/FileAttachment"]) {
    const a = annot({ id: 1, subtype, carriesText: false });
    const r = okOf(removeCoveredAnnots([a], [at(5, 5, 6, 6)]));
    assert.deepEqual(r.removedIds, [1], `${subtype} was trimmed`);
    assert.deepEqual(r.trimmedIds, [], `${subtype} was trimmed`);
  }
});

test("every annotation a mark touches goes, and the untouched ones stay", () => {
  const list = [
    annot({ id: 1, rect: at(0, 0, 10, 10) }),
    annot({ id: 2, rect: at(20, 20, 30, 30) }),
    annot({ id: 3, rect: at(40, 40, 50, 50) }),
  ];
  const r = okOf(removeCoveredAnnots(list, [at(5, 5, 25, 25)]));
  assert.deepEqual(r.removedIds, [1, 2]);
});

/* ── replies: the category a Rect test cannot reach ──────────────────────── */

test("⚠⚠ a reply to a removed comment is REMOVED even though no mark touches it", () => {
  /*
   * ⚠ THE MEASUREMENT THIS EXISTS FOR: across the fixtures, 120 annotations
   * carry /IRT, 24 sit at a Rect DISJOINT from their parent's, and 20 of those
   * carry their own words. A mark over the comment leaves that text in the file
   * unless the thread is followed.
   */
  const parent = annot({ id: 1, rect: at(0, 0, 10, 10) });
  const reply = annot({ id: 2, rect: at(500, 500, 510, 510), inReplyTo: 1 });
  const r = okOf(removeCoveredAnnots([parent, reply], [at(5, 5, 6, 6)]));
  assert.deepEqual(r.removedIds, [1, 2]);
  assert.equal(r.repliesFollowed, 1);
  assert.equal(r.textRemoved, 2);
  assert.equal(r.decisions[1]?.cause, "reply-to-removed");
});

test("⚠ the thread is followed to its END, not one level", () => {
  const list = [
    annot({ id: 1, rect: at(0, 0, 10, 10) }),
    annot({ id: 2, rect: at(500, 500, 510, 510), inReplyTo: 1 }),
    annot({ id: 3, rect: at(600, 600, 610, 610), inReplyTo: 2 }),
    annot({ id: 4, rect: at(700, 700, 710, 710), inReplyTo: 3 }),
  ];
  const r = okOf(removeCoveredAnnots(list, [at(5, 5, 6, 6)]));
  assert.deepEqual(r.removedIds, [1, 2, 3, 4]);
  assert.equal(r.repliesFollowed, 3);
});

test("⚠⚠ removing a REPLY does not remove the comment it answers", () => {
  /*
   * ⚠ The relation is directional and this is the control for the test above.
   * The parent was never marked; removing it because one of its replies was
   * would delete a comment the user did not point at. A version that followed
   * /IRT in both directions passes every check above and fails this one.
   */
  const parent = annot({ id: 1, rect: at(0, 0, 10, 10) });
  const reply = annot({ id: 2, rect: at(500, 500, 510, 510), inReplyTo: 1 });
  const r = okOf(removeCoveredAnnots([parent, reply], [at(505, 505, 506, 506)]));
  assert.deepEqual(r.removedIds, [2]);
  assert.equal(r.repliesFollowed, 0, "this one was covered, not followed");
});

test("a sibling reply on the same thread goes too", () => {
  const list = [
    annot({ id: 1, rect: at(0, 0, 10, 10) }),
    annot({ id: 2, rect: at(500, 500, 510, 510), inReplyTo: 1 }),
    annot({ id: 3, rect: at(600, 600, 610, 610), inReplyTo: 1 }),
  ];
  assert.deepEqual(okOf(removeCoveredAnnots(list, [at(5, 5, 6, 6)])).removedIds, [1, 2, 3]);
});

test("⚠⚠ a CYCLE in /IRT terminates rather than hanging", () => {
  /*
   * ⚠ Rule 73: `/IRT` is written by a foreign producer and nothing in the format
   * forbids a loop.
   *
   * ⚠⚠ **THIS TEST WAS FIRST WRITTEN AS AN ELAPSED-TIME ASSERTION AND THAT
   * CANNOT WORK.** Removing the visited set does not make the call slow, it
   * makes it never return — so the assertion after it is never reached, the
   * suite runs forever, and `node:test` has no per-assertion timeout to say so.
   * Measured: the mutation produced a 90-second timeout and no failure line.
   * The module now carries a hard step BOUND that refuses, which is what turns
   * that hang into a result this test can actually read.
   */
  const list = [
    annot({ id: 1, rect: at(0, 0, 10, 10), inReplyTo: 2 }),
    annot({ id: 2, rect: at(500, 500, 510, 510), inReplyTo: 1 }),
  ];
  const started = Date.now();
  const r = okOf(removeCoveredAnnots(list, [at(5, 5, 6, 6)]));
  assert.ok(Date.now() - started < 1000, "the closure must terminate on a cycle");
  assert.deepEqual(r.removedIds, [1, 2]);
});

test("⚠ the step bound REFUSES rather than looping — proved by driving it, not by reading it", () => {
  /*
   * ⚠⚠ A bound nothing ever reaches is indistinguishable from no bound at all,
   * and this codebase has shipped several checks that could not fire. Rather
   * than trust the arithmetic, this drives a long legitimate chain and requires
   * it to SUCCEED — which is the half that proves the bound is not set so low
   * that ordinary documents hit it. The refusing half is proved by mutation:
   * deleting the visited set turns this suite from a hang into a named refusal.
   */
  const list: AnnotDescriptor[] = [annot({ id: 0, rect: at(0, 0, 10, 10) })];
  for (let i = 1; i < 200; i++) {
    list.push(annot({ id: i, rect: at(500 + i, 500, 501 + i, 501), inReplyTo: i - 1 }));
  }
  const r = okOf(removeCoveredAnnots(list, [at(5, 5, 6, 6)]));
  assert.equal(r.removedIds.length, 200, "a 200-deep thread is legitimate and must not hit the bound");
  assert.equal(r.repliesFollowed, 199);
});

test("⚠ a reply pointing OFF this page is counted, not silently ignored", () => {
  /*
   * ⚠⚠ A per-page pass cannot remove an annotation it was not given. Reporting
   * the count is what lets a caller say "this page is done" only when it is —
   * an unresolved link after a removal is unfinished business, and swallowing it
   * would make an incomplete redaction indistinguishable from a complete one.
   */
  const a = annot({ id: 1, rect: at(0, 0, 10, 10) });
  const orphan = annot({ id: 2, rect: at(500, 500, 510, 510), replyTargetUnresolved: true });
  const r = okOf(removeCoveredAnnots([a, orphan], [at(5, 5, 6, 6)]));
  assert.equal(r.unresolvedReplyLinks, 1);
  assert.deepEqual(r.removedIds, [1], "it cannot be followed, so it is not removed — only reported");
});

/* ── page scoping, for a document-wide list ──────────────────────────────── */

test("⚠⚠ a mark on page 1 does not reach an annotation at the same COORDINATES on page 3", () => {
  /*
   * ⚠ Every page has its own origin, so the same numbers name a different place
   * on every sheet. Without page scoping a document-wide list turns one mark
   * into a redaction on every page of the file — and it would look correct on
   * the page the user was actually looking at.
   */
  const here = annot({ id: 1, page: 1, rect: at(100, 100, 110, 110) });
  const there = annot({ id: 2, page: 3, rect: at(100, 100, 110, 110) });
  const r = okOf(removeCoveredAnnots([here, there], [{ x0: 100, y0: 100, x1: 110, y1: 110, page: 1 }]));
  assert.deepEqual(r.removedIds, [1]);
});

test("⚠⚠ but a REPLY on another page still goes — that is the whole reason for the document scope", () => {
  /*
   * ⚠⚠ The seed is page-scoped; the CLOSURE is not. A per-page pass reports such
   * a reply as `unresolvedReplyLinks` and cannot remove it; given the document,
   * it is reachable. Both halves are asserted here because getting the scoping
   * right by making the closure page-scoped too would pass the test above and
   * silently reintroduce the leak.
   */
  const parent = annot({ id: 1, page: 1, rect: at(100, 100, 110, 110) });
  const reply = annot({ id: 2, page: 3, rect: at(500, 500, 510, 510), inReplyTo: 1 });
  const r = okOf(removeCoveredAnnots([parent, reply], [{ x0: 100, y0: 100, x1: 110, y1: 110, page: 1 }]));
  assert.deepEqual(r.removedIds, [1, 2]);
  assert.equal(r.repliesFollowed, 1);
});

test("an untagged mark reaches any page — the per-page caller is unchanged", () => {
  /* ⚠ `redactPage` passes one page's marks untagged, so this must stay true or
     every existing caller silently stops removing anything. */
  const a = annot({ id: 1, page: 7, rect: at(100, 100, 110, 110) });
  assert.deepEqual(okOf(removeCoveredAnnots([a], [at(100, 100, 110, 110)])).removedIds, [1]);
});

/* ── popups, and the asymmetry ───────────────────────────────────────────── */

test("⚠ a removed parent takes its popup with it", () => {
  const parent = annot({ id: 1, rect: at(0, 0, 10, 10), popup: 2 });
  const popup = annot({ id: 2, subtype: "/Popup", rect: at(500, 500, 600, 600), carriesText: false });
  const r = okOf(removeCoveredAnnots([parent, popup], [at(5, 5, 6, 6)]));
  assert.deepEqual(r.removedIds, [1, 2]);
  assert.equal(r.popupsFollowed, 1);
  assert.equal(r.decisions[1]?.cause, "popup-of-removed");
});

test("⚠⚠ a covered popup does NOT take its parent — the asymmetry is the point", () => {
  /*
   * ⚠ Measured: all 8 popups in the fixtures carry no /Contents of their own and
   * all 8 sit disjoint from their parent. A popup is an invisible bubble that
   * opens elsewhere. Removing a comment because that rectangle happened to fall
   * under a mark deletes something the user never pointed at, and rule 2 does
   * not licence over-redaction of the surprising kind — only of the covered kind.
   */
  const parent = annot({ id: 1, rect: at(0, 0, 10, 10), popup: 2 });
  const popup = annot({ id: 2, subtype: "/Popup", rect: at(500, 500, 600, 600), carriesText: false });
  const r = okOf(removeCoveredAnnots([parent, popup], [at(550, 550, 560, 560)]));
  assert.deepEqual(r.removedIds, [2]);
  assert.deepEqual(r.danglingReferences, [1], "the parent still names a removed popup and the caller must clear it");
});

test("⚠ a KEPT annotation pointing at a REMOVED one is reported so the caller can clear the key", () => {
  /*
   * ⚠⚠ This module decides; it does not edit the document. A caller that drops
   * the removed ids and stops leaves `/Popup` and `/IRT` naming objects that are
   * gone — a malformed file produced by a security feature, which is its own
   * kind of bad outcome.
   */
  const parent = annot({ id: 1, rect: at(0, 0, 10, 10) });
  const reply = annot({ id: 2, rect: at(500, 500, 510, 510), inReplyTo: 3 });
  const other = annot({ id: 3, rect: at(900, 900, 910, 910) });
  /* Mark only #3. #2 replies to it, so #2 goes too — nothing is left dangling. */
  const r = okOf(removeCoveredAnnots([parent, reply, other], [at(905, 905, 906, 906)]));
  assert.deepEqual(r.removedIds, [2, 3]);
  assert.deepEqual(r.danglingReferences, [], "the reply went with its parent, so no key dangles");
});

/* ── refusals ────────────────────────────────────────────────────────────── */

test("⚠⚠ an annotation with no usable /Rect REFUSES the page, by name", () => {
  const a = annot({ id: 7, subtype: "/Square", rect: null });
  const why = refusalOf(removeCoveredAnnots([a], [at(0, 0, 1, 1)]));
  assert.match(why, /7/, "the refusal must name which annotation");
  assert.match(why, /Rect/, "and say what was wrong with it");
});

test("⚠⚠ a covered /Widget is REMOVED, not refused — Revu deletes intersecting form fields by default", () => {
  /*
   * ⚠ the owner's ruling, 2026-08-31, taken after the rig measured Revu eXtreme
   * 20.2.30: its Apply Redactions dialog has "Delete only Form Fields
   * intersecting with redaction regions" CHECKED when it opens. We were refusing
   * the page, which is a worse answer than the reference implementation's.
   *
   * ⛔⛔ **UNTESTED AGAINST A REAL FORM.** All 12 widgets in the fixtures are
   * signature dictionaries; nothing here has met a field carrying a value.
   */
  const w = annot({ id: 3, subtype: "/Widget", rect: at(0, 0, 10, 10) });
  const r = okOf(removeCoveredAnnots([w], [at(5, 5, 6, 6)]));
  assert.deepEqual(r.removedIds, [3]);
});

test("⚠ a widget NOT under a mark is left alone", () => {
  const w = annot({ id: 3, subtype: "/Widget", rect: at(900, 900, 910, 910) });
  const a = annot({ id: 4, rect: at(0, 0, 10, 10) });
  const r = okOf(removeCoveredAnnots([w, a], [at(5, 5, 6, 6)]));
  assert.deepEqual(r.removedIds, [4]);
});

/* ── links: kept, and it is a deliberate leak ────────────────────────────── */

test("⚠⚠ a covered /Link is KEPT — matching Revu, and knowingly leaving its URI", () => {
  /*
   * ⚠⚠ the owner's ruling, 2026-08-31, MEASURED on the rig rather than reasoned:
   * Revu's redaction applied over a link removed the page text under it and left
   * the /Link intact, URI host, path and query string all present. Its dialog
   * offers no per-region option for links at all.
   *
   * ⚠ The accepted cost, with its name on it: a URI under a mark stays
   * extractable. The reason is that a link is navigation rather than content,
   * and link rectangles are routinely large invisible boxes over a title block.
   */
  const link = annot({ id: 1, subtype: "/Link", rect: at(0, 0, 10, 10) });
  const other = annot({ id: 2, subtype: "/FreeText", rect: at(0, 0, 10, 10) });
  const r = okOf(removeCoveredAnnots([link, other], [at(5, 5, 6, 6)]));
  assert.deepEqual(r.removedIds, [2], "the comment goes and the link stays, under the same mark");
});

test("⚠ a link is kept even when EVERY annotation is under the mark", () => {
  /* ⚠ The control for the rule above: a version that merely ORDERED the seed
     differently, or that kept the last annotation, would pass the first test. */
  const list = [
    annot({ id: 1, subtype: "/Link", rect: at(0, 0, 10, 10) }),
    annot({ id: 2, subtype: "/Link", rect: at(0, 0, 10, 10) }),
    annot({ id: 3, subtype: "/Square", rect: at(0, 0, 10, 10) }),
  ];
  const r = okOf(removeCoveredAnnots(list, [at(0, 0, 100, 100)]));
  assert.deepEqual(r.removedIds, [3]);
});

test("⚠⚠ a link is excluded from the SEED, not from the closure", () => {
  /*
   * ⚠ Nothing reaches a link through a reply or a popup today, so this pins the
   * SHAPE of the exclusion rather than a behaviour anyone can currently trigger.
   * Excluding links from the closure as well would silently keep a link that a
   * future relation says should go, and that is the kind of thing nobody
   * re-derives once it is written.
   */
  const parent = annot({ id: 1, subtype: "/FreeText", rect: at(0, 0, 10, 10) });
  const linkReply = annot({ id: 2, subtype: "/Link", rect: at(500, 500, 510, 510), inReplyTo: 1 });
  const r = okOf(removeCoveredAnnots([parent, linkReply], [at(5, 5, 6, 6)]));
  assert.deepEqual(r.removedIds, [1, 2], "reached through the chain, a link still goes");
});

test("duplicate ids refuse rather than silently losing one", () => {
  const why = refusalOf(removeCoveredAnnots([annot({ id: 1 }), annot({ id: 1 })], []));
  assert.match(why, /id 1/);
});

/* ── the shape of the answer ─────────────────────────────────────────────── */

test("no marks at all removes nothing", () => {
  const list = [annot({ id: 1 }), annot({ id: 2 })];
  const r = okOf(removeCoveredAnnots(list, []));
  assert.deepEqual(r.removedIds, []);
  assert.equal(r.decisions.length, 2);
  assert.ok(r.decisions.every((d) => d.action === "keep"));
});

test("a decision is returned for EVERY annotation, in the order given", () => {
  /* ⚠ A caller applies these against its own array; a short or reordered list
     would drop the wrong objects, and that is silent. */
  const list = [annot({ id: 9 }), annot({ id: 4 }), annot({ id: 6 })];
  const r = okOf(removeCoveredAnnots(list, []));
  assert.deepEqual(r.decisions.map((d) => d.id), [9, 4, 6]);
});
