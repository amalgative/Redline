import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFRawStream, PDFString } from "pdf-lib";
import { applyRedactions } from "./applyRedactions.ts";

/**
 * §179 — **HAZARD 1, FIFTH FORM: `/Thumb` IS THE REDACTED PAGE AS A PICTURE.**
 *
 * A page's `/Thumb` (ISO 32000-1 §12.3.4) is a raster of the WHOLE page, hanging
 * off the page dictionary. It is not inside the content stream the redaction
 * rewrites and it is not under any annotation, so **every word a mark removes
 * stays in the file as pixels** — recoverable by anything that can open a PDF.
 *
 * ▶ **Measured 2026-09-11, before the fix, with a working control:**
 * `pagesRefused: 0`, `annotsRemoved: 1`, a `/FreeText` annotation's words in the
 * SAME file and the SAME run correctly gone — and the thumbnail stream still in
 * the saved bytes.
 *
 * ## ⚠⚠⚠ THE FIRST ATTEMPT AT THAT MEASUREMENT WAS VACUOUS
 *
 * It used the page TEXT as its discriminator. pdf-lib **deflates content
 * streams**, so the payload was never a searchable byte string — *"gone after"*
 * was false before the run as well, and the two readings were indistinguishable.
 * **A raw stream carrying a literal marker is the only discriminator that means
 * anything here**, and every test below asserts its own marker is present in the
 * BEFORE bytes before it asserts anything about the after.
 *
 * ## the owner's ruling, 2026-09-11: STRIP, and REPORT
 *
 * Asked before any code was written, against rule 1's "a page refuses alone".
 * A thumbnail is a **regenerable cache** and the mark asked about the content it
 * depicts, so rule 3 holds; refusing would make a page unredactable over a
 * preview. It is reported because the recipient's viewer will stop showing a
 * sidebar preview and nothing else would say why.
 *
 * ⚠ Prevalence was measured before the priority was assumed:
 * **0 of 190 pages** on the authoring Mac, including 0 of `FHES`'s 86 and 0 of
 * the charles drive set's 21 — `tools/fixture-scan/page-payloads.mjs`. Rare, and
 * ⚠⚠ **no Acrobat or Bluebeam file was in that sample**, which is where one is
 * most likely to come from. The fix is right either way; the PRIORITY is what
 * the figure speaks to.
 */

const THUMB = "THUMB-RASTER-beef01-DO-NOT-LEAK";
const OTHER = "THUMB-PAGE-TWO-beef02-MUST-SURVIVE";
const SHARED = "THUMB-SHARED-beef03-MUST-SURVIVE";
const TEXT = "TEXT-PAYLOAD-deadbeef-DO-NOT-LEAK";

/**
 * Two pages, each with its own `/Thumb`, and an annotation on page 0 whose words
 * are the working control. `share` additionally names page 0's thumbnail from
 * the CATALOGUE, which is the reachability the sweep must respect.
 */
async function fixture(opts: { share?: boolean } = {}) {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  /* ⚠ A RAW stream, so the marker survives as literal bytes. A stream pdf-lib
     compresses cannot discriminate anything — see the header. */
  const thumbOf = (marker: string) =>
    ctx.register(
      PDFRawStream.of(
        ctx.obj({
          Type: PDFName.of("XObject"), Subtype: PDFName.of("Image"),
          Width: 40, Height: 40, ColorSpace: PDFName.of("DeviceGray"), BitsPerComponent: 8,
        }) as never,
        new TextEncoder().encode(marker),
      ),
    );

  const first = doc.addPage([300, 300]);
  const second = doc.addPage([300, 300]);
  const mine = thumbOf(opts.share ? SHARED : THUMB);
  first.node.set(PDFName.of("Thumb"), mine);
  second.node.set(PDFName.of("Thumb"), thumbOf(OTHER));
  if (opts.share) doc.catalog.set(PDFName.of("AmedShared"), mine);

  const note = ctx.register(
    ctx.obj({
      Type: PDFName.of("Annot"), Subtype: PDFName.of("FreeText"),
      Rect: ctx.obj([40, 200, 260, 260]),
      Contents: PDFString.of(TEXT),
      DA: PDFString.of("/Helv 12 Tf 0 g"),
    }),
  );
  first.node.set(PDFName.of("Annots"), ctx.obj([note]));
  return await doc.save({ useObjectStreams: false });
}

/** The whole of page 0 — page 1 is never marked, which is the rule-3 control. */
const PAGE_ZERO = [{ page: 0, x: 0, y: 0, width: 300, height: 300 }];

test("⚠⚠⚠ a redacted page does not leave its /Thumb in the file", async () => {
  const before = Buffer.from(await fixture());
  /* ⚠ Vacuity first. Both operands must be in the BEFORE bytes or nothing
     below distinguishes a purge from a payload that was never there. */
  assert.ok(before.includes(THUMB), "the fixture never contained the thumbnail");
  assert.ok(before.includes(TEXT), "the fixture never contained the control payload");

  const out = await applyRedactions(before, PAGE_ZERO);
  const after = Buffer.from(out.bytes);

  assert.equal(out.pagesRefused, 0, "the page refused, so nothing below is about redaction");

  /* ⚠⚠ THE WORKING CONTROL. Before the fix this was already false while the
     thumbnail was still present — which is what proved the instrument could see
     a purge succeed, and therefore that the thumbnail result meant something. */
  assert.ok(!after.includes(TEXT), "a FreeText annotation's words survived — the whole pass is broken");

  assert.ok(!after.includes(THUMB), "⚠⚠⚠ the page thumbnail survived a redaction that reported success");
});

/**
 * ⚠ Rule 1 requires the strip to be REPORTED: the recipient's viewer will show
 * no sidebar preview for that page, and a silent change to somebody's file is
 * the invisible limitation this feature exists to avoid.
 */
test("⚠ …and says so — thumbsStripped counts it, per page", async () => {
  const out = await applyRedactions(await fixture(), PAGE_ZERO);
  assert.equal(out.thumbsStripped, 1, "the strip was not reported");
  assert.equal(out.pages.find((p) => p.page === 0)?.thumbStripped, true, "page 0 does not carry the flag");
});

/**
 * ⚠⚠⚠ **RULE 3's CONTROL: A PAGE NOBODY MARKED IS UNTOUCHED.** The strip is a
 * per-page write inside the loop over pages that APPLIED, not a document-wide
 * pass — and the difference is invisible unless a second page's thumbnail is
 * sitting there to survive it. A "fix" that walked every page would pass the
 * test above and quietly delete previews across a 90-sheet set.
 */
test("⚠⚠⚠ an UNMARKED page keeps its thumbnail", async () => {
  const before = Buffer.from(await fixture());
  assert.ok(before.includes(OTHER), "the fixture never contained page 1's thumbnail");
  const out = await applyRedactions(before, PAGE_ZERO);
  assert.ok(
    Buffer.from(out.bytes).includes(OTHER),
    "⚠⚠⚠ an unmarked page's thumbnail was deleted — the strip stopped being per-page",
  );
});

/**
 * ⚠⚠⚠ **THE CONTROL THAT SAYS THE SAFETY IS REAL RATHER THAN ASSUMED.** The
 * reference is dropped and the object is only NOMINATED; `sweepOrphans` deletes
 * it if and only if the finished document cannot reach it. A thumbnail two pages
 * share — or one anything else still names — must survive, and without this
 * assertion "nominate its closure" is a claim nobody measured.
 */
test("⚠⚠⚠ sharing: a thumbnail stream the catalogue ALSO names survives", async () => {
  const before = Buffer.from(await fixture({ share: true }));
  assert.ok(before.includes(SHARED), "the fixture never contained the shared thumbnail");
  const out = await applyRedactions(before, PAGE_ZERO);
  const after = Buffer.from(out.bytes);

  assert.ok(!after.includes(TEXT), "the control payload survived, so this fixture says nothing about sharing");
  assert.ok(
    after.includes(SHARED),
    "⚠⚠⚠ a SHARED thumbnail was deleted — the nomination stopped respecting reachability",
  );
});
