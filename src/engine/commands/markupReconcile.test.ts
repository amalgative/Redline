import { test } from "node:test";
import assert from "node:assert/strict";
import { reconciled } from "./markupReconcile.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * §H12.2 — undo that leaves other people's markups alone.
 *
 * ## ⚠⚠⚠ THE PROPERTY EVERY TEST HERE IS ABOUT
 *
 * **A markup in neither snapshot is not this command's business.** Three sites
 * used to undo by writing an array captured when the command was built, which
 * restores what the command changed *and deletes everything that has appeared
 * since*. Single-user nothing writes in between, so it has never been visible —
 * which is exactly why it needs a test rather than a fix and a shrug.
 *
 * ⚠ `reconciled` is pure so this needs no store. The command-level proof, that
 * the wiring actually reaches it, is in `markupCommands.collab.test.ts`.
 */

const m = (id: string, over: Partial<Markup> = {}): Markup =>
  ({
    id, page: 0, layerId: null, type: "rectangle",
    x: 10, y: 20, width: 30, height: 40,
    strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
    author: "me", createdAt: 0, subject: "Rectangle",
    ...over,
  }) as Markup;

const ids = (list: readonly Markup[]) => list.map((x) => x.id);

/* ── the single-user contract: identical to what it replaced ─────────────── */

/**
 * ⚠⚠ **THE CONTROL, and it is the one that makes this a refactor rather than a
 * behaviour change.** With nothing foreign in the document, reconciling is a
 * whole-array restore — same ids, same order, same objects.
 */
test("⚠⚠ with nothing foreign present, it IS the old whole-array restore", () => {
  const before = [m("a"), m("b"), m("c")];
  const after = [m("c"), m("a"), m("b")];
  assert.deepEqual(ids(reconciled(after, after, before)), ["a", "b", "c"]);
  assert.deepEqual(ids(reconciled(before, before, after)), ["c", "a", "b"]);
});

test("a changed markup comes back with the snapshot's version, not the current one", () => {
  const before = [m("a", { x: 1 })];
  const current = [m("a", { x: 999 })];
  const out = reconciled(current, current, before);
  assert.equal(out.length, 1);
  assert.equal((out[0] as { x: number }).x, 1);
});

/* ── ⚠⚠⚠ the property, three ways ───────────────────────────────────────── */

/**
 * ⚠⚠⚠ **THE TEST THAT WOULD HAVE FAILED BEFORE.** `zed` is in neither
 * snapshot — a colleague drew it between the `do` and the `undo`. The old code
 * wrote `before` straight back and it was gone.
 */
test("⚠⚠⚠ a markup in NEITHER snapshot survives an undo", () => {
  const before = [m("a"), m("b")];
  const current = [m("a"), m("zed", { author: "sam" }), m("b")];
  const out = reconciled(current, before, before);
  assert.ok(ids(out).includes("zed"), `zed must survive: ${ids(out).join(",")}`);
  assert.deepEqual(ids(out), ["a", "zed", "b"], "…and it must not move, either");
});

/**
 * ⚠⚠ **AND IT KEEPS ITS SLOT WHEN THE OWNED IDS ARE REORDERED.** Pushing a
 * colleague's cloud to the front of the sheet because somebody pressed ⌘Z is a
 * visible change to a drawing they are looking at.
 */
test("⚠⚠ a foreign markup keeps its INDEX while the owned ones are permuted", () => {
  const before = [m("a"), m("b"), m("c")];
  const after = [m("c"), m("a"), m("b")];
  const current = [m("c"), m("zed", { author: "sam" }), m("a"), m("b")];
  const out = reconciled(current, after, before);
  assert.deepEqual(ids(out), ["a", "zed", "b", "c"]);
  assert.equal(ids(out).indexOf("zed"), 1, "the foreign slot is untouched");
});

/**
 * ⚠⚠⚠ **`from` IS THE COMMAND'S OWN SNAPSHOT, NEVER THE LIVE ARRAY — AND
 * PASSING THE LIVE ARRAY REINTRODUCES THE EXACT BUG THROUGH THE NEW API.**
 *
 * ▶ Not hypothetical: the first draft of the test above passed
 * `reconciled(current, current, before)` because it read naturally, and `zed`
 * was deleted. Everything foreign becomes "owned", so everything foreign is
 * removed — a whole-array restore wearing a reconcile's name, and every other
 * test in this file still passes.
 *
 * This pins the misuse so the next person meets it as a failing test rather
 * than as a colleague's missing markup.
 */
test("⚠⚠⚠ passing the LIVE array as `from` is the old bug — pinned, not endorsed", () => {
  const before = [m("a")];
  const current = [m("a"), m("zed", { author: "sam" })];
  assert.deepEqual(
    ids(reconciled(current, current, before)),
    ["a"],
    "this is what MISUSE looks like: zed is gone. `from` must be the command's own `after`.",
  );
  assert.deepEqual(ids(reconciled(current, [], before)), ["a", "zed"], "…and this is correct use");
});

test("⚠ a markup this command ADDED is removed; a foreign one is not", () => {
  const before = [m("a")];
  const after = [m("a"), m("mine")];
  const current = [m("a"), m("mine"), m("zed", { author: "sam" })];
  const out = reconciled(current, after, before);
  assert.deepEqual(ids(out), ["a", "zed"]);
});

/**
 * ⚠ A page-delete undo: the markups are gone from the document entirely and
 * come back. They have no slot to be permuted into, so they land at the end —
 * stated here because it IS a visible z-order change, and the alternative is
 * not restoring them.
 */
test("⚠ markups the document no longer has are re-inserted, at the end", () => {
  const before = [m("a"), m("gone1"), m("gone2")];
  const current = [m("a"), m("zed", { author: "sam" })];
  const out = reconciled(current, [], before);
  assert.deepEqual(ids(out), ["a", "zed", "gone1", "gone2"]);
});

/**
 * ⚠⚠ **`from` EMPTY MEANS "REMOVE NOTHING", and that is the default for every
 * page command.** Only `PastePagesCommand` creates markups, so only it names
 * any — and a base class that removed whatever was not in the snapshot would
 * delete a colleague's work on every page rotate.
 */
test("⚠⚠ an empty `from` removes nothing at all", () => {
  const before = [m("a")];
  const current = [m("a"), m("b"), m("c")];
  assert.deepEqual(ids(reconciled(current, [], before)), ["a", "b", "c"]);
});

test("an empty document reconciles to the snapshot", () => {
  assert.deepEqual(ids(reconciled([], [], [m("a"), m("b")])), ["a", "b"]);
});

test("⚠ reconciling to nothing removes only what was owned", () => {
  const owned = [m("a"), m("b")];
  const current = [m("a"), m("zed", { author: "sam" }), m("b")];
  assert.deepEqual(ids(reconciled(current, owned, [])), ["zed"]);
});
