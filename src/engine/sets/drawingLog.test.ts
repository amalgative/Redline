import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DRAWING_LOG_COLUMNS,
  drawingLogRows,
  drawingLogToCsv,
  drawingLogToMarkdown,
  serializeDrawingLog,
  tagColumns,
} from "./drawingLog.ts";
import { DEFAULT_SET_OPTIONS, sortSetEntries, type PdfSet, type SetEntry } from "./sets.ts";

const entry = (over: Partial<SetEntry> = {}): SetEntry => ({
  docId: null,
  path: `/set/${over.fileName ?? "A-101.pdf"}`,
  fileName: "A-101.pdf",
  pageIndex: 0,
  pageLabel: "A-101",
  ...over,
});

const makeSet = (entries: SetEntry[], options: Partial<typeof DEFAULT_SET_OPTIONS> = {}): PdfSet => ({
  id: "s1",
  name: "Bid Set",
  entries,
  options: { ...DEFAULT_SET_OPTIONS, ...options },
  path: null,
});

/** Parse a CSV line, honouring RFC 4180 quoting — so the tests read the file
 *  the way a spreadsheet would rather than the way the writer wrote it. */
function csvCells(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

// ── rows ────────────────────────────────────────────────────────────────────

test("⚠⚠ one row per sheet, in the order the panel SHOWS — not the order they were added", () => {
  /**
   * ⚠⚠ **This test asserted `["A-102", "A-101"]` and PASSED, which is how the
   * defect survived: it agreed with the bug under a title claiming the
   * opposite.** `set.entries` is STORAGE; the Set's order is `sortSetEntries`,
   * which is what the panel lists and what `collateSet` prints. Driven: a Set
   * with A-102 added before A-101 listed `A-101 · 1` first in the panel, wrote
   * A-101's four pages first through Combine, and put A-102's rows first in the
   * CSV. A register that reconciles against neither view of its own Set is
   * worse than no register.
   */
  const set = makeSet([
    entry({ fileName: "A-102.pdf", pageLabel: "A-102", sheetName: "Level 2" }),
    entry({ fileName: "A-101.pdf", pageLabel: "A-101", sheetName: "Level 1" }),
  ]);
  const rows = drawingLogRows(set);
  assert.deepEqual(rows.map((r) => r.sheetNumber), ["A-101", "A-102"], "default sort is by file name, ascending");
  // ⚠ Numbered down the log as printed, so row 1 is the first sheet a reader sees.
  assert.deepEqual(rows.map((r) => r.index), [1, 2]);
});

test("⚠ Manual (as arranged) keeps the order they were added — the mode where the two agree", () => {
  /**
   * The reason the defect was invisible: in `manual` the sorted order IS the
   * storage order, and `manual` is what a hand-arranged set uses. Both modes are
   * pinned so a future "simplification" back to `set.entries` fails on one.
   */
  const set = makeSet(
    [
      entry({ fileName: "A-102.pdf", pageLabel: "A-102", sheetName: "Level 2" }),
      entry({ fileName: "A-101.pdf", pageLabel: "A-101", sheetName: "Level 1" }),
    ],
    { sortBy: "manual" },
  );
  assert.deepEqual(drawingLogRows(set).map((r) => r.sheetNumber), ["A-102", "A-101"]);
});

test("⚠ the log and Combine agree about one Set — they are the same Publish menu", () => {
  /**
   * `collateSet` sorts and says so in its own comment ("a printed stack that
   * disagreed with the panel would be right about nothing anybody could
   * check"); the log did not. Pinned against the SAME function rather than
   * against a copy of its expected output, so the two cannot drift apart again.
   */
  const entries = [
    entry({ fileName: "A-102.pdf", pageLabel: "A-102", pageIndex: 0 }),
    entry({ fileName: "A-101.pdf", pageLabel: "A-101", pageIndex: 2 }),
    entry({ fileName: "A-101.pdf", pageLabel: "A-101", pageIndex: 0 }),
  ];
  const set = makeSet(entries);
  assert.deepEqual(
    drawingLogRows(set).map((r) => `${r.fileName}#${r.page}`),
    sortSetEntries(set.entries, set.options).map((e) => `${e.fileName}#${e.pageIndex + 1}`),
    "the log's rows are the Set's own order, the one collateSet prints",
  );
});

test("page is 1-based, because a log has to point at something a human can open", () => {
  const rows = drawingLogRows(makeSet([entry({ pageIndex: 0 }), entry({ pageIndex: 4 })]));
  assert.deepEqual(rows.map((r) => r.page), ["1", "5"]);
});

test("with revisions OFF the status column is BLANK, not 'Current'", () => {
  // Claiming every sheet is the current revision is a statement the Set has not
  // made — the log must not invent it.
  const rows = drawingLogRows(makeSet([entry()]));
  assert.equal(rows[0].revisionStatus, "");
  assert.equal(rows[0].revision, "");
});

test("superseded sheets are KEPT and marked — the question a log exists to answer", () => {
  const set = makeSet(
    [
      entry({ fileName: "A-101_Rev A.pdf" }),
      entry({ fileName: "A-101_Rev B.pdf" }),
      entry({ fileName: "A-101_Rev C.pdf" }),
    ],
    { revisions: { ...DEFAULT_SET_OPTIONS.revisions, filter: "auto" } },
  );
  const rows = drawingLogRows(set);
  assert.equal(rows.length, 3, "the panel hides these; the log must not");
  assert.deepEqual(rows.map((r) => r.revision), ["A", "B", "C"]);
  assert.deepEqual(rows.map((r) => r.revisionStatus), ["Superseded", "Superseded", "Current"]);
});

test("includeSuperseded:false drops them AND renumbers contiguously", () => {
  const set = makeSet(
    [
      entry({ fileName: "A-101_Rev A.pdf" }),
      entry({ fileName: "A-101_Rev B.pdf" }),
      entry({ fileName: "A-102_Rev A.pdf" }),
    ],
    { revisions: { ...DEFAULT_SET_OPTIONS.revisions, filter: "auto" } },
  );
  const rows = drawingLogRows(set, { includeSuperseded: false });
  assert.deepEqual(rows.map((r) => r.fileName), ["A-101_Rev B.pdf", "A-102_Rev A.pdf"]);
  // A gap at row 2 reads as a lost sheet, so numbering follows the log.
  assert.deepEqual(rows.map((r) => r.index), [1, 2]);
});

test("category comes from the Set's own categorisation", () => {
  const set = makeSet(
    [entry({ fileName: "A-101.pdf", pageLabel: "A-101" }), entry({ fileName: "S-201.pdf", pageLabel: "S-201" })],
    {
      categories: {
        ...DEFAULT_SET_OPTIONS.categories,
        mode: "auto",
        by: "drawingNumber",
        categories: [
          { id: "a", name: "Architectural", filters: ["A"] },
          { id: "s", name: "Structural", filters: ["S"] },
        ],
      },
    },
  );
  assert.deepEqual(drawingLogRows(set).map((r) => r.category), ["Architectural", "Structural"]);
});

test("categories off leaves the column empty rather than inventing one", () => {
  assert.equal(drawingLogRows(makeSet([entry()]))[0].category, "");
});

// ── tag columns ─────────────────────────────────────────────────────────────

test("each Set tag becomes a column, in the Set's tag order", () => {
  const set = makeSet([entry({ pageLabel: "A-101" })], {
    tags: {
      ...DEFAULT_SET_OPTIONS.tags,
      tags: [
        { id: "t1", name: "Sheet No", type: "text", standard: "sheetNumber" },
        { id: "t2", name: "Discipline", type: "text", standard: "discipline" },
      ],
    },
  });
  assert.deepEqual(tagColumns(set, { includeSuperseded: true, includeTags: true }), [
    "Sheet No",
    "Discipline",
  ]);
  const row = drawingLogRows(set)[0];
  assert.equal(row.tags["Sheet No"], "A-101");
});

test("two tags sharing a NAME collapse to one column — duplicate headers are worse than one", () => {
  const set = makeSet([entry()], {
    tags: {
      ...DEFAULT_SET_OPTIONS.tags,
      tags: [
        { id: "t1", name: "Ref", type: "text", standard: "sheetNumber" },
        { id: "t2", name: "Ref", type: "text", standard: "fileName" },
      ],
    },
  });
  assert.deepEqual(tagColumns(set, { includeSuperseded: true, includeTags: true }), ["Ref"]);
});

test("includeTags:false emits no tag columns at all", () => {
  const set = makeSet([entry()], {
    tags: {
      ...DEFAULT_SET_OPTIONS.tags,
      tags: [{ id: "t1", name: "Sheet No", type: "text", standard: "sheetNumber" }],
    },
  });
  const csv = drawingLogToCsv(set, { includeTags: false });
  assert.deepEqual(csvCells(csv.split("\n")[0]), [...DRAWING_LOG_COLUMNS]);
});

// ── writers ─────────────────────────────────────────────────────────────────

test("CSV header is the fixed columns then the tag columns", () => {
  const csv = drawingLogToCsv(makeSet([entry()]));
  assert.deepEqual(csvCells(csv.split("\n")[0]), [...DRAWING_LOG_COLUMNS]);
});

test("a comma in a sheet name does not shift every later column", () => {
  // "Plans, Level 2" is an ordinary sheet name. Unquoted it would push File and
  // Page one cell right and the log would misreport them, silently.
  const set = makeSet([entry({ sheetName: "Plans, Level 2", fileName: "A-101.pdf" })]);
  const lines = drawingLogToCsv(set).split("\n");
  const cells = csvCells(lines[1]);
  assert.equal(cells.length, DRAWING_LOG_COLUMNS.length);
  assert.equal(cells[2], "Plans, Level 2");
  assert.equal(cells[6], "A-101.pdf", "File must still be in the File column");
  assert.equal(cells[7], "1");
});

test("a quote in a sheet name is doubled, not dropped", () => {
  const set = makeSet([entry({ sheetName: 'Detail 3" = 1\'' })]);
  const cells = csvCells(drawingLogToCsv(set).split("\n")[1]);
  assert.equal(cells[2], 'Detail 3" = 1\'');
});

test("CSV has exactly one line per sheet plus the header", () => {
  const set = makeSet([entry({ fileName: "a.pdf" }), entry({ fileName: "b.pdf" })]);
  assert.equal(drawingLogToCsv(set).split("\n").length, 3);
});

test("Markdown names the Set and escapes a pipe in a value", () => {
  const set = makeSet([entry({ sheetName: "Plan | Roof" })]);
  const md = drawingLogToMarkdown(set);
  assert.ok(md.startsWith("# Bid Set — Drawing Log"), md.slice(0, 40));
  const lines = md.split("\n");
  const row = lines[lines.length - 1];
  assert.ok(row.includes("Plan \\| Roof"), row);
  // Header, separator and one data row.
  assert.equal(md.split("\n").filter((l) => l.startsWith("|")).length, 3);
});

test("serializeDrawingLog dispatches on format", () => {
  const set = makeSet([entry()]);
  assert.equal(serializeDrawingLog(set, "csv"), drawingLogToCsv(set));
  assert.equal(serializeDrawingLog(set, "markdown"), drawingLogToMarkdown(set));
});

test("an empty Set still produces a header, not an empty file", () => {
  const csv = drawingLogToCsv(makeSet([]));
  assert.deepEqual(csvCells(csv.split("\n")[0]), [...DRAWING_LOG_COLUMNS]);
  assert.equal(csv.split("\n").length, 1);
});

test("⚠⚠ the standard Sheet Number tag does NOT add a second 'Sheet Number' column", () => {
  // §1299: ticking Auto Discipline ADDS the Sheet Number tag automatically, so
  // this is the ordinary way to reach tags — not an edge case. Driven, and read
  // back off disk: the CSV came out with two columns headed "Sheet Number".
  const set = makeSet([entry({ pageLabel: "A-101" })], {
    tags: {
      ...DEFAULT_SET_OPTIONS.tags,
      autoDiscipline: true,
      tags: [
        { id: "t1", name: "Sheet Number", type: "text", standard: "sheetNumber" },
        { id: "t2", name: "Discipline", type: "text", standard: "discipline" },
      ],
    },
  });
  const header = csvCells(drawingLogToCsv(set).split("\n")[0]);
  assert.deepEqual(header, [...DRAWING_LOG_COLUMNS, "Discipline"]);
  assert.equal(new Set(header).size, header.length, "every header is unique");
  // The value is not lost — the fixed column carries it, from the same field.
  const row = csvCells(drawingLogToCsv(set).split("\n")[1]);
  assert.equal(row[header.indexOf("Sheet Number")], "A-101");
  assert.equal(row[header.indexOf("Discipline")], "A");
});

test("⚠ a CUSTOM tag that collides with a fixed column is RENAMED, never dropped", () => {
  // Its value is the user's and is written down nowhere else, so losing the
  // column would lose data — the opposite trade from the standard tags.
  const set = makeSet([entry({ pageLabel: "A-101" })], {
    tags: {
      ...DEFAULT_SET_OPTIONS.tags,
      tags: [{ id: "t1", name: "Status", type: "text" }],
      values: { "/set/A-101.pdf#0": { t1: "For Construction" } },
    },
  });
  const header = csvCells(drawingLogToCsv(set).split("\n")[0]);
  assert.deepEqual(header, [...DRAWING_LOG_COLUMNS, "Status (tag)"]);
  assert.equal(new Set(header).size, header.length, "every header is unique");
  assert.equal(
    csvCells(drawingLogToCsv(set).split("\n")[1])[header.indexOf("Status (tag)")],
    "For Construction",
    "the renamed column still finds its tag",
  );
});
