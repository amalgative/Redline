import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { measurementLabel } from "./measurement.ts";
import type { ScaleCalibration } from "./calibration.ts";
import { UnitsSchema } from "../settings/schema.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * Diameter, Radius and Angle measurements.
 *
 * **Revu's own label is the oracle.** Each of these annotations carries the
 * formatted value in `/Contents` — "1'-8 1/4\"", "0'-5 1/4\"", "52.73°" — so the
 * test compares what WE compute from the geometry against what Revu computed
 * from the same geometry. That catches a wrong formula, a wrong scale and a
 * wrong unit at once, in a way a hand-written expectation never could.
 */

const FILE = BB_TEST;

/** The scale the file itself records: /Measure /C 0.01388889 ft per point. */
const CAL: ScaleCalibration = {
  name: "From PDF",
  scaleX: 0.01388889,
  scaleY: 0.01388889,
  isAnisotropic: false,
  unit: "foot",
};

/** The real defaults, parsed from the schema — a hand-built object would silently
 *  differ from what the app actually formats with. */
const UNITS = UnitsSchema.parse(undefined);

interface Imported {
  measureAs?: string;
  label: string | null;
  revu: string | undefined;
}

async function interpreted(): Promise<Imported[]> {
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const out: Imported[] = [];

  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const view = p.view as number[];
    const raw = await p.getAnnotations({ intent: "display" });
    const en = raw.map((a: Record<string, unknown>) => {
      const d = a.id ? dicts.get(a.id as string) : undefined;
      return d
        ? enrichAnnot(a, d)
        : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en as never, i - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `i${i}-${n++}`,
      layerId: null,
    });
    for (let k = 0; k < markups.length; k++) {
      const m = markups[k];
      if (!m.measureAs) continue;
      out.push({
        measureAs: m.measureAs,
        label: measurementLabel(m, CAL, UNITS),
        revu: m.comments || undefined,
      });
    }
  }
  await doc.loadingTask.destroy();
  return out;
}

test("the fixture carries Diameter, Radius and Angle measurements", { skip: NO_BB }, async () => {
  const kinds = new Set((await interpreted()).map((x) => x.measureAs));
  for (const want of ["diameter", "radius", "angle"]) {
    assert.ok(kinds.has(want), `expected a ${want}; got ${[...kinds].join(", ")}`);
  }
});

test("an angle we compute matches the angle Revu computed", { skip: NO_BB }, async () => {
  const angles = (await interpreted()).filter((x) => x.measureAs === "angle");
  assert.ok(angles.length > 0);
  for (const a of angles) {
    assert.ok(a.label?.endsWith("°"), `angles are degrees, got ${a.label}`);
    const ours = parseFloat(a.label!);
    const theirs = parseFloat(a.revu ?? "");
    assert.ok(Number.isFinite(theirs), `Revu's own label parsed: ${a.revu}`);
    assert.ok(Math.abs(ours - theirs) < 0.5, `ours ${ours}° vs Revu ${theirs}°`);
  }
});

test("a diameter we compute matches the diameter Revu computed", { skip: NO_BB }, async () => {
  const d = (await interpreted()).filter((x) => x.measureAs === "diameter");
  assert.ok(d.length > 0);
  for (const x of d) {
    assert.ok(x.label && !x.label.endsWith("pt"), `calibrated, got ${x.label}`);
    // Compare in inches so formatting differences don't matter.
    assert.ok(
      Math.abs(inches(x.label!) - inches(x.revu ?? "")) < 1,
      `ours ${x.label} vs Revu ${x.revu}`,
    );
  }
});

test("a radius we compute matches the radius Revu computed", { skip: NO_BB }, async () => {
  const r = (await interpreted()).filter((x) => x.measureAs === "radius");
  assert.ok(r.length > 0);
  for (const x of r) {
    assert.ok(
      Math.abs(inches(x.label!) - inches(x.revu ?? "")) < 1,
      `ours ${x.label} vs Revu ${x.revu}`,
    );
  }
});

test("an angle is never treated as a length", () => {
  // An angle is a ratio — it must not be scaled by the calibration, and must not
  // read "pt" when uncalibrated either.
  const m = {
    type: "polyline",
    measureAs: "angle",
    points: [
      { x: 0, y: 0 },
      { x: 0, y: 10 },
      { x: 10, y: 10 },
    ],
  } as never;
  assert.equal(measurementLabel(m, CAL, UNITS), "90.00°");
  assert.equal(measurementLabel(m, undefined, UNITS), "90.00°", "same without a scale");
});

/** Parse an architectural length ("1'-8 1/4\"") into inches. */
function inches(s: string): number {
  const feet = /(-?\d+)'/.exec(s);
  const whole = /(?:'[-\s]*)?(\d+)(?:\s|")/.exec(s.replace(/^-?\d+'/, ""));
  const frac = /(\d+)\/(\d+)/.exec(s);
  return (
    (feet ? parseInt(feet[1], 10) * 12 : 0) +
    (whole ? parseInt(whole[1], 10) : 0) +
    (frac ? parseInt(frac[1], 10) / parseInt(frac[2], 10) : 0)
  );
}

test("the file's OWN fraction precision makes our label match Revu's exactly", { skip: NO_BB }, async () => {
  // The strongest form of the oracle: not "close to Revu's number" but the same
  // STRING Revu wrote. It only holds once the drawing's own precision is
  // honoured — /Measure carries `/F /F /D 4`, quarter inches, and formatting at
  // the user's default 16ths reports a precision the sheet never claimed.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);

  const withPrecision = [...dicts.values()].filter((d) => d.scale?.fractionalPrecision);
  assert.ok(withPrecision.length > 0, "the fixture states a fraction denominator");
  assert.equal(withPrecision[0].scale!.fractionalPrecision, 4, "quarter inches");

  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const fromFile: ScaleCalibration = { ...CAL, fractionalPrecision: 4 };
  let checked = 0;

  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const view = p.view as number[];
    const en = (await p.getAnnotations({ intent: "display" })).map((a: Record<string, unknown>) => {
      const d = a.id ? dicts.get(a.id as string) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en as never, i - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `p${i}-${n++}`,
      layerId: null,
    });
    for (const m of markups) {
      // Feet-and-inches labels only: areas and angles are decimal, and their
      // precision comes from a different /Measure entry.
      if (!m.measureAs || !m.comments?.includes("'-")) continue;
      assert.equal(
        measurementLabel(m, fromFile, UNITS),
        m.comments,
        `page ${i} ${m.measureAs}: ours vs Revu's own /Contents`,
      );
      checked++;
    }
  }
  await doc.loadingTask.destroy();
  assert.ok(checked >= 3, `checked ${checked} feet-inch measurements`);
});

test("without the file's precision, the same labels disagree — why this matters", async () => {
  // The negative control. At the user's default 16ths a dimension the drawing
  // calls 4'-5" renders 4'-4 15/16": the same measurement, reported to a
  // precision the sheet never claimed. Kept so nobody "simplifies" the
  // document precision away and sees every test still pass.
  // 317.625pt at the file's 0.01388889 ft/pt = 4.411458 ft = 4' 4.9375" — the
  // exact value behind the discrepancy that was logged against this fixture.
  const m = {
    type: "length", measureAs: "length",
    x1: 0, y1: 0, x2: 317.625, y2: 0,
  } as never;
  const at = (precision?: number) =>
    measurementLabel(m, { ...CAL, ...(precision ? { fractionalPrecision: precision } : {}) }, UNITS);

  assert.equal(at(4), `4'-5"`, "the drawing's own precision");
  assert.equal(at(16), `4'-4 15/16"`, "the user's default — same length, finer claim");
  assert.notEqual(at(4), at(16));
});
