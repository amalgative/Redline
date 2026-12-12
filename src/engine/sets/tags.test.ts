import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TAG_OPTIONS, SHEET_TYPES, addTag, enableAuto, moveTag, parseSheetNumber,
  removeTag, revisionOf, tagKey, tagValues, type SetTag, type TagOptions,
} from "./tags.ts";
import type { SetEntry } from "./sets.ts";

/**
 * Sets Tags (§1281-1301).
 *
 * Most of a Tag is bookkeeping. The logic is §1296-1301's three extrapolations
 * from the sheet number, plus the sentence that makes them usable: enabling one
 * ADDS the tags it needs.
 */

const sheet = (pageLabel: string, fileName = "x.pdf", sheetName?: string): SetEntry => ({
  docId: null, path: `/set/${fileName}:${pageLabel}`, fileName, pageIndex: 0, pageLabel, sheetName,
});

const opts = (over: Partial<TagOptions> = {}): TagOptions => ({ ...DEFAULT_TAG_OPTIONS, ...over });

const all = (): TagOptions => {
  let o = opts();
  o = enableAuto(o, "discipline", true);
  o = enableAuto(o, "sheetType", true);
  o = enableAuto(o, "revision", true);
  return o;
};

/* ── sheet-number anatomy ────────────────────────────────────────────────── */

test("a sheet number splits into discipline and sheet type", () => {
  assert.deepEqual(parseSheetNumber("A-101"), { discipline: "A", sheetType: "1" });
  assert.deepEqual(parseSheetNumber("AV-201"), { discipline: "AV", sheetType: "2" });
  assert.deepEqual(parseSheetNumber("S 301"), { discipline: "S", sheetType: "3" });
  assert.deepEqual(parseSheetNumber("m_501"), { discipline: "M", sheetType: "5" });
});

test("a number that doesn't fit the convention yields nothing, not a guess", () => {
  assert.equal(parseSheetNumber("Cover"), null);
  assert.equal(parseSheetNumber(""), null);
  assert.equal(parseSheetNumber("12345"), null);
});

test("the sheet-type digit is named, not shown bare", () => {
  const o = all();
  const v = tagValues(sheet("A-301"), o, [sheet("A-301")]);
  assert.equal(v.sheetType, SHEET_TYPES["3"]);
  assert.equal(v.sheetType, "Sections");
});

/* ── the three extrapolations ────────────────────────────────────────────── */

test("discipline and sheet type come off the sheet number when enabled", () => {
  const e = sheet("A-101");
  const v = tagValues(e, all(), [e]);
  assert.equal(v.sheetNumber, "A-101");
  assert.equal(v.discipline, "A");
  assert.equal(v.sheetType, "Plans");
});

test("⚠ they stay EMPTY when the option is off — the tag exists, the value doesn't", () => {
  let o = enableAuto(opts(), "discipline", true);
  o = enableAuto(o, "discipline", false);
  const e = sheet("A-101");
  assert.equal(tagValues(e, o, [e]).discipline, "");
});

test("⚠ §1296 — revision is POSITION among sheets sharing a number", () => {
  // "If the drawing's sheet number already exists within the Set, app assumes it
  // is the next revision of that sheet." Not a number parsed from anywhere —
  // which is the point, since this option exists for sets that don't write one.
  const a1 = sheet("A-101", "issue1.pdf");
  const a2 = sheet("A-101", "issue2.pdf");
  const b = sheet("A-102", "issue1.pdf");
  const set = [a1, a2, b];
  assert.equal(revisionOf(a1, set), "1");
  assert.equal(revisionOf(a2, set), "2");
  assert.equal(revisionOf(b, set), "1");
});

test("revision ignores sheets with no number rather than lumping them together", () => {
  const blank1 = sheet("");
  const blank2 = sheet("");
  assert.equal(revisionOf(blank1, [blank1, blank2]), "");
});

/* ── §1299-1301: enabling adds what it needs ─────────────────────────────── */

test("⚠ enabling an auto option ADDS the tags it feeds", () => {
  // §1299: "If either is not currently included in the list of tags being used,
  // enabling this option adds it automatically." Without this the option looks
  // broken — it is on, and nothing appears, because the tag isn't listed.
  const before = opts({ tags: [] });
  assert.equal(before.tags.length, 0);
  const after = enableAuto(before, "discipline", true);
  assert.deepEqual(after.tags.map((t) => t.standard), ["sheetNumber", "discipline"]);
  assert.equal(after.autoDiscipline, true);
});

test("enabling twice doesn't duplicate the tags", () => {
  let o = enableAuto(opts({ tags: [] }), "sheetType", true);
  o = enableAuto(o, "sheetType", true);
  assert.equal(o.tags.filter((t) => t.standard === "sheetType").length, 1);
  assert.equal(o.tags.filter((t) => t.standard === "sheetNumber").length, 1);
});

test("all three options share the one Sheet Number tag", () => {
  const o = all();
  assert.equal(o.tags.filter((t) => t.standard === "sheetNumber").length, 1);
});

test("⚠ removing a tag switches off the option that feeds it", () => {
  // Otherwise the option stays "on" with nowhere to put its value.
  const o = removeTag(all(), "discipline");
  assert.equal(o.autoDiscipline, false);
  assert.equal(o.autoSheetType, true, "the others are untouched");
});

test("⚠ removing Sheet Number switches off all three", () => {
  const o = removeTag(all(), "sheetNumber");
  assert.deepEqual([o.autoRevision, o.autoDiscipline, o.autoSheetType], [false, false, false]);
});

/* ── the tag list ────────────────────────────────────────────────────────── */

test("a custom tag is added and carries no derived value", () => {
  const custom: SetTag = { id: "c1", name: "Package", type: "text" };
  const o = addTag(opts(), custom);
  assert.equal(o.tags[o.tags.length - 1]?.name, "Package");
  const e = sheet("A-101");
  assert.equal(tagValues(e, o, [e]).c1, "");
});

test("a duplicate tag name is refused — two Discipline columns are useless", () => {
  const seeded = addTag(opts(), { id: "a", name: "Sheet Number", type: "text" });
  // Case- and space-insensitive, since "sheet number" is the same column.
  const again = addTag(seeded, { id: "b", name: " sheet number ", type: "text" });
  assert.equal(again.tags.length, 1, "unchanged");
});

test("the default tag list is EMPTY, so rows don't repeat what they already show", () => {
  // The Set row already prints the file name and page label; seeding those as
  // tags printed each of them twice.
  assert.deepEqual(DEFAULT_TAG_OPTIONS.tags, []);
});

test("tags reorder by drag (§1293)", () => {
  let seeded = addTag(opts(), { id: "a", name: "A", type: "text" });
  seeded = addTag(seeded, { id: "b", name: "B", type: "text" });
  seeded = addTag(seeded, { id: "c", name: "C", type: "text" });
  assert.deepEqual(moveTag(seeded, 0, 2).tags.map((t) => t.id), ["b", "c", "a"]);
  assert.deepEqual(moveTag(seeded, 1, 1).tags, seeded.tags, "a no-op move changes nothing");
});

/* ── overrides ───────────────────────────────────────────────────────────── */

test("⚠ a value the user typed beats the extrapolation", () => {
  // Recomputing over a typed value would make the field unusable.
  const e = sheet("A-101");
  const o = { ...all(), values: { [tagKey(e)]: { discipline: "Interiors" } } };
  const v = tagValues(e, o, [e]);
  assert.equal(v.discipline, "Interiors");
  assert.equal(v.sheetType, "Plans", "other tags still extrapolate");
});

test("an override of empty string is respected, not treated as absent", () => {
  const e = sheet("A-101");
  const o = { ...all(), values: { [tagKey(e)]: { discipline: "" } } };
  assert.equal(tagValues(e, o, [e]).discipline, "");
});

test("⚠ a per-sheet tag value belongs to ONE page, not to the file", () => {
  // FIXTURE AUDIT, 2026-08-13: every fixture in this file is `pageIndex: 0`,
  // and the helper smuggles uniqueness into the PATH (`/set/x.pdf:LABEL`), so
  // `tagKey`'s `#pageIndex` half was never exercised — a key that dropped it
  // would pass this whole suite while making a value typed on one sheet appear
  // on every page of that file. Same blind spot that hid the revision grouping
  // defect: what every fixture had in common was the thing that mattered.
  const page = (pageIndex: number): SetEntry => ({
    docId: null, path: "/set/A-101.pdf", fileName: "A-101.pdf",
    pageIndex, pageLabel: String(pageIndex + 1), sheetName: undefined,
  });
  const p0 = page(0), p1 = page(1);
  const tag: SetTag = { id: "t1", name: "Status", type: "text" };
  const opts: TagOptions = {
    ...DEFAULT_TAG_OPTIONS,
    tags: [tag],
    values: { [tagKey(p0)]: { t1: "For Construction" } },
  };
  assert.equal(tagValues(p0, opts, [p0, p1]).t1, "For Construction");
  assert.equal(tagValues(p1, opts, [p0, p1]).t1, "", "page 1 inherited page 0's typed value");
});
