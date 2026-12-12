import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_STYLE_MARKS, customLineOf, offsetPolyline, styledLine } from "./lineStylePath.ts";
import type { CustomLineStyle } from "./lineStyleSets.ts";

/** §725's application clause — the geometry both renderers read. */

const RAIL: CustomLineStyle = {
  id: "rail",
  name: "Railroad",
  elements: [
    { kind: "line", id: "a", dash: [], width: 1, offset: 3 },
    { kind: "line", id: "b", dash: [], width: 1, offset: -3 },
    { kind: "vector", id: "t", points: [[0, -4], [0, 4]], interval: 10, offset: 0, closed: false },
  ],
};
const GAS: CustomLineStyle = { id: "gas", name: "Gas", elements: [{ kind: "line", id: "l", dash: [6, 3], width: 1, offset: 0 }, { kind: "text", id: "g", text: "GAS", size: 6, interval: 40, offset: 0 }] };
const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

test("an offset runs to the LEFT of travel, at the stated distance, on a straight run", () => {
  const off = offsetPolyline([{ x: 0, y: 0 }, { x: 100, y: 0 }], false, 3);
  assert.deepEqual(off, [{ x: 0, y: 3 }, { x: 100, y: 3 }]);
  assert.deepEqual(offsetPolyline([{ x: 0, y: 0 }, { x: 100, y: 0 }], false, -3), [{ x: 0, y: -3 }, { x: 100, y: -3 }]);
});

test("⚠ a corner is MITRED, so both runs stay at the offset distance from their segment", () => {
  const off = offsetPolyline([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], false, 2);
  // An L turning left: the inner corner sits 2 in from both edges.
  assert.ok(close(off[1].x, 98) && close(off[1].y, 2), JSON.stringify(off[1]));
});

test("⚠ a hairpin's mitre is CAPPED at 4× — a sharp corner does not shoot off the page", () => {
  const off = offsetPolyline([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 1 }], false, 2);
  const d = Math.hypot(off[1].x - 100, off[1].y);
  assert.ok(d <= 8 + 1e-9, `mitre length ${d}`);
});

test("a railroad: two rails either side and a tie every 10 pt across the run, scaled by the line width", () => {
  const g = styledLine(RAIL, [{ x: 0, y: 0 }, { x: 100, y: 0 }], false, 1)!;
  assert.deepEqual(g.strokes.map((s) => s.points[0].y), [3, -3]);
  assert.equal(g.marks.length, 10, "ties at 5, 15 … 95");
  const first = g.marks[0];
  assert.equal(first.kind, "vector");
  if (first.kind === "vector") assert.deepEqual(first.points.map((p) => [p.x, p.y]), [[5, -4], [5, 4]]);
  const at2 = styledLine(RAIL, [{ x: 0, y: 0 }, { x: 100, y: 0 }], false, 2)!;
  assert.deepEqual(at2.strokes.map((s) => [s.points[0].y, s.width]), [[6, 2], [-6, 2]], "offsets AND widths double at line width 2");
  assert.equal(at2.marks.length, 5, "the interval doubles too");
});

test("text marks follow the run's DIRECTION — a vertical run turns them 90°", () => {
  const g = styledLine(GAS, [{ x: 0, y: 0 }, { x: 0, y: 100 }], false, 1)!;
  const t = g.marks.filter((m) => m.kind === "text");
  assert.equal(t.length, 2, "an interval of 40 on 100 pt: marks at 20 and 60 (100 is the end of the run)");
  for (const m of t) if (m.kind === "text") assert.ok(close(m.angle, Math.PI / 2), `angle ${m.angle}`);
});

test("a CLOSED outline includes its closing edge", () => {
  const sq = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  assert.equal(styledLine(RAIL, sq, true, 1)!.marks.length, 40, "400 pt of outline, a tie every 10");
  assert.equal(styledLine(RAIL, sq, false, 1)!.marks.length, 30, "open: the fourth edge is not walked");
});

test("⚠⚠ ALL OR NOTHING: past the mark cap the custom style is not drawn — the markup falls back to its ordinary stroke", () => {
  const dense: CustomLineStyle = { ...RAIL, elements: [{ kind: "text", id: "x", text: "x", size: 1, interval: 0.01, offset: 0 }] };
  assert.equal(styledLine(dense, [{ x: 0, y: 0 }, { x: 100, y: 0 }], false, 1), null, `over ${MAX_STYLE_MARKS} marks`);
});

test("⚠ the snapshot is RE-VALIDATED — a broken one is ignored, never repaired", () => {
  assert.deepEqual(customLineOf({ customLine: RAIL }), RAIL);
  assert.equal(customLineOf({ customLine: { ...RAIL, elements: [] } }), null);
  assert.equal(customLineOf({}), null);
});
