/**
 * PROBE — in a browser, File ▸ Open Recent reopens a document SAVED in the browser
 * — from the copy the save kept, markups included — and says so in words when it
 * cannot, without storing a web page as the document's PDF.
 *
 * ⚠⚠ **RULE 81.** 2026-09-14, web preview. A browser save records the DOWNLOAD's
 * name in Open Recent as if it were a path; Open Recent then fetched that name from
 * the web server. A static host answered 404 ("Failed to load"); the dev server
 * answered its own index.html with 200, which was stored AS the document's PDF copy
 * before pdf.js failed on it. `src/ipc/browserOpen.ts` reopens the saved copy.
 *
 * ## Why the markup matters
 *
 * A reopened PDF with no markups would pass "a document opened". The rectangle
 * drawn BEFORE the save must come back — which only the stored copy can deliver:
 * the server has never seen this document at all.
 *
 *   node tools/canvas-drive/probe-openrecent.mjs   (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(1200);

async function chooseMenu(top, label) {
  await page.getByRole("button", { name: top, exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.getByRole("menuitem", { name: label }).first();
  if (!(await item.count())) {
    await page.keyboard.press("Escape");
    return false;
  }
  await item.click();
  await page.waitForTimeout(600);
  return true;
}

const state = () =>
  page.evaluate(async () => {
    const docs = (await import("/src/state/documentsStore.ts")).useDocumentsStore.getState();
    const scenes = (await import("/src/state/sceneStore.ts")).useSceneStore.getState();
    const recent = (await import("/src/state/recentFilesStore.ts")).useRecentFilesStore.getState();
    const active = docs.documents.find((x) => x.id === docs.activeDocId);
    const app = (await import("/src/state/store.ts")).useAppStore.getState();
    return {
      count: docs.documents.length,
      activeName: active?.name ?? null,
      activeMarkups: active ? (scenes.scenes[active.id]?.markups?.length ?? 0) : 0,
      recent: recent.recent.map((r) => ({ path: r.path, name: r.name })),
      error: app.error ?? null,
    };
  });

/* ── draw, then Save As — a real browser save, captured rather than downloaded ── */

d.check(await d.arm("Rectangle", { group: /^Draw/ }), "the Rectangle tool armed");
await d.dragCanonical(120, 240, 320, 360, { size: PAGE });
await page.waitForTimeout(700);
const before = await state();
d.check(before.activeMarkups > 0, `fixture: the sheet carries a markup before the save (${before.activeMarkups})`);

await page.evaluate(() => {
  window.__downloads = [];
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      window.__downloads.push(this.download);
      return;
    }
    return realClick.apply(this, arguments);
  };
});
d.check(await chooseMenu("File", /^Save As/), "File ▸ Save As… resolved");
await page.waitForTimeout(4500);

const downloads = await page.evaluate(() => window.__downloads);
d.check(downloads.length === 1, `the save produced one download (${JSON.stringify(downloads)})`);
const saved = await state();
const entry = saved.recent.find((r) => r.name === downloads[0]);
d.check(!!entry, `Open Recent lists the saved document — recent ${JSON.stringify(saved.recent)}`);

const copy = entry
  ? await page.evaluate(async (p) => {
      const c = await import("/src/ipc/commands.ts");
      const side = await c.sidecarPath(p);
      return { side, hasPdf: (await c.amedLoadPdf(side)) !== null, hasDoc: (await c.amedLoadDoc(side)) !== null };
    }, entry.path)
  : null;
d.check(!!copy?.hasPdf && !!copy?.hasDoc, `the save kept a PDF copy AND markups in browser storage — ${JSON.stringify(copy)}`);

/* ── close first so Open Recent reopens rather than deduplicating the active tab ─ */
if (entry) {
  const tab = page.locator(".dv-default-tab").filter({ hasText: /\.pdf$/i }).first();
  if (await tab.count()) await tab.locator(".dv-default-tab-action").first().click();
  else await page.locator(".dv-default-tab-action").first().click();
  await page.waitForTimeout(400);
  const discard = page.locator(".modal button", { hasText: /^Discard$/ }).first();
  if (await discard.isVisible().catch(() => false)) await discard.click();
  await page.waitForTimeout(600);
}
const afterClose = await state();

/* ── Open Recent ▸ that document ─────────────────────────────────────────── */

if (entry) {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.waitForTimeout(300);
  await page
    .locator(".menu-parent")
    .filter({ has: page.locator(".menu-label", { hasText: /^Open Recent$/ }) })
    .first()
    .hover();
  await page.waitForTimeout(350);
  await page
    .locator(".menu-submenu .menu-item")
    .filter({ has: page.locator(".menu-label", { hasText: entry.name }) })
    .first()
    .click();
  await page.waitForTimeout(3500);
}
const reopened = await state();
d.check(reopened.error === null, `⚠⚠ no error — got ${JSON.stringify(reopened.error)}`);
d.check(reopened.count === afterClose.count + 1, `⚠⚠⚠ Open Recent OPENED a document (${afterClose.count} → ${reopened.count})`);
d.check(
  reopened.activeMarkups === before.activeMarkups,
  `⚠⚠⚠ …and it is the SAVED copy: its markups came back (${reopened.activeMarkups} of ${before.activeMarkups}) — the server never had this document`,
);

/* ── a recent entry with nothing behind it ───────────────────────────────── */

const GHOST = "Never Saved Here.pdf";
await page.evaluate(async (name) => {
  (await import("/src/state/recentFilesStore.ts")).useRecentFilesStore.getState().record({ path: name, name });
}, GHOST);
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page
  .locator(".menu-parent")
  .filter({ has: page.locator(".menu-label", { hasText: /^Open Recent$/ }) })
  .first()
  .hover();
await page.waitForTimeout(350);
await page
  .locator(".menu-submenu .menu-item")
  .filter({ has: page.locator(".menu-label", { hasText: GHOST }) })
  .first()
  .click();
await page.waitForTimeout(3000);
const ghost = await state();
d.check(ghost.count === reopened.count, "the ghost entry opened nothing");
d.check(
  typeof ghost.error === "string" && /was saved as a download/.test(ghost.error) && /File ▸ Open/.test(ghost.error),
  `⚠⚠ …and SAYS why, naming File ▸ Open — got ${JSON.stringify(ghost.error)}`,
);
const stored = await page.evaluate(async (name) => {
  const c = await import("/src/ipc/commands.ts");
  return await c.amedLoadPdf(await c.sidecarPath(name));
}, GHOST);
d.check(stored === null, `⚠⚠⚠ nothing was stored as its PDF copy — the dev server's index.html used to be (${JSON.stringify(stored)?.slice(0, 60)})`);

process.exit(await d.report("Open Recent reopens a browser-saved document from its stored copy, and explains when it cannot"));
