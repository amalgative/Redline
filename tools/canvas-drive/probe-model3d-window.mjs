/**
 * PROBE — **`Feature_list.md:354`, second clause**: *"enables resizing and
 * moving existing 3D model windows on the PDF"*. The windows in
 * `fixtures/model3d.pdf` are selected, dragged, resized and undone with real
 * mouse events, and the result is read back OFF THE PIXELS.
 *
 * ## ⚠⚠⚠ THE ORACLE, AND WHY IT IS NOT THE MARKUP MODEL
 *
 * The obvious oracle — ask the scene where the window is — **proves nothing**.
 * `resizeMarkup` writes the rect and the renderer reads the same rect, so a
 * probe reading it back is asking one module to confirm itself. `cf50f2ae`
 * recorded exactly this failure in its own camera arithmetic: an error in
 * `camera.ts` left that probe at 37/37 because probe and renderer shared the
 * module.
 *
 * ▶ So the oracle here is the **FRAME'S PAINTED BOUNDING BOX, in device pixels,
 * scanned out of the markup canvas** — `#3b6ea5` at full alpha, which is the
 * window frame's stroke and nothing else on this sheet (the fixture's page
 * content stream is `/Length 0`; the page is blank, so any coloured pixel is
 * ours).
 *
 * | a build that… | caught by | how |
 * |---|---|---|
 * | never draws the frame | the FLOOR | zero frame pixels — nothing to measure |
 * | draws it at the wrong place | the INITIAL bbox | compared against `/Rect` read from the FILE, not from the scene |
 * | has no grip on a window | the RESIZE delta | bbox does not move |
 * | resizes the model but never repaints | the RESIZE delta | bbox does not move |
 * | resizes by the wrong amount | the DELTA MAGNITUDE | measured against the drag distance in screen px |
 * | drags the WHOLE window when a grip was grabbed | the OPPOSITE CORNER | the anchored corner must not move |
 * | loses the window on undo | the UNDO check | bbox must return to where it started |
 * | treats the U3D window as unmovable because it cannot render U3D | the SECOND window | both carriers are dragged |
 *
 * ## ⚠⚠ WHAT WOULD STILL PASS — SAID OUT LOUD RATHER THAN IMPLIED
 *
 * - **A canonical→screen transform that is consistently wrong.** The renderer
 *   and the drag both go through `pdfToScreen`, so a shared error moves the
 *   expectation with the result. The INITIAL bbox check is the part that
 *   resists it — its expectation comes from the `/Rect` literal in
 *   `make-glb-fixture.mjs`, not from the app — but only at the fixture's
 *   unrotated, origin-CropBox page. ▶ `window.test.ts` owns the cropped and
 *   rotated cases and fails on a one-directional error; **do not "strengthen"
 *   this probe by trusting the app's own coordinates further.**
 * - **PERSISTENCE.** Pixels say nothing about what a save writes. Whether the
 *   moved `/Rect` reaches the file, and whether the model stream survives it
 *   byte-identically, is `window.export.test.ts`'s job and is measured there
 *   against real saved bytes. The two halves are deliberately separate
 *   instruments.
 * - A frame drawn with the right bbox but no corner brackets. The bracket
 *   count is not asserted; the bbox is what the clause is about.
 *
 *   node tools/canvas-drive/probe-model3d-window.mjs   (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

/* The fixture's two /Rect literals, from `tools/make-glb-fixture.mjs`. ⚠ These
   are the FILE's numbers, transcribed here so the initial expectation does not
   come from the code under test. */
const RICHMEDIA = { x: 72, y: 396, w: 324, h: 324 };
const U3D = { x: 72, y: 72, w: 324, h: 288 };

/** The window frame's stroke — `MarkupRenderer`'s `model3d` arm. */
const FRAME = [0x3b, 0x6e, 0xa5];

const d = await open({ sample: "model3d.pdf" });
const { page } = d;

/* ── ⚠⚠ PRINT THE DOM BEFORE ASSERTING ON IT ──────────────────────────────────
 *
 * A probe in this repo shipped three invented selectors on 2026-09-19 and TWO of
 * its checks were GREEN — one because the element did not exist, one because the
 * property was true by default. So: dump what is really there first.
 */
const canvases = await page.evaluate(() =>
  [...document.querySelectorAll("canvas")].map((c, i) => {
    const r = c.getBoundingClientRect();
    return { i, w: c.width, h: c.height, cssW: Math.round(r.width), cssH: Math.round(r.height), cls: c.className || "(none)" };
  }),
);
console.log(`  [dom] ${canvases.length} canvases: ${canvases.map((c) => `#${c.i} ${c.w}x${c.h} "${c.cls}"`).join(" | ")}`);
d.check(canvases.length > 0, "the app has canvases at all");

/**
 * The painted bounding box of the frame colour, across EVERY canvas.
 *
 * ⚠ Scanning all canvases rather than naming one: the stack has no stable
 * attribute to find the markup layer by, and the colour is unique to this sheet.
 * ⚠ `alpha > 128` excludes the 6% wash the same arm fills with, so this measures
 * the STROKE — an outline, not a region.
 * ⚠ Returns null rather than an empty box when nothing matched, so "no frame"
 * and "a frame at 0,0" cannot be confused.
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
        continue; // a WebGL canvas has no 2d context — the Model view's own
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

/** Click somewhere with nothing under it, so selection chrome cannot inflate a box. */
async function deselect() {
  await d.clickCanonical(560, 760);
  await page.waitForTimeout(250);
}

await deselect();
const initial = await frameBox();
console.log(`  [px] initial frame box: ${initial ? JSON.stringify(initial) : "NONE"}`);

/* ── The floor ─────────────────────────────────────────────────────────────── */

d.check(
  initial !== null && initial.hits > 200,
  `the 3D model windows are PAINTED on the sheet — ${initial ? `${initial.hits} frame pixels` : "none at all"}. ` +
    "Without this floor every geometric check below would be comparing two absent boxes, which is the vacuity trap.",
);
if (!initial) process.exit(await d.report("Feature_list.md:354 — resize and move an existing 3D model window"));

/* ── The frame lands where the FILE says, not where the app says ───────────── */

const both = { x: RICHMEDIA.x, y: U3D.y, x1: RICHMEDIA.x + RICHMEDIA.w, y1: RICHMEDIA.y + RICHMEDIA.h };
const tl = await d.toClient(both.x, both.y1, PAGE);
const br = await d.toClient(both.x1, both.y, PAGE);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
console.log(`  [px] expected from /Rect: left ${tl.x.toFixed(1)} top ${tl.y.toFixed(1)} right ${br.x.toFixed(1)} bottom ${br.y.toFixed(1)}`);

d.check(
  near(initial.minX, tl.x, 6) && near(initial.maxX, br.x, 6),
  `the frames span the /Rect's X range — painted [${initial.minX.toFixed(1)}, ${initial.maxX.toFixed(1)}], ` +
    `the FILE says [${tl.x.toFixed(1)}, ${br.x.toFixed(1)}]`,
);
d.check(
  near(initial.minY, tl.y, 6) && near(initial.maxY, br.y, 6),
  `…and its Y range — painted [${initial.minY.toFixed(1)}, ${initial.maxY.toFixed(1)}], ` +
    `the FILE says [${tl.y.toFixed(1)}, ${br.y.toFixed(1)}]. ⚠ Canonical is Y-UP and the screen is Y-down; ` +
    "a frame drawn without the flip passes every X check and fails only here.",
);

/* ── Both windows are there, not just the one we can render ────────────────── */

const rows = await page.evaluate(() =>
  [...document.querySelectorAll("tbody tr")].map((r) => r.innerText.replace(/\s+/g, " ").trim()),
);
const windowRows = rows.filter((t) => /3D Model Window/i.test(t));
console.log(`  [dom] markup rows: ${rows.length}; 3D Model Window rows: ${windowRows.length}`);
d.check(
  windowRows.length === 2,
  `both model windows are listed as markups — found ${windowRows.length}. ⚠ The /3D one carries U3D, which ` +
    "§H10.1 refuses to RENDER; that is a decision about pixels and must not make its frame unmovable.",
);

/* ── ⚠⚠ THE MOVE ───────────────────────────────────────────────────────────── */

/* Select the /RichMedia window by its middle, then drag the BODY.
   ⚠ Two gestures, not one: `SelectTool` only offers grips on an already-selected
   markup (`tools.ts` — the grip branch precedes the body hit, but both require
   `selected.length === 1`). A single drag from cold is a move, never a resize. */
const midX = RICHMEDIA.x + RICHMEDIA.w / 2;
const midY = RICHMEDIA.y + RICHMEDIA.h / 2;
await d.clickCanonical(midX, midY);
await page.waitForTimeout(300);

const DX = 60;
const DY = -40; // canonical Y-up: negative is DOWN the screen
await d.dragCanonical(midX, midY, midX + DX, midY + DY);
await page.waitForTimeout(400);
await deselect();
const moved = await frameBox();
console.log(`  [px] after move: ${moved ? JSON.stringify(moved) : "NONE"}`);

const scale = (await d.toClient(1, 0, PAGE)).x - (await d.toClient(0, 0, PAGE)).x;
console.log(`  [px] one canonical point = ${scale.toFixed(3)} screen px`);

/**
 * ⚠⚠ **THE BOX IS THE UNION OF BOTH WINDOWS, AND TWO OF ITS FOUR EDGES ARE
 * PINNED BY THE ONE THAT DID NOT MOVE.** This probe first asserted on `minX`
 * and `maxY` and failed with *"shifted 0.0 px"* on a drag that had plainly
 * worked — the two windows share x = 72..396, so the U3D frame holds the left
 * edge, and it sits lower on the sheet, so it holds the bottom. **The
 * instrument was wrong, not the product.** Recorded rather than quietly fixed:
 * a union oracle can only be read on the edges the moved object actually owns.
 *
 * ▶ The dragged window goes RIGHT and DOWN, so it alone defines `maxX` and
 * `minY`. And the other two edges NOT moving is itself worth asserting — a
 * build that dragged both windows at once would pass every check that looked
 * only at the edges that were supposed to move.
 */
d.check(
  moved !== null && near(moved.maxX - initial.maxX, DX * scale, 5),
  `dragging the window's body MOVED it — its right edge shifted ${moved ? (moved.maxX - initial.maxX).toFixed(1) : "?"} px in X, ` +
    `and ${DX} canonical points is ${(DX * scale).toFixed(1)} px`,
);
d.check(
  moved !== null && near(moved.minY - initial.minY, -DY * scale, 5),
  `…and its top edge down the screen by ${moved ? (moved.minY - initial.minY).toFixed(1) : "?"} px against an expected ${(-DY * scale).toFixed(1)}`,
);
d.check(
  moved !== null && near(moved.minX, initial.minX, 2) && near(moved.maxY, initial.maxY, 2),
  `⚠⚠ …and the OTHER window did not move with it — the union's left/bottom edges are pinned by the U3D frame and ` +
    `read ${moved ? `${moved.minX.toFixed(1)}/${moved.maxY.toFixed(1)}` : "?"} against ${initial.minX.toFixed(1)}/${initial.maxY.toFixed(1)}. ` +
    "A build that dragged the whole selection would pass both checks above and fail only here.",
);

/* ── ⚠⚠⚠ THE RESIZE ────────────────────────────────────────────────────────── */

/* The window is now at RICHMEDIA + (DX, DY). Grab its NE grip and pull it out. */
const nx = RICHMEDIA.x + DX;
const ny = RICHMEDIA.y + DY;
const neX = nx + RICHMEDIA.w;
const neY = ny + RICHMEDIA.h;

await d.clickCanonical(nx + RICHMEDIA.w / 2, ny + RICHMEDIA.h / 2);
await page.waitForTimeout(300);

const GROW = 70;
await d.dragCanonical(neX, neY, neX + GROW, neY + GROW);
await page.waitForTimeout(400);
await deselect();
const resized = await frameBox();
console.log(`  [px] after resize: ${resized ? JSON.stringify(resized) : "NONE"}`);

d.check(
  resized !== null && near(resized.maxX - moved.maxX, GROW * scale, 6),
  `the NE grip RESIZED the window — its right edge moved ${resized ? (resized.maxX - moved.maxX).toFixed(1) : "?"} px ` +
    `against an expected ${(GROW * scale).toFixed(1)}`,
);
d.check(
  resized !== null && near(resized.minY - moved.minY, -GROW * scale, 6),
  `…and its top edge by ${resized ? (resized.minY - moved.minY).toFixed(1) : "?"} px (screen Y-down) against ${(-GROW * scale).toFixed(1)}`,
);
/* ⚠⚠ THE CHECK THAT TELLS A RESIZE FROM A MOVE, and without it both gestures
   produce "the box changed" and the probe cannot distinguish them. The corner
   OPPOSITE the grip is anchored and must not have moved at all. */
d.check(
  resized !== null && near(resized.minX, moved.minX, 3),
  `⚠ the ANCHORED corner stayed put — left edge ${resized ? resized.minX.toFixed(1) : "?"} vs ${moved.minX.toFixed(1)}. ` +
    "A whole-window drag would have moved it, so this is what separates resize from move.",
);

/* ── Undo returns it, twice ────────────────────────────────────────────────── */

await page.keyboard.press(`${d.accel}+z`);
await page.waitForTimeout(400);
await deselect();
const undone1 = await frameBox();
d.check(
  undone1 !== null && near(undone1.maxX, moved.maxX, 4) && near(undone1.minY, moved.minY, 4),
  `undo reverses the RESIZE — box right/top back to ${undone1 ? `${undone1.maxX.toFixed(1)}/${undone1.minY.toFixed(1)}` : "?"}, ` +
    `expected ${moved.maxX.toFixed(1)}/${moved.minY.toFixed(1)}`,
);

await page.keyboard.press(`${d.accel}+z`);
await page.waitForTimeout(400);
await deselect();
const undone2 = await frameBox();
d.check(
  undone2 !== null && near(undone2.minX, initial.minX, 4) && near(undone2.maxY, initial.maxY, 4),
  `…and a second undo reverses the MOVE, back to the /Rect the file opened with — ` +
    `${undone2 ? `${undone2.minX.toFixed(1)}/${undone2.maxY.toFixed(1)}` : "?"} vs ${initial.minX.toFixed(1)}/${initial.maxY.toFixed(1)}`,
);

/* ── The U3D window moves too ──────────────────────────────────────────────── */

const u3dMid = { x: U3D.x + U3D.w / 2, y: U3D.y + U3D.h / 2 };
await d.clickCanonical(u3dMid.x, u3dMid.y);
await page.waitForTimeout(300);
await d.dragCanonical(u3dMid.x, u3dMid.y, u3dMid.x + 50, u3dMid.y);
await page.waitForTimeout(400);
await deselect();
const afterU3d = await frameBox();
d.check(
  afterU3d !== null && near(afterU3d.maxX - undone2.maxX, 50 * scale, 6),
  `⚠⚠ the U3D window — the one whose MESH we refuse to draw — moves like any other: right edge +` +
    `${afterU3d ? (afterU3d.maxX - undone2.maxX).toFixed(1) : "?"} px against ${(50 * scale).toFixed(1)}. ` +
    "§H10.1's honest-degrade ruling is about rendering a model, not about placing its window.",
);

/* ── No page errors ────────────────────────────────────────────────────────── */

d.check(
  d.pageErrors.length === 0,
  `no uncaught page errors during the run — saw ${d.pageErrors.length}${d.pageErrors.length ? `: ${d.pageErrors.join(" | ")}` : ""}`,
);

process.exit(
  await d.report("Feature_list.md:354 (second clause) — resizing and moving existing 3D model windows"),
);
