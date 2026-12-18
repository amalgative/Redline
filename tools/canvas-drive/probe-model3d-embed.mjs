/**
 * PROBE — **`Feature_list.md:354`, FIRST clause**: *"Adds 3D content to an
 * existing PDF"*. A real U3D file is chosen through the panel's file input, and
 * the window it creates is measured **off the pixels of the page canvas**.
 *
 * ## ⚠⚠⚠ WHAT THE ORACLE DISTINGUISHES — AND WHAT IT DOES NOT
 *
 * The oracle is the **painted bounding box of the window frame** (`#3b6ea5` at
 * full alpha) on the markup canvas, exactly as `probe-model3d-window.mjs` reads
 * it. `fixtures/sample.pdf` carries no 3D at all, so **before** the add there
 * must be ZERO frame pixels and **after** there must be a box — which is a
 * two-sided oracle rather than "something appeared".
 *
 * | a build that… | caught by | how |
 * |---|---|---|
 * | writes the annotation but never re-reads the document | the AFTER box | no frame is painted at all |
 * | re-reads but never inserts the proxy markup | the AFTER box | ditto — the annotation exists in the FILE and nothing draws it |
 * | inserts a markup nothing can select | the DRAG | the box does not move |
 * | places the window off the page | the POSITION | the box is compared against `defaultPlacement`'s own arithmetic, restated here from the PAGE SIZE |
 * | silently does nothing on an IFC | the IFC check | the count of frames must NOT grow, and the panel must say why |
 * | refuses an IFC by saying nothing | the IFC check | the message must name ISO 32000 |
 *
 * ## ⚠⚠ WHAT WOULD STILL PASS, STATED RATHER THAN IMPLIED
 *
 * - **Everything about the FILE.** Pixels cannot say whether the `/3D`
 *   annotation is well formed, whether the U3D bytes are verbatim, or whether
 *   the rest of the document survived. That is `embed.test.ts` and
 *   `embed.safety.test.ts`, whose independent reader is pdf.js — deliberately a
 *   different instrument, because this one shares every coordinate with the app.
 * - **A canonical→screen transform that is consistently wrong**, for the reason
 *   `probe-model3d-window.mjs` records: the renderer and the expectation both go
 *   through the app. The position check here is a loose one against the page
 *   dimensions and is not a substitute for `embed.test.ts`'s rect assertion.
 * - **Whether any viewer DRAWS the model.** Nothing here renders a U3D mesh and
 *   nothing is supposed to (§H10.1). The fixture has no mesh in it at all.
 *
 *   node tools/canvas-drive/probe-model3d-embed.mjs   (see README.md for setup)
 */
import { existsSync } from "node:fs";
import { open, PAGE } from "./drive.mjs";

const U3D = "fixtures/model-header.u3d";
const IFC = "fixtures/model-building.ifc";
for (const [f, how] of [
  [U3D, "node tools/make-u3d-fixture.mjs"],
  [IFC, "node tools/make-ifc-fixture.mjs"],
]) {
  if (!existsSync(f)) {
    console.error(`fixture missing: ${f}\n  Regenerate with: ${how}`);
    process.exit(2);
  }
}

/** The window frame's stroke — `MarkupRenderer`'s `model3d` arm. */
const FRAME = [0x3b, 0x6e, 0xa5];

/* ⚠⚠ `sample.pdf` ON PURPOSE, and it is half the oracle: it carries NO 3D, so
   "zero frame pixels" is a real starting state rather than an assumption. On
   `model3d.pdf` an add would have to be told apart from two frames already
   there, and a probe that counts from two is a probe that can miss one. */
const d = await open({ sample: "sample.pdf" });
const { page } = d;

/* ── ⚠⚠ PRINT THE DOM BEFORE ASSERTING ON IT ─────────────────────────────────
 *
 * A probe in this repo shipped three invented selectors on 2026-09-19 and TWO of
 * its checks were GREEN — one because the element did not exist, one because the
 * property was true by default. Dump what is really there first.
 */
d.check(await d.openPanel("3D Model"), "the 3D Model panel opens from the rail");
const panel = page.locator('[data-testid="model3d-panel"]').first();
await panel.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
d.check(await panel.isVisible(), "the Model view is on screen");

const testids = await panel.evaluateAll((els) =>
  els.flatMap((e) => [...e.querySelectorAll("[data-testid]")].map((n) => n.dataset.testid)),
);
console.log(`  [dom] panel testids: ${testids.join(" | ")}`);

/* ⚠⚠ The canvas inventory. It is printed because it DISPROVED a diagnosis —
   see `frameBox` below: there is no Pages-panel thumbnail canvas in this layout,
   which is how a filter that would have guarded nothing was caught before it
   shipped. */
const canvases = await page.evaluate(() =>
  [...document.querySelectorAll("canvas")].map((c, i) => {
    const r = c.getBoundingClientRect();
    return `#${i} ${c.width}x${c.height} css ${Math.round(r.width)}x${Math.round(r.height)} "${c.className || "(none)"}"`;
  }),
);
console.log(`  [dom] ${canvases.length} canvases: ${canvases.join(" | ")}`);
d.check(canvases.length > 0, "the app has canvases at all");

const addBtn = panel.locator('[data-testid="model3d-add"]');
const embedInput = panel.locator('[data-testid="model3d-embed-file"]');
d.check((await addBtn.count()) === 1, "the `Add to PDF…` button is in the DOM");
d.check((await embedInput.count()) === 1, "…and its file input is there and can be driven");

const accept = await embedInput.getAttribute("accept");
console.log(`  [dom] accept: ${JSON.stringify(accept)}`);
d.check(/\.u3d\b/.test(accept ?? ""), `…and it offers .u3d — accept is ${JSON.stringify(accept)}`);

/* ⚠ Read as a VALUE. `disabled` absent means enabled; asserting "not disabled"
   by the absence of a class would pass over a button that had lost the
   attribute entirely. */
const disabledAttr = await addBtn.getAttribute("disabled");
d.check(
  disabledAttr === null,
  `the button is ENABLED with a document open — disabled is ${JSON.stringify(disabledAttr)}`,
);

/* ── the pixel oracle ──────────────────────────────────────────────────────── */

/**
 * The painted bounding box of the frame colour, on the SHEET canvases only.
 *
 * ⚠ Copied in shape from `probe-model3d-window.mjs` rather than imported: each
 * probe is a standalone script run by bare `node`, and a shared helper module
 * under `canvas-drive/` would be a fourth thing to keep in step with `drive.mjs`.
 * ⚠ `alpha > 128` measures the STROKE, not the 6% wash the same arm fills with.
 * ⚠ Returns null rather than an empty box, so "no frame" and "a frame at 0,0"
 * cannot be confused.
 *
 * ## ⚠⚠⚠ THE ORACLE WAS CONTAMINATED BY ITS OWN SUBJECT, AND THE FIX IS NOT HERE
 *
 * Measured 2026-09-19 by the mutation run that removed the scene insert: a build
 * with NO window frame at all still reported **8 pixels of the frame colour**.
 * They were the embedded annotation's `/AP` POSTER — its label, baked into the
 * **page raster** by pdf.js — drawn at `0.23 0.43 0.65`, which rounds to
 * `#3b6ea6`: **one unit of blue** from the markup frame's `#3b6ea5`, and well
 * inside this scan's ±12 tolerance. In the passing run those 8 px happened to
 * fall INSIDE the real frame's bounding box and changed nothing, which was luck
 * about layout rather than a property.
 *
 * ⚠⚠ **The first diagnosis was WRONG and is recorded because it was plausible:**
 * it blamed the Pages panel THUMBNAIL and added a canvas-width filter. The
 * canvas inventory printed above disproved it — there is no thumbnail canvas in
 * this layout, and every page canvas is 1244 px wide, so the filter excluded
 * nothing and would have shipped as a guard that guards nothing.
 *
 * ▶ The real fix is in `engine/model3d/embed.ts`: the poster now draws in a
 * NEUTRAL SLATE (`POSTER_INK`). That is better than widening the probe for a
 * product reason as well as an instrument one — the poster is content the FILE
 * owns and the blue frame is our selectable chrome, and a user who cannot tell
 * them apart cannot tell what is draggable.
 * ⚠ The sibling `probe-model3d-window.mjs` was never contaminated: nothing in
 * `model3d.pdf` carries a poster. Do not "fix" it there.
 */
async function frameBox() {
  return await page.evaluate(([r, g, b]) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, hits = 0;
    for (const c of document.querySelectorAll("canvas")) {
      if (!c.width || !c.height) continue;
      let px;
      try {
        px = c.getContext("2d", { willReadFrequently: true })?.getImageData(0, 0, c.width, c.height).data;
      } catch {
        continue; // the Model view's own canvas is WebGL and has no 2d context
      }
      if (!px) continue;
      const rect = c.getBoundingClientRect();
      const sx = rect.width / c.width;
      const sy = rect.height / c.height;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          const o = (y * c.width + x) * 4;
          if (px[o + 3] <= 128) continue;
          if (Math.abs(px[o] - r) > 12 || Math.abs(px[o + 1] - g) > 12 || Math.abs(px[o + 2] - b) > 12) continue;
          hits++;
          const cx = rect.left + x * sx;
          const cy = rect.top + y * sy;
          if (cx < minX) minX = cx;
          if (cy < minY) minY = cy;
          if (cx > maxX) maxX = cx;
          if (cy > maxY) maxY = cy;
        }
      }
    }
    return hits ? { minX, minY, maxX, maxY, hits, w: maxX - minX, h: maxY - minY } : null;
  }, FRAME);
}

/** Markup-list rows naming a 3D window — the DOM half, beside the pixels. */
const windowRows = async () =>
  await page.evaluate(() =>
    [...document.querySelectorAll("tbody tr")]
      .map((r) => r.innerText.replace(/\s+/g, " ").trim())
      .filter((t) => /3D Model Window/i.test(t)).length,
  );

/** Click somewhere empty so selection chrome cannot inflate a box. */
async function deselect() {
  await d.clickCanonical(560, 770);
  await page.waitForTimeout(250);
}

await deselect();
const before = await frameBox();
const rowsBefore = await windowRows();
console.log(`  [px] before: ${before ? JSON.stringify(before) : "NONE"} · rows ${rowsBefore}`);

/* ── ⚠⚠ THE ZERO SIDE OF THE ORACLE ────────────────────────────────────────── */

d.check(
  before === null,
  `sample.pdf starts with NO 3D window frame painted — found ${before ? `${before.hits} px` : "none"}. ` +
    "⚠ This is half the oracle: without it, a frame that was always there would satisfy every check below.",
);
d.check(rowsBefore === 0, `…and no 3D Model Window rows in the markups list — found ${rowsBefore}`);

/* ── ⚠⚠ THE ADD ────────────────────────────────────────────────────────────── */

await embedInput.setInputFiles(U3D);
await page.waitForTimeout(500);
const placeDefaultBtn = panel.getByRole("button", { name: /^Place at default size$/ }).first();
if (await placeDefaultBtn.count()) await placeDefaultBtn.click();
await page.waitForTimeout(2500);

const note = await panel.locator('[data-testid="model3d-status"]').first().innerText().catch(() => "");
console.log(`  [dom] panel note after add: ${JSON.stringify(note)}`);
d.check(
  /Added/i.test(note) && /model-header\.u3d/.test(note),
  `the panel CONFIRMS the add and names the file — note is ${JSON.stringify(note)}`,
);

await deselect();
const after = await frameBox();
const rowsAfter = await windowRows();
console.log(`  [px] after: ${after ? JSON.stringify(after) : "NONE"} · rows ${rowsAfter}`);

d.check(
  after !== null && after.hits > 200,
  `a 3D model window is now PAINTED on the sheet — ${after ? `${after.hits} frame pixels` : "none at all"}. ` +
    "⚠ Annotation-in-the-file is not the same claim: this is the one that fails if the proxy markup is never " +
    "inserted into the scene, which is the step a byte rewrite alone does not do.",
);
d.check(
  rowsAfter === 1,
  `…and exactly one 3D Model Window row appears in the markups list — found ${rowsAfter}`,
);
if (!after) {
  process.exit(await d.report("Feature_list.md:354 — add 3D content to an existing PDF"));
}

/* ── where it landed ───────────────────────────────────────────────────────── */

/**
 * `defaultPlacement` puts the window at 20%/20% of the page, 60% wide and tall.
 * The page size is read from the app's own transform rather than hard-coded, so
 * this survives a different fixture — ⚠ which also means it shares a coordinate
 * system with the code under test and is a LOOSE check by design.
 * `embed.test.ts` owns the exact rect, against bytes.
 */
const origin = await d.toClient(0, 0, PAGE);
const unit = (await d.toClient(1, 0, PAGE)).x - origin.x;
console.log(`  [px] one canonical point = ${unit.toFixed(3)} screen px`);
const spanX = after.maxX - after.minX;
const spanY = after.maxY - after.minY;
/* sample.pdf is US Letter, 612 × 792 — 60% of that is 367.2 × 475.2 points. */
d.check(
  Math.abs(spanX - 612 * 0.6 * unit) < 8,
  `the window is 60% of the page WIDE — painted ${spanX.toFixed(1)} px, expected ${(612 * 0.6 * unit).toFixed(1)}`,
);
d.check(
  Math.abs(spanY - 792 * 0.6 * unit) < 8,
  `…and 60% of it TALL — painted ${spanY.toFixed(1)} px, expected ${(792 * 0.6 * unit).toFixed(1)}. ` +
    "⚠ Canonical is Y-up and the screen is Y-down; a placement without the flip passes the width check alone.",
);

/* ── ⚠⚠ IT IS MOVABLE THE MOMENT IT EXISTS — :354's two clauses are one ────── */

const midX = 612 / 2;
const midY = 792 / 2;
await d.clickCanonical(midX, midY);
await page.waitForTimeout(300);
const DX = 50;
const DY = -30; // canonical Y-up: negative is DOWN the screen
await d.dragCanonical(midX, midY, midX + DX, midY + DY);
await page.waitForTimeout(400);
await deselect();
const moved = await frameBox();
console.log(`  [px] after drag: ${moved ? JSON.stringify(moved) : "NONE"}`);
d.check(
  moved !== null && Math.abs(moved.minX - after.minX - DX * unit) < 5,
  `the window we JUST ADDED drags like any other — its left edge shifted ` +
    `${moved ? (moved.minX - after.minX).toFixed(1) : "?"} px, and ${DX} canonical points is ${(DX * unit).toFixed(1)} px. ` +
    "⚠ The clause is one sentence: a window that is added and then cannot be moved satisfies neither half.",
);
d.check(
  moved !== null && Math.abs(moved.minY - after.minY + DY * unit) < 5,
  `…and its top edge shifted ${moved ? (moved.minY - after.minY).toFixed(1) : "?"} px in Y`,
);

/* ── ⚠⚠⚠ THE IFC REFUSAL, ON SCREEN ────────────────────────────────────────── */

/**
 * ⚠⚠ `Feature_list.md:420` asks for U3D **and IFC**, and the IFC half is
 * refused rather than faked: ISO 32000 defines only PRC and U3D as 3D payloads,
 * so it would mean converting IFC geometry to U3D — the CSG-boolean reader
 * §H10.1a costs at multi-month, plus a U3D encoder nothing here has.
 *
 * ▶ This check is what stops the refusal degrading into a silent no-op. Both
 * halves matter: the count of frames must NOT grow, **and** the user must be
 * told why. A refusal nobody can read is indistinguishable from a crash.
 */
const framesBeforeIfc = await frameBox();
await embedInput.setInputFiles(IFC);
await page.waitForTimeout(2000);

const refusal = await panel.locator('[data-testid="model3d-problem"]').first().innerText().catch(() => "");
console.log(`  [dom] panel note after IFC: ${JSON.stringify(refusal)}`);
d.check(
  /ISO 32000/.test(refusal) && /U3D/.test(refusal),
  `an IFC is REFUSED with the reason on screen — note is ${JSON.stringify(refusal)}`,
);
d.check(
  /encoder/i.test(refusal),
  "…and the reason names the missing half — nothing here WRITES U3D, which is why the conversion is not a " +
    "small job that was skipped",
);

await deselect();
const afterIfc = await frameBox();
d.check(
  afterIfc !== null &&
    framesBeforeIfc !== null &&
    Math.abs(afterIfc.hits - framesBeforeIfc.hits) < 40,
  `…and NOTHING was added — frame pixels ${framesBeforeIfc?.hits} → ${afterIfc?.hits}. ` +
    "⚠ A refusal that still wrote something would be worse than one that threw.",
);
d.check(
  (await windowRows()) === 1,
  `…and the markups list still shows exactly one window — found ${await windowRows()}`,
);

/* ── ⚠⚠⚠ `:420` WITH NO DOCUMENT OPEN — `create3DPdf`'s ONLY DOOR ──────────── */

/**
 * ⚠⚠ **This section exists because `doorCensus.test.ts` refused the capability
 * without it, and it was right to.** `create3DPdf` was reachable from its tests
 * alone — a `Feature_list.md:420` satisfied for a caller nobody has is not
 * satisfied. With no document open the same button reads *New 3D PDF…* and the
 * same gesture creates one.
 *
 * ⚠ The document tab is closed the way `probe-startscreen.mjs` does it —
 * **the DOCUMENT's tab specifically**, not `.dv-default-tab-action` first(),
 * because an open drawer contributes a tab action of its own and the bare first
 * one starts closing the PANEL. That cost that probe 27 checks on a 30 s
 * timeout, and it is the reason this is not one line.
 */
const tabCount = () => page.evaluate(() => document.querySelectorAll(".dv-default-tab").length);
d.check((await tabCount()) >= 1, "a document tab is open — the control for the close below");

/* ⚠ Dumped before the filter runs, because the filter is the thing that went
   wrong the first time: `hasText: /\.pdf$/i` matched NOTHING — Playwright's
   hasText reads textContent, which carries the tab's close glyph after the
   name, so the `$` anchor never landed. The unanchored form matches. */
const tabTexts = await page.evaluate(() =>
  [...document.querySelectorAll(".dv-default-tab")].map((t) => JSON.stringify(t.textContent)),
);
console.log(`  [dom] tabs before close: ${tabTexts.join(" | ")}`);
const docTab = page.locator(".dv-default-tab").filter({ hasText: /\.pdf/i }).first();
d.check((await docTab.count()) === 1, `the DOCUMENT's own tab is locatable — ${await docTab.count()} matched`);
await docTab.locator(".dv-default-tab-action").first().click();
await page.waitForTimeout(1200);

/**
 * ⚠⚠ **A CONFIRM STANDS IN THE WAY, AND IT IS EVIDENCE RATHER THAN AN
 * OBSTACLE.** The document has been modified — we embedded a model into it —
 * so `App.tsx` asks *"has markups that have not been saved and no file to save
 * them to"* before closing. The first version of this section clicked the tab
 * and asserted the document was gone; it was not, and the reason was this
 * dialog, which `probe-startscreen.mjs` never meets because its sample is
 * untouched.
 *
 * ▶ The dialog is asserted rather than dismissed blindly: its presence is the
 * app agreeing that the add CHANGED the document, from a path that shares no
 * code with the pixel oracle above.
 */
const discard = page.locator("button").filter({ hasText: /^Discard$/ }).first();
d.check(
  (await discard.count()) === 1,
  "closing the modified document asks before discarding — which is the app saying, by a route " +
    "unrelated to the pixels, that the add really changed it",
);
if (await discard.count()) await discard.click();
await page.waitForTimeout(1500);
const noDocs = await page.evaluate(
  () => [...document.querySelectorAll(".dv-default-tab")].filter((t) => /\.pdf$/i.test(t.innerText)).length,
);
d.check(noDocs === 0, `…and closing it leaves no document open — ${noDocs} pdf tabs`);

const label = await addBtn.innerText().catch(() => "");
console.log(`  [dom] button label with no document: ${JSON.stringify(label)}`);
d.check(
  /New 3D PDF/i.test(label),
  `the button RELABELS to \`New 3D PDF…\` with no document — it reads ${JSON.stringify(label)}. ` +
    "⚠ Read as text rather than as a disabled attribute: the old build DISABLED this button here, " +
    "which is the state that made `:420` unreachable from the product at all.",
);
d.check(
  (await addBtn.getAttribute("disabled")) === null,
  "…and it is ENABLED, which the version before this one was not",
);

await embedInput.setInputFiles(U3D);
await page.waitForTimeout(3000);

const madeTabs = await page.evaluate(
  () => [...document.querySelectorAll(".dv-default-tab")].map((t) => t.innerText.trim()),
);
console.log(`  [dom] tabs after New 3D PDF: ${JSON.stringify(madeTabs)}`);
d.check(
  madeTabs.some((t) => /model-header \(3D\)\.pdf/i.test(t)),
  `a NEW DOCUMENT was created and opened, named after the model — tabs are ${JSON.stringify(madeTabs)}`,
);

/* ⚠ And it is a real 3D PDF, not an empty page with a hopeful name: the window
   frame is painted on it, which needs the annotation, the proxy markup and the
   page all to be there. */
await deselect();
const created = await frameBox();
console.log(`  [px] created document frame box: ${created ? JSON.stringify(created) : "NONE"}`);
d.check(
  created !== null && created.hits > 200,
  `…and the created document carries a PAINTED 3D window — ${created ? `${created.hits} px` : "none at all"}`,
);

process.exit(
  await d.report("Feature_list.md:354 — ADD 3D content to an existing PDF; :420 for U3D, IFC refused"),
);
