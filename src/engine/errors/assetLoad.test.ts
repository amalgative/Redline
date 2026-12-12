import { test } from "node:test";
import assert from "node:assert/strict";
import { ASSET_LOAD_FAILED, isAssetLoadFailure } from "./assetLoad.ts";
import { useAppStore } from "../../state/store.ts";

test("⚠⚠⚠ the message the owner actually saw is recognised", () => {
  /* verbatim from the banner, 2026-09-14 (URL shortened only past the recognised part) */
  const seen =
    'Setting up fake worker failed: "Failed to fetch dynamically imported module: http://localhost:1430/node_modules/pdfjs-dist/build/pdf.worker.min.mjs".';
  assert.equal(isAssetLoadFailure(seen), true);
});

test("⚠ each engine's own wording for a module that could not be fetched", () => {
  for (const m of [
    "TypeError: Failed to fetch dynamically imported module: https://redline.amalgative.com/assets/index-abc.js",
    "TypeError: error loading dynamically imported module: https://redline.amalgative.com/assets/x.js",
    "TypeError: Importing a module script failed.",
    "ChunkLoadError: Loading chunk 42 failed.",
  ]) {
    assert.equal(isAssetLoadFailure(m), true, m);
  }
});

test("⚠⚠ ordinary failures are NOT rewritten — a wrong match would hide the real reason behind 'reload'", () => {
  for (const m of [
    "Invalid PDF structure.",
    "Failed to load sample.pdf",
    "Printing needs the desktop app.",
    '"Site Plan.pdf" was saved as a download, and a browser cannot open a file from your computer by its name. Use File ▸ Open… to choose it.',
    "",
  ]) {
    assert.equal(isAssetLoadFailure(m), false, JSON.stringify(m));
  }
  assert.equal(isAssetLoadFailure(null), false);
});

test("⚠⚠⚠ setError rewrites it ONCE, centrally, and offers reload — and clears the offer for the next error", () => {
  const s = useAppStore.getState();
  s.setError('Setting up fake worker failed: "Failed to fetch dynamically imported module: x"');
  assert.equal(useAppStore.getState().error, ASSET_LOAD_FAILED);
  assert.equal(useAppStore.getState().errorAction, "reload");
  s.setError("Invalid PDF structure.");
  assert.equal(useAppStore.getState().error, "Invalid PDF structure.", "an ordinary error must pass through unchanged");
  assert.equal(useAppStore.getState().errorAction, null, "a stale Reload offer survived onto an unrelated error");
  s.setError(null);
  assert.equal(useAppStore.getState().errorAction, null);
});
