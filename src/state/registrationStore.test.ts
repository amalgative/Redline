import { test } from "node:test";
import assert from "node:assert/strict";
import {
  POINTS_PER_SHEET,
  TOTAL_POINTS,
  useRegistrationStore,
} from "./registrationStore.ts";
import { applyAffine } from "../engine/compare/registration.ts";
import type { Point } from "../engine/scene/markup.ts";

/**
 * The §171 picking session.
 *
 * ⚠ The behaviours pinned here are the ones that turn six clicks into a
 * TRUSTWORTHY transform: picks land on the sheet they claim to, the order is the
 * contract, and the solve maps the right sheet onto the right sheet. Each of
 * those failing produces a transform that solves perfectly and means nothing.
 */

const P = (x: number, y: number): Point => ({ x, y });
const BASE = "doc-base";
const OVER = "doc-over";

const start = () => {
  useRegistrationStore.setState({ session: null });
  useRegistrationStore.getState().begin({
    origin: "overlay",
    baseDocId: BASE,
    baseName: "A-101 Rev A.pdf",
    overDocId: OVER,
    overName: "A-101 Rev B.pdf",
  });
};

const st = () => useRegistrationStore.getState();

test("the first three picks belong to the BASE sheet, the next three to the OVER sheet", () => {
  start();
  assert.equal(st().expectedDocId(), BASE);
  for (let i = 0; i < POINTS_PER_SHEET; i++) {
    assert.equal(st().addPick(BASE, P(i * 10, i * 5)), "added");
  }
  assert.equal(st().expectedDocId(), OVER, "it switches sheets after three");
  for (let i = 0; i < POINTS_PER_SHEET - 1; i++) st().addPick(OVER, P(i, i));
  assert.equal(st().addPick(OVER, P(9, 9)), "complete");
  assert.equal(st().expectedDocId(), null);
});

test("⚠ a pick on the WRONG sheet is refused, not folded into the solve", () => {
  // The user has to switch documents half-way through. A stray pick on the old
  // one would give a transform built from four points on one drawing and two on
  // another — which solves perfectly and means nothing.
  start();
  assert.equal(st().addPick(OVER, P(0, 0)), "wrong-document");
  assert.equal(st().session?.picks.length, 0, "and it is not recorded");
});

test("a mis-click can be undone without starting the six again", () => {
  start();
  st().addPick(BASE, P(1, 1));
  st().addPick(BASE, P(2, 2));
  assert.equal(st().session?.picks.length, 2);
  st().undoPick();
  assert.equal(st().session?.picks.length, 1);
  assert.equal(st().expectedDocId(), BASE);
});

test("undo on an empty session is a no-op rather than a crash", () => {
  start();
  st().undoPick();
  assert.equal(st().session?.picks.length, 0);
});

test("⚠ the transform maps the OVER sheet onto the BASE sheet, not the reverse", () => {
  // The base is the one that stays put. Solving it the other way round yields
  // the inverse — a plausible transform that moves the wrong sheet.
  start();
  const base: Point[] = [P(0, 0), P(100, 0), P(0, 100)];
  // The over sheet is the same drawing plotted 2× and shifted.
  const over: Point[] = [P(10, 20), P(210, 20), P(10, 220)];
  for (const p of base) st().addPick(BASE, p);
  for (const p of over) st().addPick(OVER, p);

  const r = st().session?.result;
  assert.ok(r, `expected a result, got ${JSON.stringify(st().session)}`);
  if (!r) return;
  // Applying it to an OVER point must land on the matching BASE point.
  for (let i = 0; i < 3; i++) {
    const landed = applyAffine(r.transform, over[i]);
    assert.ok(
      Math.hypot(landed.x - base[i].x, landed.y - base[i].y) < 1e-8,
      `pick ${i}: over ${JSON.stringify(over[i])} landed ${JSON.stringify(landed)}, base is ${JSON.stringify(base[i])}`,
    );
  }
  // And it should read as the half-scale it is, not as 2×.
  assert.ok(Math.abs(r.scaleX - 0.5) < 1e-9, `scaleX ${r.scaleX}`);
});

test("⚠ six collinear picks report the failure rather than a bogus transform", () => {
  start();
  for (const p of [P(0, 0), P(10, 10), P(20, 20)]) st().addPick(BASE, p);
  for (const p of [P(0, 0), P(5, 5), P(9, 9)]) st().addPick(OVER, p);
  assert.equal(st().session?.result, null);
  assert.equal(st().session?.failure, "collinear");
});

test("no result exists until all six are in", () => {
  start();
  for (const p of [P(0, 0), P(100, 0), P(0, 100)]) st().addPick(BASE, p);
  st().addPick(OVER, P(0, 0));
  assert.equal(st().session?.picks.length, 4);
  assert.equal(st().session?.result, null, "a partial session must not solve");
  assert.equal(st().session?.failure, null, "and must not report a failure either");
});

test("undoing past completion clears the result", () => {
  start();
  for (const p of [P(0, 0), P(100, 0), P(0, 100)]) st().addPick(BASE, p);
  for (const p of [P(1, 1), P(101, 1), P(1, 101)]) st().addPick(OVER, p);
  assert.ok(st().session?.result);
  st().undoPick();
  assert.equal(st().session?.result, null, "five points cannot define a transform");
});

test("picks past the sixth are refused", () => {
  start();
  for (const p of [P(0, 0), P(100, 0), P(0, 100)]) st().addPick(BASE, p);
  for (const p of [P(1, 1), P(101, 1), P(1, 101)]) st().addPick(OVER, p);
  assert.equal(st().addPick(OVER, P(5, 5)), "complete");
  assert.equal(st().session?.picks.length, TOTAL_POINTS);
});

test("cancelling drops the session entirely", () => {
  start();
  st().addPick(BASE, P(1, 1));
  st().cancel();
  assert.equal(st().session, null);
  assert.equal(st().expectedDocId(), null);
  assert.equal(st().addPick(BASE, P(1, 1)), "idle", "picks after cancel go nowhere");
});

test("⚠ the session remembers which dialog it came from", () => {
  // Reopening the wrong one after six clicks strands the picks in a dialog that
  // has nothing to do with them — the work is not lost, but it looks like it is.
  useRegistrationStore.setState({ session: null });
  useRegistrationStore.getState().begin({
    origin: "compare",
    baseDocId: BASE,
    baseName: "a.pdf",
    overDocId: OVER,
    overName: "b.pdf",
  });
  assert.equal(st().session?.origin, "compare");
});
