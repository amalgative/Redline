import { test } from "node:test";
import assert from "node:assert/strict";
import { pageRangeIsParseable, parsePageRange, pageRangeText } from "./pageOps.ts";

/**
 * `parsePageRange` had **four callers and no tests** — Extract Pages, Split,
 * Number Pages, Create Page Labels, and now Print — which is how the gap below
 * survived to be found by reading `spec_hard.md` §H3.2's example syntax.
 *
 * ⚠⚠ **The OPEN-ENDED forms were silently dropped, and silence is the defect.**
 * `"12-"` matched nothing and contributed nothing, so `"1-3,7,12-"` quietly
 * yielded pages 1-3 and 7. Nothing warned. A user extracting "12-" from a
 * 90-sheet set got an error-free empty selection.
 *
 * ⚠ Ignoring a genuinely unparseable segment is deliberate and unchanged — every
 * caller was built on a parser that never throws at a half-typed range.
 */

test("⚠⚠ an open-ended range runs to the end — it used to yield nothing", () => {
  assert.deepEqual(parsePageRange("12-", 15), [11, 12, 13, 14]);
  // §H3.2's own example. Before the fix this returned [0,1,2,6] and lost the tail.
  assert.deepEqual(parsePageRange("1-3,7,12-", 14), [0, 1, 2, 6, 11, 12, 13]);
});

test("⚠ a leading dash runs from the start", () => {
  assert.deepEqual(parsePageRange("-3", 10), [0, 1, 2]);
  assert.deepEqual(parsePageRange("-2,9-", 10), [0, 1, 8, 9]);
});

test("⚠ a bare dash names no page — it is a typo, not 'everything'", () => {
  // The one open-ended case deliberately NOT supported: reading "-" as the whole
  // document would turn a slip of the keyboard into a 90-sheet print job.
  assert.deepEqual(parsePageRange("-", 10), []);
  assert.deepEqual(parsePageRange("2,-", 10), [1], "the valid segment still counts");
});

test("the ordinary forms are unchanged", () => {
  // The control. Without it the open-ended change could pass while breaking
  // every dialog that already worked.
  assert.deepEqual(parsePageRange("1-3, 5, 8-10", 12), [0, 1, 2, 4, 7, 8, 9]);
  assert.deepEqual(parsePageRange("5", 12), [4]);
  assert.deepEqual(parsePageRange("3-1", 12), [0, 1, 2], "a reversed range is normalised");
  assert.deepEqual(parsePageRange("", 12), []);
});

test("⚠ out-of-range pages are clamped away, not clamped INTO range", () => {
  // A "20-" on a 5-page document is empty, not "page 5 five times". The
  // difference matters to a batch that reports what it printed.
  assert.deepEqual(parsePageRange("20-", 5), []);
  assert.deepEqual(parsePageRange("4-99", 5), [3, 4]);
  assert.deepEqual(parsePageRange("0", 5), [], "there is no page 0 in 1-based input");
});

test("⚠ duplicates collapse and order is ascending, whatever the input order", () => {
  // Callers index pages with this directly; a duplicate would print a sheet
  // twice and an unsorted list would print them out of order.
  assert.deepEqual(parsePageRange("5,1-3,2,5", 10), [0, 1, 2, 4]);
  assert.deepEqual(parsePageRange("9-,1", 10), [0, 8, 9]);
});

test("⚠ whitespace and empty segments are tolerated mid-typing", () => {
  assert.deepEqual(parsePageRange("  1 - 3 , , 7  ", 10), [0, 1, 2, 6]);
  assert.deepEqual(parsePageRange("1 -", 10), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("⚠ garbage is ignored rather than thrown — the dialogs parse as you type", () => {
  assert.deepEqual(parsePageRange("abc", 10), []);
  assert.deepEqual(parsePageRange("1-3,abc,7", 10), [0, 1, 2, 6], "one bad segment does not sink the rest");
});

/* ── "is that a page range at all?" ──────────────────────────────────────── */

test("⚠⚠ pageRangeIsParseable separates JUNK from a range this document lacks", () => {
  /**
   * `parsePageRange` returns [] for both, and that ambiguity cost three failing
   * tests: `batch.stamp` took the literal `"all"` until its field became a
   * range, at which point "all" named no page — so the batch wrote every file
   * and reported success having stamped nothing. A caller that can refuse the
   * input has to be able to tell the two apart first.
   */
  // Junk: no segment is a page at all.
  assert.equal(pageRangeIsParseable("all"), false);
  assert.equal(pageRangeIsParseable("first"), false);
  assert.equal(pageRangeIsParseable("page 2"), false);
  assert.equal(pageRangeIsParseable("1;3"), false);
  assert.equal(pageRangeIsParseable("-"), false, "a bare dash names no page");
  assert.equal(pageRangeIsParseable(""), false);
  assert.equal(pageRangeIsParseable("  ,  "), false);
  // Real ranges, whatever any particular document happens to hold.
  assert.equal(pageRangeIsParseable("7"), true);
  assert.equal(pageRangeIsParseable("1-3,7"), true);
  assert.equal(pageRangeIsParseable("12-"), true);
  assert.equal(pageRangeIsParseable("-4"), true);
  // ⚠ A range past the end of a short file is VALID: that is a note, not a
  // refusal, and reading it as junk would refuse the ordinary mixed-set case.
  assert.equal(pageRangeIsParseable("900-"), true);
  assert.deepEqual(parsePageRange("900-", 4), [], "…and it still selects nothing here");
  // One good segment is enough to be a range; the junk one is ignored as ever.
  assert.equal(pageRangeIsParseable("1,nonsense"), true);
});

/* ── the inverse: indices → the string a user reads ──────────────────────── */

test("⚠⚠ pageRangeText ROUND-TRIPS through parsePageRange", () => {
  /**
   * The property the formatter exists for. A formatter that drifted from the
   * parser would pre-fill the box with a string meaning something else the
   * moment the button is pressed — and both sides look right in isolation.
   * Swept, not spot-checked: every subset of a 6-page document.
   */
  const N = 6;
  for (let mask = 1; mask < 1 << N; mask++) {
    const idx: number[] = [];
    for (let b = 0; b < N; b++) if (mask & (1 << b)) idx.push(b);
    const text = pageRangeText(idx);
    assert.deepEqual(
      parsePageRange(text, N),
      idx,
      `"${text}" did not parse back to [${idx.join(",")}]`,
    );
  }
});

test("consecutive runs collapse, and a run of two does not", () => {
  // A dash for two pages saves nothing and reads as a range nobody drew.
  assert.equal(pageRangeText([0, 1, 2, 6]), "1-3,7");
  assert.equal(pageRangeText([0, 1]), "1,2");
  assert.equal(pageRangeText([3]), "4");
  assert.equal(pageRangeText([0, 2, 4]), "1,3,5");
});

test("⚠ it is 1-BASED out, 0-based in — the boundary every page bug lives on", () => {
  assert.equal(pageRangeText([0]), "1");
  assert.equal(parsePageRange(pageRangeText([0]), 3)[0], 0);
});

test("⚠ unsorted, duplicated and junk input still yields a clean range", () => {
  assert.equal(pageRangeText([4, 0, 2, 0, 4]), "1,3,5");
  assert.equal(pageRangeText([]), "");
  assert.equal(pageRangeText([-1, 1.5, 2]), "3", "negatives and fractions are not pages");
});
