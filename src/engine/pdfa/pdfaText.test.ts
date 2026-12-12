import test from "node:test";
import assert from "node:assert/strict";
import { describeFontProblem, describeReport, pageList } from "./pdfaText.ts";

test("page lists read as a person would write them", () => {
  assert.equal(pageList([3]), "page 3");
  assert.equal(pageList([1, 2, 3, 4]), "pages 1–4");
  assert.equal(pageList([9, 1, 3, 7, 8]), "pages 1, 3 and 7–9");
  assert.equal(pageList([2, 2]), "page 2");
});

test("⚠ each font problem names the font, its pages, and what the user can do", () => {
  const use = { name: "Arial-BoldMT", pages: [2, 3] };
  assert.equal(describeFontProblem({ kind: "no-lookalike", use }), "Arial-BoldMT (pages 2–3) is not installed on this computer, and no similar font is installed to use instead.");
  assert.match(describeFontProblem({ kind: "restricted", use, family: "Gotham" }), /license of the installed Gotham does not allow/);
  assert.match(describeFontProblem({ kind: "declined", use }), /chose not to use a similar font/);
});

test("⚠⚠ the report says what was DONE — a lookalike names who chose it — and never says 'conforms'", () => {
  const lines = describeReport({
    standard: "PDF/A-3b",
    outputIntent: "added",
    fonts: [
      { kind: "embedded", name: "Helvetica", from: "lookalike", family: "Liberation Sans", bytes: 139512 },
      { kind: "embedded", name: "Helvetica", from: "lookalike", family: "Liberation Sans", bytes: 0 },
      { kind: "embedded", name: "ArialMT", from: "installed", bytes: 2 * 1024 * 1024 },
      { kind: "already", name: "LiberationSans-9742" },
    ],
    attachments: [{ name: "amalgative-markups.json", relationship: "Data" }],
  });
  assert.deepEqual(lines, [
    "Helvetica was not installed — embedded Liberation Sans in its place, as you chose (136 KB).",
    "ArialMT embedded from this computer (2.0 MB).",
    "1 font was already embedded.",
    "Colours are defined as sRGB.",
    "Your markups are kept inside the file, so the copy reopens with them editable.",
  ]);
  assert.ok(!lines.some((l) => /conform/i.test(l)));
});
