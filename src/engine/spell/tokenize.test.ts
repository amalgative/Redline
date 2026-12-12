import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenize } from "./tokenize.ts";

const words = (s: string) => tokenize(s).map((t) => t.text);

/**
 * §358's tokenizer. **This is the file that decides whether the feature is
 * used or switched off**, so the weight is here rather than on the dictionary.
 *
 * ⚠ A missed typo costs nothing beyond the status quo. A false positive costs
 * the feature. Every case below is chosen from what is actually written on a
 * drawing.
 */

test("ordinary prose tokenizes as words, with positions", () => {
  const t = tokenize("Verify the wall thickness");
  assert.deepEqual(t.map((x) => x.text), ["Verify", "the", "wall", "thickness"]);
  assert.equal(t[2].start, 11);
  assert.equal("Verify the wall thickness".slice(t[2].start, t[2].end), "wall");
});

/**
 * ⚠⚠ THE CASES THAT MATTER. Each of these is correct, meaningful, and in no
 * dictionary — flagging any of them is how the checker becomes noise.
 */
test("⚠⚠ designations are not words and are skipped WHOLE", () => {
  for (const s of ["A-101", "DETAIL.A", "W12x26", "REV.03", "3000psi", "2x4", "1/2\"", "12'-6\"", "C1.2"]) {
    assert.deepEqual(words(s), [], `${s} produced tokens`);
  }
});

test("⚠⚠ a designation must not contribute its LETTERS as a token", () => {
  // Rejecting character by character would yield `A` from `A-101` and `DETAIL`
  // from `DETAIL.A` — the exact noise this module exists to prevent.
  assert.deepEqual(words("A-101"), [], "A-101 leaked a letter run");
  assert.deepEqual(words("DETAIL.A"), [], "DETAIL.A leaked its first half");
  assert.deepEqual(words("See A-101 for detail"), ["See", "for", "detail"]);
});

test("⚠ hyphenated compounds split, because no dictionary can enumerate them", () => {
  assert.deepEqual(words("weather-tight"), ["weather", "tight"]);
  assert.deepEqual(words("cast-in-place"), ["cast", "in", "place"]);
});

test("⚠ contractions survive BOTH apostrophes — Revu writes the curly one", () => {
  assert.deepEqual(words("don't"), ["don't"]);
  assert.deepEqual(words("don’t"), ["don’t"], "U+2019 split the contraction");
  // A checker that split these would flag `t` on every contraction anyone typed
  // in a real editor.
});

test("⚠ sentence punctuation does not disqualify the word it follows", () => {
  assert.deepEqual(words("Verify thickness."), ["Verify", "thickness"]);
  assert.deepEqual(words("first, second; third:"), ["first", "second", "third"]);
});

test("⚠ vacuity control — the tokenizer does not simply return nothing", () => {
  // Every "is skipped" assertion above would pass against a tokenizer that
  // found no tokens at all, in any string.
  assert.ok(words("the quick brown fox").length === 4, "the tokenizer emits nothing");
});

test("⚠ a run of only punctuation or apostrophes yields no token", () => {
  assert.deepEqual(words("--- ''' ,,,"), []);
});
