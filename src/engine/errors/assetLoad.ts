/**
 * ## When part of the app itself failed to load
 *
 * ⚠⚠ Found by the owner on 2026-09-14: New PDF showed, in red,
 * *"Setting up fake worker failed: "Failed to fetch dynamically imported module:
 * http://localhost:1430/node_modules/pdfjs-dist/…"* — pdf.js's own words, because
 * the page could no longer fetch pdf.js's worker (the dev server had been stopped
 * under it). Every document open goes through that worker, so nothing else would
 * have worked either, and nothing said to reload.
 *
 * ⚠ On a hosted web preview the same thing happens for ordinary reasons: the
 * network drops, or a new version is published while a page is open and the old
 * hashed files are gone. So the failure is recognised and replaced with a sentence
 * that says what to do, and the banner offers Reload.
 *
 * ⚠ Matched on the WORDING browsers and pdf.js use — there is no error class to
 * test. Each pattern is a measured or documented message; an unrecognised one
 * still shows unchanged, which is the safe direction to be wrong in.
 */

export const ASSET_LOAD_FAILED =
  "Part of Redline didn't load — the connection may have dropped, or a newer version was published " +
  "while this page was open. Reload to continue.";

const PATTERNS: readonly RegExp[] = [
  /Setting up fake worker failed/i, // pdf.js, wrapping any of the below
  /Failed to fetch dynamically imported module/i, // Chromium
  /error loading dynamically imported module/i, // Firefox
  /Importing a module script failed/i, // Safari / WebKit
  /ChunkLoadError|Loading chunk \S+ failed/i, // bundler chunk loaders
];

export function isAssetLoadFailure(message: string | null | undefined): boolean {
  return !!message && PATTERNS.some((p) => p.test(message));
}
