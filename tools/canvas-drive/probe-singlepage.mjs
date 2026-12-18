/**
 * PROBE — single-page view shows the page it SAYS it shows.
 *
 * ⛔⛔ Every release from 0.7.1 to 0.7.4 drew PAGE 1's picture, and page 1's markups, on every
 * page of every document in single-page view — the default. The status bar, the tools and the
 * text all followed the real page; only what was DRAWN was wrong. (`pageLayout.ts`'s
 * `layoutOneSheet` says how.) No probe saw it for six weeks, because every probe that looked
 * at the sheet looked at page 1, where "page 0's picture" is the right picture.
 *
 * The oracle is INK. `sample.pdf` draws page 1 in red and page 2 in blue, so a page that says
 * 2 and shows red is this defect and nothing else; and a markup has a colour of its own, so
 * "page 2's markup is drawn on page 2 and page 1's is not" is a pixel fact too.
 *
 *   node tools/canvas-drive/probe-singlepage.mjs      (see README.md for setup)
 */
import { open, PAGE_2 } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

const ink = () =>
  d.onLayers(({ w, h, raster, markup }) => {
    let red = 0, blue = 0, green = 0, magenta = 0;
    for (let i = 0; i < w * h * 4; i += 4) {
      if (raster[i] > 180 && raster[i + 1] < 110 && raster[i + 2] < 100) red++;
      if (raster[i + 2] > 150 && raster[i] < 130 && raster[i + 2] - raster[i] > 60) blue++;
      if (markup[i + 3] > 60 && markup[i + 1] > 150 && markup[i] < 80 && markup[i + 2] < 80) green++;
      if (markup[i + 3] > 60 && markup[i] > 200 && markup[i + 2] > 200 && markup[i + 1] < 80) magenta++;
    }
    return { red, blue, green, magenta };
  });
const label = () => page.evaluate(() => document.querySelector('[aria-label="Page number (click to edit)"]')?.textContent?.trim() ?? null);
const hasPage = (lbl, n, total) => typeof lbl === "string" && new RegExp(`(?:^Page\\s+|\\()${n}/${total}(?:\\)|$)`).test(lbl);
const mode = await page.evaluate(() => window.__amed.settings.getState().settings.behavior.pageViewMode);
d.check(mode === "single", `the view is single-page — the default (${mode})`);

// A magenta markup on page 1 and a green one on page 2.
await page.evaluate(() => {
  const a = window.__amed;
  const id = a.documents.getState().activeDocId;
  const base = { layerId: null, author: "probe", createdAt: 0, type: "rectangle", width: 120, height: 80, strokeWidth: 4, strokeOpacity: 1, fillOpacity: 1, lineStyle: "solid" };
  a.scene.getState().addMarkup(id, { ...base, id: "p1", page: 0, x: 380, y: 560, strokeColor: "#ff00ff", fillColor: "#ff00ff", subject: "One" });
  a.scene.getState().addMarkup(id, { ...base, id: "p2", page: 1, x: 420, y: 330, strokeColor: "#00c000", fillColor: "#00c000", subject: "Two" });
});
await page.waitForTimeout(900);

const one = await ink();
d.check(one.red > 2000 && one.blue === 0, `page 1 shows page 1's RED ink (${one.red} red, ${one.blue} blue)`);
d.check(one.magenta > 2000 && one.green === 0, `…and page 1's markup, not page 2's (${one.magenta} magenta, ${one.green} green)`);

await page.getByRole("button", { name: "Next page" }).click();
await page.waitForTimeout(3000);
const two = await ink();
d.check(hasPage(await label(), 2, 10), "the status bar says page 2");
d.check(two.blue > 2000 && two.red === 0, `⛔⛔ page 2 shows page 2's BLUE ink — for four releases it showed page 1's red (${two.blue} blue, ${two.red} red)`);
d.check(two.green > 2000, `⛔ page 2's own markup is drawn (${two.green} green px)`);
d.check(two.magenta === 0, `⛔ …and page 1's markup is NOT drawn on page 2 (${two.magenta} magenta px)`);

// Drawing on page 2 with a real drag lands on page 2, where it was dragged.
await page.evaluate(async () => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  useSceneStore.getState().setActiveTool("rectangle");
});
await page.waitForTimeout(300);
await d.dragCanonical(100, 100, 260, 220, { size: PAGE_2 });
await page.waitForTimeout(1200);
const drawn = await page.evaluate(() => {
  const a = window.__amed;
  const id = a.documents.getState().activeDocId;
  const m = a.scene.getState().scenes[id].markups.find((x) => x.id !== "p1" && x.id !== "p2");
  return m ? { page: m.page, x: Math.round(m.x), y: Math.round(m.y), w: Math.round(m.width), h: Math.round(m.height) } : null;
});
d.check(drawn && drawn.page === 1, `a rectangle dragged on page 2 is a markup ON page 2 (${JSON.stringify(drawn)})`);
d.check(drawn && Math.abs(drawn.x - 100) <= 3 && Math.abs(drawn.y - 100) <= 3 && Math.abs(drawn.w - 160) <= 4 && Math.abs(drawn.h - 120) <= 4, `…where it was dragged (${JSON.stringify(drawn)})`);

await page.getByRole("button", { name: "Last page" }).click();
await page.waitForTimeout(3000);
const ten = await ink();
d.check(hasPage(await label(), 10, 10), "the status bar says page 10");
// ⚠ Page 10 has some red of its own, so "no red" is the wrong question; "not page 1's picture"
// is the right one — page 1 and page 10 are the same SIZE, so the defect drew page 1 there
// pixel for pixel (9472 red px on both), which is also why it was the hardest page to notice.
d.check(Math.abs(ten.red - one.red) > 1000 && ten.blue === 0, `page 10 does not show page 1's picture (${ten.red} red px against page 1's ${one.red})`);
d.check(ten.green === 0 && ten.magenta === 0, `…nor anybody else's markups (${JSON.stringify(ten)})`);

await page.getByRole("button", { name: "First page" }).click();
await page.waitForTimeout(3000);
const back = await ink();
d.check(back.red > 2000 && back.magenta > 2000 && back.green === 0, `back on page 1: its ink and its markup again (${JSON.stringify(back)})`);

/* ── the moment BETWEEN pages: the picture and its markups change TOGETHER ─── */

/*
 * The page number moves the instant a page is asked for; its raster arrives a render later.
 * In that window the viewport must still show the OLD page whole — its picture AND its
 * markups — not the old picture under the new page's markups. Rendering is slowed here so
 * the window is two seconds wide instead of a few milliseconds, and page 3 has never been
 * shown, so it is not in the raster cache and really has to be rendered.
 */
await page.evaluate(() => {
  const a = window.__amed;
  const id = a.documents.getState().activeDocId;
  const r = a.registry.get(id).renderer;
  const real = r.renderPage.bind(r);
  r.renderPage = (...args) => new Promise((res) => setTimeout(res, 2200)).then(() => real(...args));
  window.__restoreRender = () => { r.renderPage = real; };
  // A GREEN markup on page 3, so "page 3 arrived" is something SEEN rather than the absence
  // of page 1 — a blank sheet would pass an absence check just as well.
  // ⚠ Page 3 is a 1728 × 2592 sheet and y runs UP from the bottom, so y: 2172 is 300 pt below
  // its TOP — the corner that is in view. At y: 300 it sat off-screen and the check read 0.
  a.scene.getState().addMarkup(id, { layerId: null, author: "probe", createdAt: 0, type: "rectangle", width: 120, height: 80, strokeWidth: 4, strokeOpacity: 1, fillOpacity: 1, lineStyle: "solid", id: "p3", page: 2, x: 300, y: 2172, strokeColor: "#00c000", fillColor: "#00c000", subject: "Three" });
  a.documents.getState().setCurrentPage(id, 2); // page 3 — what the status bar's buttons call
});
await page.waitForTimeout(500);
// ⚠⚠ FORCE a redraw inside the window — a selection change repaints the markups, a zoom step
// repaints the picture. Without this the check proved nothing: nothing repaints on its own
// between the page change and the raster arriving, so the old pixels simply sat there, and a
// mutant that numbered the sheet by the REQUESTED page passed. Zooming or clicking while a big
// sheet renders is what a person does, and it is the only way the wrong pairing gets drawn.
await page.evaluate(() => {
  const a = window.__amed;
  const id = a.documents.getState().activeDocId;
  a.scene.getState().setSelection(id, ["p1"]);
  a.scene.getState().setSelection(id, []);
});
await page.getByRole("button", { name: "Zoom in" }).first().click();
await page.waitForTimeout(400);
const between = await ink();
d.check(hasPage(await label(), 3, 10), "the page number has moved to 3 while page 3 is still rendering");
d.check(between.red > 2000 && between.magenta > 2000 && between.green === 0, `⚠⚠ …and the screen still shows page 1 WHOLE — its picture with its own markup — not page 1's picture under page 3's markups (${JSON.stringify(between)})`);
await page.waitForTimeout(3500);
const three = await ink();
d.check(three.green > 2000 && three.magenta === 0 && three.red < 500, `then page 3 arrives, picture and markups together — its own green markup, none of page 1 (${JSON.stringify(three)})`);
await page.evaluate(() => window.__restoreRender());

process.exit(await d.report("Single-page view — the page it says is the page it shows"));
