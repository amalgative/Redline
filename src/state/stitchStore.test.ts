import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { stitchOf, useStitchStore } from "./stitchStore.ts";
import { EMPTY_STITCH } from "../engine/pages/stitchDoc.ts";
import type { StitchRegion } from "../engine/pages/stitchDoc.ts";
import type { Matchline } from "../engine/pages/stitch.ts";

/**
 * Per-document stitching data.
 *
 * ## What this store is responsible for, and what it is not
 *
 * The pairing RULES live in `engine/pages/stitchDoc.ts` and are tested there —
 * the store's own docstring says so, and that separation is deliberate. What is
 * left here, and was untested, is the `byDoc` map: **per-document isolation and
 * the default.**
 *
 * ⚠⚠ **Isolation is the one that corrupts a drawing set.** Every mutation runs
 * through `patch(byDoc, docId, …)`, which seeds a missing entry from
 * `EMPTY_STITCH`. Get that spread wrong and adding a region to sheet B mutates
 * sheet A's array — and because `EMPTY_STITCH` is a module-level object, a
 * mutation of the seed would leak into every document opened afterwards, in the
 * same session, with nothing to point at.
 *
 * ⚠ `EMPTY_STITCH.includeMarkups` is TRUE by §1757. A default of `false` would
 * silently drop every markup from a stitched result — the drawing composes, the
 * annotations vanish.
 */

const S = () => useStitchStore.getState();
const A = "doc-A";
const B = "doc-B";

const region = (id: string, page = 0): StitchRegion => ({
  id, page, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
});
const matchline = (id: string, page = 0): Matchline => ({
  id, page, name: id, a: { x: 0, y: 0 }, b: { x: 10, y: 0 },
});

beforeEach(() => useStitchStore.setState({ byDoc: {} }));

test("⚠⚠ an unknown or null document yields the EMPTY default, not undefined", () => {
  // Callers destructure `.regions` straight off this; undefined would throw in
  // the panel rather than showing an empty state.
  assert.deepEqual(S().ofDoc("never-opened"), EMPTY_STITCH);
  assert.deepEqual(S().ofDoc(null), EMPTY_STITCH);
  assert.deepEqual(stitchOf(null), EMPTY_STITCH, "the non-React reader must agree");
});

test("⚠⚠ §1757: includeMarkups DEFAULTS TO TRUE — false would silently drop every markup", () => {
  assert.equal(EMPTY_STITCH.includeMarkups, true, "the spec default has been inverted");
  assert.equal(S().ofDoc("fresh").includeMarkups, true, "a fresh document must inherit the default");
  S().addRegion(A, region("r1"));
  assert.equal(S().ofDoc(A).includeMarkups, true, "seeding a document must preserve the default");
});

test("⚠⚠ ISOLATION: mutating one document never touches another", () => {
  S().addRegion(A, region("a1"));
  S().addMatchline(A, matchline("am1"));
  S().addRegion(B, region("b1"));
  S().addMatchline(B, matchline("bm1"));

  assert.deepEqual(S().ofDoc(A).regions.map((r) => r.id), ["a1"]);
  assert.deepEqual(S().ofDoc(B).regions.map((r) => r.id), ["b1"]);
  assert.deepEqual(S().ofDoc(A).matchlines.map((m) => m.id), ["am1"]);
  assert.deepEqual(S().ofDoc(B).matchlines.map((m) => m.id), ["bm1"]);

  // Removing from one must leave the other whole.
  S().removeRegion(A, "a1");
  assert.deepEqual(S().ofDoc(A).regions, []);
  assert.deepEqual(S().ofDoc(B).regions.map((r) => r.id), ["b1"], "removing from A emptied B");
});

test("⚠⚠ EMPTY_STITCH is never MUTATED — it seeds every document opened afterwards", () => {
  // The seed is a module-level object. If `patch` pushed into its arrays rather
  // than replacing them, every later document would start with another
  // document's regions, in the same session, with nothing to point at.
  S().addRegion(A, region("a1"));
  S().addMatchline(A, matchline("am1"));
  S().setIncludeMarkups(A, false);
  S().setPair(A, "am1", null);

  assert.deepEqual(EMPTY_STITCH.regions, [], "EMPTY_STITCH.regions was mutated");
  assert.deepEqual(EMPTY_STITCH.matchlines, [], "EMPTY_STITCH.matchlines was mutated");
  assert.deepEqual(EMPTY_STITCH.pairs, [], "EMPTY_STITCH.pairs was mutated");
  assert.equal(EMPTY_STITCH.includeMarkups, true, "EMPTY_STITCH.includeMarkups was mutated");
  assert.deepEqual(S().ofDoc("opened-later"), EMPTY_STITCH, "a later document inherited state from A");
});

test("⚠ setIncludeMarkups is per-document, not global", () => {
  S().addRegion(A, region("a1"));
  S().addRegion(B, region("b1"));
  S().setIncludeMarkups(A, false);
  assert.equal(S().ofDoc(A).includeMarkups, false);
  assert.equal(S().ofDoc(B).includeMarkups, true, "the setting leaked across documents");
});

test("⚠ clearDoc removes one document's data and leaves the rest", () => {
  S().addRegion(A, region("a1"));
  S().addRegion(B, region("b1"));
  S().clearDoc(A);
  assert.deepEqual(S().ofDoc(A), EMPTY_STITCH, "a cleared document falls back to the default");
  assert.deepEqual(S().ofDoc(B).regions.map((r) => r.id), ["b1"]);
  // Clearing an absent document must be a no-op rather than seeding one.
  const before = S().byDoc;
  S().clearDoc("never-opened");
  assert.equal(S().byDoc, before, "clearing an unknown document changed the map");
});

test("⚠ setDoc replaces a document's data wholesale", () => {
  S().addRegion(A, region("a1"));
  S().setDoc(A, { ...EMPTY_STITCH, regions: [region("replaced")], matchlines: [], pairs: [], includeMarkups: false });
  assert.deepEqual(S().ofDoc(A).regions.map((r) => r.id), ["replaced"]);
  assert.equal(S().ofDoc(A).includeMarkups, false);
});

test("⚠⚠ every mutation DELEGATES to stitchDoc — the pairing rules must not be re-implemented here", () => {
  // The rule that matters: re-pointing a Match-to must RELEASE both matchlines'
  // previous partners, or the solver quietly drops a page. It is written once,
  // in stitchDoc, and this asserts the store actually goes through it.
  S().addMatchline(A, matchline("m1", 0));
  S().addMatchline(A, matchline("m2", 1));
  S().addMatchline(A, matchline("m3", 2));

  S().setPair(A, "m1", "m2");
  assert.equal(S().ofDoc(A).pairs.length, 1, "pairing did not record");

  // Re-point m1 at m3: m2 must be released rather than left half-paired.
  S().setPair(A, "m1", "m3");
  const pairs = S().ofDoc(A).pairs;
  const involved = pairs.flatMap((p) => [p.fromId, p.toId]);
  assert.ok(!involved.includes("m2"), `m2 was left paired after being replaced: ${JSON.stringify(pairs)}`);
  assert.equal(pairs.length, 1, "re-pointing produced a second pair instead of replacing");

  // Unpairing clears it entirely.
  S().setPair(A, "m1", null);
  assert.deepEqual(S().ofDoc(A).pairs, [], "unpairing left a pair behind");
});

test("⚠ renameMatchline and removeMatchline go through the engine too", () => {
  S().addMatchline(A, matchline("m1"));
  S().renameMatchline(A, "m1", "North edge");
  assert.equal(S().ofDoc(A).matchlines[0].name, "North edge");
  S().removeMatchline(A, "m1");
  assert.deepEqual(S().ofDoc(A).matchlines, []);
});

test("⚠⚠ eraseAll clears ONE document — the Erase All button must not empty the whole set", () => {
  S().addRegion(A, region("a1"));
  S().addMatchline(A, matchline("am1"));
  S().addRegion(B, region("b1"));
  S().eraseAll(A);
  assert.deepEqual(S().ofDoc(A).regions, []);
  assert.deepEqual(S().ofDoc(A).matchlines, []);
  assert.deepEqual(S().ofDoc(B).regions.map((r) => r.id), ["b1"], "Erase All reached another document");
});
