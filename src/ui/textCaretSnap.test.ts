import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MIN_REACH_PX, decideCaret, distToRect, reachOf, type RunRect } from "./textCaretSnap.ts";
import { stripComments } from "../engine/testing/stripComments.ts";

/**
 * The text-drag caret rule — see `textCaretSnap.ts` for the defect.
 *
 * ⚠ The rects below are the ones MEASURED on `fixtures/plotted-text.pdf` at the
 * fitted 36 % view (client px), in the layer's DOM order: the title block's
 * "CANAL BRANCH LIBRARY" first, then the notes heading, then the first note
 * line 3.9 px under it. The gap between the heading and the note line is where
 * the browser answered "layer DIV, child 13" and the highlight went to the
 * title block.
 */
const CANAL: RunRect = { left: 1159.5, top: 283.8, right: 1225.0, bottom: 288.9 };
const HEADING: RunRect = { left: 979, top: 141.3, right: 1009.8, bottom: 144.9 };
const NOTE1: RunRect = { left: 979, top: 148.8, right: 1058.2, bottom: 151.3 };
const RUNS = [CANAL, HEADING, NOTE1];
const iCANAL = 0;
const iHEADING = 1;
const iNOTE1 = 2;

test("distToRect is 0 inside, and Euclidean outside a corner", () => {
  assert.equal(distToRect(HEADING, 990, 143), 0);
  assert.equal(distToRect({ left: 0, top: 0, right: 10, bottom: 10 }, 13, 14), 5);
});

test("reach is the run's own height, floored at MIN_REACH_PX", () => {
  assert.equal(reachOf(HEADING), MIN_REACH_PX); // 3.6 px tall — the floor wins
  assert.equal(reachOf({ left: 0, top: 0, right: 10, bottom: 20 }), 20);
});

test("THE DEFECT: a pointer in the gap under the heading resolves to the HEADING, not the DOM-index run", () => {
  // 1.2 px under the heading's box; the browser answered with the layer DIV.
  const d = decideCaret(RUNS, null, 995, 146.1);
  assert.equal(d.kind, "snap");
  assert.ok(d.kind === "snap" && d.index === iHEADING, `snapped to ${JSON.stringify(d)}`);
});

test("a browser caret in a FAR run (the title block) is overruled for the nearest run", () => {
  // This is the shape of the DOM-index answer: the browser's run is CANAL,
  // ~140 px away, while the pointer sits on the heading's line.
  const d = decideCaret(RUNS, iCANAL, 995, 143);
  assert.ok(d.kind === "snap" && d.index === iHEADING, JSON.stringify(d));
});

test("a browser caret in the run the pointer is ON is kept", () => {
  assert.deepEqual(decideCaret(RUNS, iHEADING, 995, 143), { kind: "browser" });
  assert.deepEqual(decideCaret(RUNS, iNOTE1, 1030, 150), { kind: "browser" });
});

test("within reach is NOT enough: a nearer run beats the browser's", () => {
  // 0.4 px under the heading, 3.5 px above the note line — both within reach.
  const d = decideCaret(RUNS, iNOTE1, 995, 145.3);
  assert.ok(d.kind === "snap" && d.index === iHEADING, JSON.stringify(d));
});

test("nothing within reach → none (the drag keeps the extent it had)", () => {
  assert.deepEqual(decideCaret(RUNS, null, 600, 500), { kind: "none" });
  // …even when the browser DID name a run — that run is far away.
  assert.deepEqual(decideCaret(RUNS, iCANAL, 600, 500), { kind: "none" });
  assert.deepEqual(decideCaret([], null, 0, 0), { kind: "none" });
});

test("the snap point is clamped INSIDE the run, and the side follows the pointer", () => {
  const left = decideCaret(RUNS, null, 975, 143);
  assert.ok(left.kind === "snap");
  assert.ok(left.kind === "snap" && left.x > HEADING.left && left.x < HEADING.right);
  assert.ok(left.kind === "snap" && left.y > HEADING.top && left.y < HEADING.bottom);
  assert.equal(left.kind === "snap" && left.side, "start");
  const right = decideCaret(RUNS, null, 1013, 143);
  assert.equal(right.kind === "snap" && right.side, "end");
  assert.ok(right.kind === "snap" && right.x < HEADING.right);
});

test("an empty (zero-area) run is never a target", () => {
  const empty: RunRect = { left: 995, top: 146, right: 995, bottom: 146 };
  const d = decideCaret([empty, HEADING], null, 995, 146.1);
  assert.ok(d.kind === "snap" && d.index === 1, JSON.stringify(d));
});

test("a tie in distance goes to the run on the pointer's LINE", () => {
  // Pointer 2 px right of A's end (on its line) and 2 px above B's top-left.
  const A: RunRect = { left: 0, top: 0, right: 10, bottom: 4 };
  const B: RunRect = { left: 12, top: 6, right: 40, bottom: 10 };
  const d = decideCaret([B, A], null, 12, 4);
  assert.ok(d.kind === "snap" && d.index === 1, JSON.stringify(d));
});

/**
 * ⚠ Source-text checks for the Viewport half, which no test here can render
 * (this repo has no jsdom). `probe-highlighttarget.mjs` drives it; these only
 * pin that the wiring the probe depends on is still there.
 */
test("Viewport routes every text-drag caret through decideCaret, and re-asserts against native extension", () => {
  const src = stripComments(
    readFileSync(fileURLToPath(new URL("./Viewport.tsx", import.meta.url)), "utf8"),
  );
  assert.ok(/=\s*decideCaret\s*\(/.test(src), "textCaretAt no longer calls decideCaret");
  assert.ok(
    /addEventListener\(\s*"selectionchange"\s*,\s*reassert\s*\)/.test(src),
    "the selectionchange re-assertion is not installed",
  );
  assert.ok(
    /addEventListener\(\s*"pointerup"\s*,\s*reassert\s*,\s*true\s*\)/.test(src),
    "the capture-phase pointerup re-assertion is not installed",
  );
});
