import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { markupsFromAnnots } from "./pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts, type AnnotDictInfo } from "./annotDicts.ts";
import { REAL_UNIT_BY_SYMBOL } from "../measure/units.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **`spec_interop.md` §8 Gate 1 — identity symmetry.** Step 1 of §9's build
 * order, and the spec is explicit that it comes *before* any fix: it is cheap,
 * it fails immediately on the known asymmetries, and its real job is to **stop
 * the next one being added silently**.
 *
 * For every annotation in the real Revu fixture: import it, export it, and
 * compare `Subtype`, `/IT` and `/Subj` against what Revu wrote.
 *
 * ⚠ **Each asymmetry we currently have is ALLOWLISTED below with its reason and
 * its exact count**, so this test passes today and fails the moment a new one
 * appears — or an old one is fixed. Both directions are deliberate: fixing one
 * means deleting its entry, which is how the list stays honest instead of
 * decaying into "expected failures nobody reads".
 *
 * ⚠ ONE reader is used for both sides. Reading Revu's dictionaries with one
 * library and ours with another is a probe bug waiting to happen — a difference
 * in how two readers normalise a name would read as a product asymmetry.
 */

const FIXTURE = BB_TEST;

interface Ident {
  subtype: string;
  it?: string;
  subj?: string;
}

const txt = (v: unknown): string | undefined =>
  v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined;

/** `{NM -> identity}` for every annotation carrying an `/NM`. */
async function identities(bytes: Uint8Array): Promise<Map<string, Ident>> {
  const doc = await PDFDocument.load(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out = new Map<string, Ident>();
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i);
      if (!(a instanceof PDFDict)) continue;
      const nm = txt(a.lookup(PDFName.of("NM")));
      if (!nm) continue;
      out.set(nm, {
        subtype: String(a.lookup(PDFName.of("Subtype")) ?? "").replace(/^\//, ""),
        it: a.has(PDFName.of("IT")) ? String(a.lookup(PDFName.of("IT"))).replace(/^\//, "") : undefined,
        subj: txt(a.lookup(PDFName.of("Subj"))),
      });
    }
  }
  return out;
}

/**
 * Import every page's annotations exactly as the app does — INCLUDING adopting
 * the file's own scale.
 *
 * ⚠⚠ **Returning only the markups made this gate unfaithful to the path it
 * guards.** `src/ui/App.tsx` (`scaleFromFile`, in the annotation import) adopts an imported `/Measure` scale as the
 * document's default ("From PDF") when we have no calibration of our own, so a
 * Revu file is CALIBRATED by the time anything exports it. This helper used to
 * hand the markups to `exportAnnotatedPdf` with no calibration at all, which
 * meant the round trip it measured was one the product never performs.
 *
 * That is not a cosmetic difference. With no calibration the exporter writes no
 * `/Measure`, so any change that ties a measurement's `/IT` to having a scale
 * behind it — which is what §5.1 asks for — shows up here as five fresh
 * identity regressions on annotations that arrived with a perfectly good scale.
 * A correct change looked like a regression, and that is why the §5.1 fix was
 * reverted once already.
 */
async function importAll(src: Uint8Array): Promise<{ markups: Markup[]; calibration: DocCalibration }> {
  const ab = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: src.slice() }).promise;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  // The first /Measure scale the file states, exactly as App.tsx picks it.
  let scaleFromFile: AnnotDictInfo["scale"] | undefined;
  for (const d of dicts.values()) {
    if ((d as AnnotDictInfo)?.scale && !scaleFromFile) scaleFromFile = (d as AnnotDictInfo).scale;
  }
  const out: Markup[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const raw = await page.getAnnotations({ intent: "display" });
    const view = page.view as number[];
    const annots = raw.map((a: Record<string, unknown>) => {
      const d = a.id ? dicts.get(a.id as string) : undefined;
      return d
        ? enrichAnnot(a, d)
        : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(annots as never, p - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `p${p}m${n++}`,
      layerId: null,
    });
    out.push(...markups);
  }
  await doc.loadingTask.destroy();
  const unit = scaleFromFile ? REAL_UNIT_BY_SYMBOL[scaleFromFile.unit.trim()] : undefined;
  const calibration: DocCalibration =
    scaleFromFile && unit
      ? {
          regions: [],
          pages: {},
          default: {
            name: "From PDF",
            scaleX: scaleFromFile.perPoint,
            scaleY: scaleFromFile.perPoint,
            isAnisotropic: false,
            unit,
            ...(scaleFromFile.fractionalPrecision
              ? { fractionalPrecision: scaleFromFile.fractionalPrecision }
              : {}),
          },
        }
      : { regions: [], pages: {}, default: null };
  return { markups: out, calibration };
}

/**
 * The asymmetries this build currently has, MEASURED from the fixture on
 * 2026-07-31 — not predicted from the source.
 *
 * ⚠ Keyed `field:revu->ours` with an exact count. Delete an entry when its fix
 * lands; the test will tell you, because the count will no longer match.
 */
const KNOWN: Record<string, { count: number; why: string }> = {
  // ⚠ `Subtype:FreeText->Stamp` (§A1, the Flag) and `Subtype:Polygon->Stamp`
  // (§A4, the Count) were here and are FIXED — `subtypeFor` now writes
  // /FreeText and /Polygon. Their entries were deleted because this test
  // demanded it: it fails on a count that no longer matches, which is what
  // stops an allowlist decaying into expected-failures nobody reads.
  // ⚠⚠ `IT:PolygonCloud->` (×5) and `IT:LineArrow->` (×2) were the last two
  // entries and are FIXED, so **this allowlist is now EMPTY**. The clouds' entry
  // read "the geometry and /BE survive, the tool identity does not" — a Cloud,
  // a Cloud+, a Revision Callout and the Architect stamp all arrived carrying
  // `/IT /PolygonCloud` and went back with none; an Arrow went back a plain
  // `/Line`. The writer now states both, and both are BACKED: the cloud intent
  // names the `/BE /S /C` it writes, the arrow intent names its `/LE`.
  //
  // ⚠ An empty KNOWN is the point of this gate, not a reason to relax it. The
  // count assertions below iterate it, so an empty object makes them vacuous —
  // which is why the non-vacuity checks in the test body assert on the FIXTURE
  // (76 annotations) rather than on this list.
  // ⚠ `IT:CircleArc->` was here and is FIXED. Its entry said the import
  // "flattens Revu's Arc to our `ellipse`, so the arc-ness is lost before the
  // exporter is reached" — an open curve arriving as a closed shape. The
  // importer now reads `/Angle1` / `/Angle2` into our three-point arc and the
  // writer states them back, so Revu keeps its Arc. This test is what demanded
  // the entry be deleted rather than left behind as a lie: it failed on a
  // count of 0 against an allowlisted 1.
  // ⚠ `IT:CircleDimension->`, `IT:PolyLineAngle->` and `IT:PolygonRadius->` (×2)
  // were here and are FIXED. Their entries said §7's Diameter, Angle and Radius
  // Measurements were "a tool our model does not have" — but the model has had
  // `measureAs` all along, and `INTERPRETED_BY_INTENT` in `pdfAnnotImport.ts`
  // was already READING all four intents into it. Only the writer was missing,
  // so a takeoff came in as a measurement and went back out as a plain shape:
  // **four quantities lost on a save**, the same class as the /NumCounts tally.
  // `pdfAnnots.ts`'s `INTENT_BY_MEASURE_AS` is the inverse map, and deleting
  // these entries is what this test asks for when an asymmetry is closed.
};

test("⚠⚠ §8 Gate 1 — Revu's Subtype / /IT / /Subj survive a round trip, or are a KNOWN asymmetry", { skip: NO_BB }, async () => {
  const src = new Uint8Array(readFileSync(FIXTURE));
  const before = await identities(src);
  const { markups, calibration } = await importAll(src);
  // ⚠ The adoption is asserted, not assumed. If the fixture ever stops stating a
  // scale — or the reader stops finding it — `calibration.default` goes null,
  // the export writes no /Measure, and this gate quietly goes back to measuring
  // a round trip the product does not perform. That is the exact failure that
  // sent the §5.1 fix to a revert, so it is a hard failure here rather than a
  // silent change of subject.
  assert.ok(
    calibration.default,
    "the fixture's own /Measure scale was not adopted — this gate is no longer the app's path",
  );
  assert.equal(calibration.default?.unit, "foot", "BB_test.pdf states its scale in feet");
  const out = await exportAnnotatedPdf(
    src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer,
    markups,
    { markupOutput: "annotations", calibration },
  );
  const after = await identities(out);

  // ⚠ Non-vacuity first: an empty comparison would make every assertion pass.
  assert.equal(before.size, 76, "the fixture should carry 76 annotations with an /NM");
  assert.equal(after.size, before.size, "an annotation lost its /NM across the round trip");

  const seen: Record<string, number> = {};
  const unexpected: string[] = [];
  for (const [nm, r] of before) {
    const o = after.get(nm);
    assert.ok(o, `${nm} vanished from the export`);
    const diffs: [string, string, string][] = [];
    if (r.subtype !== o.subtype) diffs.push(["Subtype", r.subtype, o.subtype]);
    if ((r.it ?? "") !== (o.it ?? "")) diffs.push(["IT", r.it ?? "", o.it ?? ""]);
    if ((r.subj ?? "") !== (o.subj ?? "")) diffs.push(["Subj", r.subj ?? "", o.subj ?? ""]);
    for (const [field, from, to] of diffs) {
      const key = `${field}:${from}->${to}`;
      seen[key] = (seen[key] ?? 0) + 1;
      if (!KNOWN[key]) unexpected.push(`${key}  (${r.subj ?? "?"}, /NM ${nm.slice(0, 10)}…)`);
    }
  }

  assert.deepEqual(
    unexpected,
    [],
    `NEW identity asymmetries — Revu will no longer recognise these as the tool they came from:\n  ${unexpected.join("\n  ")}`,
  );

  /**
   * ⚠⚠ **THE ALLOWLIST IS EMPTY, AND THAT IS AN ASSERTION NOW.**
   *
   * Every Revu annotation in the fixture round-trips with its `Subtype`, `/IT`
   * and `/Subj` intact — there is no longer a single known asymmetry. Stating it
   * turns an accident into a decision: a future entry has to delete this line,
   * which is a deliberate act rather than a quiet addition to a list nobody
   * re-reads. That is exactly how the five dropped `/IT`s survived for months.
   *
   * ⚠ If you genuinely need to allowlist something again, delete this and say in
   * the entry why the loss is acceptable — the same bar the old entries met.
   */
  assert.deepEqual(Object.keys(KNOWN), [],
    "a KNOWN asymmetry was added back — Gate 1 was clean, so this is a regression being recorded rather than fixed");

  // ⚠ And the counts, so that FIXING one is also noticed: the entry must then
  // be deleted rather than left behind as a lie about the current state.
  for (const [key, { count }] of Object.entries(KNOWN)) {
    assert.equal(
      seen[key] ?? 0,
      count,
      `KNOWN asymmetry '${key}' now occurs ${seen[key] ?? 0}× (allowlisted as ${count}×). ` +
        `If you fixed it, delete its entry from KNOWN; if it spread, that is a regression.`,
    );
  }
});

test("⚠ §5.3 — /Subj survives on every annotation, so Revu keeps its tool identity", { skip: NO_BB }, async () => {
  // Subject is Revu's TOOL NAME as well as the user's Subject column, so losing
  // it costs the tool identity in Revu's Markups List. Asserted separately from
  // the allowlist above because there is nothing to allow: it is clean today,
  // and §5.3's proposed change (defaulting an empty /Subj) must not break it.
  const src = new Uint8Array(readFileSync(FIXTURE));
  const before = await identities(src);
  const { markups, calibration } = await importAll(src);
  const out = await exportAnnotatedPdf(
    src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer,
    markups,
    { markupOutput: "annotations", calibration },
  );
  const after = await identities(out);
  const lost = [...before].filter(([nm, r]) => (r.subj ?? "") !== (after.get(nm)?.subj ?? "")).map(([nm]) => nm);
  assert.deepEqual(lost, [], `/Subj changed on ${lost.length} annotations`);
  assert.ok([...before.values()].filter((r) => r.subj).length > 60, "the /Subj scan is vacuous");
});

test("⚠ the fixture's 'Highlight' is an /Ink pen, NOT a text /Highlight", { skip: NO_BB }, async () => {
  // ⚠ Correction to `spec_interop.md` §A2, which reads as though the fixture
  // demonstrates the text-highlight asymmetry. It does not: the census's
  // "Highlight 1" is a /Subj name on an **/Ink** annotation — Revu's highlighter
  // pen. There is no /Highlight subtype in this file at all, so A2's
  // `highlight → /Square` claim is real in `subtypeFor()` but is NOT exercised
  // here, and Gate 1 cannot catch it. A fixture with real text highlights is
  // needed before A2 can be gated.
  const src = new Uint8Array(readFileSync(FIXTURE));
  const before = await identities(src);
  const subtypes = new Set([...before.values()].map((r) => r.subtype));
  assert.ok(!subtypes.has("Highlight"), "a text /Highlight appeared — A2 can now be gated here");
  const inkHighlight = [...before.values()].filter((r) => r.subj === "Highlight");
  assert.equal(inkHighlight.length, 1);
  assert.equal(inkHighlight[0].subtype, "Ink");
});
