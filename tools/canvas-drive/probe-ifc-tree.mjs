/**
 * PROBE — **`Feature_list.md:205`: the BIM metadata tree, fed from a real IFC,
 * in the SAME tree the glTF feeds, with NO viewport and a sentence saying why.**
 *
 * ⚠⚠ **RULE 81: no UI ships without a probe in the same commit.**
 *
 * ## ⚠⚠⚠ THE ORACLE, AND WHAT IT ACTUALLY DISTINGUISHES
 *
 * The whole probe is built as a **CHANGE within one session**, because every
 * static claim here has a way of being true for the wrong reason:
 *
 * 1. `model3d.pdf` opens and auto-loads its embedded GLB. The canvas DRAWS
 *    (red and blue pixels, from `probe-model3d.mjs`'s own fixture) and the tree
 *    reads `Assembly · Frame · Marker`.
 * 2. `fixtures/model-building.ifc` is handed to the panel's file input.
 * 3. The canvas goes **completely empty** — zero drawn pixels — the tree becomes
 *    the IFC spatial hierarchy, INDENTED, and the no-geometry sentence appears.
 *
 * | a build that… | caught by | verdict |
 * |---|---|---|
 * | never parsed the IFC | step 3's tree labels | ✗ the glTF rows are still there |
 * | built a second tree component for IFC | the `model3d-tree` testid | ✗ one tree or no tree |
 * | rendered a fake box for the IFC | the drawn-pixel count | ✗ pixels where there must be none |
 * | has a dead WebGL context | **step 1's red and blue pixels** | ✗ the "empty" reading would be free |
 * | flattened the hierarchy | the row `padding-left` ladder | ✗ every row at one indent |
 * | showed the tree with no explanation | the `model3d-nogeometry` testid | ✗ reads as a renderer that failed |
 * | offered "Frame this element" on an IFC row | `aria-disabled` read as a VALUE | ✗ a verb that does nothing |
 *
 * ## ⚠⚠⚠ WHAT WOULD STILL PASS — STATED, NOT IMPLIED
 *
 * - ⚠⚠ **A WRONG TREE THAT IS WRONG CONSISTENTLY.** The row labels come out of
 *   `ifc.ts`, and so do `ifc.test.ts`'s expectations — but NOT from the same
 *   source: the expected tree is exported by the **generator**
 *   (`EXPECTED_TREE` in `make-ifc-fixture.mjs`), which never imports the parser.
 *   That check lives there, deliberately. **This probe cannot tell you the
 *   hierarchy is RIGHT**; it tells you it reached the DOM with its shape intact.
 *   It is the same division `probe-model3d.mjs` records after measuring that an
 *   error in `camera.ts` passed it 37/37 — *"do not strengthen this probe by
 *   trusting those numbers further."*
 * - The indentation ladder proves rows are at DIFFERENT depths and that they
 *   descend then return. A hierarchy that is nested but wrong passes.
 * - The empty-canvas check cannot distinguish "we deliberately drew nothing"
 *   from "the renderer crashed on this file" **on its own** — step 1 is what
 *   makes it mean something, and it runs in the same page, on the same context,
 *   seconds earlier.
 *
 *   node tools/canvas-drive/probe-ifc-tree.mjs   (see README.md for setup)
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";

/* ⚠ Resolved exactly as `drive.mjs` resolves its own sample — one answer to
   "where are the fixtures", not two that can disagree. */
const FIXTURES =
  process.env.AMED_FIXTURES ||
  fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/probe-ifc-tree\.mjs$/, "fixtures");
const IFC = `${FIXTURES}/model-building.ifc`;
if (!existsSync(IFC)) {
  console.error(`the IFC fixture is missing: ${IFC}\n  Regenerate with: node tools/make-ifc-fixture.mjs`);
  process.exit(2);
}

/* The 3D fixture PDF, so the GLB control below is the same document
   `probe-model3d.mjs` drives — a canvas proven to draw, in this session. */
const d = await open({ sample: "model3d.pdf" });
const { page } = d;

/* ── ⚠⚠ VERIFY EVERY SELECTOR AGAINST THE LIVE DOM BEFORE ASSERTING ON IT ───
 *
 * A probe in this repo shipped three invented selectors on 2026-09-19 and TWO of
 * the resulting checks were GREEN — one because the element did not exist, one
 * because the property was true by default. Print what is really there first.
 */
d.check(await d.openPanel("3D Model"), "the 3D Model panel opens from the rail");
const panel = page.locator('[data-testid="model3d-panel"]').first();
await panel.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
d.check(await panel.isVisible(), "the Model view is on screen");

const testids = await panel.evaluateAll((els) =>
  els.flatMap((e) => [...e.querySelectorAll("[data-testid]")].map((n) => n.dataset.testid)),
);
console.log(`  [dom] panel testids: ${testids.join(" | ")}`);
const fileInput = panel.locator('[data-testid="model3d-file"]');
d.check((await fileInput.count()) === 1, "the panel's file input is in the DOM and can be driven");
const accept = await fileInput.getAttribute("accept");
console.log(`  [dom] accept: ${JSON.stringify(accept)}`);
d.check(/\.ifc\b/.test(accept ?? ""), `…and it offers .ifc — accept is ${JSON.stringify(accept)}`);

/* ── the pixel reader ───────────────────────────────────────────────────── */

/**
 * How much of the WebGL canvas was drawn, and in what colours.
 *
 * ⚠ Background is read as **alpha 0**, not as a colour: the renderer clears
 * transparent so the panel's CSS paints the background, and a side effect is
 * that "nothing was drawn here" is unambiguous in a way no colour comparison
 * could be. `preserveDrawingBuffer` is on for exactly this read.
 */
const census = async () =>
  await page.evaluate(() => {
    const c = document.querySelector('[data-testid="model3d-canvas"]');
    if (!c) return { error: "no canvas" };
    const w = c.width;
    const h = c.height;
    if (!w || !h) return { error: `canvas drawing buffer is ${w} × ${h}` };
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const ctx = off.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(c, 0, 0);
    const px = ctx.getImageData(0, 0, w, h).data;
    let drawn = 0;
    let red = 0;
    let blue = 0;
    for (let i = 0; i < w * h; i++) {
      if (px[i * 4 + 3] < 32) continue;
      drawn++;
      const [r, g, b] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
      if (r > 150 && g < 90 && b < 90) red++;
      else if (b > 150 && r < 90 && g < 90) blue++;
    }
    return { w, h, drawn, red, blue, total: w * h };
  });

/** The tree's rows, with the indent each is rendered at. */
const rows = async () =>
  await page.evaluate(() => {
    const t = document.querySelector('[data-testid="model3d-tree"]');
    if (!t) return [];
    return [...t.querySelectorAll("button")].map((b) => ({
      label: b.innerText.trim(),
      /* ⚠ The COMPUTED padding, not the inline style string. It is what the
         user actually sees, and it is the only evidence in the DOM that the
         tree is a hierarchy rather than a list. */
      indent: Math.round(parseFloat(getComputedStyle(b).paddingLeft) || 0),
    }));
  });

/* ── ⚠⚠⚠ STEP 1: THE CONTROL — the canvas in this page DOES draw ─────────── */

const summary = panel.locator('[data-testid="model3d-summary"]');
await summary.waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
const glbLine = (await summary.count()) ? await summary.innerText() : "";
console.log(`  [dom] summary (GLB): ${JSON.stringify(glbLine)}`);
d.check(/frame\.glb/.test(glbLine), "the PDF's embedded GLB loaded first — the control is in place");

const drawnGlb = await census();
console.log(`  [px] with the GLB: drawn ${drawnGlb.drawn}/${drawnGlb.total}, red ${drawnGlb.red}, blue ${drawnGlb.blue}`);
d.check(!drawnGlb.error, `the canvas can be read back — ${drawnGlb.error ?? `${drawnGlb.w} × ${drawnGlb.h}`}`);
/* ⚠⚠ THIS IS WHAT MAKES "ZERO PIXELS" MEAN SOMETHING LATER. Without it, a dead
   WebGL context would pass the empty-canvas assertion for free. */
d.check(
  drawnGlb.drawn > drawnGlb.total * 0.05 && drawnGlb.red > 0 && drawnGlb.blue > 0,
  `⚠⚠ the CONTROL — this canvas really draws: ${drawnGlb.drawn} px, ${drawnGlb.red} red, ${drawnGlb.blue} blue`,
);

const glbRows = await rows();
console.log(`  [dom] tree rows (GLB): ${glbRows.map((r) => `${r.label}@${r.indent}`).join(" | ")}`);
d.check(
  JSON.stringify(glbRows.map((r) => r.label)) === JSON.stringify(["Assembly", "Frame", "Marker"]),
  `the tree starts as the glTF node hierarchy — got ${glbRows.map((r) => r.label).join(", ")}`,
);

const noGeometry = panel.locator('[data-testid="model3d-nogeometry"]');
d.check(
  (await noGeometry.count()) === 0,
  "…and the no-geometry sentence is ABSENT for a glTF — it is not printed unconditionally",
);

/* ── ⚠⚠⚠ STEP 2: hand it a real IFC ─────────────────────────────────────── */

await fileInput.setInputFiles(IFC);
await page.waitForTimeout(2500);

const problem = panel.locator('[data-testid="model3d-problem"]');
d.check(
  (await problem.count()) === 0,
  `the IFC was not refused — ${(await problem.count()) ? await problem.innerText() : ""}`,
);

const ifcLine = (await summary.count()) ? await summary.innerText() : "";
console.log(`  [dom] summary (IFC): ${JSON.stringify(ifcLine)}`);
d.check(/model-building\.ifc/.test(ifcLine), "the panel names the IFC it read");
d.check(/IFC4/.test(ifcLine), "…and the schema it declared");
d.check(/14 elements of 86/.test(ifcLine), "…and the element count against the whole file's entity count");
d.check(/5 property sets/.test(ifcLine) && /1 quantity set/.test(ifcLine), "…and BOTH kinds of definition it read");
d.check(/units m · m² · m³/.test(ifcLine), "…and the project's units, so a quantity means something");

/* ── ⚠⚠⚠ THE VIEWPORT IS EMPTY, AND IT SAYS WHY ─────────────────────────── */

const drawnIfc = await census();
console.log(`  [px] with the IFC: drawn ${drawnIfc.drawn}/${drawnIfc.total}, red ${drawnIfc.red}, blue ${drawnIfc.blue}`);
/* ⚠⚠⚠ §H10.1a route 1: metadata, NO IFC geometry. A door is an
   IfcOpeningElement SUBTRACTED from a wall, and drawing solid walls with no
   openings is "worse than rendering nothing". So nothing is drawn — and the
   previous model must not be left on screen either, which would read as "this
   IFC rendered". Both failures are one number. */
d.check(
  drawnIfc.drawn === 0,
  `⚠⚠⚠ NOTHING is drawn for an IFC — ${drawnIfc.drawn} px (a faked box, or the previous model left up, fails here)`,
);

const noGeoText = (await noGeometry.count()) ? await noGeometry.innerText() : "";
console.log(`  [dom] no-geometry: ${JSON.stringify(noGeoText)}`);
d.check(/Metadata only/.test(noGeoText), "the empty viewport is EXPLAINED, not left blank");
d.check(/subtracted from a wall/.test(noGeoText), "…and the sentence gives the actual reason, not a shrug");
d.check(
  /tree and the properties are complete/.test(noGeoText),
  "…and says what IS complete, so it does not read as a failure",
);

/* ── ⚠⚠ THE SAME TREE, NOW THE IFC HIERARCHY ────────────────────────────── */

d.check((await panel.locator('[data-testid="model3d-tree"]').count()) === 1, "there is exactly ONE tree in the panel");
const ifcRows = await rows();
console.log(`  [dom] tree rows (IFC): ${ifcRows.map((r) => `${r.label}@${r.indent}`).join(" | ")}`);
d.check(ifcRows.length === 14, `the IFC tree has all 14 rows — got ${ifcRows.length}`);
d.check(
  ifcRows[0]?.label === "Amalgative Fixture Project",
  `it is rooted at the IfcProject — got ${JSON.stringify(ifcRows[0]?.label)}`,
);
d.check(
  ["Fixture Site", "Fixture Building", "Level 1", "Level 2"].every((l) => ifcRows.some((r) => r.label === l)),
  "the spatial chain — site, building and BOTH storeys — is on screen",
);
d.check(
  ifcRows.some((r) => r.label === "Mur béton 'A'"),
  "the escaped name decoded all the way to the DOM — `''` and \\X2\\00E9\\X0\\",
);
d.check(
  ifcRows.some((r) => r.label === "Not in any spatial structure (1)"),
  "the element in no spatial structure is SHOWN, in a bucket that says so",
);
/* ⚠ No glTF row survived. Read against a LIST that is non-empty (asserted
   above), so this cannot pass over an empty tree. */
d.check(
  !ifcRows.some((r) => ["Assembly", "Frame", "Marker"].includes(r.label)),
  "…and no glTF row is left behind — the tree was replaced, not appended to",
);

/* ⚠⚠ THE HIERARCHY REACHED THE DOM. A flat list renders every row at one
   indent; six distinct indents that DESCEND and then RETURN is a tree. */
const indents = ifcRows.map((r) => r.indent);
const distinct = [...new Set(indents)].sort((a, b) => a - b);
console.log(`  [dom] distinct indents: ${distinct.join(", ")}`);
d.check(distinct.length >= 6, `the rows sit at ${distinct.length} distinct indents — a flat list has 1`);
d.check(
  indents[0] < indents[1] && indents.some((v, i) => i > 0 && v < indents[i - 1]),
  `the indent DESCENDS and RETURNS — ${indents.join(",")} (a staircase that only grows is not a tree)`,
);
const wallRow = ifcRows.findIndex((r) => r.label === "Basic Wall:Exterior - 200mm");
d.check(wallRow > 0, "the wall is in the tree");
d.check(
  ifcRows[wallRow + 1]?.label === "Opening - Door" && ifcRows[wallRow + 1].indent > ifcRows[wallRow].indent,
  "…its IfcOpeningElement is nested UNDER it — hierarchy read, geometry not",
);
d.check(
  ifcRows[wallRow + 2]?.label === "Single-Flush:0915 x 2134mm" &&
    ifcRows[wallRow + 2].indent > ifcRows[wallRow + 1].indent,
  "…and the door that fills the opening is nested under THAT — three levels below the storey",
);

/* ── the property sets, on a row you clicked ────────────────────────────── */

await panel.locator('[data-testid="model3d-tree"] button', { hasText: /^Basic Wall/ }).first().click();
await page.waitForTimeout(400);
const props = panel.locator('[data-testid="model3d-props"]');
const propsText = (await props.count()) ? await props.innerText() : "";
console.log(`  [dom] props: ${JSON.stringify(propsText)}`);
d.check(propsText.length > 0, "selecting a row shows its properties");
d.check(/IfcWallStandardCase/.test(propsText), "…its IFC type, in the schema's own spelling");
d.check(/Pset_WallCommon\.LoadBearing/.test(propsText), "…an IfcPropertySet value, keyed by its SET");
d.check(/Qto_WallBaseQuantities\.NetSideArea/.test(propsText), "…and an IfcElementQuantity — `:205` asks for both");
d.check(/15\.04/.test(propsText), "…with the quantity's actual value");
d.check(/Exterior - 200mm Concrete/.test(propsText), "…and the material, found two hops through the layer set");
/* ⚠ The dropped non-scalars must NOT appear as values. Paired with the
   positive assertions above over the SAME subject, so it cannot pass on an
   empty read — the shape `probeAssertionShape.test.ts` exists to police. */
d.check(
  !/AcousticRating|Buildup/.test(propsText),
  "…and the bounded and complex properties are NOT rendered — they are counted, not shown",
);

/* ── ⚠ a verb that cannot work is DISABLED, read as a value ─────────────── */

/**
 * ⚠⚠ **`page.mouse.click(…, {button:"right"})`, NOT `locator.click({button:
 * "right"})` — MEASURED HERE, on this panel, today.**
 *
 * A locator click scrolls its target into view first. `m3d-tree` is
 * `overflow: auto`, so that scroll fires a capture-phase `scroll` event, and
 * `ContextMenu` closes on exactly that (`window.addEventListener("scroll",
 * onClose, true)`). The menu mounts and is gone before the next line runs.
 *
 * ▶ Measured three ways in one session: right-click alone → the menu opens;
 * **left-click then locator right-click → `[role="menuitem"]` count 0**;
 * left-click then `page.mouse.click` at the row's own box → the menu opens.
 * `probe-panelmenu.mjs` uses the locator form and is fine because ITS rows are
 * not in a scrolling container — do not copy that call into a scrolling panel.
 *
 * ⚠ This is a HARNESS fact, not a product defect: closing on scroll is what the
 * component is for, and a real right-click scrolls nothing.
 */
const wallRowLoc = panel.locator('[data-testid="model3d-tree"] button', { hasText: /^Basic Wall/ }).first();
const rowBox = await wallRowLoc.boundingBox();
await page.mouse.click(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2, { button: "right" });
await page.waitForTimeout(700);

/* ⚠⚠ `[role="menuitem"]` — VERIFIED AGAINST A PRINTED DOM DUMP, not invented.
   `ContextMenu.tsx` renders `<div role="menuitem" aria-disabled=…>`; the first
   spelling tried here was `getByRole("menuitem", {name})` and it reported 0 for
   a reason that had nothing to do with the name. Print, then assert. */
const menuItems = page.locator('[role="menuitem"]');
const menuLabels = await menuItems.allInnerTexts();
console.log(`  [dom] row menu items: ${JSON.stringify(menuLabels)}`);
d.check(menuLabels.length > 0, `the row context menu opened — ${menuLabels.length} item(s)`);
const frameIndex = menuLabels.indexOf("Frame this element");
const frameItem = frameIndex >= 0 ? menuItems.nth(frameIndex) : null;
d.check(frameIndex >= 0, `…and it offers Frame this element — items are ${menuLabels.join(" · ")}`);
const menuCount = frameItem ? 1 : 0;
/* ⚠⚠ Read as a VALUE, never as the absence of a class from a list. If the menu
   stopped carrying `aria-disabled` entirely the negated form would pass over an
   item nobody can see. A value has an answer whichever way it goes. */
const disabled = menuCount ? await frameItem.getAttribute("aria-disabled") : null;
d.check(
  disabled === "true",
  `…and it is DISABLED on an IFC row — aria-disabled is ${JSON.stringify(disabled)}; an enabled verb that ` +
    "does nothing reads as a broken camera rather than as the stated absence of IFC geometry",
);
/* ⚠ The CONTROL for the line above: the item BESIDE it is enabled, so
   "aria-disabled is true" is a fact about this verb and not about every row in
   every menu this panel renders. */
const copyIndex = menuLabels.indexOf("Copy properties");
const copyDisabled = copyIndex >= 0 ? await menuItems.nth(copyIndex).getAttribute("aria-disabled") : "absent";
d.check(
  copyIndex >= 0 && copyDisabled === null,
  `…and Copy properties in the SAME menu is ENABLED — aria-disabled is ${JSON.stringify(copyDisabled)}`,
);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
d.check((await menuItems.count()) === 0, "Escape closes the row menu");

process.exit(
  await d.report("Feature_list.md:205 — the BIM tree from a real IFC, in the same tree, with no faked viewport"),
);
