import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import { applyRedactions } from "./applyRedactions.ts";
import { canonicalToUser, normalizeQuarter } from "../export/pageTransform.ts";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { fixturePath } from "../testing/fixtures.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * §179 on a REAL ROTATED PAGE — the control this feature shipped without.
 *
 * ⚠⚠ **AND ITS EXISTENCE IS A CORRECTION.** `applyRedactions.ts` and the handoff
 * both recorded *"`/Rotate` 90 or 180 on **0** pages"*, so the 90° case was
 * written up as unexercisable and left to constructed tests. **That was read off
 * a TRUNCATED sample list rather than the totals.** Measured properly:
 *
 * | file | pages | rotations |
 * |---|---|---|
 * | `2016.01.14 charles drive architectural set.pdf` | 21 | **270 × 21** |
 * | `FHES_Bid_Set_Drawings.pdf` | 86 | **270 × 12, 90 × 7** |
 *
 * ⚠ The charles drive set cannot carry this test for a different reason, and it
 * is worth writing down: **0 of its 21 pages have any extractable text** — it is
 * a fully scanned set. FHES's rotated pages all do (19 of 19).
 *
 * ⚠⚠ **THE ORACLE HAD TO BE POSITIONAL, AND THE FIRST ONE WAS NOT.** Matching on
 * the string alone reported page 80 as a FAILURE — *"the marked text is still
 * extractable"* — because `VESTIBULE` appears **three times** on that floor plan.
 * The redaction was exactly right: the instance under the mark went and the other
 * two stayed. **A string oracle over a drawing cannot tell instances apart**, and
 * it reports a working feature as broken (rule 9's shape).
 */

const FIXTURE = fixturePath("FHES_Bid_Set_Drawings.pdf");
const present = existsSync(FIXTURE);

/** A page carrying a quarter turn, real text, and a font the walker can read. */
const CASES = [
  { page: 10, rotation: 270 },
  { page: 76, rotation: 90 },
  /*
   * ⚠⚠ **PAGE 9 USED TO BE THIS FILE'S REFUSAL CASE.** It is rotated 270 AND
   * carries a two-byte `/Identity-H` font, so until this build read composite
   * fonts it refused by name — and the test below asserted exactly that.
   * §9.7 made it readable, so it is a POSITIVE case now, and a stronger one than
   * either of the others: it is the only page here where a quarter turn and a
   * two-byte code stride have to be right at the same time.
   */
  { page: 9, rotation: 270 },
] as const;

async function run(pageIndex: number, expectedRotation: number) {
  const src = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(src, { updateMetadata: false, throwOnInvalidObject: false });
  const page = doc.getPage(pageIndex);
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  assert.equal(rotation, expectedRotation, `page ${pageIndex} is no longer rotated ${expectedRotation} — the fixture has changed`);

  const before = await pdfjsLib.getDocument({ data: Uint8Array.from(src) }).promise;
  const items = ((await (await before.getPage(pageIndex + 1)).getTextContent()).items as {
    str: string; transform: number[]; width: number; height: number;
  }[]).filter((i) => (i.str ?? "").trim().length > 5);
  assert.ok(items.length > 20, `page ${pageIndex} should carry plenty of text, found ${items.length}`);

  const target = items[0]!;
  /*
   * ⚠ The mark is derived by inverting the page's OWN canonical→user matrix, so
   * the test does not reimplement the mapping it is checking — it asks for a
   * canonical rect that lands on a point pdf.js independently reported.
   */
  const cb = page.getCropBox();
  const m = canonicalToUser({ x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height }, normalizeQuarter(rotation));
  const det = m[0] * m[3] - m[1] * m[2];
  const dx = target.transform[4]! - m[4];
  const dy = target.transform[5]! - m[5];
  const cx = (dx * m[3] - dy * m[2]) / det;
  const cy = (-dx * m[1] + dy * m[0]) / det;

  const pad = 4;
  const result = await applyRedactions(src, [{
    page: pageIndex,
    x: Math.min(cx, cx + target.width) - pad,
    y: cy - pad,
    width: Math.abs(target.width) + pad * 2,
    height: target.height + pad * 2,
  }]);

  return { result, target, items, pageIndex };
}

for (const { page, rotation } of CASES) {
  test(`⚠⚠ a REAL page rotated ${rotation}° redacts the right words — page ${page} of the bid set`, { skip: present ? false : `${FIXTURE} is not present` }, async () => {
    const { result, target, items, pageIndex } = await run(page, rotation);

    assert.equal(result.pagesApplied, 1, `refused: ${JSON.stringify(result.pages[0]?.refusals)}`);
    assert.ok((result.pages[0]?.counts?.glyphsRemoved ?? 0) > 0, "glyphs must actually have been removed");

    const after = await pdfjsLib.getDocument({ data: Uint8Array.from(result.bytes) }).promise;
    const now = ((await (await after.getPage(pageIndex + 1)).getTextContent()).items as {
      str: string; transform: number[];
    }[]);

    /*
     * ⚠⚠ POSITIONAL, not by string. `VESTIBULE` appears three times on page 80
     * and a string oracle called a correct redaction a failure. What must be
     * gone is the instance AT THE MARK.
     */
    const near = now.filter(
      (i) => i.str === target.str
        && Math.abs(i.transform[4]! - target.transform[4]!) < 2
        && Math.abs(i.transform[5]! - target.transform[5]!) < 2,
    );
    assert.equal(near.length, 0, `the instance under the mark is still extractable: ${JSON.stringify(target.str)}`);

    /*
     * ⚠ THE CONTROL. "The word is gone" is satisfied completely by destroying
     * the page — on a 150-item drawing that would be invisible without this.
     */
    const survivors = now.filter((i) => (i.str ?? "").trim().length > 5).length;
    assert.ok(
      survivors >= items.length - 3,
      `THE CONTROL FAILED — ${items.length} text items before, ${survivors} after; a redaction took the sheet with it`,
    );
  });
}

/**
 * ⚠⚠⚠ **THE REAL-PAGE REFUSAL CONTROL IS GONE, AND THAT IS RECORDED RATHER THAN
 * QUIETLY DELETED.**
 *
 * A test here used to assert that page 9 REFUSES because of its Type0 font, and
 * its comment said *"this is the only place a REAL page exercises"* the owner's
 * per-page refusal ruling. §9.7 made that page readable, so the assertion had to
 * go — and with it the last real-document exercise of the refusal path.
 *
 * **Measured after the composite-font work, across every fixture in this repo:**
 *
 * | | pages | refuse |
 * |---|---|---|
 * | all 15 PDFs | **186** | **0** |
 *
 * ⚠⚠ **A feature improving until a guard's subject disappears looks exactly like
 * the guard being deleted for convenience.** It is neither, but the coverage is
 * genuinely lost: the refusal is now proved only by GENERATED pages
 * (`applyRedactions.cidFonts.fixture.test.ts`'s odd-byte page, `redactPage.test.ts`'s
 * refusal cases). ⚠ If a fixture arrives that this build cannot read — a
 * `/Identity-V` sheet, a Type3 font, a four-byte CMap — put a real-page refusal
 * back here.
 *
 * ⚠ This test is kept as the ASSERTION OF THAT FACT, so the corpus cannot
 * silently regain a refusing page without somebody noticing.
 */
test("⚠⚠ every page of the bid set is redactable — the real-page refusal control is gone", { skip: present ? false : `${FIXTURE} is not present` }, async () => {
  const src = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(src, { updateMetadata: false, throwOnInvalidObject: false });

  /* ⚠ Page 9 specifically: it refused before §9.7 and is the reason this test
     changed shape. Asserted by name so the history is checkable. */
  const nine = await applyRedactions(src, [{ page: 9, x: 100, y: 100, width: 200, height: 50 }]);
  assert.equal(nine.pagesRefused, 0, `page 9 refuses again: ${nine.pages.flatMap((p) => p.refusals.map((x) => x.reason)).join(" | ")}`);

  /* And the whole set, so a page that starts refusing is noticed. ⚠ A tenth of
     each sheet, at the centre — enough to meet content without the cost of
     redacting all 86 sheets in full. */
  const refusing: { page: number; reason: string }[] = [];
  for (let p = 0; p < doc.getPageCount(); p++) {
    const box = doc.getPage(p).getMediaBox();
    const r = await applyRedactions(src, [
      { page: p, x: box.width * 0.45, y: box.height * 0.45, width: box.width * 0.1, height: box.height * 0.1 },
    ]);
    if (!r.pagesApplied) refusing.push({ page: p, reason: r.pages[0]?.refusals[0]?.reason ?? "(none)" });
  }
  assert.deepEqual(
    refusing,
    [],
    "a page of the bid set has started refusing — if that is correct, this test's premise has changed and " +
      "a real-page refusal control belongs here again",
  );
});
