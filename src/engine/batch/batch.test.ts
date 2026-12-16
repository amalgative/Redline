import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, degrees } from "pdf-lib";
import {
  cropNote,
  cropPagesInPlace,
  describeOp,
  describePageScope,
  pageScopeProblem,
  rotatePagesInPlace,
  runBatch,
  scopeNote,
  scopedPages,
  summarize,
  type BatchInput,
} from "./batch.ts";

/**
 * Batch operations over many files (§364-390).
 *
 * The behaviours pinned here are the ones that make a batch trustworthy rather
 * than merely working: rotation ADDS to what a sheet already has, a crop is a
 * margin so it means the same thing on every sheet size, one bad file does not
 * take the run down, and nothing is ever silently dropped.
 */

async function pdf(
  pages: { w: number; h: number; rotate?: number }[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const p of pages) {
    const page = doc.addPage([p.w, p.h]);
    if (p.rotate) page.setRotation(degrees(p.rotate));
  }
  return doc.save();
}

const load = (b: Uint8Array) => PDFDocument.load(b, { updateMetadata: false });

test("rotation is ADDED to each page's existing /Rotate, not assigned", async () => {
  // A real set is mixed: some sheets already ship rotated. Assigning would
  // straighten those while turning the rest — "it rotated some files and not
  // others" — which is exactly the bug report this guards against.
  const src = await pdf([{ w: 612, h: 792 }, { w: 612, h: 792, rotate: 90 }, { w: 612, h: 792, rotate: 270 }]);
  const out = await load((await rotatePagesInPlace(src, 90)).bytes);
  assert.deepEqual(
    out.getPages().map((p) => p.getRotation().angle),
    [90, 180, 0],
  );
});

/* ── The page scope (Rotate / Stamp) ─────────────────────────────────────── */

test("⚠⚠ a BLANK range is every page — the default every existing caller relies on", () => {
  // Rotate and Stamp had no page selection at all until this field existed, so
  // "nothing typed" has to keep meaning what it has always meant. Reading it as
  // "no pages" would turn every batch in the app into a copy operation.
  assert.deepEqual(scopedPages(undefined, 3), [0, 1, 2]);
  assert.deepEqual(scopedPages("", 3), [0, 1, 2]);
  assert.deepEqual(scopedPages("   ", 3), [0, 1, 2]);
  assert.equal(describePageScope(undefined), "every page");
  assert.equal(describePageScope("  "), "every page");
  assert.equal(describePageScope("1-3,7"), "pages 1-3,7");
});

test("⚠⚠ the range is read against EACH file's own length, and a page past the end is dropped", () => {
  /**
   * The point of the whole feature, and the thing that cannot be got right at
   * the dialog: "batch" means several PDFs, so one string meets a different
   * document every time round the loop. `1-3,7` is most of a 4-page file and a
   * corner of a 40-page one, and page 7 of a 4-page file is not page 4.
   */
  assert.deepEqual(scopedPages("1-3,7", 40), [0, 1, 2, 6]);
  assert.deepEqual(scopedPages("1-3,7", 4), [0, 1, 2]);
  assert.deepEqual(scopedPages("12-", 4), [], "an open range past the end names nothing");
  assert.deepEqual(scopedPages("12-", 14), [11, 12, 13]);
});

test("⚠ a file the range missed says so, and only when a range was given", () => {
  // ⚠ Silent for the all-pages case: "10 of 10 pages turned" against forty
  // files is noise, and noise is what stops the interesting line being read.
  assert.equal(scopeNote("", 10, 10, "turned"), undefined);
  assert.equal(scopeNote(undefined, 10, 10, "turned"), undefined);
  assert.equal(scopeNote("1-3", 3, 10, "turned"), "3 of 10 pages turned");
  assert.match(scopeNote("12-", 0, 4, "turned") ?? "", /^no page of "12-" exists in this 4-page file/);
  assert.match(scopeNote("12-", 0, 4, "turned") ?? "", /copied unchanged$/);
  // The verb travels, because Stamp reports through the same sentence.
  assert.equal(scopeNote("1", 1, 2, "stamped"), "1 of 2 pages stamped");
});

test("⚠⚠ a range rotates ONLY its pages, and leaves the rest of the file alone", async () => {
  const src = await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }, { w: 612, h: 792 }]);
  const r = await rotatePagesInPlace(src, 90, "1,3");
  assert.equal(r.turned, 2);
  assert.equal(r.total, 3);
  assert.deepEqual(
    (await load(r.bytes)).getPages().map((p) => p.getRotation().angle),
    [90, 0, 90],
    "page 2 was not in the range and must not have moved",
  );
});

test("⚠ a range that matches nothing writes the file UNCHANGED rather than failing", async () => {
  const list: BatchInput[] = [
    { name: "long.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }, { w: 612, h: 792 }]) },
    { name: "short.pdf", bytes: await pdf([{ w: 612, h: 792 }]) },
  ];
  const r = await runBatch(list, { kind: "rotate", by: 90, pages: "3-" });
  // ⚠ Both files are still WRITTEN. A mixed set where some sheets are shorter
  // than the range is the ordinary case, and `BatchDialog` draws `error` as a
  // failure cross — the same inversion `BatchFileResult.note` exists to avoid.
  assert.deepEqual(r.results.map((x) => x.outputs.length), [1, 1]);
  assert.equal(r.results.every((x) => !x.error), true);
  assert.equal(r.results[0].note, "1 of 3 pages turned");
  assert.match(r.results[1].note ?? "", /no page of "3-" exists in this 1-page file/);
  assert.deepEqual(
    (await load(r.files[1].bytes)).getPages().map((p) => p.getRotation().angle),
    [0],
    "the file the range missed came out exactly as it went in",
  );
  assert.equal(summarize(r), "2 of 2 files → 2 outputs");
});

test("⚠⚠ a scope that names NO page stops every file, instead of copying them all unchanged", async () => {
  /**
   * The regression this exists for, in full: `pages` was the literal `"all"`
   * until it became a range. One call site kept passing it, `"all"` parsed to
   * no pages, and the batch wrote every file and reported SUCCESS having done
   * nothing — caught only by a test that asserts on ink. A wrong input has to
   * fail loudly; a right input that misses a short file is the note above.
   */
  assert.equal(pageScopeProblem(""), null);
  assert.equal(pageScopeProblem(undefined), null);
  assert.equal(pageScopeProblem("1-3,7"), null);
  assert.equal(pageScopeProblem("900-"), null, "valid, merely past the end of some files");
  assert.match(pageScopeProblem("all") ?? "", /not a page range/);

  const r = await runBatch(await inputs(), { kind: "rotate", by: 90, pages: "all" });
  assert.equal(r.files.length, 0, "nothing may be written for an input nobody can read");
  assert.equal(r.results.length, 2, "every file is still reported");
  assert.match(r.results[0].error ?? "", /"all" is not a page range/);
  assert.equal(summarize(r), "0 of 2 files → 0 outputs, 2 failed");
});

test("⚠⚠ EVERY scoped op is guarded, not the two that were scoped first", async () => {
  /**
   * The guard was `op.kind === "rotate" || op.kind === "stamp"` — a hand-written
   * list of the ops that happened to have a range at the time. Crop and Headers
   * & Footers made it four, and an op left off that list is precisely the silent
   * no-op the guard exists to stop: every file written, unchanged, reported a
   * success. It asks the op whether it HAS a scope now.
   */
  // ⚠ Its own config: `HF` is declared with the headers tests, further down.
  const headed = {
    ...(await import("../headers/headers.ts")).DEFAULT_HEADER_FOOTER,
    header: { left: "ISSUED", center: "", right: "" },
  };
  const scoped = [
    { kind: "rotate", by: 90, pages: "all" },
    { kind: "stamp", symbolId: "stamp-approved", anchor: "bottomRight", margin: 24, width: 120, pages: "all" },
    { kind: "crop", inset: { left: 10, bottom: 10, right: 10, top: 10 }, pages: "all" },
    { kind: "headers", config: headed, pages: "all" },
  ] as const;
  for (const op of scoped) {
    const r = await runBatch(await inputs(), op);
    assert.equal(r.files.length, 0, `${op.kind} wrote files for a scope that names no page`);
    assert.match(r.results[0].error ?? "", /"all" is not a page range/, `${op.kind} did not refuse it`);
  }
});

test("⚠⚠ a file with NOTHING TO DO is not a failure, in the summary as well as the row", () => {
  /**
   * Driven on Batch Link over two sheets that reference nothing. The runner did
   * the right thing — a `note`, with its own comment saying "a sheet that names
   * no other sheet is a normal drawing, not a failed file" — and the line above
   * the list still read **"0 of 2 files → 0 outputs, 2 failed"**, because
   * `summarize` counted an empty output list as a failure. The note field
   * exists to prevent exactly that inversion; it was being undone one function
   * away from the docstring describing it.
   *
   * ⚠ Batch Compare is the sharper case: two identical sheets are the answer
   * that feature exists to give.
   */
  const quiet = {
    files: [],
    results: [
      { input: "A-101.pdf", outputs: [], note: "no sheet references found" },
      { input: "A-102.pdf", outputs: [], note: "no sheet references found" },
    ],
  };
  assert.equal(summarize(quiet), "2 of 2 files → 0 outputs, 2 with nothing to write");

  // An ERROR is still a failure, and the two are counted apart.
  const mixed = {
    files: [{ name: "ok.pdf", bytes: new Uint8Array() }],
    results: [
      { input: "ok.pdf", outputs: ["ok.pdf"] },
      { input: "quiet.pdf", outputs: [], note: "no differences" },
      { input: "broken.pdf", outputs: [], error: "encrypted" },
    ],
  };
  assert.equal(summarize(mixed), "2 of 3 files → 1 output, 1 failed, 1 with nothing to write");
});

test("⚠ the range is echoed in the op's own description, so the report names what was asked for", () => {
  assert.equal(describeOp({ kind: "rotate", by: 90, pages: "1-3,7" }), "Rotate pages 1-3,7 90°");
  assert.equal(describeOp({ kind: "rotate", by: 90 }), "Rotate every page 90°");
  // ⚠ Every scoped op, because this sentence is what the preview's caption and
  // the confirmation line above Run both read — a description that says "every
  // page" for a run scoped to three is the four-dialogs defect again.
  const inset = { left: 1, bottom: 2, right: 3, top: 4 };
  assert.match(describeOp({ kind: "crop", inset, pages: "1-3" }), /off pages 1-3$/);
  assert.match(describeOp({ kind: "crop", inset }), /off every page$/);
  const hf = { header: { left: "x", center: "", right: "" }, footer: { left: "", center: "", right: "" } } as never;
  assert.equal(describeOp({ kind: "headers", config: hf, pages: "2" }), "Draw the header and footer on pages 2");
  assert.equal(describeOp({ kind: "headers", config: hf }), "Draw the header and footer on every page");
});

test("rotation wraps at 360 rather than accumulating past it", async () => {
  const src = await pdf([{ w: 612, h: 792, rotate: 270 }]);
  const out = await load((await rotatePagesInPlace(src, 180)).bytes);
  assert.equal(out.getPage(0).getRotation().angle, 90);
});

test("a crop is a MARGIN, so it means the same thing on every sheet size", async () => {
  // One absolute rect across mixed sizes would crop an ARCH-D sheet and a letter
  // transmittal to wildly different regions — or off the page entirely.
  const src = await pdf([{ w: 612, h: 792 }, { w: 2448, h: 1584 }]);
  const { bytes, skipped } = await cropPagesInPlace(src, { left: 10, bottom: 20, right: 30, top: 40 });
  assert.equal(skipped, 0);
  const out = await load(bytes);
  const a = out.getPage(0).getCropBox();
  const b = out.getPage(1).getCropBox();
  assert.deepEqual({ x: a.x, y: a.y, width: a.width, height: a.height }, { x: 10, y: 20, width: 572, height: 732 });
  assert.deepEqual({ x: b.x, y: b.y, width: b.width, height: b.height }, { x: 10, y: 20, width: 2408, height: 1524 });
});

test("cropping an already-cropped page trims FURTHER, not back to the media edge", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.setCropBox(50, 50, 512, 692);
  const { bytes } = await cropPagesInPlace(await doc.save(), { left: 10, bottom: 10, right: 10, top: 10 });
  const cb = (await load(bytes)).getPage(0).getCropBox();
  assert.deepEqual(
    { x: cb.x, y: cb.y, width: cb.width, height: cb.height },
    { x: 60, y: 60, width: 492, height: 672 },
    "a second crop starts from the first, not from the MediaBox",
  );
});

test("a page too small to trim is left alone and counted, not collapsed", async () => {
  const src = await pdf([{ w: 612, h: 792 }, { w: 20, h: 20 }]);
  const { bytes, skipped } = await cropPagesInPlace(src, { left: 10, bottom: 10, right: 10, top: 10 });
  assert.equal(skipped, 1);
  const out = await load(bytes);
  const small = out.getPage(1).getCropBox();
  assert.deepEqual({ width: small.width, height: small.height }, { width: 20, height: 20 });
});

test("⚠⚠ a range crops ONLY its pages, and leaves the rest of the file at full size", async () => {
  // The INK, not the report: the count coming back could be right while every
  // page was trimmed anyway, which is the shape of the bug that shipped when
  // Stamp's flag became a range.
  const src = await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }, { w: 612, h: 792 }]);
  const r = await cropPagesInPlace(src, { left: 10, bottom: 10, right: 10, top: 10 }, "1,3");
  assert.deepEqual({ cropped: r.cropped, skipped: r.skipped, total: r.total }, { cropped: 2, skipped: 0, total: 3 });
  assert.deepEqual(
    (await load(r.bytes)).getPages().map((p) => Math.round(p.getCropBox().width)),
    [592, 612, 592],
    "page 2 was not in the range and must still be the full sheet",
  );
});

test("⚠⚠ a crop that did nothing says WHICH setting was wrong — the range, or the inset", () => {
  /**
   * Both write an unchanged copy, and they point at opposite settings: a range
   * that misses a short file is the ordinary mixed-set case and the range is
   * fine, while a range that HIT and found every sheet too small means the
   * inset is wrong. `scopeNote` on its own reports the second as `no page of
   * "1-2" exists in this 2-page file`, which is false about the one thing that
   * was right.
   */
  assert.equal(cropNote(undefined, { cropped: 10, skipped: 0, total: 10 }), undefined, "a plain full crop is silent");
  assert.equal(cropNote("", { cropped: 10, skipped: 0, total: 10 }), undefined);
  assert.equal(
    cropNote(undefined, { cropped: 9, skipped: 1, total: 10 }),
    "1 page(s) too small to trim, left uncropped",
    "the un-ranged sentence is unchanged — this is what it said before there was a range",
  );
  assert.equal(cropNote("1-3", { cropped: 3, skipped: 0, total: 10 }), "3 of 10 pages cropped");
  assert.equal(
    cropNote("1-3", { cropped: 2, skipped: 1, total: 10 }),
    "2 of 10 pages cropped; 1 page(s) too small to trim, left uncropped",
    "2 cropped and 1 skipped account for the 3 the range named",
  );
  assert.match(
    cropNote("12-", { cropped: 0, skipped: 0, total: 4 }) ?? "",
    /^no page of "12-" exists in this 4-page file/,
    "the range missed the file",
  );
  const allSmall = cropNote("1-2", { cropped: 0, skipped: 2, total: 2 }) ?? "";
  assert.match(allSmall, /too small to trim/, "the range hit; the inset is what refused");
  assert.doesNotMatch(allSmall, /no page of/, "…so it must not blame the range instead");
});

test("⚠ a range that misses a file copies it unchanged, and the row says so", async () => {
  const list: BatchInput[] = [
    { name: "long.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }, { w: 612, h: 792 }]) },
    { name: "short.pdf", bytes: await pdf([{ w: 612, h: 792 }]) },
  ];
  const r = await runBatch(list, { kind: "crop", inset: { left: 10, bottom: 10, right: 10, top: 10 }, pages: "3-" });
  assert.deepEqual(r.results.map((x) => x.outputs.length), [1, 1], "both files are still written");
  assert.equal(r.results.every((x) => !x.error), true);
  assert.equal(r.results[0].note, "1 of 3 pages cropped");
  assert.match(r.results[1].note ?? "", /no page of "3-" exists in this 1-page file/);
  assert.deepEqual(
    (await load(r.files[1].bytes)).getPages().map((p) => Math.round(p.getCropBox().width)),
    [612],
    "the file the range missed came out exactly as it went in",
  );
  assert.equal(summarize(r), "2 of 2 files → 2 outputs");
});

/* ── the runner ──────────────────────────────────────────────────────────── */

const inputs = async (): Promise<BatchInput[]> => [
  { name: "A-101.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }]) },
  { name: "A-102.pdf", bytes: await pdf([{ w: 612, h: 792 }]) },
];

test("every input yields a result, and outputs keep the source's stem", async () => {
  const r = await runBatch(await inputs(), { kind: "rotate", by: 90 });
  assert.deepEqual(r.results.map((x) => x.input), ["A-101.pdf", "A-102.pdf"]);
  assert.deepEqual(r.files.map((f) => f.name), ["A-101.pdf", "A-102.pdf"]);
  // ⚠ Same NAME, but the caller writes them to a chosen directory — a batch must
  // never overwrite its input (§368: "without altering the original").
  assert.equal(r.results.every((x) => !x.error), true);
});

test("one unreadable file does not take the run down with it", async () => {
  const list = await inputs();
  list.splice(1, 0, { name: "broken.pdf", bytes: new Uint8Array([1, 2, 3, 4]) });
  const r = await runBatch(list, { kind: "rotate", by: 180 });
  assert.equal(r.results.length, 3);
  assert.equal(r.results[1].input, "broken.pdf");
  assert.ok(r.results[1].error, "the failure is REPORTED, not skipped");
  assert.equal(r.results[1].outputs.length, 0);
  // The other two still produced their files.
  assert.deepEqual(r.files.map((f) => f.name), ["A-101.pdf", "A-102.pdf"]);
});

test("split names each part by its page range and reports them all", async () => {
  const r = await runBatch(await inputs(), { kind: "split", mode: "count", pagesPerFile: 1 });
  assert.deepEqual(r.files.map((f) => f.name), ["A-101-p1-1.pdf", "A-101-p2-2.pdf"]);
  // A-102 is one page, so splitting into 1-page files does nothing to it — said
  // so, rather than written out as a pointless copy under a range-suffixed name.
  assert.equal(r.results[1].outputs.length, 0);
  assert.match(r.results[1].error ?? "", /already smaller/);
});

test("progress is reported before each file, in order", async () => {
  const seen: string[] = [];
  await runBatch(await inputs(), { kind: "rotate", by: 90 }, (_i, name) => seen.push(name));
  assert.deepEqual(seen, ["A-101.pdf", "A-102.pdf"]);
});

test("a crop that skips pages still writes the file, and says so", async () => {
  const list: BatchInput[] = [{ name: "mixed.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 20, h: 20 }]) }];
  const r = await runBatch(list, { kind: "crop", inset: { left: 10, bottom: 10, right: 10, top: 10 } });
  assert.equal(r.files.length, 1, "the file is still produced");
  // ⚠⚠ This asserted `.error` and PASSED, which is how the inversion survived:
  // the test agreed with the bug. `BatchDialog` renders `r.error ? "✕"`, so a
  // file that cropped fine showed a failure cross. The message is right and the
  // FIELD was wrong — `note` is the one that means "worth saying, not a
  // failure", and its docstring was already explicit about it.
  assert.equal(r.results[0].error, undefined, "a written file must not carry an error");
  assert.match(r.results[0].note ?? "", /1 page\(s\) too small/);
});

test("the summary counts files and outputs separately", async () => {
  const list = await inputs();
  list.push({ name: "broken.pdf", bytes: new Uint8Array([0]) });
  const r = await runBatch(list, { kind: "split", mode: "count", pagesPerFile: 1 });
  // A-101 → 2 parts; A-102 unsplittable; broken.pdf fails.
  assert.equal(summarize(r), "1 of 3 files → 2 outputs, 2 failed");
});

test("every op describes itself for the report", () => {
  assert.equal(describeOp({ kind: "rotate", by: 270 }), "Rotate every page 270°");
  assert.match(describeOp({ kind: "crop", inset: { left: 1, bottom: 2, right: 3, top: 4 } }), /Trim 1\/4\/3\/2 pt/);
  assert.match(describeOp({ kind: "split", mode: "size", maxBytes: 5 * 1024 * 1024 }), /at most 5 MB/);
});

/* ── Headers & Footers (§370) ────────────────────────────────────────────── */

const HF = {
  ...(await import("../headers/headers.ts")).DEFAULT_HEADER_FOOTER,
  footer: { left: "", center: "Page {page} of {pages} — {file}", right: "" },
};

/** Read every page's text back the way a reader would. */
async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    out.push(tc.items.map((it) => ("str" in it ? it.str : "")).join("").trim());
  }
  await doc.loadingTask.destroy();
  return out;
}

test("a batch header is BAKED into every page of every file", async () => {
  // Unlike the in-app feature, which keeps it as configuration: a batch writes
  // plain PDFs that leave this app, and config nobody can read is worse than ink.
  const list: BatchInput[] = [
    { name: "A-101.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }]) },
    { name: "A-102.pdf", bytes: await pdf([{ w: 612, h: 792 }]) },
  ];
  const r = await runBatch(list, { kind: "headers", config: HF });
  assert.equal(r.files.length, 2);
  assert.deepEqual(await pageTexts(r.files[0].bytes), [
    "Page 1 of 2 — A-101.pdf",
    "Page 2 of 2 — A-101.pdf",
  ]);
  assert.deepEqual(await pageTexts(r.files[1].bytes), ["Page 1 of 1 — A-102.pdf"]);
});

test("each file's own name and page count resolve, not the first file's", async () => {
  const list: BatchInput[] = [
    { name: "first.pdf", bytes: await pdf([{ w: 612, h: 792 }]) },
    { name: "second.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }, { w: 612, h: 792 }]) },
  ];
  const r = await runBatch(list, { kind: "headers", config: HF });
  assert.match((await pageTexts(r.files[0].bytes))[0], /Page 1 of 1 — first\.pdf/);
  assert.match((await pageTexts(r.files[1].bytes))[2], /Page 3 of 3 — second\.pdf/);
});

test("⚠⚠ a range marks ONLY its pages, and {page}/{pages} still count the whole file", async () => {
  /**
   * The scope chooses which sheets get ink; it does not renumber the document.
   * A footer that read "Page 1 of 1" on page 2 of a 3-page file would be a page
   * number contradicting the sheet it is printed on — baked in, leaving the app,
   * and read as truth long after the run.
   *
   * ⚠ Asserted on the INK. The count coming back from the writer would be 1
   * either way.
   */
  const list: BatchInput[] = [
    { name: "A-101.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }, { w: 612, h: 792 }]) },
  ];
  const r = await runBatch(list, { kind: "headers", config: HF, pages: "2" });
  assert.deepEqual(await pageTexts(r.files[0].bytes), ["", "Page 2 of 3 — A-101.pdf", ""]);
  assert.equal(r.results[0].note, "1 of 3 pages marked");
});

test("⚠⚠ a header that resolves to NOTHING is reported as nothing, not as pages marked", async () => {
  /**
   * `{user}` resolves to "" in a batch unless `user` rides on the op — these
   * files were never opened, so there is no signature to read. `slotsForPage`
   * drops a slot whose text resolves to nothing, so every page is squarely in
   * range and NO page gets ink. Counting the range would report "3 of 3 pages
   * marked" over files with nothing on them: the same sentence a stamp once
   * gave for stamping nothing.
   */
  const cfg = {
    ...(await import("../headers/headers.ts")).DEFAULT_HEADER_FOOTER,
    header: { left: "{user}", center: "", right: "" },
  };
  const list: BatchInput[] = [
    { name: "A-101.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }, { w: 612, h: 792 }]) },
  ];
  const r = await runBatch(list, { kind: "headers", config: cfg });
  assert.equal(r.files.length, 1, "the file is still written");
  assert.deepEqual(await pageTexts(r.files[0].bytes), ["", "", ""], "…and it has no header on it");
  assert.match(r.results[0].note ?? "", /resolved to no text/);
  assert.doesNotMatch(r.results[0].note ?? "", /pages marked/, "it must not claim pages it did not mark");

  // The same config WITH a user resolves, and is reported as marked.
  const ok = await runBatch(list, { kind: "headers", config: cfg, user: "LJR" });
  assert.deepEqual(await pageTexts(ok.files[0].bytes), ["LJR", "LJR", "LJR"]);
  assert.equal(ok.results[0].note, undefined, "a full run that marked everything stays silent");
});

test("⚠⚠ the CONFIG's own page list is counted as ink, not as a page in range", async () => {
  /**
   * `HeaderFooterConfig.pages` is a second page scope — the in-app feature's,
   * settable through `header.apply` — and `slotsForPage` returns nothing at all
   * for a page it excludes. A batch given such a config draws on a subset of
   * the pages its OWN range names, and the report has to be about the ink.
   *
   * ⚠ `BatchDialog` drops this field from its seed for the same reason: an
   * invisible range inside the visible one is not something a batch report can
   * explain to the person reading it.
   */
  const cfg = { ...HF, pages: [0] };
  const list: BatchInput[] = [
    { name: "A-101.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }, { w: 612, h: 792 }]) },
  ];
  const r = await runBatch(list, { kind: "headers", config: cfg });
  const texts = await pageTexts(r.files[0].bytes);
  assert.match(texts[0], /Page 1 of 3/);
  assert.deepEqual([texts[1], texts[2]], ["", ""], "the config excluded pages 2 and 3");
  assert.match(r.results[0].note ?? "", /2 page\(s\) resolved to no text/);
});

test("⚠ a header range that misses a file writes it unmarked, and says so", async () => {
  const list: BatchInput[] = [{ name: "short.pdf", bytes: await pdf([{ w: 612, h: 792 }]) }];
  const r = await runBatch(list, { kind: "headers", config: HF, pages: "4-" });
  assert.equal(r.files.length, 1, "the file is still written");
  assert.equal(r.results[0].error, undefined, "and it is not a failure");
  assert.deepEqual(await pageTexts(r.files[0].bytes), [""], "nothing was drawn on it");
  assert.match(r.results[0].note ?? "", /no page of "4-" exists in this 1-page file/);
});

test("an empty header config is refused rather than writing untouched copies", async () => {
  const { DEFAULT_HEADER_FOOTER } = await import("../headers/headers.ts");
  const r = await runBatch(await inputs(), { kind: "headers", config: DEFAULT_HEADER_FOOTER });
  assert.equal(r.files.length, 0);
  assert.equal(r.results.every((x) => /no header or footer/.test(x.error ?? "")), true);
});

test("one unreadable file doesn't stop the headers run", async () => {
  const list = await inputs();
  list.splice(1, 0, { name: "broken.pdf", bytes: new Uint8Array([1, 2, 3]) });
  const r = await runBatch(list, { kind: "headers", config: HF });
  assert.equal(r.results.length, 3);
  assert.ok(r.results[1].error);
  assert.equal(r.files.length, 2);
});

/* ── Apply Stamp (§376) ──────────────────────────────────────────────────── */

/** Ink coverage per page, as a proxy for "something was drawn". */
async function contentSizes(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => {
    const c = p.node.Contents();
    return c ? JSON.stringify(c).length : 0;
  });
}

/** ⚠ No `pages`: blank IS every page, which is what this op used to spell "all". */
const STAMP = { kind: "stamp", symbolId: "stamp-approved", anchor: "bottomRight",
  margin: 24, width: 120 } as const;

test("a stamp lands on every page of every file", async () => {
  const list: BatchInput[] = [
    { name: "A-101.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }]) },
    { name: "A-102.pdf", bytes: await pdf([{ w: 612, h: 792 }]) },
  ];
  const before = await contentSizes(list[0].bytes);
  const r = await runBatch(list, STAMP);
  assert.equal(r.files.length, 2);
  const after = await contentSizes(r.files[0].bytes);
  assert.equal(after.length, 2);
  assert.ok(after[0] > before[0] && after[1] > before[1], "both pages were drawn on");
});

test("§376 — 'first page only' is the range \"1\", and stamps just the first", async () => {
  // ⚠ This used to be a `pages: "all" | "first"` flag. The flag is gone: the
  // same question now has every answer a range can give, and "first page of
  // each file" is one of them rather than the only alternative to all.
  const list: BatchInput[] = [
    { name: "A-101.pdf", bytes: await pdf([{ w: 612, h: 792 }, { w: 612, h: 792 }]) },
  ];
  const plain = await contentSizes((await runBatch(list, STAMP)).files[0].bytes);
  const first = await contentSizes((await runBatch(list, { ...STAMP, pages: "1" })).files[0].bytes);
  assert.ok(first[0] > 0, "page 1 stamped");
  assert.ok(first[1] < plain[1], "page 2 left alone");
});

test("an unknown stamp id fails that file and reports it", async () => {
  const r = await runBatch(await inputs(), { ...STAMP, symbolId: "not-a-stamp" });
  assert.equal(r.files.length, 0);
  assert.match(r.results[0].error ?? "", /Unknown stamp/);
});

test("⚠ anchors read canonical space, which is Y-UP", async () => {
  // Treating it as screen coordinates would put every title-block stamp at the
  // bottom of the sheet. Top and bottom must differ, and both must draw.
  const list: BatchInput[] = [{ name: "s.pdf", bytes: await pdf([{ w: 612, h: 792 }]) }];
  const top = await runBatch(list, { ...STAMP, anchor: "topRight" });
  const bottom = await runBatch(list, { ...STAMP, anchor: "bottomRight" });
  const a = new TextDecoder("latin1").decode(top.files[0].bytes);
  const b = new TextDecoder("latin1").decode(bottom.files[0].bytes);
  assert.notEqual(a.length === b.length && a === b, true, "the two anchors produce different files");
});

test("the op describes itself with the stamp's real name", () => {
  assert.match(describeOp(STAMP), /every page/);
  assert.match(describeOp({ ...STAMP, pages: "1" }), /pages 1/);
});

/* ── Slip Sheet (§390) ───────────────────────────────────────────────────── */

import { matchSlipSheets, runSlipSheet, slipSheetFile } from "./batch.ts";
import { PDFName as PN, PDFString as PS } from "pdf-lib";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/** A page with one annotation, so we can watch it survive the swap. */
async function annotated(text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText(text, { x: 60, y: 700, size: 24 });
  const a = doc.context.obj({
    Type: "Annot", Subtype: "Square", Rect: [50, 50, 150, 150],
    Contents: PS.of("reviewer comment"), NM: PS.of("keep-me"),
  });
  page.node.set(PN.of("Annots"), doc.context.obj([doc.context.register(a)]));
  return doc.save();
}

async function pageText(bytes: Uint8Array, page = 1): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const tc = await (await doc.getPage(page)).getTextContent();
  const t = tc.items.map((it) => ("str" in it ? it.str : "")).join(" ");
  await doc.loadingTask.destroy();
  return t;
}

async function annotCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPage(0).node.Annots()?.size() ?? 0;
}

test("⚠ slip sheeting swaps the CONTENT and keeps the annotations", async () => {
  // That is the whole point: a marked-up sheet gets a new revision and the
  // comments stay. Writing the replacement out under the old name would be a
  // rename, not a slip sheet.
  const target = await annotated("REV A");
  const replacement = await annotated("REV B");
  assert.equal(await annotCount(target), 1);

  const { bytes, replaced } = await slipSheetFile(target, replacement);
  assert.equal(replaced, 1);
  assert.match(await pageText(bytes), /REV B/);
  assert.doesNotMatch(await pageText(bytes), /REV A/, "the old content is gone, not painted under");
  assert.ok((await annotCount(bytes)) >= 1, "the reviewer's annotation survived");
});

test("⚠ the old content is CLEARED, not drawn under the new one", async () => {
  // pdf-lib's drawPage appends. Without clearing, the new revision paints on top
  // of the old — which reads as a printing fault rather than a bug.
  const { bytes } = await slipSheetFile(await annotated("OLD"), await annotated("NEW"));
  const text = await pageText(bytes);
  assert.match(text, /NEW/);
  assert.doesNotMatch(text, /OLD/);
});

test("pages beyond the replacement's length are LEFT, not deleted", async () => {
  // A shorter new issue means those sheets weren't reissued; deleting them would
  // throw away drawings nobody asked to remove.
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([612, 792]);
  doc.addPage([612, 792]);
  const target = await doc.save();
  const { bytes, replaced, kept } = await slipSheetFile(target, await annotated("NEW"));
  assert.equal(replaced, 1);
  assert.equal(kept, 2);
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 3);
});

test("targets pair with replacements by name, ignoring the revision", async () => {
  const t: BatchInput[] = [
    { name: "A-101_Rev A.pdf", bytes: new Uint8Array() },
    { name: "A-102_Rev A.pdf", bytes: new Uint8Array() },
  ];
  const r: BatchInput[] = [{ name: "A-101_Rev B.pdf", bytes: new Uint8Array() }];
  const m = matchSlipSheets(t, r);
  assert.deepEqual(m.pairs.map((p) => [p.target.name, p.replacement.name]), [["A-101_Rev A.pdf", "A-101_Rev B.pdf"]]);
  assert.deepEqual(m.unmatchedTargets, ["A-102_Rev A.pdf"]);
  assert.deepEqual(m.unusedReplacements, []);
});

test("⚠⚠ REGRESSION: plainly-named sheets pair with THEMSELVES, not all with the first", async () => {
  // This shipped broken and every test above missed it, because they all use
  // `_Rev X` names. The pairing reducer detected the revision scheme from ONE
  // name at a time (`detectPattern([name, name])`), which defeated that
  // function's own common-prefix guard — it only fires above two names. So the
  // loose "bare trailing token" rule claimed the sheet NUMBER:
  //
  //     A-101.pdf → "a"     A-102.pdf → "a"     A-103.pdf → "a"
  //
  // Every target then matched the first replacement, and Slip Sheet REPLACED
  // EVERY SHEET IN THE ISSUE WITH A-101's CONTENT — silently, with a clean
  // report. Plain sheet numbers are the commonest naming in a real set.
  const names = ["A-101.pdf", "A-102.pdf", "A-103.pdf"];
  const t: BatchInput[] = names.map((name) => ({ name, bytes: new Uint8Array() }));
  const r: BatchInput[] = names.map((name) => ({ name, bytes: new Uint8Array() }));

  const m = matchSlipSheets(t, r);
  assert.equal(m.pairs.length, 3);
  for (const p of m.pairs) {
    assert.equal(p.target.name, p.replacement.name, "each sheet pairs with itself");
  }
  assert.deepEqual(m.unmatchedTargets, []);
  assert.deepEqual(m.unusedReplacements, []);
});

test("⚠ two DIFFERENT sheets never pair, even though only a trailing token differs", async () => {
  // The other half of the same fix: pairing strips keyword revisions only, so a
  // sheet number is never mistaken for a revision marker. A non-pair is
  // reported and obvious; a mispair swaps the wrong drawing.
  const t: BatchInput[] = [{ name: "A-101.pdf", bytes: new Uint8Array() }];
  const r: BatchInput[] = [{ name: "A-102.pdf", bytes: new Uint8Array() }];
  const m = matchSlipSheets(t, r);
  assert.deepEqual(m.pairs, []);
  assert.deepEqual(m.unmatchedTargets, ["A-101.pdf"]);
  assert.deepEqual(m.unusedReplacements, ["A-102.pdf"]);
});

test("⚠ both kinds of leftover are reported, because they are different problems", async () => {
  // A sheet nobody reissued and a revision that matched nothing need different
  // actions, and silence hides both.
  const t: BatchInput[] = [{ name: "A-101_Rev A.pdf", bytes: await annotated("A") }];
  const r: BatchInput[] = [{ name: "Z-999_Rev B.pdf", bytes: await annotated("Z") }];
  const res = await runSlipSheet(t, r);
  assert.equal(res.files.length, 0);
  assert.match(res.results.find((x) => x.input === "A-101_Rev A.pdf")!.error!, /no replacement/);
  assert.match(res.results.find((x) => x.input === "Z-999_Rev B.pdf")!.error!, /matched no sheet/);
});

test("a slip-sheet run keeps the target's name for its output", async () => {
  const t: BatchInput[] = [{ name: "A-101_Rev A.pdf", bytes: await annotated("A") }];
  const r: BatchInput[] = [{ name: "A-101_Rev B.pdf", bytes: await annotated("B") }];
  const res = await runSlipSheet(t, r);
  assert.deepEqual(res.files.map((f) => f.name), ["A-101_Rev A.pdf"]);
  assert.match(await pageText(res.files[0].bytes), /B/);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §378 — a replacement page with NO content stream.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ a replacement page with no /Contents slip-sheets rather than failing the file", { skip: NO_BB }, async () => {
  // ⚠ Legal PDF, and not exotic: EVERY page of `BB_test.pdf` — this
  // repo's real Bluebeam output — is annotation-only with no content stream.
  // pdf-lib's page embedder threw MissingPageContentsEmbeddingError on one,
  // which failed the WHOLE file, so a set of annotation-only sheets could not
  // be slip-sheeted at all. Confirmed with pdf-lib before it was believed.
  const { readFileSync } = await import("node:fs");
  const { PDFDocument, PDFName } = await import("pdf-lib");
  const bytes = new Uint8Array(readFileSync(BB_TEST));

  // The precondition this test rests on. If the fixture ever gains content
  // streams the test would pass for the wrong reason, so assert it.
  const probe = await PDFDocument.load(bytes.slice(), { throwOnInvalidObject: false });
  const contentless = probe.getPages().filter((pg) => !pg.node.get(PDFName.of("Contents"))).length;
  assert.equal(contentless, probe.getPageCount(), "fixture must be entirely contentless pages");

  const r = await slipSheetFile(bytes.slice(), bytes.slice());
  assert.equal(r.replaced, probe.getPageCount());
  assert.equal(r.kept, 0);
  assert.ok(r.bytes.length > 0);
});

test("⚠ a content-bearing replacement is UNAFFECTED by the contentless fix", async () => {
  // The fix re-serializes the replacement only when a page needed it. This is
  // the regression that would matter: normalizing unconditionally, or dropping
  // content while normalizing, would silently blank real drawings.
  // ⚠ Both names carry a revision suffix. With a single plain-vs-suffixed pair
  // the matcher cannot detect a pattern at all (the guard from the
  // `detectPattern([name, name])` bug), so a test written that way fails for a
  // reason that has nothing to do with content streams.
  const t: BatchInput[] = [{ name: "A-101_Rev A.pdf", bytes: await annotated("A") }];
  const rep: BatchInput[] = [{ name: "A-101_Rev B.pdf", bytes: await annotated("B") }];
  const res = await runSlipSheet(t, rep);
  assert.equal(res.files.length, 1);
  assert.match(await pageText(res.files[0].bytes), /B/, "the replacement's content must survive");
});

/**
 * ⚠⚠ **A Crop batch reported a SUCCESSFUL file as a failure.**
 *
 * `BatchFileResult.note` exists precisely to stop this, and its own docstring
 * says so: *"Both mean 'this file produced nothing', and both were being
 * reported through `error`, which renders them as FAILURES … the exact
 * inversion of the truth."*
 *
 * `runBatch`'s crop branch then did it again. The code reads:
 *
 *     // Not an error — the file is still written — but the user must be told
 *     if (r.skipped) note = `${r.skipped} page(s) too small to trim…`;
 *     results.push({ …, ...(note ? { error: note } : {}) });
 *
 * — a comment saying "not an error" immediately above an assignment to `error`.
 * `BatchDialog.tsx` renders `r.error ? "✕" : r.outputs.length ? "✓"`, so a
 * file that cropped fine and merely skipped a few undersized sheets showed a
 * **✕** next to its name. `summarize()` still counted it as a success, so the
 * dialog contradicted itself: "3 of 3 files → 3 outputs" above a row marked
 * failed.
 */

test("⚠⚠ a crop that skips undersized pages is a NOTE, not an error", async () => {
  // One ordinary sheet and one too small to take the inset.
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([20, 20]);
  const bytes = await doc.save();

  const r = await runBatch([{ name: "mixed.pdf", bytes }], { kind: "crop", inset: { top: 40, bottom: 40, left: 40, right: 40 } } as never);
  const res = r.results[0];
  assert.equal(res.outputs.length, 1, "the file should still be written");
  assert.equal(res.error, undefined, "a successful crop was reported through `error` — the dialog draws that as ✕");
  assert.match(res.note ?? "", /too small to trim/, "the skip must still be REPORTED, just not as a failure");
});

test("⚠ a real failure still uses `error` — the fix must not silence anything", async () => {
  const r = await runBatch([{ name: "broken.pdf", bytes: new Uint8Array([1, 2, 3, 4]) }], { kind: "rotate", by: 90 } as never);
  const res = r.results[0];
  assert.equal(res.outputs.length, 0);
  assert.ok(res.error, "a corrupt input must still be an error");
});

test("⚠ summarize and the per-file rows agree — the dialog must not contradict itself", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([20, 20]);
  const bytes = await doc.save();
  const r = await runBatch([{ name: "a.pdf", bytes }], { kind: "crop", inset: { top: 40, bottom: 40, left: 40, right: 40 } } as never);
  assert.doesNotMatch(summarize(r), /failed/, "summarize called it a success…");
  assert.equal(r.results.filter((x) => x.error).length, 0, "…while a row carried an error, which renders as ✕");
});

test("reduce, repair, flatten, and summary describe themselves and handle plain and marked-up PDFs", async () => {
  const { DEFAULT_OPTIMIZE_OPTIONS } = await import("../documents/optimize.ts");
  const { DEFAULT_SUMMARY_OPTIONS } = await import("../export/summaryReport.ts");
  const { exportAnnotatedPdf } = await import("../export/exportPdf.ts");
  const { DEFAULT_STYLE } = await import("../scene/markup.ts");
  assert.match(describeOp({ kind: "reduce", options: DEFAULT_OPTIMIZE_OPTIONS }), /Reduce file size/i);
  assert.match(describeOp({ kind: "repair" }), /Rebuild/i);
  assert.match(describeOp({ kind: "flatten" }), /Bake embedded markups/i);
  assert.match(describeOp({ kind: "summary", options: DEFAULT_SUMMARY_OPTIONS }), /summary report/i);

  const plain = await pdf([{ w: 612, h: 792 }]);
  const repairRes = await runBatch([{ name: "plain.pdf", bytes: plain }], { kind: "repair" });
  assert.equal(repairRes.files.length, 1);
  assert.equal(repairRes.results[0].error, undefined);

  const reduceRes = await runBatch([{ name: "plain.pdf", bytes: plain }], {
    kind: "reduce",
    options: DEFAULT_OPTIMIZE_OPTIONS,
  });
  assert.equal(reduceRes.results[0].error, undefined);
  assert.ok(reduceRes.files.length === 1 || /already compact/.test(reduceRes.results[0].note ?? ""));

  const flatPlain = await runBatch([{ name: "plain.pdf", bytes: plain }], { kind: "flatten" });
  assert.equal(flatPlain.files.length, 0);
  assert.match(flatPlain.results[0].note ?? "", /no embedded markups/);

  const sumPlain = await runBatch([{ name: "plain.pdf", bytes: plain }], {
    kind: "summary",
    options: DEFAULT_SUMMARY_OPTIONS,
  });
  assert.equal(sumPlain.files.length, 0);
  assert.match(sumPlain.results[0].note ?? "", /no embedded markups/);

  const marked = await exportAnnotatedPdf(
    plain.buffer.slice(plain.byteOffset, plain.byteOffset + plain.byteLength) as ArrayBuffer,
    [
      {
        id: "m1",
        type: "rectangle",
        page: 0,
        author: "Tester",
        subject: "Check",
        createdAt: 1_700_000_000_000,
        layerId: "layer-default",
        locked: false,
        x: 50,
        y: 50,
        width: 120,
        height: 60,
        ...DEFAULT_STYLE,
        strokeColor: "#ff0000",
        comments: "Batch note",
      } as never,
    ],
    { markupOutput: "annotations" },
  );

  const flatMarked = await runBatch([{ name: "marked.pdf", bytes: marked }], { kind: "flatten" });
  assert.equal(flatMarked.files.length, 1);
  assert.match(flatMarked.results[0].note ?? "", /1 markup flattened/);
  const flatPayload = await (await import("../export/exportPdf.ts")).readMarkupsPayload(flatMarked.files[0].bytes);
  assert.equal(flatPayload?.markups.length ?? 0, 0, "batch flatten clears editable markups so they do not double-draw");

  const flatRecoverable = await runBatch([{ name: "marked.pdf", bytes: marked }], {
    kind: "flatten",
    allowRecovery: true,
  });
  assert.equal(flatRecoverable.files.length, 1);
  assert.match(flatRecoverable.results[0].note ?? "", /recoverable/);
  const recBytes = flatRecoverable.files[0].bytes;
  const recAb = recBytes.buffer.slice(recBytes.byteOffset, recBytes.byteOffset + recBytes.byteLength) as ArrayBuffer;
  const flatRec = await (await import("../flatten/flattenRecovery.ts")).readFlattenRecovery(recAb);
  assert.equal(flatRec?.count, 1);

  const sumMarked = await runBatch([{ name: "marked.pdf", bytes: marked }], {
    kind: "summary",
    options: DEFAULT_SUMMARY_OPTIONS,
  });
  assert.equal(sumMarked.files.length, 1);
  assert.equal(sumMarked.files[0].name, "marked-summary.pdf");
  assert.match(sumMarked.results[0].note ?? "", /1 markup/);
});

test("runBatchSecurity encrypts plain PDFs cleanly and reports already-encrypted inputs", async () => {
  const { runBatchSecurity } = await import("./batch.ts");
  const { encryptPdfBytes } = await import("../security/encryptPdf.ts");
  const { decryptPdfBytes } = await import("../security/decryptPdf.ts");
  const { ALL_ALLOWED } = await import("../security/permissions.ts");

  const doc = await PDFDocument.create();
  doc.addPage([200, 200]).drawText("BATCH-SEC-OK", { x: 20, y: 100, size: 12 });
  const plainBytes = await doc.save({ useObjectStreams: false });
  const alreadyEnc = await encryptPdfBytes(
    plainBytes.buffer.slice(plainBytes.byteOffset, plainBytes.byteOffset + plainBytes.byteLength) as ArrayBuffer,
    { ownerPassword: "old", userPassword: "old", permissions: { ...ALL_ALLOWED } },
  );

  const res = await runBatchSecurity(
    [
      { name: "plan.pdf", bytes: plainBytes },
      { name: "locked.pdf", bytes: alreadyEnc },
    ],
    {
      ownerPassword: "owner",
      userPassword: "open",
      permissions: { ...ALL_ALLOWED, print: false },
    },
  );
  assert.equal(res.files.length, 1);
  assert.equal(res.files[0].name, "plan.pdf");
  assert.equal(res.results[0].error, undefined);
  assert.match(res.results[1].error ?? "", /password-protected/);

  const dec = await decryptPdfBytes(res.files[0].bytes, "owner", { requireOwner: true });
  assert.equal(dec.permissions.print, false);
});
