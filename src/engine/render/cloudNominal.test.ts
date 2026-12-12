import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { REVU_CLOUD_PITCH } from "./cloud.ts";
import { fixtureAbsent, BB_TEST, BB_CLOUDS } from "../testing/fixtures.ts";

const NO_BB = fixtureAbsent(BB_TEST);
const NO_CLOUDS = fixtureAbsent(BB_CLOUDS);

/**
 * **What eleven clouds say about Revu's nominal bump pitch, and what five could
 * not.**
 *
 * ⚠⚠ **THIS FILE EXISTS BECAUSE A MEASUREMENT I MADE AND SHIPPED THE SAME DAY
 * TURNED OUT TO BE A PROPERTY OF ITS SAMPLE.** `cloudBumpCount.test.ts` closed
 * the bump COUNT on `BB_test.pdf`'s five clouds and reported *"`round(perimeter
 * / 14.6)`, five of five, exactly"*. The owner took a decision on that number.
 *
 * Six more clouds were then authored in Revu 20 across a range of vertex angles
 * — `BB_clouds.pdf`, a 6° sliver, a hexagon, a square, a five-point star, an L
 * and a chevron — and **the same expression is off by one on two of them, in
 * OPPOSITE directions**. The FIT (whole perimeter, one pitch, apex on vertex 0)
 * survives and is stronger than ever. The NOMINAL does not.
 *
 * ⚠⚠ **Why five clouds could not see it.** A cloud's count `n` constrains the
 * nominal only to `(perimeter/(n+½), perimeter/(n−½))` — a band, not a point,
 * roughly `P/n` wide. `BB_test.pdf`'s clouds are all convex, all 236–334 pt
 * around, so their bands are wide and overlap generously, and **14.6 sits inside
 * all five**. Intersecting eleven bands from a range of sizes and shapes leaves
 * 14.335–14.407, and 14.6 is not in it.
 *
 * > **A sample that cannot separate two hypotheses will agree with whichever one
 * > you brought.** The five-cloud measurement was not wrong about the five; it
 * > was reported as though it were about Revu.
 *
 * ✅ **The owner moved the nominal to 14.37, the midpoint of the window, the
 * same day** — the fifth time this family of constants has moved, and the fifth
 * time it redraws every revision cloud in every existing document. The count
 * rule goes from 8 of 11 to **10 of 11**; the star is the one that still misses.
 *
 * ⚠ What is still NOT known: why. The star needs 15.049–15.577 and nothing here
 * explains it. Five sharp reflex points is the only thing that distinguishes it,
 * and one sample is not a rule — recorded as open in `REVU_INTEROP.md`.
 */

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

function streamOps(n: unknown, depth = 0): { op: string; a: number[] }[] {
  if (!(n instanceof PDFRawStream)) return [];
  const ops = pathOps(Buffer.from(decodePDFRawStream(n).decode()).toString("latin1"));
  if (ops.some((o) => o.op === "c") || depth >= 4) return ops;
  const res = n.dict.lookup(PDFName.of("Resources"));
  const xo = res instanceof PDFDict ? res.lookup(PDFName.of("XObject")) : undefined;
  if (xo instanceof PDFDict) {
    for (const key of xo.keys()) {
      const got = streamOps(xo.lookup(key), depth + 1);
      if (got.length) return got;
    }
  }
  return ops;
}

type Cloud = { perim: number; bumps: number; reflex: number; verts: number };

const median = (x: number[]) => [...x].sort((a, b) => a - b)[Math.floor(x.length / 2)];

/** Prominence-gated extrema — see `cloudBumpCount.test.ts` for why two stages. */
function apexCount(verts: [number, number][], pts: [number, number][]): number {
  const dist = (p: [number, number]) => {
    let best = Infinity;
    for (let k = 0; k < verts.length; k++) {
      const A = verts[k], B = verts[(k + 1) % verts.length];
      const dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((p[0] - A[0]) * dx + (p[1] - A[1]) * dy) / L2)) : 0;
      best = Math.min(best, Math.hypot(p[0] - (A[0] + t * dx), p[1] - (A[1] + t * dy)));
    }
    return best;
  };
  let d = pts.map(dist);
  let g = 0;
  for (let i = 1; i < d.length; i++) if (d[i] < d[g]) g = i;
  d = d.slice(g).concat(d.slice(0, g));
  const cand: number[] = [];
  let dir = 0, ext = 0;
  for (let i = 1; i < d.length; i++) {
    if (dir === 1) {
      if (d[i] >= d[ext]) ext = i;
      else if (d[ext] - d[i] > 0.5) { cand.push(ext); dir = -1; ext = i; }
    } else if (dir === -1) {
      if (d[i] <= d[ext]) ext = i;
      else if (d[i] - d[ext] > 0.5) { dir = 1; ext = i; }
    } else if (d[i] - d[ext] > 0.5) { dir = 1; ext = i; }
    else if (d[ext] - d[i] > 0.5) { dir = -1; ext = i; }
    else if (d[i] <= d[ext]) ext = i;
  }
  if (!cand.length) return 0;
  const h = median(cand.map((i) => d[i]));
  return cand.filter((i) => Math.abs(d[i] - h) <= 0.5).length;
}

async function measure(path: string): Promise<Cloud[]> {
  const b = new Uint8Array(readFileSync(path));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out: Cloud[] = [];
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
      const ops = streamOps(ap.lookup(PDFName.of("N")));
      if (!ops.some((o) => o.op === "c")) continue;

      const pts: [number, number][] = [];
      let cur: [number, number] | null = null;
      for (const { op, a: o } of ops) {
        if ((op === "m" || op === "l") && o.length >= 2) { cur = [o[o.length - 2], o[o.length - 1]]; pts.push(cur); }
        else if (op === "c" && o.length >= 6 && cur) {
          const [p1x, p1y, p2x, p2y, p3x, p3y] = o.slice(-6);
          for (let s = 1; s <= 40; s++) {
            const u = s / 40, w = 1 - u;
            pts.push([
              w * w * w * cur[0] + 3 * w * w * u * p1x + 3 * w * u * u * p2x + u * u * u * p3x,
              w * w * w * cur[1] + 3 * w * w * u * p1y + 3 * w * u * u * p2y + u * u * u * p3y,
            ]);
          }
          cur = [p3x, p3y];
        }
      }
      let perim = 0;
      for (let k = 0; k < verts.length; k++) {
        const A = verts[k], B = verts[(k + 1) % verts.length];
        perim += Math.hypot(B[0] - A[0], B[1] - A[1]);
      }
      // Orientation by signed area; a vertex turning the other way is REFLEX.
      let area = 0;
      for (let k = 0; k < verts.length; k++) {
        const [x1, y1] = verts[k], [x2, y2] = verts[(k + 1) % verts.length];
        area += x1 * y2 - x2 * y1;
      }
      const orient = Math.sign(area);
      let reflex = 0;
      for (let k = 0; k < verts.length; k++) {
        const P0 = verts[(k - 1 + verts.length) % verts.length], V = verts[k], N = verts[(k + 1) % verts.length];
        const cr = (V[0] - P0[0]) * (N[1] - V[1]) - (V[1] - P0[1]) * (N[0] - V[0]);
        if (cr !== 0 && Math.sign(cr) !== orient) reflex++;
      }
      out.push({ perim, bumps: apexCount(verts, pts), reflex, verts: verts.length });
    }
  }
  return out;
}

/** The band of nominals a set of counts admits under `n = round(perimeter / P)`. */
function band(cs: Cloud[]): { lo: number; hi: number } {
  return {
    lo: Math.max(...cs.map((c) => c.perim / (c.bumps + 0.5))),
    hi: Math.min(...cs.map((c) => c.perim / (c.bumps - 0.5))),
  };
}

test("⚠ the angle fixture really carries a RANGE of shapes — else the point of it is lost", { skip: NO_CLOUDS }, async () => {
  const cs = await measure(BB_CLOUDS);
  assert.equal(cs.length, 6, `expected the six authored clouds, found ${cs.length}`);
  assert.ok(cs.some((c) => c.reflex === 0), "no convex cloud in the angle fixture");
  assert.ok(cs.some((c) => c.reflex === 1), "no one-reflex cloud — the concavity question needs both");
  assert.ok(cs.some((c) => c.reflex >= 5), "no star — the shape that no nominal covers is missing");
  const perims = cs.map((c) => c.perim);
  assert.ok(Math.max(...perims) - Math.min(...perims) > 300,
    "the clouds are all a similar size — that is the weakness this fixture was authored to remove");
});

test("✅ CLOSED — the shipped nominal is inside the band eleven clouds allow", { skip: NO_BB || NO_CLOUDS }, async () => {
  /**
   * ⚠⚠ **This test asserted the OPPOSITE for the length of one afternoon.** It
   * was written to pin that 14.6 was EXCLUDED — the pin-the-gap pattern — with a
   * failure message telling whoever moved the constant to come back and re-read
   * the file. The owner moved it to 14.37 the same day; this is that rewrite.
   *
   * ⚠ Both bounds are recomputed from the fixtures every run, so this cannot
   * drift into a comparison against a number someone typed.
   */
  const all = [...(await measure(BB_TEST)), ...(await measure(BB_CLOUDS))];
  assert.equal(all.length, 11, `expected 11 clouds across both fixtures, measured ${all.length}`);

  const ten = all.filter((c) => c.reflex < 5);
  const star = all.filter((c) => c.reflex >= 5);
  assert.equal(star.length, 1, "expected exactly one many-reflex cloud");
  assert.equal(ten.length, 10, `expected ten clouds outside the star, got ${ten.length}`);

  const b = band(ten);
  assert.ok(b.lo < b.hi, `the ten clouds admit NO common nominal (${b.lo.toFixed(3)} > ${b.hi.toFixed(3)})`);
  assert.ok(REVU_CLOUD_PITCH >= b.lo && REVU_CLOUD_PITCH <= b.hi,
    `the shipped nominal ${REVU_CLOUD_PITCH} is outside the measured ${b.lo.toFixed(3)}–${b.hi.toFixed(3)}`);
  // ⚠ The window has to be TIGHT, or "inside it" is not a claim. 0.07pt here.
  assert.ok(b.hi - b.lo < 0.2,
    `the window is ${(b.hi - b.lo).toFixed(3)}pt wide — too loose for this to mean anything`);
  // ⚠ …and 14.6, the value it replaced, must still be outside — otherwise the
  // measurement that prompted the change no longer says what it said.
  assert.ok(14.6 < b.lo || 14.6 > b.hi,
    `14.6 is back inside ${b.lo.toFixed(3)}–${b.hi.toFixed(3)} — the reason for the change has evaporated`);

  // ⚠ And the star genuinely does not join.
  const sb = band(star);
  assert.ok(sb.lo > b.hi || sb.hi < b.lo,
    `the star's band ${sb.lo.toFixed(3)}–${sb.hi.toFixed(3)} overlaps the other ten's — it is not the outlier this claims`);
});

test("⚠⚠ the count rule now matches Revu on TEN of eleven clouds", { skip: NO_BB || NO_CLOUDS }, async () => {
  /**
   * The payoff, stated as a count rather than as a band: `round(perimeter / P)`
   * against Revu's own apex count, on every cloud in the fixture store.
   *
   * ⚠ The star is expected to fail and is named here, not filtered out silently
   * — a test that quietly drops its inconvenient case is the vacuity this
   * codebase keeps paying for.
   */
  const all = [...(await measure(BB_TEST)), ...(await measure(BB_CLOUDS))];
  const wrong = all.filter((c) => Math.max(1, Math.round(c.perim / REVU_CLOUD_PITCH)) !== c.bumps);
  assert.equal(wrong.length, 1, `${wrong.length} clouds miss Revu's count, expected only the star`);
  assert.ok(wrong[0].reflex >= 5, `the cloud that misses is not the star (${wrong[0].reflex} reflex vertices)`);
  // ⚠ Non-vacuity: at the OLD nominal it missed three, so this is measuring the
  // change and not merely that some rule fits.
  const old = all.filter((c) => Math.max(1, Math.round(c.perim / 14.6)) !== c.bumps);
  assert.ok(old.length > wrong.length,
    `14.6 misses ${old.length} and ${REVU_CLOUD_PITCH} misses ${wrong.length} — the change bought nothing`);
});

test("⚠⚠ five clouds COULD NOT have found this — the sample was the limitation", { skip: NO_BB }, async () => {
  /**
   * ⚠ The other half of the lesson, asserted rather than asserted-about: on
   * `BB_test.pdf` alone, 14.6 IS admissible. Nothing about the original
   * measurement was careless with those five; it was reported as a fact about
   * Revu when it was a fact about them.
   */
  const five = await measure(BB_TEST);
  assert.equal(five.length, 5, `expected five clouds, measured ${five.length}`);
  const b = band(five);
  assert.ok(REVU_CLOUD_PITCH >= b.lo && REVU_CLOUD_PITCH <= b.hi,
    `14.6 is no longer admissible even on BB_test.pdf (${b.lo.toFixed(3)}–${b.hi.toFixed(3)})`);
  // …and the band is WIDE, which is why it could not discriminate.
  assert.ok(b.hi - b.lo > 0.3,
    `five clouds pin the nominal to ${(b.hi - b.lo).toFixed(3)}pt — tighter than the argument here assumes`);
});

test("⚠ one reflex vertex is FINE — it is not concavity that breaks the rule", { skip: NO_CLOUDS }, async () => {
  /**
   * ⚠⚠ The first hypothesis for the star was "concave shapes are different". It
   * is wrong, and the L and the chevron are why: both carry a reflex vertex and
   * both sit inside the same nominal band as every convex cloud. Whatever the
   * star does, it takes more than one reflex corner to do it.
   */
  const cs = await measure(BB_CLOUDS);
  const one = cs.filter((c) => c.reflex === 1);
  assert.ok(one.length >= 2, `only ${one.length} one-reflex clouds — this comparison needs both`);
  const convex = cs.filter((c) => c.reflex === 0);
  const b = band(convex);
  for (const c of one) {
    const cb = band([c]);
    assert.ok(cb.lo < b.hi && cb.hi > b.lo,
      `a one-reflex cloud admits ${cb.lo.toFixed(3)}–${cb.hi.toFixed(3)}, disjoint from the convex ${b.lo.toFixed(3)}–${b.hi.toFixed(3)}`);
  }
});
