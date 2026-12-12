import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_STITCH,
  eraseAll,
  matchToOptions,
  nextMatchlineName,
  pageContents,
  partnerOf,
  removeMatchline,
  removeRegion,
  renameMatchline,
  setPair,
  stitchPages,
  type DocStitch,
} from "./stitchDoc.ts";
import { solveStitch } from "./stitch.ts";
import type { Matchline } from "./stitch.ts";

/**
 * §1742-1760 — the Stitching panel's document model.
 *
 * These guard the edits the panel makes, and one thing in particular: a pairing
 * left behind by a "replaced" Match-to selection makes a page reachable by two
 * disagreeing chains, and the solver's answer to that is to REMOVE the page. The
 * sheet disappears from the composed view and the dropdown looked like it simply
 * changed a value.
 */

const ml = (id: string, page: number, name: string, ax = 0, ay = 0, bx = 0, by = 100): Matchline => ({
  id,
  page,
  name,
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
});

const doc = (over: Partial<DocStitch> = {}): DocStitch => ({ ...EMPTY_STITCH, ...over });

const THREE = doc({
  matchlines: [ml("a", 0, "Matchline 1"), ml("b", 1, "Matchline 2"), ml("c", 2, "Matchline 3")],
});

// ── §1757 default ───────────────────────────────────────────────────────────

test("§1757 — Include markups is ON by default", () => {
  assert.equal(EMPTY_STITCH.includeMarkups, true);
});

// ── §1755 Match to ──────────────────────────────────────────────────────────

test("§1755 — Match to offers matchlines on OTHER pages only", () => {
  const d = doc({ matchlines: [ml("a", 0, "1"), ml("a2", 0, "1b"), ml("b", 1, "2")] });
  const opts = matchToOptions(d, "a").map((m) => m.id);
  assert.deepEqual(opts, ["b"]);
  assert.ok(!opts.includes("a2"), "same page would only ever produce a 'same-page' problem");
  assert.ok(!opts.includes("a"), "and a matchline cannot match itself");
});

test("pairing is symmetric — partnerOf works from either end", () => {
  const d = setPair(THREE, "a", "b");
  assert.equal(partnerOf(d, "a"), "b");
  assert.equal(partnerOf(d, "b"), "a");
  assert.equal(partnerOf(d, "c"), null);
});

test("⚠ re-pointing Match to REPLACES the pairing, it does not add one", () => {
  // The defect this exists for: keep both and page 1 is reachable two ways, so
  // solveStitch removes it and reports conflicting-placement — a vanished sheet
  // from a dropdown that looked like it just changed a value.
  let d = setPair(THREE, "a", "b");
  d = setPair(d, "a", "c");
  assert.equal(d.pairs.length, 1, `expected one pairing, got ${JSON.stringify(d.pairs)}`);
  assert.equal(partnerOf(d, "a"), "c");
  assert.equal(partnerOf(d, "b"), null, "b must be released, not left half-paired");
});

test("⚠ pairing a matchline that was already someone else's partner releases them", () => {
  let d = setPair(THREE, "a", "b");
  d = setPair(d, "c", "b"); // b is stolen from a
  assert.equal(d.pairs.length, 1);
  assert.equal(partnerOf(d, "b"), "c");
  assert.equal(partnerOf(d, "a"), null);
});

test("a null target clears the pairing", () => {
  const d = setPair(setPair(THREE, "a", "b"), "a", null);
  assert.deepEqual(d.pairs, []);
});

test("same-page and self pairings are refused, not stored for the solver to reject", () => {
  const d = doc({ matchlines: [ml("a", 0, "1"), ml("a2", 0, "2")] });
  assert.deepEqual(setPair(d, "a", "a2").pairs, [], "same page");
  assert.deepEqual(setPair(d, "a", "a").pairs, [], "itself");
  assert.deepEqual(setPair(d, "a", "nope").pairs, [], "a matchline that does not exist");
});

test("the model the panel produces actually solves", () => {
  // End-to-end against the real solver: two sheets, one join, both placed.
  const d = setPair(
    doc({ matchlines: [ml("a", 0, "M1", 100, 0, 100, 200), ml("b", 1, "M2", 0, 0, 0, 200)] }),
    "a",
    "b",
  );
  const layout = solveStitch(d.matchlines, d.pairs, 0);
  assert.deepEqual(layout.problems, [], JSON.stringify(layout.problems));
  assert.equal(layout.placement.size, 2);
});

// ── §1753 rename ────────────────────────────────────────────────────────────

test("§1753 — rename, trimmed; a blank name is refused", () => {
  assert.equal(renameMatchline(THREE, "a", "  North wing  ").matchlines[0].name, "North wing");
  assert.equal(renameMatchline(THREE, "a", "   ").matchlines[0].name, "Matchline 1");
});

test("default names do not collide, so the Match to list stays readable", () => {
  const d = doc({ matchlines: [ml("a", 0, "Matchline 1")] });
  assert.equal(nextMatchlineName(d), "Matchline 2");
  // A rename can free or take a number; the next one must still be unique.
  const renamed = renameMatchline(d, "a", "Matchline 2");
  assert.notEqual(nextMatchlineName(renamed), "Matchline 2");
});

// ── removal ─────────────────────────────────────────────────────────────────

test("⚠ removing a matchline removes its pairing too", () => {
  // A pair pointing at a deleted matchline surfaces as 'unknown-matchline' — a
  // problem naming something the user can no longer see anywhere.
  const d = removeMatchline(setPair(THREE, "a", "b"), "a");
  assert.deepEqual(d.pairs, []);
  assert.equal(d.matchlines.length, 2);
  assert.deepEqual(solveStitch(d.matchlines, d.pairs, 1).problems.filter(
    (p) => p.kind === "unknown-matchline",
  ), []);
});

test("removing a region leaves matchlines alone", () => {
  const d = doc({
    regions: [{ id: "r1", page: 0, points: [{ x: 0, y: 0 }] }],
    matchlines: [ml("a", 0, "1")],
  });
  const after = removeRegion(d, "r1");
  assert.deepEqual(after.regions, []);
  assert.equal(after.matchlines.length, 1);
});

test("§1759 — Erase All clears layout but KEEPS the Include markups preference", () => {
  const d = eraseAll({
    ...setPair(THREE, "a", "b"),
    regions: [{ id: "r", page: 0, points: [{ x: 0, y: 0 }] }],
    includeMarkups: false,
  });
  assert.deepEqual(d.regions, []);
  assert.deepEqual(d.matchlines, []);
  assert.deepEqual(d.pairs, []);
  assert.equal(d.includeMarkups, false, "a setting is not part of 'all matchlines and regions'");
});

// ── §1747-1749 the panel's rows ─────────────────────────────────────────────

test("§1747 — rows are the pages carrying anything, ascending and deduped", () => {
  const d = doc({
    regions: [
      { id: "r1", page: 4, points: [] },
      { id: "r2", page: 0, points: [] },
    ],
    matchlines: [ml("a", 4, "1"), ml("b", 2, "2")],
  });
  assert.deepEqual(stitchPages(d), [0, 2, 4]);
});

test("§1749 — an expanded page shows its own regions and matchlines", () => {
  const d = doc({
    regions: [
      { id: "r1", page: 1, points: [] },
      { id: "r2", page: 2, points: [] },
    ],
    matchlines: [ml("a", 1, "1"), ml("b", 2, "2")],
  });
  const p1 = pageContents(d, 1);
  assert.deepEqual(p1.regions.map((r) => r.id), ["r1"]);
  assert.deepEqual(p1.matchlines.map((m) => m.id), ["a"]);
});

test("every edit returns a NEW top-level object, so React sees the change", () => {
  // zustand compares by reference; mutating in place renders nothing. Only the
  // top-level object must be fresh — setPair deliberately reuses the untouched
  // `matchlines` array, which is correct and worth not "fixing".
  const base = setPair(THREE, "a", "b");
  for (const [label, next] of [
    ["rename", renameMatchline(base, "a", "x")],
    ["setPair", setPair(base, "a", "c")],
    ["removeMatchline", removeMatchline(base, "a")],
    ["eraseAll", eraseAll(base)],
  ] as const) {
    assert.notEqual(next, base, `${label} returned the same object`);
  }
  // Each edit replaces the collection it actually touches, and only that one.
  assert.notEqual(renameMatchline(base, "a", "x").matchlines, base.matchlines);
  assert.notEqual(removeMatchline(base, "a").matchlines, base.matchlines);
  assert.notEqual(setPair(base, "a", "c").pairs, base.pairs);
  // The original is never written through.
  assert.equal(base.pairs.length, 1, "base must be untouched by all of the above");
  assert.equal(base.matchlines[0].name, "Matchline 1");
});
