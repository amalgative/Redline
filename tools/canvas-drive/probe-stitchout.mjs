/**
 * PROBE — the final stitched drawing (§279, §1757): "Create Stitched Drawing" in the Stitching
 * panel opens ONE new document holding both sheets, with the markups flattened and the scale
 * carried.
 *
 * The oracle is INK on the NEW document's own raster, by colour: `sample.pdf` draws page 1 in
 * red (`0.85 0.23 0.2`) and page 2 in blue (`0.2 0.45 0.85`), so one sheet holding BOTH is the
 * stitch. A green markup inside page 1's region must arrive in the RASTER — content, not a
 * markup (§1757 "flatten") — and a HIDDEN magenta one must not arrive at all.
 *
 *   node tools/canvas-drive/probe-stitchout.mjs      (see README.md for setup)
 */
import { open, PAGE_2 } from "./drive.mjs";

const d = await open();
d.check(await d.openPanel("Stitching"), "the Stitching panel opened");

/* ── two sheets, regions and matchlines, as probe-stitching draws them ────── */

await d.page.getByRole("button", { name: "Add Region" }).click();
await d.page.waitForTimeout(400);
await d.dragCanonical(40, 120, 570, 700);
await d.page.waitForTimeout(1200);
await d.page.getByRole("button", { name: "Add Matchline" }).click();
await d.page.waitForTimeout(400);
await d.dragCanonical(570, 120, 570, 700);
await d.page.waitForTimeout(1200);

// Markups on page 1, inside its region: one visible (green), one HIDDEN (magenta).
const sourceId = await d.page.evaluate(() => {
  const a = window.__amed;
  const id = a.documents.getState().activeDocId;
  const base = { page: 0, layerId: null, author: "probe", createdAt: 0, strokeWidth: 3, strokeOpacity: 1, fillOpacity: 1, lineStyle: "solid" };
  a.scene.getState().addMarkup(id, { ...base, id: "probe-green", type: "rectangle", x: 300, y: 300, width: 100, height: 100, strokeColor: "#00c000", fillColor: "#00c000", subject: "Green" });
  a.scene.getState().addMarkup(id, { ...base, id: "probe-hidden", type: "rectangle", x: 100, y: 300, width: 100, height: 100, strokeColor: "#ff00ff", fillColor: "#ff00ff", subject: "Hidden", hidden: true });
  // One scale on every sheet, so it can be carried.
  a.calibration.getState().setDefault(id, { scaleX: 0.25, scaleY: 0.25, isAnisotropic: false, unit: "foot" });
  return id;
});
d.check(!!sourceId, "the source document is open");

await d.page.getByRole("button", { name: "Next page" }).click();
await d.page.waitForTimeout(2500);
await d.page.getByRole("button", { name: "Add Region" }).click();
await d.page.waitForTimeout(400);
await d.dragCanonical(40, 60, 750, 550, { size: PAGE_2 });
await d.page.waitForTimeout(1200);
await d.page.getByRole("button", { name: "Add Matchline" }).click();
await d.page.waitForTimeout(400);
// Same direction and length as page 1's (580) — `alignMatchlines` joins start to start.
await d.dragCanonical(40, 10, 40, 590, { size: PAGE_2 });
await d.page.waitForTimeout(1200);

for (const p of ["PAGE 1", "PAGE 2"]) {
  const row = d.page.locator(".pnl-stitching button").filter({ hasText: p }).first();
  if (await row.count()) {
    await row.click();
    await d.page.waitForTimeout(400);
  }
}
const matchTo = d.page.locator('select[aria-label^="Match "]').first();
const options = await matchTo.locator("option").evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
d.check(options.length > 0, `the Match-to dropdown offers the other sheet's matchline (${options.length})`);
if (options.length) await matchTo.selectOption(options[0]);
await d.page.waitForTimeout(1500);
// ⚠ Placement is proved POSITIVELY further down — page 2's blue ink on the stitched sheet — and
// by the panel's report naming nothing left out; an absence check here could pass on any text.

/* ── the button ───────────────────────────────────────────────────────────── */

const create = d.page.locator("[data-stitch-create]");
d.check((await create.count()) === 1 && (await create.isVisible()) && (await create.isEnabled()), "Create Stitched Drawing is there and enabled");
const onTop = await create.evaluate((el) => {
  const b = el.getBoundingClientRect();
  const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  return t === el || el.contains(t);
});
d.check(onTop, "…and on top, so a click reaches it");

const before = await d.page.evaluate(() => window.__amed.documents.getState().documents.length);
await create.click();
const made = d.page.locator("[data-stitch-made]");
await made.waitFor({ timeout: 60000 }).catch(() => {});
const madeText = (await made.count()) ? await made.innerText() : "";
d.check(/^Opened sample \(stitched\)\.pdf\./.test(madeText), `the panel says what it opened (${JSON.stringify(madeText)})`);
// ⚠ EXACTLY that sentence and nothing after it — every left-out sheet, uncarried scale or
// oversize page adds a sentence. An absence pattern passed on "" while the report was vanishing.
d.check(madeText === "Opened sample (stitched).pdf.", `…and nothing else: no sheet left out, no scale uncarried (${JSON.stringify(madeText)})`);
await d.page.waitForTimeout(4000);

const after = await d.page.evaluate((src) => {
  const a = window.__amed;
  const s = a.documents.getState();
  const id = s.activeDocId;
  const doc = s.documents.find((x) => x.id === id);
  const rt = a.registry.get(id);
  const dc = a.calibration.getState().ofDoc(id);
  return {
    count: s.documents.length,
    isNew: id !== src,
    name: doc?.name,
    pages: rt?.renderer.pageCount(),
    markups: a.scene.getState().scenes?.[id]?.markups?.length ?? null,
    cal: dc?.pages?.[0] ?? null,
    srcStill: !!s.documents.find((x) => x.id === src),
  };
}, sourceId);
d.check(after.count === before + 1 && after.isNew, `a NEW document opened and is active (${before} → ${after.count})`);
d.check(after.srcStill, "…and the source document is untouched and still open");
d.check(after.name === "sample (stitched).pdf", `…named for its source (${after.name})`);
d.check(after.pages === 1, `…holding ONE sheet (${after.pages} page)`);
d.check(after.markups === 0 || after.markups === null, `…with no live markups — they were flattened (${after.markups})`);
d.check(after.cal?.scaleX === 0.25 && after.cal?.unit === "foot", `…and the sheets' scale was carried to it (${JSON.stringify(after.cal)})`);

const ink = await d.onLayers(({ w, h, raster, markup }) => {
  let red = 0, blue = 0, green = 0, magenta = 0, markupGreen = 0;
  for (let i = 0; i < w * h * 4; i += 4) {
    const [r, g, b] = [raster[i], raster[i + 1], raster[i + 2]];
    if (r > 180 && g < 110 && b < 100) red++;
    else if (b > 150 && r < 130 && b - r > 60 && b - g > 40) blue++;
    else if (g > 150 && r < 80 && b < 80) green++;
    else if (r > 200 && b > 200 && g < 80) magenta++;
    if (markup[i + 3] > 100 && markup[i + 1] > 150 && markup[i] < 80 && markup[i + 2] < 80) markupGreen++;
  }
  return { red, blue, green, magenta, markupGreen };
});
d.check(ink && ink.red > 200, `page 1's red ink is on the stitched sheet (${ink?.red} px)`);
d.check(ink && ink.blue > 200, `⚠⚠ …AND page 2's blue — both sheets on one page (${ink?.blue} px)`);
d.check(ink && ink.green > 500, `the visible markup is IN the drawing's raster — flattened, §1757 (${ink?.green} px)`);
d.check(ink && ink.markupGreen === 0, `…not drawn as a live markup on top (${ink?.markupGreen} px)`);
d.check(ink && ink.magenta === 0, `⚠ the HIDDEN markup did not arrive — ink cannot be hidden again (${ink?.magenta} px)`);

process.exit(await d.report("Stitched drawing — one new document, both sheets, markups flattened, scale carried"));
