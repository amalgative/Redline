/**
 * Build `fixtures/rotated-sheet.pdf` — §43.1's rotated-page case, as a DRIVABLE document.
 *
 * ⚠ Why a fixture: §43.1.5 asks for a rotated PAGE among its projection proofs, and
 * NOTHING in `fixtures/` carries a `/Rotate` except FHES — which is 59 MB, 86 pages and
 * **gitignored**, so a probe that depended on it would SKIP wherever it is absent. A
 * dark gate is what `CLAUDE.md` says never to leave, so this is small and committed.
 *
 * ⚠⚠ **`/Rotate 270` is the whole point.** A 612×792 page turned 270° is 792×612 as
 * displayed — `drive.mjs`'s `PAGE_2` — so canonical coordinates and PDF coordinates part
 * company here, and §43.1 stores a page origin from a CANONICAL point. On an unrotated
 * sheet the two spaces are identical, which is exactly why the mistake this fixture
 * exists to catch could sit in a comment for a month without anybody noticing.
 *
 * The content is deliberately plain: a border and two labels, enough for the canvas to
 * have something to draw and snap against, and nothing that would give a coordinate
 * check a second way to pass.
 *
 *   node tools/make-rotated-fixture.mjs
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName, PDFNumber, StandardFonts, degrees, rgb } from "pdf-lib";

const root = fileURLToPath(new URL("..", import.meta.url));

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
const page = doc.addPage([612, 792]);

/* A border inset 36 pt, in PAGE (unrotated) coordinates. */
page.drawRectangle({ x: 36, y: 36, width: 540, height: 720, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 1 });
page.drawText("ROTATED SHEET — /Rotate 270", { x: 56, y: 736, size: 14, font });
page.drawText("SHEET R-01", { x: 56, y: 56, size: 12, font });

/**
 * ⚠ 270, not 90: the two turn the page opposite ways, so a build that applied the
 * rotation with the wrong sign would still produce a landscape sheet and pass any check
 * that only looked at the page's SIZE.
 */
page.setRotation(degrees(270));
/* ⚠ Asserted rather than trusted — `setRotation` is the API, `/Rotate` is the file. */
const written = page.node.get(PDFName.of("Rotate"));
if (!(written instanceof PDFNumber) || written.asNumber() !== 270) {
  throw new Error(`expected /Rotate 270 in the page dictionary, got ${String(written)}`);
}

const out = `${root}fixtures/rotated-sheet.pdf`;
const bytes = await doc.save();
writeFileSync(out, bytes);
console.log(`wrote ${out} — ${bytes.length} bytes, /Rotate 270, canonical 792×612`);
