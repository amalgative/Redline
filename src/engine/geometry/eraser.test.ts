import test from "node:test";
import assert from "node:assert/strict";
import type { Markup, Point } from "../scene/markup";
import { erasedByStroke, segmentDistance } from "./eraser.ts";

/**
 * §556 / §905 — the Eraser's geometry.
 *
 * ⚠ Every test here is about a way the tool can be WRONG WITHOUT SAYING SO: it
 * erases something that is not ink, it misses a stroke it swept over, or it
 * works on unrotated ink and quietly does nothing on rotated ink. None of those
 * throws, and all three look like "the eraser didn't quite catch it".
 */

let seq = 0;
const pen = (points: Point[], over: Partial<Markup> = {}): Markup =>
  ({ id: `pen${++seq}`, page: 0, type: "pen", points, ...over }) as Markup;

const P = (x: number, y: number): Point => ({ x, y });

/* ── segmentDistance ─────────────────────────────────────────────────────── */

test("⚠⚠ segmentDistance: two CROSSING segments are at distance zero", () => {
  // The case four endpoint tests get wrong: an X of two long strokes, whose
  // every endpoint is far from the other segment.
  assert.equal(segmentDistance(P(-100, 0), P(100, 0), P(0, -100), P(0, 100)), 0);
});

test("⚠ segmentDistance: parallel segments report the gap between them", () => {
  assert.equal(segmentDistance(P(0, 0), P(10, 0), P(0, 3), P(10, 3)), 3);
});

test("⚠ segmentDistance: segments that only touch at a point are distance zero", () => {
  // Touching is not a PROPER crossing, so this must fall through to the
  // endpoint tests rather than depend on the orientation predicate.
  assert.equal(segmentDistance(P(0, 0), P(10, 0), P(10, 0), P(10, 10)), 0);
});

test("⚠ segmentDistance: a degenerate (zero-length) segment is a point", () => {
  assert.equal(segmentDistance(P(5, 5), P(5, 5), P(0, 0), P(10, 0)), 5);
});

/* ── what the eraser touches ─────────────────────────────────────────────── */

test("a sweep across a stroke erases it", () => {
  const ink = pen([P(0, 0), P(100, 0)]);
  assert.deepEqual(erasedByStroke([P(50, -20), P(50, 20)], 2, [ink]), [ink.id]);
});

test("⚠ a sweep that misses reports nothing — the control", () => {
  // Without this, an implementation returning every id passes every test above.
  const ink = pen([P(0, 0), P(100, 0)]);
  assert.deepEqual(erasedByStroke([P(50, 40), P(50, 20)], 2, [ink]), []);
});

test("⚠ the nib has a radius — passing NEAR a stroke erases it", () => {
  const ink = pen([P(0, 0), P(100, 0)]);
  assert.deepEqual(erasedByStroke([P(50, 9), P(60, 9)], 10, [ink]), [ink.id]);
  assert.deepEqual(erasedByStroke([P(50, 9), P(60, 9)], 5, [ink]), [], "…and not outside it");
});

/**
 * ⚠⚠⚠ THE ONE THAT IS INTERMITTENT IN THE FIELD AND UNREPRODUCIBLE BY HAND.
 * Pointer samples arrive tens of points apart on a fast sweep. Testing only the
 * sampled POSITIONS leaves gaps the width of the gesture, so a thin stroke
 * crossing BETWEEN two samples survives an eraser that passed straight over it.
 */
test("⚠⚠⚠ a FAST sweep — two samples far apart — still catches the stroke between them", () => {
  const ink = pen([P(50, -100), P(50, 100)]);
  const fast = [P(0, 0), P(100, 0)]; // one 100-unit jump, straight across it
  assert.deepEqual(erasedByStroke(fast, 1, [ink]), [ink.id],
    "the eraser swept over the stroke and missed it — only the sampled POINTS were tested");
});

test("⚠⚠ a TAP erases — a click delivers down+up with no move between", () => {
  // An implementation looping `i < n - 1` over the samples does nothing at all
  // for a single-point stroke: a tool that works dragged and ignores a click.
  const ink = pen([P(0, 0), P(100, 0)]);
  assert.deepEqual(erasedByStroke([P(50, 0)], 3, [ink]), [ink.id]);
});

test("⚠ an empty stroke erases nothing", () => {
  assert.deepEqual(erasedByStroke([], 10, [pen([P(0, 0), P(100, 0)])]), []);
});

/* ── what it must NOT touch ──────────────────────────────────────────────── */

/**
 * ⚠⚠⚠ THE DESTRUCTIVE MISTAKE THIS TOOL WAS ONE WORD AWAY FROM. The spec says
 * "pen and highlighter markups"; this codebase has a markup type NAMED
 * `highlight`, and it is a TEXT markup (a wash over selected text, sharing its
 * type with underline / strikeout / squiggly) — not a highlighter pen. Revu's
 * highlighter is an /Ink annotation and imports here as `pen`. Matching the
 * spec's word to our type name would wire an ink eraser to delete a reviewer's
 * text markups.
 */
/**
 * ⚠⚠ **A BREADTH CHECK, NOT THE DISCRIMINATOR — MEASURED, BECAUSE IT LOOKS LIKE
 * THE DISCRIMINATOR.** Delete the ink-only filter and this test does go red, but
 * it goes red with *"Cannot read properties of undefined (reading 'length')"*:
 * `polyChain` reads `.points` and not one of these five markups has any, so it
 * CRASHES before anything is over-erased. It cannot tell an eraser that deletes
 * shapes from one that throws. *A refusal for the wrong reason is luck, not
 * safety* — the test below is the one that discriminates, and it exists because
 * this one was measured and found not to.
 */
test("⚠⚠ everything that is NOT ink survives a sweep straight over it", () => {
  const across: Point[] = [P(-50, 50), P(150, 50)];
  const others: Markup[] = [
    { id: "hl", page: 0, type: "highlight", x: 0, y: 40, width: 100, height: 20 },
    { id: "rect", page: 0, type: "rectangle", x: 0, y: 40, width: 100, height: 20 },
    { id: "len", page: 0, type: "length", x1: 0, y1: 50, x2: 100, y2: 50 },
    { id: "txt", page: 0, type: "text", x: 0, y: 40, width: 100, height: 20, content: "keep" },
    { id: "line", page: 0, type: "line", x1: 0, y1: 50, x2: 100, y2: 50 },
  ] as unknown as Markup[];
  assert.deepEqual(
    erasedByStroke(across, 20, others),
    [],
    "the eraser removed something that is not ink — a polyline, a text highlight, a shape or a MEASUREMENT",
  );
  /* ⚠ THE CONTROL: the same sweep, over ink, must still erase — otherwise the
     assertion above passes on an eraser that erases nothing at all. */
  const ink = pen([P(0, 50), P(100, 50)]);
  assert.deepEqual(erasedByStroke(across, 20, [...others, ink]), [ink.id]);
});

/**
 * ⚠⚠⚠ **THE DISCRIMINATING TEST, AND MUTATION IS WHY IT EXISTS.** A polyline is
 * geometrically IDENTICAL to a pen stroke — a chain of points, which `polyChain`
 * handles — and differs from it only by `type`. So with the ink-only filter
 * removed the polyline is erased *quietly and without throwing*, and this fails
 * on its ASSERTION rather than on a stack trace. That is the difference between
 * a guard that caught something and a guard that fell over.
 */
test("⚠⚠⚠ a polyline and a pen stroke on the SAME points: only the ink goes", () => {
  const pts = [P(0, 50), P(100, 50)];
  const ink = pen(pts);
  const poly = { id: "twin", page: 0, type: "polyline", points: pts } as unknown as Markup;
  assert.deepEqual(erasedByStroke([P(50, 45), P(50, 55)], 2, [poly, ink]), [ink.id]);
});

/* ── rotation ────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ A pen markup can carry `rotation`, and its stored points are then NOT
 * where it is drawn. `hitTestMarkup` de-rotates the probe into the markup's own
 * frame; an eraser that did not would work over the stroke's OLD position and
 * do nothing where the user can see it — silently, and only for rotated ink.
 */
test("⚠⚠ a ROTATED stroke is erased where it is DRAWN, not where its points are stored", () => {
  // Stored horizontal through the origin; rotated a quarter turn about its
  // centre, so it is drawn VERTICAL.
  const ink = pen([P(-50, 0), P(50, 0)], { rotation: Math.PI / 2 } as Partial<Markup>);
  const acrossDrawn = [P(-20, 30), P(20, 30)];   // crosses the VERTICAL (drawn) line
  assert.deepEqual(erasedByStroke(acrossDrawn, 1, [ink]), [ink.id],
    "the eraser is testing the stored points and ignoring the rotation");
});

test("⚠ THE CONTROL — that rotated stroke is NOT erased where it used to be", () => {
  const ink = pen([P(-50, 0), P(50, 0)], { rotation: Math.PI / 2 } as Partial<Markup>);
  const acrossStored = [P(30, -20), P(30, 20)];  // crosses where it was BEFORE rotating
  assert.deepEqual(erasedByStroke(acrossStored, 1, [ink]), [],
    "without this, ignoring rotation entirely would pass the test above by luck");
});

/* ── several at once ─────────────────────────────────────────────────────── */

test("⚠ one sweep collects every stroke it crosses, and reports each id once", () => {
  const a = pen([P(0, 0), P(0, 100)]);
  const b = pen([P(20, 0), P(20, 100)]);
  const c = pen([P(200, 0), P(200, 100)]);
  const ids = erasedByStroke([P(-10, 50), P(50, 50)], 1, [a, b, c]);
  assert.deepEqual(ids, [a.id, b.id]);
  assert.equal(new Set(ids).size, ids.length, "an id must not repeat — it becomes a double delete");
});
