import { test } from "node:test";
import assert from "node:assert/strict";
import { forgetDocumentState } from "./forgetDocument.ts";
import { cachedVersionStoreCountForTest, forgetVersionStore, versionStoreFor } from "../version/amedStore.ts";
import { isUnsaved, noteSaved, resetUnsavedTracking, trackedDocCount } from "./unsaved.ts";

/**
 * Closing a document must not leave its version store cached.
 *
 * ## ⚠⚠ THE LEAK THIS PINS
 *
 * `amedStore`'s `stores` map grew by one entry per document opened and was
 * never pruned — `forgetVersionStore` had **no caller in the product at all**,
 * while `App.tsx`'s close handler dropped thirteen other kinds of
 * per-document state.
 *
 * ⚠ Found by the door census on 2026-09-06, and nearly buried by an exemption:
 * the function's doc says "For tests, **and for closing a document**", and only
 * the first half was read.
 *
 * ## ⛔ WHAT THIS TEST CANNOT DO
 *
 * It proves the FUNCTION. It cannot prove `App.tsx` calls it — and no canvas
 * probe can either, because a version store only exists for a document with a
 * `.amed` sidecar and the browser build has none. That gap is stated in
 * `forgetDocument.ts` rather than papered over.
 */

test("⚠⚠ closing a document drops its version store AND its unsaved baseline", () => {
  resetUnsavedTracking();
  forgetVersionStore();
  assert.equal(cachedVersionStoreCountForTest(), 0, "the cache did not start empty — this test is vacuous");

  versionStoreFor("/tmp/doc-a.amed");
  noteSaved("doc-a", "envelope-1");
  assert.equal(cachedVersionStoreCountForTest(), 1, "no store was cached — nothing to drop");
  assert.equal(trackedDocCount(), 1);

  forgetDocumentState({ id: "doc-a", amedPath: "/tmp/doc-a.amed" });

  assert.equal(cachedVersionStoreCountForTest(), 0, "the version store LEAKED — this is the defect");
  assert.equal(trackedDocCount(), 0, "the unsaved baseline leaked");
});

test("⚠⚠⚠ closing ONE document does not empty another's cache", () => {
  /*
   * `forgetVersionStore()` with NO argument clears every entry. Calling it
   * unguarded would make closing one tab silently drop the cached store of
   * every other open document — a fix that passes the test above and breaks
   * the app. The guard is one `if`; this is what keeps it there.
   */
  resetUnsavedTracking();
  forgetVersionStore();
  versionStoreFor("/tmp/doc-a.amed");
  versionStoreFor("/tmp/doc-b.amed");
  assert.equal(cachedVersionStoreCountForTest(), 2);

  forgetDocumentState({ id: "doc-a", amedPath: "/tmp/doc-a.amed" });

  assert.equal(cachedVersionStoreCountForTest(), 1, "closing one document emptied the whole cache");
});

test("⚠ a document with NO sidecar still forgets its baseline, and touches no store", () => {
  // Everything opened through the file input is `amedPath: null` — the common
  // case. It has no version store, and must not clear anyone else's.
  resetUnsavedTracking();
  forgetVersionStore();
  versionStoreFor("/tmp/other.amed");
  noteSaved("doc-c", "envelope-1");

  forgetDocumentState({ id: "doc-c", amedPath: null });

  assert.equal(cachedVersionStoreCountForTest(), 1, "a sidecar-less close cleared another document's store");
  assert.equal(trackedDocCount(), 0, "the unsaved baseline leaked");
  assert.ok(isUnsaved("doc-c", "envelope-1"), "an untracked document must read as unsaved");
});
