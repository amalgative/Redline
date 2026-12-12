import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * Our annotations against **Revu's own**, key by key — the same treatment that
 * caught the `/Measure` fraction-pair defect (`measureRevuDiff.test.ts`), applied
 * to the two subtypes changed for §A1 and §A4.
 *
 * ⚠ `spec_hard.md` §H6.5: *"a validator and a signer written by the same person
 * agreeing with each other proves nothing."* Everything else about those two
 * fixes was gated against our own reader.
 *
 * ⚠ This pins the DIFFERENCE, not equality. Revu writes keys we deliberately do
 * not (its private ones, and — on measurement types — §5.2's `/RC`+`/DS`); the point is
 * that the list is measured and cannot grow silently.
 */

const FIXTURE = BB_TEST;
const txt = (v: unknown) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined);

async function annotsByNm(bytes: Uint8Array): Promise<Map<string, { subj: string; dict: PDFDict }>> {
  const doc = await PDFDocument.load(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out = new Map<string, { subj: string; dict: PDFDict }>();
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a) continue;
      const nm = txt(a.lookup(PDFName.of("NM")));
      if (nm) out.set(nm, { subj: txt(a.lookup(PDFName.of("Subj"))) ?? "", dict: a });
    }
  }
  return out;
}

let cached: { before: Awaited<ReturnType<typeof annotsByNm>>; after: Awaited<ReturnType<typeof annotsByNm>>; markups: Markup[] } | null = null;

async function roundTrip() {
  if (cached) return cached;
  const src = new Uint8Array(readFileSync(FIXTURE));
  const ab = () => src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: src.slice() }).promise;
  const dicts = await readAnnotDicts(ab());
  const markups: Markup[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const raw = await page.getAnnotations({ intent: "display" });
    const view = page.view as number[];
    const en = raw.map((a: Record<string, unknown>) => {
      const d = a.id ? dicts.get(a.id as string) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups: ms } = markupsFromAnnots(en as never, p - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `p${p}m${n++}`, layerId: null,
    });
    markups.push(...ms);
  }
  await doc.loadingTask.destroy();
  const out = await exportAnnotatedPdf(ab(), markups, { markupOutput: "annotations" });
  cached = { before: await annotsByNm(src), after: await annotsByNm(out), markups };
  return cached;
}

const keys = (d: PDFDict) => new Set(d.keys().map((k) => k.asString()));
const firstWithSubj = (m: Map<string, { subj: string; dict: PDFDict }>, subj: string) =>
  [...m.entries()].find(([, v]) => v.subj === subj);

/**
 * Keys Revu writes on an annotation that we deliberately do not.
 *
 * ⚠ Each is here for a stated reason. A key that appears in the diff and is NOT
 * listed is a new drop and fails.
 */
const NOT_OURS: Record<string, string> = {
  "/P": "the page back-reference. Optional — the annotation is already in the page's /Annots — and no reader in use needs it.",
  // ⚠ /RC and /DS were "unbuilt" until 2026-07-31 and are WRITTEN now (§5.2).
  // They stay listed because Revu also puts them on annotation types we do not
  // treat as text-bearing — a Count Measurement carries both. Removing the
  // entries would fail the count diff.
  "/RC": "§5.2 rich content. Written for text and callout; Revu also writes it on measurements, which we do not.",
  "/DS": "§5.2 default style. Same — written for text-bearing markups only.",
  "/RD": "rect-difference. We write it for rectangle/ellipse/highlight/callout, where the inflation is ours to declare; Revu also writes it on a flag.",
  "/Flag": "⚠ A REVU PRIVATE KEY ON ITS FLAG TOOL. §A1's prescribed fix names /FreeText + /Subj + /DA and does NOT mention this. Whether Revu needs it to place a flag in the Flags workflow is UNVERIFIED — §10 forbids inventing values, so it is not written.",
  "/FillOpacity": "written only when the markup carries a fill; Revu writes it more often.",
  "/Version": "Revu's own schema version. §10: not invented.",
  "/DepthUnit": "§5.1 names it a Revu private companion on measurements. Passed through under R5 where retained; never invented.",
  "/MeasurementTypes": "same — a §5.1 private companion.",
  "/BBMeasure": "Revu's second measure dictionary. We write /Measure; inventing a /BBMeasure would assert a scale twice.",
  "/GroupNesting": "read on import for composite detection; not re-emitted for a markup we modelled.",
  "/NumCounts": "⚠ THE TALLY — see the count test below. Not a deliberate omission so much as an unmodelled one.",
  "/Label": "Revu's count label. Unmodelled.",
  "/IC": "interior colour — written when our markup has a fill.",
};

test("⚠ the round trip really produced comparable annotations — else every diff below is vacuous", { skip: NO_BB }, async () => {
  const { before, after } = await roundTrip();
  assert.equal(before.size, 76);
  assert.equal(after.size, 76);
  assert.ok(firstWithSubj(before, "Flag"), "no Flag in the fixture");
  assert.ok(firstWithSubj(before, "Count Measurement"), "no Count Measurement in the fixture");
});

for (const subj of ["Flag", "Count Measurement"]) {
  test(`⚠⚠ every key Revu writes on a ${subj} that we do not is a KNOWN, stated omission`, { skip: NO_BB }, async () => {
    const { before, after } = await roundTrip();
    const entry = firstWithSubj(before, subj)!;
    const ours = after.get(entry[0])!;
    const revuOnly = [...keys(entry[1].dict)].filter((k) => !keys(ours.dict).has(k)).sort();
    const unexplained = revuOnly.filter((k) => !(k in NOT_OURS));
    assert.deepEqual(
      unexplained,
      [],
      `keys Revu writes on a ${subj} that we drop with no stated reason: ${unexplained.join(" ")}`,
    );
    assert.ok(revuOnly.length >= 4, `only ${revuOnly.length} differences — is the diff working?`);
  });
}

test("⚠ the §A1 flag really is a /FreeText with Revu's own /Subj and a /DA", { skip: NO_BB }, async () => {
  const { before, after } = await roundTrip();
  const entry = firstWithSubj(before, "Flag")!;
  const ours = after.get(entry[0])!.dict;
  assert.equal(String(ours.lookup(PDFName.of("Subtype"))), "/FreeText");
  assert.equal(txt(ours.lookup(PDFName.of("Subj"))), "Flag");
  assert.ok(ours.lookup(PDFName.of("DA")), "no /DA — a reader regenerating the caption has no colour");
});

test("⚠ the §A4 count really is a /Polygon carrying /Vertices and /IT", { skip: NO_BB }, async () => {
  const { before, after } = await roundTrip();
  const entry = firstWithSubj(before, "Count Measurement")!;
  const ours = after.get(entry[0])!.dict;
  assert.equal(String(ours.lookup(PDFName.of("Subtype"))), "/Polygon");
  assert.equal(String(ours.lookup(PDFName.of("IT"))), "/PolygonCount");
  assert.ok(ours.lookup(PDFName.of("Vertices")) instanceof PDFArray, "a /Polygon with no /Vertices is incomplete");
});

test("⚠⚠⚠ A REVU COUNT OF 2 IMPORTS AS 1 — the tally is dropped, and this DOCUMENTS it", { skip: NO_BB }, async () => {
  // ⚠⚠ **A MEASURED, PRE-EXISTING DEFECT ON THE TAKEOFF FEATURE.** Revu packs
  // several count MARKS into one annotation and states the tally in
  // `/NumCounts`. The fixture's two Count Measurements each carry
  // `/NumCounts 2` with **six** vertices — two marker shapes of three vertices,
  // clustered around (93,381) and (107,388).
  //
  // `pdfAnnotImport` takes the CENTROID of all six and emits ONE count markup.
  // So four counts arrive as two, and neither sits where Revu put it.
  //
  // ⚠ `numCounts` is already read by `annotDicts` and reaches `RawAnnot` — it is
  // discarded at the model boundary, because `CountMarkup` has no tally field.
  //
  // ⚠ NOT FIXED HERE, because the fix is a modelling decision with a cross-repo
  // consequence (§9): either N markups per annotation, or one markup with a
  // tally — which changes the Markups List, takeoff totals, `markupPatch`'s zod
  // whitelist and the vendored server schema. This test pins the CURRENT
  // behaviour so the number cannot get quietly worse, and names the defect.
  const src = new Uint8Array(readFileSync(FIXTURE));
  const ab = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const counts = [...dicts.values()].filter((d) => d.subj === "Count Measurement");
  assert.equal(counts.length, 2, "the fixture's two Count Measurements");
  assert.deepEqual(counts.map((c) => c.numCounts), [2, 2], "each states a tally of 2 — four counts in all");

  const { markups } = await roundTrip();
  const ourCounts = markups.filter((m) => m.type === "count" && m.subject === "Count Measurement");
  assert.equal(
    ourCounts.length,
    2,
    "CURRENT behaviour: one markup per annotation, so Revu's four counts are two here. " +
      "If this becomes 4, the tally was modelled — delete this test and celebrate.",
  );
});

test("⚠ Revu's `Switch` count is NumCounts 1 — so the tally loss is not universal", { skip: NO_BB }, async () => {
  // The control: an annotation whose tally IS 1 round-trips at the right number,
  // which is what makes the case above a tally defect rather than a general
  // count defect.
  const src = new Uint8Array(readFileSync(FIXTURE));
  const ab = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const sw = [...dicts.values()].find((d) => d.subj === "Switch");
  assert.equal(sw?.numCounts, 1);
  const { markups } = await roundTrip();
  assert.equal(markups.filter((m) => m.type === "count" && m.subject === "Switch").length, 1);
});

test("⚠ /NumCounts is READ and then discarded — the loss is at the model, not the parser", { skip: NO_BB }, async () => {
  // Worth pinning separately: the parser is fine. `CountMarkup` has nowhere to
  // put the number, so a fix is a model change and not a parsing one.
  const src = new Uint8Array(readFileSync(FIXTURE));
  const ab = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  assert.equal([...dicts.values()].filter((d) => d.numCounts !== undefined).length, 3);
  const { markups } = await roundTrip();
  const anyTally = markups.some((m) => "numCounts" in (m as unknown as Record<string, unknown>));
  assert.equal(anyTally, false, "a tally field appeared on the markup — update this test and the one above");
});
