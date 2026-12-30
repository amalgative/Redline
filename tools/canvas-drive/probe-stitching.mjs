/**
 * PROBE — Stitching (§279, §1742-1760): the region and matchline picks, and the
 * COMPOSED RENDER that trap 11 said could not be verified here at all.
 *
 * ⚠⚠ THE COMPOSED RENDER IS THE POINT. `StitchingPanel.tsx` says so in its own
 * comment — "the full-fidelity output is the one part this harness cannot verify
 * (trap 11), so the schematic ships first" — because pdf.js renders off
 * requestAnimationFrame and a raster started while nothing is painting neither
 * resolves nor rejects. `drive.mjs` patches rAF onto timers at launch, which is
 * exactly the one-line fix trap 11 prescribes, so the render runs here.
 *
 * The oracle is INK, not a screenshot diff. `sample.pdf` draws in a distinctive
 * red (`0.85 0.23 0.2 rg` → ≈ rgb(217, 59, 51)). The schematic preview paints
 * only placement outlines and seams, so red page ink in the preview canvas can
 * only have come from a sheet that was actually rasterized and composited. The
 * probe counts those pixels before and after the toggle: near zero, then many.
 *
 *   node tools/canvas-drive/probe-stitching.mjs      (see README.md for setup)
 */
import { open, PAGE_2 } from "./drive.mjs";

const d = await open();

const waitFrames = (n = 2) =>
  d.page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    n,
  );

const waitUntil = async (fn, predicate, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  let last = await fn();
  while (!predicate(last) && Date.now() < deadline) {
    await waitFrames(3);
    last = await fn();
  }
  return last;
};

d.check(await d.openPanel("Stitching"), "the Stitching panel opened");

/**
 * ⛔⛔ THE SHEET ITSELF. Until 2026-10-02 a region and a matchline were drawn NOWHERE on the
 * drawing — `Viewport.tsx` never read the stitching store — so everything this probe proved
 * was about the panel. `sheetInk` reads the viewport's own MARKUP layer (`d.onLayers` picks
 * it by role), where the overlay is painted under the markups.
 * ⚠ The reducer runs IN THE PAGE and is self-contained, as `onLayers` requires.
 */
const sheetInk = () =>
  d.onLayers(({ w, h, markup }) => {
    let painted = 0, blue = 0, orange = 0;
    for (let i = 0; i < w * h * 4; i += 4) {
      const [r, g, b, a] = [markup[i], markup[i + 1], markup[i + 2], markup[i + 3]];
      if (a < 8) continue;
      painted++;
      if (a < 150) continue; // the wash is counted as painted, never as line ink
      if (b > 200 && r < 90) blue++; // a region's default outline, #00a2ff
      else if (r > 200 && b < 90 && g > 90 && g < 190) orange++; // a matchline's default, #ff8a00
    }
    return { painted, blue, orange };
  });

const bare = await sheetInk();
d.check(!!bare && bare.painted === 0, `the control: nothing is on the sheet's markup layer before any stitching (${bare?.painted} px)`);

/* ── §1749 Add Region — a drag on the sheet ───────────────────────────────── */

await d.page.getByRole("button", { name: "Add Region" }).click();
await d.page.locator(".viewport").first().waitFor({ state: "visible", timeout: 5000 });
// Most of page 1, so the composed view has real drawing in it (the title block
// and the rectangle both fall inside).
await d.dragCanonical(40, 120, 570, 700);

const regionRows = () => d.page.locator(".pnl-stitching").getByText(/Region/i);
await regionRows().first().waitFor({ state: "visible", timeout: 5000 });
d.check((await regionRows().count()) > 0, "the dragged region landed on the panel");

/* ── §1749 Add Matchline — a two-point line ───────────────────────────────── */

await d.page.getByRole("button", { name: "Add Matchline" }).click();
await waitFrames(2);
// 580 long, matching page 2's — see the note there.
await d.dragCanonical(570, 120, 570, 700);
await d.page.waitForFunction(
  () => Number.parseInt(document.querySelector(".pnl-stitching .pnl-count")?.textContent ?? "0", 10) === 1,
  null,
  { timeout: 5000 },
);

const count = await d.page.locator(".pnl-stitching .pnl-count").first().innerText();
d.check(Number.parseInt(count, 10) === 1, `the matchline landed too — the panel counts ${count}`);

/* ── ⛔⛔ they are DRAWN ON THE SHEET, and their appearance can be changed (§1762-1785) ── */

const drawn = await waitUntil(sheetInk, (s) => !!s && s.painted > 5000 && s.blue > 300 && s.orange > 60, 5000);
d.check(drawn.painted > 5000, `⛔⛔ the region's wash is on the SHEET — it was drawn nowhere before (${drawn.painted} px painted)`);
d.check(drawn.blue > 300, `…with a firm outline in the region's colour (${drawn.blue} px)`);
d.check(drawn.orange > 60, `…and the matchline in its own (${drawn.orange} px)`);

// "Show on sheet" is a view switch: off, the sheet is as it was; on, they are back.
const showSwitch = d.page.getByRole("switch", { name: "Show on sheet" });
d.check((await showSwitch.count()) === 1 && (await showSwitch.isVisible()), "the panel has a Show on sheet switch");
await showSwitch.click();
const hidden = await waitUntil(sheetInk, (s) => !!s && s.painted === 0, 5000);
d.check(hidden.painted === 0, `switched off, nothing is drawn on the sheet (${hidden.painted} px)`);
d.check(Number.parseInt(await d.page.locator(".pnl-stitching .pnl-count").first().innerText(), 10) === 1, "…and it is only a VIEW switch — the matchline is still in the document");
await showSwitch.click();
const shown = await waitUntil(sheetInk, (s) => !!s && s.blue === drawn.blue && s.orange === drawn.orange, 5000);
d.check(shown.blue === drawn.blue && shown.orange === drawn.orange, `switched back on, they return exactly (${shown.blue} / ${shown.orange})`);

// The region's Appearance, from the VISIBLE swatch on its row (rows are collapsed by default, §1747).
await d.page.locator(".pnl-stitching .pnl-disclosure").first().click();
const swatch = d.page.locator('[data-testid="stitch-style-region"]').first();
await swatch.waitFor({ state: "visible", timeout: 5000 });
d.check((await swatch.count()) === 1 && (await swatch.isVisible()), "the region's row has an appearance swatch");
const chip = await swatch.locator(".stitch-chip").evaluate((el) => getComputedStyle(el).backgroundColor);
d.check(chip === "rgb(0, 162, 255)", `…showing the region's own line colour (${chip})`);
await swatch.click();
const dlg = d.page.locator('[data-testid="stitch-appearance"]');
await dlg.waitFor({ state: "visible", timeout: 5000 });
d.check((await dlg.count()) === 1 && (await dlg.isVisible()), "the swatch opens the Appearance dialog");
d.check(/Appearance — Region 1/.test((await dlg.textContent()) ?? ""), "…naming the region it is for");
const done = dlg.locator('[data-testid="stitch-appearance-done"]');
const onTop = await done.evaluate((el) => { const b = el.getBoundingClientRect(); const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return t === el || el.contains(t); });
d.check(onTop, "…with its Done button on top, so a click reaches it");

// ⚠ LIVE: the sheet changes while the dialog is still open. §1783 — width 0 draws no line.
const width = dlg.locator('[data-testid="stitch-appearance-width"]');
await width.fill("0");
const noLine = await waitUntil(sheetInk, (s) => !!s && s.blue < drawn.blue / 10, 5000);
d.check(noLine.blue < drawn.blue / 10, `⛔ §1783: a line width of 0 draws NO outline — live, with the dialog open (${drawn.blue} → ${noLine.blue} px)`);
d.check(noLine.painted > 5000, `…and the fill is still there (${noLine.painted} px)`);
/*
 * ⚠ NOT an exact-equality check, and the first version was. This matchline is drawn ALONG the
 * region's right-hand edge (x 570), so its dashes sit on top of the region's outline and the
 * anti-aliased pixels where the two meet blend. Take the outline away and those edge pixels
 * change class without the matchline changing at all — exact equality failed on correct code.
 * What must hold is that the matchline is still DRAWN, at about the ink it had.
 */
d.check(noLine.orange > drawn.orange * 0.6 && noLine.orange < drawn.orange * 1.6, `…and the matchline is still drawn — one item's appearance is its own (${drawn.orange} → ${noLine.orange} px)`);
d.check((await dlg.locator('[data-testid="stitch-appearance-invisible"]').count()) === 1, "…and the dialog SAYS a width of 0 draws no line");
await width.fill("6");
const thick = await waitUntil(sheetInk, (s) => !!s && s.blue > drawn.blue * 2, 5000);
d.check(thick.blue > drawn.blue * 2, `a wider line is wider on the sheet (${drawn.blue} → ${thick.blue} px)`);
await dlg.locator('[data-testid="stitch-appearance-reset"]').click();
const reset = await waitUntil(sheetInk, (s) => !!s && s.blue === drawn.blue, 5000);
d.check(reset.blue === drawn.blue, `Reset returns it to how a new one is drawn (${reset.blue} px)`);
await done.click();
await dlg.waitFor({ state: "detached", timeout: 5000 });
d.check((await dlg.count()) === 0, "Done closes the dialog");
d.check((await swatch.count()) === 1, "…and the row is still there");

// The matchline has its own swatch, and no fill controls — it is a line.
const mSwatch = d.page.locator('[data-testid="stitch-style-matchline"]').first();
d.check((await mSwatch.count()) === 1 && (await mSwatch.isVisible()), "the matchline's row has one too");
await mSwatch.click();
await dlg.waitFor({ state: "visible", timeout: 5000 });
const mText = (await dlg.textContent()) ?? "";
d.check(/Appearance — Matchline 1/.test(mText), "it opens the matchline's Appearance");
/*
 * ⚠ A POSITIVE shape, not "the words Fill / Hatch are absent" — an EMPTY dialog would pass
 * that (`probeAssertionShape.test.ts` refused it, correctly). The matchline's dialog has
 * exactly the four LINE controls, by label, and nothing else.
 */
const mRows = await dlg.locator(".frow > span").allTextContents();
d.check(JSON.stringify(mRows) === JSON.stringify(["Color", "Line width (pt)", "Style", "Opacity (%)"]),
  `⚠ a matchline's Appearance has exactly the four LINE controls — it is a line (${JSON.stringify(mRows)})`);
await dlg.locator('[data-testid="stitch-appearance-done"]').click();
await dlg.waitFor({ state: "detached", timeout: 5000 });
// Collapse the row again so the rest of this probe sees the panel as it always did.
await d.page.locator(".pnl-stitching .pnl-disclosure").first().click();
await swatch.waitFor({ state: "detached", timeout: 5000 });

/* ── a second sheet, so the layout has something to solve ─────────────────── */

await d.page.getByRole("button", { name: "Next page" }).click();
await d.page.waitForFunction(
  () => {
    const t = document.querySelector(".sb-pagelabel")?.textContent ?? "";
    return /\b2\s*\/\s*\d+/.test(t);
  },
  null,
  { timeout: 10000 },
);
await waitFrames(4);

// ⚠⚠ EVERY CLICK ON PAGE 2 CARRIES ITS OWN SIZE. Page 2 is 792 × 612, not
// 612 × 792 — mapping through page 1's size still lands on the sheet, so it
// looks fine, but it scales every LENGTH the drag describes. The matchline came
// out a different length from its partner, `solveStitch` refused the pairing as
// a `length-mismatch`, and the panel reported the sheet as unplaceable — which
// read exactly like a solver bug.
await d.page.getByRole("button", { name: "Add Region" }).click();
await waitFrames(2);
await d.dragCanonical(40, 60, 750, 550, { size: PAGE_2 });
await d.page.locator(".pnl-stitching").getByText(/PAGE 2/i).first().waitFor({ state: "visible", timeout: 5000 });

await d.page.getByRole("button", { name: "Add Matchline" }).click();
await waitFrames(2);
// ⚠ Drawn in the SAME direction as page 1's (bottom → top) and to the SAME
// length (580). `alignMatchlines` joins START to START, so reversing it would
// place the joining sheet end-for-end — a layout that looks entirely plausible
// with every room on the wrong side of the seam — and a different length is
// refused outright, because stitching never resizes a sheet.
await d.dragCanonical(40, 10, 40, 590, { size: PAGE_2 });
await d.page.waitForFunction(
  () => Number.parseInt(document.querySelector(".pnl-stitching .pnl-count")?.textContent ?? "0", 10) === 2,
  null,
  { timeout: 5000 },
);

const count2 = await d.page.locator(".pnl-stitching .pnl-count").first().innerText();
d.check(Number.parseInt(count2, 10) === 2, `a second matchline on page 2 (${count2} total)`);

/* ── the composed render (§279) ───────────────────────────────────────────── */

const preview = d.page.locator('canvas[aria-label="Stitched layout preview"]');
d.check((await preview.count()) > 0, "the preview canvas is up (a plan exists)");

/** Count pixels close to the sample's own red ink, and total painted pixels. */
const inkCount = () =>
  preview.evaluate((c) => {
    const ctx = c.getContext("2d", { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    let painted = 0;
    for (let i = 0; i < img.length; i += 4) {
      const [r, g, b, a] = [img[i], img[i + 1], img[i + 2], img[i + 3]];
      if (a < 8) continue;
      painted++;
      // sample.pdf's ink is 0.85 0.23 0.2 → ≈ (217, 59, 51). Generous bounds:
      // the raster is downscaled into the preview, so edge pixels blend.
      if (r > 150 && g < 130 && b < 130 && r - g > 60 && r - b > 60) red++;
    }
    return { red, painted };
  });

const before = await inkCount();
d.check(before.painted > 0, `the schematic paints something (${before.painted} px)`);
// ⚠ The schematic is placement and seams only. If it already carried page ink,
// the assertion below would pass without the composed render doing anything.
d.check(before.red < 50, `and it carries no page ink, as the schematic shouldn't (${before.red} red px)`);

// ⚠ `role=switch`, not a checkbox — `getByLabel`/`check()` do not match it, and
// `getByText("Show sheets")` hits the panel's explanatory note as well as the
// control, which fails Playwright's strict mode rather than clicking the wrong
// thing (the good outcome, and only because the note happens to quote it).
await d.page.getByRole("switch", { name: "Show sheets" }).click();
// Rasterizing two sheets. Trap 11 is why this used to be unbounded — with rAF
// on timers it is quick, so wait deterministically for page ink or render finish.
const after = await waitUntil(
  async () => ({
    ...(await inkCount()),
    rendering: /Rendering sheets…/.test(await d.page.locator(".pnl-stitching").innerText()),
  }),
  (s) => s.red > 200 && !s.rendering,
  15000,
);
d.check(
  after.red > 200,
  `THE SHEETS RENDERED: page ink is composited into the layout (${before.red} → ${after.red} red px)`,
);

const note = await d.page.locator(".pnl-stitching").innerText();
d.check(!/could not be rendered/i.test(note), "no page reported itself unrenderable");
d.check(!/Rendering sheets…/.test(note), "the render finished rather than parking (trap 11's signature)");

// ⚠ The two matchlines are not paired yet, so only ONE sheet is in the view —
// and the panel must SAY which page it dropped. Placing an unreachable sheet at
// the identity would stack it on the root and read as a rendering bug; omitting
// it silently is worse, because a composed drawing missing a sheet looks
// complete. This is that guarantee, driven.
d.check(/could not be placed|Unplaced:\s*Page\s*2\b/i.test(note), `an unpaired sheet is NAMED as dropped, not silently omitted (${JSON.stringify(note.replace(/\s+/g, " ").slice(0, 160))})`);

/* ── §1755 Match to — pair them, and the second sheet joins the view ──────── */

/** Page 2 of sample.pdf draws in blue (`0.2 0.45 0.85`), page 1 in red. */
const blueCount = () =>
  preview.evaluate((c) => {
    const ctx = c.getContext("2d", { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, c.width, c.height).data;
    let blue = 0;
    for (let i = 0; i < img.length; i += 4) {
      const [r, g, b, a] = [img[i], img[i + 1], img[i + 2], img[i + 3]];
      if (a < 8) continue;
      if (b > 150 && r < 130 && b - r > 60 && b - g > 40) blue++;
    }
    return blue;
  });

d.check((await blueCount()) < 50, "page 2's blue ink is absent while it is unpaired");

// Expand both page rows so the matchline sub-rows — and their dropdowns —
// exist at all. ⚠ Collapsed rows render NO select, so a probe that skips this
// finds nothing and reads it as a missing feature.
// ⚠ Matched by text, not by accessible name: the row's name begins with its
// disclosure glyph ("▸ PAGE 1 1 region · 1 matchline"), so an anchored /^PAGE 1/
// matches nothing at all.
for (const p of ["PAGE 1", "PAGE 2"]) {
  const row = d.page.locator(".pnl-stitching button").filter({ hasText: p }).first();
  if (await row.count()) {
    await row.click();
    await waitFrames(3);
  }
}

const matchTo = d.page.locator('button.uisel[aria-label^="Match "]').first();
await matchTo.waitFor({ state: "visible", timeout: 5000 });
d.check((await matchTo.count()) > 0, "the §1755 Match-to dropdown is there");
const options = (await d.readSelectOptions(matchTo)).filter((t) => t && !/^Match to/i.test(t));
// ⚠ Same-page and self targets are never offered — the panel refuses them
// outright rather than storing a pairing for the solver to reject.
d.check(options.length > 0, `it offers the matchline on the other page (${options.join(", ")})`);

if (options.length) {
  await d.pickSelect(matchTo, options[0]);
  // Re-rasterizing both sheets through the new plan.
  const blue = await waitUntil(
    async () => ({
      blue: await blueCount(),
      rendering: /Rendering sheets…/.test(await d.page.locator(".pnl-stitching").innerText()),
    }),
    (s) => s.blue > 200 && !s.rendering,
    15000,
  ).then((s) => s.blue);

  const paired = await d.page.locator(".pnl-stitching").innerText();
  // ⚠ The panel's own sentence is quoted into the check. A bare "could not be
  // placed" sends the reader looking for a pairing bug; the REASON is what says
  // whether the product refused correctly. CLAUDE.md: name the object beside
  // the number.
  d.check(
    !/could not be placed|Unplaced:\s*Page\b/i.test(paired),
    `pairing brought the dropped sheet into the view${
      /could not be placed|Unplaced:\s*Page\b/i.test(paired) ? ` — panel said: ${JSON.stringify(paired.replace(/\s+/g, " ").slice(0, 900))}` : ""
    }`,
  );

  d.check(
    blue > 200,
    `AND ITS DRAWING IS COMPOSITED IN: page 2's blue ink is in the layout (${blue} blue px)`,
  );
  d.check((await inkCount()).red > 200, "page 1's red ink is still there — both sheets, one view");
}

/* ── the refusal that had no voice: a length mismatch ─────────────────────── */

/**
 * ⚠⚠ THIS IS THE REGRESSION GUARD FOR A DEFECT THIS PROBE FOUND.
 * `solveStitch` refuses to pair matchlines of different lengths — two sheets
 * plotted at different scales cannot be stitched into one measurable drawing —
 * and `STITCH_PROBLEM_TEXT["length-mismatch"]` explains exactly that. The panel
 * could never show it: it resolved a problem's page as
 * `"page" in p ? p.page : find(p.id)`, and `length-mismatch` names a PAIR and
 * carries neither, so it fell through both branches and was dropped in silence.
 * What the user saw instead was `unreachable` — "this page has no matchline
 * connecting it to the others" — which is FALSE when a pairing exists and was
 * refused, and sends them hunting for a missing matchline rather than a scale
 * difference. Fixed via `stitchProblemPages`.
 *
 * A third matchline, deliberately half the length, and Match-to re-pointed at
 * it — no deletion needed, because §1755 REPLACES a pairing rather than adding
 * one (leaving the old pair in place would make the page reachable by two
 * chains, and the solver answers that by removing the page).
 */
await d.page.getByRole("button", { name: "Add Matchline" }).click();
await waitFrames(2);
await d.dragCanonical(120, 10, 120, 300, { size: PAGE_2 }); // 290 long, against 580
await d.page.waitForFunction(
  () => Number.parseInt(document.querySelector(".pnl-stitching .pnl-count")?.textContent ?? "0", 10) === 3,
  null,
  { timeout: 5000 },
);

const firstSelect = d.page.locator('button.uisel[aria-label="Match Matchline 1 to"]').first();
const shortOption = (await d.readSelectOptions(firstSelect)).filter((t) => /Matchline 3/.test(t));
d.check(shortOption.length === 1, "the new matchline is offered as a target");

if (shortOption.length) {
  await d.pickSelect(firstSelect, shortOption[0]);
  await d.page.waitForFunction(
    () => /different lengths/i.test(document.querySelector(".pnl-stitching")?.textContent ?? ""),
    null,
    { timeout: 10000 },
  );

  const said = await d.page.locator(".pnl-stitching").innerText();
  d.check(
    /different lengths/i.test(said),
    "THE LENGTH MISMATCH IS NOW SAID OUT LOUD — it used to be dropped in silence",
  );
  // ⚠ `unreachable` appears TOO, and that is correct — the mismatch is the
  // REASON and "nowhere to put it" is the CONSEQUENCE, and both are true of a
  // page whose only pairing was refused. The defect was never that the
  // consequence showed; it was that the reason did not, leaving the user with a
  // statement that reads as "you forgot to draw a matchline".
  d.check(
    /no matchline connecting it/i.test(said),
    "beside the consequence, which is also true — the reason was the missing half",
  );
}

process.exit(await d.report("Stitching — picks, pairing, the composed render, and the refusal"));
