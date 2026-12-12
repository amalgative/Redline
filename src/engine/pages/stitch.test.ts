import { test } from "node:test";
import assert from "node:assert/strict";
import {
  IDENTITY_TRANSFORM,
  STITCH_PROBLEM_TEXT,
  alignMatchlines,
  applyStitch,
  composeStitch,
  placeRegion,
  solveStitch,
  stitchBounds,
  stitchProblemPages,
  type Matchline,
} from "./stitch.ts";

const near = (a: number, b: number, tol = 1e-9, msg?: string) =>
  assert.ok(Math.abs(a - b) < tol, msg ?? `${a} !≈ ${b}`);

const ml = (id: string, page: number, ax: number, ay: number, bx: number, by: number): Matchline =>
  ({ id, page, name: id, a: { x: ax, y: ay }, b: { x: bx, y: by } });

/** Sheets 1..3 in a row, each 100 wide, joined on their vertical edges. */
const RIGHT_EDGE = (p: number) => ml(`r${p}`, p, 100, 0, 100, 100);
const LEFT_EDGE = (p: number) => ml(`l${p}`, p, 0, 0, 0, 100);

// ── the alignment ───────────────────────────────────────────────────────────

test("a matchline is laid onto its partner by translation alone when parallel", () => {
  const t = alignMatchlines(RIGHT_EDGE(0), LEFT_EDGE(1));
  near(t.rot, 0);
  near(t.dx, 100);
  near(t.dy, 0);
});

test("a perpendicular matchline is ROTATED onto its partner", () => {
  const fixed = ml("f", 0, 0, 0, 100, 0); // horizontal, +x
  const moving = ml("m", 1, 0, 0, 0, 100); // vertical, +y
  const t = alignMatchlines(fixed, moving);
  near(t.rot, -Math.PI / 2);
  // The far end must land on the fixed line's far end.
  const end = applyStitch(t, moving.b);
  near(end.x, 100, 1e-9);
  near(end.y, 0, 1e-9);
});

test("⚠ matchlines join START to START, so the sheet is not flipped end-for-end", () => {
  // Matching end-to-start instead reads as a plausible layout and puts every
  // room on the wrong side of the seam.
  const fixed = ml("f", 0, 100, 0, 100, 100);
  const moving = ml("m", 1, 0, 0, 0, 100);
  const t = alignMatchlines(fixed, moving);
  const a = applyStitch(t, moving.a);
  const b = applyStitch(t, moving.b);
  near(a.x, fixed.a.x); near(a.y, fixed.a.y);
  near(b.x, fixed.b.x); near(b.y, fixed.b.y);
});

test("alignment is a rigid motion — never a scale", () => {
  const t = alignMatchlines(RIGHT_EDGE(0), LEFT_EDGE(1));
  const p = applyStitch(t, { x: 0, y: 0 });
  const q = applyStitch(t, { x: 30, y: 40 });
  near(Math.hypot(q.x - p.x, q.y - p.y), 50, 1e-9, "distances are preserved");
});

test("composing applies the second transform first, then the first", () => {
  const shift = { rot: 0, dx: 100, dy: 0 };
  const both = composeStitch(shift, shift);
  near(both.dx, 200);
  const spinThenShift = composeStitch(shift, { rot: Math.PI / 2, dx: 0, dy: 0 });
  const p = applyStitch(spinThenShift, { x: 10, y: 0 });
  near(p.x, 100, 1e-9);
  near(p.y, 10, 1e-9);
});

// ── the walk ────────────────────────────────────────────────────────────────

test("the root page sits at the identity", () => {
  const l = solveStitch([RIGHT_EDGE(0), LEFT_EDGE(1)], [{ fromId: "r0", toId: "l1" }], 0);
  assert.deepEqual(l.placement.get(0), IDENTITY_TRANSFORM);
});

test("a joined sheet lands against the seam", () => {
  const l = solveStitch([RIGHT_EDGE(0), LEFT_EDGE(1)], [{ fromId: "r0", toId: "l1" }], 0);
  const t = l.placement.get(1)!;
  near(t.dx, 100);
  near(t.dy, 0);
  assert.deepEqual(l.problems, []);
});

test("a pairing works from either side — it is symmetric", () => {
  // The user matched sheet 2 to sheet 1; rooting at 1 must still place 2.
  const l = solveStitch([RIGHT_EDGE(0), LEFT_EDGE(1)], [{ fromId: "l1", toId: "r0" }], 0);
  near(l.placement.get(1)!.dx, 100);
});

test("⚠ a three-sheet chain COMPOSES — sheet 3 is placed relative to sheet 2", () => {
  // The case a naive loop gets wrong: sheet 3's placement depends on where
  // sheet 2 ended up, not on the root.
  const l = solveStitch(
    [RIGHT_EDGE(0), LEFT_EDGE(1), RIGHT_EDGE(1), LEFT_EDGE(2)],
    [
      { fromId: "r0", toId: "l1" },
      { fromId: "r1", toId: "l2" },
    ],
    0,
  );
  near(l.placement.get(1)!.dx, 100);
  near(l.placement.get(2)!.dx, 200, 1e-9, "not 100 — it is two seams from the root");
  assert.deepEqual(l.problems, []);
});

test("rooting elsewhere shifts everything but keeps the sheets adjacent", () => {
  const lines = [RIGHT_EDGE(0), LEFT_EDGE(1)];
  const l = solveStitch(lines, [{ fromId: "r0", toId: "l1" }], 1);
  assert.deepEqual(l.placement.get(1), IDENTITY_TRANSFORM);
  near(l.placement.get(0)!.dx, -100, 1e-9, "sheet 0 goes to the left instead");
});

// ── the refusals ────────────────────────────────────────────────────────────

test("⚠ matchlines of different lengths are REFUSED, not scaled to fit", () => {
  // Two sheets plotted at different scales cannot be stitched into one
  // measurable drawing; resizing one would corrupt every measurement across it.
  const short = ml("s", 1, 0, 0, 0, 50);
  const l = solveStitch([RIGHT_EDGE(0), short], [{ fromId: "r0", toId: "s" }], 0);
  assert.equal(l.placement.has(1), false, "the sheet is left unplaced");
  assert.equal(l.problems[0].kind, "length-mismatch");
});

/**
 * ⚠⚠⚠ **A PAIR A PERSON COULD ACTUALLY DRAW MUST BE ACCEPTED, and until
 * 2026-09-09 none could be.**
 *
 * Matchlines are stored exactly as drawn and nothing snaps them. Measured by
 * driving the real UI: two dragged intending 580pt each were stored as 571.89
 * and 576.93 — **5pt apart, against a 0.5pt tolerance.** A mouse cannot do
 * better, so the feature refused every pair a human made, correctly and
 * uselessly.
 *
 * ⚠ These are the MEASURED numbers, not round ones, because the point is that
 * this is what a real drag produces.
 */
test("⚠⚠⚠ two HAND-DRAWN matchlines pair — the measured 571.89 against 576.93", () => {
  const a = ml("a", 0, 0, 0, 0, 571.89);
  const b = ml("b", 1, 0, 0, 0, 576.93);
  const l = solveStitch([a, b], [{ fromId: "a", toId: "b" }], 0);
  assert.deepEqual(l.problems, [], "a pair a person could draw must not be refused");
  assert.equal(l.placement.has(1), true, "…and the sheet is placed");
});

/**
 * ⚠⚠ **AND THE SCALE DIFFERENCE IS STILL REFUSED, by a wide margin.** That is
 * what the check is FOR: a 1:100 sheet against a 1:50 one differs by a ratio,
 * not by a few points. `probe-stitching`'s own deliberate mismatch is 290
 * against 580 — refused here by a factor of twenty-five.
 */
test("⚠⚠ …while a 2× scale difference is still refused", () => {
  const long = ml("l", 0, 0, 0, 0, 580);
  const half = ml("h", 1, 0, 0, 0, 290);
  const l = solveStitch([long, half], [{ fromId: "l", toId: "h" }], 0);
  assert.equal(l.problems[0]?.kind, "length-mismatch");
  assert.equal(l.placement.has(1), false);
});

/**
 * ⚠ **THE FLOOR, and it matters as much as the percentage.** On a SHORT
 * matchline 2% is less than a pixel — a 20pt seam mark drawn twice by hand
 * would be refused all over again, which is the defect this change exists to
 * fix, reappearing at the small end.
 */
test("⚠ a short matchline gets the absolute floor, not a percentage of nothing", () => {
  const a = ml("a", 0, 0, 0, 0, 20);
  const b = ml("b", 1, 0, 0, 0, 21.5);
  const l = solveStitch([a, b], [{ fromId: "a", toId: "b" }], 0);
  assert.deepEqual(l.problems, [], "1.5pt on a 20pt mark is a hand, not a scale change");
});

/* ── every problem must be able to REACH a page, or it is never shown ─────── */

test("⚠⚠ a length-mismatch reports against BOTH sheets — it used to reach neither", () => {
  // The panel resolved a problem's page as `"page" in p ? p.page : find(p.id)`.
  // `length-mismatch` carries neither — it names the PAIR — so it fell through
  // both branches and was dropped without a word. The user was left with the
  // `unreachable` message instead ("no matchline connecting it"), which is false
  // whenever a pairing exists and was refused, and sends them looking for a
  // missing matchline rather than a scale difference.
  const short = ml("s", 1, 0, 0, 0, 50);
  const lines = [RIGHT_EDGE(0), short];
  const l = solveStitch(lines, [{ fromId: "r0", toId: "s" }], 0);
  const problem = l.problems.find((p) => p.kind === "length-mismatch")!;
  assert.deepEqual(
    stitchProblemPages(problem, lines).sort(),
    [0, 1],
    "both sheets own this problem — the user may be looking at either row",
  );
});

test("every problem kind resolves to at least one page, so none can be swallowed", () => {
  // ⚠ The guard is the point: a kind added later that names neither a page nor a
  // matchline would silently stop being displayed, exactly as this one did.
  const lines = [RIGHT_EDGE(0), LEFT_EDGE(0), ml("s", 1, 0, 0, 0, 50)];
  const problems = [
    { kind: "unreachable", page: 2 },
    { kind: "conflicting-placement", page: 1 },
    { kind: "same-page", pair: { fromId: "r0", toId: "l0" }, page: 0 },
    { kind: "unknown-matchline", id: "r0" },
    { kind: "length-mismatch", pair: { fromId: "r0", toId: "s" }, from: 100, to: 50 },
  ] as const;
  for (const p of problems) {
    assert.ok(
      stitchProblemPages(p, lines).length > 0,
      `${p.kind} reached no page, so its message can never be shown`,
    );
  }
});

test("⚠ a pairing naming a matchline that is gone resolves to nothing rather than throwing", () => {
  // `unknown-matchline` is exactly the case where the id no longer resolves, so
  // returning [] is correct — but it must not throw on the way there.
  assert.deepEqual(stitchProblemPages({ kind: "unknown-matchline", id: "ghost" }, []), []);
  assert.deepEqual(
    stitchProblemPages({ kind: "length-mismatch", pair: { fromId: "ghost", toId: "gone" }, from: 1, to: 2 }, []),
    [],
  );
});

test("a matchline cannot be matched to one on its own page", () => {
  const l = solveStitch(
    [RIGHT_EDGE(0), LEFT_EDGE(0)],
    [{ fromId: "r0", toId: "l0" }],
    0,
  );
  assert.equal(l.problems[0].kind, "same-page");
});

test("a pairing naming a matchline that no longer exists is reported", () => {
  const l = solveStitch([RIGHT_EDGE(0)], [{ fromId: "r0", toId: "gone" }], 0);
  assert.equal(l.problems[0].kind, "unknown-matchline");
});

test("⚠ a page two chains DISAGREE about is removed and reported", () => {
  // Keeping whichever chain arrived first is a silent wrong answer: the sheet
  // looks placed, and only a measurement across the seam reveals it.
  const lines = [
    RIGHT_EDGE(0), LEFT_EDGE(1), RIGHT_EDGE(1), LEFT_EDGE(2),
    // A second, contradictory route from sheet 0 straight to sheet 2.
    ml("x0", 0, 500, 0, 500, 100),
    ml("x2", 2, 0, 0, 0, 100),
  ];
  const l = solveStitch(
    lines,
    [
      { fromId: "r0", toId: "l1" },
      { fromId: "r1", toId: "l2" },
      { fromId: "x0", toId: "x2" },
    ],
    0,
  );
  assert.equal(l.placement.has(2), false);
  assert.ok(l.problems.some((p) => p.kind === "conflicting-placement"));
});

test("a cycle that AGREES is not a conflict", () => {
  // Sheet 2 reached twice by routes that put it in the same place is fine —
  // rejecting it would refuse a perfectly ordinary closed run of sheets.
  const lines = [
    RIGHT_EDGE(0), LEFT_EDGE(1), RIGHT_EDGE(1), LEFT_EDGE(2),
    ml("y0", 0, 200, 0, 200, 100),
    ml("y2", 2, 0, 0, 0, 100),
  ];
  const l = solveStitch(
    lines,
    [
      { fromId: "r0", toId: "l1" },
      { fromId: "r1", toId: "l2" },
      { fromId: "y0", toId: "y2" },
    ],
    0,
  );
  near(l.placement.get(2)!.dx, 200);
  assert.deepEqual(l.problems, []);
});

test("a sheet with no route to the root is reported, not dropped in silence", () => {
  const l = solveStitch([RIGHT_EDGE(0), LEFT_EDGE(1), ml("lonely", 5, 0, 0, 0, 100)], [], 0);
  const unreachable = l.problems.filter((p) => p.kind === "unreachable");
  assert.ok(unreachable.length >= 1);
  assert.equal(l.placement.has(5), false);
});

test("every problem kind has text that says what to do", () => {
  for (const k of Object.keys(STITCH_PROBLEM_TEXT)) {
    assert.ok(STITCH_PROBLEM_TEXT[k as keyof typeof STITCH_PROBLEM_TEXT].length > 30, k);
  }
});

// ── the composed view ───────────────────────────────────────────────────────

test("a region is placed by its page's transform", () => {
  const t = { rot: 0, dx: 100, dy: 0 };
  assert.deepEqual(placeRegion([{ x: 0, y: 0 }, { x: 10, y: 5 }], t), [
    { x: 100, y: 0 },
    { x: 110, y: 5 },
  ]);
});

test("bounds span the whole composed view", () => {
  const l = solveStitch([RIGHT_EDGE(0), LEFT_EDGE(1)], [{ fromId: "r0", toId: "l1" }], 0);
  const b = stitchBounds(
    [
      { page: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 100 }] },
      { page: 1, points: [{ x: 0, y: 0 }, { x: 100, y: 100 }] },
    ],
    l,
  )!;
  assert.deepEqual(b, { minX: 0, minY: 0, maxX: 200, maxY: 100 });
});

test("⚠ an UNPLACED page contributes nothing to the bounds", () => {
  // It is not in the view; letting it stretch the bounds would leave a blank
  // gap the size of a sheet and look like a rendering fault.
  const l = solveStitch([RIGHT_EDGE(0)], [], 0);
  const b = stitchBounds(
    [
      { page: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 100 }] },
      { page: 9, points: [{ x: 9000, y: 9000 }, { x: 9100, y: 9100 }] },
    ],
    l,
  )!;
  assert.deepEqual(b, { minX: 0, minY: 0, maxX: 100, maxY: 100 });
});

test("no placed regions gives null rather than an infinite box", () => {
  const l = solveStitch([], [], 0);
  assert.equal(stitchBounds([{ page: 7, points: [{ x: 0, y: 0 }] }], l), null);
});
