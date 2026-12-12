/**
 * Build `fixtures/form-xobject-text.pdf` — §45.1's form-XObject case, as a DRIVABLE document.
 *
 * ⚠ Why a fixture rather than another unit test: `pageText.test.ts` proves both paths
 * inside a form on a synthetic document built in memory (`subsetForm`). What it cannot
 * prove is that a CLICK lands on text placed through a form's matrix AND the page's
 * CTM, that the dialog opens on it, and that the file the user then SAVES carries the
 * edit — §45.1.4 stated that gap.
 *
 * The page is built so that both paths are reachable and neither can pass by accident:
 *
 * - ⚠⚠ **The page's own resources hold NO font.** Every font is in the FORM's
 *   `/Resources`, so a build that adds an edit font to the page instead produces a
 *   `Tf` that names nothing, and the saved text cannot be read back. (That defect was
 *   caught by mutation in `pageText.test.ts`; here it would show as unreadable text.)
 * - **Two placements, not one:** the form's `/Matrix` moves it by (30, 40) and the
 *   page's `cm` by another (10, 5), so a click hits the text only if BOTH are applied.
 *   A build that honours one and not the other misses by 30-40 pt.
 * - `/F1` is Helvetica, not embedded — path 1 can change it to anything in WinAnsi.
 * - ⚠ `/F2` is a SUBSET of Liberation Sans seeded with no "2", so path 1 refuses
 *   "ROOM 102" naming the character, and path 2 must place it in another font. Its
 *   BaseFont reads `<tag>+LiberationSans`, whose family parses to "Liberation Sans" —
 *   so the font offered FIRST is the drawing's OWN family, §45.1.3's first rule, which
 *   no probe covers today (the existing one exercises the lookalike branch).
 *
 * Geometry, stated once here because the probe's click coordinates depend on it:
 *
 *   form text at (100, 600) → + /Matrix (30, 40) → + page cm (10, 5) → user (140, 645)
 *   form text at (100, 500) → …                        → user (140, 545)
 *
 * ⚠ The boxes `pageTextRuns` reports, MEASURED rather than derived — canonical space
 * here is y-UP, which an earlier draft of the probe had upside down:
 *   /F1 "SHEET A-01  8.5×11"  x 140-252  y 641-657
 *   /F2 "ROOM 101"            x 140-201  y 542-556
 * ⚠ /F2's BaseFont is `LiberationSans-<n>` (pdf-lib's subset naming, not a `TAG+` one),
 * and `parseFontName` splits the camel case, so the family reads "Liberation Sans".
 *
 *   node tools/make-formxobject-fixture.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";

const root = fileURLToPath(new URL("..", import.meta.url));
const LIB = new Uint8Array(readFileSync(`${root}node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf`));

const doc = await PDFDocument.create();
doc.registerFontkit(fontkit);
const subset = await doc.embedFont(LIB, { subset: true });
const page = doc.addPage([612, 792]);

/**
 * ⚠ This draw is what SEEDS the subset — pdf-lib collects the glyphs that were
 * encoded — and its content stream is replaced below, so nothing of it renders.
 * ⚠⚠ There is no "2" in this string, on purpose. Adding one silently removes the
 * refusal the probe's path-2 half depends on, and the probe would then pass path 1.
 */
page.drawText("ROOM 101 SHEET A-01 8.5x11", { font: subset, x: 1, y: 1, size: 1 });

const seeded = page.node.Resources().lookup(PDFName.of("Font"), PDFDict);
const subsetRef = [...seeded.asMap().values()][0];
const helvetica = doc.context.register(
  doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }),
);

// \327 is WinAnsi's × — written as an octal escape so this file stays ASCII.
const body =
  `BT /F1 12 Tf 100 600 Td [(SHEET A-01  8.5\\32711)] TJ ET\n` +
  `BT /F2 12 Tf 100 500 Td [${subset.encodeText("ROOM 101")}] TJ ET\n`;
const form = doc.context.register(
  doc.context.stream(body, {
    Type: "XObject",
    Subtype: "Form",
    BBox: [0, 0, 612, 792],
    Matrix: [1, 0, 0, 1, 30, 40],
    Resources: { Font: { F1: helvetica, F2: subsetRef } },
  }),
);

// ⚠ No /Font here: the page draws nothing itself, and a font added to this dictionary
// by mistake would be invisible to the form's own `Tf`.
page.node.set(PDFName.of("Resources"), doc.context.obj({ XObject: { Fm1: form } }));
page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream("q 1 0 0 1 10 5 cm /Fm1 Do Q")));

const out = `${root}fixtures/form-xobject-text.pdf`;
const bytes = await doc.save();
writeFileSync(out, bytes);
console.log(`wrote ${out} — ${bytes.length} bytes`);
