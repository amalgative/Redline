import { test } from "node:test";
import assert from "node:assert/strict";
import { describePlan, displayedPageSize, planPageSetup, type PageSetupInput } from "./pageSetup.ts";
import type { PageRotation } from "../../state/pageModelStore.ts";
import { sheetSizeById } from "./sheetSizes.ts";

/**
 * Page Setup's planner.
 *
 * ⚠⚠ The two things worth pinning are the two that fail QUIETLY: a target
 * larger than the source (which the model cannot do at all, and which must be
 * refused by name rather than skipped), and the transposition on a page turned
 * 90°/270° (which produces a plausible sheet of the wrong proportions, on
 * exactly the pages a drawing set is most likely to have).
 */

const ARCH_D = sheetSizeById("arch-d")!; // 1728 × 2592
const ARCH_C = sheetSizeById("arch-c")!; // 1296 × 1728
const LETTER = sheetSizeById("letter")!; // 612 × 792

/** A page 1728 × 2592 (ARCH D portrait), unrotated and uncropped, by default. */
const page = (over: Partial<{ width: number; height: number; rotate: PageRotation; crop: { x0: number; y0: number; x1: number; y1: number } }> = {}) => ({
  width: ARCH_D.width,
  height: ARCH_D.height,
  rotate: 0 as PageRotation,
  ...over,
});

const plan = (o: Partial<PageSetupInput> & { pageInfo: PageSetupInput["pageInfo"] }) =>
  planPageSetup({ pages: [0], size: null, rotate: null, ...o });

/**
 * The crop the plan sets for its first resize, asserted non-null.
 *
 * ⚠ `resize[].crop` is `PageCrop | null` because null means CLEAR the crop — a
 * full-page result is "no crop", not "a crop of everything". Every test below
 * expects a real rectangle, so the narrowing is an assertion rather than a `!`.
 */
function cropAt(p: ReturnType<typeof planPageSetup>, i = 0) {
  const c = p.resize[i]?.crop;
  assert.ok(c, `plan.resize[${i}] has no crop (it may be a clear, or absent)`);
  return c;
}

/* ── the refusal, which is the whole point of the feature's honesty ──────── */

test("⚠⚠ a target LARGER than the source is refused, and the reason names the sheet", () => {
  // The model has no way to enlarge a page. Skipping these silently would be
  // the F11 defect: a control doing something other than what its label says.
  const p = plan({ size: { width: ARCH_D.width, height: ARCH_D.height }, pageInfo: () => page({ width: LETTER.width, height: LETTER.height }) });
  assert.equal(p.resize.length, 0);
  assert.equal(p.refused.length, 1);
  assert.equal(p.refused[0].page, 0);
  assert.match(p.refused[0].reason, /cannot be enlarged/);
  // ⚠ The size is IN the reason: on a mixed set what would fit differs per
  // sheet, so "too large" alone leaves the user guessing.
  assert.match(p.refused[0].reason, /612 × 792/);
});

test("⚠ enlarging in ONE axis only is still a refusal", () => {
  // 1728 × 4000 fits the width exactly and overruns the height. A check that
  // compared areas, or only the long edge, would let this through and crop it.
  const p = plan({ size: { width: ARCH_D.width, height: 4000 }, pageInfo: () => page() });
  assert.equal(p.refused.length, 1);
  assert.equal(p.resize.length, 0);
});

test("⚠ an exact fit is NOT a refusal — the boundary belongs to the allowed side", () => {
  // Setting a sheet to the size it already is must be a no-op, not an error.
  const p = plan({ size: { width: ARCH_D.width, height: ARCH_D.height }, pageInfo: () => page() });
  assert.equal(p.refused.length, 0);
  assert.equal(p.resize.length, 0, "it already has that size");
  assert.deepEqual(p.unchanged, [0]);
});

/* ── the rotation transposition ──────────────────────────────────────────── */

test("⚠⚠ on a page turned 90° the crop is TRANSPOSED", () => {
  // The user asks for the size they SEE. A crop lives in the source page's own
  // space with our rotation not applied, so on a quarter-turned page the two
  // are swapped. Getting this wrong yields a plausible sheet of the wrong
  // proportions — and only on the rotated pages.
  const p = plan({
    size: { width: ARCH_C.width, height: ARCH_C.height }, // 1296 × 1728 as seen
    pageInfo: () => page({ rotate: 90 }),
  });
  assert.equal(p.resize.length, 1);
  const c = cropAt(p);
  assert.equal(Math.round(c.x1 - c.x0), Math.round(ARCH_C.height), "source-space width is the target HEIGHT");
  assert.equal(Math.round(c.y1 - c.y0), Math.round(ARCH_C.width), "source-space height is the target WIDTH");
  // And what the reader ends up seeing is what they asked for.
  const shown = displayedPageSize({ width: ARCH_D.width, height: ARCH_D.height, crop: c, rotate: 90 });
  assert.equal(Math.round(shown.width), Math.round(ARCH_C.width));
  assert.equal(Math.round(shown.height), Math.round(ARCH_C.height));
});

test("⚠⚠ a resize AND a rotate in one operation transposes against the OUTCOME", () => {
  // "Make these ARCH C and turn them 90°" — the page is unrotated now and will
  // be quarter-turned after. Planning against the CURRENT rotation would size
  // it for the orientation it is about to stop having.
  const p = plan({
    size: { width: ARCH_C.width, height: ARCH_C.height },
    rotate: 90,
    pageInfo: () => page({ rotate: 0 }),
  });
  const c = cropAt(p);
  assert.equal(Math.round(c.x1 - c.x0), Math.round(ARCH_C.height));
  const shown = displayedPageSize({ width: ARCH_D.width, height: ARCH_D.height, crop: c, rotate: 90 });
  assert.equal(Math.round(shown.width), Math.round(ARCH_C.width), "the reader sees the size asked for");
});

test("⚠ 180° does NOT transpose — only the quarter turns do", () => {
  const p = plan({ size: { width: ARCH_C.width, height: ARCH_C.height }, pageInfo: () => page({ rotate: 180 }) });
  const c = cropAt(p);
  assert.equal(Math.round(c.x1 - c.x0), Math.round(ARCH_C.width));
});

/* ── where the window lands ──────────────────────────────────────────────── */

test("the new crop is centred on the sheet", () => {
  const p = plan({ size: { width: LETTER.width, height: LETTER.height }, pageInfo: () => page() });
  const c = cropAt(p);
  assert.equal(Math.round((c.x0 + c.x1) / 2), Math.round(ARCH_D.width / 2));
  assert.equal(Math.round((c.y0 + c.y1) / 2), Math.round(ARCH_D.height / 2));
});

test("⚠ an already-cropped page keeps its centre rather than jumping to the sheet's", () => {
  // You cropped to a title block, then set a size. Re-centring on the whole
  // sheet would move you somewhere you did not ask to go.
  const crop = { x0: 100, y0: 100, x1: 700, y1: 900 }; // centre (400, 500)
  const p = plan({ size: { width: 400, height: 600 }, pageInfo: () => page({ crop }) });
  const c = cropAt(p);
  assert.equal(Math.round((c.x0 + c.x1) / 2), 400);
  assert.equal(Math.round((c.y0 + c.y1) / 2), 500);
});

test("⚠⚠ a window near EITHER edge slides fully inside — it is never clipped to fit", () => {
  // Clipping would hand back a crop smaller than the size asked for, so the
  // sheet would come out the wrong size with nothing to report it.
  //
  // ⚠⚠ **BOTH corners, and the FAR one is the one that matters.** The first
  // version of this test used only the bottom-left, where the `Math.max(0, …)`
  // that any implementation has already produces the right answer — mutation-
  // proved: replacing the slide with a clip (`x1: Math.min(pageW, x0 + tw)`)
  // left it PASSING. A window only gets clipped when it runs off the far edge.
  // Rule 20: a check you cannot make fail for the right reason is not a check.
  const near = { x0: 0, y0: 0, x1: 40, y1: 40 }; // centre (20, 20)
  const far = { x0: ARCH_D.width - 40, y0: ARCH_D.height - 40, x1: ARCH_D.width, y1: ARCH_D.height };

  for (const [where, crop] of [["bottom-left", near], ["top-right", far]] as const) {
    const p = plan({ size: { width: 600, height: 800 }, pageInfo: () => page({ crop }) });
    const c = cropAt(p);
    assert.equal(c.x1 - c.x0, 600, `${where}: full width, not clipped at the edge`);
    assert.equal(c.y1 - c.y0, 800, `${where}: full height`);
    assert.ok(c.x0 >= 0 && c.y0 >= 0, `${where}: still inside the page`);
    assert.ok(c.x1 <= ARCH_D.width + 0.01 && c.y1 <= ARCH_D.height + 0.01, `${where}: within the page`);
  }
});

/* ── the range, and saying what happened ─────────────────────────────────── */

test("⚠ pages are deduplicated and sorted — a range like \"3,1-2,3\" acts once each", () => {
  const p = planPageSetup({
    pages: [3, 1, 2, 3, 1],
    size: { width: LETTER.width, height: LETTER.height },
    rotate: null,
    pageInfo: () => page(),
  });
  assert.deepEqual(p.resize.map((r) => r.page), [1, 2, 3]);
});

test("rotation alone is planned without touching the crop", () => {
  const p = plan({ rotate: 270, pageInfo: () => page() });
  assert.deepEqual(p.rotate, [{ page: 0, to: 270 }]);
  assert.equal(p.resize.length, 0);
});

test("⚠ a rotation the page already has is not a change", () => {
  const p = plan({ rotate: 90, pageInfo: () => page({ rotate: 90 }) });
  assert.equal(p.rotate.length, 0);
  assert.deepEqual(p.unchanged, [0]);
});

test("⚠⚠ describePlan tells a REFUSAL apart from a no-op", () => {
  // "0 pages resized" is true when every sheet already had that size and true
  // when every sheet was too small to take it. Those need different answers.
  const refused = plan({ size: { width: 5000, height: 6000 }, pageInfo: () => page() });
  const noop = plan({ size: { width: ARCH_D.width, height: ARCH_D.height }, pageInfo: () => page() });
  assert.match(describePlan(refused), /refused/);
  assert.match(describePlan(noop), /already as asked/);
  assert.notEqual(describePlan(refused), describePlan(noop));
});

test("a page the model has no entry for is skipped, not crashed on", () => {
  const p = planPageSetup({ pages: [0, 99], size: null, rotate: 90, pageInfo: (n) => (n === 0 ? page() : null) });
  assert.deepEqual(p.rotate.map((r) => r.page), [0]);
});
