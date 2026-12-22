import test from "node:test";
import assert from "node:assert/strict";
import { snapObjectTracking } from "./snap.ts";
import type { RectangleMarkup } from "../scene/markup.ts";

function rect(id: string, x: number, y: number, width: number, height: number): RectangleMarkup {
  return {
    id,
    type: "rectangle",
    page: 0,
    layerId: null,
    author: "A",
    createdAt: 0,
    subject: "Rect",
    strokeColor: "#000",
    fillColor: null,
    strokeWidth: 1,
    strokeOpacity: 1,
    fillOpacity: 0,
    lineStyle: "solid",
    x,
    y,
    width,
    height,
  };
}

test("snapObjectTracking aligns horizontally and vertically to nearby markup corners", () => {
  const a = rect("r1", 100, 100, 50, 40); // corners: (100,100),(150,100),(150,140),(100,140)
  const b = rect("r2", 300, 220, 40, 20); // corners include (300,220)

  // Horizontal alignment to y=140 from r1
  const h = snapObjectTracking({ x: 250, y: 143 }, [a], 6);
  assert.equal(h.snapped, true);
  assert.equal(h.point.y, 140);
  assert.equal(h.point.x, 250);
  assert.equal(h.guides.length, 1);

  // Vertical alignment to x=150 from r1
  const v = snapObjectTracking({ x: 147, y: 300 }, [a], 6);
  assert.equal(v.snapped, true);
  assert.equal(v.point.x, 150);
  assert.equal(v.point.y, 300);
  assert.equal(v.guides.length, 1);

  // Simultaneous H (y=140 from r1) + V (x=300 from r2) intersection tracking
  const hv = snapObjectTracking({ x: 303, y: 137 }, [a, b], 6);
  assert.equal(hv.snapped, true);
  assert.deepEqual(hv.point, { x: 300, y: 140 });
  assert.equal(hv.guides.length, 2);

  // Outside tolerance => no snap
  const miss = snapObjectTracking({ x: 220, y: 180 }, [a, b], 6);
  assert.equal(miss.snapped, false);
  assert.equal(miss.guides.length, 0);
});
