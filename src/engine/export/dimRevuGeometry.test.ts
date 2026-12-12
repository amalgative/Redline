import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  arrowHeadLength, dimSlashHalfLength, dimTickHalfLength, dimDotRadius, dimWitnessOvershoot,
  DIM_SLASH_RATIO, DIM_TICK_RATIO, DIM_DOT_RATIO,
} from "../scene/arrowHead.ts";
import { DEFAULT_LABEL_BG, DEFAULT_LABEL_SIZE } from "../render/measureLabel.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **Revu's own DIMENSION geometry, measured from its bytes.**
 *
 * ⚠⚠ `PR1_REVIEW.md` §4.0 asked *"are the tick and dot the right size?"* and
 * noted the ratios were picked from our own canvas code because Revu's needed
 * `BB_test.pdf`. With the fixture in hand the answer splits three ways, and the
 * split is the point:
 *
 * | terminator | in the fixture? | ours |
 * |---|---|---|
 * | `/ClosedArrow` | ✅ four instances | **matches** — 7.8× the width at a 30° half-angle |
 * | `/Slash` | ✅ one instance | **was 14 % short**, now measured |
 * | perpendicular tick | ❌ **none** | 0.7 × head, still borrowed |
 * | dot | ❌ **none** | 0.4 × head, still borrowed |
 *
 * So two of the four are now measured and two remain guesses — and the two that
 * remain are named as guesses rather than left looking settled. The fixture that
 * would close them is a Revu dimension with tick or dot ends, the same shape of
 * gap as the dashed-border one in `dashRevu.test.ts`.
 *
 * ⚠ The witness (extension) line is the other finding here, and it was wrong in
 * a way nothing was looking at: Revu overshoots the dimension line by 2.0 pt,
 * **our canvas overshot by 4 SCREEN PIXELS, and the bake did not overshoot at
 * all**. Three different answers to one question.
 */

const FIXTURE = BB_TEST;

/** Operators and their operands, in order. */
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

const str = (v: unknown): string =>
  v && typeof (v as { asString?: unknown }).asString === "function"
    ? (v as { asString(): string }).asString()
    : String(v ?? "");

interface Dim {
  subj: string;
  width: number;
  ends: string[];
  /** Stroke runs in the appearance, as point lists. */
  runs: { pts: [number, number][]; end: string }[];
  /** `/L` — the two measured points, in user space. */
  L: number[] | null;
}

/** Every `/…Dimension` annotation in the fixture, with its appearance parsed. */
async function dimensions(): Promise<Dim[]> {
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out: Dim[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a || !/Dimension/.test(str(a.lookup(PDFName.of("IT"))))) continue;
      const bs = a.lookup(PDFName.of("BS"));
      const w = bs instanceof PDFDict ? bs.lookup(PDFName.of("W")) : undefined;
      const ap = a.lookup(PDFName.of("AP"));
      const n = ap instanceof PDFDict ? ap.lookup(PDFName.of("N")) : undefined;
      if (!(n instanceof PDFRawStream)) continue;
      const le = a.lookup(PDFName.of("LE"));
      const L = a.lookup(PDFName.of("L"));
      const ops = pathOps(Buffer.from(decodePDFRawStream(n).decode()).toString("latin1"));
      const runs: { pts: [number, number][]; end: string }[] = [];
      let cur: [number, number][] = [];
      for (const o of ops) {
        if (o.op === "m") cur = [[o.a[0], o.a[1]]];
        else if (o.op === "l" && cur.length) cur.push([o.a[0], o.a[1]]);
        else if (/^[SsbBfF]\*?$/.test(o.op) && cur.length) { runs.push({ pts: cur, end: o.op }); cur = []; }
      }
      out.push({
        subj: str(a.lookup(PDFName.of("Subj"))),
        width: w instanceof PDFNumber ? w.asNumber() : NaN,
        ends: le instanceof PDFArray ? le.asArray().map(str) : [],
        runs,
        L: L instanceof PDFArray ? L.asArray().map((x) => (x as PDFNumber).asNumber()) : null,
      });
    }
  }
  return out;
}

/**
 * ⚠ Tolerance, stated. Revu stores coordinates to four decimals, so a value
 * derived through `tan 30°` lands within ~0.005 pt of the stored one — the
 * slash comes out 6.3687 against a stored 6.3640. 0.02 pt is comfortably below
 * anything visible and comfortably above that rounding.
 */
const TOL = 0.02;

test("⚠ the fixture really carries dimensions to measure — else every check below is vacuous", { skip: NO_BB }, async () => {
  const dims = await dimensions();
  assert.ok(dims.length >= 4, `only ${dims.length} dimension annotations found`);
  assert.ok(
    dims.some((d) => d.ends.includes("/ClosedArrow")),
    "no arrow-terminated dimension — the 7.8× check has nothing to read",
  );
  assert.ok(dims.some((d) => d.ends.includes("/Slash")), "no slash-terminated dimension");
});

test("⚠⚠ Revu's SLASH is head × tan30° × √2 — ours was 14 % short at 0.7", { skip: NO_BB }, async () => {
  /**
   * The measurement. Page 1's `/LineDimension` carries
   * `/LE [/ClosedArrow /Slash]`, and its slash is the `m l l S` run — three
   * points, stroked not filled, which is exactly what distinguishes it from the
   * arrowhead's `m l l b` (close + fill + stroke).
   */
  const dims = await dimensions();
  const d = dims.find((x) => x.ends.includes("/Slash"));
  assert.ok(d, "no slash-terminated dimension in the fixture");
  assert.equal(d!.width, 1, "this measurement assumes /BS /W 1");
  const slash = d!.runs.find((r) => r.pts.length === 3 && r.end === "S");
  assert.ok(slash, "the slash run (m l l S) was not found — an `S` end is what distinguishes it from a head");

  const [p0, mid, p1] = slash!.pts;
  // Half-length about the dimension line's end.
  const half = (Math.hypot(p0[0] - mid[0], p0[1] - mid[1]) + Math.hypot(p1[0] - mid[0], p1[1] - mid[1])) / 2;
  assert.ok(Math.abs(half - 6.364) < TOL, `Revu's slash half-length is ${half}, expected ~6.364`);

  // …and it is the ARROWHEAD's half-width on each axis, which is why the ratio
  // is derived rather than fitted.
  const perAxis = Math.abs(p0[0] - mid[0]);
  assert.ok(
    Math.abs(perAxis - arrowHeadLength(1) * Math.tan(Math.PI / 6)) < TOL,
    `the slash's per-axis extent is ${perAxis}, not the head's half-width`,
  );

  // Ours now matches.
  assert.ok(
    Math.abs(dimSlashHalfLength(1) - half) < TOL,
    `ours is ${dimSlashHalfLength(1)}, Revu's ${half}`,
  );
  // The regression that mattered: it must NOT be the tick's borrowed ratio.
  assert.notEqual(DIM_SLASH_RATIO, DIM_TICK_RATIO, "the slash is measured; the tick is not. They may not share a constant.");
  assert.ok(dimSlashHalfLength(1) > dimTickHalfLength(1), "the slash was 14% SHORT — it must be the longer of the two");
});

test("⚠⚠ Revu's witness line overshoots the dimension line by 2.0 pt", { skip: NO_BB }, async () => {
  /**
   * Two independent arrow-terminated dimensions, both `/BS /W 1`, both a 12.0 pt
   * witness at a 10.0 pt offset. Ours had NO overshoot in the bake and 4 SCREEN
   * PIXELS on the canvas.
   */
  const dims = (await dimensions()).filter((d) => d.ends.join() === "/ClosedArrow,/ClosedArrow" && d.L);
  assert.ok(dims.length >= 2, `only ${dims.length} arrow-terminated dimensions — one sample is not a measurement`);
  for (const d of dims) {
    assert.equal(d.width, 1, "this measurement assumes /BS /W 1");
    // The witness lines are the two-point runs that START at a measured point.
    const [x1, y1] = [d.L![0], d.L![1]];
    const witness = d.runs.find(
      (r) => r.pts.length === 2 && Math.hypot(r.pts[0][0] - x1, r.pts[0][1] - y1) < 0.01,
    );
    assert.ok(witness, `no witness line starting at the measured point of ${d.subj}`);
    const wLen = Math.hypot(witness!.pts[1][0] - witness!.pts[0][0], witness!.pts[1][1] - witness!.pts[0][1]);
    // The dimension line is the long run; its perpendicular distance from the
    // measured point IS the offset.
    const dim = d.runs.filter((r) => r.pts.length === 2).sort((a, b) =>
      Math.hypot(b.pts[1][0] - b.pts[0][0], b.pts[1][1] - b.pts[0][1]) -
      Math.hypot(a.pts[1][0] - a.pts[0][0], a.pts[1][1] - a.pts[0][1]))[0];
    const offset = Math.abs(dim.pts[0][1] - y1);
    assert.ok(Math.abs(wLen - 12) < TOL, `witness is ${wLen}, expected 12`);
    assert.ok(Math.abs(offset - 10) < TOL, `offset is ${offset}, expected 10`);
    assert.ok(Math.abs(wLen - offset - dimWitnessOvershoot(1)) < TOL,
      `overshoot is ${wLen - offset}, ours is ${dimWitnessOvershoot(1)}`);
  }
});

test("⚠⚠ the TICK and the DOT are still guesses — say so rather than let them look settled", { skip: NO_BB }, async () => {
  /**
   * ⚠ **The fixture contains no perpendicular tick and no dot**, so 0.7 and 0.4
   * remain borrowed from our own canvas code. That is the same shape of gap as
   * the dashed borders in `dashRevu.test.ts`, and it is asserted rather than
   * written in prose so it cannot quietly stop being true: if a fixture with
   * those terminators ever lands, THIS test fails and points at the two ratios
   * that can then be measured.
   *
   * ⚠ Do NOT close it by deriving them from the slash. The slash is
   * `head × tan30° × √2`; a perpendicular tick of the same per-axis extent would
   * be `head × tan30°` = 0.577 — plausible, and pure inference. Nothing here
   * shows Revu sizes a tick and a slash from one rule.
   */
  const dims = await dimensions();
  const ends = new Set(dims.flatMap((d) => d.ends));
  assert.deepEqual(
    [...ends].filter((e) => /Butt|Circle|Diamond|Square|OpenArrow|RClosedArrow|ROpenArrow/.test(e)).sort(),
    [],
    `the fixture gained a terminator that CAN be measured — measure it and stop guessing: ${[...ends].join(", ")}`,
  );
  // The two guesses, pinned at their current values so a change is deliberate.
  assert.equal(DIM_TICK_RATIO, 0.7, "the tick ratio is unmeasured — changing it is a decision, not a fix");
  assert.equal(DIM_DOT_RATIO, 0.4, "the dot ratio is unmeasured — changing it is a decision, not a fix");
  assert.ok(dimTickHalfLength(1) > 0 && dimDotRadius(1) > 0, "both must still produce a visible terminator");
});

test("⚠⚠ Revu's label is INK at 12 pt with NO chip — measured, and both were ours to change", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **This settled a question that looked like a judgement call.** The canvas
   * drew the measurement label at a fixed SCREEN size, which is defensible for
   * chrome and wrong for ink — and the label is both, depending on whether you
   * save or flatten. Rather than choose, read what Revu does.
   *
   * Every dimension in the fixture bakes its label INTO the appearance stream,
   * in PDF user space, rotated with the segment. A baked appearance has no zoom
   * to be constant against, so Revu's label is unambiguously ink — which is why
   * `MarkupRenderer` now scales it with the viewport.
   *
   * Two constants came out of the same read:
   * - **12 pt**, on every type and every stroke width. Ours was 11.
   * - **no chip at all** — not one filled rectangle in any of the six streams.
   *   Ours defaulted to a chip in the markup's stroke colour. Revu gets its
   *   legibility from breaking the dimension line behind the text instead,
   *   which is what `labelGap` already does here.
   */
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const sizes: number[] = [];
  let chips = 0;
  let labelled = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a || !/Dimension/.test(str(a.lookup(PDFName.of("IT"))))) continue;
      const ap = a.lookup(PDFName.of("AP"));
      const n = ap instanceof PDFDict ? ap.lookup(PDFName.of("N")) : undefined;
      if (!(n instanceof PDFRawStream)) continue;
      const raw = Buffer.from(decodePDFRawStream(n).decode()).toString("latin1");
      // `/Helv <size> Tf` inside a text block is the label's font size.
      for (const m of raw.matchAll(/\/\w+\s+([\d.]+)\s+Tf/g)) sizes.push(Number(m[1]));
      // A chip would be a filled rectangle. `f`, `B` and `b` all paint one.
      chips += [...raw.matchAll(/[-\d.]+\s+[-\d.]+\s+[-\d.]+\s+[-\d.]+\s+re\s*\n?\s*(f|B|b)\b/g)].length;
      if (/\bTj\b/.test(raw)) labelled++;
    }
  }
  assert.ok(labelled >= 4, `only ${labelled} dimensions carry a baked label — this check is nearly vacuous`);
  assert.ok(sizes.length >= 4, `only ${sizes.length} font-size operators found`);
  assert.deepEqual([...new Set(sizes)], [12], `Revu's label sizes are ${[...new Set(sizes)]}, not a single 12`);
  assert.equal(chips, 0, `Revu drew ${chips} filled rects behind its labels — it draws none`);

  // …and ours now match, which is the point of measuring them.
  assert.equal(DEFAULT_LABEL_SIZE, 12, "our default label size no longer matches Revu's measured 12 pt");
  assert.equal(DEFAULT_LABEL_BG, null, "our default chip no longer matches Revu's measured absence of one");
});
