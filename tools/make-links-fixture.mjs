#!/usr/bin/env node
/**
 * Generate `fixtures/links.pdf` — a sheet whose body text carries **real `/Link`
 * annotations with `/Border [0 0 0]`**.
 *
 * ## ⚠⚠ WHY A GENERATED ONE, AND NOT THE FILE THAT WAS REPORTED
 *
 * The owner's report came with a university transcript — his name and student number
 * on every page. **A personal document does not belong in a repository**, even
 * a gitignored corner of one, and a fixture that cannot be committed is a
 * fixture the next session does not have. This reproduces the two properties
 * the report actually turned on, and nothing else about him:
 *
 *   · `/Subtype /Link` annotations over ordinary body text, and
 *   · `/Border [0 0 0]` on every one — a PDF saying **draw no border**, which
 *     the app was overruling with a dashed box and a wash.
 *
 * ⚠ Deterministic: `creationDate`/`modificationDate` are pinned, so re-running
 * this never produces a diff. Same rule as `make-multipage-fixture.mjs`.
 *
 *     node --import tsx tools/make-links-fixture.mjs
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFString, StandardFonts, rgb } from "pdf-lib";

/** ⚠ The link text and its URL, so a probe can assert on both. */
export const LINKS = [
  { text: "See the residency requirements for details.", url: "https://example.invalid/residency" },
  { text: "Contact the registrar about transfer credit.", url: "https://example.invalid/registrar" },
];

export async function buildLinksFixture() {
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);

  page.drawText("Amalgative Redline — link fixture", { x: 54, y: 720, size: 16, font });
  page.drawText("Ordinary body text, so an outline round every link is visible as noise.", {
    x: 54,
    y: 694,
    size: 10,
    font,
  });

  const annots = [];
  LINKS.forEach((l, i) => {
    const y = 640 - i * 40;
    const size = 11;
    const w = font.widthOfTextAtSize(l.text, size);
    // Link text is drawn BLUE and underlined, exactly as a real document does —
    // the whole point is that it already looks like a link without our box.
    page.drawText(l.text, { x: 54, y, size, font, color: rgb(0.05, 0.3, 0.85) });
    page.drawLine({
      start: { x: 54, y: y - 2 },
      end: { x: 54 + w, y: y - 2 },
      thickness: 0.6,
      color: rgb(0.05, 0.3, 0.85),
    });

    const rect = doc.context.obj([54, y - 4, 54 + w, y + size]);
    const annot = doc.context.obj({});
    annot.set(PDFName.of("Type"), PDFName.of("Annot"));
    annot.set(PDFName.of("Subtype"), PDFName.of("Link"));
    annot.set(PDFName.of("Rect"), rect);
    // ⚠⚠ THE PROPERTY THIS FIXTURE EXISTS FOR: zero border width.
    annot.set(PDFName.of("Border"), doc.context.obj([0, 0, 0]));
    annot.set(PDFName.of("F"), PDFNumber.of(4));
    const action = doc.context.obj({});
    action.set(PDFName.of("S"), PDFName.of("URI"));
    action.set(PDFName.of("URI"), PDFString.of(l.url));
    annot.set(PDFName.of("A"), action);
    annots.push(doc.context.register(annot));
  });
  page.node.set(PDFName.of("Annots"), doc.context.obj(annots));
  return await doc.save();
}

/**
 * ⚠ `pathToFileURL`, not a template literal. **This checkout's path contains a
 * space**, which percent-encodes in a URL — so `file://${process.argv[1]}` never
 * equals `import.meta.url`, the main-module check was always false, and the
 * generator silently did nothing. It cost a confusing ENOENT from the NEXT
 * command rather than an error naming itself.
 * ⚠ The folder name is deliberately not written out here: `selfRepoName.test.ts`
 * refuses any path resolved through this repo's own name, and it caught the
 * first version of this very comment.
 */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = fileURLToPath(new URL("../fixtures/links.pdf", import.meta.url));
  const bytes = await buildLinksFixture();
  writeFileSync(out, bytes);
  console.log(`wrote ${out} (${bytes.length} bytes, ${LINKS.length} links, all /Border [0 0 0])`);
}
