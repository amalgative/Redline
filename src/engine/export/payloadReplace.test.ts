import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFHexString, PDFString } from "pdf-lib";
import { exportAnnotatedPdf, readMarkupsPayload, MARKUPS_ATTACHMENT } from "./exportPdf";
import type { Markup } from "../scene/markup";
import { fixtureAbsent, SAMPLE } from "../testing/fixtures";

/**
 * **Exporting REPLACES the editable-markup payload; it must never append.**
 *
 * ⚠⚠ It appended, on every export, for as long as the feature has existed.
 * Re-exporting a file this app had produced left **two `/EmbeddedFiles` entries
 * with the identical key**, three after the next save, one more each time.
 * Measured 2026-09-07: 1 re-export → 2 raw entries, 2 → 3.
 *
 * ⚠⚠⚠ **TWO ENTRIES WITH THE SAME KEY IN A NAME TREE IS MALFORMED**, so which
 * one a reader returns is undefined by the spec. Ours returned the OLDEST — so
 * a re-export carrying a NEW watermark wrote it into an entry nobody reads: the
 * mark drawn into the page and not recorded, i.e. a watermark the app can no
 * longer remove. That contradicts the rule the feature is built on, that a stamp
 * is CONFIGURATION and not baked content.
 *
 * ## ⚠⚠ Why this counts RAW ENTRIES and not `readAttachments`
 *
 * **`readAttachments` DEDUPES by name.** It reported ONE attachment while the
 * file carried two, and reported the count as unchanged across runs while the
 * raw tree grew — it is the instrument that hid this defect from two sessions
 * looking straight at it. A guard built on it passes over the bug it exists for.
 * Everything below walks `/Names /EmbeddedFiles` and counts keys.
 *
 * ⚠ And `/AF` is checked as well, because that is where the accumulation MOVED
 * when only the name tree was cleaned: a filespec an associated-files array
 * still names stays REACHABLE, so the orphan sweep correctly refuses to collect
 * it. Measured as `/AF entries=2` after one re-save while the tree held one.
 */

const SKIP = fixtureAbsent(SAMPLE);
const buf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

const MARK = {
  id: "keep-me", page: 0, layerId: null, type: "rectangle",
  x: 60, y: 60, width: 100, height: 60,
  strokeColor: "#c00000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid",
  author: "someone", createdAt: 0, subject: "their work",
} as unknown as Markup;

/** RAW `/Names /EmbeddedFiles` keys — no dedupe, no reader. */
async function rawEntries(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(buf(bytes), { updateMetadata: false, throwOnInvalidObject: false });
  const names = doc.context.lookup(doc.catalog.get(PDFName.of("Names")));
  if (!(names instanceof PDFDict)) return [];
  const ef = doc.context.lookup(names.get(PDFName.of("EmbeddedFiles")));
  if (!(ef instanceof PDFDict)) return [];
  const arr = doc.context.lookup(ef.get(PDFName.of("Names")));
  if (!(arr instanceof PDFArray)) return [];
  const out: string[] = [];
  for (let i = 0; i + 1 < arr.size(); i += 2) {
    const k = arr.get(i);
    out.push(k instanceof PDFHexString || k instanceof PDFString ? k.decodeText() : String(k));
  }
  return out;
}

/** How many entries the catalog's `/AF` array holds. */
async function afCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(buf(bytes), { updateMetadata: false, throwOnInvalidObject: false });
  const raw = doc.catalog.get(PDFName.of("AF"));
  const af = raw ? doc.context.lookup(raw) : null;
  return af instanceof PDFArray ? af.size() : 0;
}

const source = () => {
  const b = readFileSync(SAMPLE);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

test("⚠⚠ five exports leave exactly ONE payload entry, not five", { skip: SKIP }, async () => {
  let cur = await exportAnnotatedPdf(source(), [MARK], {});
  for (let i = 1; i <= 5; i++) {
    const keys = await rawEntries(cur);
    const ours = keys.filter((k) => k === MARKUPS_ATTACHMENT);
    assert.equal(
      ours.length, 1,
      `after ${i} export(s) the file carries ${ours.length} "${MARKUPS_ATTACHMENT}" entries — appending, not replacing`,
    );
    assert.equal(await afCount(cur), 1, `after ${i} export(s) /AF holds ${await afCount(cur)} entries`);
    cur = await exportAnnotatedPdf(buf(cur), [MARK], {});
  }
});

test("⚠⚠ the payload read back is the NEWEST write, not a stale one", { skip: SKIP }, async () => {
  const withMark = await exportAnnotatedPdf(source(), [MARK], {});
  assert.equal((await readMarkupsPayload(withMark))?.markups?.length, 1, "the control: the first export recorded the markup");

  /**
   * ⚠ The case that made this a data-loss bug rather than a tidiness one: a
   * re-export carrying a NEW watermark. Before the fix the reader returned the
   * OLD entry — `watermark: null` — so the mark was drawn and not recorded.
   */
  const wm = { text: "DRAFT", rotation: 45, fontSize: 48, color: "#ff0000", opacity: 0.2 };
  const again = await exportAnnotatedPdf(buf(withMark), [MARK], { watermark: wm as never });
  const back = await readMarkupsPayload(again);
  assert.equal(back?.watermark?.text, "DRAFT", "the reader returned a payload without the watermark just written");
  assert.equal(back?.markups?.length, 1, "and the markups written alongside it must still be there");
});

test("⚠ a document with no prior payload still gets exactly one", { skip: SKIP }, async () => {
  // The control for the branch that finds nothing to detach.
  const once = await exportAnnotatedPdf(source(), [], {});
  assert.deepEqual((await rawEntries(once)).filter((k) => k === MARKUPS_ATTACHMENT), [MARKUPS_ATTACHMENT]);
});
