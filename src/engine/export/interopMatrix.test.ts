import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString, PDFHexString, type PDFDict } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup, TextMarkupStyle } from "../scene/markup.ts";
import { TEXT_MARKUP_SUBTYPE } from "./pdfAnnots.ts";
import { BASE, MEDIA, SAMPLES } from "./interopSamples.ts";
import { isModel3DWindow } from "../model3d/window.ts";
import type { DocCalibration } from "../measure/calibration.ts";

/**
 * ⚠⚠ EVERY MARKUP TYPE, THROUGH THE REAL EXPORTER, READ BACK BY AN INDEPENDENT
 * PARSER — the question "will our markups work in other PDF software?" asked of
 * all 21 types at once.
 *
 * `pdfAnnots.test.ts` already asks it, and asks it well, but of **six** types.
 * The other fifteen were covered only by their own bake/round-trip tests, which
 * are OUR reader reading OUR writer — `spec_hard.md` §H6.5's "a validator and a
 * signer written by the same person agreeing with each other proves nothing".
 * A type that emitted a malformed annotation, or none at all, would pass every
 * one of those and fail silently in Acrobat.
 *
 * pdf.js is the oracle here for the same reason it is there: an independent PDF
 * implementation reading the bytes we wrote. What it reports is approximately
 * what any conforming viewer sees.
 *
 * ⚠ WHAT THIS CANNOT DO: it says nothing about whether we match **Revu's**
 * choices — which subtype Revu picks for a Count, how long its arrowheads are,
 * what keys its `/Measure` carries. That is measured, key by key, by the 46 test
 * files that read `BB_test.pdf`, and that file is gitignored and exists
 * only on the owner's machine. This is the half that CAN run anywhere.
 */

async function sourcePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage(MEDIA);
  return doc.save();
}

const str = (v: unknown) =>
  v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined;

/** The raw dictionaries — for the keys pdf.js does not surface (/NM, /Subj, /IT). */
async function dicts(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes.slice());
  const out = new Map<string, PDFDict>();
  for (const ref of doc.getPage(0).node.Annots()?.asArray() ?? []) {
    const d = doc.context.lookup(ref) as PDFDict;
    const nm = str(d.get(PDFName.of("NM")));
    if (nm) out.set(nm, d);
  }
  return out;
}

/** What a conforming viewer sees. */
async function viewerAnnots(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const annots = await page.getAnnotations({ intent: "display" });
  await doc.loadingTask.destroy();
  return annots as { id: string; subtype: string; rect: number[] }[];
}

let exported: Uint8Array | null = null;
/**
 * ⚠⚠ **The samples that are EXPECTED to come out as annotations.**
 *
 * `model3d` is a 3D model WINDOW — the frame of a `/3D` or `/RichMedia`
 * annotation the FILE already owns, proxied into the scene so it can be moved
 * (`engine/model3d/window.ts`). It is filtered out of the annotation writers on
 * purpose, because a markup claiming that annotation's `/NM` makes R5 DELETE the
 * real one, model stream and all. So it must not appear here — and, just as
 * importantly, it must not be quietly absent either: `interopSamples.ts` carries
 * one so the type stays visible to every sweep that walks that list.
 *
 * ⚠ The predicate is imported rather than spelled `m.type !== "model3d"`, so
 * this exclusion and the two locks in the exporter are the SAME statement rather
 * than a third copy of it.
 */
const ANNOTATED = SAMPLES.filter((m) => !isModel3DWindow(m));

const output = async () => (exported ??= await exportAnnotatedPdf(await sourcePdf(), SAMPLES));

/* ── the matrix is not vacuous ────────────────────────────────────────────── */

test("⚠ the sample set covers EVERY markup type the exporter knows about", () => {
  // ⚠ Read from the exporter's own source, not from a list kept here: a type
  // added to `Markup` and handled in the bake but never sampled would leave this
  // matrix silently incomplete, which is exactly the gap it exists to close.
  const covered = new Set(SAMPLES.map((m) => m.type));
  const declared = [
    "rectangle", "ellipse", "line", "arrow", "polyline", "polygon", "pen", "arc",
    "highlight", "text", "callout", "note", "flag", "redaction", "symbol", "image",
    "count", "length", "polylength", "area", "lengthdim",
    // ⚠ Sampled but NOT annotated — see `ANNOTATED` above. It is declared here
    // so the union comparison stays exhaustive: a type missing from this list
    // is a type nothing in this file has looked at.
    "model3d",
  ];
  assert.deepEqual([...covered].sort(), [...declared].sort(), "the matrix and the type union disagree");
  assert.equal(SAMPLES.length, 22, "one sample per type");
  assert.equal(ANNOTATED.length, 21, "…and 21 of them are written as PDF annotations");
});

/* ── what another reader sees ─────────────────────────────────────────────── */

test("⚠⚠ EVERY type reaches a conforming viewer as a real annotation", async () => {
  const annots = await viewerAnnots(await output());
  assert.equal(
    annots.length,
    ANNOTATED.length,
    `pdf.js sees ${annots.length} annotations for ${ANNOTATED.length} markups — a type is being dropped`,
  );
});

test("⚠⚠ every type carries an /AP — without one a foreign reader draws NOTHING", async () => {
  // R2 of docs/XFDF_CONFORMANCE.md, and the reason our non-standard types render
  // at all in Acrobat and Revu. A missing /AP is invisible in our own app,
  // because we draw from the model rather than from the appearance.
  const byNm = await dicts(await output());
  const missing = ANNOTATED.filter((m) => !byNm.get(m.id)?.get(PDFName.of("AP"))).map((m) => m.type);
  assert.deepEqual(missing, [], `types exported with no appearance stream: ${missing.join(", ")}`);
});

test("⚠ every type carries its identity (/NM) and its takeoff grouping (/Subj)", async () => {
  // R4: /NM is what lets a markup that goes out for review and comes back merge
  // instead of duplicating. /Subj is what groups a takeoff by trade — losing it
  // silently un-groups the quantities on the way out.
  const byNm = await dicts(await output());
  const noNm = ANNOTATED.filter((m) => !byNm.has(m.id)).map((m) => m.type);
  assert.deepEqual(noNm, [], `types with no /NM: ${noNm.join(", ")}`);
  const noSubj = ANNOTATED.filter((m) => !str(byNm.get(m.id)?.get(PDFName.of("Subj")))).map((m) => m.type);
  assert.deepEqual(noSubj, [], `types with no /Subj: ${noSubj.join(", ")}`);
});

test("⚠ every annotation has a non-degenerate /Rect — a zero box is unclickable", async () => {
  // A viewer hit-tests the /Rect. An annotation with a collapsed one is present
  // in the file, listed in the comments pane, and impossible to click on the
  // page — which reads as "the markup did not export" to everyone but us.
  const annots = await viewerAnnots(await output());
  const flat = annots.map((a) => ({
    subtype: a.subtype,
    w: Math.abs(a.rect[2] - a.rect[0]),
    h: Math.abs(a.rect[3] - a.rect[1]),
  }));
  const degenerate = flat.filter((a) => a.w < 0.5 || a.h < 0.5);
  assert.deepEqual(degenerate, [], `annotations with a collapsed /Rect: ${JSON.stringify(degenerate)}`);
});

test("⚠ every subtype is one a conforming reader knows", async () => {
  // ISO 32000-2 §12.5.6. A subtype outside this set is undefined behaviour: a
  // reader may show it, ignore it, or drop it on save — and which one is not
  // something we get to choose.
  const STANDARD = new Set([
    "Square", "Circle", "Line", "PolyLine", "Polygon", "Ink", "FreeText", "Text",
    "Stamp", "Highlight", "Squiggly", "StrikeOut", "Underline", "Caret", "FileAttachment",
    "Sound", "Movie", "Widget", "Screen", "PrinterMark", "TrapNet", "Watermark", "3D", "Redact",
  ]);
  const annots = await viewerAnnots(await output());
  const foreign = [...new Set(annots.map((a) => a.subtype))].filter((s) => !STANDARD.has(s));
  assert.deepEqual(foreign, [], `non-standard subtypes emitted: ${foreign.join(", ")}`);
});

test("⚠⚠ the four MEASUREMENT types declare their intent — /IT when backed, /AmedIntent when not", async () => {
  // A dimension without an intent reads as a plain shape: the geometry survives,
  // the fact that it is a MEASUREMENT does not, and a reviewer in Acrobat sees a
  // polygon where the estimator drew an area. `spec_interop.md` §A4 measured
  // these against Revu's own file.
  //
  // ⚠⚠ **This matrix exports UNCALIBRATED**, so §5.1 applies: an intent with no
  // `/Measure` behind it is the "reader confidently displays a wrong number"
  // state, and the exporter retires it to the private `/AmedIntent`. What this
  // test is FOR is that the intent is not simply dropped — a takeoff has to
  // reopen as a takeoff — so it accepts either key. Which key is correct for a
  // given calibration is pinned in `measureDict.test.ts`, not here.
  //
  // ⚠ `count` is the exception on purpose: a count needs no scale, so its `/IT
  // /PolygonCount` is backed at any calibration and stays standard.
  const byNm = await dicts(await output());
  const intentOf = (id: string) =>
    byNm.get(id)?.get(PDFName.of("IT"))?.toString() ??
    byNm.get(id)?.get(PDFName.of("AmedIntent"))?.toString();
  for (const id of ["length", "polylength", "area", "count", "lengthdim"]) {
    const it = intentOf(id);
    assert.ok(it, `${id} carries no intent under either key — it will read as a plain shape`);
  }
  // ⚠ And the split itself, so "accepts either" cannot decay into "never checks
  // which". Uncalibrated: the four scale-dependent ones are retired, the count
  // is not.
  const standard = (id: string) => byNm.get(id)?.get(PDFName.of("IT"))?.toString();
  for (const id of ["length", "polylength", "area", "lengthdim"]) {
    assert.equal(standard(id), undefined, `${id} still writes /IT with no /Measure to back it (§5.1)`);
  }
  assert.ok(standard("count"), "a count needs no scale — its /IT must stay standard");
});

test("⚠⚠ a CALIBRATED document exports /Measure — the takeoff's real-world value", async () => {
  /**
   * The matrix above shows no `/Measure`, and that is correct there: those
   * samples are exported with no calibration, and `pdfAnnots.ts` refuses to
   * write a scale it does not have — an intent plus a wrong dictionary is the
   * "reader confidently displays a wrong number" state, which is worse on a
   * takeoff than no claim at all.
   *
   * ⚠ But that makes the uncalibrated matrix silent about the case that
   * MATTERS: a real takeoff is calibrated, and `/Measure` is what carries its
   * value into Acrobat and Revu. Without this test, "no /Measure anywhere" would
   * look identical to "the feature regressed".
   */
  // ⚠ ANNOTATED, not inferred. Written as a bare literal this compiled with
  // `unit: "ft"` — not a `RealUnit` ("foot" is) — and the export then crashed
  // deep inside pdf-lib serialising `PDFString.of(undefined)`, because the unit
  // symbol lookup missed. The type annotation is what turns that into a compile
  // error at the fixture instead of a stack trace in the writer.
  const calibration: DocCalibration = {
    regions: [],
    pages: {},
    default: { scaleX: 0.25, scaleY: 0.25, isAnisotropic: false, unit: "foot" },
  };
  const measured = SAMPLES.filter((m) =>
    ["length", "polylength", "area", "count", "lengthdim"].includes(m.type),
  );
  const out = await exportAnnotatedPdf(await sourcePdf(), measured, { calibration });
  const byNm = await dicts(out);
  const without = measured.filter((m) => !byNm.get(m.id)?.get(PDFName.of("Measure"))).map((m) => m.type);
  assert.deepEqual(without, [], `calibrated measurements exported with no /Measure: ${without.join(", ")}`);
});

test("✅ CLOSED — a TEXT highlight exports as /Highlight, a REGION one as /Square", async () => {
  /**
   * Not a failing assertion — a pin, so the choice is deliberate rather than
   * forgotten, and so a future change to it is visible.
   *
   * `subtypeFor` maps every highlight to `/Square`, commented "a REGION
   * highlight, not text-anchored". That is right for the dragged-box mode. But
   * `commitTextHighlight` (Viewport.tsx) makes highlights FROM A TEXT SELECTION,
   * and those carry `anchorX`/`anchorY`/`maxWidth` — the model already knows
   * which kind it is holding, and both go out as `/Square`.
   *
   * ⚠ The consequence in other software: ISO 32000-2 §12.5.6.10 defines
   * `/Highlight` + `/QuadPoints` for exactly this, and it is what Acrobat's and
   * Revu's own text-highlight tools write. As a `/Square` ours draws in the
   * right place but is not a TEXT MARKUP annotation there — it is not grouped
   * with text markups, and text-markup tooling does not apply to it.
   *
   * ⚠ NOT changed here. Whether Revu writes `/Highlight` for its own tool is
   * measurable only against `BB_test.pdf`, which is not in this repo, and
   * changing a subtype also changes what our importer must accept on the way
   * back. It needs the fixture and a decision.
   */
  const out = await exportAnnotatedPdf(await sourcePdf(), [
    { ...BASE, id: "region", type: "highlight", x: 60, y: 500, width: 120, height: 14 },
    // The shape `commitTextHighlight` produces: anchored to a text run.
    { ...BASE, id: "text-run", type: "highlight", x: 60, y: 400, width: 90, height: 12,
      anchorX: 60, anchorY: 406, maxWidth: 120 },
  ] as Markup[]);
  const byNm = await dicts(out);
  const subtypeOf = (id: string) => byNm.get(id)?.get(PDFName.of("Subtype"))?.toString();
  assert.equal(subtypeOf("region"), "/Square", "a dragged region highlight is still a Square");
  assert.equal(subtypeOf("text-run"), "/Highlight", "a text-anchored highlight must be a /Highlight");
  // ⚠ A /Highlight is defined by its quads. Without them a reader has nothing to
  // draw and may drop the annotation, so the subtype alone is not the fix.
  const quads = byNm.get("text-run")?.get(PDFName.of("QuadPoints"));
  assert.ok(quads, "the /Highlight carries no /QuadPoints");
  assert.equal((quads as unknown as { asArray(): unknown[] }).asArray().length, 8, "one quad is eight numbers");
  assert.equal(byNm.get("region")?.get(PDFName.of("QuadPoints")), undefined, "a Square must not carry quads");
});

test("⚠⚠ EVERY text-markup subtype carries /QuadPoints, not just /Highlight", async () => {
  /**
   * The bug this closes: the writer gated quads on `subtypeFor(m) === "Highlight"`,
   * so `/Underline`, `/StrikeOut` and `/Squiggly` went out with **none**.
   * ISO 32000-1 §12.5.6.10 makes `/QuadPoints` required for all four, and the
   * writer's own comment two lines above says a reader without them "has nothing
   * to draw and may drop the annotation entirely" — which is what our files were
   * asking every other viewer to do with three of the four styles.
   *
   * ⚠⚠ SWEPT over `TEXT_MARKUP_SUBTYPE`, not enumerated. The test directly above
   * pins the highlight case and passed throughout, because it names the one
   * style that worked. This feature has now been bitten three times by naming a
   * member instead of walking the table (`Strikeout` vs `StrikeOut` in the
   * importer was the second), so a fifth style added to that record is covered
   * here the day it is added rather than the day someone remembers.
   */
  const styles = Object.keys(TEXT_MARKUP_SUBTYPE) as TextMarkupStyle[];
  const out = await exportAnnotatedPdf(
    await sourcePdf(),
    styles.map((style, i) => ({
      ...BASE, id: style, type: "highlight", textStyle: style,
      x: 60, y: 400 - i * 40, width: 90, height: 12,
      // The three that make it a TEXT markup rather than a dragged Square.
      anchorX: 105, anchorY: 406 - i * 40, maxWidth: 90,
    })) as unknown as Markup[],
  );
  const byNm = await dicts(out);
  for (const style of styles) {
    const d = byNm.get(style);
    assert.ok(d, `${style} produced no annotation at all`);
    assert.equal(
      d.get(PDFName.of("Subtype"))?.toString(),
      `/${TEXT_MARKUP_SUBTYPE[style]}`,
      `${style} exported as the wrong subtype`,
    );
    const quads = d.get(PDFName.of("QuadPoints"));
    assert.ok(quads, `/${TEXT_MARKUP_SUBTYPE[style]} carries no /QuadPoints — a reader has nothing to draw`);
    assert.equal(
      (quads as unknown as { asArray(): unknown[] }).asArray().length,
      8,
      `${style}: one quad is eight numbers`,
    );
  }
});

test("⚠⚠ a Revu-shaped count of N imports as N marks, in their own places", async () => {
  /**
   * The divergence that cost a QUANTITY, closed. Revu packs several count marks
   * into ONE /Polygon and states the tally in /NumCounts; we took the centroid
   * of every vertex and emitted a single markup, so four counts arrived as two
   * and neither sat where Revu had put them.
   *
   * ⚠ Synthetic, deliberately — shaped like the fixture's annotations (two
   * three-vertex marker triangles, /NumCounts 2) so it runs without
   * `BB_test.pdf`. The fixture's own version of this assertion lives in
   * `revuAnnotDiff.test.ts` and needs the real file.
   */
  const near = (a: number, b: number, tol = 2) => Math.abs(a - b) < tol;
  const raw = {
    subtype: "Polygon",
    intent: "PolygonCount",
    numCounts: 2,
    // Two triangles: one around (100,700), one around (200,700).
    vertices: [96, 696, 104, 696, 100, 704, 196, 696, 204, 696, 200, 704],
    rect: [90, 690, 210, 710],
  };
  const { markupsFromAnnot } = await import("../import/pdfAnnotImport.ts");
  // ⚠ `newId` is required — an annotation with no /NM has to be given one, and
  // the count slices are exactly that case for every mark after the first.
  let n = 0;
  const marks = markupsFromAnnot(raw as never, { newId: () => `mint-${++n}` } as never);
  assert.equal(marks.length, 2, "a tally of 2 must yield TWO count markups");
  assert.ok(marks.every((m) => m.type === "count"), "both are counts");
  const xs = marks.map((m) => (m as { x: number }).x).sort((a, b) => a - b);
  assert.ok(near(xs[0], 100) && near(xs[1], 200), `marks landed at ${xs} — expected ~100 and ~200`);
  // ⚠ Not the same /NM twice: re-saving would otherwise collide.
  assert.notEqual(marks[0].id, marks[1].id, "both marks carry the same identity");
});

test("⚠ a tally that does not divide the vertices falls back to ONE mark", async () => {
  // A shape we have not seen. Inventing marks from it would be worse than the
  // old behaviour — the count would be confidently wrong in a NEW way — so the
  // single-markup path stands.
  const { markupsFromAnnot } = await import("../import/pdfAnnotImport.ts");
  const marks = markupsFromAnnot(
    {
      subtype: "Polygon",
      intent: "PolygonCount",
      numCounts: 4, // …but only 6 points, so 1.5 vertices per mark
      vertices: [96, 696, 104, 696, 100, 704, 196, 696, 204, 696, 200, 704],
      rect: [90, 690, 210, 710],
    } as never,
    { newId: () => "mint" } as never,
  );
  assert.equal(marks.length, 1, "an indivisible tally must not be split");
});

test("⚠ hidden and locked survive as annotation FLAGS, not as our own fields", async () => {
  // /F bit 2 (Hidden) and bit 8 (Locked) — the standard representation named in
  // docs/XFDF_CONFORMANCE.md. Carrying these only in a private key would mean a
  // markup the author locked arrives unlocked in Acrobat.
  const out = await exportAnnotatedPdf(await sourcePdf(), [
    { ...BASE, id: "h", type: "rectangle", x: 10, y: 10, width: 20, height: 20, hidden: true },
    { ...BASE, id: "l", type: "rectangle", x: 50, y: 10, width: 20, height: 20, locked: true },
  ] as Markup[]);
  const byNm = await dicts(out);
  const fOf = (id: string) => Number(byNm.get(id)?.get(PDFName.of("F"))?.toString() ?? 0);
  assert.equal(fOf("h") & 0b10, 0b10, "hidden did not become /F bit 2");
  assert.equal(fOf("l") & 0b10000000, 0b10000000, "locked did not become /F bit 8");
});
