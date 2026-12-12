import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, rgb } from "pdf-lib";
import {
  matchComparePairs,
  runBatchCompare,
  summarizeCompare,
  type BatchCompareResult,
} from "./batchCompare.ts";
import { matchByBaseName, baseNamerFor, matchSlipSheets, type BatchInput } from "./batch.ts";

/**
 * Batch Compare (§380).
 *
 * ⚠ The pairing half is pure and tested directly. The comparison half needs a
 * canvas, so it is NOT exercised here — `runBatchCompare` goes through
 * `bytesSource`, which is pdf.js. What IS testable without a browser is
 * everything around it: which sheets pair, what a run reports about the ones
 * that did not, and that a failing pair is reported rather than dropped.
 *
 * The orchestration between them (skip/mismatch/cancel) is covered against a
 * stub source in `compare/compareRun.test.ts`, which is where the seam that made
 * it testable lives.
 */

const file = (name: string): BatchInput => ({ name, bytes: new Uint8Array([1, 2, 3]) });

/** A real one-page PDF, so the failure path is exercised with plausible input. */
async function realPdf(text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawRectangle({ x: 40, y: 40, width: 60, height: 60, color: rgb(0, 0, 0) });
  doc.setTitle(text);
  return doc.save();
}

/* ── Pairing ─────────────────────────────────────────────────────────────── */

test("sheets pair by name once the revision suffix is stripped", () => {
  const { pairs, unmatchedOriginals, unusedRevised } = matchComparePairs(
    [file("A-101_Rev A.pdf"), file("A-102_Rev A.pdf")],
    [file("A-101_Rev B.pdf"), file("A-102_Rev B.pdf")],
  );
  assert.equal(pairs.length, 2);
  assert.deepEqual(unmatchedOriginals, []);
  assert.deepEqual(unusedRevised, []);
  // Each original pairs with the SAME sheet, not merely with something.
  const baseOf = baseNamerFor(["A-101_Rev A.pdf", "A-102_Rev A.pdf", "A-101_Rev B.pdf", "A-102_Rev B.pdf"]);
  for (const p of pairs) {
    assert.equal(baseOf(p.original.name), baseOf(p.revised.name));
  }
});

test("⚠ an original with no counterpart is REPORTED, not silently dropped", () => {
  // A sheet with nothing to compare against is the single most important thing
  // this report can say: "no differences" and "never compared" look identical
  // in a folder of outputs.
  const { pairs, unmatchedOriginals, unusedRevised } = matchComparePairs(
    [file("A-101.pdf"), file("A-999.pdf")],
    [file("A-101.pdf"), file("A-500.pdf")],
  );
  assert.equal(pairs.length, 1);
  assert.deepEqual(unmatchedOriginals, ["A-999.pdf"]);
  assert.deepEqual(unusedRevised, ["A-500.pdf"], "and a revision nobody asked about");
});

test("⚠ a duplicated sheet number keeps the FIRST revision, never the later one", () => {
  // Two revisions of A-101 in one run: a link has one destination, and silently
  // preferring the later file would compare against a revision nobody named.
  const { pairs } = matchComparePairs(
    [file("A-101.pdf")],
    [file("A-101_Rev B.pdf"), file("A-101_Rev C.pdf")],
  );
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].revised.name, "A-101_Rev B.pdf");
});

test("⚠⚠ an ordinary drawing set does NOT collapse to its discipline letter", () => {
  // THE REGRESSION. `baseNameOf` detected the revision scheme from ONE name at a
  // time, which defeated `detectPattern`'s common-prefix guard (it only fires
  // above two names). Every sheet reduced to "a", so A-102 and A-103 both paired
  // with A-101 — and on Slip Sheet that replaces every sheet in the issue with
  // A-101's content, silently.
  const names = ["A-101.pdf", "A-102.pdf", "A-103.pdf"];
  const { pairs } = matchComparePairs(names.map(file), names.map(file));
  assert.equal(pairs.length, 3);
  for (const p of pairs) {
    assert.equal(p.original.name, p.revised.name, "each sheet must pair with ITSELF");
  }
});

test("⚠ a sheet number is not mistaken for a revision — no bare-token stripping", () => {
  // `A-101` vs `A-102` differ only in a trailing token, which the loose pattern
  // would read as a revision marker. Pairing uses keyword revisions only.
  const { pairs, unmatchedOriginals } = matchComparePairs([file("A-101.pdf")], [file("A-102.pdf")]);
  assert.equal(pairs.length, 0, "different sheets must not pair");
  assert.deepEqual(unmatchedOriginals, ["A-101.pdf"]);
});

test("a set with keyword revisions still pairs across the suffix", () => {
  const { pairs } = matchComparePairs(
    [file("A-101.pdf"), file("A-102.pdf")],
    [file("A-101_Rev B.pdf"), file("A-102_Rev B.pdf")],
  );
  assert.equal(pairs.length, 2);
  assert.deepEqual(
    pairs.map((p) => [p.original.name, p.revised.name]),
    [
      ["A-101.pdf", "A-101_Rev B.pdf"],
      ["A-102.pdf", "A-102_Rev B.pdf"],
    ],
  );
});

test("empty groups pair nothing and report nothing", () => {
  assert.deepEqual(matchComparePairs([], []), {
    pairs: [],
    unmatchedOriginals: [],
    unusedRevised: [],
  });
});

test("⚠ Slip Sheet and Batch Compare pair IDENTICALLY — one matcher, not two", () => {
  // A set whose revisions pair for one feature and not the other would be
  // indefensible, and two copies of this logic is how that happens.
  const originals = [file("A-101_Rev A.pdf"), file("A-102_Rev A.pdf"), file("A-900.pdf")];
  const revised = [file("A-101_Rev B.pdf"), file("A-102_Rev B.pdf")];

  const compare = matchComparePairs(originals, revised);
  const slip = matchSlipSheets(originals, revised);

  assert.deepEqual(
    compare.pairs.map((p) => [p.original.name, p.revised.name]),
    slip.pairs.map((p) => [p.target.name, p.replacement.name]),
  );
  assert.deepEqual(compare.unmatchedOriginals, slip.unmatchedTargets);
  assert.deepEqual(compare.unusedRevised, slip.unusedReplacements);
});

test("matchByBaseName is generic over anything carrying a name", () => {
  const m = matchByBaseName([{ name: "A-1.pdf", tag: "l" }], [{ name: "A-1.pdf", tag: "r" }]);
  assert.equal(m.pairs.length, 1);
  assert.equal(m.pairs[0].left.tag, "l");
  assert.equal(m.pairs[0].right.tag, "r");
});

/* ── The run's reporting ─────────────────────────────────────────────────── */

test("⚠ a pair that throws is REPORTED with its error, and the run continues", async () => {
  // Bytes that are not a PDF at all: `bytesSource` rejects, and the pair must
  // come back as an error row rather than taking the batch down.
  const run = runBatchCompare(
    [file("A-101.pdf"), file("A-102.pdf")],
    [file("A-101.pdf"), file("A-102.pdf")],
    { author: "tester" },
  );
  const res = await run.done;

  assert.equal(res.results.length, 2, "both pairs reported");
  for (const r of res.results) {
    assert.ok(r.error, `expected an error row, got ${JSON.stringify(r)}`);
    assert.deepEqual(r.outputs, [], "a failed pair produces no output file");
  }
  assert.deepEqual(res.files, []);
});

test("⚠ unmatched files survive into the RESULT, not just the pairing", async () => {
  const run = runBatchCompare([file("A-1.pdf"), file("A-2.pdf")], [file("A-1.pdf")], {
    author: "tester",
  });
  const res = await run.done;
  assert.deepEqual(res.unmatchedOriginals, ["A-2.pdf"]);
  assert.equal(res.results.length, 1, "only the paired sheet was run");
});

test("cancelling before the first file leaves the run with nothing to report", async () => {
  const run = runBatchCompare([file("A-1.pdf")], [file("A-1.pdf")], { author: "tester" });
  run.cancel();
  const res = await run.done;
  assert.equal(res.cancelled, true);
  assert.deepEqual(res.files, []);
});

test("a real PDF pair reaches the comparison rather than failing to parse", async () => {
  // ⚠ Not an assertion about DIFFERENCES — rasterizing needs a canvas, which
  // this environment has not got, so the pair is expected to come back either
  // compared-with-nothing or as a reported error. What is being pinned is that
  // valid PDF bytes get past `bytesSource`'s own parsing and into the run, so a
  // change that broke the ArrayBuffer slicing would be caught here.
  const bytes = await realPdf("sheet");
  const run = runBatchCompare(
    [{ name: "A-1.pdf", bytes }],
    [{ name: "A-1.pdf", bytes }],
    { author: "tester" },
  );
  const res = await run.done;
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].comparedWith, "A-1.pdf");
});

/* ── The summary line ────────────────────────────────────────────────────── */

const result = (over: Partial<BatchCompareResult> = {}): BatchCompareResult => ({
  files: [],
  results: [],
  unmatchedOriginals: [],
  unusedRevised: [],
  cancelled: false,
  ...over,
});

const row = (over: Partial<BatchCompareResult["results"][number]> = {}) => ({
  input: "A-1.pdf",
  comparedWith: "A-1.pdf",
  outputs: [] as string[],
  added: 0,
  removed: 0,
  changed: 0,
  pagesCompared: 1,
  pagesWithChanges: 0,
  skippedPages: 0,
  mismatchedPages: 0,
  unpairedPages: 0,
  droppedRegions: 0,
  offPageRegions: 0,
  ...over,
});

test("the summary counts files with differences apart from identical ones", () => {
  const s = summarizeCompare(
    result({
      results: [
        row({ outputs: ["A-1_compared.pdf"], added: 3, removed: 1 }),
        row({ input: "A-2.pdf" }),
        row({ input: "A-3.pdf" }),
      ],
    }),
  );
  assert.match(s, /1 file with differences \(4 in total\)/);
  assert.match(s, /2 identical/);
});

test("⚠ the summary says what did NOT happen, or it reads as success", () => {
  // "12 files compared" beside six sheets that never paired is a report that
  // hides its own most important finding.
  const s = summarizeCompare(
    result({
      results: [row({ error: "encrypted" }), row({ skippedPages: 2, mismatchedPages: 1 })],
      unmatchedOriginals: ["A-9.pdf"],
      unusedRevised: ["A-8.pdf"],
      cancelled: true,
    }),
  );
  assert.match(s, /1 failed/);
  assert.match(s, /1 original\(s\) unpaired/);
  assert.match(s, /1 revision\(s\) unused/);
  assert.match(s, /2 page\(s\) unreadable/);
  assert.match(s, /1 page\(s\) differ in sheet size/);
  assert.match(s, /cancelled/);
});

test("a clean run's summary stays quiet about problems it did not have", () => {
  const s = summarizeCompare(result({ results: [row({ outputs: ["x.pdf"], added: 1 })] }));
  assert.doesNotMatch(s, /failed|unpaired|unused|unreadable|cancelled/);
});

test("⚠ the summary REPORTS both kinds of dropped region — neither used to appear", () => {
  // `diffs` in the summary counts REGIONS; the clouds actually written into the
  // output can be far fewer. Measured on a real ARCH-D sheet: 73 regions, 17
  // clouds. Before this, the string said "1 file with differences (73 in
  // total)" and a run that clouded a quarter of them read as one that worked.
  const s = summarizeCompare(
    result({
      results: [
        row({ input: "a.pdf", outputs: ["a_compared.pdf"], added: 73, droppedRegions: 120, offPageRegions: 56 }),
      ],
    }),
  );
  assert.match(s, /120 region\(s\) over the per-page cap, not clouded/);
  assert.match(s, /56 region\(s\) fell outside the revised page, not clouded/);
});

test("a clean run says nothing about drops, so the warning stays meaningful", () => {
  const s = summarizeCompare(
    result({ results: [row({ input: "a.pdf", outputs: ["a_compared.pdf"], added: 3 })] }),
  );
  assert.doesNotMatch(s, /not clouded/);
});
