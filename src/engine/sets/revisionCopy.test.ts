import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COPIED_FROM, DEFAULT_REVISION_COPY, describePlan, planRevisionCopy,
  revisionCopyNotes, type RevisionCopyOptions,
} from "./revisionCopy.ts";
import { analyseRevisions, DEFAULT_REVISION_OPTIONS } from "./revisions.ts";
import type { SetEntry } from "./sets.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * Carrying markups across revisions (§1249-1255).
 *
 * §1249 is a reviewer's whole workflow: a sheet comes back marked up, a new
 * revision lands, and the comments have to survive the jump. The two things that
 * would quietly ruin it are copying from the wrong revision and copying twice.
 */

/**
 * ⚠ `pageLabel` is what pairs two revisions of one SHEET, so it is a parameter
 * here rather than always "". Entries added through the panel always carry one
 * (`addActiveDoc` fills it from the page model), and two entries of the same
 * base with different labels are two different sheets — see `analyseRevisions`.
 * Left "" by default so the page INDEX does the pairing, which is what a Set
 * built from a file with no page labels gets.
 */
const sheet = (
  fileName: string,
  docId: string | null = "d",
  pageIndex = 0,
  pageLabel = "",
): SetEntry => ({
  docId, path: `/set/${fileName}`, fileName, pageIndex, pageLabel, sheetName: undefined,
});

const base = {
  page: 0, layerId: null, author: "r", createdAt: 0, subject: "note",
  strokeColor: "#f00", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const,
};
const mk = (id: string, page = 0, extra: Record<string, unknown> = {}): Markup =>
  ({ ...base, id, page, type: "rectangle", x: 0, y: 0, width: 10, height: 10, ...extra }) as Markup;

const opts = (over: Partial<RevisionCopyOptions> = {}): RevisionCopyOptions => ({
  ...DEFAULT_REVISION_COPY, copyMarkups: true, ...over,
});

const revInfo = (entries: SetEntry[]) =>
  analyseRevisions(entries, { ...DEFAULT_REVISION_OPTIONS, filter: "auto" });

let n = 0;
const newId = () => `new${n++}`;

test("markups carry forward from the previously-current revision to the newest", () => {
  n = 0;
  const a = sheet("A-101_Rev A.pdf", "docA");
  const b = sheet("A-101_Rev B.pdf", "docB");
  const set = [a, b];
  const marks = new Map([[a, [mk("m1"), mk("m2")]], [b, []]]);
  const plan = planRevisionCopy(set, revInfo(set), opts(), (e) => marks.get(e) ?? [], newId);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].from, a);
  assert.equal(plan.steps[0].to, b);
  assert.deepEqual(plan.steps[0].markups.map((m) => m.id), ["new0", "new1"]);
});

test("⚠ the source is the revision immediately BEFORE the newest, not every previous one", () => {
  // Sweeping up every historical revision would resurrect comments that were
  // already answered two issues ago.
  n = 0;
  const a = sheet("A-101_Rev A.pdf", "d1");
  const b = sheet("A-101_Rev B.pdf", "d2");
  const c = sheet("A-101_Rev C.pdf", "d3");
  const set = [a, b, c];
  const marks = new Map([[a, [mk("old")]], [b, [mk("recent")]], [c, []]]);
  const plan = planRevisionCopy(set, revInfo(set), opts(), (e) => marks.get(e) ?? [], newId);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].from, b, "Rev B, not Rev A");
  assert.equal((plan.steps[0].markups[0] as never as Record<string, string>)[COPIED_FROM], "recent");
});

test("copied markups are re-pointed at the TARGET's page", () => {
  n = 0;
  // ⚠ Both entries carry sheet number A-101: they sit at different pages of
  // their own files, and it is the LABEL that says they are one sheet. Without
  // it these are two sheets and there is nothing to copy — which is the whole
  // point of grouping by base AND sheet.
  const a = sheet("A-101_Rev A.pdf", "d1", 3, "A-101");
  const b = sheet("A-101_Rev B.pdf", "d2", 7, "A-101");
  const set = [a, b];
  const marks = new Map([[a, [mk("m1", 3)]], [b, []]]);
  const plan = planRevisionCopy(set, revInfo(set), opts(), (e) => marks.get(e) ?? [], newId);
  assert.equal(plan.steps[0].markups[0].page, 7);
});

test("only markups on the SOURCE's own page are carried", () => {
  n = 0;
  const a = sheet("A-101_Rev A.pdf", "d1", 2, "A-101");
  const b = sheet("A-101_Rev B.pdf", "d2", 0, "A-101");
  const set = [a, b];
  const marks = new Map([[a, [mk("here", 2), mk("elsewhere", 5)]], [b, []]]);
  const plan = planRevisionCopy(set, revInfo(set), opts(), (e) => marks.get(e) ?? [], newId);
  assert.equal(plan.steps[0].markups.length, 1);
  assert.equal((plan.steps[0].markups[0] as never as Record<string, string>)[COPIED_FROM], "here");
});

test("⚠ running twice copies NOTHING the second time", () => {
  // A Set re-reads its revisions whenever files are added. Without the marker
  // every pass would stack another copy of every comment — growing silently and
  // looking like it worked each time.
  n = 0;
  const a = sheet("A-101_Rev A.pdf", "d1");
  const b = sheet("A-101_Rev B.pdf", "d2");
  const set = [a, b];
  const source = [mk("m1")];
  const target: Markup[] = [];
  const marks = new Map<SetEntry, Markup[]>([[a, source], [b, target]]);
  const get = (e: SetEntry) => marks.get(e) ?? [];

  const first = planRevisionCopy(set, revInfo(set), opts(), get, newId);
  assert.equal(first.steps.length, 1);
  // Apply it, as the caller would.
  target.push(...first.steps[0].markups);

  const second = planRevisionCopy(set, revInfo(set), opts(), get, newId);
  assert.equal(second.steps.length, 0, "nothing to do on the second pass");
  assert.equal(second.skipped[0].reason, "nothing new to carry forward");
});

test("a sheet issued only once is left alone", () => {
  n = 0;
  const only = sheet("A-999.pdf", "d1");
  const plan = planRevisionCopy([only], revInfo([only]), opts(), () => [mk("m")], newId);
  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.supersede, []);
});

test("a revision that isn't open is REPORTED, not silently skipped", () => {
  // "Nothing happened" and "the file wasn't open" look identical otherwise.
  n = 0;
  const a = sheet("A-101_Rev A.pdf", null);
  const b = sheet("A-101_Rev B.pdf", "d2");
  const set = [a, b];
  const plan = planRevisionCopy(set, revInfo(set), opts(), () => [mk("m")], newId);
  assert.equal(plan.steps.length, 0);
  assert.match(plan.skipped[0].reason, /isn't open/);
  assert.match(plan.skipped[0].reason, /A-101_Rev A\.pdf/);
});

test("§1255 — every previous revision is listed for the Superseded stamp", () => {
  n = 0;
  const a = sheet("A-101_Rev A.pdf", "d1");
  const b = sheet("A-101_Rev B.pdf", "d2");
  const c = sheet("A-101_Rev C.pdf", "d3");
  const set = [a, b, c];
  const plan = planRevisionCopy(set, revInfo(set), opts({ copyMarkups: false, stampSuperseded: true }), () => [], newId);
  assert.deepEqual(plan.supersede.map((e) => e.fileName), ["A-101_Rev A.pdf", "A-101_Rev B.pdf"]);
  assert.deepEqual(plan.steps, [], "stamping alone copies nothing");
});

test("with both options off the planner does no work at all", () => {
  n = 0;
  const a = sheet("A-101_Rev A.pdf", "d1");
  const b = sheet("A-101_Rev B.pdf", "d2");
  const set = [a, b];
  const plan = planRevisionCopy(set, revInfo(set), DEFAULT_REVISION_COPY, () => [mk("m")], newId);
  assert.deepEqual(plan, {
    steps: [],
    unflattenSources: [],
    flattenTargets: [],
    supersede: [],
    skipped: [],
  });
});

test("the summary counts markups and sheets, and admits what it skipped", () => {
  n = 0;
  const a = sheet("A-101_Rev A.pdf", "d1");
  const b = sheet("A-101_Rev B.pdf", "d2");
  const c = sheet("A-102_Rev A.pdf", null);
  const d = sheet("A-102_Rev B.pdf", "d4");
  const set = [a, b, c, d];
  const marks = new Map([[a, [mk("m1"), mk("m2")]]]);
  const plan = planRevisionCopy(set, revInfo(set), opts(), (e) => marks.get(e) ?? [], newId);
  assert.match(describePlan(plan), /2 markups onto 1 sheet/);
  assert.match(describePlan(plan), /1 skipped/);
});

test("§1251 and §1253 plan unflattenSources and flattenTargets across open revision docs", () => {
  n = 0;
  const a = sheet("A-101_Rev A.pdf", "d1");
  const b = sheet("A-101_Rev B.pdf", "d2");
  const set = [a, b];
  const plan = planRevisionCopy(
    set,
    revInfo(set),
    opts({ unflattenBefore: true, flattenAfter: true }),
    () => [],
    newId,
    (e) => e.docId === "d1",
  );
  assert.deepEqual(plan.unflattenSources.map((e) => e.docId), ["d1"]);
  assert.equal(plan.skipped.length, 0, "source eligible for unflatten should not be skipped as empty");
  assert.match(describePlan(plan), /unflatten 1 previous document/);

  const planWithMarks = planRevisionCopy(
    set,
    revInfo(set),
    opts({ unflattenBefore: true, flattenAfter: true }),
    (e) => (e === a ? [mk("m1")] : []),
    newId,
    (e) => e.docId === "d1",
  );
  assert.deepEqual(planWithMarks.flattenTargets.map((e) => e.docId), ["d2"]);
  assert.match(describePlan(planWithMarks), /flatten 1 current document/);
  assert.match(revisionCopyNotes.unflattenBefore, /this session/i);
  assert.match(revisionCopyNotes.flattenAfter, /open current revisions/i);
});

test("⚠⚠ a MULTI-PAGE revision carries each sheet forward to its own sheet", () => {
  // Driven in the built app: `A-101_Rev A.pdf` and `A-101_Rev B.pdf`, three
  // pages each, a rectangle on Rev A page 1. Grouped by base alone the whole
  // thing was ONE group, so `previous.at(-1)` was Rev B's own page 3, its
  // markups were empty, and the panel said "nothing new to carry forward" over
  // a marked-up previous revision.
  n = 0;
  const pages = (fileName: string, docId: string) =>
    [0, 1, 2].map((i) => sheet(fileName, docId, i, String(i + 1)));
  const a = pages("A-101_Rev A.pdf", "dA");
  const b = pages("A-101_Rev B.pdf", "dB");
  const set = [...a, ...b];
  const marks = new Map<SetEntry, Markup[]>([[a[0], [mk("on page 1", 0)]]]);
  const plan = planRevisionCopy(set, revInfo(set), opts(), (e) => marks.get(e) ?? [], newId);
  assert.equal(plan.steps.length, 1, "one sheet had markups, so one step");
  assert.equal(plan.steps[0].from, a[0]);
  assert.equal(plan.steps[0].to, b[0], "page 1 of Rev A goes to page 1 of Rev B");
  assert.equal(plan.steps[0].markups[0].page, 0);
  // ⚠ The other two sheets are named in the skip list rather than folded into
  // one repeated base — three sheets were considered and two had nothing.
  assert.deepEqual(
    plan.skipped,
    [
      { sheet: "a-101 · 2", reason: "nothing new to carry forward" },
      { sheet: "a-101 · 3", reason: "nothing new to carry forward" },
    ],
  );
});

test("⚠ stamping Superseded marks every previous SHEET, and no current one", () => {
  n = 0;
  const pages = (fileName: string, docId: string) =>
    [0, 1, 2].map((i) => sheet(fileName, docId, i, String(i + 1)));
  const a = pages("A-101_Rev A.pdf", "dA");
  const b = pages("A-101_Rev B.pdf", "dB");
  const set = [...a, ...b];
  const plan = planRevisionCopy(
    set, revInfo(set), opts({ copyMarkups: false, stampSuperseded: true }), () => [], newId,
  );
  assert.deepEqual(plan.supersede, a, "all three of Rev A, and nothing of Rev B");
});
