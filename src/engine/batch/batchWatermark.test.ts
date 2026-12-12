import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist";
import { runBatch } from "./batch";
import { DEFAULT_WATERMARK, type WatermarkConfig } from "../watermark/watermark";
import { exportAnnotatedPdf, readMarkupsPayload } from "../export/exportPdf";
import { workerSrcForTest } from "../render/workerSrcForTest";
import { fixtureAbsent, SAMPLE } from "../testing/fixtures";
import type { Markup } from "../scene/markup";

pdfjs.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * §372 / `spec.md:2068` — **Batch ▸ Watermark**, the last unbuilt part of the
 * `Watermark / background` row and the only one with a written requirement.
 *
 * ⚠⚠⚠ **THE ORACLE IS THE MARK IN THE OUTPUT BYTES, AND FOR `behind` IT IS RUN
 * ORDER.** `docs/CONTENTS_PREPEND.md` measured a background that renders OVER
 * the page passing **13 of 14** engine tests: it is present, centred, correctly
 * rotated and honours the page range. Presence, position and rotation are all
 * true of a completely broken build; only the order check kills it.
 *
 * ⚠⚠ **AND THE PAYLOAD MUST SURVIVE.** `exportAnnotatedPdf` writes the editable
 * record from the arguments it is given, so a batch op calling it with `[]`
 * writes an EMPTY record over a file this app produced — the annotations stay
 * on the page and stop being editable. Measured 1 → 0 before the pass-through.
 * ⚠ That was invisible until `attachPayload` was fixed to replace rather than
 * append: the duplicate entry meant the OLD record kept winning, so one defect
 * masked another.
 */

const SKIP = fixtureAbsent(SAMPLE);
const source = () => {
  const b = readFileSync(SAMPLE);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

const cfg = (over: Partial<WatermarkConfig> = {}): WatermarkConfig => ({
  ...DEFAULT_WATERMARK, text: "DRAFT", ...over,
});

const MARK = {
  id: "keep-me", page: 0, layerId: null, type: "rectangle",
  x: 60, y: 60, width: 100, height: 60,
  strokeColor: "#c00000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid",
  author: "someone", createdAt: 0, subject: "their work",
} as unknown as Markup;

/** Text runs on a page of the output, in the order the content stream draws them. */
async function runsOn(bytes: Uint8Array, pageIndex = 0): Promise<string[]> {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(pageIndex + 1);
  const tc = await page.getTextContent();
  const out = (tc.items as unknown as { str?: string }[])
    .filter((i) => typeof i.str === "string" && i.str.trim())
    .map((i) => i.str as string);
  await doc.loadingTask.destroy();
  return out;
}

const one = async (op: Parameters<typeof runBatch>[1], bytes?: Uint8Array) =>
  runBatch([{ name: "sheet.pdf", bytes: bytes ?? new Uint8Array(source()) }], op);

test("⚠⚠ the mark is in the OUTPUT bytes, not merely reported", { skip: SKIP }, async () => {
  const r = await one({ kind: "watermark", config: cfg() });
  assert.equal(r.results[0]?.error, undefined, `the run failed: ${r.results[0]?.error}`);
  assert.equal(r.files.length, 1, "no output file was written");
  const runs = await runsOn(r.files[0].bytes);
  assert.ok(runs.some((s) => s.includes("DRAFT")), `no DRAFT in the output page text: ${JSON.stringify(runs)}`);
});

test("⚠ THE CONTROL — the fixture does not already say DRAFT", { skip: SKIP }, async () => {
  // Without this, every assertion above passes against a batch that does nothing.
  const runs = await runsOn(new Uint8Array(source()));
  assert.ok(!runs.some((s) => s.includes("DRAFT")), "sample.pdf already contains DRAFT — the oracle is vacuous");
});

test("⚠⚠⚠ behind vs over is RUN ORDER, the check the other 13 cannot make", { skip: SKIP }, async () => {
  /**
   * ⚠ The fixture must carry its OWN text or this is vacuous: on a blank sheet
   * the mark is both first and last and every ordering assertion passes against
   * a build that ignores the flag. `sample.pdf` has "PAGE 1" and "Sheet A-01".
   */
  const base = await runsOn(new Uint8Array(source()));
  assert.ok(base.length > 0, "the fixture has no text of its own — ordering cannot be measured");

  const over = await runsOn((await one({ kind: "watermark", config: cfg({ behind: false }) })).files[0].bytes);
  const behind = await runsOn((await one({ kind: "watermark", config: cfg({ behind: true }) })).files[0].bytes);

  const idx = (runs: string[]) => ({
    mk: runs.findIndex((s) => s.includes("DRAFT")),
    pg: runs.findIndex((s) => !s.includes("DRAFT")),
  });
  const o = idx(over);
  const b = idx(behind);
  assert.ok(o.mk >= 0 && b.mk >= 0, "the mark is missing from one of the two orders");
  assert.ok(o.mk > o.pg, `over: the mark must be drawn AFTER the page (mk:${o.mk} pg:${o.pg})`);
  assert.ok(b.mk < b.pg, `behind: the mark must be drawn BEFORE the page (mk:${b.mk} pg:${b.pg})`);
});

test("⚠⚠ an existing markup record SURVIVES the batch — it is not replaced with nothing", { skip: SKIP }, async () => {
  const authored = await exportAnnotatedPdf(source(), [MARK], {});
  assert.equal((await readMarkupsPayload(authored))?.markups?.length, 1, "the control: the input carries one markup");

  const r = await one({ kind: "watermark", config: cfg() }, authored);
  const after = await readMarkupsPayload(r.files[0].bytes);
  assert.equal(
    after?.markups?.length, 1,
    "the batch destroyed the file's editable markups — they are still drawn on the page and can no longer be edited or removed",
  );
  assert.equal(after?.markups?.[0]?.id, "keep-me", "a different markup came back");
});

test("⚠⚠ the watermark is RECORDED, so it stays removable", { skip: SKIP }, async () => {
  /**
   * ⚠ Predicted to be caught by nothing else, and it was: a batch that draws the
   * mark and does not record it passes every check above. The row's own rule is
   * that a stamp is CONFIGURATION and not baked content — an unrecorded mark is
   * one the app cannot remove, which is the feature quietly inverted.
   */
  const r = await one({ kind: "watermark", config: cfg({ text: "SUPERSEDED" }) });
  const p = await readMarkupsPayload(r.files[0].bytes);
  assert.equal(p?.watermark?.text, "SUPERSEDED", "the mark was drawn but not recorded — it cannot be removed");
});

test("⚠⚠ a range matching NO page of this file leaves it unmarked — never every page", { skip: SKIP }, async () => {
  /**
   * ⚠⚠ `appliesToPage` treats `undefined` AND `[]` as EVERY page. A range typed
   * to NARROW the run, matching nothing in a short file, must not silently
   * WIDEN it to all of them. ⚠ Unchanged rather than an error, per `scopeNote`:
   * a mixed set where some sheets are shorter than the range is ordinary.
   */
  const r = await one({ kind: "watermark", config: cfg(), pages: "900-999" });
  assert.equal(r.results[0]?.error, undefined, "a short sheet in a mixed set must not fail the run");
  const runs = await runsOn(r.files[0].bytes);
  assert.ok(!runs.some((s) => s.includes("DRAFT")), "an unmatched range watermarked the whole file");
});

test("⚠ a scoped range marks only the pages it names", { skip: SKIP }, async () => {
  const r = await one({ kind: "watermark", config: cfg(), pages: "2" });
  const p0 = await runsOn(r.files[0].bytes, 0);
  const p1 = await runsOn(r.files[0].bytes, 1);
  assert.ok(!p0.some((s) => s.includes("DRAFT")), "page 1 was marked and should not have been");
  assert.ok(p1.some((s) => s.includes("DRAFT")), "page 2 was not marked");
});
