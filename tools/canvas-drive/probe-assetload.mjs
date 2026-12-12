/**
 * PROBE — when pdf.js's worker cannot be fetched, the banner says what happened in
 * words, stays up, and its Reload button brings the app back.
 *
 * ⚠⚠ **RULE 81.** The owner hit this on 2026-09-14: New PDF showed pdf.js's own
 * *"Setting up fake worker failed: "Failed to fetch dynamically imported module: …"*
 * in red, because the dev server had been stopped under the page. On a hosted web
 * preview a dropped network or a new deploy does the same.
 * `engine/errors/assetLoad.ts` recognises it; `setError` rewrites it; the banner
 * offers Reload.
 *
 * ## ⚠ The failure is REAL, not a string passed to setError
 *
 * The worker request is blocked in Chromium (`page.route(… abort)`) BEFORE a
 * reload, so the worker has never been fetched in this page — then New PDF is
 * driven through the UI, and pdf.js produces whatever it produces. A probe that
 * called `setError("Setting up fake worker failed…")` itself would pass on the
 * string it chose, not on the one the browser emits.
 *
 *   node tools/canvas-drive/probe-assetload.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

const WORKER = "**/*pdf.worker*";
/* ⚠⚠ Block BOTH ways pdf.js reaches its worker, and NOTHING else. Measured on this
   probe's first two runs:
   - In the dev server the renderer imports the worker's ADDRESS as a module
     (`pdf.worker.min.mjs?import&url`). Blocking that killed the app's boot, and
     the start screen never rendered — a setup failure, not the one under test.
   - Blocking only the Worker fetch was NOT enough: pdf.js logged "Setting up fake
     worker", imported the same file as a module (`…?import`) and SUCCEEDED — New
     PDF opened with no error. The owner's failure needed BOTH to fail, which is
     what a stopped server (or a vanished deploy) does. */
const blocked = [];
await page.route(WORKER, (route) => {
  const url = route.request().url();
  if (/[?&]url\b/.test(url)) return route.continue();
  blocked.push(url);
  return route.abort("connectionrefused");
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);

const expected = await page.evaluate(async () => (await import("/src/engine/errors/assetLoad.ts")).ASSET_LOAD_FAILED);

/* ── New PDF, with the worker unreachable ────────────────────────────────── */

const newPdf = page.getByRole("button", { name: /^New PDF/ }).first();
d.check((await newPdf.count()) > 0, "the start screen offers New PDF…");
await newPdf.click();
await page.waitForTimeout(800);
const create = page.getByRole("button", { name: "Create", exact: true }).first();
d.check((await create.count()) > 0, "the New PDF dialog opened");
await create.click();
await page.waitForTimeout(4000);

d.check(blocked.length > 0, `fixture: the worker fetch was actually blocked (${JSON.stringify(blocked)})`);

const banner = page.locator(".menubar-error").first();
const bannerText = (await banner.count()) ? ((await banner.textContent()) ?? "").trim() : "";
d.check(bannerText.length > 0, `a red banner appeared — got ${JSON.stringify(bannerText)}`);
d.check(bannerText === expected, `⚠⚠⚠ it says what happened in words — got ${JSON.stringify(bannerText)}`);

const reload = page.locator(".menubar-error-action").first();
d.check((await reload.count()) === 1 && (await reload.isVisible()), "⚠⚠ a Reload button sits beside it");
d.check(((await reload.textContent()) ?? "").trim() === "Reload", "…labelled Reload");

/* It must NOT time out like an ordinary error (6 s): the page is broken until reloaded. */
await page.waitForTimeout(7000);
d.check(
  (await page.locator(".menubar-error").count()) > 0 && (await page.locator(".menubar-error-action").count()) > 0,
  "⚠⚠ …and it is still there after 7 s — an ordinary error would have dismissed itself",
);

/* ── the way back ────────────────────────────────────────────────────────── */

await page.unroute(WORKER);
await Promise.all([page.waitForEvent("load", { timeout: 30_000 }), reload.click()]);
await page.waitForTimeout(3000);
d.check((await page.locator(".menubar-error-action").count()) === 0, "after Reload the banner is gone");

await page.getByRole("button", { name: /^New PDF/ }).first().click();
await page.waitForTimeout(800);
await page.getByRole("button", { name: "Create", exact: true }).first().click();
await page.waitForTimeout(4000);
const recovered = await page.evaluate(async () => {
  const docs = (await import("/src/state/documentsStore.ts")).useDocumentsStore.getState();
  const app = (await import("/src/state/store.ts")).useAppStore.getState();
  return { count: docs.documents.length, error: app.error };
});
d.check(recovered.error === null, `⚠⚠⚠ with the worker reachable again, New PDF works — error ${JSON.stringify(recovered.error)}`);
d.check(recovered.count >= 1, `…and a document is open (${recovered.count})`);

process.exit(await d.report("a worker that cannot load is explained, stays up, and Reload recovers"));
