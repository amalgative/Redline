import { test } from "node:test";
import assert from "node:assert/strict";
import { importEachPage } from "./perPage.ts";

/**
 * The isolation guarantee. Every test here exists because the behaviour it pins
 * was absent: the import used to collect all pages and insert once, so any throw
 * discarded the whole document's markups.
 */

/** Records what reached the scene, in order. */
function recorder() {
  const emitted: { page: number; items: readonly unknown[] }[] = [];
  return { emitted, emit: (page: number, items: readonly unknown[]) => emitted.push({ page, items }) };
}

test("⚠⚠ one page throwing costs THAT page only — every other page still lands", async () => {
  // The defect, stated as the invariant it violated.
  const { emitted, emit } = recorder();
  const res = await importEachPage(
    4, () => true,
    async (p) => { if (p === 2) throw new Error("bad annotation"); return [`m${p}`]; },
    emit,
  );
  assert.deepEqual(res.failedPages, [2]);
  assert.deepEqual(emitted.map((e) => e.page), [0, 1, 3], "a sibling page was lost with the bad one");
});

test("⚠⚠ …and a REJECTED promise is caught too, not just a synchronous throw", async () => {
  // `markupsFromAnnots` throws synchronously, but the page body also awaits
  // rasterization. A try/catch around a non-awaited call would pass the test
  // above and still lose the document here.
  const { emitted, emit } = recorder();
  const res = await importEachPage(
    3, () => true,
    (p) => (p === 1 ? Promise.reject(new Error("raster died")) : Promise.resolve([`m${p}`])),
    emit,
  );
  assert.deepEqual(res.failedPages, [1]);
  assert.deepEqual(emitted.map((e) => e.page), [0, 2]);
});

test("every page throwing yields every page in failedPages and nothing emitted", async () => {
  const { emitted, emit } = recorder();
  const res = await importEachPage(3, () => true, async () => { throw new Error("x"); }, emit);
  assert.deepEqual(res.failedPages, [0, 1, 2]);
  assert.equal(emitted.length, 0);
});

test("a clean run reports no failures and emits per page, IN ORDER", async () => {
  const { emitted, emit } = recorder();
  const res = await importEachPage(3, () => true, async (p) => [`a${p}`, `b${p}`], emit);
  assert.deepEqual(res.failedPages, []);
  assert.equal(res.visited, 3);
  assert.deepEqual(emitted, [
    { page: 0, items: ["a0", "b0"] },
    { page: 1, items: ["a1", "b1"] },
    { page: 2, items: ["a2", "b2"] },
  ]);
});

test("an empty page emits nothing — the scene is not touched for it", async () => {
  const { emitted, emit } = recorder();
  await importEachPage(3, () => true, async (p) => (p === 1 ? [] : [`m${p}`]), emit);
  assert.deepEqual(emitted.map((e) => e.page), [0, 2]);
});

test("⚠ closing the document stops the walk", async () => {
  const { emitted, emit } = recorder();
  let open = true;
  const res = await importEachPage(
    10, () => open,
    async (p) => { if (p === 1) open = false; return [`m${p}`]; },
    emit,
  );
  assert.equal(res.visited, 2, "the walk carried on past the close");
  assert.deepEqual(emitted.map((e) => e.page), [0], "page 1 emitted into a closed document");
});

test("⚠⚠ the close is re-checked AFTER the await, not only before it", async () => {
  // A page's work is asynchronous. Checking `isOpen` only at the top of the loop
  // lets the page that was in flight when the user closed the document emit into
  // a scene that no longer exists.
  const { emitted, emit } = recorder();
  let open = true;
  await importEachPage(
    2, () => open,
    async () => { open = false; return ["m"]; },   // closes DURING the page
    emit,
  );
  assert.equal(emitted.length, 0, "emitted into a document closed mid-page");
});

test("⚠ once closed, a page's WORK is never started — not merely discarded", async () => {
  // This is what the check at the top of the loop is for, and it needs its own
  // test: the post-await check alone stops the walk one page later, so it makes
  // the observable output identical and a mutant deleting the loop-head check
  // survives every other test in this file. Importing a page is expensive
  // (rasterization), so starting one on a document the user has closed is waste,
  // and "we asked the renderer for a page of a document that is gone" is exactly
  // the shape that produces late errors nobody can place.
  const calls: number[] = [];
  let open = true;
  await importEachPage(
    5, () => open,
    async (p) => { calls.push(p); return [`m${p}`]; },
    () => { open = false; },   // closed by the emit, BETWEEN pages
  );
  assert.deepEqual(calls, [0], "importPage ran again after the document closed");
});

test("a zero-page document is a no-op", async () => {
  const { emitted, emit } = recorder();
  const res = await importEachPage(0, () => true, async () => ["x"], emit);
  assert.deepEqual(res.failedPages, []);
  assert.equal(res.visited, 0);
  assert.equal(emitted.length, 0);
});
