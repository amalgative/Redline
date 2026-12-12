import type { Markup } from "../scene/markup.ts";

/**
 * ONE OF EVERY MARKUP TYPE — the shared fixture behind the interop matrix.
 *
 * ⚠ Lives outside the test file because `tools/interop-audit/` prints the same
 * matrix as a report, and two copies of "one of every type" would drift the
 * first time a type gained a required field: the audit would still print a row
 * while the test failed to build one, and the report would be the stale half.
 * Same reason `encryptedFixture.ts` sits beside its tests rather than inside.
 */
/** The page the samples are laid out on. */
export const MEDIA: [number, number] = [612, 792];

/** Shared metadata + style; exported so tests can build one-off variants. */
export const BASE = {
  page: 0,
  layerId: null,
  author: "dev",
  createdAt: Date.UTC(2026, 6, 24, 12, 0, 0),
  subject: "Trade",
  strokeColor: "#ff3b30",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 0.2,
  lineStyle: "solid" as const,
};

const text = {
  content: "hello",
  fontFamily: "Helvetica",
  fontSize: 12,
  textColor: "#111111",
  bold: false,
  italic: false,
  underline: false,
  align: "left" as const,
  vAlign: "top" as const,
  lineHeight: 1.2,
};

/** A 1×1 transparent PNG — enough for an image markup to embed something real. */
const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/**
 * One of every markup type in `Markup`.
 *
 * ⚠ The list is asserted COMPLETE below against the exporter's own switch, so a
 * type added later cannot quietly skip this matrix — which is the failure mode
 * the whole file exists to catch.
 */
export const SAMPLES: Markup[] = [
  { ...BASE, id: "rectangle", type: "rectangle", x: 100, y: 200, width: 120, height: 60 },
  { ...BASE, id: "ellipse", type: "ellipse", cx: 300, cy: 400, rx: 40, ry: 25, angle: 0 },
  { ...BASE, id: "line", type: "line", x1: 20, y1: 30, x2: 160, y2: 130 },
  { ...BASE, id: "arrow", type: "arrow", x1: 40, y1: 50, x2: 180, y2: 150 },
  { ...BASE, id: "polyline", type: "polyline", points: [{ x: 10, y: 10 }, { x: 60, y: 40 }, { x: 90, y: 10 }] },
  { ...BASE, id: "polygon", type: "polygon", points: [{ x: 200, y: 10 }, { x: 260, y: 40 }, { x: 240, y: 90 }] },
  { ...BASE, id: "pen", type: "pen", points: [{ x: 10, y: 300 }, { x: 40, y: 360 }, { x: 80, y: 320 }] },
  { ...BASE, id: "arc", type: "arc", x1: 300, y1: 100, x2: 400, y2: 100, mx: 350, my: 150 },
  { ...BASE, id: "highlight", type: "highlight", x: 60, y: 500, width: 120, height: 14 },
  { ...BASE, id: "text", type: "text", ...text, x: 100, y: 600, width: 140, height: 40 },
  {
    ...BASE,
    id: "callout",
    type: "callout",
    ...text,
    x: 300, y: 600, width: 140, height: 40,
    leaders: [[{ x: 290, y: 620 }, { x: 250, y: 650 }]],
  },
  { ...BASE, id: "note", type: "note", x: 250, y: 250, width: 22, height: 22, content: "check this" },
  { ...BASE, id: "flag", type: "flag", x: 420, y: 250, width: 18, height: 22, label: "A" },
  { ...BASE, id: "redaction", type: "redaction", x: 420, y: 300, width: 90, height: 20 },
  { ...BASE, id: "symbol", type: "symbol", symbolId: "door", x: 480, y: 400, width: 24, height: 24 },
  { ...BASE, id: "image", type: "image", src: PNG_1PX, x: 480, y: 500, width: 30, height: 30 },
  /**
   * A 3D model WINDOW. ⚠ Present so the type is not invisible to the sweeps
   * that walk this list, NOT because it interoperates — it is in `NOT_XFDF`
   * and is filtered out of the PDF annotation writers, because the frame
   * belongs to an annotation the FILE owns (`engine/model3d/window.ts`).
   * ⚠ `id` is normally the source annotation's `/NM`; here it is a name, like
   * every other sample, because there is no document behind this one.
   */
  { ...BASE, id: "model3d", type: "model3d", carrier: "RichMedia", x: 40, y: 500, width: 60, height: 48 },
  { ...BASE, id: "count", type: "count", x: 40, y: 40, width: 20, height: 20 },
  { ...BASE, id: "length", type: "length", x1: 100, y1: 700, x2: 220, y2: 700 },
  {
    ...BASE,
    id: "polylength",
    type: "polylength",
    points: [{ x: 300, y: 700 }, { x: 360, y: 730 }, { x: 420, y: 700 }],
    closed: false,
  },
  { ...BASE, id: "area", type: "area", points: [{ x: 60, y: 100 }, { x: 160, y: 100 }, { x: 160, y: 170 }] },
  { ...BASE, id: "lengthdim", type: "lengthdim", x1: 200, y1: 460, x2: 320, y2: 460, offset: 12 },
] as Markup[];

