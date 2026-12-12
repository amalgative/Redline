import { test } from "node:test";
import { stripComments } from "../testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RASTER_FORMATS, sheetFileName } from "./rasterEncode.ts";
import { describeRasterExport } from "./exportRaster.ts";
import { describeTextExport } from "./exportText.ts";

/**
 * F13's exporters — the parts that do not need a canvas.
 *
 * ⚠ The encoding itself is DOM work (`toBlob` on an `HTMLCanvasElement`) and
 * this suite has no DOM — the same reason `blankPage.ts` and `CanvasStack.ts`
 * are deliberately uncovered here (`docs/TODO.md` B1/B7, the owner's call).
 * `probe-export.mjs` drives the bytes; these cover the decisions around them.
 */

/* ── what we can actually produce ────────────────────────────────────────── */

test("⚠⚠ TIFF is NOT offered — a browser canvas cannot encode it", () => {
  /**
   * The Menu Bar's stub read "Image (PNG / JPEG / TIFF)…". `toBlob` does PNG,
   * JPEG and WebP; there is no TIFF encoder in the browser and none bundled.
   * Offering it and silently writing a PNG is the F11 defect — a control doing
   * something other than what its label says — so the label names what it can
   * do. If someone bundles an encoder, this test is what they change.
   */
  const exts = RASTER_FORMATS.map((f) => f.ext);
  assert.deepEqual(exts, ["png", "jpg"]);
  assert.equal(
    RASTER_FORMATS.some((f) => /tif/i.test(f.ext) || /tif/i.test(f.label)),
    false,
    "TIFF is listed but cannot be produced",
  );
});

test("⚠ every offered format states its trade-off in its own label", () => {
  // A user choosing between PNG and JPEG on a 200-sheet set is choosing between
  // gigabytes and megabytes; a bare "PNG"/"JPEG" makes them look equivalent.
  for (const f of RASTER_FORMATS) {
    assert.match(f.label, /—/, `${f.ext} has no trade-off in its label: "${f.label}"`);
  }
});

test("⚠⚠ the Menu Bar does not advertise a format the encoder cannot write", () => {
  /**
   * A source guard, because the two live in different files and the stub's
   * wording is exactly what this feature is correcting. Comments are stripped:
   * `rasterEncode`'s own prose names TIFF while explaining why it is absent.
   */
  const strip = (s: string) =>
    stripComments(s.replace(/\{\/\*[\s\S]*?\*\/\}/g, ""));
  const src = strip(readFileSync(fileURLToPath(new URL("../../ui/MenuBar.tsx", import.meta.url)), "utf8"));
  const advertisesTiff = /TIFF/i.test(src);
  assert.equal(advertisesTiff, false, "the Menu Bar still offers TIFF, which cannot be encoded");
});

/* ── file naming ─────────────────────────────────────────────────────────── */

test("a sheet is named by its LABEL, not by its index", () => {
  // An estimator files by sheet number; `page.setLabels` exists for this.
  assert.equal(sheetFileName("bid-set.pdf", "A-101", "png"), "bid-set-A-101.png");
});

test("⚠⚠ a label containing a path separator cannot escape the filename", () => {
  // `A-101 / DETAIL` is an ordinary sheet name and a directory traversal on
  // every OS. The base gets the same treatment — a document can be named
  // anything at all.
  assert.equal(sheetFileName("set.pdf", "A-101 / DETAIL", "png"), "set-A-101 - DETAIL.png");
  assert.equal(sheetFileName("a/b\\c.pdf", "1", "jpg"), "a-b-c-1.jpg");
  for (const bad of ["../../etc/passwd", "C:\\Windows", 'q"uote', "a<b>c", "x|y", "z?w", "m*n"]) {
    const out = sheetFileName("doc", bad, "png");
    assert.equal(/[/\\:*?"<>|]/.test(out), false, `"${bad}" survived into "${out}"`);
  }
});

test("⚠ the extension is replaced, not appended", () => {
  assert.equal(sheetFileName("drawing.pdf", "3", "png"), "drawing-3.png");
  assert.equal(sheetFileName("drawing.PDF", "3", "png"), "drawing-3.png");
});

test("⚠ an empty name still produces a usable filename", () => {
  assert.equal(sheetFileName("", "", "png"), "document-page.png");
  assert.equal(sheetFileName("   ", "  ", "jpg"), "document-page.jpg");
});

/* ── saying what happened ────────────────────────────────────────────────── */

test("⚠⚠ describeRasterExport tells a SKIP apart from a no-op", () => {
  // "0 files" is true when nothing was asked for and true when every page
  // failed — `batch/cropNote`'s rule, and the reason page.setup reports its
  // refusals rather than counting them.
  const none = describeRasterExport({ files: [], skipped: [] });
  const failed = describeRasterExport({ files: [], skipped: [{ page: 0, reason: "x" }] });
  assert.equal(none, "nothing to export");
  assert.match(failed, /skipped/);
  assert.notEqual(none, failed);
});

test("⚠⚠ describeTextExport says when a set carries NO text at all", () => {
  /**
   * The case that matters in this industry: a scanned drawing set has no text
   * layer, and "12 pages exported" is true and useless. The user must be told
   * the file is empty rather than opening it and wondering what broke.
   */
  const scanned = describeTextExport({
    text: "",
    pagesWithText: 0,
    pages: [0, 1, 2].map((p) => ({ page: p, label: String(p + 1), chars: 0 })),
  });
  assert.match(scanned, /none of which carry a text layer/);
  assert.match(scanned, /empty/);
});

test("⚠ a PARTIAL text export names how many sheets had none", () => {
  const mixed = describeTextExport({
    text: "x",
    pagesWithText: 2,
    pages: [
      { page: 0, label: "1", chars: 10 },
      { page: 1, label: "2", chars: 0 },
      { page: 2, label: "3", chars: 4 },
    ],
  });
  assert.match(mixed, /2 of 3/);
  assert.match(mixed, /1 with no text layer/);
});

test("a fully-textual export does not nag about missing layers", () => {
  const full = describeTextExport({
    text: "x",
    pagesWithText: 2,
    pages: [
      { page: 0, label: "1", chars: 10 },
      { page: 1, label: "2", chars: 4 },
    ],
  });
  assert.match(full, /2 of 2/);
  assert.equal(/no text layer/.test(full), false);
});

test("describeTextExport handles the empty request", () => {
  assert.equal(describeTextExport({ text: "", pagesWithText: 0, pages: [] }), "nothing to export");
});
