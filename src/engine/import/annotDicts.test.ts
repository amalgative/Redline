import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { markupsFromAnnots, type RawAnnot } from "./pdfAnnotImport.ts";
import type { Markup } from "../scene/markup.ts";
import type { DocCalibration } from "../measure/calibration.ts";

/**
 * `/NM` and `/Subj` are what make a PDF round trip a MERGE rather than a
 * duplication: without identity, reopening a file we saved re-imports every
 * annotation as a second copy of a markup we already have.
 *
 * pdf.js surfaces neither, so these come from the dictionaries — and the join
 * back to pdf.js is by object reference, which is what these tests pin down.
 */

const base = {
  page: 0,
  layerId: null,
  author: "dev",
  createdAt: Date.UTC(2026, 6, 24, 12, 0, 0),
  subject: "3/4\" EMT Conduit",
  strokeColor: "#ff3b30",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 0.2,
  lineStyle: "solid" as const,
};

const OURS: Markup[] = [
  { ...base, id: "ours-1", type: "rectangle", x: 100, y: 200, width: 120, height: 60 },
  { ...base, id: "ours-2", type: "ellipse", cx: 300, cy: 400, rx: 40, ry: 25, angle: 0 },
] as Markup[];

async function blankPdf(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Add an annotation the way another tool would — with its own /NM and /Subj. */
async function addForeignAnnot(bytes: Uint8Array, nm: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes.slice());
  const page = doc.getPage(0);
  const ctx = doc.context;
  const annot = ctx.register(
    ctx.obj({
      Type: "Annot", Subtype: "Square",
      Rect: [400, 600, 500, 660],
      C: [0, 0, 1], CA: 1, F: 4,
      BS: ctx.obj({ W: 2, S: "S" }),
      NM: PDFString.of(nm),
      T: PDFString.of("R. Reviewer"),
      Subj: PDFString.of("RFI"),
    }),
  );
  const existing = page.node.Annots();
  const refs = existing ? [...existing.asArray(), annot] : [annot];
  page.node.set(PDFName.of("Annots"), ctx.obj(refs));
  return await doc.save();
}

/** Import exactly as the app does: pdf.js for geometry, dictionaries for identity. */
async function importAll(bytes: Uint8Array, known: Set<string>) {
  const dicts = await readAnnotDicts(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const raw = (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
  const enriched = raw.map((a) => {
    const d = a.id ? dicts.get(a.id) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  await doc.loadingTask.destroy();
  const res = markupsFromAnnots(enriched, 0, { newId: () => "minted", geometry: null });
  return { ...res, fresh: res.markups.filter((m) => !known.has(m.id)), dicts };
}

test("/NM is readable, and joins to pdf.js by object reference", async () => {
  const out = await exportAnnotatedPdf(await blankPdf(), OURS);
  const { markups } = await importAll(out, new Set());
  const ids = markups.map((m) => m.id).sort();
  assert.deepEqual(ids, ["ours-1", "ours-2"], "identity survives — these are OUR ids");
});

test("/Subj is readable — Subject survives, so takeoff grouping does", async () => {
  const out = await exportAnnotatedPdf(await blankPdf(), OURS);
  const { markups } = await importAll(out, new Set());
  for (const m of markups) {
    assert.equal(m.subject, '3/4" EMT Conduit', "Subject came back from /Subj");
  }
});

test("reopening OUR OWN file adds nothing — no duplicate markups", async () => {
  const out = await exportAnnotatedPdf(await blankPdf(), OURS);
  // The payload restores these on open; the annotations describe the same ones.
  const known = new Set(OURS.map((m) => m.id));
  const { fresh } = await importAll(out, known);
  assert.deepEqual(fresh, [], "every annotation matched a markup we already had");
});

test("a reviewer's addition to our file DOES come through", async () => {
  const ours = await exportAnnotatedPdf(await blankPdf(), OURS);
  const reviewed = await addForeignAnnot(ours, "revu-added-1");
  const known = new Set(OURS.map((m) => m.id));
  const { fresh } = await importAll(reviewed, known);
  assert.equal(fresh.length, 1, "exactly the new one");
  assert.equal(fresh[0].id, "revu-added-1", "keeps the reviewer's /NM");
  assert.equal(fresh[0].author, "R. Reviewer");
  assert.equal(fresh[0].subject, "RFI");
  assert.equal(fresh[0].type, "rectangle");
});

test("the join is by reference, not array position", async () => {
  // Two annotations whose /NM order differs from any positional guess: if the
  // join were by index, swapping which one is listed first would misattribute
  // identity — attaching one markup's id to another's geometry, silently.
  const ours = await exportAnnotatedPdf(await blankPdf(), OURS);
  const doc = await PDFDocument.load(ours.slice());
  const page = doc.getPage(0);
  const arr = page.node.Annots()!;
  const refs = [...arr.asArray()].reverse(); // reverse the /Annots order
  page.node.set(PDFName.of("Annots"), doc.context.obj(refs));
  const shuffled = await doc.save();

  const { markups } = await importAll(shuffled, new Set());
  const byId = new Map(markups.map((m) => [m.id, m]));
  const r = byId.get("ours-1") as Extract<Markup, { type: "rectangle" }>;
  const e = byId.get("ours-2");
  assert.ok(r && e, "both still found by their own ids");
  assert.equal(r.type, "rectangle", "ours-1 kept ITS geometry after the reorder");
  assert.equal(e.type, "ellipse", "ours-2 kept ITS geometry after the reorder");
});

test("a PDF with no annotations, or an unreadable one, yields an empty map", async () => {
  const empty = await readAnnotDicts(await blankPdf());
  assert.equal(empty.size, 0);
  const garbage = await readAnnotDicts(new TextEncoder().encode("not a pdf").buffer as ArrayBuffer);
  assert.equal(garbage.size, 0, "never throws — a bad file must not stop the open");
});

/**
 * §5.1's private intent key, both directions.
 *
 * ⚠⚠ The exporter retires a measurement `/IT` it cannot back with a `/Measure`
 * (an uncalibrated document) to `/AmedIntent`, because *"an intent WITHOUT a
 * scale is worse than neither"*. That is only safe if our OWN importer still
 * recovers the measurement — otherwise the fix trades a foreign reader's wrong
 * number for our own silent quantity loss, which is the same defect wearing a
 * different coat.
 */
const LENGTH: Markup[] = [
  { ...base, id: "len-1", type: "length", x1: 100, y1: 200, x2: 300, y2: 200 },
] as Markup[];

test("⚠⚠ an UNCALIBRATED measurement reopens as a measurement, via /AmedIntent", async () => {
  const out = await exportAnnotatedPdf(await blankPdf(), LENGTH, { markupOutput: "annotations" });
  // Non-vacuity: the state under test has to actually be the retired one.
  const doc = await PDFDocument.load(out.slice());
  const a = doc.getPage(0).node.Annots()!.lookup(0, PDFDict)!;
  assert.equal(a.lookup(PDFName.of("IT")), undefined, "uncalibrated, so no standard intent was written");
  assert.equal(
    (a.lookup(PDFName.of("AmedIntent")) as PDFName).asString(),
    "/LineDimension",
    "the intent was retired to the private key, not dropped",
  );

  const { markups, dicts } = await importAll(out, new Set());
  assert.equal([...dicts.values()][0]?.intent, "LineDimension", "the reader recovered the private intent");
  assert.equal(markups[0]?.type, "length", "and the markup is a LENGTH again, not anonymous geometry");
});

test("⚠⚠ /IT WINS when both keys are present — Revu's own key is the authority", async () => {
  // A file that has been through Revu carries the standard key. A stale
  // /AmedIntent left behind by an earlier save of ours must never override what
  // Revu wrote, so the fallback is a fallback and not a preference.
  const out = await exportAnnotatedPdf(await blankPdf(), LENGTH, { markupOutput: "annotations" });
  const doc = await PDFDocument.load(out.slice());
  const a = doc.getPage(0).node.Annots()!.lookup(0, PDFDict)!;
  // Both present, and DIFFERENT, so which one was read is unambiguous.
  a.set(PDFName.of("IT"), PDFName.of("PolygonCount"));
  const both = await doc.save();
  const dicts = await readAnnotDicts(both.buffer.slice(both.byteOffset, both.byteOffset + both.byteLength) as ArrayBuffer);
  assert.equal([...dicts.values()][0]?.intent, "PolygonCount", "/IT was read, not the private key");
});

/**
 * ⚠⚠ **Our own `length` and `lengthdim` both export as `/IT /LineDimension`**,
 * exactly as Revu's Length Measurement and Dimension tool do. Since the importer
 * now uses the ABSENCE of a scale to recognise a foreign Dimension, our own
 * files have to be unambiguous under all four combinations or a save turns one
 * tool into the other — which is a takeoff gaining or losing a quantity.
 */
const CAL: DocCalibration = {
  regions: [], pages: {},
  default: { name: "t", scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" },
};

test("⚠⚠ our own length and lengthdim survive a PDF save at EITHER calibration", async () => {
  const cases: [string, string, DocCalibration | undefined][] = [
    ["length", "length", undefined],
    ["length", "length", CAL],
    ["lengthdim", "lengthdim", undefined],
    ["lengthdim", "lengthdim", CAL],
  ];
  for (const [type, want, calibration] of cases) {
    const m = { ...base, id: `m-${type}`, type, x1: 100, y1: 200, x2: 300, y2: 200,
      ...(type === "lengthdim" ? { offset: 12 } : {}) } as unknown as Markup;
    const out = await exportAnnotatedPdf(await blankPdf(), [m], {
      markupOutput: "annotations", ...(calibration ? { calibration } : {}),
    });
    const { markups } = await importAll(out, new Set());
    assert.equal(markups[0]?.type, want,
      `a ${type} came back as ${markups[0]?.type} (${calibration ? "calibrated" : "uncalibrated"})`);
  }
});

test("⚠ a dimension's offset, manual and manualText survive the PDF path too", async () => {
  // ⚠ These three were preserved through XFDF and through NOTHING on the PDF
  // side. `offset` is required by the type, and `manual` decides whether the
  // label is authored or recomputed against a calibration the document may not
  // have — so losing it silently changes what the dimension READS.
  const m = { ...base, id: "dim", type: "lengthdim", x1: 100, y1: 200, x2: 300, y2: 200,
    offset: 17.5, manual: true, manualText: "8'-0\" CLR" } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blankPdf(), [m], { markupOutput: "annotations" });
  const { markups } = await importAll(out, new Set());
  const d = markups[0] as Extract<Markup, { type: "lengthdim" }>;
  assert.equal(d?.type, "lengthdim");
  assert.equal(d.offset, 17.5, "the stand-off did not survive");
  assert.equal(d.manual, true, "the label would be recomputed instead of read");
  assert.equal(d.manualText, "8'-0\" CLR");
});

test("⚠⚠ our private STRING keys survive characters a PDF name would escape", async () => {
  /**
   * ⚠⚠ `ctx.obj()` turns a JS string into a NAME, and a name escapes anything
   * outside its regular character set as `#xx`. Measured before the fix, on
   * every PDF save since these keys existed:
   *
   *   labelColor    "#ff8800"          → "#23ff8800"   (not a colour)
   *   labelComment  "north wall run"   → "north#20wall#20run"
   *
   * ⚠ The fields that had tests are ENUMERATIONS — `slash`, `arrow`, `above` —
   * whose characters a name leaves alone, so every existing test passed while
   * the two free-text fields and the one carrying a `#` were corrupted. This
   * test uses values that a name cannot carry, which is the whole point of it.
   */
  const m = {
    ...base, id: "strs", type: "lengthdim", x1: 100, y1: 200, x2: 300, y2: 200, offset: 4,
    labelColor: "#ff8800", labelBg: "#00c853",
    labelComment: "north wall run", manual: true, manualText: "8'-0\" CLR (typ.)",
  } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blankPdf(), [m], { markupOutput: "annotations" });
  const d = [...(await readAnnotDicts(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer)).values()][0]!;
  assert.equal(d.labelColor, "#ff8800", "a leading # was re-encoded as #23");
  assert.equal(d.labelBg, "#00c853");
  assert.equal(d.labelComment, "north wall run", "spaces in a user's comment became #20");
  assert.equal(d.manualText, "8'-0\" CLR (typ.)");
});

test("⚠⚠ an UNCALIBRATED diameter and radius reopen as measurements, not plain shapes", async () => {
  // The other half of retiring their intent: a Diameter whose `/IT` was withheld
  // and whose `measureAs` did not come back is a takeoff that lost its quantity
  // — the same defect the retirement exists to prevent, moved from Revu to us.
  const cases: [string, Record<string, unknown>, string][] = [
    ["ellipse", { cx: 200, cy: 300, rx: 60, ry: 60, angle: 0, measureAs: "diameter" }, "diameter"],
    ["polygon", { points: [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }], measureAs: "radius" }, "radius"],
  ];
  for (const [type, geom, want] of cases) {
    const m = { ...base, id: `i-${want}`, type, ...geom } as unknown as Markup;
    const out = await exportAnnotatedPdf(await blankPdf(), [m], { markupOutput: "annotations" });
    const { markups } = await importAll(out, new Set());
    assert.equal(markups[0]?.type, type, `${want} changed shape`);
    assert.equal((markups[0] as { measureAs?: string })?.measureAs, want,
      `${want} came back as a plain ${type} — the quantity is gone`);
  }
});

/**
 * §966's slope, arriving from a file that is not ours.
 *
 * ## ⚠⚠ THE CHECK WAS ON TYPES, AND A TYPE CHECK IS NOT A VALUE CHECK
 *
 * The reassembly read `typeof unit === "string" && typeof value === "number"`.
 * **`"banana"` is a string and `NaN` is a number**, so a corrupt or third-party
 * file could put a `SlopeSpec` into the model that the type system says cannot
 * exist. `parseSlope` rejects exactly those and had no caller — found by
 * `tools/door-census.mjs`, not by anyone reading the line.
 *
 * ⚠ Measured consequence, so nobody over-states it later: the slope is silently
 * DROPPED, not miscomputed. `slopeGradient` falls off its switch and returns
 * `undefined`, `slopeMultiplier` guards on `Number.isFinite` and returns 1, so a
 * 100 ft run stays 100. The markup shows a slope and the total omits it —
 * quieter than a wrong figure, and still the drawing disagreeing with its own
 * quantity.
 */
async function slopeFromDict(unit: unknown, value: unknown): Promise<unknown> {
  const doc = await PDFDocument.load(await blankPdf());
  const page = doc.getPage(0);
  const ctx = doc.context;
  const annot = ctx.obj({
    Type: "Annot",
    Subtype: "Square",
    Rect: [10, 10, 60, 60],
    NM: PDFString.of("slope-1"),
    Subj: PDFString.of("Area"),
  }) as PDFDict;
  if (unit !== undefined) annot.set(PDFName.of("AmedSlopeUnit"), PDFString.of(String(unit)));
  if (value !== undefined) annot.set(PDFName.of("AmedSlopeValue"), ctx.obj(value as never));
  page.node.set(PDFName.of("Annots"), ctx.obj([ctx.register(annot)]));
  const out = await doc.save();
  const dicts = await readAnnotDicts(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
  /* ⚠ `readAnnotDicts` is keyed by pdf.js's OWN annotation id, not by `/NM`,
     and `enrichAnnot` takes ONE dict rather than the map. Passing the map made
     the control fail — a valid slope "lost" by the harness, not by the code. */
  const only = [...dicts.values()][0];
  if (!only) return undefined;
  const enriched = enrichAnnot({ name: "slope-1" } as never, only);
  return (enriched as Record<string, unknown>).slope;
}

test("⚠⚠ a slope with an IMPOSSIBLE unit is refused, not carried into the model", async () => {
  const slope = await slopeFromDict("banana", 6);
  assert.equal(slope, undefined, `a unit of "banana" reached the model as ${JSON.stringify(slope)}`);
});

test("⚠ …and a VALID slope still arrives — the control, or the check above is vacuous", async () => {
  const slope = await slopeFromDict("pitch", 6);
  assert.deepEqual(slope, { unit: "pitch", value: 6 }, `a valid slope was lost: ${JSON.stringify(slope)}`);
});
