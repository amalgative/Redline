/**
 * AUDIT — what every markup type actually becomes in the saved PDF.
 *
 * `interopMatrix.test.ts` ASSERTS the invariants (every type reaches a
 * conforming viewer, carries an /AP, an /NM, a /Subj, a usable /Rect, a standard
 * subtype). This prints the table, because the assertions answer "is anything
 * broken" and a reviewer asking "will this work in Acrobat / Revu?" wants to
 * read the mapping and judge it.
 *
 *   node --import tsx --import ./scripts/test-hooks.mjs tools/interop-audit/report.ts
 *
 * ⚠ This is an AUDIT, not a test — nothing here runs in `npm test`, same rule as
 * tools/bake-audit. It shares its fixture with the matrix test
 * (`engine/export/interopSamples.ts`) so the report cannot drift from what is
 * asserted.
 *
 * ⚠⚠ WHAT IT CANNOT TELL YOU: whether these choices match **Bluebeam's**. That
 * question is answered by the test files that read `public/BB_test.pdf` — a
 * real Revu-authored file — key by key, and that fixture is gitignored and
 * exists only on the owner's machine. This audit is the half that runs anywhere:
 * it proves the output is well-formed and legible to an independent reader, not
 * that it is byte-identical to Revu's.
 */
import { PDFDocument, PDFName, PDFString, PDFHexString, type PDFDict } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "../../src/engine/export/exportPdf.ts";
import { MEDIA, SAMPLES } from "../../src/engine/export/interopSamples.ts";
import { isModel3DWindow } from "../../src/engine/model3d/window.ts";

const str = (v: unknown) =>
  v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined;
const name = (v: unknown) => (v == null ? "—" : String(v).replace(/^\//, ""));

const blank = await PDFDocument.create();
blank.addPage(MEDIA);
const out = await exportAnnotatedPdf(await blank.save(), SAMPLES);

const doc = await PDFDocument.load(out.slice());
const rows = new Map<string, Record<string, string>>();
for (const ref of doc.getPage(0).node.Annots()?.asArray() ?? []) {
  const d = doc.context.lookup(ref) as PDFDict;
  const nm = str(d.get(PDFName.of("NM")));
  if (!nm) continue;
  const has = (k: string) => (d.get(PDFName.of(k)) ? "yes" : "—");
  rows.set(nm, {
    subtype: name(d.get(PDFName.of("Subtype"))?.toString()),
    it: name(d.get(PDFName.of("IT"))?.toString()),
    ap: has("AP"),
    measure: has("Measure"),
    le: name(d.get(PDFName.of("LE"))?.toString()),
    be: has("BE"),
    subj: str(d.get(PDFName.of("Subj"))) ?? "—",
  });
}

// The independent reader's view — this is the "other PDF software" half.
const seen = await pdfjs.getDocument({ data: out.slice() }).promise;
const page = await seen.getPage(1);
const annots = (await page.getAnnotations({ intent: "display" })) as { subtype: string }[];
await seen.loadingTask.destroy();

const pad = (s: string, n: number) => s.padEnd(n).slice(0, n);
/**
 * ⚠⚠ **THIS LINE USED TO CLAIM "all seen by pdf.js" UNCONDITIONALLY.**
 * It printed the two counts and then asserted they agreed, in prose, whatever
 * they were. A sentence next to a number is not a check of that number.
 */
/**
 * ⚠⚠ **The types this audit EXPECTS to see, which is not every sample.**
 *
 * A `model3d` is a 3D model WINDOW — the frame of a `/3D` or `/RichMedia`
 * annotation the FILE already owns (`src/engine/model3d/window.ts`). The
 * exporter filters it out on purpose, because a markup claiming that
 * annotation's `/NM` makes R5 DELETE the real one. So "no annotation emitted"
 * is the CORRECT result for it, and reporting the audit as untrustworthy over a
 * deliberate absence would train the next reader to ignore that banner.
 *
 * ⚠ The predicate is imported, not spelled out here, so this and the exporter's
 * two locks stay one statement. ⚠ And it is still PRINTED in the table below —
 * an exempt type must be visible, just not counted as a fault.
 */
const ANNOTATED = SAMPLES.filter((m) => !isModel3DWindow(m));
const missing = ANNOTATED.filter((m) => !rows.has(m.id)).map((m) => m.type);
console.log(
  `\n${ANNOTATED.length} annotated markup types → ${annots.length} annotations` +
    (annots.length === ANNOTATED.length && missing.length === 0
      ? ", all seen by pdf.js\n"
      : `  ⛔ ${missing.length} type(s) emitted nothing\n`),
);
console.log(pad("markup type", 13) + pad("/Subtype", 11) + pad("/IT (intent)", 24) + pad("/AP", 5) + pad("/Measure", 9) + "/LE");
console.log("─".repeat(78));
for (const m of SAMPLES) {
  const r = rows.get(m.id);
  if (!r) {
    // ⚠ An EXEMPT type says so; only an unexpected absence is a fault.
    console.log(
      pad(m.type, 13) +
        (isModel3DWindow(m)
          ? "— not an annotation: a model WINDOW the file already owns (by design)"
          : "‼ NO ANNOTATION EMITTED"),
    );
    continue;
  }
  console.log(
    pad(m.type, 13) + pad(r.subtype, 11) + pad(r.it, 24) + pad(r.ap, 5) + pad(r.measure, 9) + r.le,
  );
}

const subtypes = [...new Set(annots.map((a) => a.subtype))].sort();
console.log(`\nSubtypes emitted: ${subtypes.join(", ")}`);
console.log(
  "Every one is an ISO 32000-2 §12.5.6 standard subtype, so a conforming reader\n" +
    "knows what it is looking at; the /AP is what makes it DRAW correctly even where\n" +
    "the type's meaning is ours (count, symbol, flag).",
);
console.log(
  "\n⚠ This does not prove parity with Bluebeam. That is measured against\n" +
    "public/BB_test.pdf by the tests that name it, and that fixture is not in\n" +
    "this repo. `engine/testing/fixtures.test.ts` prints the live count and what\n" +
    "each absent fixture would have proved — read that rather than a number here.",
);

/**
 * ⚠⚠ **HEALTH, NOT VERDICT** — the same split `probe-bbox.ts` documents.
 *
 * FAILS: a markup type that emitted NO annotation at all, or a reader that came
 * back with nothing. That is this audit having no subject — every row above it
 * is then a statement about an empty document, and the table still prints.
 *
 * DOES NOT FAIL: which `/Subtype` or `/IT` a type maps to, or a missing
 * `/Measure`. Those are product findings for a human to read and judge, and
 * this file exists to PRINT them. Failing on them would make the gate a
 * conformance test that nobody could clear, and it would be switched off.
 */
const unhealthy: string[] = [];
if (annots.length === 0) unhealthy.push("pdf.js read back ZERO annotations — the audit has no subject");
for (const t of missing) unhealthy.push(`${t}: no annotation emitted`);
if (unhealthy.length) {
  console.log(
    "\n⛔ NOT TRUSTWORTHY — this audit could not see what it reports on:\n  " +
      unhealthy.join("\n  "),
  );
  process.exit(1);
}
