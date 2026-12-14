import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { cloudPolyline, cloudRadius } from "./cloud.ts";
import { cloudScreenRadius } from "./MarkupRenderer.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **`spec_interop.md` §6 / §9 step 7 — the first L3 appearance convention,
 * measured.** §6 names the cloud arc radius the *"highest-visibility difference
 * on a drawing"*: get it wrong and every revision cloud changes shape the first
 * time it is touched in Revu.
 *
 * ⚠ §1 explains why this bites at all: our `/AP` is authoritative on first open,
 * so Revu shows our cloud exactly as we drew it. **The divergence happens on
 * RE-EDIT** — the moment a Revu user nudges a vertex, Revu discards our `/AP`
 * and regenerates one with its own bump geometry.
 *
 * ⚠⚠ **THIS TEST DOES NOT CHANGE `cloudRadius`, AND THAT IS DELIBERATE.** §6:
 * *"Adopt Revu's numbers only where they do not fight a shipped decision.
 * Matching a drawing convention is worth it; changing an existing user's saved
 * markups is not."* `cloudRadius` is a pure function of `dashScale` with nothing
 * stored per markup, so there is no way to apply a new number to NEW clouds
 * only — changing it re-draws every cloud in every existing document. The gap is
 * ~10%, which is a judgement call and not a defect. **This pins the measurement
 * so the decision can be made from a number instead of an impression.**
 */

const FIXTURE = BB_TEST;
const txt = (v: unknown) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined);

/** Path-construction operators with their operands, in stream order. */
function pathOps(s: string): { op: string; a: number[] }[] {
  const out: { op: string; a: number[] }[] = [];
  let nums: number[] = [];
  for (const t of s.split(/\s+/)) {
    if (!t) continue;
    const f = Number(t);
    if (Number.isFinite(f) && /^[-+.\d]/.test(t)) { nums.push(f); continue; }
    if (["m", "l", "c", "v", "y", "h", "re"].includes(t)) out.push({ op: t, a: nums.slice() });
    nums = [];
  }
  return out;
}

const median = (x: number[]) => [...x].sort((a, b) => a - b)[Math.floor(x.length / 2)];

/**
 * Bump pitch of every cloud-bordered annotation in the fixture.
 *
 * ⚠⚠ **THE MEASUREMENT TOOK THREE ATTEMPTS AND THE FIRST TWO WERE PLAUSIBLE AND
 * WRONG.** Revu draws each bump as **THREE** `c` operators whose endpoint steps
 * are ~6.5, ~3.2 and ~12.3 pt.
 *   1. Median of ALL consecutive endpoint distances → **6.5 pt** (“r = 3.3”),
 *      because the two small intra-bump steps outnumber the advance. Wrong by 2×.
 *   2. Largest recurring histogram bucket → **12.3 pt**, which is merely the
 *      biggest of the three intra-cycle steps. Still not the pitch.
 *   3. Endpoint[k] → endpoint[k+3] — one full cycle — → **~14.6 pt**. Correct,
 *      and it matches the raw coordinates by hand (391.69 → 406.21 → 420.73).
 * **A spacing measured without knowing the repeat length is a guess.**
 */
async function revuBumpPitches(): Promise<{ subj: string; pitch: number; bumps: number }[]> {
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out: { subj: string; pitch: number; bumps: number }[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a) continue;
      // /BE <</S /C>> is what makes it a CLOUD border rather than a plain shape.
      const be = a.lookup(PDFName.of("BE"));
      if (!(be instanceof PDFDict) || String(be.lookup(PDFName.of("S"))) !== "/C") continue;
      const ap = a.lookup(PDFName.of("AP"));
      if (!(ap instanceof PDFDict)) continue;
      const n = ap.lookup(PDFName.of("N"));
      if (!(n instanceof PDFRawStream)) continue;
      const ends = pathOps(Buffer.from(decodePDFRawStream(n).decode()).toString("latin1"))
        .filter((x) => x.op === "c")
        .map((x) => [x.a[4], x.a[5]] as [number, number]);
      if (ends.length < 7) continue;
      const cyc: number[] = [];
      for (let k = 3; k < ends.length; k++) {
        const d = Math.hypot(ends[k][0] - ends[k - 3][0], ends[k][1] - ends[k - 3][1]);
        if (d > 2 && d < 60) cyc.push(d);
      }
      if (cyc.length) out.push({ subj: txt(a.lookup(PDFName.of("Subj"))) ?? "", pitch: median(cyc), bumps: Math.round(ends.length / 3) });
    }
  }
  return out;
}

/**
 * ⚠ **TOLERANCE, STATED AND JUSTIFIED** (§6 requires this: *"'close enough'
 * without a number is not a test"*). The four clouds measure 14.36, 14.76,
 * 14.52 and 14.73 pt — a spread of 0.40 pt, ±1.4% about 14.6. Revu fits a whole
 * number of bumps to each segment, so the pitch is stretched slightly per
 * segment; that spread IS the convention's own variance, not noise. ±0.6 pt
 * (~±4%) sits comfortably outside it and well inside any change that would
 * alter the drawing's look.
 */
/**
 * ⚠⚠ **14.6 UNTIL 2026-08-20, AND IT WAS EXCLUDED BY MEASUREMENT.** This number
 * was the median DRAWN pitch of the fixture's clouds — but the drawn pitch is
 * `perimeter / n`, the nominal smeared by whatever rounding Revu applies, and a
 * median of five is a biased estimate of the thing underneath.
 *
 * The COUNTS pin it far more sharply: each cloud constrains the nominal to
 * `(perim/(n+½), perim/(n−½))`, and intersecting eleven clouds across a range of
 * vertex angles leaves **14.335 … 14.407**. `render/cloudNominal.test.ts` holds
 * that, and the owner moved the constant to its midpoint.
 *
 * ⚠ The tolerance below is unchanged and still comfortable: Revu's drawn pitches
 * measure 14.36–14.76 against 14.37 ± 0.6.
 */
const REVU_PITCH = 14.37;
const TOLERANCE = 0.6;

test("⚠ the fixture really yields cloud appearance streams — else the numbers below are vacuous", { skip: NO_BB }, async () => {
  const m = await revuBumpPitches();
  assert.ok(m.length >= 4, `found only ${m.length} cloud-bordered annotations with a usable /AP`);
  assert.ok(m.every((x) => x.bumps >= 10), "a cloud with under ten bumps is not a useful sample");
});

test("⚠⚠ Revu's cloud bump pitch is ~14.6 pt, measured from its OWN appearance streams", { skip: NO_BB }, async () => {
  const m = await revuBumpPitches();
  for (const { subj, pitch } of m) {
    assert.ok(
      Math.abs(pitch - REVU_PITCH) <= TOLERANCE,
      `${subj}: pitch ${pitch.toFixed(2)}pt is outside ${REVU_PITCH}±${TOLERANCE}`,
    );
  }
});

test("✅ CLOSED — our cloud pitch IS Revu's", () => {
  /**
   * ⚠⚠ THIS TEST USED TO ASSERT THE GAP: "ours is ~10% WIDER than Revu's —
   * recorded as a DECISION, not fixed". Our 8 pt radius was a 16 pt pitch
   * against Revu's ~14.6 — ten per cent, consistently, in one direction.
   * `cloudRadius` now derives from `REVU_CLOUD_PITCH`, so the two agree by
   * construction rather than by a number someone kept in step.
   *
   * ⚠ §6's rule — a convention change re-draws existing users' markups — is
   * accepted here: the owner asked for Revu parity, and a cloud is an
   * appearance, not a measurement, so nothing numeric moves with it.
   *
   * ⚠⚠ **THIS CHECKS THE NOMINAL CONSTANT, NOT THE DRAWN PITCH**, and the
   * distinction is the same one that made the amplitude claim wrong for months.
   * Verified by mutation 2026-08-19 — switching `n` from `Math.round` to
   * `Math.ceil` changes every drawn pitch and **this test stays green**, because
   * no line of it looks at `cloudPolyline`.
   *
   * ⚠ **CORRECTED 2026-08-20.** This note used to say the drawn pitch "varies
   * per edge (12.71–16.84 pt … against Revu's own 12.05–15.37)", and that the
   * only way to close it was a second convention change *"not this test's to
   * decide"*. The count WAS then measured and the change taken on the owner's
   * call, so both halves of that are now out of date: `cloudPolyline` fits the
   * whole perimeter, the drawn pitch is `perimeter / n` and is **uniform around
   * a cloud**, and it equals Revu's on all five. `cloudBumpCount.test.ts` is
   * where that lives. ⚠ The "12.05–15.37 for Revu" figure was itself a per-edge
   * reading of a band that is not fitted per edge — see that file.
   */
  const ourPitch = cloudRadius(1) * 2;
  assert.equal(ourPitch, REVU_PITCH, "the shipped nominal pitch is no longer Revu's");
});

test("⚠⚠ the CANVAS and the EXPORTER take their radius from one place", () => {
  /**
   * ⚠⚠ **They did not, and the pitch fix landed on only one of them.**
   * `MarkupRenderer` wrote `Math.max(4, 8 * vp.scale * (dashScale ?? 1))` at
   * five call sites — the pre-parity nominal 8 — while `pdfAnnots` used
   * `cloudRadius`, which the Revu pitch work moved to 7.3. The screen drew a
   * 16 pt pitch and the saved file carried a 14.6 pt one: a ~10% drift between
   * what a drafter saw and what they sent, on every revision cloud.
   *
   * ⚠ `cloud.ts`'s docstring says `cloudPolyline` is shared "so a saved file
   * can't drift from what was on screen". Sharing the POLYLINE was never enough
   * — the radius is half the geometry, and it was the half that drifted.
   *
   * ⚠ A SOURCE SCAN, because the failure is an expression that never calls the
   * function: nothing at run time can observe a call that does not happen.
   * Found by rendering an export, not by any assertion here.
   */
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const renderer =
    readFileSync(join(dir, "MarkupRenderer.ts"), "utf8") +
    "\n" +
    readFileSync(join(dir, "markupPrimitives.ts"), "utf8");
  const exporter =
    readFileSync(join(dir, "../export/pdfAnnots.ts"), "utf8") +
    "\n" +
    readFileSync(join(dir, "../export/annots/geometry.ts"), "utf8");
  for (const [name, src] of [["MarkupRenderer", renderer], ["pdfAnnots", exporter]] as const) {
    assert.match(src, /cloudRadius\(/, `${name} no longer derives its cloud radius from cloudRadius()`);
  }
  // ⚠ And non-vacuity: the scan must be reading files that mention clouds at all.
  assert.ok(/drawCloud/.test(renderer) && /cloud/.test(exporter), "the scan is not reading the cloud code");

  /**
   * ⚠⚠ **THE SOURCE SCAN ABOVE IS NOT ENOUGH, AND MUTATION SAID SO.** The first
   * version of this test also pinned the old literal by regex. Reverting the
   * HELPER's body to `Math.max(4, 8 * scale * (dashScale ?? 1))` left every
   * assertion green: `cloudRadius(` still appeared in the file (on the import
   * line), and the pinned pattern named `vp.scale`, which the helper does not
   * use. **A scan for a string is a scan for a spelling.**
   *
   * So the real check is BEHAVIOURAL — the screen radius must BE the exported
   * one, scaled, at every zoom that matters.
   */
  for (const scale of [1, 2, 4]) {
    for (const ds of [undefined, 0.5, 1, 2]) {
      assert.equal(
        cloudScreenRadius(scale, ds),
        Math.max(4, cloudRadius(ds) * scale),
        `the canvas radius at zoom ${scale}, dashScale ${ds} is not the exporter's`,
      );
    }
  }
  // ⚠ At 100% with no dashScale the two are the SAME NUMBER, which is the whole
  // claim — stated separately so a failure names it rather than a loop index.
  assert.equal(cloudScreenRadius(1, undefined), cloudRadius(undefined),
    "at 100% zoom the screen cloud is no longer the size the file gets");
  // ⚠ …and the 4px floor is the screen's alone: it must engage only below the
  // zoom where it would otherwise shrink out of sight, never at 1:1.
  assert.ok(cloudRadius(undefined) > 4, "the floor now bites at 100% — it would mask a nominal change");
  assert.equal(cloudScreenRadius(0.25, undefined), 4, "the zoom legibility floor was dropped");
});

test("⚠ dashScale still scales our cloud, so any change must survive it", () => {
  // The radius is a pure function of dashScale with a floor; a convention change
  // has to decide what happens at both ends, not just at 1.
  assert.equal(cloudRadius(0.25), REVU_PITCH / 4, "the floor holds — and moved with the nominal");
  // ⚠ Expressed against the pitch, not as literals. Written as 16 and 8 these
  // encoded the OLD nominal, so a convention change failed them for the right
  // reason and the wrong one at once — they read as "dashScale broke".
  assert.equal(cloudRadius(2), REVU_PITCH, "double dashScale is double the nominal radius");
  assert.equal(cloudRadius(undefined), REVU_PITCH / 2, "absent dashScale is 1");
});

/* ── the standoff: what pitch parity did NOT close ────────────────────────── */

/**
 * **Revu's scalloped band sits OUTSIDE the vertex polygon; ours sits ON it.**
 *
 * ⚠⚠ Found by RENDERING a round trip and overlaying it on Revu's own page, not
 * by any test here — the pitch guard above was green throughout, because the
 * pitch really does match and the bump AMPLITUDE really does match. What differs
 * is where the band is placed relative to `/Vertices`.
 *
 * ⚠ My first two readings of that overlay were both wrong, which is why this is
 * measured rather than described: I called it "out of phase", then "our bumps
 * point the wrong way". Neither survived contact with the numbers — every bump
 * apex of ours is outside the polygon, and the amplitudes agree to ~0.3 pt.
 *
 * Measured on the fixture's four clouds, sampling the actual Bézier CURVES
 * (control points overshoot an arc, and reading those inflated the peak by more
 * than a point):
 *
 * ```
 *            peak above /Vertices    cusp above /Vertices    amplitude
 *   Revu     8.62 … 8.86 pt          1.18 … 1.89 pt          6.96 … 7.53
 *   ours     7.30 pt                 0.00 pt                 7.30
 * ```
 *
 * So the scallop is the right SIZE and is drawn ~1.2–1.9 pt too far in. A Revu
 * cloud that we import and write back shrinks by that much, once — it does not
 * compound, and `revuFixtureDrift` confirms nothing moves on later generations.
 *
 * ✅ **CLOSED 2026-08-19 on the owner's call**, the same way the ~10% pitch gap
 * was: it redraws every cloud in every existing document, and that was accepted
 * deliberately rather than by accident. `cloudStandoff` translates each bump
 * outward along the EDGE NORMAL; the arc keeps its radius, because peak minus
 * cusp already agreed.
 *
 * ✅ **AND THE PEAK IS CLOSED TOO — 2026-08-19, on the owner's call.**
 *
 * ⚠⚠ **The reasoning that kept it open was wrong, and one measurement settled
 * it.** `arcR` was `step / 2` on the stated grounds that *"Revu does the same —
 * it is why the PEAK varies (8.62–8.86)"*. Measured across all **76** cloud
 * bumps in the fixture:
 *
 * ```
 *   Revu's peak above /Vertices   8.61 … 8.86 pt   spread 0.24
 *   Revu's OWN fitted step ÷ 2    6.32 … 10.69 pt  spread 4.36
 *   correlation(step, amplitude)  −0.07
 * ```
 *
 * A radius derived from the step makes the peak inherit the step's 4.4 pt
 * spread. Revu's spreads by a quarter of a point, and its amplitude does not
 * track its step at all. **Revu's arc radius is constant; the fitted step only
 * places the bump.** So `arcR = r`, and ours lands at 8.76 — the middle of
 * Revu's range — on every bump of every cloud.
 *
 * ⚠⚠ **The bump COUNT is untouched**, which is what made this shippable.
 * `Math.ceil` was the only alternative ever considered and it fails twice:
 * 90 bumps → 99, and the peak still misses (7.43–8.62, 12 of 99 inside Revu's
 * range) — against 90 of 90 for a constant radius. Measured, both, on the
 * fixture's own polygons.
 *
 * ⚠ A constant radius against a varying step means adjacent scallops gap or
 * overlap, by up to 2.24 pt on the fixture's longest edge. Revu has the same
 * property — its per-edge step measures 12.05–15.37 against the same nominal
 * 14.6 — so this is Revu's shape, not a compromise struck to close a number.
 *
 * ⚠⚠ **STILL OPEN AS A DECISION — but no longer as a MEASUREMENT.** See
 * `cloudBumpCount.test.ts`, which builds a geometric bump-boundary detector and
 * settles what the three-`c`-per-bump rule could not:
 *
 * - The fractional totals (19.67, 17.67) were **corner arcs**. Three `c` is the
 *   plain-edge cycle; a bump straddling a vertex is split there and spends an
 *   extra one. Dividing by three counts operators, not bumps.
 * - The cloud that measured **zero** draws through a nested Form XObject
 *   (`/MWFOForm Do`). ⚠ **The fixture has FIVE cloud-bordered annotations and
 *   every number in THIS file was measured on four of them** — including the
 *   "all 76 bumps" above. The fifth agrees with all four closed decisions
 *   (pitch 14.739, cusp 1.89, peak 8.84), so nothing here moves; that is luck,
 *   and the guards below say `>= 4`, so neither could have reported it.
 * - **Revu fits the whole PERIMETER, not each edge.** Its apexes run at one
 *   uniform pitch around the closed polygon (circular tightness ≥ 0.9998) with
 *   an apex anchored on vertex 0, and its count is `round(perimeter / 14.6)` on
 *   **5 of 5** clouds. Ours resets the phase at every vertex. THAT is the drift.
 *
 * ⚠ The gap restated on the full sample: **9 of 18 edges**, and the per-cloud
 * TOTAL differs on only 1 of 5 — which is why the aggregate pitch guard above
 * stayed green throughout. Not acted on here because fitting the perimeter
 * redraws every cloud in every existing document, the same cost the pitch, the
 * standoff and the peak each carried, and each of those was the owner's call.
 *
 * ⚠ **This also corrects a claim made when the gap was first recorded.** The
 * note then said the amplitude matched at "7.30 both". It does not: 7.30 is the
 * NOMINAL radius, while the drawn amplitude is `arcR`, which measured 7.63–8.42
 * against Revu's 6.96–7.53. Comparing a constant against a measurement is how
 * that got through.
 */
const REVU_CUSP_STANDOFF = [1.1, 2.0] as const;
const REVU_PEAK_STANDOFF = [8.4, 9.1] as const;

/**
 * Our own band, measured the same way — see `ourCloudStandoffs`.
 *
 * ⚠ Both are EXACT rather than ranges, and that is the property that closed the
 * peak: standoff and radius are now both keyed to the nominal `r`, so nothing
 * about our band varies with the fitted step. `OUR_PEAK_RANGE` was
 * `[9.0, 10.0]` — a range, because `arcR = step / 2` made the peak wander.
 */
/**
 * ⚠ All three DERIVE from `REVU_CLOUD_PITCH` and all three moved with it on
 * 2026-08-20 (1.46 → 1.437, 8.76 → 8.622, 7.3 → 7.185). They are written out
 * rather than computed so a change to the nominal has to come here and be looked
 * at — every one of them is still checked against Revu's own measured range in
 * the tests below, which is what makes moving them safe.
 */
const OUR_CUSP = 1.437;
const OUR_PEAK = 8.622;
const OUR_AMPLITUDE = 7.185;

/** Flatten a cloud `/AP` into points ON the curve, with its `/Vertices`. */
async function revuCloudStandoffs(): Promise<{ peak: number; cusp: number }[]> {
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out: { peak: number; cusp: number }[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a) continue;
      const be = a.lookup(PDFName.of("BE"));
      if (!(be instanceof PDFDict) || String(be.lookup(PDFName.of("S"))) !== "/C") continue;
      const vRaw = a.lookup(PDFName.of("Vertices"));
      if (!(vRaw instanceof PDFArray)) continue;
      const v: number[] = [];
      for (let k = 0; k < vRaw.size(); k++) v.push((vRaw.lookup(k) as unknown as { asNumber(): number }).asNumber());
      const verts: [number, number][] = [];
      for (let k = 0; k + 1 < v.length; k += 2) verts.push([v[k], v[k + 1]]);
      if (verts.length < 3) continue;
      const ap = a.lookup(PDFName.of("AP"));
      if (!(ap instanceof PDFDict)) continue;
      const n = ap.lookup(PDFName.of("N"));
      if (!(n instanceof PDFRawStream)) continue;
      /**
       * ⚠ Revu writes `BBox == Rect` with `Matrix [1 0 0 1 -x0 -y0]`: the matrix
       * shifts the content to the origin and the BBox→Rect fit shifts it back,
       * so the stream's coordinates ARE page coordinates. Applying the matrix
       * as well double-shifts them, which is what put an early version of this
       * measurement several hundred points out.
       */
      const pts: [number, number][] = [];
      let cur: [number, number] | null = null;
      for (const { op, a: o } of pathOps(Buffer.from(decodePDFRawStream(n).decode()).toString("latin1"))) {
        if (op === "m" && o.length >= 2) { cur = [o[o.length - 2], o[o.length - 1]]; pts.push(cur); }
        else if (op === "l" && o.length >= 2) { cur = [o[o.length - 2], o[o.length - 1]]; pts.push(cur); }
        else if (op === "c" && o.length >= 6 && cur) {
          const [p1x, p1y, p2x, p2y, p3x, p3y] = o.slice(-6);
          for (let s = 1; s <= 16; s++) {
            const u = s / 16, w = 1 - u;
            pts.push([
              w * w * w * cur[0] + 3 * w * w * u * p1x + 3 * w * u * u * p2x + u * u * u * p3x,
              w * w * w * cur[1] + 3 * w * w * u * p1y + 3 * w * u * u * p2y + u * u * u * p3y,
            ]);
          }
          cur = [p3x, p3y];
        }
      }
      if (pts.length < 50) continue;
      const dist = (p: [number, number]) => {
        let best = Infinity;
        for (let k = 0, j = verts.length - 1; k < verts.length; j = k++) {
          const [ax, ay] = verts[k], [bx, by] = verts[j];
          const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
          const t = L ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L)) : 0;
          best = Math.min(best, Math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy)));
        }
        return best;
      };
      const ds = pts.map(dist);
      out.push({ peak: Math.max(...ds), cusp: Math.min(...ds) });
    }
  }
  return out;
}

test("⚠ the standoff scan really found clouds with vertices — else the numbers below are vacuous", { skip: NO_BB }, async () => {
  const m = await revuCloudStandoffs();
  assert.ok(m.length >= 4, `found only ${m.length} clouds with both /Vertices and a usable /AP`);
});

/**
 * OUR band on REVU'S OWN POLYGONS, by the same method — which is the only way
 * the two numbers are comparable.
 *
 * ⚠⚠ **The first version of these tests measured Revu's side and asserted
 * nothing about ours**, so the standoff could be implemented, mis-implemented,
 * or not implemented at all and every one of them stayed green. The titles said
 * "ours sits on them" while no line of code looked. That is the failure this
 * file's own §6 note warns about — a guard must say what it CHECKS.
 */
async function ourCloudStandoffs(): Promise<{ peak: number; cusp: number }[]> {
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out: { peak: number; cusp: number }[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a) continue;
      const be = a.lookup(PDFName.of("BE"));
      if (!(be instanceof PDFDict) || String(be.lookup(PDFName.of("S"))) !== "/C") continue;
      const vRaw = a.lookup(PDFName.of("Vertices"));
      if (!(vRaw instanceof PDFArray)) continue;
      const v: number[] = [];
      for (let k = 0; k < vRaw.size(); k++) v.push((vRaw.lookup(k) as unknown as { asNumber(): number }).asNumber());
      const pts: { x: number; y: number }[] = [];
      for (let k = 0; k + 1 < v.length; k += 2) pts.push({ x: v[k], y: v[k + 1] });
      if (pts.length < 3) continue;
      const line = cloudPolyline(pts, true, cloudRadius(undefined), 1);
      const d = (p: { x: number; y: number }) => {
        let best = Infinity;
        for (let k = 0, j = pts.length - 1; k < pts.length; j = k++) {
          const a0 = pts[k], b0 = pts[j];
          const dx = b0.x - a0.x, dy = b0.y - a0.y, L = dx * dx + dy * dy;
          const t = L ? Math.max(0, Math.min(1, ((p.x - a0.x) * dx + (p.y - a0.y) * dy) / L)) : 0;
          best = Math.min(best, Math.hypot(p.x - (a0.x + t * dx), p.y - (a0.y + t * dy)));
        }
        return best;
      };
      const ds = line.map(d);
      out.push({ peak: Math.max(...ds), cusp: Math.min(...ds) });
    }
  }
  return out;
}

test("⚠⚠ Revu's cloud band stands OFF its /Vertices — the measurement it was matched to", { skip: NO_BB }, async () => {
  const m = await revuCloudStandoffs();
  for (const { peak, cusp } of m) {
    assert.ok(cusp >= REVU_CUSP_STANDOFF[0] && cusp <= REVU_CUSP_STANDOFF[1],
      `cusp standoff ${cusp.toFixed(2)}pt is outside the measured ${REVU_CUSP_STANDOFF.join("–")}pt`);
    assert.ok(peak >= REVU_PEAK_STANDOFF[0] && peak <= REVU_PEAK_STANDOFF[1],
      `peak standoff ${peak.toFixed(2)}pt is outside the measured ${REVU_PEAK_STANDOFF.join("–")}pt`);
  }
});

test("✅ CLOSED — OUR cusp now stands off too, inside Revu's measured range", { skip: NO_BB }, async () => {
  // ⚠ On Revu's own polygons, by the same method. Ours is exact rather than a
  // range because the standoff is a constant multiple of the nominal radius,
  // while Revu's varies with wherever its cusps land.
  const ours = await ourCloudStandoffs();
  assert.ok(ours.length >= 4, `only ${ours.length} clouds measured — this scan is vacuous`);
  for (const { cusp } of ours) {
    assert.ok(Math.abs(cusp - OUR_CUSP) < 0.01, `our cusp is ${cusp.toFixed(2)}pt, expected ${OUR_CUSP}`);
    assert.ok(cusp >= REVU_CUSP_STANDOFF[0] && cusp <= REVU_CUSP_STANDOFF[1],
      `our cusp ${cusp.toFixed(2)}pt is outside Revu's measured ${REVU_CUSP_STANDOFF.join("–")}pt`);
  }
});

test("✅ CLOSED — our PEAK is inside Revu's own measured range, on every cloud", { skip: NO_BB }, async () => {
  /**
   * The half the standoff did not close, closed 2026-08-19 by `arcR = r`.
   *
   * ⚠ Compared against the OTHER SIDE'S MEASUREMENT, not against a tolerance
   * typed above it — comparing to the bound is how an earlier version of this
   * failed on a peak of 9.09 against a ceiling of 9.1 that meant nothing. Both
   * sides are computed here every run, so neither can drift into a constant.
   */
  const ours = await ourCloudStandoffs();
  const revu = await revuCloudStandoffs();
  assert.ok(ours.length >= 4 && revu.length >= 4, "one side measured nothing — this comparison is vacuous");
  const revuLow = Math.min(...revu.map((o) => o.peak));
  const revuHigh = Math.max(...revu.map((o) => o.peak));
  for (const { peak } of ours) {
    assert.ok(peak >= revuLow && peak <= revuHigh,
      `our peak ${peak.toFixed(2)}pt is outside Revu's measured ${revuLow.toFixed(2)}–${revuHigh.toFixed(2)}pt`);
  }
  /**
   * ⚠⚠ **And it does not VARY, which is the property that made it match.** Our
   * peak is `standoff + r`, both keyed to the nominal radius, so it is the same
   * number on every bump of every cloud. Tying it back to the fitted step —
   * which is what `step / 2` did — reintroduces a 2 pt spread that no per-cloud
   * range check would catch, because each cloud's own peak would still sit
   * somewhere inside Revu's band while the bumps within it did not.
   */
  for (const { peak, cusp } of ours) {
    assert.ok(Math.abs(peak - OUR_PEAK) < 0.01, `our peak is ${peak.toFixed(3)}pt, expected exactly ${OUR_PEAK}`);
    assert.ok(Math.abs(cusp - OUR_CUSP) < 0.01, `our cusp is ${cusp.toFixed(3)}pt, expected exactly ${OUR_CUSP}`);
  }
});

test("✅ CLOSED — the DRAWN amplitudes agree, and both sides are still measured", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **This test twice asserted the wrong thing about the same number.** First
   * it claimed the amplitudes matched, comparing Revu's MEASURED scallop height
   * against `cloudRadius(undefined)` — the NOMINAL 7.3 — when what we drew was
   * `arcR`, half the fitted step. Then, corrected, it asserted ours was the
   * LARGER (7.63–8.42 against 6.96–7.53) and pinned that as the open gap.
   *
   * Now ours IS the nominal 7.3, so the original claim is finally true — but
   * only because the code changed, and both sides are computed here so it can
   * never again be true by comparing a constant to itself.
   */
  const revu = await revuCloudStandoffs();
  const ours = await ourCloudStandoffs();
  assert.ok(revu.length >= 4 && ours.length >= 4, "one side measured nothing — this comparison is vacuous");
  const amp = (x: { peak: number; cusp: number }) => x.peak - x.cusp;
  const revuLow = Math.min(...revu.map(amp));
  const revuHigh = Math.max(...revu.map(amp));
  // ⚠ Non-vacuity: Revu's own amplitudes must actually SPREAD, or "inside the
  // range" is a comparison against a point.
  assert.ok(revuHigh - revuLow > 0.2, `Revu's amplitudes span only ${(revuHigh - revuLow).toFixed(2)}pt — the scan is degenerate`);
  for (const o of ours) {
    assert.ok(Math.abs(amp(o) - OUR_AMPLITUDE) < 0.01, `our amplitude is ${amp(o).toFixed(3)}pt, expected ${OUR_AMPLITUDE}`);
    assert.ok(amp(o) >= revuLow && amp(o) <= revuHigh,
      `our scallop ${amp(o).toFixed(2)}pt is outside Revu's measured ${revuLow.toFixed(2)}–${revuHigh.toFixed(2)}pt`);
  }
});

test("⚠⚠ REVU'S RADIUS IS NOT ITS STEP — the measurement the design rests on", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **The one fact that closed the peak, kept where it can be re-checked.**
   * `arcR = step / 2` was written on the reasoning that Revu does the same. It
   * does not: across every bump in the fixture its peak barely moves while its
   * own fitted step moves four times as much. If this ever stops holding — a
   * different Revu version, a differently-scaled cloud reaching the fixture
   * store — `cloud.ts`'s constant radius is the first thing to re-open.
   *
   * ⚠ Bumps are located by Revu's three-`c` cycle, the same repeat length
   * `revuBumpPitches` uses. Corner-spanning cycles inflate the STEP (up to 21 pt
   * where an edge ends mid-bump), which only strengthens the conclusion: the
   * peak stays put even where the step is most distorted.
   */
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const steps: number[] = [];
  const peaks: number[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a) continue;
      const be = a.lookup(PDFName.of("BE"));
      if (!(be instanceof PDFDict) || String(be.lookup(PDFName.of("S"))) !== "/C") continue;
      const vRaw = a.lookup(PDFName.of("Vertices"));
      if (!(vRaw instanceof PDFArray)) continue;
      const v: number[] = [];
      for (let k = 0; k < vRaw.size(); k++) v.push((vRaw.lookup(k) as unknown as { asNumber(): number }).asNumber());
      const verts: [number, number][] = [];
      for (let k = 0; k + 1 < v.length; k += 2) verts.push([v[k], v[k + 1]]);
      if (verts.length < 3) continue;
      const ap = a.lookup(PDFName.of("AP"));
      if (!(ap instanceof PDFDict)) continue;
      const n = ap.lookup(PDFName.of("N"));
      if (!(n instanceof PDFRawStream)) continue;
      const toPoly = (p: [number, number]) => {
        let best = Infinity;
        for (let k = 0, j = verts.length - 1; k < verts.length; j = k++) {
          const [ax, ay] = verts[k], [bx, by] = verts[j];
          const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
          const t = L ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L)) : 0;
          best = Math.min(best, Math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy)));
        }
        return best;
      };
      // Flatten each `c` into points, keeping which cycle it belongs to.
      const curves: [number, number][][] = [];
      let cur: [number, number] | null = null;
      for (const { op, a: o } of pathOps(Buffer.from(decodePDFRawStream(n).decode()).toString("latin1"))) {
        if ((op === "m" || op === "l") && o.length >= 2) cur = [o[o.length - 2], o[o.length - 1]];
        else if (op === "c" && o.length >= 6 && cur) {
          const [p1x, p1y, p2x, p2y, p3x, p3y] = o.slice(-6);
          const pts: [number, number][] = [];
          for (let sIdx = 0; sIdx <= 16; sIdx++) {
            const u = sIdx / 16, w = 1 - u;
            pts.push([
              w * w * w * cur[0] + 3 * w * w * u * p1x + 3 * w * u * u * p2x + u * u * u * p3x,
              w * w * w * cur[1] + 3 * w * w * u * p1y + 3 * w * u * u * p2y + u * u * u * p3y,
            ]);
          }
          curves.push(pts);
          cur = [p3x, p3y];
        }
      }
      for (let k = 0; k + 3 <= curves.length; k += 3) {
        const start = curves[k][0];
        const end = curves[k + 2][curves[k + 2].length - 1];
        const step = Math.hypot(end[0] - start[0], end[1] - start[1]);
        if (step < 3) continue;
        steps.push(step);
        peaks.push(Math.max(...curves.slice(k, k + 3).flat().map(toPoly)));
      }
    }
  }
  assert.ok(steps.length >= 60, `only ${steps.length} Revu bumps measured — this comparison is vacuous`);
  const spread = (x: number[]) => Math.max(...x) - Math.min(...x);
  const stepSpread = spread(steps) / 2;
  const peakSpread = spread(peaks);
  assert.ok(stepSpread > 2, `Revu's own step/2 varies by only ${stepSpread.toFixed(2)}pt — nothing to distinguish`);
  assert.ok(
    peakSpread < stepSpread / 4,
    `Revu's peak varies ${peakSpread.toFixed(2)}pt against step/2's ${stepSpread.toFixed(2)}pt — ` +
      `no longer flat enough to say its radius is independent of its step, which is what cloud.ts assumes`,
  );
});
