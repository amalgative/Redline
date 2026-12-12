import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CATEGORY_OPTIONS, UNCATEGORIZED, categoryFor, duplicateFilter,
  entryKey, formatFilters, groupByCategory, parseFilters,
  type CategoryOptions, type SetCategory,
} from "./categories.ts";
import type { SetEntry } from "./sets.ts";

/**
 * Sets Categories (§1257-1279).
 *
 * The feature is §1267 — match "the first letter or letters" of a name against
 * a Category's filters — plus two rules that are easy to get wrong and are both
 * in the spec: strongest match wins (§1273), and identical filters are refused
 * (§1275).
 */

const sheet = (fileName: string, pageLabel = ""): SetEntry => ({
  docId: null, path: `/set/${fileName}`, fileName, pageIndex: 0, pageLabel, sheetName: undefined,
});

const opts = (over: Partial<CategoryOptions> = {}): CategoryOptions => ({
  ...DEFAULT_CATEGORY_OPTIONS, mode: "auto", ...over,
});

const nameOf = (e: SetEntry, o: CategoryOptions) => categoryFor(e, o)?.name ?? UNCATEGORIZED;

test("a sheet joins the Category whose filter it starts with", () => {
  const o = opts();
  assert.equal(nameOf(sheet("A-101.pdf"), o), "Architectural");
  assert.equal(nameOf(sheet("S-201.pdf"), o), "Structural");
  assert.equal(nameOf(sheet("E-401.pdf"), o), "Electrical");
});

test("⚠ §1273 — the STRONGEST match wins, not the first in the list", () => {
  // `AV-101` matches both `A` (Architectural) and `AV`. Taking list order would
  // file every AV sheet under Architectural — and look right on a set with no AV.
  const cats: SetCategory[] = [
    { id: "a", name: "Architectural", filters: ["A"] },
    { id: "av", name: "Audio Visual", filters: ["AV"] },
  ];
  const o = opts({ categories: cats });
  assert.equal(nameOf(sheet("AV-101.pdf"), o), "Audio Visual");
  assert.equal(nameOf(sheet("A-101.pdf"), o), "Architectural");
});

test("the longer filter wins even when it is declared first", () => {
  const cats: SetCategory[] = [
    { id: "fp", name: "Fire Protection", filters: ["FP"] },
    { id: "f", name: "Food Service", filters: ["F"] },
  ];
  const o = opts({ categories: cats });
  assert.equal(nameOf(sheet("FP-101.pdf"), o), "Fire Protection");
  assert.equal(nameOf(sheet("FS-101.pdf"), o), "Food Service");
});

test("matching is case-insensitive, because consultants are not consistent", () => {
  const o = opts();
  assert.equal(nameOf(sheet("a-101.pdf"), o), "Architectural");
  assert.equal(nameOf(sheet("A-101.PDF"), o), "Architectural");
});

test("a filter is LITERAL — §1272 — not a pattern", () => {
  const o = opts({ categories: [{ id: "x", name: "Detail", filters: ["A-1"] }] });
  assert.equal(nameOf(sheet("A-101.pdf"), o), "Detail");
  // A regex-minded reader might expect `.` to match anything; it must not.
  assert.equal(nameOf(sheet("AX101.pdf"), o), UNCATEGORIZED);
});

test("a sheet matching nothing is Uncategorized, not forced into a bucket", () => {
  assert.equal(nameOf(sheet("ZZ-999.pdf"), opts()), UNCATEGORIZED);
});

test("the extension is ignored when categorising by file name", () => {
  assert.equal(nameOf(sheet("M-101.pdf"), opts()), "Mechanical");
});

/* ── modes ───────────────────────────────────────────────────────────────── */

test("Off categorises nothing at all (§1260)", () => {
  assert.equal(categoryFor(sheet("A-101.pdf"), opts({ mode: "off" })), null);
});

test("Manual does not auto-assign, but honours an assignment (§1262)", () => {
  const e = sheet("A-101.pdf");
  const bare = opts({ mode: "manual" });
  assert.equal(categoryFor(e, bare), null, "nothing is assigned automatically");
  const assigned = opts({ mode: "manual", assigned: { [entryKey(e)]: "s" } });
  assert.equal(nameOf(e, assigned), "Structural");
});

test("⚠ a manual assignment beats auto-matching", () => {
  // §1262 has the user assigning categories after the fact, which is meaningless
  // if the next auto pass overrides it.
  const e = sheet("A-101.pdf");
  const o = opts({ mode: "auto", assigned: { [entryKey(e)]: "s" } });
  assert.equal(nameOf(e, o), "Structural");
});

test("⚠ §1265 — categorising by Drawing Number with no sheet number gives Uncategorized", () => {
  // Stated in the spec. Falling back to the file name would look like it worked.
  const o = opts({ by: "drawingNumber" });
  assert.equal(nameOf(sheet("A-101.pdf", ""), o), UNCATEGORIZED);
  assert.equal(nameOf(sheet("random.pdf", "S-201"), o), "Structural");
});

/* ── grouping ────────────────────────────────────────────────────────────── */

test("groups follow the Categories' own order, with Uncategorized last", () => {
  const set = ["E-401.pdf", "A-101.pdf", "ZZ-9.pdf", "S-201.pdf", "A-102.pdf"].map((n) => sheet(n));
  const groups = groupByCategory(set, opts());
  assert.deepEqual(groups.map((g) => g.label), ["Architectural", "Structural", "Electrical", UNCATEGORIZED]);
  assert.deepEqual(groups[0].entries.map((e) => e.fileName), ["A-101.pdf", "A-102.pdf"]);
});

test("an empty Category is not shown", () => {
  // A set with no landscape sheets should not carry an empty Landscape heading.
  const groups = groupByCategory([sheet("A-101.pdf")], opts());
  assert.deepEqual(groups.map((g) => g.label), ["Architectural"]);
});

test("with Off, everything stays in one ungrouped list", () => {
  const set = ["A-101.pdf", "S-201.pdf"].map((n) => sheet(n));
  const groups = groupByCategory(set, opts({ mode: "off" }));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].entries.length, 2);
});

/* ── validation + the editable form ──────────────────────────────────────── */

test("⚠ §1275 — identical filters across DIFFERENT categories are refused", () => {
  // Two categories claiming `A` is exactly the ambiguity the rule exists to
  // stop, and a per-category check would miss it.
  const cats: SetCategory[] = [
    { id: "a", name: "Architectural", filters: ["A"] },
    { id: "b", name: "Alternates", filters: ["A"] },
  ];
  assert.equal(duplicateFilter(cats), "A");
  assert.equal(duplicateFilter(DEFAULT_CATEGORY_OPTIONS.categories), null);
});

test("the same filter twice within ONE category is not a conflict", () => {
  assert.equal(duplicateFilter([{ id: "a", name: "A", filters: ["A", "A"] }]), null);
});

test("filters round-trip through the semicolon form (§1271)", () => {
  assert.deepEqual(parseFilters("FP; F ;;"), ["FP", "F"]);
  assert.equal(formatFilters(["FP", "F"]), "FP; F");
  assert.deepEqual(parseFilters(formatFilters(["A", "AV"])), ["A", "AV"]);
});

test("⚠ two pages of ONE file are assigned independently", () => {
  // FIXTURE AUDIT, 2026-08-13: every fixture in this file was `pageIndex: 0`,
  // hardcoded in the helper, so `entryKey`'s `#pageIndex` half was never
  // exercised — a key that dropped it would pass this whole suite while making
  // a manual assignment on page 1 land on every page of the file. That is the
  // same blind spot that hid the revision grouping defect, where every fixture
  // had one entry per file.
  const page = (pageIndex: number): SetEntry => ({
    docId: null, path: "/set/A-101.pdf", fileName: "A-101.pdf",
    pageIndex, pageLabel: String(pageIndex + 1), sheetName: undefined,
  });
  const p0 = page(0), p1 = page(1);
  const opts = {
    ...DEFAULT_CATEGORY_OPTIONS,
    mode: "manual" as const,
    assigned: { [entryKey(p0)]: "a", [entryKey(p1)]: "s" },
  };
  assert.equal(categoryFor(p0, opts)?.name, "Architectural");
  assert.equal(categoryFor(p1, opts)?.name, "Structural", "page 1 took page 0's category");
});
