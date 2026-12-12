/**
 * Generate `fixtures/form-fields.pdf` — the committed FORM fixture.
 *
 * ⚠⚠ **WHY THIS EXISTS: THERE WAS NO FORM FIXTURE AT ALL, AND SIX SHIPPED
 * FEATURES DEPEND ON ONE.** `NEXT_SESSION.md` rule 79 records it: CSV/XML
 * export, FDF both ways, Reset, Migrate and Merge all shipped on 2026-08-21
 * tested against fields **the probe placed itself**. And §179's covered-`/Widget`
 * deletion — the owner's ruling of 2026-08-31, matching Revu — has never met a field
 * carrying a value, because all 12 widgets in the real fixtures are SIGNATURE
 * dictionaries.
 *
 * ⚠⚠⚠ **AND HERE IS EXACTLY WHAT IT DOES AND DOES NOT PROVE. READ THIS BEFORE
 * CITING IT.** This file is written by **pdf-lib, by us**. Every test that
 * reads it therefore proves **our reader agrees with our writer** —
 * self-consistency. **It is NOT evidence about what Acrobat or Revu produce**,
 * and a green suite over it must never be reported as form interop.
 * `fdf.ts` records the identical limit for FDF (rule 74), and
 * `docs/FORM_FIXTURE_WANTED.md`'s ask for a REAL form PDF **still stands** —
 * this narrows the gap from "untested against anything" to "untested against a
 * foreign producer", which is a different and smaller claim.
 *
 * ⚠ **Generated, not a real form.** A few KB, so it may be committed — the same
 * reasoning as `make-multipage-fixture.mjs`.
 *
 * ⚠⚠ **Byte-deterministic on purpose**, exactly as that generator is: every date
 * and producer string is pinned so re-running writes an identical file. A
 * generator whose output changes every run turns "is the fixture current?" into a
 * question nobody can answer. `formFixture.test.ts` re-generates in memory and
 * compares.
 *
 *   node tools/make-form-fixture.mjs
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts, rgb } from "pdf-lib";

const WIDTH = 612;
const HEIGHT = 792;

/**
 * What the fixture contains, as data, so a test can assert against the intent
 * rather than against magic numbers copied out of this file.
 *
 * ⚠ `y` is the PDF user-space bottom edge of the widget. The page is unrotated
 * with an origin CropBox, so canonical and user coincide here — deliberately, so
 * a form test is not also a transform test.
 */
export const FIELDS = [
  /* ⚠ A plain text field whose value lives ON THE WIDGET (a merged field dict).
     This is the common single-widget shape. */
  { name: "applicant", value: "ADA LOVELACE", x: 72, y: 660, w: 240, h: 24, kind: "merged" },
  /* ⚠ A text field whose value lives on a PARENT, with ONE kid. Deleting the
     widget alone leaves /V — the case §179's writer exists to handle. */
  { name: "reference", value: "REF-88891", x: 72, y: 600, w: 240, h: 24, kind: "parent" },
  /* ⚠⚠ A field with TWO kid widgets sharing ONE value, far apart on the sheet.
     Redacting one must NOT clear the value while the other still shows it —
     the shared-parent control. */
  { name: "shared", value: "SHARED-VALUE-7", x: 72, y: 540, w: 200, h: 24, kind: "shared", second: { x: 340, y: 200 } },
  /* The control: nothing should ever touch this one. */
  { name: "untouched", value: "KEEP-THIS-VALUE", x: 72, y: 120, w: 240, h: 24, kind: "merged" },
];

export async function buildFormFixture() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([WIDTH, HEIGHT]);
  const font = await doc.embedFont(StandardFonts.Helvetica);

  page.drawText("FORM FIXTURE — generated, not a real form", { x: 72, y: 730, size: 14, font, color: rgb(0, 0, 0) });
  page.drawText("PAGE TEXT THAT MUST SURVIVE", { x: 72, y: 300, size: 12, font, color: rgb(0, 0, 0) });

  const ctx = doc.context;
  const widgets = [];
  const fields = [];

  /** One widget annotation dictionary. */
  const widget = (x, y, w, h, extra) =>
    ctx.register(ctx.obj({
      Type: "Annot", Subtype: "Widget", F: PDFNumber.of(4),
      Rect: ctx.obj([PDFNumber.of(x), PDFNumber.of(y), PDFNumber.of(x + w), PDFNumber.of(y + h)]),
      DA: PDFString.of("/Helv 10 Tf 0 g"),
      ...extra,
    }));

  for (const f of FIELDS) {
    if (f.kind === "merged") {
      /* The field and the widget are ONE object — /V sits on the annotation. */
      const ref = widget(f.x, f.y, f.w, f.h, {
        FT: "Tx", T: PDFString.of(f.name), V: PDFString.of(f.value),
      });
      widgets.push(ref);
      fields.push(ref);
      continue;
    }
    /* A separate FIELD object owning the value, with widget kids. */
    const fieldRef = ctx.nextRef();
    const kids = [widget(f.x, f.y, f.w, f.h, { Parent: fieldRef })];
    if (f.second) kids.push(widget(f.second.x, f.second.y, f.w, f.h, { Parent: fieldRef }));
    ctx.assign(fieldRef, ctx.obj({
      FT: "Tx", T: PDFString.of(f.name), V: PDFString.of(f.value),
      Kids: ctx.obj(kids),
    }));
    widgets.push(...kids);
    fields.push(fieldRef);
  }

  page.node.set(PDFName.of("Annots"), ctx.obj(widgets));
  doc.catalog.set(PDFName.of("AcroForm"), ctx.obj({
    Fields: ctx.obj(fields),
    /* ⚠ No appearance streams are written, so a viewer must build them. That is
       the honest shape for a generated form and it is what `/NeedAppearances`
       is for. */
    NeedAppearances: true,
    DA: PDFString.of("/Helv 10 Tf 0 g"),
  }));

  /* ⚠⚠ Pinned, so the bytes are identical on every run. */
  const EPOCH = new Date(0);
  doc.setProducer("amalgative-redline form fixture generator");
  doc.setCreator("amalgative-redline");
  doc.setCreationDate(EPOCH);
  doc.setModificationDate(EPOCH);

  return doc.save({ useObjectStreams: false });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = fileURLToPath(new URL("../fixtures/form-fields.pdf", import.meta.url));
  const bytes = await buildFormFixture();
  writeFileSync(out, bytes);
  console.log(`wrote ${out} — ${bytes.length} bytes, ${FIELDS.length} fields`);
}
