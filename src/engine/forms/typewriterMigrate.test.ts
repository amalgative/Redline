import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OVERLAP_FRACTION,
  migrationConfirmMessage,
  migrationValues,
  overlapArea,
  planMigration,
} from "./typewriterMigrate.ts";
import type { Markup } from "../scene/markup.ts";
import type { FormField } from "./forms.ts";

/**
 * §607 Migrate Typewritten Text.
 *
 * ⚠⚠ The test that earns this file is the REJECTED reading of "above". Read as
 * *vertically above*, this feature copies each field's printed LABEL into the
 * field — for every field on the sheet — and reports complete success. Read as
 * *on top of*, it does what it exists for. Nothing in a casual example
 * distinguishes them, because a label and an overtyped value both sit near the
 * box.
 */

const field = (over: Partial<FormField> = {}): FormField => ({
  id: "f", name: "Field", type: "text", page: 0,
  x: 100, y: 100, width: 200, height: 20,
  value: "", readOnly: false, required: false, hidden: false,
  ...over,
} as FormField);

/** A Typewriter markup — canonical min-corner plus size, like a rectangle. */
const typed = (over: Record<string, unknown> = {}): Markup => ({
  id: "m", type: "text", page: 0, layerId: null,
  x: 110, y: 104, width: 100, height: 12,
  content: "A-101", fontFamily: "Helvetica", fontSize: 10,
  textColor: "#000", bold: false, italic: false, underline: false,
  align: "left", lineHeight: 1.2,
  author: "t", createdAt: 0, subject: "s",
  strokeColor: "#000", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid",
  ...over,
} as unknown as Markup);

/* ── the geometry ────────────────────────────────────────────────────────── */

test("overlapArea is the intersection, and 0 when they miss", () => {
  assert.equal(overlapArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }), 25);
  assert.equal(overlapArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 0, width: 10, height: 10 }), 0);
});

test("⚠⚠ DIAGONALLY separated rectangles do not overlap — negative × negative", () => {
  /**
   * The trap in this arithmetic: with the boxes apart on BOTH axes the computed
   * width and height are each negative, and multiplying them gives a **positive
   * area**. Without a sign check, two rectangles at opposite corners of the
   * sheet report a large overlap — and the further apart they are, the larger it
   * gets, so the most obviously-wrong pairing wins.
   */
  const a = { x: 0, y: 0, width: 10, height: 10 };
  for (const b of [
    { x: 50, y: 50, width: 10, height: 10 },
    { x: -50, y: -50, width: 10, height: 10 },
    { x: 50, y: -50, width: 10, height: 10 },
  ]) {
    assert.equal(overlapArea(a, b), 0, `claimed an overlap with ${JSON.stringify(b)}`);
  }
});

test("⚠ a far-away field is never the migration target", () => {
  // The end-to-end shape of the rule above, since a positive bogus area would
  // beat every real candidate.
  const far = field({ name: "FarAway", x: 5000, y: 5000, width: 200, height: 20 });
  assert.deepEqual(planMigration([typed()], [far]).migrate, []);
});

test("⚠ rectangles that merely TOUCH do not overlap", () => {
  // A shared edge is not "on top of"; counting it would let a markup be claimed
  // by the field it is sitting next to.
  assert.equal(overlapArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }), 0);
});

/* ── ⚠⚠ the reading this feature turns on ────────────────────────────────── */

test("⚠⚠ text sitting VERTICALLY ABOVE a field migrates NOTHING", () => {
  /**
   * THE REJECTED READING. A form prints each field's label just above its box.
   * Under "vertically above", this migrates `Drawing Number:` into the Drawing
   * Number field, for every field on the sheet, and says it succeeded.
   */
  const label = typed({ id: "label", y: 130, content: "Drawing Number:" });
  const plan = planMigration([label], [field({ name: "DrawingNumber" })]);
  assert.deepEqual(plan.migrate, [], "a label above the box was migrated into it");
  assert.match(plan.skipped[0].reason, /not on top of/i);
});

test("§607 text ON TOP OF a field migrates into it", () => {
  const plan = planMigration([typed()], [field({ name: "DrawingNumber" })]);
  assert.deepEqual(plan.migrate, [{ markupId: "m", fieldName: "DrawingNumber", text: "A-101" }]);
});

/* ── how much overlap is enough ──────────────────────────────────────────── */

test("⚠ a markup grazing a field is NOT claimed by it", () => {
  // Mostly outside: 20 of 100 wide inside the field.
  const grazing = typed({ x: 20, y: 104, width: 100, height: 12 });
  assert.deepEqual(planMigration([grazing], [field()]).migrate, []);
});

test("⚠ half the MARKUP is the bar — not half the field", () => {
  // A short note on a wide box is the ordinary case; requiring half the FIELD
  // would reject exactly the thing this feature is for.
  const small = typed({ x: 110, y: 104, width: 20, height: 12 });
  assert.equal(planMigration([small], [field()]).migrate.length, 1);
  assert.equal(OVERLAP_FRACTION, 0.5);
});

/* ── ⚠⚠ ambiguity refuses ────────────────────────────────────────────────── */

test("⚠⚠ an exact TIE between two fields refuses BOTH", () => {
  /**
   * Two boxes of the same size stacked under one note is a real layout.
   * Guessing puts a revision note in a box the user did not mean, and reports
   * success.
   */
  const a = field({ id: "a", name: "Upper", x: 100, y: 100, width: 100, height: 12 });
  const b = field({ id: "b", name: "Lower", x: 100, y: 100, width: 100, height: 12 });
  const plan = planMigration([typed({ x: 100, y: 100, width: 100, height: 12 })], [a, b]);
  assert.deepEqual(plan.migrate, []);
  assert.match(plan.skipped[0].reason, /equally/i);
});

test("⚠ otherwise the LARGEST overlap wins", () => {
  const big = field({ id: "a", name: "Big", x: 100, y: 100, width: 200, height: 20 });
  const small = field({ id: "b", name: "Small", x: 100, y: 100, width: 60, height: 20 });
  const plan = planMigration([typed()], [big, small]);
  assert.equal(plan.migrate[0]?.fieldName, "Big");
});

/* ── ⚠⚠ what must never be overwritten ───────────────────────────────────── */

test("⚠⚠ a field that ALREADY has a value is left alone, and reported", () => {
  // The existing value may be the real answer, and this is not undoable.
  const plan = planMigration([typed()], [field({ name: "Taken", value: "B-202" })]);
  assert.deepEqual(plan.migrate, []);
  assert.match(plan.skipped[0].reason, /already has a value/i);
});

test("⚠ two markups over ONE field: the second is refused, not silently dropped", () => {
  // Migrating both keeps whichever ran last, with nothing on screen to say so.
  const plan = planMigration(
    [typed({ id: "m1" }), typed({ id: "m2", content: "B-202" })],
    [field({ name: "Only" })],
  );
  assert.equal(plan.migrate.length, 1);
  assert.match(plan.skipped[0].reason, /already migrates into Only/i);
});

/* ── the obvious filters ─────────────────────────────────────────────────── */

test("⚠ a markup on ANOTHER PAGE is never matched", () => {
  // A canonical rect says nothing about which sheet it is on.
  assert.deepEqual(planMigration([typed({ page: 3 })], [field({ page: 0 })]).migrate, []);
});

test("⚠ non-typewriter markups are ignored entirely, not skipped-with-a-reason", () => {
  // A rectangle over a field is a drawing, not data; listing it as "skipped"
  // would bury the markups the user might actually have expected to migrate.
  const rect = typed({ id: "r", type: "rectangle" });
  const plan = planMigration([rect], [field()]);
  assert.deepEqual(plan.migrate, []);
  assert.deepEqual(plan.skipped, []);
});

test("⚠ an EMPTY typewriter markup is skipped with a reason", () => {
  // It is a typewriter markup, so silence would be wrong — but it has nothing
  // to contribute.
  const plan = planMigration([typed({ content: "   " })], [field()]);
  assert.deepEqual(plan.migrate, []);
  assert.match(plan.skipped[0].reason, /empty/i);
});

test("⚠ the text is TRIMMED — a typed value carries the box's padding otherwise", () => {
  assert.equal(planMigration([typed({ content: "  A-101  " })], [field()]).migrate[0].text, "A-101");
});

/* ── the values, and the sentence ────────────────────────────────────────── */

test("migrationValues is what setFieldValues takes", () => {
  const plan = planMigration([typed()], [field({ name: "DrawingNumber" })]);
  assert.deepEqual(migrationValues(plan), { DrawingNumber: "A-101" });
});

test("⚠⚠ the confirm says the markups are REMOVED — the surprising part", () => {
  // "Converts" means the text becomes form data; leaving both would show the
  // value twice, once in the field and once floating on top of it.
  const msg = migrationConfirmMessage(planMigration([typed()], [field()]));
  assert.match(msg, /removed/i);
  assert.match(msg, /cannot be undone/i);
});

test("⚠ the confirm mentions what it is NOT migrating", () => {
  const plan = planMigration([typed(), typed({ id: "x", y: 400, content: "loose" })], [field()]);
  assert.match(migrationConfirmMessage(plan), /left alone/i);
});
