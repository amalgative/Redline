import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { isWinAnsiEncodable, winAnsiSafe } from "./winAnsi.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { DEFAULT_HEADER_FOOTER, type HeaderCtx } from "../headers/headers.ts";
import { DEFAULT_LEGEND_CONFIG } from "../measure/legendPlace.ts";
import { DEFAULT_SUMMARY_OPTIONS, buildSummary, renderSummaryPdf } from "./summaryReport.ts";
import { runBatch } from "../batch/batch.ts";
import type { Markup } from "../scene/markup.ts";
import type { Units } from "../settings/schema.ts";

/**
 * A StandardFont THROWS on a character WinAnsi cannot encode, and nothing in the
 * export path caught it — so one `→` in a header, a legend title, a markup
 * subject or a filename made the whole document unsavable.
 *
 * ⚠ The important half of this file is not the unit tests. It is the group at
 * the bottom that drives each REAL export entry point with hostile text and
 * asserts a file comes out: the sanitizer existing is worth nothing if a call
 * site forgot to use it, and there are five of them across three modules.
 */

/** pdf-lib's own encoder — the oracle, not my table. */
const font = await (async () => {
  const d = await PDFDocument.create();
  return await d.embedFont(StandardFonts.Helvetica);
})();

const encodableByFont = (cp: number): boolean => {
  try {
    font.widthOfTextAtSize(String.fromCodePoint(cp), 9);
    return true;
  } catch {
    return false;
  }
};

test("⚠⚠ the encodable set IS pdf-lib's, checked over the whole BMP", () => {
  // A hand-written table is a guess until something compares it with the thing
  // it claims to describe. 65 536 code points, 218 of them encodable.
  let checked = 0;
  let encodable = 0;
  for (let cp = 0; cp <= 0xffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue; // lone surrogates aren't characters
    checked++;
    const truth = encodableByFont(cp);
    if (truth) encodable++;
    assert.equal(
      isWinAnsiEncodable(cp),
      truth,
      `U+${cp.toString(16).padStart(4, "0")}: table says ${isWinAnsiEncodable(cp)}, pdf-lib says ${truth}`,
    );
  }
  assert.ok(checked > 63000, "the sweep really ran");
  assert.equal(encodable, 218, "CP1252 is 218 code points");
});

test("⚠ every sanitized string is one pdf-lib will actually take", () => {
  // The guarantee the call sites depend on, exercised against the encoder rather
  // than against the table a second time.
  const hostile = [
    "North → Site", "図面 A-101", "Łukasz", "ok 😀", "Café — 45° ½ €™",
    "line\r\nbreak", "tab\there", "\u0000\u001f\u007f\u009f", "", "☃︎",
  ];
  for (const s of hostile) {
    const safe = winAnsiSafe(s);
    assert.doesNotThrow(() => font.widthOfTextAtSize(safe, 9), `"${s}" -> "${safe}"`);
  }
});

test("⚠ WinAnsi's 218 characters SURVIVE — the old strip kept only ASCII's 95", () => {
  // "strip characters it can't encode" was implemented as `[^\x20-\x7E]`, which
  // threw away every accent WinAnsi handles. "Café" exported as "Caf".
  assert.equal(winAnsiSafe("Café"), "Café");
  assert.equal(winAnsiSafe("Größe · Ñuñoa · Ø"), "Größe · Ñuñoa · Ø");
  // The typography macOS substitutes as you type, all of it CP1252.
  assert.equal(winAnsiSafe("“quote” — it’s 45° … •"), "“quote” — it’s 45° … •");
});

test("an unencodable character becomes ? — visible, not silently blank", () => {
  // Dropping it turns a Japanese subject into "", and an empty header slot is
  // dropped entirely: a blank sheet with no reason given.
  assert.equal(winAnsiSafe("North → Site"), "North ? Site");
  assert.equal(winAnsiSafe("図面"), "??");
});

test("⚠ control characters and stray whitespace are DROPPED, not marked", () => {
  // `\r` is not encodable and imported `/Contents` is routinely CRLF — marking
  // it would put a ? at the end of every line of every Revu comment.
  assert.equal(winAnsiSafe("a\r\nb"), "ab");
  assert.equal(winAnsiSafe("a\tb"), "ab");
  assert.equal(winAnsiSafe("a\u0000b\u009fc"), "abc");
});

/* ── the call sites: every export entry point, driven with hostile text ──── */

const HOSTILE = "North → 図面";

const ctx = (page: number): HeaderCtx => ({
  page, pageCount: 1, sheet: "A-101", file: "set.pdf",
  date: "2026-07-29", time: "10:00", user: "Lee Ross", title: "Architect",
});

async function blankPdf(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function subjectRect(id: string, subject: string, content = ""): Markup {
  return {
    id, page: 0, layerId: null, type: "rectangle",
    x: 50, y: 50, width: 200, height: 150,
    strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "test", createdAt: 0, subject, content,
  } as Markup;
}

test("⚠ a header the user typed in Japanese does not make the document unsavable", async () => {
  const cfg = { ...DEFAULT_HEADER_FOOTER, footer: { left: "", center: HOSTILE, right: "" } };
  const out = await exportAnnotatedPdf(await blankPdf(), [], { markupOutput: "annotations", headerFooter: cfg, headerCtx: ctx });
  assert.ok(out.byteLength > 0);
});

test("⚠⚠ a legend row's SUBJECT is imported text — nobody typed it here", async () => {
  // The worst of the set: the string comes out of a third-party PDF, so the user
  // has no field to go and fix.
  const units = { system: "imperial" } as unknown as Units;
  const out = await exportAnnotatedPdf(
    await blankPdf(),
    [subjectRect("a", HOSTILE)],
    {
      markupOutput: "annotations",
      legend: { ...DEFAULT_LEGEND_CONFIG, enabled: true, title: HOSTILE },
      legendCtx: { units },
    },
  );
  assert.ok(out.byteLength > 0);
});

test("⚠ a markup's own text and label still export", async () => {
  const text = {
    id: "t", page: 0, layerId: null, type: "text",
    x: 20, y: 20, width: 300, height: 60, content: `${HOSTILE}\r\nCafé`,
    fontSize: 12, lineHeight: 1.2, textColor: "#000000", bold: false,
    strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1,
    fillColor: null, fillOpacity: 0, lineStyle: "solid",
    author: "test", createdAt: 0, subject: "Text",
  } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blankPdf(), [text], { markupOutput: "content" });
  assert.ok(out.byteLength > 0);
});

test("⚠⚠ the summary report is killed by the FILENAME alone", async () => {
  // No annotation involved: opening `図面.pdf` and pressing Markups Summary was
  // enough.
  const summary = buildSummary([subjectRect("a", HOSTILE)], DEFAULT_SUMMARY_OPTIONS, (p) => String(p + 1));
  const out = await renderSummaryPdf(summary, {
    documentName: "図面 → set.pdf", title: HOSTILE, generated: "2026-07-29",
  });
  assert.ok(out.byteLength > 0);
});

test("⚠ …and by a COMMENT, which reaches the font through wrap(), not the draw", async () => {
  // Two separate call sites in one module: `text()` draws and `wrap()` measures.
  // Sanitizing only the draw left a mutant alive here — the test above passed
  // with `wrap()` unguarded, because a markup with no comment never reaches it.
  const summary = buildSummary(
    [subjectRect("a", "Wall", `see detail ${HOSTILE} on sheet A-101`)],
    DEFAULT_SUMMARY_OPTIONS,
    (p) => String(p + 1),
  );
  const out = await renderSummaryPdf(summary, {
    documentName: "set.pdf", title: "Markups", generated: "2026-07-29",
  });
  assert.ok(out.byteLength > 0);
});

test("⚠ Batch ▸ Headers has its own draw, and its own copy of the trap", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const bytes = await doc.save();
  const res = await runBatch([{ name: "in.pdf", bytes }], {
    kind: "headers",
    config: { ...DEFAULT_HEADER_FOOTER, header: { left: HOSTILE, center: "", right: "" } },
  });
  assert.equal(res.results[0].error, undefined, `batch reported: ${res.results[0].error}`);
  assert.ok(res.files[0]?.bytes.byteLength);
});
