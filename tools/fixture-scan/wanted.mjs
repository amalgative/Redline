#!/usr/bin/env node
/**
 * **Which of the four files in `docs/REDACTION_FIXTURES_WANTED.md` is this?**
 *
 *   node --import tsx tools/fixture-scan/wanted.mjs <file.pdf|dir> [...]
 *
 * Point it at a drive. For every PDF it says which of the four asks that file
 * would satisfy, so nobody has to open one and judge by eye.
 *
 * ## ⚠⚠ Each ask is a check that is currently GREEN AND CANNOT FAIL
 *
 * | | what this repo owns | what a useful file adds |
 * |---|---|---|
 * | **1** text under a scaling or rotating `cm` | every show op runs at an identity CTM | a composition-order error stops being a no-op |
 * | **2** a form XObject containing TEXT | 20 forms, none showing text | the descent gets a real document |
 * | **3** a SCANNED sheet — one full-page image | none; the big vector set has 0 `Tj` | the image decision stops being a guess |
 * | **4** an appearance stream SCALED to fit `/Rect` | 392 streams, all fit 1.0 | four of five wrong fittings stop being invisible |
 *
 * ⚠ Item 4's check is IMPORTED from `appearance-fit.mjs` rather than repeated,
 * so the two tools cannot drift about what item 4 means.
 *
 * ⚠⚠ **THIS IS A DIAGNOSTIC, NOT THE REDACTION PATH.** Item 1 tracks `q`/`Q`/`cm`
 * here rather than through `textWalker.walk`, which does not expose the CTM at a
 * show operation. It can therefore OVER-report — a `cm` in force over a `Tj`
 * that the text matrix then cancels still counts. Over-reporting a candidate is
 * cheap; the file is checked properly once it arrives.
 */
import { readFileSync } from "node:fs";
import { PDFDocument, PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { scanFile as appearanceScan, pdfsIn } from "./appearance-fit.mjs";
import { tokenize, operations } from "../../src/engine/redaction/contentTokens.ts";
import { multiply, IDENTITY } from "../../src/engine/redaction/textWalker.ts";

const SHOW = new Set(["Tj", "TJ", "'", '"']);
const numOf = (t) => (t && t.kind === "number" ? t.value : 0);
/** A pure translation leaves the top-left 2×2 as the identity. */
const isTranslation = (m) =>
  Math.abs(m[0] - 1) < 1e-6 && Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6 && Math.abs(m[3] - 1) < 1e-6;

/** Decoded content of a page, concatenated as the engine does. */
function pageContent(ctx, page) {
  const R = (v) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const c = R(page.node.get(PDFName.of("Contents")));
  const list = c instanceof PDFArray ? c.asArray().map(R) : c ? [c] : [];
  const parts = [];
  for (const st of list) {
    if (!(st instanceof PDFRawStream)) continue;
    try { parts.push(decodePDFRawStream(st).decode()); } catch { /* undecodable — skip */ }
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; out[at++] = 0x0a; }
  return out;
}

/** Items 1, 2 and 3, per file. */
async function structureScan(path) {
  const found = { textUnderMatrix: 0, formWithText: 0, scannedPages: 0, pages: 0 };
  let doc;
  try {
    doc = await PDFDocument.load(readFileSync(path), { ignoreEncryption: true, throwOnInvalidObject: false });
  } catch {
    return null;
  }
  const ctx = doc.context;
  const R = (v) => (v instanceof PDFRef ? ctx.lookup(v) : v);

  for (const page of doc.getPages()) {
    found.pages++;
    let ops;
    try { ops = operations(tokenize(pageContent(ctx, page))); } catch { continue; }

    /* ── item 1 · a show operator under a non-translational CTM ─────────── */
    let ctm = IDENTITY;
    const stack = [];
    let shows = 0;
    let imageDos = 0;
    const imagePlacements = [];
    for (const o of ops) {
      if (o.op === "q") stack.push(ctm);
      else if (o.op === "Q") ctm = stack.pop() ?? IDENTITY;
      else if (o.op === "cm") {
        const a = o.operands;
        ctm = multiply([numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3]), numOf(a[4]), numOf(a[5])], ctm);
      } else if (SHOW.has(o.op)) {
        shows++;
        if (!isTranslation(ctm)) found.textUnderMatrix++;
      } else if (o.op === "Do") {
        imageDos++;
        /* ⚠ An XObject is drawn into the UNIT SQUARE, so the CTM IS its size on
           the page — its own /Width and /Height are pixel counts and say nothing
           about how big it lands. */
        imagePlacements.push({ w: Math.abs(ctm[0]) + Math.abs(ctm[2]), h: Math.abs(ctm[1]) + Math.abs(ctm[3]) });
      }
    }

    /*
     * ── item 3 · a SCANNED sheet: one image COVERING the page, and no text ──
     *
     * ⚠⚠⚠ **"NO TEXT PLUS SOME IMAGES" IS NOT A SCAN, AND THE FIRST VERSION OF
     * THIS SAID IT WAS.** It reported `2016.01.14 charles drive architectural
     * set.pdf` as the scanned sheet we are asking for — a file this repo has
     * ALREADY recorded as vector, and whose page 1 holds **398,683 `l`
     * operators** beside 23 raster strips of 964×83 on a 1728×2592 sheet. A
     * drawing with a logo and no live text is not a scan. So the image has to
     * actually COVER the sheet.
     */
    if (shows === 0 && imageDos > 0) {
      const { width, height } = page.getSize();
      const covering = imagePlacements.some(
        (pl) => pl.w >= width * 0.6 && pl.h >= height * 0.6,
      );
      if (covering) found.scannedPages++;
    }

    /* ── item 2 · a form XObject whose OWN stream shows text ─────────────── */
    // ⚠ `/Resources` is INHERITABLE (§7.7.3.4) — a leaf whose dictionary lives
    // on a `/Pages` node has no key of its own, and a direct `get` reports such
    // a page as having no XObjects at all. This census answers an OWNER ASK, so
    // a silent miss here is a request for a fixture we may already have.
    const res = page.node.Resources();
    const xo = res instanceof PDFDict ? R(res.get(PDFName.of("XObject"))) : undefined;
    if (xo instanceof PDFDict) {
      for (const k of xo.keys()) {
        const x = R(xo.get(k));
        if (!(x instanceof PDFRawStream)) continue;
        if (String(R(x.dict.get(PDFName.of("Subtype")))) !== "/Form") continue;
        let inner;
        try { inner = operations(tokenize(decodePDFRawStream(x).decode())); } catch { continue; }
        if (inner.some((o) => SHOW.has(o.op))) found.formWithText++;
      }
    }
  }
  return found;
}

const targets = process.argv.slice(2);
if (!targets.length) {
  console.error("usage: node --import tsx tools/fixture-scan/wanted.mjs <file.pdf|dir> [...]");
  process.exit(2);
}

let files = 0;
const totals = { 1: 0, 2: 0, 3: 0, 4: 0 };
for (const t of targets) {
  for (const path of pdfsIn(t)) {
    files++;
    const st = await structureScan(path);
    const ap = await appearanceScan(path);
    if (!st) { console.log(`⚠  ${path} — could not read`); continue; }
    const wants = [];
    if (st.textUnderMatrix) wants.push(`1 (text under a scale/rotation ×${st.textUnderMatrix})`);
    if (st.formWithText) wants.push(`2 (form XObject showing text ×${st.formWithText})`);
    if (st.scannedPages) wants.push(`3 (scanned page ×${st.scannedPages})`);
    if (ap.hits.length) wants.push(`4 (appearance fit ×${ap.hits.length})`);
    if (st.textUnderMatrix) totals[1]++;
    if (st.formWithText) totals[2]++;
    if (st.scannedPages) totals[3]++;
    if (ap.hits.length) totals[4]++;
    if (wants.length) console.log(`✅ ${path}\n     wanted for item ${wants.join(", ")}`);
  }
}
console.log(
  `\n${files} file(s) examined. Files satisfying each ask — ` +
  `1: ${totals[1]} · 2: ${totals[2]} · 3: ${totals[3]} · 4: ${totals[4]}`,
);
if (!files) { console.error("no PDFs found at those paths"); process.exit(2); }
/* ⚠ Exit 0 when ANY ask is satisfied by any file. */
process.exit(Object.values(totals).some((n) => n > 0) ? 0 : 1);
