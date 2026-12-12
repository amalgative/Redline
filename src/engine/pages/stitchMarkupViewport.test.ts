import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pdfToScreen, type ViewportState } from "../viewport/ViewportTransform.ts";

/**
 * §1757's markups must reach the composed sheet, and for a while none of them did.
 *
 * ⚠⚠ `stitchRaster.ts` built the viewport it hands `drawMarkup` as
 * `{ scale, tx: 0, ty: 0, rotation: 0 } as never`. `ViewportState` is
 * `{ scale, offsetX, offsetY }` — `tx`/`ty`/`rotation` are not its fields — so
 * `pdfToScreen` returned `undefined + x * scale` for every point of every
 * markup. **A canvas given NaN draws nothing and throws nothing**, so the
 * `catch` around `drawMarkup` never fired: no ink, no error, no note, and a
 * toggle labelled "Include markups in stitching result" that did nothing either
 * way.
 *
 * ✅ Measured on `:97` before the fix, with the toggle verified flipped by its
 * own rendered state and the markup fattened to 24pt so it could not be a
 * sub-pixel miss: the composed canvas was **pixel-identical** with markups on
 * and off — 0 differing pixels of 72,800.
 *
 * ⚠ **`probe-stitching.mjs` could not have seen it.** It asserts the *page* ink
 * — red and blue pixels from the PDFs — and no fixture in it has a markup inside
 * a stitching region, so the one branch `includeMarkups` guards is never taken.
 * The fixture-audit question again: what do all the fixtures have in common?
 *
 * The real guard is now `tsc`, because the annotation replaced the cast. These
 * tests exist for the two things `tsc` cannot do: prove the *mechanism* that
 * made the failure silent, and notice a cast being put back.
 */

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const RASTER = read("./stitchRaster.ts");
const TRANSFORM = read("../viewport/ViewportTransform.ts");

test("⚠⚠ a viewport missing offsetX/offsetY makes every markup coordinate NaN", () => {
  // The literal that shipped, with the cast that hid it.
  const wrong = { scale: 2, tx: 0, ty: 0, rotation: 0 } as unknown as ViewportState;
  const p = pdfToScreen(wrong, 792, 100, 200);
  assert.ok(Number.isNaN(p.x), "x should be NaN — this is what drew nothing");
  assert.ok(Number.isNaN(p.y), "y should be NaN");

  // And the shape that works, so this test pins the fix rather than the bug.
  const right: ViewportState = { scale: 2, offsetX: 0, offsetY: 0 };
  const q = pdfToScreen(right, 792, 100, 200);
  assert.deepEqual(q, { x: 200, y: (792 - 200) * 2 });
});

/** The keys of the `ViewportState` interface, read from its declaration. */
function viewportStateKeys(): string[] {
  const at = TRANSFORM.indexOf("export interface ViewportState");
  assert.notEqual(at, -1, "ViewportState not found");
  const open = TRANSFORM.indexOf("{", at);
  const close = TRANSFORM.indexOf("}", open);
  assert.ok(close > open, "ViewportState has no body");
  const body = TRANSFORM.slice(open + 1, close);
  return [...new Set([...body.matchAll(/^\s*(\w+)\s*[?:]/gm)].map((m) => m[1]))].sort();
}

/** The keys of the object literal `stitchRaster.ts` annotates as a ViewportState. */
function rasterViewportKeys(): string[] {
  const m = /const\s+vp\s*:\s*ViewportState\s*=\s*\{([^}]*)\}/.exec(RASTER);
  assert.ok(m, "stitchRaster.ts no longer builds a `const vp: ViewportState = {…}`");
  return [...new Set([...m[1].matchAll(/(\w+)\s*:/g)].map((x) => x[1]))].sort();
}

test("the parse finds both key sets — neither is vacuously empty", () => {
  assert.deepEqual(viewportStateKeys(), ["offsetX", "offsetY", "scale"]);
  assert.ok(rasterViewportKeys().length >= 1, `raster vp keys: ${rasterViewportKeys().join(", ")}`);
});

test("⚠ stitchRaster's markup viewport carries every ViewportState field", () => {
  const missing = viewportStateKeys().filter((k) => !rasterViewportKeys().includes(k));
  assert.deepEqual(
    missing,
    [],
    `${missing.join(", ")} missing from the viewport handed to drawMarkup — ` +
      `pdfToScreen would return NaN and every §1757 markup would vanish silently.`,
  );
});

test("⚠⚠ and it is not cast away from the type that checks it", () => {
  // The cast is the whole reason the compiler could not see the original bug.
  // `as never` / `as any` / `as unknown as` at this call site would put the
  // guard back to sleep, and nothing else in the repo would notice.
  const at = RASTER.indexOf("const vp");
  assert.notEqual(at, -1, "no viewport literal in stitchRaster.ts");
  const line = RASTER.slice(at, RASTER.indexOf("\n", RASTER.indexOf("}", at)));
  assert.doesNotMatch(
    line,
    /\bas\s+(never|any|unknown)\b/,
    "the markup viewport is type-erased again — tsc is the real guard here and this turns it off",
  );
});
