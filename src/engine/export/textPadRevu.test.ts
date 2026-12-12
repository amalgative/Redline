import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFRawStream, decodePDFRawStream, PDFString, PDFHexString } from "pdf-lib";
import { TEXT_PAD } from "./textLayout.ts";
import { fixtureAbsent, BB_TEXTPAD } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_FIX = fixtureAbsent(BB_TEXTPAD);

/**
 * **Revu's text-box inset, measured — and it is NOT ours.**
 *
 * ⚠⚠ Revu insets its text **4 pt** from the box edge. `TEXT_PAD` is **2**. So a
 * text box that looks right here sits its glyphs twice as close to the border as
 * the same box in Revu, and a box sized to its content in one is not sized to it
 * in the other.
 *
 * ⚠⚠ **THE FIXTURE EXISTS BECAUSE THE FIRST READING COULD NOT SETTLE IT.**
 * `BB_test.pdf` has clean left-aligned samples at exactly one font size — 12 pt —
 * so "4" could have been `12 × 1/3` as easily as a constant. Adopting it on that
 * evidence would have been the amplitude mistake again: **comparing a constant
 * against a measurement**. Boxes were authored in Revu 20 at 8 pt and 24 pt to
 * find out, and the answer is that the inset does not move at all.
 *
 * ⚠ Separating the inset from CENTRING is the whole measurement, and `/Q` cannot
 * do it — three annotations in `BB_test.pdf` report left while plainly centred.
 * The discriminator is that a centred inset scales with the BOX width and a
 * left one does not: here the boxes are 264 pt and 220 pt wide holding four
 * characters, so centring would put the text ~123 pt and ~83 pt in. Both measure
 * 4.000.
 *
 * ✅ **ADOPTED 2026-08-20** on the owner's call. It re-lays out every text markup
 * in every saved file — the cloud pitch / standoff / peak trade, taken the same
 * way: deliberately, from a measurement.
 *
 * ⚠⚠ **AND MY OWN SECOND PROBE ALMOST TALKED ME OUT OF IT.** Re-measuring
 * without subtracting `/RD`, the left-aligned insets read 1.00, 4.00, 5.00,
 * 9.50, 19.50 and 121.12 — no constant at all. The spread was entirely callouts,
 * whose text box is inset from `/Rect` BY `/RD`, which the first probe had
 * correctly removed. **The re-check was the wrong measurement, not the first
 * one.** With `/RD` subtracted and the border removed, nine samples across font
 * sizes 8/12/24 and box widths 27–264 all read 4.00.
 */

interface Box { contents: string; fontSize: number; borderWidth: number; width: number; inset: number }

async function boxes(): Promise<Box[]> {
  const b = new Uint8Array(readFileSync(BB_TEXTPAD));
  const out: Box[] = [];
  const doc = await PDFDocument.load(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, {
    updateMetadata: false, throwOnInvalidObject: false,
  });
  {
    const txt = (v: unknown) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined);
    const num = (d: PDFDict, k: string) => {
      const v = d.lookup(PDFName.of(k));
      return v && typeof (v as { asNumber?: unknown }).asNumber === "function"
        ? (v as unknown as { asNumber(): number }).asNumber()
        : undefined;
    };
    for (const page of doc.getPages()) {
      const an = page.node.lookup(PDFName.of("Annots"));
      if (!(an instanceof PDFArray)) continue;
      for (let i = 0; i < an.size(); i++) {
        const a = an.lookup(i, PDFDict);
        if (!a || String(a.lookup(PDFName.of("Subtype"))) !== "/FreeText") continue;
        const r = a.lookup(PDFName.of("Rect"));
        if (!(r instanceof PDFArray)) continue;
        const R = [0, 1, 2, 3].map((k) => (r.lookup(k) as unknown as { asNumber(): number }).asNumber());
        const ap = a.lookup(PDFName.of("AP"));
        if (!(ap instanceof PDFDict)) continue;
        const st = ap.lookup(PDFName.of("N"));
        if (!(st instanceof PDFRawStream)) continue;
        const s = Buffer.from(decodePDFRawStream(st).decode()).toString("latin1");
        const tf = s.match(/\/\S+\s+([\d.]+)\s+Tf/);
        const tm = s.match(/([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+Tm/);
        const contents = (txt(a.lookup(PDFName.of("Contents"))) ?? "").trim();
        // ⚠ Only the boxes authored FOR this measurement. The base document is
        // `sample.pdf`, so anything else on the page is not ours to reason about.
        if (!/^[ABC]{4}$/.test(contents) || !tf || !tm) continue;
        const bs = a.lookup(PDFName.of("BS"));
        out.push({
          contents,
          fontSize: Number(tf[1]),
          borderWidth: bs instanceof PDFDict ? (num(bs, "W") ?? 1) : 1,
          width: R[2] - R[0],
          inset: Number(tm[5]) - R[0],
        });
      }
    }
  }
  return out;
}

test("⚠ the fixture really holds the authored boxes — else every number below is vacuous", { skip: NO_FIX }, async () => {
  const bs = await boxes();
  assert.ok(bs.length >= 2, `found ${bs.length} authored text boxes, expected at least 2`);
  const sizes = [...new Set(bs.map((x) => x.fontSize))].sort((a, b) => a - b);
  // ⚠ The POINT of the fixture. One font size cannot distinguish a constant
  // inset from one derived from the size, which is why BB_test.pdf could not
  // answer this and why these were authored.
  assert.ok(sizes.length >= 2, `all the boxes are ${sizes[0]} pt — the fixture cannot answer the question it exists for`);
  assert.ok(Math.max(...sizes) / Math.min(...sizes) >= 3, `sizes ${sizes.join(", ")} are too close to separate a constant from a ratio`);
});

test("⚠⚠ Revu's text inset is 4 pt, and it does NOT scale with the font size", { skip: NO_FIX }, async () => {
  const bs = await boxes();
  for (const x of bs) {
    assert.ok(
      Math.abs(x.inset - (4 + x.borderWidth)) < 0.01,
      `"${x.contents}" at ${x.fontSize} pt insets ${x.inset.toFixed(3)}, expected ${4 + x.borderWidth} (4 + border ${x.borderWidth})`,
    );
  }
  // The claim stated as the comparison it actually is: same number, different sizes.
  const insets = [...new Set(bs.map((x) => x.inset.toFixed(3)))];
  assert.equal(insets.length, 1, `the inset varies across font sizes: ${insets.join(", ")} — it is not a constant after all`);
});

test("⚠⚠ …and the boxes are LEFT-aligned, which is what makes that a padding at all", { skip: NO_FIX }, async () => {
  /**
   * ⚠ `/Q` cannot be trusted for this — three annotations in `BB_test.pdf`
   * report left while plainly centred. The discriminator is that a CENTRED inset
   * scales with the box WIDTH and a left one does not.
   */
  const bs = await boxes();
  for (const x of bs) {
    assert.ok(x.width > 100, `"${x.contents}" is only ${x.width.toFixed(1)} pt wide — too narrow to tell padding from centring`);
    // Four characters at this size cannot fill the box, so a centred caption
    // would sit far in. Anything near the edge is left-aligned.
    assert.ok(x.inset < x.width / 4, `"${x.contents}" insets ${x.inset.toFixed(1)} of ${x.width.toFixed(1)} pt — that is centred, not padded`);
  }
});

test("✅ CLOSED — ours IS Revu's, and this is measured rather than typed", { skip: NO_FIX }, async () => {
  /**
   * Adopted 2026-08-20 on the owner's call, as an appearance-parity change.
   * ⚠ It re-lays out every text markup in every saved file — the same trade as
   * the cloud pitch, the standoff and the peak, and taken the same way:
   * deliberately, from a measurement, rather than by accident.
   *
   * ⚠ Compared against the value read out of the FIXTURE, not against a literal
   * `4` typed above it. Pinning the literal is what made `textBake.test.ts` fail
   * for the right reason and the wrong one at once when this moved.
   */
  const bs = await boxes();
  const revu = bs[0].inset - bs[0].borderWidth;
  assert.equal(TEXT_PAD, revu, `TEXT_PAD is ${TEXT_PAD} and Revu's measured inset is ${revu}`);
  // ⚠ Non-vacuity: the fixture must actually carry a border-free sample, or
  // `inset - borderWidth` is comparing a number against itself.
  assert.ok(bs.some((x) => x.borderWidth === 0), "no unbordered sample — the subtraction is untested");
});
