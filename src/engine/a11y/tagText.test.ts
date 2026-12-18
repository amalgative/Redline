import { test } from "node:test";
import assert from "node:assert/strict";
import type { TaggedCopy } from "./tagDocument.ts";
import { FIGURE_COST, HEURISTIC_TAG_NOTE, STREAM_ORDER_NOTE, describeTaggedCopy, someOf } from "./tagText.ts";

/**
 * `spec.md` §34.6 — what **Save a Tagged Copy** says it did. The sentences are the only
 * part of this feature most users will read, so they are tested as behaviour.
 */

const copy = (over: Partial<TaggedCopy["report"]> = {}, claim: Partial<Pick<TaggedCopy, "claimsPdfUa" | "withheld">> = {}): TaggedCopy => ({
  bytes: new Uint8Array(),
  report: { pages: 3, annotations: 0, links: 0, widgets: 0, unlabelledWidgets: [], defaultDescriptions: [], artifactPages: [], notes: [], ...over },
  claimsPdfUa: true,
  withheld: [],
  ...claim,
});
const LABELS = ["A-001", "A-101", "A-102"];
const text = (c: TaggedCopy) => describeTaggedCopy(c, LABELS).join("\n");

test("⚠⚠⚠ EVERY report says the text on a sheet is not read — whatever else it says", () => {
  for (const c of [copy(), copy({ annotations: 4, widgets: 2, unlabelledWidgets: ["a"] }, { claimsPdfUa: false, withheld: ["x"] }), copy({ pages: 1, defaultDescriptions: [0] })]) {
    assert.ok(describeTaggedCopy(c, LABELS).includes(FIGURE_COST));
  }
  assert.match(FIGURE_COST, /reads the sheet's description — not the notes, dimensions or labels/);
});

test("⚠⚠ it never says \"accessible\" or \"conforms\" — the strongest word is MARKED, with why", () => {
  const all = [text(copy()), text(copy({}, { claimsPdfUa: false, withheld: ["Font not embedded — Helvetica"] }))].join("\n");
  assert.doesNotMatch(all, /\baccessible\b|\bconform/i);
  assert.match(text(copy()), /marked as PDF\/UA-1: every rule this app can check passes\. It cannot check that a description is true/);
});

test("⚠⚠ a withheld claim is said as NOT marked, with every reason", () => {
  const t = text(copy({}, { claimsPdfUa: false, withheld: ["Font not embedded — Helvetica", "Form field with no label — 2 of 2 widgets"] }));
  assert.match(t, /NOT marked as PDF\/UA-1, because: Font not embedded — Helvetica; Form field with no label — 2 of 2 widgets\./);
  assert.doesNotMatch(t, /is marked as PDF\/UA-1:/);
});

test("the sheets still on the default are NAMED by label — and all of them is said differently from some", () => {
  assert.match(text(copy({ defaultDescriptions: [1, 2] })), /2 sheets say only “Drawing sheet” and its number: A-101, A-102\./);
  assert.match(text(copy({ defaultDescriptions: [1] })), /1 sheet says only “Drawing sheet” and its number: A-101\./);
  assert.match(text(copy({ defaultDescriptions: [0, 1, 2] })), /None has a description of what it shows/);
  assert.doesNotMatch(text(copy()), /Drawing sheet/, "every sheet described: nothing to say");
});

test("what joined the reading structure is counted in words, singular and plural", () => {
  assert.match(text(copy({ annotations: 1 })), /1 markup is in the reading structure/);
  assert.match(text(copy({ annotations: 8, links: 1, widgets: 5 })), /8 markups, 1 link and 5 form fields are in the reading structure/);
  assert.doesNotMatch(text(copy()), /reading structure/);
});

test("⚠⚠ unlabelled fields are named, sent to the dialog that labels them, and told a label is never made up", () => {
  const t = text(copy({ widgets: 2, unlabelledWidgets: ["Checked by", "Sheet.Revision"] }, { claimsPdfUa: false, withheld: ["w"] }));
  assert.match(t, /2 form fields have no label, so a screen reader announces them as nothing: Checked by, Sheet\.Revision\./);
  assert.match(t, /Document ▸ Accessibility…/);
  assert.match(t, /never made up from a field's name/);
});

test("a long list is cut, and says how many it left out", () => {
  const names = Array.from({ length: 40 }, (_, i) => `f${i}`);
  assert.equal(someOf(names), "f0, f1, f2, f3, f4, f5 and 34 more");
  assert.equal(someOf(names.slice(0, 6)), "f0, f1, f2, f3, f4, f5");
});

test("a note from the metadata step reaches the report", () => {
  assert.match(text(copy({ notes: ["the document's XMP metadata is in a shape this build will not edit, so the title was written only to the document properties"] })), /Note: the document's XMP metadata is in a shape/);
});

test("Phase 2/3 reports state stream-order honesty note and title-block usage without forbidden words", () => {
  const t = text(copy({ textExposed: true, textRuns: 7, titleBlockPages: 2, titleBlockRuns: 2 }));
  assert.ok(t.includes(STREAM_ORDER_NOTE));
  assert.match(t, /7 text objects exposed as paragraphs in content-stream order/);
  assert.match(t, /2 sheets used the user-marked title block/);
  assert.doesNotMatch(t, /\baccessible\b|\bconform/i);
});

test("Heuristic auto-tag reports summarize headings, tables, lists, and artifacts without forbidden words", () => {
  const t = text(
    copy({
      textExposed: true,
      heuristicTagged: true,
      textRuns: 18,
      headingsTagged: 3,
      tablesTagged: 1,
      listsTagged: 2,
      artifactsTagged: 4,
    }),
  );
  assert.ok(t.includes(HEURISTIC_TAG_NOTE));
  assert.match(t, /18 text elements \(3 headings, 1 table, 2 lists, 4 header\/footer artifacts\)/);
  assert.doesNotMatch(t, /\baccessible\b|\bconform/i);
});
