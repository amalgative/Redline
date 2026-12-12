import { test } from "node:test";
import assert from "node:assert/strict";
import { describeOp, type BatchOp } from "../batch/batch.ts";
import { LETTER, defaultPrintJob } from "./job.ts";

/**
 * Batch Print's TARGET — `Feature_list.md:404` is *"the printing of multiple
 * PDFs at the same time"*, so paper is what it asks for.
 *
 * ⚠⚠ **The first cut of Batch Print composed files and stopped, which is the
 * half-shipped shape this repo has already paid for once.** `ROADMAP.md`'s own
 * lesson: Flag was built from a one-line roadmap entry and marked done while
 * `Feature_list.md` specified about twice as much. A "Batch Print" that quietly
 * produces PDFs is the same mistake — the folder of plot-ready PDFs is a real
 * deliverable and stays offered, but it is the *degrade*, not the feature.
 *
 * ⚠ The spool itself needs a printer and a filesystem, so what is gated here is
 * the part that decides WHAT HAPPENS: the target carried on the job, and the
 * line the user reads before spending forty sheets of paper.
 */

const op = (target: { printer: string } | { savePdf: string }, scaling = defaultPrintJob("").scaling): BatchOp => ({
  kind: "print",
  job: { ...defaultPrintJob(""), scaling, target },
});

test("⚠⚠ the confirmation line NAMES the printer — 'print' that wrote files is the bug", () => {
  assert.equal(
    describeOp(op({ printer: "Office_Plotter" })),
    "Print to Office_Plotter (1:1)",
  );
});

test("⚠ …and says so plainly when it is composing files instead", () => {
  // The pair is the test: either alone passes on a describeOp that ignores the
  // target entirely, which is precisely how the first cut read.
  assert.equal(describeOp(op({ savePdf: "" })), "Compose a print-ready PDF (1:1)");
  assert.equal(describeOp(op({ printer: "" })), "Compose a print-ready PDF (1:1)",
    "an empty printer name is not a printer");
});

test("⚠ the scaling still rides along in both targets", () => {
  const tiled = { mode: "tile" as const, media: LETTER, overlapPt: 18, marks: true };
  assert.equal(describeOp(op({ printer: "P" }, tiled)), "Print to P (tiled onto Letter)");
  assert.equal(describeOp(op({ savePdf: "" }, tiled)), "Compose a print-ready PDF (tiled onto Letter)");
});

test("⚠⚠ `actual` survives into the batch job — 1:1 is not a per-dialog setting", () => {
  // A batch that silently fitted while the single-document dialog printed 1:1
  // would be the worst kind of inconsistency: same drawing, same app, two
  // different printed dimensions depending on which menu was used.
  assert.equal(op({ printer: "P" }).kind, "print");
  const j = (op({ printer: "P" }) as Extract<BatchOp, { kind: "print" }>).job;
  assert.equal(j.scaling.mode, "actual");
  assert.equal(j.content.hiddenLayers, false);
});
