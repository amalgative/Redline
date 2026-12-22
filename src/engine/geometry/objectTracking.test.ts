import test from "node:test";
import assert from "node:assert/strict";
import { snapObjectTracking } from "./snap.ts";
import type { EllipseMarkup, LineMarkup, RectangleMarkup } from "../scene/markup.ts";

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

test("snapObjectTracking supports extension, perpendicular, and tangent rays", () => {
  const diag: LineMarkup = {
    id: "l1",
    type: "line",
    page: 0,
    layerId: null,
    author: "A",
    createdAt: 0,
    subject: "Line",
    strokeColor: "#000",
    fillColor: null,
    strokeWidth: 1,
    strokeOpacity: 1,
    fillOpacity: 0,
    lineStyle: "solid",
    x1: 0,
    y1: 0,
    x2: 100,
    y2: 100,
  };

  // Extension along diagonal line beyond (100,100)
  const ext = snapObjectTracking({ x: 202, y: 199 }, [diag], 6, { extension: true });
  assert.equal(ext.snapped, true);
  assert.equal(ext.hitKind, "extension");
  assert.ok(Math.abs(ext.point.x - ext.point.y) < 0.01);

  // Perpendicular foot from anchor (0,100) onto diagonal line y=x => (50,50)
  const perp = snapObjectTracking({ x: 52, y: 49 }, [diag], 6, { anchor: { x: 0, y: 100 }, perpendicular: true });
  assert.equal(perp.snapped, true);
  assert.equal(perp.hitKind, "perpendicular");
  assert.ok(Math.abs(perp.point.x - 50) < 0.01 && Math.abs(perp.point.y - 50) < 0.01);

  // Tangent contact point from anchor (0,0) to circle centered at (100,0) with r=50
  const circle: EllipseMarkup = {
    id: "c1",
    type: "ellipse",
    page: 0,
    layerId: null,
    author: "A",
    createdAt: 0,
    subject: "Circle",
    strokeColor: "#000",
    fillColor: null,
    strokeWidth: 1,
    strokeOpacity: 1,
    fillOpacity: 0,
    lineStyle: "solid",
    cx: 100,
    cy: 0,
    rx: 50,
    ry: 50,
    angle: 0,
  };
  // Exact tangent x = 100 - 50*(1/2) = 75, y = 50*(sqrt(3)/2) ~= 43.301
  const tan = snapObjectTracking({ x: 76, y: 44 }, [circle], 6, { anchor: { x: 0, y: 0 }, tangent: true });
  assert.equal(tan.snapped, true);
  assert.equal(tan.hitKind, "tangent");
  assert.ok(Math.abs(tan.point.x - 75) < 0.5 && Math.abs(tan.point.y - 43.301) < 0.5);
});
