import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SYNC_MODES,
  computeRelativePageOffset,
  followerPage,
  followerViewport,
  fromPageLocalViewport,
  matchPageByLabel,
  normalizeSheetLabel,
  offsetsFromCurrentPages,
  pairKeyForDocs,
  resolveFollowerPage,
  signedPairOffset,
  toPageLocalViewport,
  toggleSyncMode,
  type SyncSource,
  type SyncTarget,
} from "./viewSync.ts";
import { layoutPages, pageBox } from "./pageLayout.ts";
import { MAX_ZOOM, MIN_ZOOM } from "./ViewportTransform.ts";

/**
 * §509 / §511 view sync.
 *
 * ⚠⚠ The test that earns this file is that **both modes move the VIEW** and
 * only §509 moves the page. Reading §511 as "sync the page, not the view" gives
 * two panes that jump to the same sheet and then scroll independently — which
 * still looks like something working, and is the opposite of the sentence.
 */

const LETTER = { width: 612, height: 792 };
const PANE = { width: 800, height: 600 };

const src = (over: Partial<SyncSource> = {}): SyncSource => ({
  page: 0,
  viewport: { scale: 1, offsetX: 0, offsetY: 0 },
  sheet: LETTER,
  surface: PANE,
  ...over,
});

const tgt = (over: Partial<SyncTarget> = {}): SyncTarget => ({
  pageCount: 16,
  sheet: LETTER,
  surface: PANE,
  ...over,
});

/** Where the centre of the window sits on the sheet, as a 0..1 fraction. */
const centreOf = (vp: { scale: number; offsetX: number; offsetY: number }, sheet: typeof LETTER, pane: typeof PANE) => ({
  fx: (pane.width / 2 - vp.offsetX) / vp.scale / sheet.width,
  fy: (pane.height / 2 - vp.offsetY) / vp.scale / sheet.height,
});

/* ── off ─────────────────────────────────────────────────────────────────── */

test("⚠ with sync OFF nothing is proposed at all", () => {
  // The follower must be left entirely alone — not "moved to where it already
  // was", which would fight a user panning the other pane.
  assert.equal(followerPage("off", src(), tgt()), null);
  assert.equal(followerViewport("off", src(), tgt()), null);
});

/* ── §509 vs §511: the page ──────────────────────────────────────────────── */

test("§509 Synchronize Document carries the PAGE INDEX across", () => {
  assert.equal(followerPage("document", src({ page: 4 }), tgt()), 4);
  assert.equal(followerPage("document", src({ page: 0 }), tgt(), 1), 1);
  assert.equal(followerPage("document", src({ page: 3 }), tgt(), -2), 1);
  assert.equal(followerPage("document", src({ page: 0 }), tgt(), -2), 0);
  assert.equal(followerPage("page", src({ page: 0 }), tgt(), 3), null);
});

test("computeRelativePageOffset and offsetsFromCurrentPages support cover-page alignment bidirectionally", () => {
  const offs = offsetsFromCurrentPages(
    [
      { id: "v1", currentPage: 0 }, // e.g., A-101 on page 1 (0-based 0)
      { id: "v2", currentPage: 1 }, // e.g., B has a cover page, so A-101 is on page 2 (0-based 1)
    ],
    "v1",
  );
  assert.deepEqual(offs, { v2: 1 });
  const offMap: Record<string, number> = offs;
  // Leading from v1 (offset 0) to v2 (offset +1): v2 = v1 + 1
  const v1ToV2 = computeRelativePageOffset(offMap.v1 ?? 0, offMap.v2 ?? 0);
  assert.equal(v1ToV2, 1);
  assert.equal(followerPage("document", src({ page: 4 }), tgt(), v1ToV2), 5);
  // Leading from v2 (offset +1) to v1 (offset 0): v1 = v2 - 1
  const v2ToV1 = computeRelativePageOffset(offMap.v2 ?? 0, offMap.v1 ?? 0);
  assert.equal(v2ToV1, -1);
  assert.equal(followerPage("document", src({ page: 5 }), tgt(), v2ToV1), 4);
});

test("⚠⚠ §511 Synchronize Page leaves the page ALONE — that is the whole point", () => {
  /**
   * *"without regard to page index, allowing you to synchronize different pages
   * across documents"*. A reader comparing sheet A-101 against A-102 needs them
   * to move together while staying on different sheets.
   */
  assert.equal(followerPage("page", src({ page: 4 }), tgt()), null);
});

test("⚠ a page past the follower's end clamps to its LAST sheet", () => {
  // Two documents rarely have the same length; asking for page 40 of a 12-page
  // set must show sheet 12, not nothing.
  assert.equal(followerPage("document", src({ page: 39 }), tgt({ pageCount: 12 })), 11);
  assert.equal(followerPage("document", src({ page: -3 }), tgt()), 0);
});

test("⚠ an empty follower is not asked to turn to a page", () => {
  assert.equal(followerPage("document", src({ page: 2 }), tgt({ pageCount: 0 })), null);
});

/* ── ⚠⚠ BOTH modes move the view ─────────────────────────────────────────── */

test("⚠⚠ §511 syncs the VIEW even though it does not sync the page", () => {
  // The failure this catches: reading §511 as page-only, which leaves the two
  // panes scrolling independently.
  const v = followerViewport("page", src({ viewport: { scale: 2, offsetX: -100, offsetY: -50 } }), tgt());
  assert.ok(v, "§511 proposed no viewport at all");
  assert.equal(v.scale, 2);
});

test("§509 syncs the view too", () => {
  const v = followerViewport("document", src({ viewport: { scale: 2, offsetX: -100, offsetY: -50 } }), tgt());
  assert.ok(v);
  assert.equal(v.scale, 2);
});

/* ── identical panes: the identity ───────────────────────────────────────── */

test("⚠⚠ identical panes and identical sheets copy the viewport EXACTLY", () => {
  // The base case everything else is a generalisation of. If this drifts, every
  // other answer is wrong by the same amount and no test would say so.
  for (const vp of [
    { scale: 1, offsetX: 0, offsetY: 0 },
    { scale: 2.5, offsetX: -320, offsetY: 44 },
    { scale: 0.35, offsetX: 91, offsetY: -12 },
  ]) {
    const v = followerViewport("page", src({ viewport: vp }), tgt());
    assert.ok(v);
    assert.ok(Math.abs(v.scale - vp.scale) < 1e-9, `scale ${v.scale} vs ${vp.scale}`);
    assert.ok(Math.abs(v.offsetX - vp.offsetX) < 1e-6, `offsetX ${v.offsetX} vs ${vp.offsetX}`);
    assert.ok(Math.abs(v.offsetY - vp.offsetY) < 1e-6, `offsetY ${v.offsetY} vs ${vp.offsetY}`);
  }
});

/* ── different sheets and different panes ────────────────────────────────── */

test("⚠⚠ the CENTRE lands on the same fractional point of a different-sized sheet", () => {
  /**
   * A 612×792 sheet beside a 792×612 one is this repo's own sample, and trap 2
   * in `tools/canvas-drive`. Copying the offsets verbatim would put the
   * follower somewhere unrelated.
   */
  const source = src({ viewport: { scale: 1.5, offsetX: -200, offsetY: -140 } });
  const target = tgt({ sheet: { width: 792, height: 612 } });
  const want = centreOf(source.viewport, source.sheet, source.surface);
  const v = followerViewport("page", source, target);
  assert.ok(v);
  const got = centreOf(v, target.sheet, target.surface);
  assert.ok(Math.abs(got.fx - want.fx) < 1e-6, `fx ${got.fx} vs ${want.fx}`);
  assert.ok(Math.abs(got.fy - want.fy) < 1e-6, `fy ${got.fy} vs ${want.fy}`);
});

test("⚠ the same FRACTION of the sheet stays visible when the sheet is wider", () => {
  // Not the same zoom NUMBER: a 2× sheet at the same scale shows half as much
  // of itself, which is not "the same view".
  const source = src({ viewport: { scale: 1, offsetX: 0, offsetY: 0 } });
  const target = tgt({ sheet: { width: 1224, height: 1584 } });
  const v = followerViewport("page", source, target);
  assert.ok(v);
  const shareSrc = source.surface.width / source.viewport.scale / source.sheet.width;
  const shareTgt = target.surface.width / v.scale / target.sheet.width;
  assert.ok(Math.abs(shareSrc - shareTgt) < 1e-9, `${shareSrc} vs ${shareTgt}`);
  assert.ok(v.scale < 1, "a sheet twice as wide must zoom OUT to show the same share");
});

test("⚠ a wider PANE showing the same sheet zooms in to fill it", () => {
  const v = followerViewport("page", src(), tgt({ surface: { width: 1600, height: 600 } }));
  assert.ok(v);
  assert.ok(v.scale > 1, `a pane twice as wide should scale up, got ${v.scale}`);
});

/* ── the guards ──────────────────────────────────────────────────────────── */

test("⚠⚠ the follower's scale is CLAMPED to the same bounds the wheel obeys", () => {
  // Otherwise sync can park a pane at a zoom its own controls cannot undo.
  const tiny = followerViewport("page", src({ viewport: { scale: MIN_ZOOM, offsetX: 0, offsetY: 0 } }),
    tgt({ sheet: { width: 612 * 5000, height: 792 } }));
  assert.ok(tiny);
  assert.ok(tiny.scale >= MIN_ZOOM, `${tiny.scale} is below MIN_ZOOM`);

  const huge = followerViewport("page", src({ viewport: { scale: MAX_ZOOM, offsetX: 0, offsetY: 0 } }),
    tgt({ sheet: { width: 0.01, height: 792 } }));
  assert.ok(huge);
  assert.ok(huge.scale <= MAX_ZOOM, `${huge.scale} is above MAX_ZOOM`);
});

test("⚠ a degenerate sheet or scale proposes nothing rather than NaN", () => {
  // A pane whose size has not been measured yet is an ordinary first frame, and
  // an Infinity offset would move the follower somewhere unrecoverable.
  assert.equal(followerViewport("page", src({ sheet: { width: 0, height: 792 } }), tgt()), null);
  assert.equal(followerViewport("page", src(), tgt({ sheet: { width: 0, height: 0 } })), null);
  assert.equal(followerViewport("page", src({ viewport: { scale: 0, offsetX: 0, offsetY: 0 } }), tgt()), null);
});

test("⚠ every proposed number is finite, swept over awkward inputs", () => {
  for (const scale of [0.1, 1, 7.5, 64]) {
    for (const sheet of [{ width: 612, height: 792 }, { width: 2592, height: 1728 }, { width: 100, height: 5000 }]) {
      const v = followerViewport("document", src({ viewport: { scale, offsetX: -33, offsetY: 17 } }), tgt({ sheet }));
      assert.ok(v);
      for (const n of [v.scale, v.offsetX, v.offsetY]) {
        assert.ok(Number.isFinite(n), `non-finite ${n} at scale ${scale}`);
      }
    }
  }
});

/* ── the modes are alternatives ──────────────────────────────────────────── */

test("⚠ the two modes are ALTERNATIVES — turning one on turns the other off", () => {
  // "By page index" and "without regard to page index" cannot both hold.
  assert.equal(toggleSyncMode("document", "page"), "page");
  assert.equal(toggleSyncMode("page", "document"), "document");
});

test("⚠ clicking the mode that is already on turns sync OFF", () => {
  // Otherwise there is no way back to unsynced from the menu.
  assert.equal(toggleSyncMode("document", "document"), "off");
  assert.equal(toggleSyncMode("off", "document"), "document");
});

test("⚠ the mode list is the two the spec names, with distinct §s", () => {
  assert.equal(SYNC_MODES.length, 2);
  assert.deepEqual(SYNC_MODES.map((m) => m.section), [509, 511]);
});

test("toPageLocalViewport and fromPageLocalViewport preserve fractional sheet focus in continuous & side-by-side layouts", () => {
  const sizes = [
    { width: 612, height: 792, rotate: 0 as const },
    { width: 792, height: 612, rotate: 0 as const },
    { width: 612, height: 792, rotate: 0 as const },
  ];
  const leaderLayout = layoutPages(sizes, { mode: "continuous", spread: 2, coverPage: false });
  const followerLayout = layoutPages(sizes, { mode: "continuous", spread: 1, coverPage: false });
  const bLeader = pageBox(leaderLayout, 1)!;
  const bFollower = pageBox(followerLayout, 1)!;
  const surface = { width: 800, height: 600 };

  // Centre the leader window on (0.5, 0.5) of facing page 1 inside the 2-up spread.
  const scale = 1.25;
  const stackVp = {
    scale,
    offsetX: surface.width / 2 - (bLeader.x + 0.5 * bLeader.width) * scale,
    offsetY: surface.height / 2 - (bLeader.y + 0.5 * bLeader.height) * scale,
  };
  const localSrc = toPageLocalViewport(stackVp, bLeader);
  const localTgt = followerViewport(
    "document",
    { page: 1, viewport: localSrc, sheet: bLeader, surface },
    { pageCount: sizes.length, sheet: bFollower, surface },
  );
  assert.ok(localTgt);
  const stackedTgt = fromPageLocalViewport(localTgt, bFollower);
  const cx = (surface.width / 2 - stackedTgt.offsetX) / stackedTgt.scale - bFollower.x;
  const cy = (surface.height / 2 - stackedTgt.offsetY) / stackedTgt.scale - bFollower.y;
  assert.ok(Math.abs(cx / bFollower.width - 0.5) < 1e-6);
  assert.ok(Math.abs(cy / bFollower.height - 0.5) < 1e-6);
});

test("normalizeSheetLabel and matchPageByLabel align shifted sheet labels cleanly", () => {
  assert.equal(normalizeSheetLabel("  a-101  "), "A-101");
  assert.equal(normalizeSheetLabel("Sheet  A-202 "), "SHEET A-202");

  const targetLabels = ["Cover", "A-101", "A-102", "M-101"];
  assert.equal(matchPageByLabel("a-101", targetLabels), 1);
  assert.equal(matchPageByLabel("  M-101 ", targetLabels), 3);
  assert.equal(matchPageByLabel("E-101", targetLabels), null);
  assert.equal(matchPageByLabel("", targetLabels), null);
});

test("resolveFollowerPage matches sheet labels first when alignByLabel is enabled and falls back to numeric offset", () => {
  const source = src({ page: 1 });
  const target = tgt({ pageCount: 4 });
  const targetLabels = ["Cover", "A-100", "A-101", "M-101"];

  assert.equal(
    resolveFollowerPage({
      mode: "document",
      source,
      target,
      pageOffset: 0,
      alignByLabel: true,
      sourceLabel: "A-101",
      targetLabels,
    }),
    2,
  );

  assert.equal(
    resolveFollowerPage({
      mode: "document",
      source,
      target,
      pageOffset: 1,
      alignByLabel: true,
      sourceLabel: "A-999",
      targetLabels,
    }),
    2,
  );

  assert.equal(
    resolveFollowerPage({
      mode: "page",
      source,
      target,
      alignByLabel: true,
      sourceLabel: "A-101",
      targetLabels,
    }),
    null,
  );
});

test("pairKeyForDocs and signedPairOffset maintain symmetric bidirectional offsets", () => {
  assert.equal(pairKeyForDocs("Arch-Rev1.pdf", "arch-rev2.pdf"), pairKeyForDocs("arch-rev2.pdf", "Arch-Rev1.pdf"));
  const key = pairKeyForDocs("BidSet-A.pdf", "BidSet-B.pdf");
  const pairs: Record<string, number> = { [key]: 2 };

  assert.equal(signedPairOffset(pairs, "BidSet-A.pdf", "BidSet-B.pdf"), 2);
  assert.equal(signedPairOffset(pairs, "BidSet-B.pdf", "BidSet-A.pdf"), -2);
  assert.equal(signedPairOffset(pairs, "BidSet-A.pdf", "BidSet-A.pdf"), 0);
  assert.equal(signedPairOffset(pairs, "BidSet-A.pdf", "Other.pdf"), 0);
});
