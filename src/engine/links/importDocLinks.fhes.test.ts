import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
// ⚠⚠ ORDER MATTERS. `PdfJsRenderer` sets `GlobalWorkerOptions.workerSrc` from a
// Vite `?url` import at module load, and the test hook resolves that to "". So
// workerSrc must be set AFTER this import, or the renderer blanks it and
// `getDocument` dies with "Setting up fake worker failed". Measured: without it
// this file does not run at all.
import { PdfJsRenderer } from "../render/PdfJsRenderer.ts";
import * as pdfjsLib from "pdfjs-dist";
import { docRegistry, ensurePageLabels } from "../documents/registry.ts";
import { importDocumentLinks } from "./importDocLinks.ts";
import { useLinksStore } from "../../state/linksStore.ts";
import { mapRect, userToCanonical } from "../export/pageTransform.ts";
import { fixtureAbsent, FHES , wrongFixture } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_FHES = fixtureAbsent(FHES);

// ⚠ Resolved, never hardcoded — `node_modules` here is a symlink into the
// owner's tree and the absolute path differs per worktree.
pdfjsLib.GlobalWorkerOptions.workerSrc = createRequire(import.meta.url).resolve(
  "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
);

/**
 * `MULTICORELINK` end to end: the real `importDocumentLinks`, the real
 * `PdfJsRenderer`, the real 59 MB bid set, and the real `linksStore`.
 *
 * ⚠⚠ **This exists because the BROWSER cannot do it.** The composed check was
 * attempted live and abandoned at 2 min 10 s — a hidden Browser pane throttles
 * `setTimeout`, and this importer deliberately yields between all 86 pages.
 * Headless it takes **~140 ms**. Nothing on this path needs a canvas:
 * `importPageLinks` is geometry maths. **Reach for node before the pane for
 * anything document-scale.**
 *
 * ⚠ The page-level suite (`sheetLinks.test.ts`) stubs `resolveDest` to null, so
 * it cannot tell a vendor sheet link from an ordinary `/Dest` one. This resolves
 * both for real, which is the only way to check they do not get confused.
 */

const FIXTURE = FHES;
const INDEX_PAGE = 9; // 0-based; "C-010 GENERAL NOTES", the civil sheet index

async function importAll() {
  const buf = readFileSync(FIXTURE);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const renderer = new PdfJsRenderer();
  await renderer.load(ab);
  const id = `fhes-${Math.round(performance.now())}-${useLinksStore.getState() ? 1 : 0}`;
  docRegistry.set(id, {
    renderer, pdfBytes: ab, pages: new Map(), pageSizes: new Map(),
  } as never);
  const labels = (await ensurePageLabels(id)) ?? [];
  const res = await importDocumentLinks(id);
  assert.ok(res, "importDocumentLinks returned null");
  return { id, renderer, labels, res: res!, links: useLinksStore.getState().ofDoc(id)?.hyperlinks ?? [] };
}

/** The canonical min-corner of every MULTICORELINK annotation on a page, so a
 *  vendor link can be told apart from an ordinary one in the imported set. */
async function vendorCorners(renderer: PdfJsRenderer, page: number) {
  const geo = await renderer.pageGeometry(page);
  const m = userToCanonical(geo.box, geo.rotate);
  const keys = new Set<string>();
  for (const a of (await renderer.getPageAnnotations(page)) as unknown as Record<string, unknown>[]) {
    const u = typeof a.unsafeUrl === "string" ? a.unsafeUrl : "";
    if (a.subtype !== "Link" || !/^MULTICORELINK:/i.test(u)) continue;
    const r = a.rect as number[];
    const b = mapRect(m, {
      minX: Math.min(r[0], r[2]), minY: Math.min(r[1], r[3]),
      maxX: Math.max(r[0], r[2]), maxY: Math.max(r[1], r[3]),
    });
    keys.add(`${Math.round(b.minX)},${Math.round(b.minY)}`);
  }
  return keys;
}

test("⚠⚠ the bid set's vendor sheet links import as real page jumps", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const { renderer, labels, res, links } = await importAll();

  const onIndex = links.filter((h) => h.page === INDEX_PAGE);
  const vendorKeys = await vendorCorners(renderer, INDEX_PAGE);
  const vendor = onIndex.filter((h) => vendorKeys.has(`${Math.round(h.x)},${Math.round(h.y)}`));

  assert.equal(vendor.length, 20, `expected 20 followable vendor links, got ${vendor.length}`);
  assert.ok(vendor.every((h) => h.action.kind === "jumpPage"), "every one is a page jump");

  // ⚠ NONE may resolve back to the sheet it is printed on — the failure mode a
  // "the leading fields name the SOURCE" reading would have produced, which
  // looks like it works because every link goes somewhere.
  for (const h of vendor) {
    assert.notEqual(h.action.page, INDEX_PAGE, `a vendor link on the index resolved to the index`);
  }

  // Where they actually land, by published sheet.
  const byTarget = new Map<string, number>();
  for (const h of vendor) {
    const l = labels[(h.action as { page: number }).page];
    byTarget.set(l, (byTarget.get(l) ?? 0) + 1);
  }
  assert.deepEqual(
    [...byTarget.keys()].sort(),
    [
      "C-100 DEMOLITION PLAN", "C-200 GRADING PLAN", "C-300 SITE PLAN",
      "C-310 FIRE ACCESS PLAN", "C-400 UTILITY PLAN", "C-500 STANDARD DETAILS",
      "L-100 LANDSCAPE PLANTING PLAN", "L-200 IRRIGATION PLAN",
    ].sort(),
  );
  // ⚠ C-100 is the STALE-number case: the target says C-110, which the set never
  // published, and the title carried it.
  assert.equal(byTarget.get("C-100 DEMOLITION PLAN"), 2);

  // ⚠ …and nothing is still reported as a scheme we cannot read.
  assert.equal(res.skipped.filter((s) => /MULTICORELINK/.test(s.reason)).length, 0);
});

test("⚠⚠ the one genuine disagreement is REPORTED, naming both sheets", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const { res } = await importAll();
  const conflicts = res.skipped.filter((s) => /names two different sheets/.test(s.reason));
  assert.equal(conflicts.length, 2, "the two L-100/L-110 links");
  assert.match(conflicts[0].reason, /pages 19 and 20/);
  assert.equal(conflicts[0].page, INDEX_PAGE);
});

test("⚠ an ordinary /Dest link is not mistaken for a vendor one", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // Two links on the index sheet legitimately point AT the index. They are
  // `/Dest` links, not `MULTICORELINK`, and an earlier reading of the raw
  // numbers made them look like vendor links resolving to their own page.
  const { renderer, links } = await importAll();
  const onIndex = links.filter((h) => h.page === INDEX_PAGE);
  const vendorKeys = await vendorCorners(renderer, INDEX_PAGE);
  const ordinary = onIndex.filter((h) => !vendorKeys.has(`${Math.round(h.x)},${Math.round(h.y)}`));
  assert.equal(ordinary.length, 2);
  assert.ok(ordinary.every((h) => h.action.kind === "jumpPage" && h.action.page === INDEX_PAGE),
    "they point at the index, which is the file's own business");
});

test("⚠ the whole document still imports, and the vendor links did not displace it", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // 463 followable links was the measured figure before any of this; the sheet
  // links ADD to it rather than replacing anything.
  const { links } = await importAll();
  assert.ok(links.length >= 480, `expected ~484 imported links, got ${links.length}`);
  assert.ok(links.every((h) => h.fromPdf), "all marked fromPdf, or a reopen duplicates them");
});
