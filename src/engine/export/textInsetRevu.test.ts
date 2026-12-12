import { test } from "node:test";
import { REVU_BASELINE_DROP_EM } from "./textLayout.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **`spec_interop.md` §6 / §9 step 7 — L3 #5: text box inset.** §6: *"Compare
 * `/Rect`, `/RD` and the first glyph position in the AP … Decides whether text
 * sits where the user put it."*
 *
 * ⚠⚠ **§6's FRAMING IS THE TRAP HERE, VERTICALLY. There is no vertical
 * "inset".** Revu's `/DS` says **`text-valign:middle`**, so the first baseline is
 * not a fixed distance from the box top — it depends on the box height and the
 * line count. A first attempt measured "top inset" per font size and got 18.35,
 * 14.11, 10.67, 9.51: not a constant, not a constant ratio, and not meaningful.
 *
 * ⚠⚠ **THIS PARAGRAPH USED TO SAY THE HORIZONTAL INSET WAS "WORSE THAN
 * USELESS", AND THAT WAS TRUE ONLY OF THE SAMPLES IT LOOKED AT.** Most of
 * `BB_test.pdf`'s FreeTexts are `text-align:center`, and for those the first
 * glyph's x really is a function of the string's width. But the file also holds
 * **nine LEFT-aligned boxes**, and they inset a flat `4.00 + borderWidth` —
 * across font sizes 8/12/24 and box widths 27 to 264, with and without `/RD`.
 * That is a real convention, it is measured in `textPadRevu.test.ts`, and
 * `TEXT_PAD` was moved from 2 to 4 to match it on 2026-08-20.
 *
 * ⚠ Corrected rather than deleted, because the shape of the mistake is the
 * useful part: **a claim about "Revu's text" drawn from a sample of Revu's
 * CENTRED text.** Filtering on `/DS text-align` is what separates them; `/Q`
 * does not — several annotations here report `/Q` absent (left) while plainly
 * centred.
 *
 * ⚠ **THE GOOD NEWS: our model is Revu's model.** Solving both for the first
 * baseline gives the same expression, and they differ in ONE constant:
 *
 * ```
 *   ours:  baseline = boxBottom + h/2 + n·lineHeight/2 − 1.0000 × fontSize
 *   Revu:  baseline = boxBottom + h/2 + n·lineHeight/2 − 0.9280 × fontSize
 * ```
 *
 * Ours comes from `exportPdf.ts`: `blockTop = (height − lines·lh) / 2` and
 * `ty = y + height − blockTop − i·lh − fontSize` — the trailing `− fontSize` is
 * a flat **1 em**. Revu's 0.9280 is essentially Helvetica's own **ascent +
 * descent** (0.718 + 0.207 = 0.925), i.e. it drops the baseline by the font's
 * real height where we drop it by a round em.
 *
 * **Net: our text sits `0.072 × fontSize` LOWER than Revu's** — 0.86 pt at 12 pt,
 * 1.30 pt at 18 pt. Systematic, sub-point, and the closest match of any L3
 * convention measured so far (cloud 10%, arrowhead 2.6×).
 */

const FIXTURE = BB_TEST;
const txt = (v: unknown) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined);

interface Sample { size: number; lineHeight: number; valign: string; h: number; bottom: number; baseline: number; lines: number }

async function revuTextBoxes(): Promise<Sample[]> {
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const nums = (d: PDFDict, k: string): number[] | undefined => {
    const v: unknown = d.lookup(PDFName.of(k));
    return v instanceof PDFArray
      ? Array.from({ length: v.size() }, (_, i) => (v.lookup(i) as PDFNumber)?.asNumber?.())
      : undefined;
  };
  const out: Sample[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a: PDFDict | undefined = annots.lookup(i, PDFDict);
      if (!a || String(a.lookup(PDFName.of("Subtype"))) !== "/FreeText") continue;
      const ds = txt(a.lookup(PDFName.of("DS")));
      const rect = nums(a, "Rect");
      if (!ds || !rect) continue;
      const ap: unknown = a.lookup(PDFName.of("AP"));
      const n: unknown = ap instanceof PDFDict ? ap.lookup(PDFName.of("N")) : undefined;
      if (!(n instanceof PDFRawStream)) continue;
      const s = Buffer.from(decodePDFRawStream(n).decode()).toString("latin1");
      const tms = [...s.matchAll(/([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+Tm/g)];
      if (!tms.length) continue;
      const rd = nums(a, "RD") ?? [0, 0, 0, 0];
      const size = Number(/font:\s*\S+\s+([\d.]+)pt/.exec(ds)?.[1]);
      const lineHeight = Number(/line-height:\s*([\d.]+)pt/.exec(ds)?.[1] ?? "0");
      const valign = /text-valign:\s*(\w+)/.exec(ds)?.[1] ?? "top";
      if (!Number.isFinite(size) || !lineHeight) continue;
      const top = rect[3] - rd[3];
      const bottom = rect[1] + rd[1];
      out.push({ size, lineHeight, valign, h: top - bottom, bottom, baseline: Number(tms[0][6]), lines: tms.length });
    }
  }
  return out;
}

/**
 * Our own first-baseline drop, READ FROM THE SOURCE rather than mirrored.
 *
 * ⚠ It was a local `1.0` with a source-regex guard beside it. That guard did
 * its job — it named the flat-em term and would have failed on a change — but a
 * mirror still has to be edited by hand in the same commit. Importing the
 * constant makes the comparison follow the code by construction.
 */
const OUR_BASELINE_EM = REVU_BASELINE_DROP_EM;
/**
 * Revu's, measured. ⚠ **TOLERANCE STATED**: every `valign:middle` sample lands
 * on 0.9280 to four decimals across five font sizes, so this is not a fit — it
 * is the constant itself. ±0.001 allows for the AP's own rounding and nothing
 * more.
 */
const REVU_BASELINE_EM = 0.928;
const EM_TOL = 0.001;

test("⚠ the fixture yields real /DS + AP text boxes — else every number is vacuous", { skip: NO_BB }, async () => {
  const s = await revuTextBoxes();
  assert.ok(s.length >= 8, `found only ${s.length} FreeText boxes with a /DS and a Tm`);
  assert.ok(s.some((x) => x.valign === "middle"), "no vertically-centred box to measure");
  assert.ok(new Set(s.map((x) => x.size)).size >= 3, "all one font size — a ratio cannot be established");
});

test("⚠⚠ Revu's vertically-centred baseline is boxCentre + n·lh/2 − 0.928×size, exactly", { skip: NO_BB }, async () => {
  const mid = (await revuTextBoxes()).filter((x) => x.valign === "middle");
  assert.ok(mid.length >= 5, `only ${mid.length} middle-aligned samples`);
  for (const x of mid) {
    const predicted = x.bottom + x.h / 2 + (x.lines * x.lineHeight) / 2 - REVU_BASELINE_EM * x.size;
    assert.ok(
      Math.abs(predicted - x.baseline) <= EM_TOL * x.size,
      `size ${x.size}: predicted baseline ${predicted.toFixed(3)} vs actual ${x.baseline.toFixed(3)}`,
    );
  }
});

test("⚠⚠ our model IS Revu's model — the same expression, one different constant", async () => {
  // ⚠ Solved from `textLayout.ts`, not re-derived here:
  //     blockTop = (height − lines·lh) / 2
  //     y        = m.y + height − blockTop − i·lh − fontSize
  //   ⇒ baseline = boxBottom + h/2 + n·lh/2 − 1.0 × fontSize
  // Same shape as Revu's; the trailing term is a flat em where Revu uses the
  // font's own ascent+descent.
  // ⚠ The formula MOVED on 2026-07-31, out of `exportPdf.ts`'s `bakeTextBlock`
  // and into `textLayout.ts` — `pdfAnnots` has to size /Rect and /BBox around
  // the same lines the baker draws, and two copies would drift. The arithmetic
  // is unchanged; only its address is. This assertion follows it rather than
  // being relaxed, because a guard that stops naming a file stops guarding it.
  //
  // ⚠⚠ **IT WAS RE-SPELLED on 2026-09-19 for per-run typography
  // (`scene/textSpan.ts`), and the VALUE is unchanged — which is the only reason
  // this guard was edited rather than the code.** A line's height is now its own
  // (`lineFontSize(line) * lineHeight`) instead of the box's one `lh`, because a
  // line carrying an 18 pt run is taller than one carrying 9 pt. Substituting
  // back for a box with NO per-run size override, which is every box this
  // fixture contains and every box any existing document contains:
  //
  //     lineFontSize(line) ≡ m.fontSize        (nothing overrides the size)
  //   ⇒ heights[i]        = m.fontSize * m.lineHeight = lh   for every i
  //   ⇒ total             = lines.length * lh
  //   ⇒ blockTop          = max(TEXT_PAD, (m.height − lines.length·lh) / 2)
  //   ⇒ top  (row i)      = blockTop + i·lh
  //   ⇒ y                 = m.y + m.height − blockTop − i·lh − m.fontSize·DROP
  //
  // — the two expressions this test used to match, character for character. The
  // three assertions below pin each substitution, so the reduction cannot be
  // quietly broken by a change to only one of them.
  const src = readFileSync(new URL("./textLayout.ts", import.meta.url), "utf8");
  assert.match(src, /const heights = lines\.map\(\(l\) => lineFontSize\(l, m\.fontSize\) \* m\.lineHeight\);/,
    "a line's height is no longer `lineFontSize * lineHeight` — the reduction to a flat `lh` no longer holds");
  assert.match(src, /const total = heights\.reduce\(\(a, b\) => a \+ b, 0\);/,
    "the block height is no longer the sum of the line heights");
  assert.match(src, /m\.vAlign === "middle" \? Math\.max\(TEXT_PAD, \(m\.height - total\) \/ 2\)/,
    "the centring formula changed — re-derive before trusting the comparison below");
  assert.match(src, /rowTop \+= heights\[i\];/,
    "rows no longer advance by the line height — `top` is no longer `blockTop + i*lh`");
  assert.match(src, /const y = m\.y \+ m\.height - top - fs \* REVU_BASELINE_DROP_EM;/,
    "the baseline formula changed — the drop term is what this finding is about");
});

test("✅ CLOSED — our baked baseline IS Revu's", () => {
  /**
   * ⚠⚠ THIS TEST USED TO ASSERT THE GAP: "our text sits 0.072×size LOWER than
   * Revu's". We dropped the baseline by a round em where Revu drops it by the
   * font's real ascent + descent — 0.86 pt at 12 pt, 1.30 pt at 18 pt.
   * Systematic, sub-point, and the closest match of any convention measured
   * against the fixture, which is why it went unreported for so long.
   *
   * ⚠ The BAKE only. `MarkupRenderer` draws with `textBaseline = "top"`, so the
   * canvas takes its baseline from the browser's font metrics rather than from
   * this constant — whether the two agree is the `tools/bake-audit` question,
   * and this change does not claim to have answered it.
   */
  assert.equal(OUR_BASELINE_EM, REVU_BASELINE_EM, "the baked drop is no longer Revu's");
  const OLD_FLAT_EM = 1.0;
  const wasOff = OLD_FLAT_EM - REVU_BASELINE_EM;
  assert.ok(Math.abs(wasOff - 0.072) < 0.0005, `the recorded gap moved to ${wasOff}`);
  assert.ok(Math.abs(wasOff * 12 - 0.864) < 0.01, "0.86pt at 12pt — what was closed");
});

test("⚠ 0.928 ≈ Helvetica's ascent + descent — Revu uses font metrics, we use a round em", () => {
  // Helvetica AFM: Ascender 718, Descender −207. (718 + 207) / 1000 = 0.925.
  // ⚠ Stated as the EXPLANATION, not as the measured value — the measurement is
  // 0.9280 and that is what the comparison uses. If a fix ever adopts real
  // metrics, it should use the font's own numbers rather than this constant.
  const helvetica = (718 + 207) / 1000;
  assert.ok(Math.abs(helvetica - REVU_BASELINE_EM) < 0.004, "the ascent+descent explanation no longer fits");
});
