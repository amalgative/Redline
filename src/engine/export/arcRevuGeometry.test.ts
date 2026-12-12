import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { markupsFromAnnots, type RawAnnot } from "../import/pdfAnnotImport.ts";
import { arcCircle, type ArcMarkup, type Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TOOLS } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_TOOLS = fixtureAbsent(BB_TOOLS);

/**
 * **Revu's Arc, both directions.**
 *
 * ⚠⚠ Revu models an Arc as a `/Circle` carrying `/IT /CircleArc` plus `/Angle1`
 * and `/Angle2` — the ellipse inscribed in `/Rect` (inset by `/RD`), cut down to
 * the sweep between the two angles. Reading the subtype and ignoring the intent
 * drew **a closed loop where the author drew a quarter arc**, and writing our
 * own arcs as `/Stamp` sent Revu a stamp with a picture of an arc on it.
 *
 * ⚠ **The angle convention here is MEASURED from Revu's own appearance
 * streams, not taken from the standard.** `BB_tools.pdf`'s 180→270 arc draws
 * from `(cx - rx, cy)` to `(cx, cy - ry)` through the lower-left quadrant; its
 * 90→180 arc draws from `(cx, cy + ry)` to `(cx - rx, cy)` through the
 * upper-left. Degrees counterclockwise from +x, sweeping Angle1 → Angle2.
 */

const BASE = {
  page: 0, layerId: null, author: "t", createdAt: 0, subject: "Arc",
  strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const,
};

const arcOf = (over: Record<string, unknown>): Markup =>
  ({ ...BASE, id: "a", type: "arc", ...over }) as unknown as Markup;

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Every annotation dict on page 0. */
async function annotsOf(bytes: Uint8Array): Promise<PDFDict[]> {
  const doc = await PDFDocument.load(bytes);
  const arr = doc.getPages()[0].node.lookup(PDFName.of("Annots"), PDFArray);
  const out: PDFDict[] = [];
  for (let i = 0; arr && i < arr.size(); i++) {
    const d = arr.lookup(i, PDFDict);
    if (d) out.push(d);
  }
  return out;
}

const nums = (d: PDFDict, k: string): number[] => {
  const v = d.lookup(PDFName.of(k));
  return v instanceof PDFArray
    ? [...Array(v.size()).keys()].map((i) => (v.lookup(i) as PDFNumber).asNumber())
    : [];
};
const numOf = (d: PDFDict, k: string): number | undefined => {
  const v = d.lookup(PDFName.of(k));
  return v instanceof PDFNumber ? v.asNumber() : undefined;
};

/** Import every page the way the app does. */
async function importAll(bytes: Uint8Array): Promise<Markup[]> {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const out: Markup[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const view = page.view as number[];
    const raw = (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
    const en = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en, p - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `p${p}m${n++}`,
      layerId: null,
    });
    out.push(...markups);
  }
  await doc.loadingTask.destroy();
  return out;
}

/* ── reading Revu's own arcs ──────────────────────────────────────────────── */

test("⚠⚠ Revu's Arc imports as an ARC, not as a closed ellipse", { skip: NO_TOOLS }, async () => {
  const markups = await importAll(new Uint8Array(readFileSync(BB_TOOLS)));
  const arcs = markups.filter((m) => m.subject === "Arc");
  // ⚠ MEASURED count, so the test cannot pass vacuously on a fixture that
  // stopped containing the tool it is about.
  assert.equal(arcs.length, 2, "BB_tools.pdf carries two Revu Arcs");
  for (const a of arcs) {
    assert.equal(a.type, "arc", "an open curve came back as a closed shape");
  }
});

test("⚠⚠ the ENDPOINTS are exact — /Angle1 and /Angle2 read as Revu draws them", { skip: NO_TOOLS }, async () => {
  /**
   * The endpoints are the half of the conversion that is NOT lossy: they lie on
   * the ellipse at the two stated angles, and our arc keeps them verbatim. If
   * the angle origin or the sweep direction were misread they would land in the
   * wrong quadrant entirely — a 90° error, not a rounding one.
   *
   * ⚠ Expected values come from the fixture's own `/Rect`, `/RD` and border
   * width, i.e. from the file, not from a number pasted out of a previous run.
   */
  const bytes = new Uint8Array(readFileSync(BB_TOOLS));
  const doc = await PDFDocument.load(bytes, { throwOnInvalidObject: false });
  const want: { p1: [number, number]; p2: [number, number] }[] = [];
  for (const page of doc.getPages()) {
    const arr = page.node.lookup(PDFName.of("Annots"));
    if (!(arr instanceof PDFArray)) continue;
    for (let i = 0; i < arr.size(); i++) {
      const a = arr.lookup(i);
      if (!(a instanceof PDFDict)) continue;
      if (!String(a.lookup(PDFName.of("IT")) ?? "").includes("CircleArc")) continue;
      const r = nums(a, "Rect");
      const rd = nums(a, "RD");
      const x0 = r[0] + rd[0], y0 = r[1] + rd[1], x1 = r[2] - rd[2], y1 = r[3] - rd[3];
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
      const at = (deg: number): [number, number] => [
        cx + rx * Math.cos((deg * Math.PI) / 180),
        cy + ry * Math.sin((deg * Math.PI) / 180),
      ];
      want.push({ p1: at(numOf(a, "Angle1")!), p2: at(numOf(a, "Angle2")!) });
    }
  }
  assert.equal(want.length, 2, "the fixture scan found no arcs — this test would be vacuous");

  const arcs = (await importAll(bytes)).filter((m): m is ArcMarkup => m.type === "arc");
  assert.equal(arcs.length, 2);
  // ⚠ Matched by nearest endpoint pair rather than by order: /Annots order is
  // not something the file promises.
  for (const w of want) {
    const hit = arcs.some((a) =>
      Math.hypot(a.x1 - w.p1[0], a.y1 - w.p1[1]) < 1e-6 &&
      Math.hypot(a.x2 - w.p2[0], a.y2 - w.p2[1]) < 1e-6);
    assert.ok(hit, `no imported arc starts at ${w.p1} and ends at ${w.p2}`);
  }
});

test("⚠⚠ the ELLIPSE→CIRCLE loss is BOUNDED, and this is the number it is bounded to", { skip: NO_TOOLS }, async () => {
  /**
   * ⚠⚠ **Revu's arc is elliptical and ours is circular.** `ArcMarkup` is a
   * circle through three points — one radius — so a Revu arc on a 3:1 ellipse
   * cannot be represented exactly. This was a deliberate trade, taken because
   * the alternative in production was a CLOSED ellipse, which is wrong by the
   * whole of the missing three quadrants rather than by a few points.
   *
   * ⚠ The trade is pinned so it cannot quietly grow: if the conversion changes
   * and the fitted circle wanders further from Revu's curve, this fails. It is
   * not a tolerance chosen to make the code pass — it is the measurement, taken
   * from the fixture, with a small margin.
   */
  const bytes = new Uint8Array(readFileSync(BB_TOOLS));
  const doc = await PDFDocument.load(bytes, { throwOnInvalidObject: false });
  const worst: number[] = [];
  for (const page of doc.getPages()) {
    const arr = page.node.lookup(PDFName.of("Annots"));
    if (!(arr instanceof PDFArray)) continue;
    for (let i = 0; i < arr.size(); i++) {
      const a = arr.lookup(i);
      if (!(a instanceof PDFDict)) continue;
      if (!String(a.lookup(PDFName.of("IT")) ?? "").includes("CircleArc")) continue;
      const r = nums(a, "Rect"), rd = nums(a, "RD");
      const x0 = r[0] + rd[0], y0 = r[1] + rd[1], x1 = r[2] - rd[2], y1 = r[3] - rd[3];
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
      const a1 = numOf(a, "Angle1")!, a2r = numOf(a, "Angle2")!;
      const a2 = a2r > a1 ? a2r : a2r + 360;
      const at = (d: number) => ({
        x: cx + rx * Math.cos((d * Math.PI) / 180),
        y: cy + ry * Math.sin((d * Math.PI) / 180),
      });
      const fit = arcCircle({ ...at(a1), x1: at(a1).x, y1: at(a1).y, x2: at(a2).x, y2: at(a2).y,
        mx: at((a1 + a2) / 2).x, my: at((a1 + a2) / 2).y } as unknown as ArcMarkup)!;
      let max = 0;
      for (let k = 0; k <= 1000; k++) {
        const p = at(a1 + ((a2 - a1) * k) / 1000);
        max = Math.max(max, Math.abs(Math.hypot(p.x - fit.cx, p.y - fit.cy) - fit.r));
      }
      worst.push(max);
    }
  }
  assert.equal(worst.length, 2, "the deviation scan is vacuous");
  // Measured 2026-08-19: 2.95 pt on the 3.04:1 arc, 1.24 pt on the 1.30:1 arc.
  assert.ok(Math.max(...worst) < 3.1,
    `the circle now wanders ${Math.max(...worst).toFixed(2)} pt from Revu's curve (was 2.95)`);
  assert.ok(Math.max(...worst) > 1,
    "the deviation collapsed to nothing — either the fixture changed or this scan stopped measuring the elliptical case");
});

/* ── writing our own ──────────────────────────────────────────────────────── */

test("⚠⚠ our arc exports as /Circle + /IT /CircleArc — NOT as a /Stamp", async () => {
  // ⚠ It fell through to `/Stamp`, the default at the bottom of `subtypeFor`.
  // It DREW correctly, which is why nothing noticed: our own files carry the
  // payload, and a foreign reader saw a stamp with a picture of an arc on it.
  const out = await exportAnnotatedPdf(await blank(),
    [arcOf({ x1: 300, y1: 100, x2: 400, y2: 100, mx: 350, my: 150 })], { markupOutput: "annotations" });
  const a = (await annotsOf(out))[0];
  assert.equal(String(a.lookup(PDFName.of("Subtype"))), "/Circle");
  assert.equal(String(a.lookup(PDFName.of("IT"))), "/CircleArc");
  assert.equal(typeof numOf(a, "Angle1"), "number", "no /Angle1 — a reader draws the whole ellipse");
  assert.equal(typeof numOf(a, "Angle2"), "number");
});

test("⚠⚠ /Rect is the WHOLE circle's box, and /RD recovers it", async () => {
  /**
   * ⚠⚠ **`/Rect` on a `/Circle` is the box of the whole ellipse, not of the
   * piece drawn** — measured on Revu's own arcs, whose quadrant sweeps carry a
   * `/Rect` spanning all four. A reader rebuilds the circle from that box and
   * then cuts it to the angles, so a `/Rect` sized to the arc's own bounds
   * describes a smaller circle and the arc comes back wrong.
   */
  const m = arcOf({ x1: 300, y1: 100, x2: 400, y2: 100, mx: 350, my: 150 });
  const c = arcCircle(m as ArcMarkup)!;
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "annotations" });
  const a = (await annotsOf(out))[0];
  const rect = nums(a, "Rect");
  const rd = nums(a, "RD");
  assert.equal(rd.length, 4, "no /RD — nothing says how far /Rect is inflated");
  const box = [rect[0] + rd[0], rect[1] + rd[1], rect[2] - rd[2], rect[3] - rd[3]];
  assert.ok(Math.abs((box[0] + box[2]) / 2 - c.cx) < 1e-6, "the recovered centre x is wrong");
  assert.ok(Math.abs((box[1] + box[3]) / 2 - c.cy) < 1e-6, "the recovered centre y is wrong");
  assert.ok(Math.abs((box[2] - box[0]) / 2 - c.r) < 1e-6, "the recovered radius is wrong");
  // ⚠ And the appearance must be the SAME size as /Rect, or the viewer scales
  // it onto a different rectangle — the failure `padFor`'s note warns about.
  const ap = a.lookup(PDFName.of("AP")) as PDFDict;
  const nRef = ap.get(PDFName.of("N"));
  const form = (await PDFDocument.load(out)).context.lookup(nRef as PDFRef) as unknown as { dict: PDFDict };
  const bbox = nums(form.dict, "BBox");
  assert.ok(Math.abs((bbox[2] - bbox[0]) - (rect[2] - rect[0])) < 1e-6, "the AP would be scaled horizontally");
  assert.ok(Math.abs((bbox[3] - bbox[1]) - (rect[3] - rect[1])) < 1e-6, "the AP would be scaled vertically");
});

test("⚠⚠ an arc survives OUR OWN round trip with the drawn curve UNCHANGED", async () => {
  // ⚠ The curve, not the fields. `mx`/`my` is a control point: any point on the
  // arc determines the same circle, so the honest check is what gets DRAWN.
  for (const m of [
    arcOf({ x1: 300, y1: 100, x2: 400, y2: 100, mx: 350, my: 150 }),
    // ⚠ A CLOCKWISE arc — our sweep is signed and /Angle1 → /Angle2 is always
    // counterclockwise, so this is the case that needs its ends swapped.
    arcOf({ x1: 300, y1: 100, x2: 400, y2: 100, mx: 350, my: 50 }),
  ]) {
    const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "annotations" });
    const back = (await importAll(out)).filter((x): x is ArcMarkup => x.type === "arc");
    assert.equal(back.length, 1, "the arc did not come back as an arc");
    /**
     * ⚠ Compared as the CURVE — centre, radius, endpoints and sweep magnitude —
     * rather than as a list of sampled points.
     *
     * `/Angle1` → `/Angle2` is always counterclockwise and our sweep is signed,
     * so a clockwise arc states the same curve by swapping its ends. That flips
     * the traversal order, and `arcPoints` can land on a different segment
     * COUNT for the same shape, so an index-by-index comparison measures the
     * parameterisation and not the geometry. An arc has no head or tail that
     * would notice the direction; preserving it would cost a private key to
     * record something nothing reads.
     */
    const c0 = arcCircle(m as ArcMarkup)!;
    const c1 = arcCircle(back[0])!;
    assert.ok(Math.hypot(c0.cx - c1.cx, c0.cy - c1.cy) < 1e-6, "the centre moved");
    assert.ok(Math.abs(c0.r - c1.r) < 1e-6, "the radius changed");
    assert.ok(Math.abs(Math.abs(c0.sweep) - Math.abs(c1.sweep)) < 1e-9, "the sweep changed");
    // The two ends, as an unordered pair.
    const ends = (a: ArcMarkup) => [[a.x1, a.y1], [a.x2, a.y2]]
      .sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const [e0, e1] = [ends(m as ArcMarkup), ends(back[0])];
    for (let i = 0; i < 2; i++) {
      assert.ok(Math.hypot(e0[i][0] - e1[i][0], e0[i][1] - e1[i][1]) < 1e-6,
        `endpoint ${i} moved across a save`);
    }
    // ⚠ And the control point must lie ON that circle, or the model describes a
    // curve the endpoints do not.
    assert.ok(Math.abs(Math.hypot(back[0].mx - c1.cx, back[0].my - c1.cy) - c1.r) < 1e-6,
      "the control point came back off its own circle");
  }
});

test("⚠ three COLLINEAR points claim no arc — there is no circle to name", async () => {
  // `arcCircle` returns null, and inventing angles for a chord would state a
  // sweep nobody drew. It goes out as a plain /Circle instead.
  const out = await exportAnnotatedPdf(await blank(),
    [arcOf({ x1: 300, y1: 100, x2: 400, y2: 100, mx: 350, my: 100 })], { markupOutput: "annotations" });
  const a = (await annotsOf(out))[0];
  assert.equal(a.lookup(PDFName.of("IT")), undefined, "an intent was claimed for a straight chord");
  assert.equal(numOf(a, "Angle1"), undefined);
});

test("⚠⚠ a Revu arc gets a STROKE — Revu writes no /BS and an arc has no fill", { skip: NO_TOOLS }, async () => {
  /**
   * ⚠⚠ **Found by RENDERING the round trip, not by a test — every test passed.**
   * Revu writes no `/BS` at all on its arcs (measured: both of them) while its
   * own appearance stream strokes at `1 w`. A `/Circle` that imported as a
   * closed ellipse survived that, because a shape with an interior still draws;
   * once the intent was honoured and it became an OPEN curve there was nothing
   * left, and our re-export wrote `/BS /W 0` with a `0 w` path — a hairline of
   * one device pixel, whatever the output resolution.
   *
   * ⚠ `pdfAnnots.ts` has always listed `arc` in `OUTLINE_IS_THE_DRAWING`, so the
   * writer knew what the reader did not. This is the reader catching up.
   */
  const arcs = (await importAll(new Uint8Array(readFileSync(BB_TOOLS))))
    .filter((m): m is ArcMarkup => m.type === "arc");
  assert.equal(arcs.length, 2, "the stroke check is vacuous");
  for (const a of arcs) {
    assert.ok((a.strokeWidth ?? 0) > 0, "an arc imported with no stroke — it would draw as a hairline");
  }
  // And it survives the write: a /BS /W 0 on the way out is the same defect.
  const out = await exportAnnotatedPdf(await blank(), [arcs[0]], { markupOutput: "annotations" });
  const bs = (await annotsOf(out))[0].lookup(PDFName.of("BS")) as PDFDict;
  assert.ok((numOf(bs, "W") ?? 0) > 0, "/BS /W 0 was written for an open curve");
});
