/**
 * Generate `fixtures/multipage.pdf` — the committed MULTI-PAGE fixture.
 *
 * ⚠⚠ **Why this exists: `fixtures/sample.pdf` has two pages, and that made a
 * shipped defect unguardable.** Three probes were written for the un-rastered
 * sheet placeholder and all three passed with the placeholder mutated away —
 * page 1's bitmap is cached from single mode before the column exists, page 2's
 * lands before any gesture can reach it, so the sample cannot hold an
 * un-rastered VISIBLE sheet at any CPU throttle. The feature was fine; the
 * harness had nowhere to stand. Rule 30.
 *
 * ⚠ **Generated, not a real drawing set.** `fixtures.ts` explains at length why
 * the real sets live outside the repo — they are client work and they are
 * megabytes. This is a few tens of KB of vector content and may be committed.
 *
 * ⚠⚠ **Byte-deterministic on purpose.** Every date, id and producer string is
 * pinned, so re-running this writes an identical file. A generator whose output
 * changes every run turns "is the fixture current?" into a question nobody can
 * answer, and drops a spurious diff into whatever branch happens to run it.
 * `fixtures.test.ts` re-generates in memory and compares.
 *
 *   node tools/make-multipage-fixture.mjs
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/** Enough sheets that a fast scroll outruns rasterisation, at Letter size. */
export const PAGE_COUNT = 16;
const WIDTH = 612;
const HEIGHT = 792;

/**
 * The LARGE-FORMAT fixture, `fixtures/multipage-archd.pdf` — ARCH D, 4 sheets.
 *
 * ⚠⚠ **Why a second one: both committed fixtures were LETTER, and Letter is the
 * SMALLEST sheet in `SHEET_SIZES`.** So Page Setup's "a standard size that
 * FITS" path could not be driven at all — every standard sheet is larger than
 * Letter and every one of them is correctly refused, which means a probe on
 * those fixtures can only ever exercise the refusal. `probe-pagesetup.mjs`
 * documented the gap rather than pretending to cover it; this closes it.
 *
 * ⚠ ARCH D was chosen because it separates the two cases: **ARCH C, ARCH B,
 * ARCH A, ANSI D, A1, A3, A4, Letter, Legal and Tabloid all fit inside it, and
 * ARCH E, ANSI E and A0 do not.** A sheet that everything fitted inside would
 * make the refusal path unreachable — the same mistake in the other direction.
 *
 * ⚠ Four pages, not sixteen: depth is `multipage.pdf`'s job, and this one's
 * bytes are dominated by a sheet nine times Letter's area.
 */
export const ARCHD = { width: 1728, height: 2592, pageCount: 4 };

/**
 * A distinct, saturated hue per page.
 *
 * ⚠⚠ **This is the fixture's whole reason for being usable as an oracle.** A
 * probe has to be able to say WHICH sheet it is looking at, and on a set of
 * identical white pages it cannot. Hues are spaced around the wheel and kept
 * fully saturated so a downscaled blend still lands nearer its own hue than any
 * neighbour's — the trap that made the cursor-anchored-zoom pixel check
 * measure `sample.pdf`'s sub-pixel line weight instead of the app (rule 20).
 */
export function pageColor(i, total = PAGE_COUNT) {
  const h = (i * 360) / total;
  const c = 1;
  const x = 1 - Math.abs(((h / 60) % 2) - 1);
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r, g, b };
}

/**
 * Segments of hatching on the shared heavy layer.
 *
 * ⚠⚠ **DEPTH ALONE DID NOT REACH THE STATE, AND THIS IS WHY.** The first version
 * of this fixture was 16 clean pages and the placeholder probe STILL could not
 * fail on it: a 10 KB vector page rasterises in a few milliseconds, so every
 * sheet had a bitmap before the harness could look — measured, unchanged at both
 * a 20× and a 60× CPU throttle. What made the real 21-sheet drawing set show the
 * defect was not its page COUNT but its line work being expensive to render.
 * A fixture for this has to be slow, not just long.
 */
const HATCH_LINES = 4000;

/**
 * The heavy layer, built ONCE and stamped on every page as a Form XObject.
 *
 * ⚠ Drawing it per page would multiply its bytes by `PAGE_COUNT` and put a
 * multi-megabyte file in a repo whose `.gitignore` exists specifically to keep
 * fixtures out. Embedded once, it costs its bytes once and its RENDER cost on
 * every page, which is exactly the asymmetry this fixture needs.
 */
async function heavyLayer(doc, width, height) {
  const src = await PDFDocument.create();
  const page = src.addPage([width, height]);
  for (let i = 0; i < HATCH_LINES; i++) {
    // A deterministic pseudo-random walk — no Math.random, so the bytes are
    // reproducible (see the determinism note above).
    const t = (i * 2654435761) % 2147483647;
    const x = 30 + ((t >> 7) % (width - 60));
    const y = 30 + ((t >> 3) % (height - 60));
    const len = 6 + (t % 14);
    page.drawLine({
      start: { x, y },
      end: { x: x + len, y: y + ((t >> 11) % 9) - 4 },
      thickness: 0.4,
      color: rgb(0.45, 0.45, 0.45),
    });
  }
  const [embedded] = await doc.embedPdf(await src.save({ useObjectStreams: false }));
  return embedded;
}

/**
 * ⚠ Defaults are the ORIGINAL Letter/16 fixture, exactly. `multipageFixture.test.ts`
 * compares `buildMultipage()`'s bytes against the committed file, so the
 * parameters added for the large-format sheet must not move the default output
 * by a single byte — verified by re-running the generator and diffing.
 */
export async function buildMultipage(opts = {}) {
  const { width = WIDTH, height = HEIGHT, pageCount = PAGE_COUNT } = opts;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const heavy = await heavyLayer(doc, width, height);

  // ⚠ Pinned metadata — see the determinism note above.
  const EPOCH = new Date(0);
  doc.setTitle("Amalgative multi-page test fixture");
  doc.setAuthor("tools/make-multipage-fixture.mjs");
  doc.setSubject("Generated. Distinct per-page ink so a probe can tell sheets apart.");
  doc.setProducer("amalgative-editor fixture generator");
  doc.setCreator("amalgative-editor fixture generator");
  doc.setCreationDate(EPOCH);
  doc.setModificationDate(EPOCH);

  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([width, height]);
    const { r, g, b } = pageColor(i, pageCount);
    const ink = rgb(r, g, b);

    // The expensive layer first, so the identity marks below stay readable on
    // top of it — a probe reading hue must not be reading hatching.
    page.drawPage(heavy, { x: 0, y: 0, width, height });

    // A large solid band: the pixel oracle. Big enough that a probe reading a
    // downscaled column still gets thousands of pixels of this hue.
    page.drawRectangle({ x: 60, y: height - 300, width: width - 120, height: 200, color: ink });

    // The sheet number, large, for a probe that reads text rather than pixels.
    page.drawText(`SHEET ${i + 1}`, {
      x: 60, y: height - 380, size: 48, font, color: ink,
    });
    page.drawText(`Page ${i + 1} of ${pageCount}`, {
      x: 60, y: height - 430, size: 18, font, color: rgb(0.15, 0.15, 0.15),
    });

    // A border, so a probe can see the sheet's edge distinctly from the
    // placeholder hairline the app draws for a sheet that has not rendered.
    page.drawRectangle({
      x: 24, y: 24, width: width - 48, height: height - 48,
      borderColor: rgb(0.4, 0.4, 0.4), borderWidth: 1,
    });
  }

  return doc.save({ useObjectStreams: false });
}

// Written only when run directly, so `fixtures.test.ts` can import and compare.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, opts, count] of [
    ["multipage.pdf", {}, PAGE_COUNT],
    ["multipage-archd.pdf", ARCHD, ARCHD.pageCount],
  ]) {
    const bytes = await buildMultipage(opts);
    const out = fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
    writeFileSync(out, bytes);
    console.log(`wrote ${out} — ${count} pages, ${(bytes.length / 1024).toFixed(1)} KB`);
  }
}
