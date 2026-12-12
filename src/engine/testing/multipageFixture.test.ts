/**
 * `fixtures/multipage.pdf` — the committed, GENERATED fixture.
 *
 * ⚠⚠ **The failure this guards is the committed file drifting from its
 * generator.** Once a fixture is generated rather than authored, "regenerate it"
 * becomes a thing somebody does — and if the generator has changed since the
 * file was written, the next person to run it lands an unexplained binary diff
 * in whatever branch they were on. Comparing the bytes makes that a red test
 * instead of a surprise.
 *
 * ⚠ It also pins the two properties the probes actually rely on: enough pages to
 * hold an un-rastered visible sheet, and a distinguishable hue per page.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { MULTIPAGE, MULTIPAGE_ARCHD } from "./fixtures";
import { ARCHD, buildMultipage, pageColor, PAGE_COUNT } from "../../../tools/make-multipage-fixture.mjs";
import { SHEET_SIZES } from "../pages/sheetSizes";

test("the committed fixture is present — it ships with the source, like sample.pdf", () => {
  assert.ok(existsSync(MULTIPAGE), `${MULTIPAGE} is committed and must never be absent`);
});

test("⚠⚠ the committed bytes still match what the generator produces", async () => {
  const onDisk = readFileSync(MULTIPAGE);
  const fresh = Buffer.from(await buildMultipage());
  assert.equal(
    fresh.length,
    onDisk.length,
    "regenerating produces a different size — re-run `node tools/make-multipage-fixture.mjs` and commit it",
  );
  assert.ok(fresh.equals(onDisk), "regenerating produces different BYTES — the generator and the fixture have diverged");
});

test("⚠ the generator is byte-deterministic across runs", async () => {
  /**
   * The property the test above depends on. Every date, id and producer string
   * in the generator is pinned; if one were left to `new Date()` this fails
   * here, rather than failing the comparison above on somebody else's machine
   * and reading as a corrupted fixture.
   */
  const a = Buffer.from(await buildMultipage());
  const b = Buffer.from(await buildMultipage());
  assert.ok(a.equals(b), "two runs of the generator disagree — something in it is not pinned");
});

test("⚠⚠ it is DEEP enough to outrun rasterisation — the whole reason it exists", () => {
  /**
   * `sample.pdf` has two pages, and that is exactly why the placeholder could
   * not be guarded: page 1 is cached before the column exists and page 2 lands
   * before any gesture reaches it. A shallow replacement would reintroduce the
   * problem silently — the probe would go green and mean nothing.
   */
  assert.ok(PAGE_COUNT >= 12, `${PAGE_COUNT} pages is not deep enough to hold an un-rastered visible sheet`);
});

test("⚠ every page's hue is distinguishable from every other page's", () => {
  /**
   * A probe identifies a sheet by its ink. Two pages that are near-neighbours in
   * colour would let a check pass while looking at the wrong sheet — and a
   * downscaled column blends ink with paper, so the margin has to survive that.
   */
  const cols = Array.from({ length: PAGE_COUNT }, (_, i) => pageColor(i));
  for (let i = 0; i < cols.length; i++) {
    for (let j = i + 1; j < cols.length; j++) {
      const d =
        Math.abs(cols[i].r - cols[j].r) + Math.abs(cols[i].g - cols[j].g) + Math.abs(cols[i].b - cols[j].b);
      assert.ok(d > 0.2, `pages ${i + 1} and ${j + 1} are too close in colour (${d.toFixed(2)})`);
    }
  }
});

test("⚠ it stays small enough to belong in the repo", () => {
  // fixtures/ is gitignored precisely because the real sets are megabytes of
  // client work. A generated fixture that grew would quietly undo that rule.
  const kb = readFileSync(MULTIPAGE).length / 1024;
  assert.ok(kb < 200, `${kb.toFixed(0)} KB is too large to commit — keep the fixture vector-only`);
});


/* ── the LARGE-FORMAT fixture ────────────────────────────────────────────── */

/**
 * ⚠⚠ **Both other fixtures are LETTER, the SMALLEST sheet in `SHEET_SIZES`**, so
 * Page Setup's "a standard size that FITS" path could not be driven at all —
 * every standard sheet is larger than Letter and every one is correctly refused.
 * These pin the property that makes this fixture worth its bytes.
 */

test("the large-format fixture is committed too", () => {
  assert.ok(existsSync(MULTIPAGE_ARCHD), `${MULTIPAGE_ARCHD} is committed and must never be absent`);
});

test("⚠⚠ its bytes still match the generator, and the generator is deterministic", async () => {
  const onDisk = readFileSync(MULTIPAGE_ARCHD);
  const fresh = Buffer.from(await buildMultipage(ARCHD));
  assert.ok(
    fresh.equals(onDisk),
    "re-run `node tools/make-multipage-fixture.mjs` and commit — the generator and the fixture have diverged",
  );
  const again = Buffer.from(await buildMultipage(ARCHD));
  assert.ok(again.equals(fresh), "two runs disagree — something in the generator is not pinned");
});

test("⚠⚠ PARAMETERISING THE GENERATOR DID NOT MOVE THE ORIGINAL FIXTURE", () => {
  // The refactor that added a size argument had to leave `buildMultipage()`'s
  // default output byte-identical, or the committed Letter fixture would need
  // regenerating and every probe that reads a hue would shift under it. The
  // test above compares those bytes; this states WHY the defaults are what they
  // are, so nobody "tidies" them.
  assert.equal(PAGE_COUNT, 16);
  assert.notDeepEqual({ width: 612, height: 792, pageCount: PAGE_COUNT }, ARCHD);
});

test("⚠⚠ a standard sheet FITS inside it, and another does NOT", () => {
  /**
   * The whole point of the fixture, as a property rather than as a size.
   *
   * ⚠ Both directions are required. A fixture everything fitted inside would
   * make Page Setup's REFUSAL path unreachable — the same mistake as the Letter
   * fixtures, pointing the other way — so this fails if ARCH D ever grows or
   * the sheet list gains something larger than everything.
   */
  const fits = SHEET_SIZES.filter((s) => s.width <= ARCHD.width && s.height <= ARCHD.height);
  const refused = SHEET_SIZES.filter((s) => s.width > ARCHD.width || s.height > ARCHD.height);
  assert.ok(fits.length >= 2, `nothing standard fits inside the fixture (${fits.length})`);
  assert.ok(refused.length >= 1, `every standard sheet fits — the refusal path is unreachable (${refused.length})`);
  // Named, so the probe and the fixture cannot drift apart silently.
  assert.ok(fits.some((s) => s.id === "arch-c"), "ARCH C must fit — probe-pagesetup.mjs uses it");
  assert.ok(refused.some((s) => s.id === "arch-e"), "ARCH E must not fit — probe-pagesetup.mjs uses it");
});

test("⚠ the large-format fixture stays small enough to commit", () => {
  const kb = readFileSync(MULTIPAGE_ARCHD).length / 1024;
  assert.ok(kb < 200, `${kb.toFixed(0)} KB is too large to commit — keep the fixture vector-only`);
});
