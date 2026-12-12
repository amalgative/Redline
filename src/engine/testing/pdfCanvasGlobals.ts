import { Path2D, DOMMatrix, ImageData } from "@napi-rs/canvas";

/**
 * Give Node the browser globals **pdf.js 6 rasterises through**.
 *
 * ## ⚠⚠ WHAT CHANGED, AND WHY IT LOOKED LIKE OUR BUG
 *
 * pdf.js 6 builds every filled and stroked path as a **`Path2D`** — its
 * `makePathFromDrawOPS` (`legacy/build/pdf.mjs:8050`) returns one, and the
 * canvas renderer hands it straight to `ctx.fill(path)`. `Path2D` is a browser
 * global. Node has none, at any version: measured `undefined` on 26.8.1.
 *
 * ⚠ pdf.js **4 never did this** — it replayed the path with `ctx.moveTo` /
 * `lineTo` / `bezierCurveTo`, which `@napi-rs/canvas` implements as methods. So
 * every rasterising test here passed for months on a code path that stopped
 * existing.
 *
 * ▶ The symptom is `ReferenceError: Path2D is not defined` thrown from INSIDE
 * `page.render(…)`, which reads as "our fixture is broken" and is nothing of
 * the sort — 9 failures across `formSpace.fixture` and
 * `applyRedactions.forms.fixture`, both of which assert about *where pdf.js
 * draws a form field*, so the error lands nowhere near its cause.
 *
 * ## ⚠ WHY THESE COME FROM `@napi-rs/canvas` AND NOT A SHIM
 *
 * The context doing the drawing is a napi-rs one. A hand-written `Path2D`
 * would have to be understood by *that* renderer, and it would not be — the
 * class has to be the one whose instances the Rust side recognises. These are
 * the same objects, so `ctx.fill(path)` works for the same reason it does in a
 * browser.
 *
 * ⚠⚠ **Import this BEFORE the first `page.render`, and prefer importing it at
 * the top of the file.** The globals are installed as a side effect of this
 * module; a lazy `await import()` inside a test body would run after pdf.js has
 * already been handed the context in a sibling test.
 *
 * ⚠ It refuses to overwrite a global that already exists, so a real browser
 * environment (or a future Node that ships these) keeps its own.
 */
const g = globalThis as unknown as Record<string, unknown>;

for (const [name, impl] of [
  ["Path2D", Path2D],
  ["DOMMatrix", DOMMatrix],
  ["ImageData", ImageData],
] as const) {
  if (g[name] === undefined) g[name] = impl;
}

/**
 * Named export so the import cannot be dropped as unused.
 *
 * ⚠ A bare `import "./pdfCanvasGlobals.ts"` is a side-effect import, and both
 * this repo's lint rules and a tidying pass would be within their rights to
 * remove it — silently restoring the failure. Referencing this value keeps the
 * import load-bearing and visible.
 */
export const pdfCanvasGlobalsInstalled = true;
