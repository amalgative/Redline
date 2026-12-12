import { test } from "node:test";
import assert from "node:assert/strict";
import { IN, MM, SHEET_SIZES, describeSize, matchSheetSize, sheetSizeById } from "./sheetSizes.ts";
import { PAGE_TEMPLATES } from "../export/newPdf.ts";
import { MEDIA, LETTER } from "../print/job.ts";

/**
 * One list of sheet sizes, and the guard that keeps it one.
 *
 * ⚠⚠ These sizes lived in TWO places in two shapes — `PAGE_TEMPLATES`
 * (`{id,label,width,height}`) and `MEDIA` (`{name,widthPt,heightPt}`) — so a
 * grep for either name never found the other, and they had drifted: ARCH A,
 * ARCH B and ANSI E were missing from print, A1 and A0 from New PDF. The point
 * of these tests is that the NEXT size is added once.
 */

test("⚠⚠ both consumers carry exactly the sizes in the one list", () => {
  // Membership, in both directions. A list that merely CONTAINS the shared one
  // could still carry an extra of its own, which is how the drift started.
  assert.deepEqual(
    PAGE_TEMPLATES.map((t) => t.id),
    SHEET_SIZES.map((s) => s.id),
    "New PDF's templates are the shared list, in order",
  );
  assert.deepEqual(
    MEDIA.map((m) => m.name),
    SHEET_SIZES.map((s) => s.name),
    "print media are the shared list, in order",
  );
});

test("⚠⚠ and they agree on every SIZE, not merely on the names", () => {
  // The luckier half of the original divergence: where the two lists overlapped
  // the numbers happened to agree. They need not have, and a sheet size that
  // differs between authoring and printing puts a scaled drawing on paper at
  // the wrong scale with nothing to report it.
  for (const s of SHEET_SIZES) {
    const t = PAGE_TEMPLATES.find((x) => x.id === s.id);
    const m = MEDIA.find((x) => x.name === s.name);
    assert.ok(t && m, `${s.id} is missing from a consumer`);
    assert.equal(t.width, s.width, `${s.id} width (template)`);
    assert.equal(t.height, s.height, `${s.id} height (template)`);
    assert.equal(m.widthPt, s.width, `${s.id} width (media)`);
    assert.equal(m.heightPt, s.height, `${s.id} height (media)`);
  }
});

test("⚠ the sizes the drift had lost are present on BOTH sides", () => {
  // Named explicitly rather than left to the membership check: these five are
  // the measured cost of the duplication, and a future "tidy-up" that dropped
  // one should fail on a test that says why it is here.
  for (const id of ["arch-a", "arch-b", "ansi-e", "a1", "a0"]) {
    const s = sheetSizeById(id);
    assert.ok(s, `${id} is missing from SHEET_SIZES`);
    assert.ok(PAGE_TEMPLATES.some((t) => t.id === id), `${id} cannot be created in New PDF`);
    assert.ok(MEDIA.some((m) => m.name === s.name), `${id} cannot be printed to`);
  }
});

test("⚠ LETTER is still MEDIA[0] — print/job.ts exports it as the fallback", () => {
  // Ordering is load-bearing for exactly one consumer, so it is pinned rather
  // than left as a property of how the array happens to be written.
  assert.equal(MEDIA[0].name, "Letter");
  assert.equal(LETTER.name, "Letter");
  assert.equal(LETTER.widthPt, 612);
});

test("every entry is portrait, uniquely keyed, and states its size in its label", () => {
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const s of SHEET_SIZES) {
    assert.ok(!ids.has(s.id), `duplicate id ${s.id}`);
    assert.ok(!names.has(s.name), `duplicate name ${s.name}`);
    ids.add(s.id);
    names.add(s.name);
    assert.ok(s.width <= s.height, `${s.id} is not portrait (${s.width} × ${s.height})`);
    // The label oracle, the same one `newPdf.test.ts` applies: the dimensions
    // are stated twice and each checks the other.
    const m = s.label.match(/([\d.]+)\s*×\s*([\d.]+)\s*(mm|")/);
    assert.ok(m, `${s.id}'s label does not state its size: ${s.label}`);
    const unit = m[3] === "mm" ? MM : IN;
    assert.ok(Math.abs(Number(m[1]) * unit - s.width) < 0.01, `${s.id} label width disagrees`);
    assert.ok(Math.abs(Number(m[2]) * unit - s.height) < 0.01, `${s.id} label height disagrees`);
  }
});

/* ── recognising a page's size ───────────────────────────────────────────── */

test("matchSheetSize names a sheet in either orientation", () => {
  // A landscape ARCH D is an ARCH D. Page Setup reports the current size with
  // this, and "no standard size" for a rotated sheet would be wrong and visible.
  assert.equal(matchSheetSize(1728, 2592)?.id, "arch-d");
  assert.equal(matchSheetSize(2592, 1728)?.id, "arch-d", "landscape is the same sheet");
  assert.equal(matchSheetSize(612, 792)?.id, "letter");
});

test("⚠ a size that is not standard is reported as such, not snapped to the nearest", () => {
  // The failure mode worth guarding: a 30 × 42" sheet quietly called ARCH E
  // would tell the user their drawing is a size it is not.
  assert.equal(matchSheetSize(30 * IN, 42 * IN), null);
  assert.equal(matchSheetSize(100, 200), null);
});

test("⚠ the tolerance admits rounding, not a different sheet", () => {
  assert.equal(matchSheetSize(1728.5, 2591.5)?.id, "arch-d", "half a point is the same sheet");
  assert.equal(matchSheetSize(1728 + 40, 2592), null, "40 pt out is not the same sheet");
});

test("describeSize names a standard sheet and falls back to inches", () => {
  assert.match(describeSize(1728, 2592), /ARCH D/);
  assert.match(describeSize(1728, 2592), /24 × 36"/);
  assert.equal(describeSize(30 * IN, 42 * IN), '30 × 42"');
});
