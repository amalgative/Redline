/**
 * PROBE — **a callout at WIDTH 0 draws no outline and no leader; with its outline
 * OFF it keeps its leader; and in both it keeps its FILL — on screen, and in the
 * flattened PDF.** Owner, 2026-09-28.
 *
 * ## What was reported, and what was actually wrong
 *
 * 2026-09-27, capturing the amalgative.com hero: *"a Callout with no outline
 * paints no fill either."* ⚠⚠ **Measured, that was false** — the markup layer
 * was opaque inside the box with the outline on AND off; it was a WHITE fill on
 * white paper with nothing drawing its edge. What was wrong sat beside it:
 *
 *  - **Width 0 drew a HAIRLINE.** `drawMarkup` clamps every line to ≥ 0.5 px,
 *    and a PDF `0 w` is the thinnest line the device can make, so "0" showed and
 *    PRINTED. `Feature_list.md` §1783: *"A setting of 0 effectively renders the
 *    line invisible."* The leader is drawn at the same width, so it too.
 *  - The Properties bar said *"None = no box"*, which is what made a missing
 *    fill look like the specified behaviour.
 *
 * ## ⚠⚠ THE ORACLE IS COLOUR, ON TWO LAYERS
 *
 * Outline RED, leader BLUE, fill GREEN — so "no outline" cannot be satisfied by
 * a fill that happens to cover the edge, and "fill kept" cannot be satisfied by
 * an outline. Read first on the MARKUP layer (the screen), then — after Document
 * ▸ Flatten Markups… — on the RASTER layer, which is pdf.js drawing the PDF the
 * real exporter just baked. ⚠ A flatten that dropped the markups would read as
 * "no hairline" too, so the flattened CONTROL must show red and blue, and every
 * callout its green.
 *
 * ⚠ Width 0 is set through the app's store, not the Properties bar, because the
 * bar's minimum is 0.25 pt: a zero arrives from an imported file or a patch,
 * never from that control. The outline-off case IS driven through the bar.
 *
 *   node tools/canvas-drive/probe-calloutborder.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;
await page.waitForTimeout(800);

/** Three callouts, one per row: the CONTROL, width 0, and outline off. */
/**
 * ⚠ Placed on CLEAN PAPER, and that is load-bearing. `sample.pdf` has its own
 * RED ink — a page border, "PAGE 1", a rectangle — and the first run put B over
 * "PAGE 1" and C's band across the rectangle, so the flattened raster read red
 * where no markup drew any. The raster is measured BEFORE the flatten as well
 * (below), so a row that lands on page ink fails as a setup fault, not as a
 * hairline.
 */
const ROWS = [
  { key: "A", tip: { x: 70, y: 650 }, box: { x: 260, y: 700, w: 170, h: 50 } },
  { key: "B", tip: { x: 70, y: 520 }, box: { x: 260, y: 565, w: 170, h: 50 } },
  { key: "C", tip: { x: 60, y: 40 }, box: { x: 300, y: 60, w: 170, h: 50 } },
];

const store = (fn, arg) => page.evaluate(fn, arg);
const markups = () =>
  store(() => {
    const a = window.__amed;
    return a.scene.getState().scenes[a.documents.getState().activeDocId]?.markups ?? [];
  });
const patch = (id, p) =>
  store(({ id, p }) => {
    const a = window.__amed;
    const docId = a.documents.getState().activeDocId;
    const m = a.scene.getState().scenes[docId].markups.find((x) => x.id === id);
    a.scene.getState().replaceMarkup(docId, { ...m, ...p });
  }, { id, p });

// ── draw the three, with the Callout TOOL ──────────────────────────────────
for (const r of ROWS) {
  // ⚠ Re-armed per callout: finishing one's text hands the pointer back to Select.
  d.check(await d.arm("Callout", { group: /^Annotate/ }), `the Callout tool armed for ${r.key}`);
  await page.waitForTimeout(250);
  await d.clickCanonical(r.tip.x, r.tip.y);
  await page.waitForTimeout(250);
  await d.doubleClickCanonical(r.box.x + r.box.w / 2, r.box.y + r.box.h / 2);
  await page.waitForTimeout(600);
  await page.keyboard.type(r.key);
  await page.keyboard.press("Control+Enter");
  await page.waitForTimeout(500);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
}
await page.waitForTimeout(300);

const drawn = (await markups()).filter((m) => m.type === "callout");
d.check(drawn.length === 3, `three callouts drawn with the tool (${drawn.length})`);
if (drawn.length !== 3) process.exit(await d.report("Callout outline width 0 — could not draw the callouts"));

/**
 * Dress them identically — the colours are the oracle — and park each box where
 * the measurement expects it. ⚠ `leaderEnd: "none"`: an arrowhead is filled in
 * the leader's colour and would count as leader, which is fine, but it is also
 * drawn INSIDE the box's band when the tip is near; a plain line keeps the
 * leader corridor clean of anything else.
 */
const DRESS = {
  fillColor: "#00ff00", fillOpacity: 1, strokeColor: "#ff0000", leaderColor: "#0000ff",
  textColor: "#111111", leaderEnd: "none", lineStyle: "solid", strokeWidth: 3, noStroke: false,
};
const ids = {};
for (let i = 0; i < 3; i++) {
  const r = ROWS[i];
  ids[r.key] = drawn[i].id;
  await patch(drawn[i].id, {
    ...DRESS, x: r.box.x, y: r.box.y, width: r.box.w, height: r.box.h,
    leaders: [[{ page: 0, x: r.tip.x, y: r.tip.y }]],
  });
}
await page.waitForTimeout(500);

/* B: width 0, outline NOT switched off — the case that drew a hairline. */
await patch(ids.B, { strokeWidth: 0 });

/*
 * C: outline OFF through the Properties bar's own control — the "None" swatch
 * of "Callout box colour" — and the tooltip beside it must say the fill stays.
 */
await store((id) => {
  const a = window.__amed;
  a.scene.getState().setSelection(a.documents.getState().activeDocId, [id]);
}, ids.C);
await page.waitForTimeout(600);
const boxCtl = page.locator('[aria-label="Callout box colour"]').first();
d.check((await boxCtl.count()) === 1, "the Properties bar offers the Callout box colour control");
await boxCtl.hover();
await page.waitForTimeout(900);
const tip = await page.evaluate(() => [...document.querySelectorAll('[role="tooltip"]')].map((t) => t.innerText).join(" | "));
/*
 * ⚠ An EXACT match on the one tooltip, not "contains X and not Y": a negative
 * test passes on an empty subject, and the old wording ("None = no box") is
 * what made a missing fill read as specified behaviour.
 */
d.check(
  tip === "Callout box outline colour (None = no outline; the fill stays)",
  `the tooltip says None is NO OUTLINE and the fill stays (${JSON.stringify(tip)})`,
);
await boxCtl.click();
await page.waitForTimeout(400);
const none = page.locator(".colorfield-pop .colorfield-none").first();
d.check((await none.count()) === 1, "its palette offers None");
if (await none.count()) await none.click();
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
await store(() => {
  const a = window.__amed;
  a.scene.getState().setSelection(a.documents.getState().activeDocId, []);
});
await page.mouse.move(5, 500);
await page.waitForTimeout(700);

const byId = Object.fromEntries((await markups()).map((m) => [m.id, m]));
d.check(
  byId[ids.C]?.noStroke === true && byId[ids.C]?.strokeWidth === 3,
  `C's outline was switched OFF by the bar's None, its width untouched (noStroke ${byId[ids.C]?.noStroke}, width ${byId[ids.C]?.strokeWidth})`,
);
d.check(byId[ids.B]?.strokeWidth === 0 && !byId[ids.B]?.noStroke, `B is at width 0 with its outline NOT switched off (${byId[ids.B]?.strokeWidth})`);

/** Client rects for one row: the band straddling the frame edge, the interior, the leader corridor. */
async function regions(r) {
  const a = await d.toClient(r.box.x, r.box.y + r.box.h);
  const b = await d.toClient(r.box.x + r.box.w, r.box.y);
  const t = await d.toClient(r.tip.x, r.tip.y);
  return {
    outer: { x0: a.x - 4, y0: a.y - 4, x1: b.x + 4, y1: b.y + 4 },
    inner: { x0: a.x + 5, y0: a.y + 5, x1: b.x - 5, y1: b.y - 5 },
    corridor: { x0: t.x - 6, y0: a.y, x1: a.x - 6, y1: t.y + 6 },
  };
}

/** Red in the band, blue in the corridor, green share of the interior — on one layer. */
const measure = (layer, rg) =>
  page.evaluate(({ layer, rg }) => {
    const byParent = new Map();
    for (const c of document.querySelectorAll("canvas")) {
      if (!byParent.has(c.parentElement)) byParent.set(c.parentElement, []);
      byParent.get(c.parentElement).push(c);
    }
    let stack = null;
    for (const [, cs] of byParent) {
      if (cs.length < 3) continue;
      const z = cs.slice().sort((a, b) => Number(a.style.zIndex || 0) - Number(b.style.zIndex || 0));
      if (!stack || z[0].width * z[0].height > stack[0].width * stack[0].height) stack = z;
    }
    if (!stack) return null;
    // ⚠ By ROLE, as `drive.mjs`'s `onLayers` does: the wash sits between them.
    const raster = stack[0];
    const wash = stack.find((c) => c.style.mixBlendMode === "multiply") ?? null;
    const c = layer === "raster" ? raster : stack.filter((x) => x !== raster && x !== wash)[0];
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    const px = (q) => ({ x0: Math.round((q.x0 - r.left) * k), y0: Math.round((q.y0 - r.top) * k), x1: Math.round((q.x1 - r.left) * k), y1: Math.round((q.y1 - r.top) * k) });
    const o = px(rg.outer), n = px(rg.inner), cr = px(rg.corridor);
    const X0 = Math.min(o.x0, cr.x0), Y0 = Math.min(o.y0, cr.y0), X1 = Math.max(o.x1, cr.x1), Y1 = Math.max(o.y1, cr.y1);
    const img = c.getContext("2d", { willReadFrequently: true }).getImageData(X0, Y0, X1 - X0, Y1 - Y0).data;
    const W = X1 - X0;
    const at = (x, y) => ((y - Y0) * W + (x - X0)) * 4;
    const isRed = (i) => img[i + 3] > 40 && img[i] > 150 && img[i + 1] < 110 && img[i + 2] < 110;
    const isBlue = (i) => img[i + 3] > 40 && img[i + 2] > 150 && img[i] < 110 && img[i + 1] < 110;
    const isGreen = (i) => img[i + 3] > 40 && img[i + 1] > 150 && img[i] < 110 && img[i + 2] < 110;
    let ring = 0, leader = 0, fill = 0, inner = 0;
    for (let y = Y0; y < Y1; y++) {
      for (let x = X0; x < X1; x++) {
        const i = at(x, y);
        const inO = x >= o.x0 && x < o.x1 && y >= o.y0 && y < o.y1;
        const inN = x >= n.x0 && x < n.x1 && y >= n.y0 && y < n.y1;
        if (inO && !inN && isRed(i)) ring++;
        if (inN) { inner++; if (isGreen(i)) fill++; }
        if (!inO && x >= cr.x0 && x < cr.x1 && y >= cr.y0 && y < cr.y1 && isBlue(i)) leader++;
      }
    }
    return { ring, leader, fillPct: inner ? Math.round((fill / inner) * 1000) / 1000 : 0, inner };
  }, { layer, rg });

const R = {};
for (const r of ROWS) R[r.key] = await regions(r);

function judge(where, ink) {
  const { A, B, C } = ink;
  // ⚠ The CONTROL first: every zero below means something only because this same
  // measurement, on this same layer, finds plenty of red and blue when drawn.
  d.check(A.ring > 60 && A.leader > 20, `${where}: CONTROL — width 3 shows its outline and leader (red ${A.ring}, blue ${A.leader})`);
  d.check(A.fillPct > 0.8 && A.inner > 500, `${where}: CONTROL — and its fill (${A.fillPct} of ${A.inner} px)`);
  d.check(B.ring === 0, `⚠⚠ ${where}: WIDTH 0 draws NO outline — a hairline here is the defect (red ${B.ring} px)`);
  d.check(B.leader === 0, `⚠⚠ ${where}: …and NO leader (blue ${B.leader} px)`);
  d.check(B.fillPct > 0.8, `⚠⚠ ${where}: …and its FILL still paints — fill and outline are independent (${B.fillPct})`);
  d.check(C.ring === 0, `${where}: outline OFF draws no outline (red ${C.ring} px)`);
  d.check(C.leader > 20, `${where}: …but KEEPS its leader (blue ${C.leader} px)`);
  d.check(C.fillPct > 0.8, `${where}: …and its fill (${C.fillPct})`);
}

const screen = {};
for (const r of ROWS) screen[r.key] = await measure("markup", R[r.key]);
console.log("screen", JSON.stringify(screen));
judge("on screen", screen);

/*
 * The PAGE's own ink at every region, before anything is baked into it. ⚠ Zero
 * everywhere, or the flattened reading below cannot tell a hairline from the
 * drawing underneath.
 */
for (const r of ROWS) {
  const base = await measure("raster", R[r.key]);
  d.check(
    base.ring === 0 && base.leader === 0 && base.fillPct === 0,
    `setup: row ${r.key} sits on clean paper — no red, blue or green in the page itself (${JSON.stringify(base)})`,
  );
}

// ── Document ▸ Flatten Markups… — the REAL exporter, drawn back by pdf.js ────
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.waitForTimeout(400);
const flatItem = page.getByRole("button", { name: /^Flatten Markups/ }).first();
d.check((await flatItem.count()) > 0, "Document ▸ Flatten Markups… is on the menu");
await flatItem.click();
await page.waitForTimeout(800);
const go = page.locator(".modal").getByRole("button", { name: /^Flatten/ }).first();
d.check((await go.count()) > 0, "the Flatten dialog offers its Flatten button");
await go.click();
await page.waitForTimeout(4500);
await page.mouse.move(5, 500);
await page.waitForTimeout(800);

const left = (await markups()).filter((m) => m.type === "callout").length;
d.check(left === 0, `the flatten consumed the callouts — they are in the page now, not the scene (${left} left)`);

const flat = {};
for (const r of ROWS) flat[r.key] = await measure("raster", R[r.key]);
console.log("flattened", JSON.stringify(flat));
judge("in the flattened PDF", flat);

d.check(!(await d.error()), `no error banner (${await d.error()})`);
process.exit(await d.report("Callout outline width 0 — no outline, no leader, fill kept; screen and flattened PDF"));
