/**
 * PROBE — §H10.2's Model view **renders a glTF that arrived inside a PDF**, and
 * refuses to fake the U3D annotation sitting on the same page.
 *
 * ⚠⚠ **RULE 81: no UI ships without a probe in the same commit.** And the harder
 * half of that rule, from `CLAUDE.md`: *"a guard that can only be satisfied by
 * the thing existing is not the same as one that proves it RENDERED. 'Some
 * pixels changed' passes on a grey box."* §H10.1 names that exact failure — *"a
 * viewport that shows a grey box where a Revit model should be"* — so this
 * probe's oracle is built to tell those apart and nothing else would do.
 *
 * ## ⚠⚠⚠ THE ORACLE, AND WHAT IT ACTUALLY DISTINGUISHES
 *
 * `fixtures/model-frame.glb` is **three concentric bands**: a blue square, a gap
 * of nothing, and a red frame. A scan line down the middle of the viewport must
 * therefore read
 *
 *     background · RED · background · BLUE · background · RED · background
 *
 * and the band edges must land roughly where `src/engine/model3d/camera.ts` says
 * they will, on both axes.
 *
 * | a renderer that… | caught by | verdict |
 * |---|---|---|
 * | draws a grey box | the band sequence | ✗ one band, no hole, no colour |
 * | draws nothing | the drawn-pixel floor | ✗ nothing to read |
 * | draws at a grossly wrong scale | the model-unit edges | ✗ edges in the wrong place |
 * | loads only one of the two meshes | the colour census | ✗ a band missing |
 * | ignores the viewport aspect | the PIXEL-RATIO check | ✗ a square frame projects oblong |
 * | frames the wrong subtree | the Marker/Assembly change | ✗ red does not leave and return |
 *
 * ## ⚠⚠⚠ WHAT WOULD STILL PASS — MEASURED BY MUTATION, NOT REASONED ABOUT
 *
 * - **The fixture is SYMMETRIC**, so a render that is MIRRORED, rotated by 180°
 *   or seen from behind passes. Deliberate: a chiral fixture would make every
 *   band assertion orientation-dependent. It is why the second oracle below is a
 *   CHANGE rather than a state.
 * - ⚠⚠ **An error in `camera.ts`'s own arithmetic passes**, and this was
 *   measured, not predicted: dropping the aspect term from `fitDistance` and
 *   scaling the distance by 0.72 left this probe at **37/37 PASSED**. The
 *   model-unit checks convert pixels through the very module the renderer frames
 *   with, so the render and the expectation move together. ▶ `camera.test.ts`
 *   owns that half and failed 2 of 13 on the same mutation. **The division is
 *   not incidental — do not "strengthen" this probe by trusting those numbers
 *   further.**
 * - ⚠ The **pixel-ratio** check below is the part that does NOT consult
 *   `camera.ts`, and it exists because a projection ignoring the viewport aspect
 *   ALSO passed here once, on tolerances that were three times too wide.
 *
 * ⚠ Background is read as **alpha 0**, not as a colour. The renderer clears
 * transparent so the panel's CSS paints the background and the view follows the
 * theme; a side effect is that "nothing was drawn here" is unambiguous in a way
 * no colour comparison could be.
 *
 *   node tools/canvas-drive/probe-model3d.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";
import { FRAME_INNER, FRAME_OUTER, MARKER_HALF } from "../make-glb-fixture.mjs";

/* ⚠ The fixture, not `sample.pdf`: it is the only file in the corpus with any
   3D content at all — measured zero /3D, zero /RichMedia, zero PRC/U3D across
   all 11 before it was generated. */
const d = await open({ sample: "model3d.pdf" });
const { page } = d;

/* ── ⚠⚠ VERIFY EVERY SELECTOR AGAINST THE LIVE DOM BEFORE ASSERTING ON IT ───
 *
 * A probe in this repo shipped three invented selectors on 2026-09-19 and TWO
 * of the resulting checks were GREEN — one because the element did not exist,
 * one because the property was true by default. So: query the page and print
 * what is really there, before anything depends on it.
 */
const rail = page.getByRole("toolbar", { name: "Panels" }).first();
d.check((await rail.count()) === 1, "the activity rail is on screen");
const railLabels = await rail.getByRole("button").evaluateAll((els) =>
  els.map((e) => `${e.getAttribute("aria-label")}${e.getAttribute("aria-disabled") === "true" ? " (disabled)" : ""}`),
);
console.log(`  [dom] rail buttons: ${railLabels.join(" | ")}`);
d.check(railLabels.includes("3D Model"), `the rail carries a "3D Model" button — it has ${railLabels.length} buttons`);
/* ⚠⚠ Read as a VALUE, never as the ABSENCE of "(disabled)" from the list above.
   `probeAssertionShape.test.ts` refused the negated form on this probe's first
   gate run, and it was right to: if the rail's markup ever stopped carrying
   `aria-disabled`, the string would never appear and the check would pass over
   a panel nobody can click. A value has an answer whichever way it goes. */
const modelDisabled = await rail
  .getByRole("button", { name: "3D Model", exact: true })
  .first()
  .getAttribute("aria-disabled");
d.check(
  modelDisabled === "false",
  `…and it is ENABLED — aria-disabled is ${JSON.stringify(modelDisabled)}; a \`planned\` panel reads "true"`,
);

/* ── open it ────────────────────────────────────────────────────────────── */

d.check(await d.openPanel("3D Model"), "the 3D Model panel opens from the rail");
const panel = page.locator('[data-testid="model3d-panel"]').first();
await panel.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
d.check(await panel.isVisible(), "the Model view is on screen");

const testids = await panel.evaluateAll((els) =>
  els.flatMap((e) => [...e.querySelectorAll("[data-testid]")].map((n) => n.getAttribute("testid") ?? n.dataset.testid)),
);
console.log(`  [dom] panel testids: ${testids.join(" | ")}`);

/* The renderer loads asynchronously; wait for the summary the reader produces. */
const summary = panel.locator('[data-testid="model3d-summary"]');
await summary.waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
const summaryText = (await summary.count()) ? await summary.innerText() : "";
console.log(`  [dom] summary: ${JSON.stringify(summaryText)}`);

const problem = panel.locator('[data-testid="model3d-problem"]');
d.check(
  (await problem.count()) === 0,
  `nothing refused to load — ${(await problem.count()) ? await problem.innerText() : ""}`,
);

/* ── the PDF → glTF path, read off the panel ─────────────────────────────── */

d.check(/frame\.glb/.test(summaryText), "the model the panel loaded is the one embedded in the PDF");
d.check(/GLB · glTF 2\.0/.test(summaryText), "…read as a GLB container, glTF 2.0");
d.check(/2 meshes/.test(summaryText) && /3 nodes/.test(summaryText), "…with the fixture's mesh and node counts");

/* ⚠⚠ §H10.1's OTHER row, on the SAME page: the U3D annotation is reported and
   not rendered. A panel that showed a viewport for it would be the Flag
   mistake §H10.1 names. */
const degrade = panel.locator('[data-testid="model3d-degrade"]');
const degradeText = (await degrade.count()) ? await degrade.innerText() : "";
console.log(`  [dom] degrade: ${JSON.stringify(degradeText)}`);
d.check(/U3D/.test(degradeText), "the U3D annotation on the same page is NAMED");
d.check(/kept intact when you save/.test(degradeText), "…and stated to survive a save — §H10.1's actual promise");
d.check(/not rendered in this build/.test(degradeText), "…and stated NOT to be rendered — refusing to fake it");

/* §H10.2's one engine contribution: the rect, in PDF points, Y-up. */
const rect = panel.locator('[data-testid="model3d-rect"]');
const rectText = (await rect.count()) ? await rect.innerText() : "";
console.log(`  [dom] rect: ${JSON.stringify(rectText)}`);
d.check(/324 × 324 pt at \(72, 396\)/.test(rectText), "the annotation's rect is shown in PDF points, Y-UP and unflipped");

/* ── ⚠⚠⚠ THE PIXEL ORACLE ────────────────────────────────────────────────── */

/**
 * Read one scan line off the WebGL canvas and run-length it.
 *
 * ⚠ Runs shorter than `MIN_RUN` are folded away: `antialias: true` blends the
 * band edges over a pixel or two, and a raw run-length would report a dozen
 * one-pixel bands that mean nothing.
 */
const MIN_RUN = 3;
async function scan(axis) {
  return await page.evaluate(
    ({ axis, minRun }) => {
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
      const at = (x, y) => {
        const i = (y * w + x) * 4;
        const [r, g, b, a] = [px[i], px[i + 1], px[i + 2], px[i + 3]];
        if (a < 32) return "b";
        if (r > 150 && g < 90 && b < 90) return "R";
        if (b > 150 && r < 90 && g < 90) return "B";
        return "?";
      };
      const n = axis === "y" ? h : w;
      const line = [];
      for (let i = 0; i < n; i++) line.push(axis === "y" ? at(w >> 1, i) : at(i, h >> 1));

      const runs = [];
      for (let i = 0; i < line.length; i++) {
        if (runs.length && runs[runs.length - 1].k === line[i]) runs[runs.length - 1].end = i;
        else runs.push({ k: line[i], start: i, end: i });
      }
      const kept = runs.filter((r) => r.end - r.start + 1 >= minRun);
      // Merge neighbours of the same kind left behind by dropping short runs.
      const merged = [];
      for (const r of kept) {
        if (merged.length && merged[merged.length - 1].k === r.k) merged[merged.length - 1].end = r.end;
        else merged.push({ ...r });
      }
      /* Colour census over the WHOLE image, for the "is there any red at all"
         question the tree→canvas check asks. */
      let red = 0;
      let blue = 0;
      let drawn = 0;
      for (let i = 0; i < w * h; i++) {
        const a = px[i * 4 + 3];
        if (a < 32) continue;
        drawn++;
        const [r, g, b] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
        if (r > 150 && g < 90 && b < 90) red++;
        else if (b > 150 && r < 90 && g < 90) blue++;
      }
      return { w, h, n, runs: merged, red, blue, drawn, total: w * h };
    },
    { axis, minRun: MIN_RUN },
  );
}

const vert = await scan("y");
d.check(!vert.error, `the canvas can be read back — ${vert.error ?? `${vert.w} × ${vert.h}`}`);
console.log(`  [px] canvas ${vert.w} × ${vert.h}, drawn ${vert.drawn}/${vert.total}, red ${vert.red}, blue ${vert.blue}`);
console.log(`  [px] vertical: ${vert.runs.map((r) => `${r.k}[${r.start}-${r.end}]`).join(" ")}`);

/* ⚠ The ANTI-VACUITY floor first: a canvas where nothing was drawn would make
   every band assertion below pass over an empty sequence. Assert the
   population, not the absence of a complaint (`CLAUDE.md`'s doorCensus rule). */
d.check(vert.drawn > vert.total * 0.05, `something was actually drawn — ${vert.drawn} of ${vert.total} pixels`);
d.check(vert.red > 0 && vert.blue > 0, `BOTH meshes rendered — ${vert.red} red px, ${vert.blue} blue px`);

const SEQUENCE = ["b", "R", "b", "B", "b", "R", "b"];
const vertSeq = vert.runs.map((r) => r.k);
d.check(
  JSON.stringify(vertSeq) === JSON.stringify(SEQUENCE),
  `⚠⚠⚠ the vertical scan reads ${SEQUENCE.join("·")} — got ${vertSeq.join("·")} ` +
    `(a grey box reads one band, an empty canvas none)`,
);

const horiz = await scan("x");
console.log(`  [px] horizontal: ${horiz.runs.map((r) => `${r.k}[${r.start}-${r.end}]`).join(" ")}`);
const horizSeq = horiz.runs.map((r) => r.k);
d.check(
  JSON.stringify(horizSeq) === JSON.stringify(SEQUENCE),
  `the horizontal scan reads the same bands — got ${horizSeq.join("·")}`,
);

/* ── the bands land where the camera arithmetic says ──────────────────────── */

/**
 * The visible half-height at the target plane, in MODEL units, computed by the
 * engine's own module against the canvas that is actually on screen.
 *
 * ⚠ This is the SECOND instrument. `camera.ts` decides where to stand; three.js
 * decides how to project and rasterise. If they disagreed, the bands would land
 * in the wrong place and this is what would say so.
 */
const fit = await page.evaluate(
  async ({ outer }) => {
    const { fitBox, halfExtentAtTarget } = await import("/src/engine/model3d/camera.ts");
    const c = document.querySelector('[data-testid="model3d-canvas"]');
    const aspect = c.clientWidth / c.clientHeight;
    const f = fitBox({ min: [-outer, -outer, 0], max: [outer, outer, 0] }, { fovDeg: 45, aspect, margin: 1.25 });
    return { aspect, distance: f.distance, halfHeight: halfExtentAtTarget(f.distance, 45) };
  },
  { outer: FRAME_OUTER },
);
console.log(`  [fit] aspect ${fit.aspect.toFixed(3)}, distance ${fit.distance.toFixed(3)}, halfHeight ${fit.halfHeight.toFixed(3)}`);

/** A run boundary, as a model coordinate on the given axis. */
const modelAt = (pixel, n, axis) => {
  const ndc = 1 - (2 * (pixel + 0.5)) / n;
  return Math.abs(ndc) * fit.halfHeight * (axis === "x" ? fit.aspect : 1);
};

/**
 * ⚠ Tolerance in MODEL units — a floor on GROSS mis-scaling, and nothing finer.
 *
 * ⚠⚠ **MEASURED, not guessed, and the first value was 8× too loose.** On a
 * correct render the four boundaries land within **0.008** model units of the
 * geometry (1.005 for 1.0, 0.458 for 0.45, 0.201 for 0.2). One pixel is worth
 * about 0.016 here, so 0.05 is roughly three pixels: tight enough to mean
 * something, loose enough that a repaint at a different panel width does not
 * fail it. The ASPECT defect is caught by the pixel-isotropy check below
 * instead, which has far less noise in it.
 */
const TOL = 0.05;
for (const [name, s, axis] of [
  ["vertical", vert, "y"],
  ["horizontal", horiz, "x"],
]) {
  if (s.runs.length !== SEQUENCE.length) continue;
  /* runs: b R b B b R b → indices 1 and 5 are the frame, 3 is the marker. */
  const frameOuterTop = modelAt(s.runs[1].start, s.n, axis);
  const frameInnerTop = modelAt(s.runs[1].end, s.n, axis);
  const markerTop = modelAt(s.runs[3].start, s.n, axis);
  d.check(
    Math.abs(frameOuterTop - FRAME_OUTER) < TOL * 2,
    `${name}: the frame's OUTER edge is at ${frameOuterTop.toFixed(3)} model units, expected ${FRAME_OUTER}`,
  );
  d.check(
    Math.abs(frameInnerTop - FRAME_INNER) < TOL,
    `${name}: the frame's INNER edge (the hole) is at ${frameInnerTop.toFixed(3)}, expected ${FRAME_INNER}`,
  );
  d.check(
    Math.abs(markerTop - MARKER_HALF) < TOL,
    `${name}: the marker's edge is at ${markerTop.toFixed(3)}, expected ${MARKER_HALF}`,
  );
}

/**
 * ⚠⚠⚠ **THE ASPECT CHECK, AND IT IS A RATIO OF PIXELS ON PURPOSE.**
 *
 * The fixture's frame is SQUARE. Under a correct perspective projection on a
 * square-pixel canvas its projected width and height must be the same number of
 * PIXELS, whatever the viewport's shape. So `spanX / spanY` is 1, and it is 1
 * without consulting `camera.ts` at all.
 *
 * ▶ **That independence is the point, and it was found by mutation.** The
 * model-unit checks above convert pixels through `camera.ts` — the SAME module
 * the renderer frames with — so an error in the framing arithmetic moves the
 * render and the expectation together and the boundaries still read 0.45 and
 * 1.0. Measured: dropping the aspect term from `fitDistance` and scaling the
 * distance by 0.72 left this probe at **37/37 PASSED**, while
 * `camera.test.ts` failed 2 of 13. A projection that ignores the viewport
 * aspect — `camera.ts` untouched — also passed, on tolerances that turned out
 * to be three times too wide.
 *
 * ▶ So the division of labour is explicit: **`camera.test.ts` owns the
 * arithmetic, this ratio owns the projection**, and the model-unit checks above
 * are a gross-scale floor rather than the aspect oracle they were first written
 * as. Measured on a correct render: 1.000. With the renderer's aspect forced to
 * 1: 1.127. Pixel quantisation on a ~126-pixel span is under 1%.
 */
if (vert.runs.length === SEQUENCE.length && horiz.runs.length === SEQUENCE.length) {
  const spanY = vert.runs[5].end - vert.runs[1].start;
  const spanX = horiz.runs[5].end - horiz.runs[1].start;
  const ratio = spanX / spanY;
  d.check(spanY > 40 && spanX > 40, `the frame spans enough pixels to measure — ${spanX} × ${spanY}`);
  d.check(
    Math.abs(ratio - 1) < 0.04,
    `a SQUARE frame projects square: ${spanX} px wide / ${spanY} px tall = ${ratio.toFixed(3)} — ` +
      `the viewport aspect is honoured`,
  );
  d.check(
    fit.aspect > 1.05 || fit.aspect < 0.95,
    `…and the control: the canvas is NOT square (aspect ${fit.aspect.toFixed(3)}), so that ratio meant something`,
  );
}

/* ── §H10.3's tree, and tree → canvas framing ────────────────────────────── */

const tree = panel.locator('[data-testid="model3d-tree"]');
d.check((await tree.count()) === 1, "the model tree is rendered");
const rows = await tree.locator("button").allInnerTexts();
console.log(`  [dom] tree rows: ${rows.join(" | ")}`);
d.check(
  JSON.stringify(rows) === JSON.stringify(["Assembly", "Frame", "Marker"]),
  `the tree is the glTF node hierarchy — got ${rows.join(", ")}`,
);

await tree.locator("button", { hasText: /^Marker$/ }).first().click();
await page.waitForTimeout(800);
const framed = await scan("y");
console.log(`  [px] after framing Marker: red ${framed.red}, blue ${framed.blue}, drawn ${framed.drawn}`);
/* ⚠⚠ A CHANGE, not a state — this is the half of the oracle a symmetric
   fixture cannot give and a static screenshot cannot prove. Framing the marker
   puts the red frame entirely outside the viewport. */
d.check(framed.red === 0, `framing Marker pushes the red frame off screen — ${framed.red} red px remain`);
d.check(
  framed.blue > vert.blue * 3,
  `…and the marker fills the view: ${framed.blue} blue px, was ${vert.blue}`,
);

const props = panel.locator('[data-testid="model3d-props"]');
const propsText = (await props.count()) ? await props.innerText() : "";
console.log(`  [dom] props: ${JSON.stringify(propsText)}`);
d.check(/IfcColumn/.test(propsText), "§H10.3 — the node's glTF `extras` are shown as its property set");
d.check(/MARKER-0001/.test(propsText), "…including its GlobalId");

await tree.locator("button", { hasText: /^Assembly$/ }).first().click();
await page.waitForTimeout(800);
const restored = await scan("y");
console.log(`  [px] after framing Assembly: red ${restored.red}, blue ${restored.blue}`);
d.check(restored.red > 0, `framing Assembly brings the whole model back — ${restored.red} red px`);
d.check(restored.blue > 0, `…and the marker with it — ${restored.blue} blue px`);

/* ── the orbit is a real gesture, not a slider ───────────────────────────── */

const box = await panel.locator('[data-testid="model3d-canvas"]').boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.down();
for (let i = 1; i <= 6; i++) {
  await page.mouse.move(box.x + box.width / 2 + i * 12, box.y + box.height / 2 + i * 6);
  await page.waitForTimeout(30);
}
await page.mouse.up();
await page.waitForTimeout(600);
const turned = await scan("y");
console.log(`  [px] after an orbit drag: red ${turned.red}, blue ${turned.blue}, drawn ${turned.drawn}`);
/* ⚠ The model is a FLAT sheet, so turning it must reduce its projected area —
   "the image changed" alone would also be true of a renderer that jittered. */
d.check(
  turned.drawn > 0 && turned.drawn < restored.drawn,
  `the drag turned a flat model away from the camera: ${turned.drawn} px drawn, was ${restored.drawn}`,
);

process.exit(await d.report("§H10.2's Model view renders a PDF-embedded glTF, and refuses to fake the U3D beside it"));
