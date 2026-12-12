/**
 * PROBE — an open web tab learns that a newer version has been deployed, and
 * offers Reload.
 *
 * ⚠⚠ **RULE 81.** The owner, 2026-09-14: could browsers be told that a new version has been uploaded — a tab left open kept
 * running what it loaded. `src/ipc/webUpdate.ts` watches for a new entry script.
 *
 * Two halves, because the dev server cannot show the second:
 *   1. The BANNER, on the dev server: the notice, its Reload button in the accent
 *      colour (not danger), that it does not time out, and that dismissing it
 *      clears it.
 *   2. THE WIRING, on a BUILT page: `dist/` served over HTTP, the served
 *      index.html changed underneath the open tab to name a different entry — a
 *      deploy — and the tab brought back into view. The real `main.tsx` watch has
 *      to notice. ⚠ The dev server's entry is `src/main.tsx`, so the watch is a
 *      deliberate no-op there and half 1 alone would prove nothing about it.
 * ⚠ Half 2 needs a CURRENT `npm run build`; it refuses rather than drive a stale one.
 *
 *   npm run build && node --import tsx tools/canvas-drive/probe-webupdate.mjs   (see README.md)
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { statSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DIST = join(ROOT, "dist");
const NOTICE = "A new version of Amalgative Redline is available.";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

/* ── 1. the banner ─────────────────────────────────────────────────────────── */

await page.evaluate(async (notice) => {
  (await import("/src/state/store.ts")).useAppStore.getState().setNotice(notice, "reload");
}, NOTICE);
await page.waitForTimeout(400);
const text = page.locator(".menubar-notice", { hasText: NOTICE }).first();
const reload = page.locator(".menubar-notice-action", { hasText: /^Reload$/ }).first();
d.check((await text.count()) === 1 && (await text.isVisible()), "the notice is showing");
d.check((await reload.count()) === 1 && (await reload.isVisible()), "⚠⚠ …with a visible Reload button");
const colours = await page.evaluate(() => {
  const r = document.querySelector(".menubar-notice-action");
  const probe = document.createElement("span");
  probe.style.color = "var(--danger)";
  document.body.appendChild(probe);
  const danger = getComputedStyle(probe).color;
  probe.style.color = "var(--accent)";
  const accent = getComputedStyle(probe).color;
  probe.remove();
  return { button: r ? getComputedStyle(r).color : null, danger, accent };
});
d.check(colours.button === colours.accent && colours.button !== colours.danger, `⚠ Reload is in the accent colour, not danger — nothing failed (${JSON.stringify(colours)})`);
const hit = await reload.evaluate((el) => {
  const b = el.getBoundingClientRect();
  const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  return top === el || el.contains(top);
});
d.check(hit, "…and it is on top, so a click reaches it");
await page.waitForTimeout(13_000);
d.check(await reload.isVisible(), "⚠⚠ it does NOT time out after 12 s like an ordinary notice");
/* ⚠ Only if it is still there: a build where it timed out has already failed above,
   and a click on nothing would throw before half 2 could run. */
if (await text.isVisible()) await text.click();
else await page.evaluate(async () => (await import("/src/state/store.ts")).useAppStore.getState().setNotice(null));
await page.waitForTimeout(400);
d.check((await page.locator(".menubar-notice-action").count()) === 0, "clicking the sentence dismisses it, Reload and all");

/* ── 2. the wiring, on a built page ───────────────────────────────────────── */

const builtAt = (() => {
  try {
    return statSync(join(DIST, "index.html")).mtimeMs;
  } catch {
    return 0;
  }
})();
const srcAt = Math.max(...["src/ipc/webUpdate.ts", "src/main.tsx", "src/ui/MenuBar.tsx"].map((f) => statSync(join(ROOT, f)).mtimeMs));
d.check(builtAt > srcAt, `fixture: dist/ is newer than the code under test (run npm run build) — built ${new Date(builtAt).toISOString()}`);

if (builtAt > srcAt) {
  const realIndex = await readFile(join(DIST, "index.html"), "utf8");
  const entry = /<script type="module"[^>]*src="(\/assets\/[^"]+\.js)"/.exec(realIndex)?.[1];
  d.check(!!entry, `fixture: the built index names a hashed entry (${entry})`);
  const FAKE = "/assets/index-PROBEDEPLOY.js";
  let served = realIndex;
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".json": "application/json", ".pdf": "application/pdf" };
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path === "/" || path === "/index.html") {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-cache" });
      return res.end(served);
    }
    const file = join(DIST, path === FAKE ? entry : path);
    try {
      if (!(await stat(file)).isFile()) throw new Error();
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
      res.end(await readFile(file));
    } catch {
      res.writeHead(404);
      res.end();
    }
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}/`;

  /* ⚠ A new CONTEXT (its own origin storage, none of drive.mjs's init scripts):
     Playwright refuses `newPage()` on the context `browser.newPage()` made. */
  const built = await page.context().browser().newPage({ viewport: { width: 1600, height: 1000 } });
  const builtErrors = [];
  built.on("pageerror", (e) => builtErrors.push(e.message));
  await built.goto(base, { waitUntil: "domcontentloaded" });
  await built.waitForTimeout(2500);
  const scroller = built.locator(".eula-scroll");
  if (await scroller.count()) {
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await built.locator("input[type=checkbox]").first().check();
    await built.getByRole("button", { name: /agree and continue/i }).click();
    await scroller.waitFor({ state: "detached", timeout: 10_000 });
  }
  await built.waitForTimeout(800);
  d.check((await built.locator(".menubar").count()) === 1, "fixture: the BUILT app is running (menu bar present)");

  const bringBack = () =>
    built.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await bringBack();
  await built.waitForTimeout(1200);
  d.check((await built.locator(".menubar-notice-action").count()) === 0, "THE CONTROL — with nothing deployed, coming back to the tab offers nothing");

  served = realIndex.replace(entry, FAKE); // a deploy
  await bringBack();
  await built.waitForTimeout(1500);
  const builtText = built.locator(".menubar-notice", { hasText: NOTICE }).first();
  const builtReload = built.locator(".menubar-notice-action").first();
  d.check((await builtText.count()) === 1 && (await builtReload.isVisible()), "⚠⚠⚠ after a deploy, returning to the open tab offers the new version with Reload");

  await builtReload.click();
  await built.waitForLoadState("domcontentloaded");
  await built.waitForTimeout(2500);
  const nowRunning = await built.evaluate(() => document.querySelector('script[type="module"][src]')?.getAttribute("src"));
  d.check(nowRunning === FAKE, `⚠⚠ Reload loads the deployed version (running ${nowRunning})`);
  d.check((await built.locator(".menubar-notice-action").count()) === 0, "…and, now current, is not offered it again");
  d.check(builtErrors.length === 0, `the built page threw nothing (${JSON.stringify(builtErrors)})`);
  server.close();
}

process.exit(await d.report("an open web tab is told about a newer deploy and offered Reload"));
