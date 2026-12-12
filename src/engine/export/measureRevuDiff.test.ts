import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict } from "pdf-lib";
import { buildMeasureDict } from "./measureDict.ts";
import type { ScaleCalibration } from "../measure/calibration.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **`spec_interop.md` §8 Gate 3, applied to §5.1's writer** — our `/Measure`
 * dictionary against **Revu's own**, key by key.
 *
 * ⚠⚠ **THIS IS THE CHECK THAT CAUGHT A REAL DEFECT.** Everything else about the
 * `/Measure` writer was self-consistent: our writer against our reader, and our
 * structure against the *prose* describing Revu's. That agreed with itself and
 * was wrong — the first version applied the fraction pair `/F /F /D 4` to
 * **every** number format, including area, angle and volume, which tells a
 * reader to display an area in quarter fractions. Revu omits `/F` on those three
 * and uses `/D 100`.
 *
 * §H6.5 states the general form of the lesson: *"a validator and a signer
 * written by the same person agreeing with each other proves nothing."* The
 * fixture is the only reference implementation available offline — use it.
 *
 * ⚠ This compares SHAPE, never values: Revu's sheet is 1 in = 1 ft at quarter
 * precision and ours is whatever it is asked for. Comparing numbers would pin
 * the fixture's scale into our writer.
 */

const FIXTURE = BB_TEST;

/** Revu's own `/Measure` dictionaries, deduplicated by object reference. */
async function revuMeasures(): Promise<PDFDict[]> {
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const seen = new Set<string>();
  const out: PDFDict[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a) continue;
      for (const key of ["Measure", "BBMeasure"]) {
        const raw = a.get(PDFName.of(key));
        if (!raw || seen.has(String(raw))) continue;
        seen.add(String(raw));
        const m = a.lookup(PDFName.of(key));
        if (m instanceof PDFDict) out.push(m);
      }
    }
  }
  return out;
}

/** `slot -> [keys of its first NumberFormat]`, sorted. */
function formatKeys(m: PDFDict, slot: string): string[] | undefined {
  const arr = m.lookup(PDFName.of(slot));
  if (!(arr instanceof PDFArray)) return undefined;
  const f = arr.lookup(0, PDFDict);
  return f ? f.keys().map((k) => k.asString()).sort() : undefined;
}

const OURS: ScaleCalibration = {
  scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot", fractionalPrecision: 4,
};

async function ourMeasure(cal: ScaleCalibration = OURS): Promise<PDFDict> {
  const doc = await PDFDocument.create();
  const ref = buildMeasureDict(doc, cal);
  return doc.context.lookup(ref, PDFDict)!;
}

test("⚠ the fixture really does carry Revu /Measure dictionaries — else every test here is vacuous", { skip: NO_BB }, async () => {
  const ms = await revuMeasures();
  assert.ok(ms.length >= 2, `found only ${ms.length} Revu /Measure dictionaries`);
  assert.ok(formatKeys(ms[0], "X"), "the first has no /X number format");
});

test("⚠⚠ our top-level keys are a SUPERSET of nothing Revu lacks — same slots, same shape", { skip: NO_BB }, async () => {
  const revu = (await revuMeasures())[0];
  const ours = await ourMeasure();
  const keys = (d: PDFDict) => d.keys().map((k) => k.asString()).sort();
  // Revu writes exactly: Type, Subtype, R, X, D, A, T, V, TargetUnitConversion.
  assert.deepEqual(keys(ours), keys(revu), "our /Measure slots differ from Revu's");
});

test("⚠⚠ the FRACTION PAIR is on the linear formats only — the defect this file caught", { skip: NO_BB }, async () => {
  const revu = (await revuMeasures())[0];
  const ours = await ourMeasure();
  for (const slot of ["X", "D"] as const) {
    assert.ok(formatKeys(revu, slot)?.includes("/F"), `Revu's ${slot} should carry /F`);
    assert.ok(formatKeys(ours, slot)?.includes("/F"), `our ${slot} lost its /F`);
  }
  for (const slot of ["A", "T", "V"] as const) {
    assert.ok(!formatKeys(revu, slot)?.includes("/F"), `Revu's ${slot} should NOT carry /F`);
    assert.ok(
      !formatKeys(ours, slot)?.includes("/F"),
      `our ${slot} carries /F — that tells a reader to show ${slot === "A" ? "an area" : slot === "T" ? "an angle" : "a volume"} in quarter fractions`,
    );
  }
});

test("⚠⚠ every slot's NumberFormat carries the SAME KEYS Revu uses", { skip: NO_BB }, async () => {
  // The whole point: a missing /FD or /SS is invisible to our own reader and
  // may not be to Revu's.
  const revu = (await revuMeasures())[0];
  const ours = await ourMeasure();
  for (const slot of ["X", "D", "A", "T", "V"] as const) {
    assert.deepEqual(
      formatKeys(ours, slot),
      formatKeys(revu, slot),
      `${slot}'s NumberFormat keys differ from Revu's`,
    );
  }
});

test("⚠ /D is a TWO-element array in both — that is what produces `4'-5\"`", { skip: NO_BB }, async () => {
  const revu = (await revuMeasures())[0];
  const ours = await ourMeasure();
  const size = (d: PDFDict) => (d.lookup(PDFName.of("D")) as PDFArray).size();
  assert.equal(size(revu), 2);
  assert.equal(size(ours), 2);
});

test("⚠ a DECIMAL sheet drops /F from the linear formats too, as Revu does for decimals", async () => {
  // Revu's only decimal formats in this fixture are A/T/V, and they omit /F
  // rather than spelling out /F /D. A metric sheet follows the same convention.
  const metric = await ourMeasure({ scaleX: 0.01, scaleY: 0.01, isAnisotropic: false, unit: "meter" });
  for (const slot of ["X", "D", "A", "T", "V"] as const) {
    assert.ok(!formatKeys(metric, slot)?.includes("/F"), `${slot} should omit /F on a decimal sheet`);
    assert.ok(formatKeys(metric, slot)?.includes("/D"), `${slot} still needs its /D precision`);
  }
});
