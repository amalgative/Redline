import { test } from "node:test";
import assert from "node:assert/strict";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  DEFAULT_SUMMARY_OPTIONS, buildSummary, renderSummaryPdf,
  type SummaryOptions,
} from "./summaryReport.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * The Markups Summary report (§402, §1911).
 *
 * ⚠ Distinct from `markupsExport.ts`, which emits CSV/Markdown/XML for a
 * spreadsheet. A summary is a DOCUMENT you send someone, so the tests are about
 * grouping, numbering and pagination — the things that make it readable.
 */

const base = {
  layerId: null, strokeColor: "#f00", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const,
};
let seq = 0;
const mk = (over: Partial<Markup> & { comments?: string } = {}): Markup =>
  ({
    ...base, id: `m${seq++}`, type: "rectangle", page: 0,
    author: "Lee", createdAt: 1_700_000_000_000, subject: "Note",
    x: 0, y: 0, width: 10, height: 10, ...over,
  }) as Markup;

const opts = (over: Partial<SummaryOptions> = {}): SummaryOptions => ({ ...DEFAULT_SUMMARY_OPTIONS, ...over });
const label = (p: number) => `A-${101 + p}`;

test("markups group by page, in page order", () => {
  seq = 0;
  const s = buildSummary([mk({ page: 2 }), mk({ page: 0 }), mk({ page: 2 })], opts(), label);
  assert.deepEqual(s.groups.map((g) => g.label), ["Page A-101", "Page A-103"]);
  assert.deepEqual(s.groups.map((g) => g.rows.length), [1, 2]);
});

test("grouping by subject and by author both work", () => {
  seq = 0;
  const ms = [mk({ subject: "Door" }), mk({ subject: "Window" }), mk({ subject: "Door" })];
  assert.deepEqual(buildSummary(ms, opts({ groupBy: "subject" }), label).groups.map((g) => g.label), ["Door", "Window"]);
  const byAuthor = buildSummary([mk({ author: "A" }), mk({ author: "B" })], opts({ groupBy: "author" }), label);
  assert.deepEqual(byAuthor.groups.map((g) => g.label), ["A", "B"]);
});

test("groupBy 'none' puts everything in one unlabelled group", () => {
  seq = 0;
  const s = buildSummary([mk(), mk({ page: 3 })], opts({ groupBy: "none" }), label);
  assert.equal(s.groups.length, 1);
  assert.equal(s.groups[0].label, "");
  assert.equal(s.groups[0].rows.length, 2);
});

test("⚠ item numbers run across the WHOLE report, not per group", () => {
  // "Item 14" is what someone says on a phone call. Restarting the count in
  // every group would make three different item 14s.
  seq = 0;
  const s = buildSummary([mk({ page: 0 }), mk({ page: 1 }), mk({ page: 1 })], opts(), label);
  assert.deepEqual(s.groups.flatMap((g) => g.rows.map((r) => r.index)), [1, 2, 3]);
});

test("onlyWithComments keeps just the ones somebody wrote on", () => {
  seq = 0;
  const ms = [mk({ comments: "Check this" } as Partial<Markup>), mk(), mk({ comments: "  " } as Partial<Markup>)];
  assert.equal(buildSummary(ms, opts(), label).total, 3);
  assert.equal(buildSummary(ms, opts({ onlyWithComments: true }), label).total, 1);
});

test("a note's body counts as its comment", () => {
  seq = 0;
  const ms = [mk({ type: "note", content: "Site query" } as Partial<Markup>)];
  const s = buildSummary(ms, opts({ onlyWithComments: true }), label);
  assert.equal(s.total, 1);
  assert.equal(s.groups[0].rows[0].comment, "Site query");
});

test("subject totals are counted and ordered by frequency", () => {
  seq = 0;
  const ms = [mk({ subject: "Door" }), mk({ subject: "Window" }), mk({ subject: "Door" }), mk({ subject: "Door" })];
  const s = buildSummary(ms, opts(), label);
  assert.deepEqual(s.bySubject, [{ subject: "Door", count: 3 }, { subject: "Window", count: 1 }]);
});

test("a measurement label is carried when the caller resolves one", () => {
  seq = 0;
  const m = mk({ type: "area", subject: "Slab" } as Partial<Markup>);
  const s = buildSummary([m], opts(), label, () => "125.4 sf");
  assert.equal(s.groups[0].rows[0].measurement, "125.4 sf");
});

test("an empty document still produces a valid, empty summary", () => {
  const s = buildSummary([], opts(), label);
  assert.deepEqual(s, { groups: [], total: 0, bySubject: [] });
});

/* ── the published PDF ───────────────────────────────────────────────────── */

async function textOf(bytes: Uint8Array): Promise<{ pages: number; text: string }> {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    text += tc.items.map((it) => ("str" in it ? it.str : "")).join(" ") + "\n";
  }
  const pages = doc.numPages;
  await doc.loadingTask.destroy();
  return { pages, text };
}

const meta = { documentName: "Bid Set.pdf", title: "Review Summary", generated: "2026-07-26" };

test("the report carries its title, source and count", async () => {
  seq = 0;
  const s = buildSummary([mk({ comments: "Check the header" } as Partial<Markup>)], opts(), label);
  const { text } = await textOf(await renderSummaryPdf(s, meta));
  assert.match(text, /Review Summary/);
  assert.match(text, /Bid Set\.pdf/);
  assert.match(text, /1 markup/);
  assert.match(text, /Check the header/);
});

test("group headings and totals appear", async () => {
  seq = 0;
  const ms = [mk({ subject: "Door", page: 0 }), mk({ subject: "Door", page: 1 })];
  const { text } = await textOf(await renderSummaryPdf(buildSummary(ms, opts(), label), meta));
  assert.match(text, /Totals by subject/);
  assert.match(text, /Door: 2/);
  assert.match(text, /Page A-101/);
  assert.match(text, /Page A-102/);
});

test("⚠ it paginates by MEASURED height, so long comments don't run off the page", async () => {
  // A fixed rows-per-page would either waste half of every page or run text off
  // the bottom — and the second failure is silent.
  seq = 0;
  const long = "This is a long review comment that wraps across several lines. ".repeat(6);
  const ms = Array.from({ length: 25 }, (_, i) => mk({ page: i % 3, comments: long } as Partial<Markup>));
  const { pages, text } = await textOf(await renderSummaryPdf(buildSummary(ms, opts(), label), meta));
  assert.ok(pages > 1, `expected several pages, got ${pages}`);
  // The last item must actually be present, not lost off a page bottom.
  assert.match(text, /25\./);
});

test("an empty summary still renders a readable page", async () => {
  const { pages, text } = await textOf(await renderSummaryPdf(buildSummary([], opts(), label), meta));
  assert.equal(pages, 1);
  assert.match(text, /0 markups/);
});

test("attached markup site photos embed into the PDF summary unless disabled", async () => {
  seq = 0;
  // Valid 1x1 red PNG pixel
  const png1x1 =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
  const m = mk({
    subject: "Beam Splice",
    photos: [{ id: "ph1", src: png1x1, caption: "Bolt torque", takenAt: 1000, width: 1, height: 1 }],
  } as Partial<Markup>);
  const s = buildSummary([m], opts(), label);

  const withPhotos = await textOf(await renderSummaryPdf(s, meta, { includePhotos: true }));
  assert.match(withPhotos.text, /Attached Site Photos/);
  assert.match(withPhotos.text, /Bolt torque/);

  const withoutPhotos = await textOf(await renderSummaryPdf(s, meta, { includePhotos: false }));
  assert.doesNotMatch(withoutPhotos.text, /Attached Site Photos/);
});

test("groups and renders markups by costCode", async () => {
  seq = 0;
  const ms = [
    mk({ subject: "Drywall", costCode: "09-2900" } as Partial<Markup>),
    mk({ subject: "Framing", costCode: "09-2216" } as Partial<Markup>),
    mk({ subject: "Unassigned" }),
  ];
  const s = buildSummary(
    ms,
    { ...opts(), groupBy: "costCode", columns: ["index", "subject", "costCode"] },
    label,
  );
  assert.deepEqual(s.groups.map((g) => g.label), ["09-2900", "09-2216", "(no cost code)"]);
  assert.equal(s.groups[0]?.rows[0]?.costCode, "09-2900");
  const { text } = await textOf(
    await renderSummaryPdf(s, meta, { columns: ["index", "subject", "costCode"], includePhotos: false }),
  );
  assert.match(text, /09-2900/);
  assert.match(text, /Cost Code: 09-2900/);
});
