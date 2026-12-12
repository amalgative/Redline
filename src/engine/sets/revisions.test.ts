import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_REVISION_OPTIONS, analyseRevisions, compareRevisions, detectPattern,
  latestRevisions, previousRevisions, stackByOptions, visibleEntries, wildcardPattern,
  type RevisionOptions,
} from "./revisions.ts";
import type { SetEntry } from "./sets.ts";

/**
 * Revision filtering for Sets (§1230-1256).
 *
 * §1232 is the whole feature: work out the revision scheme from the file names
 * without being told. That makes it a DETECTION problem, and the failure that
 * matters is silent — a pattern that "matches" everything and hides sheets that
 * were never superseded.
 */

const sheet = (fileName: string): SetEntry => ({
  docId: null, path: `/set/${fileName}`, fileName, pageIndex: 0, pageLabel: "", sheetName: undefined,
});

const opts = (over: Partial<RevisionOptions> = {}): RevisionOptions => ({
  ...DEFAULT_REVISION_OPTIONS, filter: "auto", ...over,
});

const summarise = (entries: SetEntry[], o = opts()) => {
  const info = analyseRevisions(entries, o);
  return entries.map((e) => {
    const i = info.get(e);
    return i ? `${e.fileName} → ${i.base}@${i.revision}${i.isCurrent ? " *" : ""}` : `${e.fileName} → -`;
  });
};

/* ── Auto detection ──────────────────────────────────────────────────────── */

test("the common AEC convention 'A-101_Rev A' is detected", () => {
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf", "A-102_Rev A.pdf"].map(sheet);
  assert.deepEqual(summarise(set), [
    "A-101_Rev A.pdf → a-101@A",
    "A-101_Rev B.pdf → a-101@B *",
    "A-102_Rev A.pdf → a-102@A *",
  ]);
});

test("'A-101-R2' style is detected, and R must be followed by digits", () => {
  const set = ["A-101-R1.pdf", "A-101-R2.pdf", "A-102-R1.pdf"].map(sheet);
  const got = summarise(set);
  assert.ok(got[1].endsWith("*"), "R2 supersedes R1");
  assert.ok(!got[0].endsWith("*"));
});

test("a parenthesised revision is detected", () => {
  const set = ["A-101 (Rev B).pdf", "A-101 (Rev C).pdf"].map(sheet);
  const got = summarise(set);
  assert.ok(got[1].includes("@C *"));
  assert.ok(got[0].includes("@B") && !got[0].endsWith("*"));
});

test("⚠ a pattern that collapses the whole set to ONE base is rejected", () => {
  // This is the catastrophic silent failure: a "revision scheme" that is really
  // a common prefix would mark every sheet but one as superseded and — with the
  // default Hide — make a drawing set vanish.
  const set = ["Sheet-1.pdf", "Sheet-2.pdf", "Sheet-3.pdf", "Sheet-4.pdf"].map(sheet);
  assert.equal(detectPattern(set.map((s) => s.fileName)), null);
  assert.deepEqual(summarise(set), set.map((s) => `${s.fileName} → -`));
});

test("⚠ three revisions of ONE sheet are detected — the single-base guard is for LOOSE patterns only", () => {
  // `A-101_Rev A/B/C` leaves one base and is correct; `Sheet-1/2/3/4` leaves one
  // base and is wrong. The keyword is the difference, not the shape. Rejecting
  // both made the copy-forward planner find nothing on exactly the set it exists
  // for.
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf", "A-101_Rev C.pdf"].map(sheet);
  const info = analyseRevisions(set, opts());
  assert.equal(info.size, 3);
  assert.equal(info.get(set[2])?.isCurrent, true, "Rev C is current");
  assert.equal(info.get(set[0])?.isCurrent, false);
});

test("a set with no revision markers at all detects nothing", () => {
  const set = ["A-101.pdf", "A-102.pdf", "A-103.pdf"].map(sheet);
  assert.equal(detectPattern(set.map((s) => s.fileName)), null);
});

test("⚠ a revision token in the MIDDLE of a name is not a revision", () => {
  // "A-101-RevA-detail" is a sheet whose identity contains those letters.
  // Treating it as a revision silently merges unrelated sheets.
  const set = ["A-101-RevA-detail.pdf", "A-101-RevA-plan.pdf"].map(sheet);
  const info = analyseRevisions(set, opts());
  const bases = new Set([...info.values()].map((i) => i.base));
  assert.notEqual(bases.size, 1, "the two sheets stayed distinct");
});

test("a sheet issued once counts as CURRENT alongside revised ones", () => {
  // §1184: "Pages that have no revisions are not selected" as previous.
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf", "A-999.pdf"].map(sheet);
  const info = analyseRevisions(set, opts());
  assert.equal(info.get(set[2])?.isCurrent, true);
});

/* ── ordering ────────────────────────────────────────────────────────────── */

test("⚠ numeric revisions compare as NUMBERS, so 10 beats 9", () => {
  // String order makes revision 9 current on a set of ten — plausible right up
  // until it matters.
  assert.ok(compareRevisions("10", "9") > 0);
  const set = ["A-101_Rev 9.pdf", "A-101_Rev 10.pdf"].map(sheet);
  const info = analyseRevisions(set, opts());
  assert.equal(info.get(set[1])?.isCurrent, true, "Rev 10 is current");
  assert.equal(info.get(set[0])?.isCurrent, false);
});

test("letters order alphabetically and outrank numbers", () => {
  assert.ok(compareRevisions("B", "A") > 0);
  assert.ok(compareRevisions("A", "3") > 0, "a lettered revision follows a numbered one");
});

/* ── wildcard ────────────────────────────────────────────────────────────── */

test("a wildcard splits base from revision at the LAST star", () => {
  const re = wildcardPattern("*_Rev*");
  assert.ok(re);
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf", "A-102_Rev A.pdf"].map(sheet);
  const got = summarise(set, opts({ filter: "wildcard", wildcard: "*_Rev*" }));
  assert.ok(got[1].endsWith("*"), "Rev B is current");
  assert.ok(got[2].endsWith("*"), "A-102 is its own sheet");
});

test("a wildcard with no star is refused rather than matching everything", () => {
  assert.equal(wildcardPattern("Rev"), null);
  assert.equal(wildcardPattern("  "), null);
});

test("filter 'off' analyses nothing, but keeps the settings (§1234)", () => {
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf"].map(sheet);
  const o = opts({ filter: "off", wildcard: "*_Rev*" });
  assert.equal(analyseRevisions(set, o).size, 0);
  assert.equal(o.wildcard, "*_Rev*", "the configuration survives being switched off");
});

/* ── display + selection ─────────────────────────────────────────────────── */

test("Hide removes superseded sheets; the other three keep them", () => {
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf", "A-102_Rev A.pdf"].map(sheet);
  const info = analyseRevisions(set, opts());
  for (const previous of ["hide", "grayOut", "crossOut", "show"] as const) {
    const shown = visibleEntries(set, info, opts({ previous }));
    assert.equal(shown.length, previous === "hide" ? 2 : 3, `previous=${previous}`);
  }
});

test("Select Latest and Select Previous partition the set per §1182-1184", () => {
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf", "A-999.pdf"].map(sheet);
  const info = analyseRevisions(set, opts());
  assert.deepEqual(latestRevisions(set, info).map((e) => e.fileName), ["A-101_Rev B.pdf", "A-999.pdf"]);
  // "Pages that have no revisions are NOT selected" by Select Previous.
  assert.deepEqual(previousRevisions(set, info).map((e) => e.fileName), ["A-101_Rev A.pdf"]);
});

test("with the filter off, nothing is hidden whatever previous says", () => {
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf"].map(sheet);
  const o = opts({ filter: "off", previous: "hide" });
  assert.equal(visibleEntries(set, analyseRevisions(set, o), o).length, 2);
});

test("siblings counts every revision of a base", () => {
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf", "A-101_Rev C.pdf", "A-102_Rev A.pdf"].map(sheet);
  const info = analyseRevisions(set, opts());
  assert.equal(info.get(set[0])?.siblings, 3);
  assert.equal(info.get(set[3])?.siblings, 1);
});

/**
 * ⚠⚠ **Two ordinary sheets were read as one sheet at two revisions.**
 *
 * The common-prefix guard rejects a non-keyword pattern that collapses every
 * name to a single base — but it was written `stems.length > 2`, so it never
 * fired on a set of exactly TWO. Measured on master:
 *
 *     A-101.pdf   base=a rev=101 isCurrent=false   ← marked SUPERSEDED
 *     A-102.pdf   base=a rev=102 isCurrent=true
 *
 * Add a third sheet and it is correct, so only the small Set is affected. This
 * is the same family as the Slip Sheet bug that called `detectPattern([name,
 * name])` and defeated this very guard.
 *
 * ⚠ It is not cosmetic. In the Sets panel it greys or strikes through A-101 as
 * an old revision, mis-counts "latest/previous revision", and **Carry markups
 * forward (§1249-1255) copies A-101's markups onto A-102** and stamps A-101
 * superseded — silent, and it corrupts the user's markups.
 *
 * ⚠ The fix is a DIGIT test, not a bigger count: `A-101` and `A-102` collapse to
 * base `a`, a discipline letter; `A-101-A` and `A-101-B` collapse to `a-101`, a
 * real sheet number. A sheet's identity always carries digits, a discipline
 * letter never does — so requiring a digit separates the two cases where a
 * count cannot.
 */

test("⚠⚠ TWO ordinary sheets are not a revision pair — the guard skipped sets of 2", () => {
  assert.equal(detectPattern(["A-101", "A-102"]), null,
    "A-101 and A-102 were read as one sheet at revisions 101 and 102");
  assert.equal(detectPattern(["A-101.pdf", "A-102.pdf"]), null, "same, with extensions");
});

test("⚠ a genuine LOOSE two-file revision pair still detects — the base has digits", () => {
  // The case a bigger count would have broken: base `a-101` is a sheet number.
  const re = detectPattern(["A-101-A", "A-101-B"]);
  assert.ok(re, "a real two-file revision pair stopped being detected");
  assert.equal(re.exec("A-101-B")?.[1], "A-101");
});

test("⚠ three ordinary sheets stay rejected — the original guard still holds", () => {
  assert.equal(detectPattern(["A-101", "A-102", "A-103"]), null);
});

test("⚠ KEYWORD revisions are unaffected — they never went through this guard", () => {
  assert.ok(detectPattern(["A-101_Rev A", "A-101_Rev B"]), "explicit patterns must be untouched");
  assert.ok(detectPattern(["A-101_Rev A", "A-101_Rev B", "A-101_Rev C"]));
});

test("⚠ the Sets panel no longer supersedes an unrelated sheet", () => {
  // The user-visible consequence, asserted end-to-end rather than on the regex.
  const es = ["A-101.pdf", "A-102.pdf"].map((n, i) => ({ fileName: n, pageIndex: 0, docId: "d" + i }));
  const info = analyseRevisions(es as never, { ...DEFAULT_REVISION_OPTIONS, filter: "auto" });
  assert.equal(previousRevisions(es as never, info).length, 0,
    "an ordinary sheet is still being marked as a superseded revision");
});

test("⚠⚠ a LOOSE set of three collapsing to a digit-bearing base is still REJECTED — deliberately", () => {
  // The count rule is kept ALONGSIDE the digit rule, and this pins why. Without
  // this test the two rules are indistinguishable: a mutant dropping the count
  // and keeping only the digit test killed nothing, which means the guard was
  // under-specified rather than safe.
  //
  // ⚠ `A-101-A` / `A-101-B` / `A-101-C` is genuinely ambiguous: it reads as three
  // revisions of A-101, but it reads equally well as three SHEETS (A-101 sheet
  // A, sheet B, sheet C), which is ordinary in detail and schedule series. With
  // two names the revision reading is the only sensible one; with three the
  // sheet reading becomes likely, and a mispair is far worse than a non-pair —
  // that is this module's stated rule. Keyword sets (`_Rev A/B/C`) are explicit
  // and never reach this guard, so nothing real is lost.
  //
  // Revisiting this is a deliberate product decision, not a bug fix.
  assert.equal(detectPattern(["A-101-A", "A-101-B", "A-101-C"]), null);
});

/* ── A revision replaces a SHEET, not a document (driven 2026-08-12) ──────── */

/** A whole multi-page file's worth of entries, labelled the way the panel labels them. */
const pages = (fileName: string, count: number, docId: string): SetEntry[] =>
  Array.from({ length: count }, (_, i) => ({
    docId, path: `/set/${fileName}`, fileName, pageIndex: i,
    pageLabel: String(i + 1), sheetName: undefined,
  }));

test("⚠⚠ every page of the newest revision is current — not just its first", () => {
  // Driven in the built app on `A-101_Rev A.pdf` + `A-101_Rev B.pdf`, three
  // pages each. Grouped by base alone, Rev B page 1 was the ONLY current entry
  // and five were superseded — two of them pages of the newest revision. Print
  // Set drops superseded by default, so it wrote a ONE-page stack for a
  // three-sheet issue.
  const set = [...pages("A-101_Rev A.pdf", 3, "dA"), ...pages("A-101_Rev B.pdf", 3, "dB")];
  const info = analyseRevisions(set, opts());
  const current = latestRevisions(set, info);
  assert.equal(current.length, 3, "a three-sheet issue has three current sheets");
  assert.deepEqual(
    current.map((e) => `${e.fileName} p${e.pageIndex + 1}`),
    ["A-101_Rev B.pdf p1", "A-101_Rev B.pdf p2", "A-101_Rev B.pdf p3"],
  );
  assert.equal(previousRevisions(set, info).length, 3, "and three superseded ones");
});

test("⚠ each sheet counts only its OWN revisions", () => {
  // `siblings` is what a report says out loud ("3 superseded"), so it has to be
  // per sheet too: six entries in one base is not one sheet at six revisions.
  const set = [...pages("A-101_Rev A.pdf", 3, "dA"), ...pages("A-101_Rev B.pdf", 3, "dB")];
  const info = analyseRevisions(set, opts());
  assert.deepEqual([...new Set(set.map((e) => info.get(e)?.siblings))], [2]);
});

test("⚠ the sheet is the page LABEL, so an inserted page does not mispair", () => {
  // Rev B grew a page before A-102, so index 1 of Rev B is a different sheet
  // from index 1 of Rev A. The label is the thing that survives that.
  const a: SetEntry[] = [
    { docId: "dA", path: "/set/A_Rev A.pdf", fileName: "A_Rev A.pdf", pageIndex: 0, pageLabel: "A-101", sheetName: undefined },
    { docId: "dA", path: "/set/A_Rev A.pdf", fileName: "A_Rev A.pdf", pageIndex: 1, pageLabel: "A-102", sheetName: undefined },
  ];
  const b: SetEntry[] = [
    { docId: "dB", path: "/set/A_Rev B.pdf", fileName: "A_Rev B.pdf", pageIndex: 0, pageLabel: "A-101", sheetName: undefined },
    { docId: "dB", path: "/set/A_Rev B.pdf", fileName: "A_Rev B.pdf", pageIndex: 1, pageLabel: "A-101a", sheetName: undefined },
    { docId: "dB", path: "/set/A_Rev B.pdf", fileName: "A_Rev B.pdf", pageIndex: 2, pageLabel: "A-102", sheetName: undefined },
  ];
  const set = [...a, ...b];
  const info = analyseRevisions(set, opts());
  // A-101a is new: it has no previous revision, so it is current on its own.
  assert.deepEqual(
    latestRevisions(set, info).map((e) => e.pageLabel),
    ["A-101", "A-101a", "A-102"],
  );
  assert.deepEqual(previousRevisions(set, info).map((e) => e.pageLabel), ["A-101", "A-102"]);
});

test("⚠ two pages of ONE file are never revisions of each other", () => {
  // The pattern misses a name with no revision token, so base falls back to the
  // file name — which every page of that file shares. Without the sheet half of
  // the key, a plain 3-page PDF in a Set supersedes two of its own pages.
  //
  // ⚠ The Rev pair is here to make `detectPattern` find a scheme at all: on its
  // own, `A-201.pdf` yields no pattern, the map comes back empty, and the test
  // passes without exercising anything.
  const revs = [...pages("A-101_Rev A.pdf", 1, "dA"), ...pages("A-101_Rev B.pdf", 1, "dB")];
  const plain = pages("A-201.pdf", 3, "d");
  const info = analyseRevisions([...revs, ...plain], opts());
  assert.equal(previousRevisions(plain, info).length, 0, "a 3-page sheet superseded itself");
  assert.equal(latestRevisions(plain, info).length, 3);
});

test("⚠ with no page labels at all, the page INDEX still separates the sheets", () => {
  // A Set can arrive without labels — a `.amset` written elsewhere, or entries
  // built by the conductor. Falling back to the index is what stops such a Set
  // collapsing into one group again, and nothing else pins it: a key that reads
  // only the label passes every other test in this file.
  const unlabelled = (fileName: string, docId: string): SetEntry[] =>
    [0, 1, 2].map((i) => ({
      docId, path: `/set/${fileName}`, fileName, pageIndex: i, pageLabel: "", sheetName: undefined,
    }));
  const set = [...unlabelled("A-101_Rev A.pdf", "dA"), ...unlabelled("A-101_Rev B.pdf", "dB")];
  const info = analyseRevisions(set, opts());
  assert.equal(latestRevisions(set, info).length, 3);
  assert.deepEqual(
    previousRevisions(set, info).map((e) => e.pageIndex),
    [0, 1, 2],
    "each page of Rev A is superseded by the SAME page of Rev B",
  );
});

/* ── §1235 — Stack Revisions By ───────────────────────────────────────────── */

/**
 * ⚠⚠ **This was a SILENT DECISION before it was a feature.** The revision
 * pattern was applied to `fileName` and nothing else, with nothing in the UI
 * saying so. A Set whose revision token lives in the page LABEL — one file per
 * issue, the sheet number carrying `Rev B` — was grouped by file name, so every
 * sheet looked like a lone un-revised sheet and NOTHING was ever marked
 * superseded. ⚠ Print Set drops superseded sheets by default, so the wrong
 * answer here reaches paper.
 */

/** One entry whose revision token is in the PAGE LABEL, not the file name. */
const labelled = (fileName: string, pageLabel: string): SetEntry => ({
  docId: null,
  path: `/${fileName}`,
  fileName,
  pageIndex: 0,
  pageLabel,
});

test("§1235 the revision token can live in the PAGE LABEL, and only stackBy says so", () => {
  const set = [
    labelled("issue-2026-01.pdf", "A-101_Rev A"),
    labelled("issue-2026-02.pdf", "A-101_Rev B"),
  ];
  const byLabel = analyseRevisions(set, { ...DEFAULT_REVISION_OPTIONS, filter: "auto", stackBy: "pageLabel" });
  const infos = set.map((s) => byLabel.get(s)!);
  assert.equal(infos[0].base, "a-101", "the base came from the LABEL");
  assert.equal(infos[0].revision, "A");
  assert.equal(infos[1].revision, "B");
  assert.equal(infos[0].isCurrent, false, "Rev A is superseded by Rev B");
  assert.equal(infos[1].isCurrent, true);
});

test("⚠⚠ …and with the default `fileName` those same sheets look UN-REVISED", () => {
  /**
   * The control, and the reason §1235 is worth building. The file names carry no
   * revision token, so every sheet is its own group and every sheet is current —
   * which is exactly what the app did for every Set of this shape, with no way
   * to say otherwise.
   */
  const set = [
    labelled("issue-2026-01.pdf", "A-101_Rev A"),
    labelled("issue-2026-02.pdf", "A-101_Rev B"),
  ];
  const byName = analyseRevisions(set, { ...DEFAULT_REVISION_OPTIONS, filter: "auto", stackBy: "fileName" });
  const infos = set.map((s) => byName.get(s));
  // Either the pattern found nothing at all, or it found nothing to supersede.
  for (const i of infos) assert.ok(!i || i.isCurrent, "a sheet was superseded on the file-name reading");
});

test("⚠ the DEFAULT is `fileName`, so no existing Set changes behaviour", () => {
  // A model change that silently re-grouped every Set in the wild would be the
  // worst possible way to ship this.
  assert.equal(DEFAULT_REVISION_OPTIONS.stackBy, "fileName");
  const set = ["A-101_Rev A.pdf", "A-101_Rev B.pdf"].map(sheet);
  const withDefault = summarise(set, { ...DEFAULT_REVISION_OPTIONS, filter: "auto" });
  const explicit = summarise(set, { ...DEFAULT_REVISION_OPTIONS, filter: "auto", stackBy: "fileName" });
  assert.deepEqual(withDefault, explicit);
});

test("⚠⚠ detection and splitting read the SAME field", () => {
  /**
   * The defect this guards. `detectPattern` works out the convention from a list
   * of names; if it were fed file names while the split read page labels, it
   * would find a pattern that matches nothing and report every sheet as
   * un-revised — a silent no-op that looks exactly like "this Set has no
   * revisions". Here the file names carry a DIFFERENT, decoy convention.
   */
  const set = [
    labelled("sheet-001-R1.pdf", "A-101_Rev A"),
    labelled("sheet-002-R1.pdf", "A-101_Rev B"),
  ];
  const byLabel = analyseRevisions(set, { ...DEFAULT_REVISION_OPTIONS, filter: "auto", stackBy: "pageLabel" });
  const infos = set.map((s) => byLabel.get(s)!);
  assert.equal(infos[0].revision, "A", "the label's convention was used, not the file name's decoy");
  assert.equal(infos[1].isCurrent, true);
});

test("§1235 the available fields follow the Sort By selection, and a single field greys it out", () => {
  // One owner for the rule, so the panel's greying cannot drift from the
  // engine's behaviour.
  assert.deepEqual(stackByOptions("fileNameThenLabel"), ["fileName", "pageLabel"]);
  assert.deepEqual(stackByOptions("fileNameThenIndex"), ["fileName", "pageIndex"]);
  assert.deepEqual(stackByOptions("pageLabel"), [], "one field — nothing to choose");
  assert.deepEqual(stackByOptions("manual"), [], "no sort — nothing to choose");
});
