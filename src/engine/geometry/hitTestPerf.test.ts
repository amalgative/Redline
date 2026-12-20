import { test } from "node:test";
import assert from "node:assert/strict";
import type { CalloutMarkup, Markup, PolyMarkup, RectangleMarkup } from "../scene/markup.ts";
import { resolveConnectors } from "../scene/markupGeometry.ts";
import { hitTestMarkup } from "./hitTest.ts";

const BASE = {
  page: 0,
  layerId: null,
  strokeColor: "#ff0000",
  strokeWidth: 1.5,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 1,
  lineStyle: "solid",
} as const;

function makeDensePolyline(id: string, ox: number, oy: number, vertices = 32): PolyMarkup {
  const points = Array.from({ length: vertices }, (_, k) => ({
    x: ox + (k / (vertices - 1)) * 40,
    y: oy + Math.sin(k * 0.7) * 12,
  }));
  return { ...BASE, id, type: "polyline", points } as unknown as PolyMarkup;
}

test("hitTestMarkup quick-reject preserves rotated, curved, and attached-callout hits", () => {
  const rotRect = {
    ...BASE,
    id: "rot",
    type: "rectangle",
    x: 100,
    y: 100,
    width: 80,
    height: 40,
    fillColor: "#ff0000",
    rotation: Math.PI / 4,
  } as unknown as RectangleMarkup;
  // Center is always inside even with AABB quick-reject in local space
  assert.equal(hitTestMarkup(rotRect, { x: 140, y: 120 }, 3), true);
  // Rotated tip outside the unrotated [100, 140] Y band, inside the rotated box
  assert.equal(hitTestMarkup(rotRect, { x: 140, y: 144 }, 3), true);
  assert.equal(hitTestMarkup(rotRect, { x: 300, y: 300 }, 3), false);

  // Curved polyline bowing outside straight vertex chord
  const curved = {
    ...BASE,
    id: "curved",
    type: "polyline",
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 100, arc: true },
      { x: 200, y: 0 },
    ],
  } as unknown as PolyMarkup;
  assert.equal(hitTestMarkup(curved, { x: 100, y: 100 }, 3), true);

  // Attached callout whose resolved leader points to moved target box
  const targetBox = {
    ...BASE,
    id: "target-box",
    type: "rectangle",
    x: 420,
    y: 5,
    width: 60,
    height: 40,
    fillColor: "#00ff00",
  } as unknown as RectangleMarkup;
  const attachedCallout = {
    ...BASE,
    id: "co",
    type: "callout",
    x: 10,
    y: 10,
    width: 80,
    height: 30,
    text: "Note",
    fontSize: 12,
    fontColor: "#000000",
    leaders: [[{ x: 95, y: 25 }]],
    leaderAttach: ["target-box"],
  } as unknown as CalloutMarkup;
  assert.equal(
    hitTestMarkup(attachedCallout, { x: 420, y: 25 }, 4, (id) => (id === "target-box" ? targetBox : undefined)),
    true,
  );
});

test("resolveConnectors returns input reference unchanged when nothing is attached", () => {
  const plain: Markup[] = [makeDensePolyline("p1", 0, 0, 8), makeDensePolyline("p2", 50, 50, 8)];
  assert.equal(resolveConnectors(plain), plain);
});

test("hitTestMarkup sweeps 2,000 multi-vertex markups cleanly under frame budget", () => {
  const list: Markup[] = Array.from({ length: 2000 }, (_, i) =>
    makeDensePolyline(`poly-${i}`, (i % 50) * 60, Math.floor(i / 50) * 40, 24),
  );
  const start = performance.now();
  let hits = 0;
  for (let probe = 0; probe < 25; probe++) {
    const tx = ((probe * 79) % 50) * 60 + 20;
    const ty = Math.floor(((probe * 79) % 2000) / 50) * 40;
    for (let i = list.length - 1; i >= 0; i--) {
      if (hitTestMarkup(list[i]!, { x: tx, y: ty }, 12)) {
        hits++;
        break;
      }
    }
  }
  const elapsedMs = performance.now() - start;
  assert.equal(hits, 25);
  assert.ok(elapsedMs < 1500, `25 sweeps over 2,000 dense markups took ${elapsedMs.toFixed(1)}ms`);
});
