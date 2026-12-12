import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countScopePages,
  searchTargetsForScope,
  type ScopeContext,
} from "./scope.ts";

/**
 * §1330 scope → pages. Extracted from `SearchPanel.tsx`'s `useMemo` so the
 * conductor's `search.text` and the panel resolve a scope the SAME way.
 *
 * These tests pin the behaviour that was previously untested because it lived
 * inside a component — including the two cases that decide whether a caller can
 * trust a zero-hit answer.
 */

const ctx = (over: Partial<ScopeContext> = {}): ScopeContext => ({
  documents: [
    { id: "a", pageCount: 3, currentPage: 1 },
    { id: "b", pageCount: 2, currentPage: 0 },
  ],
  activeDocId: "a",
  setEntries: [],
  ...over,
});

test("Current Document covers every page of the active document only", () => {
  assert.deepEqual(searchTargetsForScope("document", ctx()), [{ docId: "a", pages: [0, 1, 2] }]);
});

test("Current Page covers exactly the page being viewed", () => {
  assert.deepEqual(searchTargetsForScope("page", ctx()), [{ docId: "a", pages: [1] }]);
});

test("All Open Documents covers every page of every open document", () => {
  assert.deepEqual(searchTargetsForScope("openDocs", ctx()), [
    { docId: "a", pages: [0, 1, 2] },
    { docId: "b", pages: [0, 1] },
  ]);
});

test("⚠ with no active document every scope is empty — 'nowhere to look', not 'no hits'", () => {
  const none = ctx({ activeDocId: null });
  for (const s of ["document", "page", "openDocs", "set"] as const) {
    assert.deepEqual(searchTargetsForScope(s, none), [], `${s} should be empty`);
  }
});

test("⚠ an activeDocId naming a document that is not open is treated as no document", () => {
  // Not hypothetical: a doc can close while a scope selection persists.
  assert.deepEqual(searchTargetsForScope("document", ctx({ activeDocId: "gone" })), []);
});

test("§1306 Current Set: only the pages the Set includes, grouped per document", () => {
  const t = searchTargetsForScope(
    "set",
    ctx({
      setEntries: [
        { docId: "a", pageIndex: 2 },
        { docId: "b", pageIndex: 0 },
        { docId: "a", pageIndex: 0 },
      ],
    }),
  );
  assert.deepEqual(t, [
    { docId: "a", pages: [0, 2] },
    { docId: "b", pages: [0] },
  ]);
});

test("⚠ Set entries for files that are NOT open are skipped, not searched as page 0", () => {
  // ⚠ `SetEntry.docId` is `string | null` in the app, so `null` is the shape
  // that actually arrives here; `undefined` is only what a hand-built caller
  // would write. Both must skip — an earlier version of this type accepted
  // only `undefined` and the compiler caught it at the panel's call site.
  const t = searchTargetsForScope(
    "set",
    ctx({
      setEntries: [
        { docId: null, pageIndex: 4 }, // a referenced file that isn't loaded
        { pageIndex: 7 }, // hand-built caller, omitted entirely
        { docId: "a", pageIndex: 1 },
      ],
    }),
  );
  assert.deepEqual(t, [{ docId: "a", pages: [1] }]);
});

test("Set pages are de-duplicated and sorted, so progress totals are honest", () => {
  const t = searchTargetsForScope(
    "set",
    ctx({
      setEntries: [
        { docId: "a", pageIndex: 2 },
        { docId: "a", pageIndex: 2 },
        { docId: "a", pageIndex: 1 },
      ],
    }),
  );
  assert.deepEqual(t, [{ docId: "a", pages: [1, 2] }]);
  assert.equal(countScopePages(t), 2, "a duplicated page must not be counted twice");
});

test("⚠ the deferred scopes fall back to the whole document rather than searching nothing", () => {
  // SEARCH_SCOPE_DEFERRED explains these to the user; the important part is
  // that they do not silently return zero hits, which reads as "not found".
  for (const s of ["recents", "folder"] as const) {
    assert.deepEqual(searchTargetsForScope(s, ctx()), [{ docId: "a", pages: [0, 1, 2] }], s);
  }
});

test("countScopePages sums across documents", () => {
  assert.equal(countScopePages(searchTargetsForScope("openDocs", ctx())), 5);
  assert.equal(countScopePages([]), 0);
});

test("a zero-page document contributes no pages rather than a NaN total", () => {
  const t = searchTargetsForScope("openDocs", ctx({ documents: [{ id: "a", pageCount: 0, currentPage: 0 }] }));
  assert.deepEqual(t, [{ docId: "a", pages: [] }]);
  assert.equal(countScopePages(t), 0);
});
