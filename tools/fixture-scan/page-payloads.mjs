#!/usr/bin/env node
/**
 * **Which pages carry recoverable bytes that a mark's own content stream cannot
 * reach?** — the prevalence instrument for §179's "Hazard 1, one level further
 * out".
 *
 *   node --import tsx tools/fixture-scan/page-payloads.mjs <file.pdf|dir> [...]
 *   node --import tsx tools/fixture-scan/page-payloads.mjs fixtures/
 *
 * ## Why this is a command and not a paragraph
 *
 * `applyRedactions.ts` has been widened three times for the same shape — a
 * payload hanging one indirect object further out than the thing the mark named
 * (`/AP`, a widget's `/V`, a `/Screen`'s media chain at `32dd2bd`). Each was
 * found by looking, and each time the next candidate was a guess. **This tool
 * turns "how common is it?" into a number somebody can re-run**, because a
 * count of a set that changes does not belong in prose (`CLAUDE.md`).
 *
 * ▶ **Measured 2026-09-11 over `fixtures/` (160 pages, the real sheets included):
 * `/SMask` on 15 pages — 9.4%, all fifteen on `FHES_Bid_Set_Drawings.pdf` — and
 * `/Thumb` on none.** A wider sweep of every PDF on the authoring Mac (190 pages)
 * agrees. ⚠ Re-run it rather than quoting this; `fixtures/` changes.
 *
 * ⚠⚠ **A PREVALENCE FIGURE IS NOT A CORRECTNESS FIGURE.** Presence here says a
 * redaction on that page has something extra to consider; it does NOT say the
 * current code leaks it, and absence does NOT say the code is right — the real
 * AEC producers (Bluebeam, Acrobat) are the ones whose habits matter and a
 * synthetic fixture set cannot speak for them. Say which files were scanned.
 *
 * ## What each column is, and why it is a candidate
 *
 * | key | where it hangs | why a mark cannot reach it |
 * |---|---|---|
 * | `/Thumb` | the PAGE dict | a raster of the WHOLE page — the redacted region as a picture |
 * | `/SMask` | an image XObject | a second stream beside an image the run removed |
 * | `/Mask` | an image XObject | ditto, when it is a stencil STREAM rather than a colour-key array |
 * | `/Alternates` | an image XObject | an array of substitute images of the same artwork |
 * | `/PieceInfo` | page or document | producer-private data; Bluebeam and Acrobat both write it |
 * | `/AF` | the PAGE dict | associated files — whole embedded documents |
 * | `/Metadata` | the PAGE dict | a per-page XMP packet |
 *
 * ## ⚠⚠ WHAT §179 ACTS ON, AND WHAT IT DELIBERATELY DOES NOT — 2026-09-11
 *
 * Three of these seven are stripped by `applyRedactions` and four are not, and
 * the line between them is **whether the bytes DEPICT the marked content**:
 *
 * | | acted on | why |
 * |---|---|---|
 * | `/Thumb` | ✅ stripped | it is a picture OF the redacted region |
 * | `/SMask`, `/Mask`, `/Alternates` | ✅ nominated | they are the removed image's own artwork |
 * | `/AF` | ⛔ no | an associated FILE, not a rendering of the marked region — removing it is rule 3's violation |
 * | `/Metadata` | ⛔ no | a per-page XMP packet; it describes the page, it does not draw it |
 * | `/B` | ⛔ no | article beads — structure, no payload |
 *
 * ⚠⚠ **`/PieceInfo` IS THE ONE TO WATCH AND IS NOT DECIDED.** It is
 * producer-private storage, and **Bluebeam and Acrobat both write it** — if a
 * producer caches anything about an annotation there, a redacted comment has a
 * second home nobody has looked in. **0 of 190 pages here**, and ⚠⚠ *no Bluebeam
 * or Acrobat file was in that sample*, so the zero says nothing about the
 * producers that matter. ▶ Settle it against a `BB_*` fixture, by looking at what
 * is actually in one, not by reasoning about what could be.
 *
 * ⚠ `/SMask`, `/Mask` and `/Alternates` are counted over images reachable from
 * the page's `/Resources`, one level of form XObject deep. It is a census, not a
 * renderer: an image only an OCG or a deeper nesting reaches can be missed, so
 * read a zero as "none where this looked".
 */
import { readFileSync } from "node:fs";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from "pdf-lib";
import { pdfsIn } from "./appearance-fit.mjs";

const PAGE_KEYS = ["Thumb", "PieceInfo", "AF", "Metadata", "B"];
const IMAGE_KEYS = ["SMask", "Mask", "Alternates"];

const deref = (ctx, v) => (v instanceof PDFRef ? ctx.lookup(v) : v);

/** Images reachable from a page's /Resources, one form-XObject level deep. */
function imagesOf(ctx, pageNode, depth = 0) {
  const out = [];
  const res = deref(ctx, pageNode.get(PDFName.of("Resources")));
  if (!(res instanceof PDFDict)) return out;
  const xo = deref(ctx, res.get(PDFName.of("XObject")));
  if (!(xo instanceof PDFDict)) return out;
  for (const [, ref] of xo.entries()) {
    const obj = deref(ctx, ref);
    const dict = obj instanceof PDFRawStream ? obj.dict : obj instanceof PDFDict ? obj : null;
    if (!dict) continue;
    const sub = String(dict.get(PDFName.of("Subtype")) ?? "");
    if (sub === "/Image") out.push(dict);
    else if (sub === "/Form" && depth < 1) out.push(...imagesOf(ctx, dict, depth + 1));
  }
  return out;
}

/** Is this /Mask a STREAM (a stencil, so bytes) rather than a colour-key array? */
function maskIsStream(ctx, dict) {
  const m = deref(ctx, dict.get(PDFName.of("Mask")));
  return m instanceof PDFRawStream || (m instanceof PDFDict && !(m instanceof PDFArray));
}

async function scanFile(path) {
  const doc = await PDFDocument.load(readFileSync(path), {
    ignoreEncryption: true, throwOnInvalidObject: false, updateMetadata: false,
  });
  const ctx = doc.context;
  const pages = doc.getPages();
  const hits = Object.fromEntries([...PAGE_KEYS, ...IMAGE_KEYS].map((k) => [k, 0]));
  let images = 0;
  for (const page of pages) {
    for (const k of PAGE_KEYS) if (page.node.get(PDFName.of(k)) !== undefined) hits[k]++;
    let pageImageHit = Object.fromEntries(IMAGE_KEYS.map((k) => [k, false]));
    for (const img of imagesOf(ctx, page.node)) {
      images++;
      for (const k of IMAGE_KEYS) {
        if (img.get(PDFName.of(k)) === undefined) continue;
        if (k === "Mask" && !maskIsStream(ctx, img)) continue;
        pageImageHit[k] = true;
      }
    }
    for (const k of IMAGE_KEYS) if (pageImageHit[k]) hits[k]++;
  }
  /* ⚠ The PRODUCER is what makes a prevalence figure mean anything. A table of
     zeroes over eight pdf-lib files is not evidence about Bluebeam. */
  let producer = "?";
  try { producer = doc.getProducer() || "?"; } catch { /* unreadable — leave it */ }
  return { pages: pages.length, images, hits, producer };
}

const targets = process.argv.slice(2);
if (!targets.length) {
  console.error("usage: node --import tsx tools/fixture-scan/page-payloads.mjs <file.pdf|dir> [...]");
  process.exit(2);
}

const files = targets.flatMap((t) => pdfsIn(t));
const total = Object.fromEntries([...PAGE_KEYS, ...IMAGE_KEYS].map((k) => [k, 0]));
let pages = 0, images = 0, read = 0, failed = 0;
const producers = new Map();
for (const f of files) {
  try {
    const r = await scanFile(f);
    read++; pages += r.pages; images += r.images;
    for (const k of Object.keys(total)) total[k] += r.hits[k];
    const named = Object.entries(r.hits).filter(([, n]) => n > 0).map(([k, n]) => `/${k} ${n}`);
    producers.set(r.producer, (producers.get(r.producer) ?? 0) + r.pages);
    console.log(`${named.length ? "★" : " "} ${f} — ${r.pages} pages, ${r.images} images [${r.producer}]${named.length ? ": " + named.join(", ") : ""}`);
  } catch (e) {
    failed++;
    console.log(`✖ ${f} — unreadable: ${e.message}`);
  }
}

/* ⚠⚠ ASSERT ON THE SIZE FIRST. An assertion whose operands can both be empty
   passes by vacuity, and a table of zeroes over zero pages reads exactly like a
   clean result (`CLAUDE.md`). */
console.log(`\n${read} files read (${failed} unreadable), ${pages} pages, ${images} images`);
if (pages === 0) {
  console.error("⛔ scanned 0 pages — this measured NOTHING. Point it at PDFs.");
  process.exit(1);
}
console.log("\nproducer (pages)");
for (const [name, n] of [...producers].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(5)}  ${name}`);
console.log("\nkey          pages carrying it");
for (const k of [...PAGE_KEYS, ...IMAGE_KEYS]) {
  console.log(`/${k.padEnd(11)} ${String(total[k]).padStart(5)}  ${((100 * total[k]) / pages).toFixed(1)}%`);
}
