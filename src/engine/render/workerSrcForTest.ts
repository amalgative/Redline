import { createRequire } from "node:module";

/**
 * The pdf.js worker path, for tests that run pdf.js under `node --test`.
 *
 * `PdfJsRenderer` sets `workerSrc` from `pdfjs-dist/…/pdf.worker.min.mjs?url`,
 * which Vite turns into a string at build time and `scripts/test-hooks.mjs`
 * resolves to `""` under Node. Tests that actually drive pdf.js therefore have
 * to point `workerSrc` at the real file themselves, AFTER importing the renderer
 * (it overwrites the value on import — the ordering trap the HANDOFF records).
 *
 * ⚠ This exists because the four call sites each hardcoded an ABSOLUTE path into
 * one developer's home directory. Green on that machine, and 15 tests failed on
 * every other one with "Setting up fake worker failed: Cannot find module
 * '/Users/…'" — a machine-specific failure that looks like a pdf.js problem and
 * is invisible to every gate as long as you run them where the path exists.
 *
 * ⚠ `createRequire`, not a relative `../../../node_modules/…` URL: the package
 * may be hoisted somewhere other than the repo root (a worktree symlinks
 * `node_modules`, and npm may dedupe it upward), and resolution is the only
 * thing that knows where it actually landed.
 */
/*
 * ⚠⚠ **`legacy/`, and it must MATCH the API build beside it.** 73 test files
 * import the API from `pdfjs-dist/legacy/build/pdf.mjs`; pointing the worker at
 * the non-legacy build pairs a polyfilled API with an UNPOLYFILLED worker.
 *
 * Measured 2026-09-06 on pdf.js 6.3.289 + Node 26.8.1: the mismatch produced
 * **127 `TypeError: Math.sumPrecise is not a function`** across one suite run.
 * `Math.sumPrecise` is an ES2025 proposal V8 has not shipped (`typeof` is
 * `undefined` on Node 26); the `legacy` bundles carry core-js's polyfill and the
 * modern ones do not — 14 call sites in the modern worker, 0 polyfills.
 *
 * ⚠ pdf.js swallowed every one as a `warn()`, so the suite stayed GREEN while
 * font metrics (`glyphs.map(getSize)`) and text width (`charsToGlyphs(…).width`)
 * threw on real fixture pages. A warning is not a failure and nothing was
 * counting them.
 *
 * ⚠ Harmless on 4.10.38 — that version never calls `Math.sumPrecise`, so the
 * mismatch existed for months and cost nothing. The upgrade is what gave it
 * teeth, which is why it appeared to arrive with the port.
 */
export const workerSrcForTest = (): string =>
  createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs");
