#!/usr/bin/env node
/**
 * **Is this PDF the file `docs/REDACTION_FIXTURES_WANTED.md` item 4 asks for?**
 *
 * Point it at any PDFs — a folder of them, a whole drive — and it says which, if
 * any, carry an annotation whose appearance stream must be **SCALED or SKEWED**
 * to fit its `/Rect`.
 *
 *   node tools/fixture-scan/appearance-fit.mjs <file.pdf|dir> [...]
 *   node tools/fixture-scan/appearance-fit.mjs ~/Drawings          # recurses
 *
 * ## Why this exists rather than "please find me a file"
 *
 * §179's appearance fitting (PDF 32000-1 §12.5.5) is BUILT and cross-checked
 * against pdf.js — but **every test of it runs on GENERATED documents**, because
 * all 392 appearance streams in this repo have an identity `/Matrix` and a fit
 * scale of 1.0 to within 3.7e-5. Measured 2026-09-01 by mutating the fitting
 * five ways: **the identity case catches ONE of the five.** A swapped multiply
 * order — the `cm`-order bug in miniature — is invisible to it, as is ignoring
 * `/Matrix`, as is an isotropic fit. **Four of five wrong implementations would
 * ship green against every document this repo owns.**
 *
 * So the ask is not "more coverage". It is one file that can tell a right
 * implementation from a wrong one, and this tool decides whether a candidate is
 * that file without anybody opening it.
 *
 * ## ⚠ What it reports, and what it cannot
 *
 * It reads `/Rect`, the appearance `/BBox` and `/Matrix`, and computes the fit
 * exactly as §12.5.5 does. It says nothing about whether the annotation carries
 * text, whether the file is shareable, or whether it opens in Acrobat.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { PDFDocument, PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef } from "pdf-lib";

/** Anything worth looking at: a scale or skew this repo has never seen. */
const INTERESTING_SCALE = 0.05; // 5% away from 1.0
const SKEW_EPS = 1e-6;

function nums(ctx, v) {
  const a = v instanceof PDFRef ? ctx.lookup(v) : v;
  if (!(a instanceof PDFArray)) return [];
  return a.asArray().map((x) => Number(String(x instanceof PDFRef ? ctx.lookup(x) : x)));
}

/** §12.5.5: transform BBox by Matrix, take the BOUNDS, fit those onto Rect. */
function fitOf(rect, bbox, m) {
  const [x0, y0, x1, y1] = [Math.min(bbox[0], bbox[2]), Math.min(bbox[1], bbox[3]),
                            Math.max(bbox[0], bbox[2]), Math.max(bbox[1], bbox[3])];
  const xs = [], ys = [];
  for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
    xs.push(m[0] * x + m[2] * y + m[4]);
    ys.push(m[1] * x + m[3] * y + m[5]);
  }
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  const rw = Math.abs(rect[2] - rect[0]);
  const rh = Math.abs(rect[3] - rect[1]);
  if (!(w > 1e-9) || !(h > 1e-9)) return null;
  return { sx: rw / w, sy: rh / h };
}

export async function scanFile(path) {
  let doc;
  try {
    doc = await PDFDocument.load(readFileSync(path), { ignoreEncryption: true, throwOnInvalidObject: false });
  } catch (e) {
    return { path, error: e.message.slice(0, 80), streams: 0, hits: [] };
  }
  const ctx = doc.context;
  const R = (v) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const hits = [];
  let streams = 0;

  doc.getPages().forEach((page, pageIndex) => {
    const annots = R(page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) return;
    for (let i = 0; i < annots.size(); i++) {
      const a = R(annots.get(i));
      if (!(a instanceof PDFDict)) continue;
      const ap = R(a.get(PDFName.of("AP")));
      if (!(ap instanceof PDFDict)) continue;
      /* ⚠ `/N` may be a dictionary of appearance STATES; every stream in it is
         fitted the same way, so all of them are looked at. */
      const candidates = [];
      const n = R(ap.get(PDFName.of("N")));
      if (n instanceof PDFRawStream) candidates.push(n);
      else if (n instanceof PDFDict) for (const k of n.keys()) {
        const st = R(n.get(k));
        if (st instanceof PDFRawStream) candidates.push(st);
      }
      for (const st of candidates) {
        streams++;
        const rect = nums(ctx, a.get(PDFName.of("Rect")));
        const bbox = nums(ctx, st.dict.get(PDFName.of("BBox")));
        if (rect.length < 4 || bbox.length < 4) continue;
        if ([...rect, ...bbox].some((v) => !Number.isFinite(v))) continue;
        const mm = nums(ctx, st.dict.get(PDFName.of("Matrix")));
        const m = mm.length === 6 && mm.every(Number.isFinite) ? mm : [1, 0, 0, 1, 0, 0];
        const fit = fitOf(rect, bbox, m);
        if (!fit) continue;
        /*
         * ⚠⚠⚠ **A ROTATION IS NOT A SKEW, AND THE FIRST VERSION OF THIS CALLED
         * TWELVE ROTATIONS "SKEW".** `|b| > 0 && |c| > 0` is true of any
         * rotation, so the scanner reported `FHES_Bid_Set_Drawings.pdf` as the
         * file this ask is for — while the ask's own census records those twelve
         * as 90° rotations and warns they are a PARTIAL control. A skew is a
         * matrix whose two basis vectors are NOT PERPENDICULAR; that is the
         * `a·c + b·d` test below.
         */
        const len1 = Math.hypot(m[0], m[1]);
        const len2 = Math.hypot(m[2], m[3]);
        const skew = len1 > 1e-9 && len2 > 1e-9 && Math.abs(m[0] * m[2] + m[1] * m[3]) / (len1 * len2) > 1e-6;
        /*
         * ⚠⚠ A QUARTER TURN IS NOT USEFUL AND IS REPORTED AS SUCH. Rotating an
         * axis-aligned box by 90° leaves it axis-aligned, so "fit the corners"
         * and "fit the BOUNDS of the corners" agree exactly — the one step of
         * §12.5.5 a rotation is supposed to exercise. The ask says the same
         * thing: 90° is where this codebase's errors have cancelled before.
         */
        const angle = Math.atan2(m[1], m[0]);
        const offQuarter = Math.abs(((angle / (Math.PI / 2)) % 1 + 1) % 1);
        const obliqueRotation = Math.min(offQuarter, 1 - offQuarter) > 1e-4;
        const matrixScale = Math.abs(len1 - 1) > INTERESTING_SCALE || Math.abs(len2 - 1) > INTERESTING_SCALE;
        const scaled = Math.abs(fit.sx - 1) > INTERESTING_SCALE || Math.abs(fit.sy - 1) > INTERESTING_SCALE;
        const anisotropic = Math.abs(fit.sx - fit.sy) > INTERESTING_SCALE;
        if (scaled || skew || matrixScale || anisotropic || obliqueRotation) {
          hits.push({
            page: pageIndex + 1,
            subtype: String(R(a.get(PDFName.of("Subtype")))),
            sx: fit.sx, sy: fit.sy, matrix: m,
            why: [
              scaled && "fit scale",
              anisotropic && "ANISOTROPIC",
              skew && "SKEW",
              matrixScale && "matrix scale",
              obliqueRotation && "oblique rotation",
            ].filter(Boolean).join(" + "),
          });
        }
      }
    }
  });
  return { path, streams, hits };
}

export function pdfsIn(target) {
  const s = statSync(target);
  if (!s.isDirectory()) return extname(target).toLowerCase() === ".pdf" ? [target] : [];
  const out = [];
  for (const name of readdirSync(target)) {
    if (name.startsWith(".")) continue;
    try { out.push(...pdfsIn(join(target, name))); } catch { /* unreadable — skip */ }
  }
  return out;
}

/* ⚠ Only run the CLI when this file IS the program. `wanted.mjs` imports
   `scanFile` from here rather than reimplementing the §12.5.5 fit — one
   implementation, so the two tools cannot disagree about what item 4 means. */
const IS_CLI = process.argv[1] && process.argv[1].endsWith("appearance-fit.mjs");
const targets = IS_CLI ? process.argv.slice(2) : [];
if (IS_CLI && !targets.length) {
  console.error("usage: node tools/fixture-scan/appearance-fit.mjs <file.pdf|dir> [...]");
  process.exit(2);
}

let files = 0, streams = 0, useful = 0;
for (const t of targets) {
  for (const path of pdfsIn(t)) {
    const r = await scanFile(path);
    files++;
    streams += r.streams;
    if (r.error) { console.log(`⚠  ${path} — could not read: ${r.error}`); continue; }
    if (!r.hits.length) continue;
    useful++;
    console.log(`\n✅ ${path} — ${r.hits.length} appearance stream(s) that would EXERCISE the fitting`);
    for (const h of r.hits.slice(0, 6)) {
      console.log(`     p${h.page} ${h.subtype.padEnd(14)} sx=${h.sx.toFixed(3)} sy=${h.sy.toFixed(3)}  [${h.why}]`);
    }
    if (r.hits.length > 6) console.log(`     … and ${r.hits.length - 6} more`);
  }
}

if (IS_CLI) {
  console.log(
    `\n${files} file(s), ${streams} appearance stream(s) examined, ` +
    `${useful} file(s) useful for REDACTION_FIXTURES_WANTED item 4.`,
  );
  /* ⚠ Exit 1 when nothing was found, so this can be used as a check rather than
     read by eye — but 0 files scanned is a SETUP failure, not an answer. */
  if (!files) { console.error("no PDFs found at those paths"); process.exit(2); }
  process.exit(useful ? 0 : 1);
}
