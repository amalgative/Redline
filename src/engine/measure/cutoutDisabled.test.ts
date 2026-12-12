import { test } from "node:test";
import assert from "node:assert/strict";

import { cutoutDisabledBy } from "./cutoutDisabled";
import { netArea } from "./cutouts";
import type { Markup } from "../scene/markup";

const SQUARE = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
/** A void in the top-right quadrant, so shrinking the shape can strand it. */
const VOID = [{ x: 60, y: 60 }, { x: 90, y: 60 }, { x: 90, y: 90 }, { x: 60, y: 90 }];

const area = (over: Record<string, unknown> = {}): Markup =>
  ({ id: "a", type: "area", page: 0, layerId: null, points: SQUARE, cutouts: [VOID], ...over }) as unknown as Markup;

test("⚠⚠ shrinking the outline past a void REPORTS it — the number changes for two reasons at once", () => {
  /**
   * The measured case: `netArea` went 9100 → 5000 on one corner drag, and only
   * part of that is the reshape. Asserted here as the arithmetic, not just the
   * flag, so the test says what the user loses.
   */
  const before = area();
  const shrunk = area({ points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }] });
  assert.equal(netArea(SQUARE, [VOID]), 9100);
  assert.equal(netArea((shrunk as unknown as { points: typeof SQUARE }).points, [VOID]), 2500);

  const got = cutoutDisabledBy([before], [shrunk]);
  assert.ok(got, "the void stopped being subtracted and nothing said so");
  assert.equal(got.markupId, "a");
  assert.equal(got.index, 0);
  assert.equal(got.problem, "outside");
});

test("⚠⚠ a document that ALWAYS had an invalid void stays QUIET — it reports a transition", () => {
  // Otherwise opening a drawing shouts about something the user did not do,
  // and a message that fires when nothing happened teaches people to dismiss it.
  const stranded = area({ points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }] });
  assert.equal(cutoutDisabledBy([stranded], [stranded]), null);
});

test("⚠ an ordinary edit that keeps the void valid is silent", () => {
  const grown = area({ points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }] });
  assert.equal(cutoutDisabledBy([area()], [grown]), null);
});

test("⚠ DELETING the area is not a disabled void — it is a deleted markup", () => {
  assert.equal(cutoutDisabledBy([area()], []), null);
});

test("⚠ a newly OVERLAPPING pair is caught — a problem of a PAIR, not of one ring", () => {
  /**
   * ⚠⚠ The reason each ring is judged against the OTHERS. Dragging a second
   * void onto the first subtracts the shared part twice; judging a ring alone
   * would call both of them fine and the total would be too small.
   */
  const two = area({ cutouts: [VOID, [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }]] });
  const moved = area({ cutouts: [VOID, [{ x: 55, y: 55 }, { x: 95, y: 55 }, { x: 95, y: 95 }, { x: 55, y: 95 }]] });
  const got = cutoutDisabledBy([two], [moved]);
  assert.ok(got, "two voids now overlap and the shared area is subtracted twice");
  assert.equal(got.problem, "overlapping");
});

test("⚠ a void that was ALREADY invalid and stays invalid does not re-report", () => {
  // It never counted, so nothing changed. Re-reporting on every later edit
  // would attach the message to whichever edit came next, blaming the wrong one.
  const small = { points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }] };
  const a = area(small);
  const b = area({ points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }] });
  assert.equal(cutoutDisabledBy([a], [b]), null);
});

test("⚠ an area with no voids at all is never a subject", () => {
  const plain = area({ cutouts: undefined });
  assert.equal(cutoutDisabledBy([plain], [area({ points: SQUARE, cutouts: undefined })]), null);
});
