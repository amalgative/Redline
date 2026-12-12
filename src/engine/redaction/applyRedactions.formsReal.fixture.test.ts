import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { PDFDocument, PDFDict, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { applyRedactions } from "./applyRedactions.ts";
import { fixturePath } from "../testing/fixtures.ts";

/**
 * §179's form descent, on a **REAL PRODUCER'S DOCUMENT**.
 *
 * ⚠⚠⚠ **THIS TEST EXISTS BECAUSE A RECORDED CENSUS WAS WRONG.**
 * `docs/REDACTION_FIXTURES_WANTED.md` item 2 has asked since 2026-08-30 for "a
 * page with a form XObject containing text", stating that the fixtures hold
 * *"20 form XObjects and NONE of them shows text"*. That is false, and it was
 * false when it was written: `FHES_Bid_Set_Drawings.pdf` — in this repo since
 * 2026-07-27 — carries **five** form XObjects that show text, `/BBA2` on pages
 * 63 to 67, each drawing a date stamp:
 *
 *     q 1 0 0 1 0 0 cm … BT 0 0 0 rg /Helv 12 Tf 1 0 0 1 2856.354 1400.505 Tm
 *     (12-31-25) Tj ET Q
 *
 * So the descent — which shipped with only GENERATED fixtures behind it — has a
 * real document after all, and this is it.
 *
 * ⚠ The five are five DISTINCT objects (1677, 1708, 1724, 1745, 1760), not one
 * shared across pages, which is what makes the control below possible.
 */

const FIXTURE = fixturePath("FHES_Bid_Set_Drawings.pdf");
const present = existsSync(FIXTURE);

/** The decoded content of the `/BBA2` form on a 0-based page. */
function formTextOf(doc: PDFDocument, pageIndex: number): string {
  const ctx = doc.context;
  const R = (v: unknown) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const res = doc.getPage(pageIndex).node.Resources();
  const xo = res ? (R(res.get(PDFName.of("XObject"))) as PDFDict | undefined) : undefined;
  const form = xo instanceof PDFDict ? R(xo.get(PDFName.of("BBA2"))) : undefined;
  if (!(form instanceof PDFRawStream)) return "<no /BBA2>";
  return new TextDecoder().decode(decodePDFRawStream(form).decode());
}

/**
 * ⚠⚠ `/BBA2`'s own `/Matrix` is `[1 0 0 1 -2852.354 -1393.82]` and the `cm` that
 * draws it is the exact inverse, so form space and page space coincide here —
 * the date sits at page (2856.4, 1400.5) on a 3024×2160 sheet. Measured, not
 * assumed: a mark placed from the CTM alone would have landed at (5708, 2794),
 * off the sheet entirely.
 */
const MARK = { page: 62, x: 2850, y: 1392, width: 90, height: 28 };

/**
 * ⚠⚠⚠ **THE FIRST REAL FORM XObject THIS BUILD HAS EVER REDACTED — and getting
 * here took a second defect out, not just the first.** The descent ran the
 * moment it was pointed at FHES, and came straight back:
 *
 *     inside form /BBA2: font /Helv: encoding (absent or a /Differences
 *     dictionary) is not read by this build — only /WinAnsiEncoding
 *
 * ⚠⚠ That message was TRUE and USELESS in the same breath: it lumped three
 * different `/Encoding` shapes (§9.6.6 — absent, a NAME, a DICTIONARY) into one
 * refusal. `/Helv` here carries a `/Differences` array, and its entries include
 * `39 /quotesingle 96 /grave` — the array is *rebuilding WinAnsi on top of the
 * built-in encoding*. The document was stating exactly what every code meant and
 * we were declining to read it. `fontMetrics.ts` now does.
 *
 * ⚠ The generated fixtures could never have shown this. Every one of them was
 * written by us, and we wrote `/WinAnsiEncoding` because that is what we
 * support — the fixture agreed with the code by construction.
 */
test("⚠⚠⚠ a REAL form XObject's text is removed, and the identical form on the NEXT page is untouched",
  { skip: present ? false : `${FIXTURE} is not present` }, async () => {
  const bytes = new Uint8Array(readFileSync(FIXTURE));

  const before = await PDFDocument.load(bytes, { ignoreEncryption: true, throwOnInvalidObject: false });
  assert.match(formTextOf(before, 62), /12-31-25/, "the fixture has changed — page 63's /BBA2 has no date");
  assert.match(formTextOf(before, 63), /12-31-25/, "the fixture has changed — page 64's /BBA2 has no date");

  const r = await applyRedactions(bytes, [MARK]);
  const reasons = r.pages.flatMap((p) => p.refusals.map((x) => x.reason)).join(" ");
  assert.equal(r.pagesRefused, 0, `refused: ${reasons}`);
  assert.equal(r.pagesApplied, 1);

  const after = await PDFDocument.load(r.bytes!, { ignoreEncryption: true, throwOnInvalidObject: false });

  /* ⚠ The date must be gone from the FORM's own stream, not merely covered by
     the black bar Apply paints on the page. Reading the form directly is the
     only way to tell those two apart. */
  assert.doesNotMatch(formTextOf(after, 62), /12-31-25/, "the date survives inside the form — the descent did not remove it");

  /* ⚠⚠ **THE CONTROL, and it is the whole test.** Page 64 carries a form that is
     byte-identical in content and draws the same date at the same coordinates.
     If it lost its date too, the "removal" would be something indiscriminate —
     a global string scrub, a shared object mutated once — rather than a mark
     intersecting a glyph. It is a different object (1708, not 1677), and it must
     come through whole. */
  assert.match(formTextOf(after, 63), /12-31-25/, "the NEXT page's identical form lost its date too — the removal is not localised to the marked page");
});

/**
 * ⚠⚠ **AND THE MARK HAS TO BE WHAT DID IT.** Everything above would read the
 * same if the descent deleted the form's text whenever it descended at all. So:
 * same page, same form, a mark nowhere near the date — the date stays.
 */
test("⚠⚠ a mark elsewhere on the same page leaves the form's text alone",
  { skip: present ? false : `${FIXTURE} is not present` }, async () => {
  const bytes = new Uint8Array(readFileSync(FIXTURE));
  const r = await applyRedactions(bytes, [{ page: 62, x: 10, y: 10, width: 40, height: 40 }]);
  const reasons = r.pages.flatMap((p) => p.refusals.map((x) => x.reason)).join(" ");
  assert.equal(r.pagesRefused, 0, `refused: ${reasons}`);
  const after = await PDFDocument.load(r.bytes!, { ignoreEncryption: true, throwOnInvalidObject: false });
  assert.match(formTextOf(after, 62), /12-31-25/, "a mark that reaches no glyph removed the date anyway");
});
