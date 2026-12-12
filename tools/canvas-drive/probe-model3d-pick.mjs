/**
 * PROBE — `spec.md` §44.2's OTHER direction: **clicking a mesh in the Model
 * view selects that node's row in the tree.**
 *
 * Tree→canvas framing shipped with `cf50f2ae`. This is canvas→tree, and it is
 * the half §44 has been half-done on since.
 *
 * ## ⚠⚠⚠ glTF ONLY — AND THAT IS NOT A SHORTCUT IN THIS PROBE
 *
 * `c9e66ac5` **clears the viewport for an IFC** and prints the reason: §H10.1a's
 * route 1 parses metadata, not geometry, so an IFC has **nothing to raycast
 * against**. Picking therefore exists on the glTF path and nowhere else, and
 * `Model3DPanel.tsx`'s `onCanvasPick` returns early on `kind !== "gltf"` so a
 * click on that blank canvas cannot quietly clear a row the tree owns.
 * ▶ **§44.2 is NOT closed for IFC.** Making it true there needs IFC geometry,
 * which §H10.1a rules out as multi-month CSG work.
 *
 * ## ⚠⚠⚠ THE ORACLE — *WHICH* NODE, FROM THE CANVAS, BY POSITION
 *
 * *"Clicking selects something"* passes on a build that always selects the first
 * node. So the oracle is built on `fixtures/model-frame.glb`'s three concentric
 * bands — a blue square, a gap of NOTHING, and a red frame, chosen by `cf50f2ae`
 * precisely because a cube's silhouette is a filled rectangle:
 *
 *     click the RED frame   → the tree's row must become **Frame**  (`node:1`)
 *     click the BLUE centre → the tree's row must become **Marker** (`node:2`)
 *     click the GAP between → **NOTHING** must be selected
 *
 * | a build that… | caught by | verdict |
 * |---|---|---|
 * | always selects the first node | red→Frame then blue→Marker | ✗ one of the two is wrong |
 * | selects the root / the whole assembly | the row's `data-node-id` | ✗ `node:0` is never pickable |
 * | keeps the last selection on a miss | the GAP click | ✗ a row is still lit |
 * | never ran the handler at all | the GAP click, after a HIT | ✗ nothing changed, and something had to |
 * | reframes the camera on a pick | the bands after the BLUE click | ✗ the frame flies off screen |
 * | selects at the end of an ORBIT DRAG | the drag step, released ON the marker | ✗ a row lights up |
 * | forgets the canvas's client offset | every colour check | ✗ the ray lands elsewhere |
 * | selects a row but never reveals it | the squeezed-tree scroll check | ✗ `scrollTop` stays 0 |
 *
 * ⚠ **Every click target is found by READING THE RENDERED PIXELS BACK**, not by
 * computing where the geometry ought to project. The point's colour is verified
 * in the same `evaluate` that returns its page coordinates, so each check says
 * *"I clicked a pixel that was red/blue/transparent at that moment"*.
 *
 * ## ⚠⚠⚠ WHAT WOULD STILL PASS — SAID PLAINLY, NOT REASONED AWAY
 *
 * - ⚠⚠ **A RAYCAST WHOSE NDC IS MIRRORED IN X, IN Y, OR ROTATED 180° PASSES
 *   EVERY CHECK HERE.** The fixture is symmetric about both axes and about its
 *   centre, deliberately (`tools/make-glb-fixture.mjs`: a chiral fixture would
 *   make every band assertion orientation-dependent), so the mirror of a red
 *   pixel is red, of a blue pixel blue, and of the gap the gap. ▶ **That half is
 *   owned by `src/engine/model3d/camera.test.ts`** — `pointerToNdc` lives in
 *   `camera.ts` for exactly this reason and its four corners are pinned by name
 *   there. Proved by mutation: flipping the y sign leaves this probe green and
 *   fails 3 of those 18 tests. **Do not "strengthen" this probe by trusting its
 *   colour checks to cover the sign convention.**
 * - ⚠ **A device-pixel-ratio scaling error passes.** Headless Chromium runs at
 *   `devicePixelRatio` 1, so the canvas's drawing buffer and its CSS box are the
 *   same number of pixels and `rect.width` vs `canvas.width` is undecidable
 *   here. Nothing in this repo measures that; it is a known blind spot.
 * - ⚠ **An error in `camera.ts`'s FRAMING arithmetic passes**, for the same
 *   reason `probe-model3d.mjs` records: the targets are found by scanning the
 *   rendered image, so the render and the expectation move together.
 *   `camera.test.ts` owns that half too.
 * - ⚠⚠ **THE *FIRST* "did not reframe" CHECK IS NEARLY VACUOUS, AND ONLY THE
 *   SECOND ONE CATCHES IT — measured.** Driven with `onCanvasPick` calling
 *   `frame()` instead of `select()`, the check after the RED click still
 *   passed: the Frame's bounding box is the whole model's bounding box, so
 *   framing it reproduces the view almost exactly. The MARKER click is what
 *   fails (`b·B·b` — the red frame flies off screen). ▶ Kept as a pair anyway,
 *   because the red one pins the edge to the pixel and the blue one pins the
 *   sequence; **do not delete the blue one as a duplicate.**
 * - ⚠ **The scroll check needs the tree SQUEEZED to mean anything.** `.m3d-tree`
 *   is `max-height: 200px; overflow: auto` and the fixture has three rows of
 *   ~18px, so on the shipped stylesheet the container never scrolls and the
 *   assertion would be vacuous — the exact shape `CLAUDE.md` warns about. This
 *   probe injects a `max-height` that makes it scrollable and asserts
 *   `scrollHeight > clientHeight` FIRST, so the population being filtered is
 *   checked before the filter is.
 *
 *   node tools/canvas-drive/probe-model3d-pick.mjs   (see README.md for setup)
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";

/* ⚠ Resolved exactly as `drive.mjs` resolves its own sample — one answer to
   "where are the fixtures", not two that can disagree. */
const FIXTURES =
  process.env.AMED_FIXTURES ||
  fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/probe-model3d-pick\.mjs$/, "fixtures");
const IFC = `${FIXTURES}/model-building.ifc`;
if (!existsSync(IFC)) {
  console.error(`the IFC fixture is missing: ${IFC}\n  Regenerate with: node tools/make-ifc-fixture.mjs`);
  process.exit(2);
}

const d = await open({ sample: "model3d.pdf" });
const { page } = d;

/* ── ⚠⚠ VERIFY EVERY SELECTOR AGAINST THE LIVE DOM BEFORE ASSERTING ON IT ───
 *
 * A probe here shipped three invented selectors on 2026-09-19 and TWO of the
 * resulting checks were GREEN — one because the element did not exist, one
 * because the property was true by default. Print what is really there first.
 */
const rail = page.getByRole("toolbar", { name: "Panels" }).first();
d.check((await rail.count()) === 1, "the activity rail is on screen");
const railLabels = await rail
  .getByRole("button")
  .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
console.log(`  [dom] rail buttons: ${railLabels.join(" | ")}`);
d.check(railLabels.includes("3D Model"), `the rail carries a "3D Model" button — it has ${railLabels.length} buttons`);

d.check(await d.openPanel("3D Model"), "the 3D Model panel opens from the rail");
const panel = page.locator('[data-testid="model3d-panel"]').first();
await panel.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
d.check(await panel.isVisible(), "the Model view is on screen");

await panel.locator('[data-testid="model3d-summary"]').waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
const summaryText = await panel.locator('[data-testid="model3d-summary"]').innerText().catch(() => "");
console.log(`  [dom] summary: ${JSON.stringify(summaryText)}`);
d.check(/frame\.glb/.test(summaryText), "the glTF embedded in the PDF is loaded — picking has something to hit");

const problemCount = await panel.locator('[data-testid="model3d-problem"]').count();
d.check(problemCount === 0, `nothing refused to load — ${problemCount} problem notices`);

/* ── the tree, and the ids the oracle names ─────────────────────────────── */

/** Every row: its text, the `data-node-id` it carries, and whether it is lit. */
async function rows() {
  return await page.evaluate(() => {
    const tree = document.querySelector('[data-testid="model3d-tree"]');
    if (!tree) return [];
    return [...tree.querySelectorAll("button")].map((b) => ({
      text: b.innerText.trim(),
      nodeId: b.dataset.nodeId ?? null,
      pressed: b.getAttribute("aria-pressed") === "true",
      active: b.className.split(/\s+/).includes("active"),
    }));
  });
}

const allRows = await rows();
console.log(`  [dom] tree rows: ${allRows.map((r) => `${r.text}=${r.nodeId}`).join(" | ")}`);
d.check(
  JSON.stringify(allRows.map((r) => `${r.text}:${r.nodeId}`)) ===
    JSON.stringify(["Assembly:node:0", "Frame:node:1", "Marker:node:2"]),
  `each row carries the BimNode id the pick resolves to — got ${allRows.map((r) => `${r.text}:${r.nodeId}`).join(", ")}`,
);

/** The rows the panel currently reports as selected. Both signals, not one. */
async function selection() {
  const all = await rows();
  const lit = all.filter((r) => r.pressed);
  const classed = all.filter((r) => r.active);
  return {
    count: lit.length,
    label: lit.length === 1 ? lit[0].text : null,
    nodeId: lit.length === 1 ? lit[0].nodeId : null,
    /* ⚠ `aria-pressed` is what a screen reader gets and `.active` is what an eye
       gets. They are set from one expression, so a disagreement means a render
       that half-updated — worth one check rather than trusting either alone. */
    agrees: lit.length === classed.length && lit.every((r, i) => r.nodeId === classed[i]?.nodeId),
  };
}

const before = await selection();
d.check(before.count === 0, `nothing is selected before any click — ${before.count} rows lit`);

/* ── ⚠⚠⚠ THE PIXEL CENSUS AND THE CLICK TARGETS ─────────────────────────── */

/**
 * Read the canvas back: a run-length of the middle vertical scan line, plus a
 * whole-image colour census.
 *
 * ⚠ Runs shorter than 3 px are folded away — `antialias: true` blends band
 * edges, and a raw run-length reports a dozen one-pixel bands that mean nothing.
 * The selection's own `BoxHelper` wireframe is one pixel wide and is folded away
 * by the same rule, which is why the band SEQUENCE survives a pick.
 */
async function census() {
  return await page.evaluate(() => {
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
    /* `b` background (the renderer clears fully transparent, so "nothing was
       drawn here" is unambiguous), `R` the frame, `B` the marker, `O` the
       selection wireframe (BoxHelper, 0xffaa00), `?` anything else. */
    const kind = (i) => {
      const [r, g, b, a] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]];
      if (a < 32) return "b";
      if (r > 150 && g < 90 && b < 90) return "R";
      if (b > 150 && r < 90 && g < 90) return "B";
      if (r > 180 && g > 100 && g < 230 && b < 90) return "O";
      return "?";
    };
    const line = [];
    for (let y = 0; y < h; y++) line.push(kind(y * w + (w >> 1)));
    const raw = [];
    for (let i = 0; i < line.length; i++) {
      if (raw.length && raw[raw.length - 1].k === line[i]) raw[raw.length - 1].end = i;
      else raw.push({ k: line[i], start: i, end: i });
    }
    const kept = raw.filter((r) => r.end - r.start + 1 >= 3);
    const runs = [];
    for (const r of kept) {
      if (runs.length && runs[runs.length - 1].k === r.k) runs[runs.length - 1].end = r.end;
      else runs.push({ ...r });
    }
    const n = { b: 0, R: 0, B: 0, O: 0, "?": 0 };
    for (let i = 0; i < w * h; i++) n[kind(i)]++;
    return { w, h, runs, red: n.R, blue: n.B, orange: n.O, drawn: w * h - n.b, total: w * h };
  });
}

const SEQUENCE = ["b", "R", "b", "B", "b", "R", "b"];
const base = await census();
d.check(!base.error, `the canvas can be read back — ${base.error ?? `${base.w} × ${base.h}`}`);
console.log(
  `  [px] ${base.w} × ${base.h}, drawn ${base.drawn}/${base.total}, red ${base.red}, blue ${base.blue}, orange ${base.orange}`,
);
console.log(`  [px] bands: ${base.runs.map((r) => `${r.k}[${r.start}-${r.end}]`).join(" ")}`);

/* ⚠ The ANTI-VACUITY floor first: on an empty canvas every target below would
   be "background" and the gap check would pass for the wrong reason. Assert the
   POPULATION, not the absence of a complaint. */
d.check(base.drawn > base.total * 0.05, `something was actually drawn — ${base.drawn} of ${base.total} pixels`);
d.check(base.red > 0 && base.blue > 0, `BOTH meshes rendered — ${base.red} red px, ${base.blue} blue px`);
const baseSeq = base.runs.map((r) => r.k);
d.check(
  JSON.stringify(baseSeq) === JSON.stringify(SEQUENCE),
  `the scan reads ${SEQUENCE.join("·")} — got ${baseSeq.join("·")}; the GAP is run 2, and a build with no ` +
    `hole in its frame has no miss to click`,
);
d.check(base.orange === 0, `…and NO selection wireframe is drawn yet — ${base.orange} orange px`);

/**
 * A click target on the middle scan line, in PAGE coordinates.
 *
 * `band` is the index into the run list — 1 is the frame's upper band, 2 the
 * gap, 3 the marker. The pixel is classified in this same call, so the check
 * that follows can say what colour was actually under the cursor.
 *
 * ⚠ Converted through the canvas's own `getBoundingClientRect` and drawing
 * buffer size, which is arithmetic this probe owns. It does NOT go through
 * `camera.ts` — but the target PIXEL was found by scanning an image the camera
 * produced, so a framing error moves the render and the target together. See
 * the banner.
 */
async function targetAt(band) {
  return await page.evaluate(
    ({ band }) => {
      const c = document.querySelector('[data-testid="model3d-canvas"]');
      const w = c.width;
      const h = c.height;
      const off = document.createElement("canvas");
      off.width = w;
      off.height = h;
      const ctx = off.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(c, 0, 0);
      const px = ctx.getImageData(0, 0, w, h).data;
      const kind = (i) => {
        const [r, g, b, a] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]];
        if (a < 32) return "b";
        if (r > 150 && g < 90 && b < 90) return "R";
        if (b > 150 && r < 90 && g < 90) return "B";
        if (r > 180 && g > 100 && g < 230 && b < 90) return "O";
        return "?";
      };
      const line = [];
      for (let y = 0; y < h; y++) line.push(kind(y * w + (w >> 1)));
      const raw = [];
      for (let i = 0; i < line.length; i++) {
        if (raw.length && raw[raw.length - 1].k === line[i]) raw[raw.length - 1].end = i;
        else raw.push({ k: line[i], start: i, end: i });
      }
      const kept = raw.filter((r) => r.end - r.start + 1 >= 3);
      const runs = [];
      for (const r of kept) {
        if (runs.length && runs[runs.length - 1].k === r.k) runs[runs.length - 1].end = r.end;
        else runs.push({ ...r });
      }
      const run = runs[band];
      if (!run) return { error: `no run ${band} in ${runs.map((r) => r.k).join("")}` };
      const bx = w >> 1;
      const by = Math.round((run.start + run.end) / 2);
      const rect = c.getBoundingClientRect();
      return {
        colour: kind(by * w + bx),
        bx,
        by,
        /* Drawing-buffer pixel → CSS pixel → page coordinate. */
        x: rect.left + ((bx + 0.5) * rect.width) / w,
        y: rect.top + ((by + 0.5) * rect.height) / h,
      };
    },
    { band },
  );
}

/** Click a band's midpoint, and say what colour was under the cursor. */
async function clickBand(band, wantColour, what) {
  const t = await targetAt(band);
  d.check(!t.error, `${what}: a target pixel was found — ${t.error ?? `buffer (${t.bx}, ${t.by})`}`);
  if (t.error) return t;
  console.log(`  [click] ${what}: buffer (${t.bx}, ${t.by}) = ${t.colour} → page (${t.x.toFixed(1)}, ${t.y.toFixed(1)})`);
  d.check(
    t.colour === wantColour,
    `${what}: the pixel under the cursor really is ${wantColour} at click time — read ${t.colour}`,
  );
  await page.mouse.click(t.x, t.y);
  await page.waitForTimeout(350);
  return t;
}

/* ── 1. the RED frame ────────────────────────────────────────────────────── */

await clickBand(1, "R", "the RED frame");
const hitFrame = await selection();
console.log(`  [sel] after clicking red: ${hitFrame.count} lit — ${hitFrame.label} (${hitFrame.nodeId})`);
d.check(hitFrame.count === 1, `exactly one row is selected — ${hitFrame.count}`);
d.check(
  hitFrame.nodeId === "node:1" && hitFrame.label === "Frame",
  `⚠⚠⚠ clicking the RED band selects the FRAME — got ${hitFrame.label} (${hitFrame.nodeId})`,
);
d.check(hitFrame.agrees, "aria-pressed and the .active class name the same row");

const afterFrame = await census();
console.log(`  [px] after: drawn ${afterFrame.drawn}, red ${afterFrame.red}, blue ${afterFrame.blue}, orange ${afterFrame.orange}`);
d.check(afterFrame.orange > 0, `the canvas acknowledges the pick — ${afterFrame.orange} wireframe px, was ${base.orange}`);

/* ⚠⚠ THE CAMERA MUST NOT MOVE. A pick that called `frame()` would reframe onto
   the clicked node, and every "which node" check above would still pass. This
   is what tells a PICK from a FRAME. */
const frameSeq = afterFrame.runs.map((r) => r.k);
d.check(
  JSON.stringify(frameSeq) === JSON.stringify(SEQUENCE),
  `picking did NOT reframe the camera — the bands still read ${SEQUENCE.join("·")}, got ${frameSeq.join("·")}`,
);
const edgeDrift = Math.abs(afterFrame.runs[1].start - base.runs[1].start);
d.check(
  edgeDrift <= 2,
  `…and to the pixel: the frame's outer edge is at ${afterFrame.runs[1].start}, was ${base.runs[1].start}`,
);

/* ── 2. the BLUE marker — a DIFFERENT node ──────────────────────────────── */

await clickBand(3, "B", "the BLUE marker");
const hitMarker = await selection();
console.log(`  [sel] after clicking blue: ${hitMarker.count} lit — ${hitMarker.label} (${hitMarker.nodeId})`);
d.check(hitMarker.count === 1, `exactly one row is selected — ${hitMarker.count}`);
d.check(
  hitMarker.nodeId === "node:2" && hitMarker.label === "Marker",
  `⚠⚠⚠ clicking the BLUE band selects the MARKER, not the Frame and not the first row — ` +
    `got ${hitMarker.label} (${hitMarker.nodeId})`,
);
d.check(
  hitMarker.nodeId !== hitFrame.nodeId,
  `…and it is a DIFFERENT node from the red click: ${hitFrame.nodeId} then ${hitMarker.nodeId}`,
);

const afterMarker = await census();
const markerSeq = afterMarker.runs.map((r) => r.k);
d.check(
  JSON.stringify(markerSeq) === JSON.stringify(SEQUENCE),
  `the second pick did not reframe either — got ${markerSeq.join("·")}`,
);

/* ── 3. ⚠⚠ THE GAP — A MISS IS A REAL OUTCOME, NOT A SKIPPED CASE ────────── */

const gap = await clickBand(2, "b", "the GAP between the bands");
const miss = await selection();
console.log(`  [sel] after clicking the gap: ${miss.count} lit — ${miss.label}`);
d.check(
  miss.count === 0,
  `⚠⚠⚠ a click on EMPTY SPACE selects nothing — ${miss.count} rows lit (${miss.label}); the click ran, ` +
    `because ${hitMarker.label} was lit immediately before it`,
);
const afterMiss = await census();
console.log(`  [px] after the miss: orange ${afterMiss.orange}, was ${afterMarker.orange}`);
d.check(
  afterMiss.orange === 0 && afterMarker.orange > 0,
  `…and the canvas drops its wireframe too — ${afterMarker.orange} orange px before, ${afterMiss.orange} after`,
);
d.check(
  gap.bx === undefined || (gap.by > base.runs[1].end && gap.by < base.runs[3].start),
  `the gap really is INSIDE the model's silhouette — y ${gap.by} lies between the frame's inner edge ` +
    `${base.runs[1].end} and the marker's top ${base.runs[3].start}, so it is a hole and not the margin`,
);

/* ── 4. the row is SCROLLED INTO VIEW ────────────────────────────────────── */

/**
 * ⚠⚠ The shipped `.m3d-tree` is `max-height: 200px` and this fixture has three
 * 18px rows, so the container CANNOT scroll and the assertion below would pass
 * over a panel that never scrolled anything. Squeeze it, then assert the
 * population (`scrollHeight > clientHeight`) BEFORE asserting the behaviour.
 */
await page.addStyleTag({ content: ".m3d-tree { max-height: 22px !important; }" });
await page.waitForTimeout(150);
const squeezed = await page.evaluate(() => {
  const t = document.querySelector('[data-testid="model3d-tree"]');
  t.scrollTop = 0;
  return { scrollTop: t.scrollTop, scrollHeight: t.scrollHeight, clientHeight: t.clientHeight };
});
console.log(`  [scroll] tree ${JSON.stringify(squeezed)}`);
d.check(
  squeezed.scrollHeight > squeezed.clientHeight,
  `the tree can now scroll at all — ${squeezed.scrollHeight} px of content in ${squeezed.clientHeight} px`,
);
d.check(squeezed.scrollTop === 0, `…and it starts at the top — scrollTop ${squeezed.scrollTop}`);

await clickBand(3, "B", "the BLUE marker, with the tree scrolled away");
const revealed = await page.evaluate(() => {
  const t = document.querySelector('[data-testid="model3d-tree"]');
  const row = [...t.querySelectorAll("button")].find((b) => b.dataset.nodeId === "node:2");
  const tr = t.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  return {
    scrollTop: t.scrollTop,
    inside: rr.top >= tr.top - 1 && rr.bottom <= tr.bottom + 1,
    rowTop: Math.round(rr.top),
    treeTop: Math.round(tr.top),
    treeBottom: Math.round(tr.bottom),
  };
});
console.log(`  [scroll] after the pick: ${JSON.stringify(revealed)}`);
const revealedSel = await selection();
d.check(revealedSel.nodeId === "node:2", `the pick landed on the Marker again — ${revealedSel.nodeId}`);
d.check(revealed.scrollTop > 0, `§44 — the tree SCROLLED to reveal the picked row: scrollTop ${revealed.scrollTop}`);
d.check(
  revealed.inside,
  `…and the row is fully inside the tree's box — row top ${revealed.rowTop} within ${revealed.treeTop}…${revealed.treeBottom}`,
);

/* ── 5. ⚠⚠ AN ORBIT DRAG MUST NOT SELECT ────────────────────────────────── */

await clickBand(2, "b", "the GAP again, to clear the selection");
const cleared = await selection();
d.check(cleared.count === 0, `the selection is clear before the drag — ${cleared.count} rows lit`);

/**
 * ⚠⚠⚠ **THE RELEASE POINT MUST BE ON A MESH, AND THE FIRST VERSION OF THIS WAS
 * NOT — MEASURED, NOT REASONED ABOUT.** It dragged away from the marker and
 * released over empty space, so removing the slop guard entirely left the probe
 * at **54/54 PASSED**: the unguarded pick ran, missed, and returned null, which
 * is the same answer as not picking at all. **A drag that ends on nothing
 * cannot tell a guard from a miss.**
 *
 * ▶ So the gesture ENDS at the canvas centre, which is where the marker lives:
 * the orbit turns about the model's own centre, so the blue square stays
 * projected there however far it tilts. The pixel is read back AFTER the drag
 * and asserted blue, so the check says *"a pick here would have selected the
 * Marker, and none happened"*.
 */
const centre = await page.evaluate(() => {
  const c = document.querySelector('[data-testid="model3d-canvas"]');
  const r = c.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
const beforeDrag = await census();
const from = { x: centre.x - 66, y: centre.y - 33 };
await page.mouse.move(from.x, from.y);
await page.mouse.down();
for (let i = 1; i <= 6; i++) {
  await page.mouse.move(from.x + i * 11, from.y + i * 5.5);
  await page.waitForTimeout(30);
}
await page.mouse.up();
await page.waitForTimeout(500);

const afterDrag = await selection();
const turned = await census();
const releasePixel = await page.evaluate(() => {
  const c = document.querySelector('[data-testid="model3d-canvas"]');
  const off = document.createElement("canvas");
  off.width = c.width;
  off.height = c.height;
  const ctx = off.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(c, 0, 0);
  const i = ((c.height >> 1) * c.width + (c.width >> 1)) * 4;
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  const [r, g, b, a] = [px[i], px[i + 1], px[i + 2], px[i + 3]];
  if (a < 32) return "b";
  if (r > 150 && g < 90 && b < 90) return "R";
  if (b > 150 && r < 90 && g < 90) return "B";
  return "?";
});
console.log(
  `  [px] after the drag: drawn ${turned.drawn}, was ${beforeDrag.drawn}; release pixel ${releasePixel}; ` +
    `${afterDrag.count} rows lit`,
);
/* ⚠ Two CONTROLS before the claim. "No row lit" is also true of a drag that did
   nothing at all, of a canvas that stopped listening, and of a release over
   empty space — so prove the gesture reached the view AND that there was
   something under the cursor when the button came up. */
d.check(
  turned.drawn > 0 && turned.drawn < beforeDrag.drawn,
  `the drag really turned the model: ${turned.drawn} px drawn, was ${beforeDrag.drawn}`,
);
d.check(
  releasePixel === "B",
  `…and it RELEASED on the marker, so an unguarded pick would have hit it — the pixel reads ${releasePixel}`,
);
d.check(
  afterDrag.count === 0,
  `⚠⚠ …and the ORBIT selected NOTHING — ${afterDrag.count} rows lit (${afterDrag.label})`,
);

/* ── 6. ⚠⚠⚠ THE IFC CONTROL — THE SAME GESTURE, THE OTHER PATH ──────────────
 *
 * §H10.1a gives an IFC **no viewport**: route 1 parses metadata, not geometry,
 * so the panel CLEARS the canvas and prints why. There is nothing to raycast,
 * and a click on that empty canvas must therefore do NOTHING — not clear the
 * row the user selected in the tree, which is what a picking handler with no
 * path guard would do the moment the ray missed.
 *
 * ⚠⚠ This is the honest-scope half of the probe and it is a CONTROL, not a
 * formality: the identical gesture at the identical place has a DIFFERENT
 * outcome on the two paths, and the glTF half was proved forty checks ago. It
 * is also what stops anybody reading §44.2 as closed for IFC.
 */
await panel.locator('[data-testid="model3d-file"]').setInputFiles(IFC);
await page.waitForTimeout(2500);

const ifcLine = await panel.locator('[data-testid="model3d-summary"]').innerText().catch(() => "");
console.log(`  [dom] summary (IFC): ${JSON.stringify(ifcLine)}`);
d.check(/model-building\.ifc/.test(ifcLine), "the panel switched to the IFC");
const ifcNote = await panel.locator('[data-testid="model3d-nogeometry"]').count();
d.check(ifcNote === 1, `…and says it renders no IFC geometry — ${ifcNote} notices`);

const ifcPx = await census();
console.log(`  [px] with the IFC: drawn ${ifcPx.drawn}/${ifcPx.total}`);
d.check(ifcPx.drawn === 0, `⚠⚠ the viewport is EMPTY — ${ifcPx.drawn} px drawn, so there is nothing to pick`);

const ifcRows = await rows();
console.log(`  [dom] IFC rows: ${ifcRows.length}, first ${ifcRows[0]?.text} (${ifcRows[0]?.nodeId})`);
d.check(ifcRows.length > 5, `the IFC tree has rows to select — ${ifcRows.length}`);
d.check(
  (ifcRows[0]?.nodeId ?? "").startsWith("ifc:"),
  `…and they are IFC ids, not glTF ones — first is ${ifcRows[0]?.nodeId}`,
);

/* Select a row from the TREE, which still works on an IFC. */
await page.locator('[data-testid="model3d-tree"] button').nth(2).click();
await page.waitForTimeout(250);
const ifcBefore = await selection();
d.check(ifcBefore.count === 1, `a tree row is selected on the IFC — ${ifcBefore.count} lit (${ifcBefore.label})`);

/* Now the same click that cleared the selection on the glTF path. */
const canvasBox = await panel.locator('[data-testid="model3d-canvas"]').boundingBox();
await page.mouse.click(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
await page.waitForTimeout(350);
const ifcAfter = await selection();
console.log(`  [sel] IFC, after clicking the empty canvas: ${ifcAfter.count} lit — ${ifcAfter.label}`);
d.check(
  ifcAfter.count === 1 && ifcAfter.nodeId === ifcBefore.nodeId,
  `⚠⚠⚠ clicking the IFC's empty canvas changes NOTHING — still ${ifcAfter.label} (${ifcAfter.nodeId}), ` +
    `was ${ifcBefore.label} (${ifcBefore.nodeId}); the SAME click cleared the selection on the glTF path above`,
);

process.exit(
  await d.report("§44.2 — clicking a mesh in the Model view selects its row in the BIM tree (glTF only)"),
);
