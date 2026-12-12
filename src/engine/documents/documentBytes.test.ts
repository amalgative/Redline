import { test } from "node:test";
import assert from "node:assert/strict";
import { docRegistry, replaceDocumentBytes } from "./registry.ts";
import { bus } from "../../ipc/bus.ts";

/**
 * The document's PDF bytes live on the IMPERATIVE `docRegistry`, not in a store
 * — so replacing them re-renders nothing on its own.
 *
 * ⚠⚠ **Measured 2026-07-28, in the browser, on `BB_test.pdf`:**
 * `document.setProperties` dispatched from the conductor set the title to
 * "STALE PANEL PROBE" and the author to "Conductor" — `document.getProperties`
 * agreed — while the File Properties panel went on showing an empty title and
 * "the owner". `form.addField` created `ProbeField`, confirmed by `form.listFields`,
 * while the Forms panel still read *"No form fields on this page."* Each panel
 * refreshed only when IT had made the write.
 *
 * Since §H1.8 the AI, the MCP bridge and Action Wizard macros dispatch exactly
 * those actions, so every one of them showed the user a stale panel and read as
 * *"the assistant did nothing"* — no error, all five gates green.
 *
 * This is the `editOutline` / `bookmarks:changed` fix applied to the other
 * imperative field; `outlineState.test.ts` is the shape this follows.
 */

const DOC = "bytes-test-doc";

/** Only the fields `replaceDocumentBytes` touches; the rest of DocRuntime is
 *  unused here. `loaded` records what the renderer was actually handed. */
function seed(): { loaded: ArrayBuffer[]; cleared: number } {
  const spy = { loaded: [] as ArrayBuffer[], cleared: 0 };
  const clear = () => { spy.cleared++; };
  docRegistry.set(DOC, {
    renderer: { load: async (b: ArrayBuffer) => { spy.loaded.push(b); } },
    pdfBytes: new ArrayBuffer(8),
    pages: { clear },
    pageSizes: { clear },
    thumbnails: { clear },
  } as never);
  return spy;
}

const runtime = () => docRegistry.get(DOC) as unknown as { pdfBytes: ArrayBuffer };

test("⚠⚠ replaceDocumentBytes EMITS document:bytesChanged — nothing else tells a panel to re-read", async () => {
  seed();
  const seen: string[] = [];
  const off = bus.on("document:bytesChanged", ({ docId }) => seen.push(docId));
  try {
    await replaceDocumentBytes(DOC, new ArrayBuffer(16));
    assert.deepEqual(seen, [DOC], "no notification — a conductor write leaves every reading panel stale");
  } finally {
    off();
  }
});

test("⚠ the notification names the DOCUMENT — a panel showing another doc must ignore it", async () => {
  seed();
  const seen: { docId: string }[] = [];
  const off = bus.on("document:bytesChanged", (e) => seen.push(e));
  try {
    await replaceDocumentBytes(DOC, new ArrayBuffer(16));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].docId, DOC);
  } finally {
    off();
  }
});

test("the renderer is reloaded and the new bytes stored", async () => {
  const spy = seed();
  const next = new ArrayBuffer(16);
  await replaceDocumentBytes(DOC, next);
  assert.equal(spy.loaded.length, 1, "the renderer still holds the OLD document");
  assert.equal(spy.loaded[0].byteLength, 16);
  assert.equal(runtime().pdfBytes, next, "the runtime kept the old bytes");
});

test("⚠⚠ a subscriber reading rt.pdfBytes sees the NEW bytes — order is the whole point", async () => {
  // ⚠ This test was decoration first time round: it recorded that a
  // notification arrived, which stayed true when the emit was MOVED ABOVE the
  // assignment. That mutant survived. Every subscriber re-reads `rt.pdfBytes`
  // synchronously in its handler, so notifying first hands each panel the bytes
  // it already had — a fix that passes its own test and changes nothing on
  // screen, which is precisely the defect being fixed here.
  seed();
  const next = new ArrayBuffer(16);
  let seenByteLength: number | null = null;
  const off = bus.on("document:bytesChanged", () => { seenByteLength = runtime().pdfBytes.byteLength; });
  try {
    await replaceDocumentBytes(DOC, next);
  } finally {
    off();
  }
  assert.equal(seenByteLength, 16, "the panel was told to re-read BEFORE the new bytes were in place");
});

test("⚠ the page caches are dropped too — a stale raster outlives the bytes that drew it", async () => {
  const spy = seed();
  await replaceDocumentBytes(DOC, new ArrayBuffer(16));
  // pages + pageSizes + thumbnails.
  assert.equal(spy.cleared, 3, "an old raster keeps being drawn over the new document");
});

test("⚠ pages:changed still fires — the raster subscribers predate this and must not lose it", async () => {
  seed();
  const seen: string[] = [];
  const off = bus.on("pages:changed", ({ docId }) => seen.push(docId));
  try {
    await replaceDocumentBytes(DOC, new ArrayBuffer(16));
    assert.deepEqual(seen, [DOC]);
  } finally {
    off();
  }
});

test("⚠ a closed document throws rather than silently doing nothing", async () => {
  docRegistry.delete(DOC);
  await assert.rejects(
    () => replaceDocumentBytes(DOC, new ArrayBuffer(16)),
    /not open/,
    "a no-op here is a write the caller believes succeeded",
  );
});
