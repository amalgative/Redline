import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SET_OPTIONS,
  entryLabel,
  labelComparator,
  parseSet,
  serializeSet,
  sortSetEntries,
  type SetEntry,
  type SetOptions,
} from "./sets.ts";

/**
 * Sets ordering, against the WORKED EXAMPLES in Feature_list.md §1210-1226.
 *
 * The spec doesn't describe these sorts in prose alone — it gives exact input
 * and output sequences for each of the four orders. Those examples are the
 * specification, so they are the tests verbatim; anything else would be me
 * grading my own homework.
 */

const labels = (order: SetOptions["sortOrder"], input: string[]): string[] =>
  [...input].sort(labelComparator(order));

test("§1214 Alphabetic Descending — 2,1,04,3,20 → 3,20,2,1,04", () => {
  assert.deepEqual(labels("alphabeticDescending", ["2", "1", "04", "3", "20"]), ["3", "20", "2", "1", "04"]);
});

test("§1218 Alphabetic Ascending — 2,1,04,3,20 → 04,1,2,20,3", () => {
  assert.deepEqual(labels("alphabeticAscending", ["2", "1", "04", "3", "20"]), ["04", "1", "2", "20", "3"]);
});

test("§1222 Alphanumeric Descending — 5.0,50,44.1,40,4.1 → 50,44.1,40,5.0,4.1", () => {
  assert.deepEqual(
    labels("alphanumericDescending", ["5.0", "50", "44.1", "40", "4.1"]),
    ["50", "44.1", "40", "5.0", "4.1"],
  );
});

test("§1226 Alphanumeric Ascending — 5.0,50,44.1,40,4.1 → 4.1,5.0,40,44.1,50", () => {
  assert.deepEqual(
    labels("alphanumericAscending", ["5.0", "50", "44.1", "40", "4.1"]),
    ["4.1", "5.0", "40", "44.1", "50"],
  );
});

test("§1224 alphanumeric puts negatives and decimals first, letters last", () => {
  assert.deepEqual(
    labels("alphanumericAscending", ["A-101", "-2", "3", "0.5", "S-200", "10"]),
    ["-2", "0.5", "3", "10", "A-101", "S-200"],
  );
});

// ── Sort By ──────────────────────────────────────────────────────────────────

const e = (fileName: string, pageIndex: number, pageLabel: string): SetEntry => ({
  docId: null, path: `/${fileName}`, fileName, pageIndex, pageLabel,
});

const ENTRIES: SetEntry[] = [
  e("B.pdf", 0, "A-102"),
  e("A.pdf", 1, "A-201"),
  e("A.pdf", 0, "A-101"),
  e("B.pdf", 1, "A-002"),
];

const opts = (o: Partial<SetOptions>): SetOptions => ({ ...DEFAULT_SET_OPTIONS, ...o });

test("§1205 Page Label Only ignores which file a page came from", () => {
  const got = sortSetEntries(ENTRIES, opts({ sortBy: "pageLabel" })).map((x) => x.pageLabel);
  assert.deepEqual(got, ["A-002", "A-101", "A-102", "A-201"]);
});

test("§1206 File Name, Page Label groups by file then orders by label", () => {
  const got = sortSetEntries(ENTRIES, opts({ sortBy: "fileNameThenLabel" }))
    .map((x) => `${x.fileName}:${x.pageLabel}`);
  assert.deepEqual(got, ["A.pdf:A-101", "A.pdf:A-201", "B.pdf:A-002", "B.pdf:A-102"]);
});

test("§1207 File Name, Page Index uses page order, not labels", () => {
  const got = sortSetEntries(ENTRIES, opts({ sortBy: "fileNameThenIndex" }))
    .map((x) => `${x.fileName}:${x.pageIndex}`);
  assert.deepEqual(got, ["A.pdf:0", "A.pdf:1", "B.pdf:0", "B.pdf:1"]);
});

test("manual order is left exactly as arranged", () => {
  const got = sortSetEntries(ENTRIES, opts({ sortBy: "manual" }));
  assert.deepEqual(got.map((x) => `${x.fileName}:${x.pageIndex}`), ENTRIES.map((x) => `${x.fileName}:${x.pageIndex}`));
});

test("§1228 Stack Multi-Page keeps a document's pages together, index ascending", () => {
  // Labels alone would interleave the two files; stacking must not let that happen.
  const mixed = [e("spec.pdf", 2, "3"), e("plan.pdf", 0, "1"), e("spec.pdf", 0, "2"), e("plan.pdf", 1, "4")];
  const got = sortSetEntries(mixed, opts({ sortBy: "pageLabel", stackMultiPage: true }));
  const files = got.map((x) => x.fileName);
  // Each file appears as one contiguous run…
  assert.equal(new Set(files.slice(0, 2)).size, 1, "first two entries are the same document");
  assert.equal(new Set(files.slice(2)).size, 1, "last two are the other document");
  // …and within a run, pages ascend by index regardless of label.
  for (const f of ["spec.pdf", "plan.pdf"]) {
    const idx = got.filter((x) => x.fileName === f).map((x) => x.pageIndex);
    assert.deepEqual(idx, [...idx].sort((a, b) => a - b), `${f} pages ascend by index`);
  }
});

// ── Show options + persistence ───────────────────────────────────────────────

test("§1201 Show options decide what identifies a page", () => {
  const entry: SetEntry = { ...e("A-Series.pdf", 0, "A-101"), sheetName: "Ground Floor Plan" };
  assert.equal(
    entryLabel(entry, { fileNames: true, pageLabels: true, sheetNames: true, sheetNumbers: true }),
    "A-Series.pdf · A-101 · Ground Floor Plan",
  );
  assert.equal(
    entryLabel(entry, { fileNames: false, pageLabels: false, sheetNames: false, sheetNumbers: true }),
    "A-101",
  );
  // Everything off must still identify the page rather than render blank.
  assert.equal(
    entryLabel(entry, { fileNames: false, pageLabels: false, sheetNames: false, sheetNumbers: false }),
    "A-Series.pdf p.1",
  );
});

test("a Set round-trips through its .amset form", () => {
  const set = { id: "s1", name: "Bid Set", path: null, options: DEFAULT_SET_OPTIONS, entries: ENTRIES };
  const back = parseSet(serializeSet(set), "s2", "/tmp/x.amset");
  assert.ok(back);
  assert.equal(back.name, "Bid Set");
  assert.equal(back.entries.length, ENTRIES.length);
  assert.deepEqual(back.options, DEFAULT_SET_OPTIONS);
  assert.equal(back.path, "/tmp/x.amset", "the path comes from where it was loaded, not the file");
});

test("parseSet rejects anything that isn't a Set", () => {
  assert.equal(parseSet("not json", "x", null), null);
  assert.equal(parseSet('{"name":"no entries"}', "x", null), null);
});

/* ── §1208 — Sort Tagged Sheets By Sheet Number ───────────────────────────── */

/**
 * §1208 is a SWITCH over the Sort By selection, not a fifth sort mode, and its
 * fallback is the whole reason: *"Any sheets in the Set that do not have a
 * Sheet Number tag will be sorted by the Sort By selection above."* A mode
 * could not express that — it would have to order the untagged sheets somehow
 * of its own accord.
 */

const TAGGED_SET: SetEntry[] = [
  e("zeta.pdf", 0, ""),      // untagged — sorts by Sort By (file name)
  e("alpha.pdf", 0, ""),     // untagged
  e("mid.pdf", 0, "A-201"),  // tagged
  e("other.pdf", 0, "A-101"),// tagged
];
/** The Sheet Number each entry carries, as `tags.ts` would resolve it. */
const NUMBERS = new Map<SetEntry, string>([
  [TAGGED_SET[2], "A-201"],
  [TAGGED_SET[3], "A-101"],
]);
const withTagSort = (o: Partial<SetOptions> = {}): SetOptions => ({
  ...DEFAULT_SET_OPTIONS,
  sortBy: "fileNameThenLabel",
  sortTaggedBySheetNumber: true,
  ...o,
});

test("§1208 tagged sheets sort by SHEET NUMBER, untagged keep the Sort By order", () => {
  const out = sortSetEntries(TAGGED_SET, withTagSort(), NUMBERS);
  assert.deepEqual(
    out.map((x) => x.fileName),
    ["other.pdf", "mid.pdf", "alpha.pdf", "zeta.pdf"],
    "tagged by sheet number (A-101, A-201), then untagged by file name (alpha, zeta)",
  );
});

test("⚠⚠ §1208's fallback is the point — the untagged sheets are STILL sorted", () => {
  /**
   * The half a "fifth sort mode" could not have expressed. If the untagged
   * sheets came out in input order the first assertion above would still pass
   * for two of four entries; this names the other two.
   */
  const out = sortSetEntries(TAGGED_SET, withTagSort(), NUMBERS);
  const untagged = out.slice(2).map((x) => x.fileName);
  assert.deepEqual(untagged, ["alpha.pdf", "zeta.pdf"], "untagged sheets kept the Sort By order, not input order");
});

test("⚠ with the switch OFF, §1208 changes nothing at all", () => {
  // The vacuity control: every assertion above would pass on an implementation
  // that always sorted by sheet number.
  const off = sortSetEntries(TAGGED_SET, withTagSort({ sortTaggedBySheetNumber: false }), NUMBERS);
  const plain = sortSetEntries(TAGGED_SET, withTagSort({ sortTaggedBySheetNumber: false }));
  assert.deepEqual(off.map((x) => x.fileName), plain.map((x) => x.fileName));
  assert.deepEqual(off.map((x) => x.fileName), ["alpha.pdf", "mid.pdf", "other.pdf", "zeta.pdf"]);
});

test("⚠ \"only applicable when the Sheet Number tag is in use\" — no map, no effect", () => {
  // §1208's own precondition. With the tag not in use the caller supplies
  // nothing, and the pass must be the identity rather than treating every sheet
  // as untagged-and-therefore-reordered.
  const none = sortSetEntries(TAGGED_SET, withTagSort());
  const plain = sortSetEntries(TAGGED_SET, withTagSort({ sortTaggedBySheetNumber: false }));
  assert.deepEqual(none.map((x) => x.fileName), plain.map((x) => x.fileName));
});

test("⚠⚠ letter-prefixed sheet numbers natural-sort: A-9 before A-10 before A-101", () => {
  /**
   * ⚠⚠ **This test used to pin the OPPOSITE order**, as a question for the
   * owner. Decided by the owner on 2026-08-21 and changed deliberately; the reasoning
   * is in `compareNatural` and the measurement is below.
   *
   * ⚠ The claim that made it a hard question was WRONG, and measuring it is what
   * showed that: "making sheet numbers natural-sort breaks §1214-§1226". It does
   * not. Every worked example in §1212-1226 uses a **purely numeric** label, so
   * none of them reaches the both-lettered branch this changes. With the branch
   * natural-sorted the whole suite ran **2981 of 2982**, and the single failure
   * was this test's own previous assertion — nothing else in the app depended on
   * it.
   *
   * ⚠ The cost that IS real: existing Sets visibly reorder. Taken knowingly.
   */
  const set = [e("a.pdf", 0, ""), e("b.pdf", 0, ""), e("c.pdf", 0, "")];
  const nums = new Map<SetEntry, string>([[set[0], "A-101"], [set[1], "A-9"], [set[2], "A-10"]]);
  const out = sortSetEntries(set, withTagSort({ sortOrder: "alphanumericAscending" }), nums);
  assert.deepEqual(
    out.map((x) => nums.get(x)),
    ["A-9", "A-10", "A-101"],
    "the digit run is compared as a NUMBER, so 9 < 10 < 101 behind a shared prefix",
  );

  // A purely numeric sheet number still sorts numerically — unchanged, and the
  // control that says the line above is about the PREFIX rather than the sort.
  const numeric = [e("a.pdf", 0, ""), e("b.pdf", 0, ""), e("c.pdf", 0, "")];
  const plain = new Map<SetEntry, string>([[numeric[0], "101"], [numeric[1], "9"], [numeric[2], "10"]]);
  const outN = sortSetEntries(numeric, withTagSort({ sortOrder: "alphanumericAscending" }), plain);
  assert.deepEqual(outN.map((x) => plain.get(x)), ["9", "10", "101"]);

  // ⚠ Descending is the exact reverse, which a comparator returning a raw
  // numeric difference could get wrong only if it were not a total order.
  const desc = sortSetEntries(set, withTagSort({ sortOrder: "alphanumericDescending" }), nums);
  assert.deepEqual(desc.map((x) => nums.get(x)), ["A-101", "A-10", "A-9"]);
});

test("⚠⚠ the ALPHABETIC modes are untouched — §1214-1218's examples are the spec's own", () => {
  /**
   * The guard that makes the change above safe rather than merely green. §1214
   * and §1218 give this exact list and this exact answer, character by
   * character — `04` before `1` because '0' < '1'. Natural-sorting here would
   * produce `1, 2, 3, 04, 20` and silently contradict the spec.
   */
  assert.deepEqual(
    labels("alphabeticAscending", ["2", "1", "04", "3", "20"]),
    ["04", "1", "2", "20", "3"],
  );
  assert.deepEqual(
    labels("alphabeticDescending", ["2", "1", "04", "3", "20"]),
    ["3", "20", "2", "1", "04"],
  );
});

test("⚠⚠ §1224 still holds, tested where natural order DISAGREES with it", () => {
  /**
   * ⚠⚠ **The obvious version of this test cannot fail.** `["A-1", "9", "B-2",
   * "10"]` passes whether §1224's rule runs or not, because digits are 0x30-0x39
   * and letters 0x41+ — a digit-led label sorts before a letter-led one under
   * plain text comparison too. Moving `compareNatural` ahead of the §1224 lines
   * left that assertion green, which is how the coincidence was found.
   *
   * ⚠ `-Rev` is the discriminating case and that is the only reason it is here:
   * it is LETTERED (`numericValue` needs digits after the sign, so it returns
   * null), and it begins with `-` at 0x2D, **below** every digit. §1224 puts it
   * after the numbers; text order puts it first. Only the branch order decides.
   */
  assert.deepEqual(
    labels("alphanumericAscending", ["-Rev", "9", "A-1", "10"]),
    ["9", "10", "-Rev", "A-1"],
    "numbered labels first (§1224), then the lettered ones among themselves",
  );
});

test("⚠ compareNatural is a TOTAL order — equal values with different spellings still rank", () => {
  // `A-01` and `A-1` have the same numeric run. Returning 0 would make the sort
  // unstable across engines rather than merely debatable, so the tie falls to
  // the text. Same reason the numeric branch above keeps its own tiebreak.
  /**
   * ⚠⚠ **The input order is load-bearing and must stay reversed.** `A-1` is fed
   * BEFORE `A-01` on purpose: the sort is stable, so if `compareNatural`
   * returned 0 for them the input order would survive and — fed the other way
   * round — would happen to equal the expected output. Dropping the tiebreak
   * left the first version of this test green for exactly that reason.
   */
  const set = [e("a.pdf", 0, ""), e("b.pdf", 0, ""), e("c.pdf", 0, "")];
  const nums = new Map<SetEntry, string>([[set[0], "A-1A"], [set[1], "A-1"], [set[2], "A-01"]]);
  const out = sortSetEntries(set, withTagSort({ sortOrder: "alphanumericAscending" }), nums);
  assert.deepEqual(
    out.map((x) => nums.get(x)),
    ["A-01", "A-1", "A-1A"],
    "same number → spelling breaks the tie; a prefix sorts before what extends it",
  );
});
