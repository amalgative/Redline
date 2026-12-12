import { test } from "node:test";
import assert from "node:assert/strict";
import { docRegistry, ensurePageLabels } from "../documents/registry.ts";
import { usePageModelStore, SELF_SOURCE } from "../../state/pageModelStore.ts";
import { resolveExportLabels, resolveSubsetLabels } from "./exportContext.ts";
import type { PageEntry } from "../../state/pageModelStore.ts";

/**
 * ## ⚠⚠⚠ A `pageLabels()` THAT FAILED IS NOT A DOCUMENT WITHOUT SHEET NUMBERS
 *
 * Three sites turned a failed read into `null` and then BAKED it:
 *
 * - `documents/registry.ts` — `ensurePageLabels` cached the failure on
 *   `rt.pageLabels`, and `App.tsx`'s `finishOpen` fires it (`void ensurePageLabels(id)`)
 *   on EVERY document open. So one failed read at open time poisons the cache
 *   for the whole session.
 * - `exportContext.ts` — `resolveExportLabels` / `resolveSubsetLabels` swallowed
 *   it again, then mapped every page the user had NOT relabelled to `null`.
 *
 * `exportPdf.ts`'s `bakePageLabels` writes that array, and Save and Save As are where
 * `App.tsx` asks for it (`pageLabels: await resolveExportLabels(…)`). On a drawing set the label IS the sheet number,
 * so the result is the user's own file coming back with A-101…A-186 replaced by
 * nothing — with no error, because from inside the tool a failed read and a
 * document that never had labels are the same value.
 *
 * ⚠ `resolveExportLabels`'s own comment already refused `[]` for exactly this
 * reason: *"`[]` would mean 'clear every label', silently stripping sheet
 * numbers from a document nobody had relabelled."* That guarded the no-edits
 * case. The failure case produced the identical result and was not covered.
 *
 * This is the domain `engine/settings/schema.ts` states at the top: page labels
 * are neither a preference nor reconstructible, and they LEAVE THE BUILDING.
 */

const DOC = "labels-test-doc";

function seed(pageLabels: string[] | null | undefined, getPageLabels: () => Promise<string[] | null>) {
  docRegistry.set(DOC, {
    // Only the fields these two modules touch.
    renderer: { pageLabels: getPageLabels },
    pageLabels,
  } as never);
}

const entries = (labels: (string | null)[]): PageEntry[] =>
  labels.map((label, i) => ({
    id: `p${i}`,
    source: SELF_SOURCE,
    sourceIndex: i,
    rotate: 0,
    ...(label != null ? { label } : {}),
  })) as unknown as PageEntry[];

const boom = async (): Promise<string[] | null> => {
  throw new Error("PageLabels tree is damaged");
};

test("⚠⚠ ensurePageLabels does NOT cache a failed read as 'this document has no labels'", async () => {
  seed(undefined, boom);
  assert.equal(await ensurePageLabels(DOC), null, "the fire-and-forget callers must not see a rejection");
  const rt = docRegistry.get(DOC) as unknown as { pageLabels: string[] | null | undefined };
  assert.equal(
    rt.pageLabels,
    undefined,
    "⚠⚠ the failure was cached — every later save reads it as 'no labels' and bakes that",
  );
});

test("⚠ a document that genuinely has no labels IS still cached — the retry guard must survive", async () => {
  seed(undefined, async () => null);
  assert.equal(await ensurePageLabels(DOC), null);
  const rt = docRegistry.get(DOC) as unknown as { pageLabels: string[] | null | undefined };
  assert.equal(rt.pageLabels, null, "a real 'none' must be cached or every save re-reads the file");
});

test("⚠⚠ resolveExportLabels REFUSES rather than baking nulls over unread sheet numbers", async () => {
  // One page relabelled by hand — which is what gets past the early return —
  // and a source read that fails. The other two pages must not be emitted as
  // `null`, because `bakePageLabels` writes exactly that.
  seed(undefined, boom);
  usePageModelStore.getState().setModel(DOC, entries([null, "SK-02", null]));
  await assert.rejects(
    () => resolveExportLabels(DOC),
    /PageLabels tree is damaged/,
    "the save proceeded and wrote [null, 'SK-02', null] over the file's own labels",
  );
});

test("⚠⚠ resolveSubsetLabels REFUSES too — Extract Pages and Split write a NEW file", async () => {
  seed(undefined, boom);
  usePageModelStore.getState().setModel(DOC, entries([null, null, null]));
  await assert.rejects(() => resolveSubsetLabels(DOC), /PageLabels tree is damaged/);
});

test("⚠ a readable document still resolves — source labels fill the pages nobody edited", async () => {
  seed(undefined, async () => ["A-101", "A-102", "A-103"]);
  usePageModelStore.getState().setModel(DOC, entries([null, "SK-02", null]));
  assert.deepEqual(await resolveExportLabels(DOC), ["A-101", "SK-02", "A-103"]);
});

test("⚠ a document with genuinely no labels resolves to nulls, not an error", async () => {
  seed(undefined, async () => null);
  usePageModelStore.getState().setModel(DOC, entries([null, "SK-02", null]));
  assert.deepEqual(await resolveExportLabels(DOC), [null, "SK-02", null]);
});

test("⚠⚠⚠ A CACHE POISONED BY ANOTHER WRITER STILL STRIPS EVERY SHEET NUMBER", async () => {
  /**
   * ⚠⚠ **This is the state `PagesPanel` and `MarkupsListPanel` used to leave
   * behind, and it survived the 2026-09-07 fix untouched.** That fix stopped
   * `ensurePageLabels` caching a failure — and `rt.pageLabels` had **two more
   * writers**, both panels, both doing `.catch(() => { rt.pageLabels = null; })`.
   * Neither was listed anywhere; a sweep for the ASSIGNMENT found them, because
   * the audit's grep keys on the `.catch` fallback VALUE and a body hides it.
   *
   * ⚠ `resolveExportLabels` does not re-read a cached `null`, deliberately: with
   * only honest writers, `null` means the document really has none and re-reading
   * on every save would cost a file parse each time. So the poison goes straight
   * through to `bakePageLabels`, which WRITES it.
   *
   * ▶ The renderer below would happily return A-101/A-102/A-103. It is never
   * asked. **That is the whole defect in one assertion**, and this test stays
   * red-if-reverted rather than being deleted with the writers: it pins WHY the
   * sweep in `documents/runtimeCaches.test.ts` exists.
   */
  seed(null, async () => ["A-101", "A-102", "A-103"]);
  usePageModelStore.getState().setModel(DOC, entries([null, "SK-02", null]));
  assert.deepEqual(
    await resolveExportLabels(DOC),
    [null, "SK-02", null],
    "if this now recovers A-101/A-103, a cached null is being re-read and the sweep can be relaxed",
  );
});

test("⚠ no page relabelled ⇒ `undefined`, which means 'leave the source's own alone'", async () => {
  seed(undefined, boom);
  usePageModelStore.getState().setModel(DOC, entries([null, null, null]));
  assert.equal(await resolveExportLabels(DOC), undefined, "the early return must run BEFORE any read");
});
