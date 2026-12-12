import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { linkPiecesForPage } from "./linkPieces.ts";
import { stripComments } from "../testing/stripComments.ts";
import type { TextRun } from "../render/PdfRenderer.ts";

/**
 * **A link `/Rect` written without the page's geometry is not missing. It is
 * WRONG, and it is written to disk.**
 *
 * ## ⚠⚠⚠ THE DEFECT
 *
 * `App.tsx`'s Batch Link loop read `pageGeometry(p).catch(() => null)` and then
 * chose between two mappings on the result: `geo ? canonicalToUser(…) : null`.
 * With `null` the CANONICAL runs were used as USER SPACE unchanged — correct on
 * an origin-CropBox page, and displaced by the CropBox origin on a cropped one.
 * Those rects go into **output PDFs the batch writes to disk**.
 *
 * ⚠ `docs/CATCH_SITE_AUDIT.md` files this as class C and says why it ranks above
 * the empty-answer sites: *"wrong is worse than absent"*. A missing link is
 * visible to whoever looks for it; a link that opens the wrong sheet is not.
 *
 * ## ⚠⚠ THE CONTROL IS WHY NOBODY SAW IT
 *
 * On an origin CropBox with no rotation the transform is the IDENTITY, so the
 * broken path and the correct one agree exactly. That is asserted below as a
 * control — it is the reason this survived, not evidence that it works.
 */

const run = (str: string, x: number, y: number, width: number, height: number): TextRun => ({
  str,
  x,
  y,
  width,
  height,
});

/** A US-Arch-D sheet whose CropBox is inset from the MediaBox origin. */
const CROPPED = { box: { x0: 36, y0: 48, x1: 828, y1: 1260 }, rotate: 0 as const };
const ORIGIN = { box: { x0: 0, y0: 0, x1: 792, y1: 612 }, rotate: 0 as const };

test("⚠⚠ THE CONTROL: on an ORIGIN CropBox the mapping is the identity", () => {
  /**
   * ⚠ This is what made the defect invisible, and it has to keep holding — if
   * the fix moved these, every link in every previously-correct batch would move
   * with it.
   */
  const runs = [run("A-101", 100, 200, 50, 10), run("S-2", 400, 60, 30, 8)];
  assert.deepEqual(
    linkPiecesForPage(runs, ORIGIN),
    runs.map((r) => ({ text: r.str, x: r.x, y: r.y, width: r.width, height: r.height })),
  );
});

test("⚠⚠⚠ THE DEFECT: on a CROPPED sheet the rect moves by the CropBox origin", () => {
  const r = run("A-101", 100, 200, 50, 10);
  const [piece] = linkPiecesForPage([r], CROPPED);
  assert.deepEqual(piece, { text: "A-101", x: 136, y: 248, width: 50, height: 10 });
  // The old path used the run unchanged. Stated as a distance, because "36, 48"
  // in isolation reads like a rounding difference rather than a link that opens
  // the wrong part of a D-size sheet.
  assert.equal(piece!.x - r.x, 36);
  assert.equal(piece!.y - r.y, 48);
});

test("⚠ under a quarter turn the rect's WIDTH AND HEIGHT SWAP — a rect built from the run's own extents is not merely offset", () => {
  const [piece] = linkPiecesForPage([run("A-101", 100, 200, 50, 10)], { box: ORIGIN.box, rotate: 90 });
  assert.deepEqual(piece, { text: "A-101", x: 582, y: 100, width: 10, height: 50 });
});

test("⚠ both corners are mapped, so no rotation can produce a NEGATIVE width", () => {
  for (const rotate of [0, 90, 180, 270] as const) {
    for (const piece of linkPiecesForPage([run("A-101", 100, 200, 50, 10)], { box: CROPPED.box, rotate })) {
      assert.ok(piece.width > 0, `rotate ${rotate}: width ${piece.width}`);
      assert.ok(piece.height > 0, `rotate ${rotate}: height ${piece.height}`);
    }
  }
});

test("no runs, no pieces", () => {
  assert.deepEqual(linkPiecesForPage([], CROPPED), []);
});

/* ─────────────────────────────────────────────────────────────────────────
 * ⚠⚠ THE SWEEP — the signature is the fix, but only where it is used
 * ───────────────────────────────────────────────────────────────────────── */

const SWEEP = [
  {
    call: "pageGeometry",
    re: /pageGeometry\s*\??\.?\s*\([^)]*\)\s*\.catch\s*\(/,
    why:
      'converts a failed pageGeometry read into "no geometry". The caller then treats canonical ' +
      "coordinates as user space, which is correct on an origin-CropBox page and displaced on a cropped sheet.",
  },
  {
    call: "getPageAnnotations",
    re: /getPageAnnotations\s*!?\??\.?\s*\([^)]*\)\s*\.catch\s*\(/,
    why:
      'converts a page that could not be READ into a page with NO ANNOTATIONS. `importEachPage` ' +
      "already reports the first as a failed page; the catch replaces that with silence, under a " +
      'message that ends "everything else was imported".',
  },
] as const;

/**
 * ⚠ ONE TEST PER CALL, not one loop inside one test. Both clauses fail with the
 * same *name* otherwise, and "1 fail" that cannot say WHICH rule broke sends the
 * next reader to the wrong place — `autosaveWiring.test.ts` paid for exactly
 * that and says so.
 */
for (const { call, re, why } of SWEEP)
  test(`⚠⚠ nothing in src/ turns a failed \`${call}\` into an empty answer about the page`, () => {
  /**
   * ⚠ `linkPiecesForPage` cannot be called without geometry, but the ANNOTATION
   * import path takes `geometry: null` legitimately (a renderer that does not
   * implement `pageGeometry` at all) — so there the distinction is not carried
   * by a type and a `.catch` would put it straight back.
   *
   * ⚠ Comments are STRIPPED: this rule's own explanation, in `linkPieces.ts`,
   * quotes `pageGeometry(p).catch(() => null)` as the code it replaced. Reading
   * raw, the sweep would fail on its own documentation — which is the mistake
   * `actions.test.ts` was making eight lines from a comment saying so.
   */
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (f) => f.endsWith(".ts") || f.endsWith(".tsx"),
  );
  assert.ok(files.length > 100, `the sweep found only ${files.length} files under src/ — it is not looking`);
  const sources = files.map((rel) => [rel, stripComments(readFileSync(root + rel, "utf8"))] as const);
  const mentions = sources.filter(([, src]) => src.includes(call)).length;
  assert.ok(mentions >= 4, `only ${mentions} files mention ${call} — the strip ate them, and this check is vacuous`);
  const offenders = sources.filter(([, src]) => re.test(src)).map(([rel]) => rel);
  assert.deepEqual(offenders, [], `${offenders.join(", ")} ${why}`);
});
