import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMPARE_SUBJECT,
  DEFAULT_CLOUD_STYLE,
  regionsToClouds,
  type CloudContext,
} from "./compareMarkups.ts";
import type { DiffRegion } from "./pixelDiff.ts";

const ctx: CloudContext = {
  page: 3,
  widthPts: 400,
  heightPts: 300,
  scale: 2,
  layerId: null,
  author: "reviewer",
  createdAt: 1_700_000_000_000,
};

const region = (over: Partial<DiffRegion> = {}): DiffRegion => ({
  x: 100,
  y: 40,
  width: 60,
  height: 20,
  added: 5,
  removed: 0,
  kind: "added",
  ...over,
});

test("a region lands where it was, flipped into Y-up canonical space", () => {
  // No padding, so the arithmetic is checkable by hand: at scale 2, a raster
  // rect at (100, 40) 60×20 is 50pt from the left and spans raster rows 40..60,
  // i.e. canonical y 300 - 30 = 270 down to 300 - 20 = 280.
  const [m] = regionsToClouds([region()], ctx, { ...DEFAULT_CLOUD_STYLE, padding: 0 }).clouds;
  assert.equal(m.x, 50);
  assert.equal(m.width, 30);
  assert.equal(m.y, 270);
  assert.equal(m.height, 10);
});

test("the flip is not a mirror — a change near the TOP of the raster lands near the top of the page", () => {
  // The failure this guards is invisible on a symmetric sheet: swapping the two
  // y terms puts every cloud mirrored about the page centre and still looks
  // plausible. A region at the very top must produce a HIGH canonical y.
  const top = regionsToClouds([region({ y: 0, height: 20 })], ctx, {
    ...DEFAULT_CLOUD_STYLE,
    padding: 0,
  }).clouds[0];
  const bottom = regionsToClouds([region({ y: 580, height: 20 })], ctx, {
    ...DEFAULT_CLOUD_STYLE,
    padding: 0,
  }).clouds[0];
  assert.equal(top.y + top.height, 300, "raster row 0 is the top of the page");
  assert.equal(bottom.y, 0, "the last raster row is the bottom of the page");
  assert.ok(top.y > bottom.y);
});

test("padding grows the cloud outward, so it does not sit on the change", () => {
  const [m] = regionsToClouds([region()], ctx, { ...DEFAULT_CLOUD_STYLE, padding: 4 }).clouds;
  assert.equal(m.x, 46);
  assert.equal(m.y, 266);
  assert.equal(m.width, 38, "30pt of change plus 4pt each side");
  assert.equal(m.height, 18);
});

test("padding is clamped to the page, so no cloud hangs off the sheet", () => {
  const [m] = regionsToClouds(
    [region({ x: 0, y: 0, width: 800, height: 600 })],
    ctx,
    { ...DEFAULT_CLOUD_STYLE, padding: 10 },
  ).clouds;
  assert.equal(m.x, 0);
  assert.equal(m.y, 0);
  assert.equal(m.width, 400);
  assert.equal(m.height, 300);
});

test("each kind gets its own colour and its own subject", () => {
  const clouds = regionsToClouds(
    [
      region({ kind: "added" }),
      region({ kind: "removed", added: 0, removed: 5 }),
      region({ kind: "changed", added: 5, removed: 5 }),
    ],
    ctx,
  ).clouds;
  assert.deepEqual(
    clouds.map((c) => c.subject),
    [COMPARE_SUBJECT.added, COMPARE_SUBJECT.removed, COMPARE_SUBJECT.changed],
  );
  assert.equal(clouds[0].strokeColor, DEFAULT_CLOUD_STYLE.added);
  assert.equal(clouds[1].strokeColor, DEFAULT_CLOUD_STYLE.removed);
  assert.equal(clouds[2].strokeColor, DEFAULT_CLOUD_STYLE.changed);
  assert.equal(new Set(clouds.map((c) => c.strokeColor)).size, 3);
});

test("clouds are ordinary cloud-styled rectangles with the run's page and author", () => {
  const [m] = regionsToClouds([region()], ctx).clouds;
  assert.equal(m.type, "rectangle");
  assert.equal(m.lineStyle, "cloud");
  assert.equal(m.fillColor, null, "a filled cloud would hide what changed");
  assert.equal(m.page, 3);
  assert.equal(m.author, "reviewer");
  assert.equal(m.createdAt, 1_700_000_000_000);
  assert.equal(m.layerId, null);
});

test("ids are unique, so a multi-page run cannot collide with itself", () => {
  const clouds = regionsToClouds([region(), region(), region()], ctx).clouds;
  assert.equal(new Set(clouds.map((c) => c.id)).size, 3);
});

test("the registration offset moves the cloud onto the revised sheet's copy of the change", () => {
  // The diff registered the revised page 20px right and 10px down of the
  // original, so a region found at original-x 100 is at revised-x 120.
  const plain = regionsToClouds([region()], ctx, { ...DEFAULT_CLOUD_STYLE, padding: 0 }).clouds[0];
  const shifted = regionsToClouds([region()], { ...ctx, offset: { dx: 20, dy: 10 } }, {
    ...DEFAULT_CLOUD_STYLE,
    padding: 0,
  }).clouds[0];
  assert.equal(shifted.x - plain.x, 10, "20 raster px at 2 px/pt is 10pt right");
  assert.equal(shifted.y - plain.y, -5, "…and 10 raster px DOWN the raster is 5pt DOWN the page");
  assert.equal(shifted.width, plain.width, "registration moves a cloud, it does not resize it");
  assert.equal(shifted.height, plain.height);
});

test("⚠ a region that clamps away to nothing is dropped, COUNTED, and not emitted inverted", () => {
  // Dropping it is right — there is nowhere on the revised sheet to draw it.
  // Saying nothing was the defect: on a real ARCH-D sheet 73 regions produced
  // 17 clouds and the other 56 vanished without a word, while added/removed/
  // changed still reported 73. The count is what lets a caller see that.
  const off: CloudContext = { ...ctx, widthPts: 10, heightPts: 10 };
  const r = regionsToClouds([region({ x: 400, y: 400 })], off, {
    ...DEFAULT_CLOUD_STYLE,
    padding: 0,
  });
  assert.deepEqual(r.clouds, []);
  assert.equal(r.offPage, 1, "the drop must be counted, not silent");
});

test("⚠ offPage counts EVERY dropped region, not just the first", () => {
  const off: CloudContext = { ...ctx, widthPts: 10, heightPts: 10 };
  const r = regionsToClouds(
    [region({ x: 400, y: 400 }), region({ x: 500, y: 500 }), region({ x: 600, y: 600 })],
    off,
    { ...DEFAULT_CLOUD_STYLE, padding: 0 },
  );
  assert.deepEqual(r.clouds, []);
  assert.equal(r.offPage, 3);
});

test("⚠ a mixed page reports the survivors AND the losses — the 73-vs-17 shape", () => {
  // The exact situation measured on a real sheet: some regions land, some do
  // not, and the caller must be able to reconcile the two numbers.
  const narrow: CloudContext = { ...ctx, widthPts: 120, heightPts: 300 };
  const r = regionsToClouds(
    [region({ x: 20, y: 20 }), region({ x: 400, y: 20 }), region({ x: 500, y: 20 })],
    narrow,
    { ...DEFAULT_CLOUD_STYLE, padding: 0 },
  );
  assert.equal(r.clouds.length + r.offPage, 3, "every region is either drawn or counted as lost");
  assert.ok(r.offPage > 0, "the off-page ones must be counted");
});

test("a page where everything lands reports offPage 0, so the field is not noise", () => {
  const r = regionsToClouds([region(), region()], ctx, { ...DEFAULT_CLOUD_STYLE, padding: 0 });
  assert.equal(r.clouds.length, 2);
  assert.equal(r.offPage, 0);
});
