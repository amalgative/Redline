import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { RECENT_LIMIT, useRecentFilesStore } from "./recentFilesStore.ts";

/**
 * The Open Recent list.
 *
 * ⚠⚠ **Three rules have to hold together, and each hides the others' failures.**
 * `record` must move an existing path to the FRONT, must not duplicate it, and
 * must cap the list. Get the dedup wrong and the cap hides it — the list still
 * looks like twelve entries, just twelve copies of the same three files.
 * Get the cap wrong and the menu grows without bound, which nobody notices until
 * it is unusable. So the three are swept together, over a run long enough to
 * exercise the cap repeatedly.
 *
 * ⚠ `openedAt` comes from `Date.now()` inside the store, so it is never asserted
 * exactly here — only that re-recording a path REFRESHES it, which is what makes
 * the list an ordering rather than a set.
 */

const s = () => useRecentFilesStore.getState();
const paths = () => s().recent.map((r) => r.path);

beforeEach(() => useRecentFilesStore.setState({ recent: [] }));

test("⚠⚠ record moves an existing path to the FRONT without duplicating it", () => {
  for (const p of ["/a.pdf", "/b.pdf", "/c.pdf"]) s().record({ path: p, name: p });
  assert.deepEqual(paths(), ["/c.pdf", "/b.pdf", "/a.pdf"], "most-recent first");

  s().record({ path: "/a.pdf", name: "/a.pdf" });
  assert.deepEqual(paths(), ["/a.pdf", "/c.pdf", "/b.pdf"], "re-opening must promote, not append");
  assert.equal(s().recent.length, 3, "re-opening must not duplicate");
});

test("⚠⚠ SWEEP: the list never exceeds RECENT_LIMIT, never duplicates, and stays newest-first", () => {
  // Long enough to roll the cap several times over, with deliberate repeats so
  // the dedup and the cap are exercised against each other.
  for (let i = 0; i < RECENT_LIMIT * 4; i++) {
    const p = `/file-${i % (RECENT_LIMIT + 5)}.pdf`;
    s().record({ path: p, name: `f${i}` });
    const list = paths();
    assert.ok(list.length <= RECENT_LIMIT, `grew to ${list.length}, over the ${RECENT_LIMIT} cap`);
    assert.equal(new Set(list).size, list.length, `duplicate entry after recording ${p}`);
    assert.equal(list[0], p, "the just-opened file must be first");
  }
  assert.equal(paths().length, RECENT_LIMIT, "after enough distinct files the list should be full");
});

test("⚠ re-recording REFRESHES openedAt — the list is an ordering, not a set", () => {
  s().record({ path: "/a.pdf", name: "a" });
  const first = s().recent[0].openedAt;
  s().record({ path: "/b.pdf", name: "b" });
  s().record({ path: "/a.pdf", name: "a" });
  const again = s().recent[0].openedAt;
  assert.equal(s().recent[0].path, "/a.pdf");
  assert.ok(again >= first, "re-opening must not move openedAt backwards");
});

test("⚠ the DISPLAY NAME is updated on re-record — a renamed file must not keep its old label", () => {
  s().record({ path: "/a.pdf", name: "Old Name.pdf" });
  s().record({ path: "/a.pdf", name: "New Name.pdf" });
  assert.equal(s().recent.length, 1);
  assert.equal(s().recent[0].name, "New Name.pdf", "the entry kept a stale display name");
});

test("⚠ remove drops exactly one path and leaves the order intact", () => {
  for (const p of ["/a.pdf", "/b.pdf", "/c.pdf"]) s().record({ path: p, name: p });
  s().remove("/b.pdf");
  assert.deepEqual(paths(), ["/c.pdf", "/a.pdf"], "only the named path may go, order preserved");
  s().remove("/not-there.pdf");
  assert.deepEqual(paths(), ["/c.pdf", "/a.pdf"], "removing an absent path must be a no-op, not a throw");
});

test("⚠ clear empties the list", () => {
  for (const p of ["/a.pdf", "/b.pdf"]) s().record({ path: p, name: p });
  s().clear();
  assert.deepEqual(s().recent, []);
});

test("⚠⚠ hydrate CAPS what it loads — a stale oversized file on disk must not defeat the limit", () => {
  // The cap lives in `record`; hydrate bypasses it entirely, so a `recent.json`
  // written by an older build (or hand-edited) would restore an unbounded menu.
  const big = Array.from({ length: RECENT_LIMIT + 25 }, (_, i) => ({
    path: `/old-${i}.pdf`, name: `o${i}`, openedAt: i,
  }));
  s().hydrate(big);
  assert.equal(s().recent.length, RECENT_LIMIT, `hydrate restored ${s().recent.length} entries`);
  assert.deepEqual(paths()[0], "/old-0.pdf", "hydrate must keep the file's own order, taking from the front");
  s().hydrate([]);
  assert.deepEqual(s().recent, [], "hydrating an empty list clears");
});

test("⚠ RECENT_LIMIT is a sane, positive cap", () => {
  assert.ok(Number.isInteger(RECENT_LIMIT) && RECENT_LIMIT > 0, `RECENT_LIMIT is ${RECENT_LIMIT}`);
});
