import { test } from "node:test";
import { arrowHeadLength } from "../scene/arrowHead.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **`spec_interop.md` §6 / §9 step 7 — the second L3 convention: arrowheads.**
 *
 * §6: *"2 Arrow + 6 `/LE` annotations. `/LE [/None /ClosedArrow]` — measure head
 * length and half-angle from the AP, as a ratio of line width. Our `LINE_END`
 * map already emits the right NAME; the drawn head is ours."*
 *
 * ⚠ Measured, not inferred. Revu draws a `ClosedArrow` as a filled triangle,
 * `m l l b`, with the TIP as the middle vertex — so head length is
 * `|tip − barb|` projected on the axis and the half-angle is `atan(halfWidth /
 * length)`.
 *
 * ⚠⚠ **NOT CHANGED — same reason as the cloud radius, and this one matters
 * more.** §6: *"Matching a drawing convention is worth it; changing an existing
 * user's saved markups is not."* The head size is a pure function of
 * `strokeWidth`, so a new multiplier re-draws every arrow in every existing
 * document. ⚠ It would also have to change **`exportPdf.ts` (three sites) and
 * `MarkupRenderer.ts`** — which are BOTH the owner's WIP files, so it needs the
 * capture/re-apply recipe on two files at once.
 */

const FIXTURE = BB_TEST;

/**
 * Our EXPORT-path head length.
 *
 * ⚠⚠ **A SECOND COPY OF A FORMULA IS THE BUG THIS CODEBASE KEEPS FINDING**, so
 * the constant is not merely mirrored here — `sourceMultiplier()` reads it back
 * out of `exportPdf.ts` and a test asserts the two agree. Change the real code
 * and this file fails, instead of quietly measuring a formula nobody ships.
 */
const ourHead = (sw: number) => arrowHeadLength(sw);

/**
 * The head sites in `exportPdf.ts`, as the helper each one calls.
 *
 * ⚠ The formula used to be inlined at three sites here and three more in
 * `MarkupRenderer.ts`, with three DIFFERENT floors — so this scan read
 * `[floor, factor]` pairs. It now asserts the sites all defer to
 * `arrowHeadLength`, which is the stronger property: there is one formula, so
 * the canvas and the bake cannot disagree about it.
 */
function sourceHeadSites(): string[] {
  const bake = readFileSync(fileURLToPath(new URL("./pdf/drawMarkup.ts", import.meta.url)), "utf8");
  const canvas = readFileSync(fileURLToPath(new URL("../render/MarkupRenderer.ts", import.meta.url)), "utf8");
  return [
    ...bake.matchAll(/const head = ([^;\n]+);/g),
    ...canvas.matchAll(/const head = ([^;\n]+);/g),
  ].map((m) => m[1].trim());
}
/** Our half-angle: the renderer and the bake both use `angle ± Math.PI / 6`. */
const OUR_HALF_ANGLE_DEG = 30;

interface Head { subj: string; width: number; length: number; halfAngleDeg: number }

function pathOps(s: string): { op: string; a: number[] }[] {
  const out: { op: string; a: number[] }[] = [];
  let nums: number[] = [];
  for (const t of s.split(/\s+/)) {
    if (!t) continue;
    const f = Number(t);
    if (Number.isFinite(f) && /^[-+.\d]/.test(t)) { nums.push(f); continue; }
    out.push({ op: t, a: nums.slice() });
    nums = [];
  }
  return out;
}

/**
 * Every filled arrowhead triangle in the fixture's appearance streams.
 *
 * ⚠ The head is the `m l l` run terminated by `b` (close+fill+stroke). Plain
 * `S`-terminated runs are the SHAFT and the dimension's witness lines — taking
 * those as heads is the obvious way to get this wrong, and `/LE [/…/Slash]`
 * ends with `S`, which is exactly why that one must not be counted.
 */
async function revuHeads(): Promise<Head[]> {
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out: Head[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a) continue;
      const le = a.lookup(PDFName.of("LE"));
      if (!(le instanceof PDFArray)) continue;
      const bs = a.lookup(PDFName.of("BS"));
      const w = bs instanceof PDFDict ? bs.lookup(PDFName.of("W")) : undefined;
      if (!(w instanceof PDFNumber)) continue;
      const ap = a.lookup(PDFName.of("AP"));
      if (!(ap instanceof PDFDict)) continue;
      const n = ap.lookup(PDFName.of("N"));
      if (!(n instanceof PDFRawStream)) continue;
      const ops = pathOps(Buffer.from(decodePDFRawStream(n).decode()).toString("latin1"));
      const subj = String(a.lookup(PDFName.of("Subj")) ?? "");
      // Walk for `m l l b` runs.
      for (let k = 0; k + 3 < ops.length; k++) {
        if (ops[k].op !== "m" || ops[k + 1].op !== "l" || ops[k + 2].op !== "l" || ops[k + 3].op !== "b") continue;
        const p0 = ops[k].a, tip = ops[k + 1].a, p2 = ops[k + 2].a;
        if (p0.length < 2 || tip.length < 2 || p2.length < 2) continue;
        // Axis runs from the base midpoint to the tip.
        const mid = [(p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2];
        const length = Math.hypot(tip[0] - mid[0], tip[1] - mid[1]);
        const halfWidth = Math.hypot(p0[0] - mid[0], p0[1] - mid[1]);
        if (length < 0.5) continue;
        out.push({ subj, width: w.asNumber(), length, halfAngleDeg: (Math.atan2(halfWidth, length) * 180) / Math.PI });
      }
    }
  }
  return out;
}

/**
 * ⚠ **TOLERANCE, STATED AND JUSTIFIED** (§6: *"'close enough' without a number
 * is not a test"*). Every head measured lands on 7.80× and 29.98° to four
 * decimals — Revu computes them, it does not round to a drawn grid — so the
 * spread is float noise, not variance. ±0.05× and ±0.5° are generous against
 * that and still far inside anything visible.
 */
const REVU_LENGTH_RATIO = 7.8;
const RATIO_TOL = 0.05;
const REVU_HALF_ANGLE_DEG = 30;
const ANGLE_TOL = 0.5;

test("⚠ the fixture yields real arrowheads — else every number below is vacuous", { skip: NO_BB }, async () => {
  const h = await revuHeads();
  assert.ok(h.length >= 4, `found only ${h.length} filled arrowheads`);
  assert.ok(new Set(h.map((x) => x.width)).size >= 2, "all one line width — the ratio cannot be established");
});

test("⚠⚠ Revu's arrowhead is 7.8× the line width, at a 30° half-angle", { skip: NO_BB }, async () => {
  for (const h of await revuHeads()) {
    const ratio = h.length / h.width;
    assert.ok(
      Math.abs(ratio - REVU_LENGTH_RATIO) <= RATIO_TOL,
      `${h.subj} (W=${h.width}): head is ${ratio.toFixed(3)}× the width, expected ${REVU_LENGTH_RATIO}`,
    );
    assert.ok(
      Math.abs(h.halfAngleDeg - REVU_HALF_ANGLE_DEG) <= ANGLE_TOL,
      `${h.subj}: half-angle ${h.halfAngleDeg.toFixed(2)}°`,
    );
  }
});

test("⚠⚠ the formula this file measures IS the one both paths ship", () => {
  // Without this the whole comparison could drift: `ourHead` would keep
  // reporting a match long after someone had reintroduced a second formula.
  const found = sourceHeadSites();
  assert.ok(found.length >= 6, `found only ${found.length} head sites — the scan is vacuous`);
  for (const expr of found) {
    assert.match(
      expr,
      /arrowHeadLength\(/,
      `a head site computes its own length (${expr}) — the canvas and the bake can drift again`,
    );
  }
});

test("⚠ our HALF-ANGLE already matches Revu exactly — only the length differs", () => {
  // Worth pinning separately: 30° is not a coincidence, and a change to the
  // length must not disturb it.
  assert.equal(OUR_HALF_ANGLE_DEG, REVU_HALF_ANGLE_DEG);
});

test("✅ CLOSED — our head is now Revu's, at every width", () => {
  /**
   * ⚠⚠ THIS TEST USED TO ASSERT THE GAP. It read "our head is ~2.6× SHORT for
   * any real line width — recorded, not fixed", and the shortfall was real:
   * ours was `max(6, sw × 3)` against Revu's `sw × 7.8`, so the floor made a
   * hairline LONGER than Revu's and the multiplier made everything else far
   * shorter. The two coincided near 1 pt, which is why it never looked wrong.
   *
   * The formula is now `arrowHeadLength` — Revu's ratio, no floor — shared by
   * all six sites. What this test measures did not change; what it expects did.
   */
  for (const sw of [0.5, 1, 2, 3, 5, 8]) {
    assert.equal(
      ourHead(sw),
      sw * REVU_LENGTH_RATIO,
      `at ${sw}pt our head no longer equals Revu's`,
    );
  }
  // ⚠ And no floor: the old one is what made a hairline disagree the OTHER way.
  assert.ok(ourHead(0.1) < 1, "a floor has come back — a hairline's head is Revu's too");
});

test("⚠ the old shortfall is recorded, so the change is not silently reverted", () => {
  // The previous formula, kept only as an assertion about what was fixed.
  const OLD = (sw: number) => Math.max(6, sw * 3);
  const at = (sw: number) => ({ old: OLD(sw), revu: sw * REVU_LENGTH_RATIO });
  const one = at(1);
  assert.ok(Math.abs(one.old - one.revu) < 2, "at 1pt the two were within 2pt — the coincidence to know about");
  for (const sw of [2, 3, 5]) {
    const { old, revu } = at(sw);
    const shortfall = revu / old;
    assert.ok(shortfall > 2.5 && shortfall < 2.7, `the recorded shortfall at ${sw}pt moved to ${shortfall.toFixed(2)}×`);
  }
});
