import { test } from "node:test";
import assert from "node:assert/strict";
import type { Markup } from "../scene/markup.ts";
import { MemoryVersionStore, commitMarkups } from "./repo.ts";
import { AUTO_COMMIT_MESSAGE, adviseCommitBefore, hasUncommittedChanges, shouldAutoCommit } from "./cadence.ts";

/**
 * Commit cadence, against `spec_hard.md` §H2.5.
 *
 * The two halves are in tension and both are tested as such: the offer must
 * appear when there is something to lose (or the `pdfHash` refusal strands the
 * user), and must NOT appear when there is not (or it trains people to dismiss
 * it, and then it is not there on the one occasion it mattered).
 */

const PDF = "a".repeat(64);

function rect(id: string, x: number): Markup {
  return {
    id,
    type: "rectangle",
    page: 0,
    layerId: null,
    geo: { box: { x0: x, y0: 0, x1: x + 10, y1: 10 } },
    style: {
      strokeColor: "#ff0000",
      strokeWidth: 1,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
    },
    meta: { author: "dev", created: 1000, subject: "Rectangle" },
  } as unknown as Markup;
}

const commit = (store: MemoryVersionStore, markups: Markup[], message = "c") =>
  commitMarkups(store, { markups, pdfHash: PDF, message, author: "dev", timestamp: 1 });

// ── When the offer MUST appear ────────────────────────────────────────────

test("⚠⚠ §H2.5 — markups that were NEVER committed get the offer", async () => {
  const advice = await adviseCommitBefore(new MemoryVersionStore(), [rect("m1", 0)], "Slip Sheet");
  assert.equal(advice.offer, true);
  assert.equal(advice.reason, "never-committed");
  assert.equal(advice.markupCount, 1);
  assert.match(advice.message, /Slip Sheet/, "the message must name the operation");
  assert.match(advice.message, /Commit first\?/);
});

test("⚠⚠ §H2.5 — changes since the tip commit get the offer", async () => {
  const store = new MemoryVersionStore();
  await commit(store, [rect("m1", 0), rect("m2", 20)]);
  const advice = await adviseCommitBefore(store, [rect("m1", 0), rect("m2", 25)], "Replace Pages");
  assert.equal(advice.offer, true);
  assert.equal(advice.reason, "uncommitted-changes");
  assert.match(advice.message, /Replace Pages/);
  assert.match(advice.message, /since v0\.00\.001/, "the message must name the version being left behind");
});

// ── When it MUST NOT ──────────────────────────────────────────────────────

test("⚠ an unversioned document gets NO offer — there is nowhere to commit to", async () => {
  const advice = await adviseCommitBefore(null, [rect("m1", 0)], "Slip Sheet");
  assert.equal(advice.offer, false);
  assert.equal(advice.reason, "unversioned");
  assert.equal(advice.message, "", "a non-offer must carry no message to show");
});

test("⚠ a document with NO MARKUPS gets no offer, even when it has history", async () => {
  const store = new MemoryVersionStore();
  await commit(store, [rect("m1", 0)]);
  const advice = await adviseCommitBefore(store, [], "Slip Sheet");
  assert.equal(advice.offer, false);
  assert.equal(advice.reason, "nothing-to-commit");
});

test("⚠ nothing changed since the tip — no offer", async () => {
  const store = new MemoryVersionStore();
  const markups = [rect("m1", 0), rect("m2", 20)];
  await commit(store, markups);
  const advice = await adviseCommitBefore(store, markups, "Slip Sheet");
  assert.equal(advice.offer, false);
  assert.equal(advice.reason, "no-changes");
});

test("⚠ the same markups REBUILT (not the same objects) still count as unchanged", async () => {
  // The realistic shape: the scene store hands back fresh objects every render.
  // Comparing by identity would offer a commit on every single operation.
  const store = new MemoryVersionStore();
  await commit(store, [rect("m1", 0), rect("m2", 20)]);
  const advice = await adviseCommitBefore(store, [rect("m1", 0), rect("m2", 20)], "Slip Sheet");
  assert.equal(advice.offer, false, "rebuilt-but-identical markups must not trigger the offer");
});

// ── hasUncommittedChanges, where the comparison actually lives ────────────

test("⚠⚠ a swap that leaves the COUNT identical is still a change", async () => {
  // Two added, two deleted: a count check reports "no changes" and the user
  // loses both. This is why the comparison is content-addressed.
  const store = new MemoryVersionStore();
  await commit(store, [rect("a", 0), rect("b", 20), rect("c", 40)]);
  const swapped = [rect("a", 0), rect("d", 60), rect("e", 80)];
  assert.equal(swapped.length, 3, "the counts must match or this test proves nothing");
  assert.equal(await hasUncommittedChanges(store, swapped), true);
});

test("a moved markup is a change; a re-created identical one is not", async () => {
  const store = new MemoryVersionStore();
  await commit(store, [rect("m1", 0)]);
  assert.equal(await hasUncommittedChanges(store, [rect("m1", 5)]), true, "moved");
  assert.equal(await hasUncommittedChanges(store, [rect("m1", 0)]), false, "identical");
});

test("adding or deleting a markup is a change", async () => {
  const store = new MemoryVersionStore();
  await commit(store, [rect("m1", 0)]);
  assert.equal(await hasUncommittedChanges(store, [rect("m1", 0), rect("m2", 20)]), true, "added");
  assert.equal(await hasUncommittedChanges(store, []), true, "deleted");
});

test("⚠ an EMPTY document with no history is UNCHANGED, not changed", async () => {
  // Otherwise a brand-new document offers to commit zero markups.
  const store = new MemoryVersionStore();
  assert.equal(await hasUncommittedChanges(store, []), false);
  assert.equal(await hasUncommittedChanges(store, [rect("m1", 0)]), true);
});

test("⚠ changes are measured against the TIP, not the first commit", async () => {
  const store = new MemoryVersionStore();
  await commit(store, [rect("m1", 0)], "first");
  await commit(store, [rect("m1", 5)], "second");
  // Matches the tip → unchanged, even though it differs from commit 1.
  assert.equal(await hasUncommittedChanges(store, [rect("m1", 5)]), false);
  // Matches commit 1 → CHANGED, because the tip is what we are ahead of.
  assert.equal(await hasUncommittedChanges(store, [rect("m1", 0)]), true);
});

// ── Auto-commit: off unless asked ────────────────────────────────────────

test("⚠⚠ §H2.5 — auto-commit is OFF unless the user opted in", async () => {
  assert.equal(shouldAutoCommit({ autoCommit: false }, true), false, "must not commit when off");
  assert.equal(shouldAutoCommit({ autoCommit: true }, true), true);
});

test("⚠ auto-commit does nothing when nothing changed — no empty history entries", async () => {
  assert.equal(shouldAutoCommit({ autoCommit: true }, false), false);
  assert.equal(shouldAutoCommit({ autoCommit: false }, false), false);
});

test("an auto-commit says in its message where it came from", () => {
  assert.match(AUTO_COMMIT_MESSAGE, /Autosave/);
});
