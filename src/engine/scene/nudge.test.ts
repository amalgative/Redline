import { test } from "node:test";
import assert from "node:assert/strict";
import { pdfToScreen } from "../viewport/ViewportTransform.ts";
import { applyAffine, rotationAffine, type PageRotation } from "../viewport/pageRotation.ts";
import type { Layer } from "./layer.ts";
import type { Markup } from "./markup.ts";
import {
  nudgeDelta,
  nudgeDirectionFromKey,
  nudgeMarkups,
  selectionBoundsOnPage,
  type NudgeDirection,
} from "./nudge.ts";

const rect = (id: string, extra: Record<string, unknown> = {}): Markup =>
  ({
    id,
    page: 0,
    layerId: null,
    type: "rectangle",
    x: 100,
    y: 200,
    width: 50,
    height: 40,
    strokeColor: "#f00",
    strokeWidth: 1,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 1,
    lineStyle: "solid",
    author: "",
    createdAt: 0,
    subject: "",
    ...extra,
  }) as Markup;

test("nudgeDirectionFromKey maps only arrow keys", () => {
  assert.equal(nudgeDirectionFromKey("ArrowLeft"), "left");
  assert.equal(nudgeDirectionFromKey("ArrowRight"), "right");
  assert.equal(nudgeDirectionFromKey("ArrowUp"), "up");
  assert.equal(nudgeDirectionFromKey("ArrowDown"), "down");
  assert.equal(nudgeDirectionFromKey("Enter"), null);
});

test("nudgeDelta moves in the expected screen direction for every page rotation", () => {
  const vp = { scale: 2, offsetX: 30, offsetY: 40 };
  const sw = 612;
  const sh = 792;
  const project = (x: number, y: number, rotate: PageRotation) => {
    const base = pdfToScreen(vp, sh, x, y);
    const t = rotationAffine(vp, rotate, sw, sh);
    return t ? applyAffine(t, base.x, base.y) : { x: base.x, y: base.y };
  };

  const dirs: { dir: NudgeDirection; expectSx: number; expectSy: number }[] = [
    { dir: "left", expectSx: -10, expectSy: 0 },
    { dir: "right", expectSx: 10, expectSy: 0 },
    { dir: "up", expectSx: 0, expectSy: -10 },
    { dir: "down", expectSx: 0, expectSy: 10 },
  ];

  for (const rotate of [0, 90, 180, 270] as const) {
    for (const { dir, expectSx, expectSy } of dirs) {
      const { dx, dy } = nudgeDelta(dir, 5, rotate);
      const p0 = project(150, 250, rotate);
      const p1 = project(150 + dx, 250 + dy, rotate);
      assert.ok(
        Math.abs(p1.x - p0.x - expectSx) < 1e-9 && Math.abs(p1.y - p0.y - expectSy) < 1e-9,
        `rotate=${rotate} dir=${dir} gave (${p1.x - p0.x}, ${p1.y - p0.y})`,
      );
    }
  }
});

test("nudgeMarkups skips locked markups and markups on locked layers", () => {
  const mFree = rect("free");
  const mLocked = rect("locked", { locked: true });
  const mLayerLocked = rect("layer-locked", { layerId: "l1" });
  const layers: Layer[] = [{ id: "l1", name: "Frozen", visible: true, locked: true, printable: true }];

  const res = nudgeMarkups([mFree, mLocked, mLayerLocked], ["free", "locked", "layer-locked"], layers, 5, -10);
  assert.deepEqual(res.before.map((m) => m.id), ["free"]);
  assert.equal((res.after[0] as { x: number; y: number }).x, 105);
  assert.equal((res.after[0] as { x: number; y: number }).y, 190);
});

test("selectionBoundsOnPage unions selected markups on the first selected page", () => {
  const a = rect("a", { x: 10, y: 20, width: 30, height: 40 });
  const b = rect("b", { x: 50, y: 5, width: 20, height: 15 });
  const otherPage = rect("c", { page: 1, x: 500, y: 500, width: 10, height: 10 });

  assert.equal(selectionBoundsOnPage([a, b], []), null);
  assert.deepEqual(selectionBoundsOnPage([a, b, otherPage], ["a", "b", "c"]), {
    page: 0,
    rect: { minX: 10, minY: 5, maxX: 70, maxY: 60 },
  });
});
