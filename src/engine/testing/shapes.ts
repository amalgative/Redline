
/**
 * **One markup of every type `drawMarkup` can draw** — the shared geometry
 * registry.
 *
 * ⚠⚠ **There were THREE copies of this list before it moved here**, in
 * `export/xfdfSweep.test.ts`, `export/pdfModelKeys.test.ts` and
 * `export/bakeRotation.test.ts`, and they had already drifted: the same type
 * carries different coordinates in each. That is rule 36's shape — *the same
 * knowledge in two shapes drifts in MEMBERSHIP long before it drifts in
 * values* — and adding a fourth copy for the render sweep is how the second
 * one started.
 *
 * ⚠ This file is the `xfdfSweep` copy, moved **verbatim** so that test's
 * coverage is unchanged by the move. The other two were deliberately NOT
 * migrated in the same commit: their shapes differ, so folding them in would
 * silently change which geometry those tests exercise, which is rule 37's
 * trap wearing a tidier name. They are a follow-up, one at a time, each
 * re-run.
 *
 * ⚠ `renderCoverage.test.ts` asserts this registry covers **every** case in
 * `drawMarkup`, so a new markup type cannot be added without a fixture here.
 */
export const SHAPES: Record<string, Record<string, unknown>> = {
  rectangle: { x: 10, y: 20, width: 100, height: 50 },
  ellipse: { cx: 200, cy: 300, rx: 40, ry: 25, angle: 0 },
  line: { x1: 5, y1: 6, x2: 105, y2: 106 },
  arrow: { x1: 10, y1: 10, x2: 90, y2: 70 },
  polyline: { points: [{ x: 1, y: 2 }, { x: 30, y: 40 }, { x: 60, y: 15 }] },
  polygon: { points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 25, y: 40 }] },
  pen: { points: [{ x: 3, y: 4 }, { x: 9, y: 12 }, { x: 15, y: 8 }] },
  // ⚠ `fontSize` / `fontFamily` are here because the RENDERER needs them:
  // without them `drawMarkup` builds the font string `NaNpx undefined` and
  // throws. The XFDF sweep never noticed, because it reads attributes and
  // never draws — one registry, two consumers, and only one of them exercised
  // this field.
  text: { x: 20, y: 30, width: 160, height: 40, content: "hi", fontSize: 12, fontFamily: "Helvetica" },
  note: { x: 70, y: 80, width: 22, height: 22, content: "n" },
  image: { x: 5, y: 5, width: 60, height: 40, src: "data:image/png;base64,AAAA" },
  length: { x1: 5, y1: 6, x2: 105, y2: 106 },
  lengthdim: { x1: 5, y1: 6, x2: 105, y2: 106, offset: 20 },
  polylength: { points: [{ x: 1, y: 2 }, { x: 30, y: 40 }, { x: 60, y: 15 }], closed: false },
  area: { points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 25, y: 40 }] },
  count: { x: 40, y: 40 },
  symbol: { x: 40, y: 40, width: 20, height: 20, symbolId: "s", label: "L" },
  flag: { x: 40, y: 40, width: 20, height: 20, label: "F" },
  arc: { x1: 10, y1: 10, x2: 110, y2: 10, mx: 60, my: 60 },
  callout: {
    x: 200, y: 200, width: 120, height: 40, content: "note", fontSize: 12, fontFamily: "Helvetica",
    leaders: [[{ x: 10, y: 10 }, { x: 40, y: 60 }, { x: 90, y: 90 }]],
  },
  highlight: { x: 10, y: 10, width: 80, height: 20 },
  redaction: { x: 40, y: 50, width: 120, height: 30 },
  // §141 — a placed legend. With no rows supplied it still draws its box and says so.
  legend: { x: 40, y: 60, width: 160, height: 90, scope: "page", title: "Legend", measurementsOnly: false, maxRows: 20 },
};

/** The field set every SHAPES entry is spread onto to become a real markup. */
export const SHAPE_BASE = {
  page: 0, layerId: null, author: "t", createdAt: 0, subject: "S",
  strokeColor: "#000000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: "#3355ff", fillOpacity: 1, lineStyle: "solid" as const,
};
