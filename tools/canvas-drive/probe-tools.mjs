/**
 * PROBE — **every drawing tool, driven by a real gesture.**
 *
 * ⚠⚠ `probe-occlusion.mjs --coverage` reported **28 of 34 live tools had never
 * been armed by any probe**, and that gap is where the text-layer bug lived for
 * months: a shipped tool that could not work by pointer, with unit tests and a
 * canvas probe both passing through a path that never touched the pointer.
 * Arming them all (which `probe-occlusion` now does) is a floor. This is the
 * next storey: arm the tool, make its OWN gesture on the sheet, and require the
 * markup it exists to produce.
 *
 * ## The oracle
 *
 * A row in the Markups List whose **Type** is the one this tool makes, counted
 * as a DELTA across the gesture. Not "the list grew" — several tools land on the
 * same row count while producing the wrong shape, and `polylength` alone splits
 * into two labels (`Perimeter` when closed, `Multi-Length` when open), which is
 * exactly the distinction a count cannot see.
 *
 * ⚠ Type comes from `MarkupsListPanel`'s own `TYPE_LABEL`, so the expectation
 * below is the app's vocabulary rather than a second list that can drift.
 *
 * ## What is NOT here, and why
 *
 * ⚠ `select`, `pan` and `zoom` make no markup — their oracle is the viewport,
 * and `probe-continuous` already drives pan and zoom. `takeoff` arms Length and
 * is checked in `probe-occlusion`. Everything else is here, including the seven
 * that end in an editor, a picker or a dialog: Text and Callout type into the
 * inline editor and commit on blur, Insert Image answers the browser's own file
 * chooser, Stamp relies on the documented `SYMBOLS[0]` fallback, and the two
 * calibration tools are driven to their dialog — Set Scale all the way through
 * to a real scale in the status bar.
 *
 *   node tools/canvas-drive/probe-tools.mjs      (see README.md for setup)
 */
import { fileURLToPath } from "node:url";
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;
const waitFrames = (n = 2) =>
  page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    n,
  );

/**
 * ⚠ Coordinates are CANONICAL points on page 1, mapped through the MEASURED
 * sheet (`toClient`), not through a model of where the page ought to be — that
 * model was wrong by 2.8% linearly and is trap 1 of this directory.
 *
 * ⚠ Every gesture is placed in a different band of the sheet so two tools'
 * markups cannot overlap. An overlapping hit-test is how a later click lands on
 * an earlier markup instead of empty paper.
 */
const TOOLS = [
  { id: "line", label: "Line", group: "Draw", type: "Line", gesture: ["drag", 80, 700, 240, 640] },
  { id: "arrow", label: "Arrow", group: "Draw", type: "Arrow", gesture: ["drag", 300, 700, 460, 640] },
  { id: "ellipse", label: "Ellipse", group: "Draw", type: "Ellipse", gesture: ["drag", 80, 600, 240, 540] },
  { id: "redaction", label: "Rectangle Redact", group: "Annotate", type: "Redaction", gesture: ["drag", 300, 600, 460, 540] },
  { id: "pen", label: "Pen", group: "Annotate", type: "Pen", gesture: ["freehand", 80, 500, 240, 440] },
  { id: "length", label: "Length", group: "Measure", type: "Length", gesture: ["drag", 300, 500, 460, 440] },
  /**
   * ⚠⚠ THREE CLICKS, not a drag — `LengthDimTool` and `ArcTool` take a point per
   * `onPointerDown` (span start, span end, then the offset or the bulge) and
   * their `onPointerUp` is empty. Driven as a drag they see ONE click, hold the
   * span open and commit nothing, which the first run of this probe reported as
   * three broken tools. **The gesture was wrong, not the app.**
   */
  { id: "lengthdim", label: "Length Dimension", group: "Measure", type: "Length Dim.", gesture: ["clicks", [[80, 400], [240, 400], [160, 360]]] },
  { id: "dimension", label: "Dimension", group: "Draw", type: "Length Dim.", gesture: ["clicks", [[300, 400], [460, 400], [380, 360]]] },
  { id: "note", label: "Note", group: "Annotate", type: "Note", gesture: ["click", 90, 300] },
  { id: "flag", label: "Flag", group: "Annotate", type: "Flag", gesture: ["click", 200, 300] },
  { id: "count", label: "Count", group: "Measure", type: "Count", gesture: ["click", 310, 300] },
  { id: "polyline", label: "Polyline", group: "Draw", type: "Polyline", gesture: ["poly", [[80, 250], [160, 210], [240, 250]]] },
  { id: "polygon", label: "Polygon", group: "Draw", type: "Polygon", gesture: ["poly", [[300, 250], [380, 210], [460, 250]]] },
  { id: "multilength", label: "Multi-Length", group: "Measure", type: "Multi-Length", gesture: ["poly", [[80, 170], [160, 130], [240, 170]]] },
  { id: "perimeter", label: "Perimeter", group: "Measure", type: "Perimeter", gesture: ["poly", [[300, 170], [380, 130], [460, 170]]] },
  { id: "area", label: "Area", group: "Measure", type: "Area", gesture: ["poly", [[80, 100], [200, 60], [320, 100]]] },
  { id: "arc", label: "Arc", group: "Draw", type: "Arc", gesture: ["clicks", [[380, 100], [540, 100], [460, 60]]] },
  /**
   * ⚠⚠ **Capture COMMITS on release — it opens nothing.** It was listed as a
   * dialog tool and skipped; reading `CaptureTool.onPointerUp` shows it building
   * an `image` markup with subject "Snapshot" straight from the dragged region.
   * A "needs a dialog" note that nobody had checked kept a drivable tool out of
   * the suite. Same class as the stale "not built" claims `sourceHygiene`
   * guards, one layer up: **a reason not to test something is a claim too.**
   */
  { id: "capture", label: "Capture", group: "Attach", type: "Image", gesture: ["drag", 380, 250, 520, 190] },
  /**
   * Text and Callout end in the INLINE EDITOR, not on release: the gesture opens
   * a textarea, and the markup exists only once that commits. ⚠ Committing is a
   * BLUR — `Viewport.tsx`'s editor commits `onBlur` — so the driver types and
   * then clicks empty paper. Pressing Escape instead would cancel it, and the
   * probe would report the tool as producing nothing.
   */
  { id: "text", label: "Text", group: "Annotate", type: "Text", gesture: ["type", [80, 250], [240, 200], "probe text"] },
  { id: "callout", label: "Callout", group: "Annotate", type: "Callout", gesture: ["callout", [[560, 700], [560, 640]], "probe callout"] },
  /**
   * ⚠ Insert Image goes through `pickImage()`, which builds a real
   * `<input type=file>` and clicks it — so Playwright answers the browser's own
   * chooser, exactly as the harness does for File ▸ Open. The fixture is a PNG
   * that already ships for other tests.
   */
  { id: "image", label: "Insert Image", group: "Attach", type: "Image", gesture: ["image", 80, 640] },
  /**
   * ⚠ Stamp needs no Toolbox visit: `symbolMarkup` falls back to `SYMBOLS[0]`
   * with a comment saying the tool "is never a dead click before anything has
   * been picked". That claim had never been driven — this is the drive.
   */
  { id: "stamp", label: "Stamp", group: "Attach", type: "Symbol", gesture: ["click", 200, 640] },
];

/** Rows of one Type currently in the Markups List. */
const countOf = (type) =>
  page.locator("tbody tr").evaluateAll(
    (rows, t) => rows.map((r) => r.innerText.split("\t")[2]?.trim()).filter((x) => x === t).length,
    type,
  );

/**
 * Arm from inside the Tools dropdown.
 *
 * ⚠ Not `d.arm`: it resolves its item PAGE-WIDE, so "Flag" matches the Activity
 * Bar's Flags panel button and "Takeoff" its Takeoff Hanger. And the group is
 * matched on `.menu-label`, never `innerText` — a checked item renders a `✓`
 * before its label, so the group holding the ARMED tool is the one a
 * `startsWith` misses. Both cost a debugging session in `probe-occlusion`.
 */
async function arm(label, group) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.locator(".menu-dropdown").first().waitFor({ state: "visible", timeout: 5000 });
  const __parent = page.locator(".menu-dropdown .menu-parent", {
    has: page.getByText(group, { exact: true }),
  }).first();
  if (await __parent.isVisible().catch(() => false)) await __parent.hover();
  const __item = page.locator(".menu-dropdown .menu-item:not(.disabled)", {
    has: page.getByText(label, { exact: true }),
  }).first();
  await __item.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  const ok = await __item.isVisible().catch(() => false);
  if (ok) {
    await __item.click();
    await page.locator(".menu-dropdown").first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  }
  await waitFrames(2);
  return ok;
}

/** Multi-click polyline/polygon: click each vertex, then double-click the last. */
async function poly(pts) {
  for (const [x, y] of pts) {
    await d.clickCanonical(x, y, { size: PAGE });
    await waitFrames(2);
  }
  const [lx, ly] = pts[pts.length - 1];
  await d.doubleClickCanonical(lx, ly, { size: PAGE });
  await waitFrames(3);
}

/**
 * A tool that opens the inline editor: make the gesture, type, then commit by
 * clicking empty paper (the editor commits on blur).
 */
async function typeInto(a, b, text) {
  await d.dragCanonical(a[0], a[1], b[0], b[1], { size: PAGE });
  const ta = page.locator("textarea");
  await ta.first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  if (!(await ta.count())) return false;
  await ta.first().click();
  await page.keyboard.type(text);
  await waitFrames(2);
  // ⚠ Blur by clicking far from the box, on paper this probe has left empty.
  await d.clickCanonical(560, 120, { size: PAGE });
  await ta.first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  return true;
}

/** Callout: leader points by click, then a double-click to place the box. */
async function callout(pts, text) {
  for (const [x, y] of pts) {
    await d.clickCanonical(x, y, { size: PAGE });
    await waitFrames(2);
  }
  const [lx, ly] = pts[pts.length - 1];
  await d.doubleClickCanonical(lx, ly, { size: PAGE });
  const ta = page.locator("textarea");
  await ta.first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  if (await ta.count()) {
    await ta.first().click();
    await page.keyboard.type(text);
    await waitFrames(2);
    await d.clickCanonical(560, 120, { size: PAGE });
    await ta.first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  }
  return true;
}

/** Insert Image: click, then answer the file chooser the tool opens. */
async function insertImage(x, y, before) {
  const chooser = page.waitForEvent("filechooser");
  await d.clickCanonical(x, y, { size: PAGE });
  const fixtures =
    process.env.AMED_FIXTURES ||
    fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/probe-tools\.mjs$/, "fixtures");
  await (await chooser).setFiles(`${fixtures}/BB_TEST_P1.png`);
  await page.waitForFunction(
    (expected) =>
      [...document.querySelectorAll("tbody tr")]
        .map((r) => r.innerText.split("\t")[2]?.trim())
        .filter((x) => x === "Image").length >= expected,
    before + 1,
    { timeout: 10000 },
  ).catch(() => {});
}

/** Freehand: a pressed path of many small moves, which is what a pen expects. */
async function freehand(ax, ay, bx, by) {
  const a = await d.toClient(ax, ay, PAGE);
  const b = await d.toClient(bx, by, PAGE);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 14; i++) {
    await page.mouse.move(a.x + ((b.x - a.x) * i) / 14, a.y + ((b.y - a.y) * i) / 14);
    await page.waitForTimeout(20);
  }
  await page.mouse.up();
  await waitFrames(3);
}

const failures = [];
for (const t of TOOLS) {
  const before = await countOf(t.type);
  const armed = await arm(t.label, t.group);
  if (!armed) {
    failures.push(`${t.label}: its menu item would not arm`);
    continue;
  }
  const [kind, ...args] = t.gesture;
  if (kind === "drag") await d.dragCanonical(args[0], args[1], args[2], args[3], { size: PAGE });
  else if (kind === "click") await d.clickCanonical(args[0], args[1], { size: PAGE });
  else if (kind === "poly") await poly(args[0]);
  else if (kind === "type") await typeInto(args[0], args[1], args[2]);
  else if (kind === "image") await insertImage(args[0], args[1], before);
  else if (kind === "callout") await callout(args[0], args[1]);
  else if (kind === "clicks") {
    for (const [x, y] of args[0]) {
      await d.clickCanonical(x, y, { size: PAGE });
      await waitFrames(2);
    }
  }
  else if (kind === "freehand") await freehand(args[0], args[1], args[2], args[3]);
  await page.waitForFunction(
    ([type, target]) =>
      [...document.querySelectorAll("tbody tr")]
        .map((r) => r.innerText.split("\t")[2]?.trim())
        .filter((x) => x === type).length === target,
    [t.type, before + 1],
    { timeout: 5000 },
  ).catch(() => {});
  const after = await countOf(t.type);
  d.check(after === before + 1, `${t.label} drew a ${t.type} (${before} → ${after})`);
  if (after !== before + 1) failures.push(`${t.label}: expected one more "${t.type}", got ${before} → ${after}`);
}

/* ── ⚠ Set Scale — a DIALOG, and its result is a scale, not a row ─────────── */

/**
 * The two calibration tools are the only ones here whose success is not a
 * markup: `CalibrateTool.finishMeasure` calls `ctx.beginCalibrate({a, b})`, which
 * opens `CalibrationDialog`. So the oracle is the STATUS BAR's own scale
 * readout, which says "Uncalibrated" until a scale exists.
 *
 * ⚠ The negative control is the point: the readout is checked BEFORE, so
 * "it says 1" is a change from a known state rather than a claim about an
 * unknown one (rule 17).
 */
const scaleText = () =>
  page.locator(".sb-scale").first().innerText().catch(() => "");
const beforeScale = (await scaleText()).trim();
d.check(/uncalibrat/i.test(beforeScale), `the sheet starts UNCALIBRATED ("${beforeScale}")`);

if (await arm("Set Scale", "Measure")) {
  // A drag of a known canonical span, then the dialog's own fields.
  await d.dragCanonical(80, 60, 224, 60, { size: PAGE }); // 144 pt = 2 inches
  const dialog = page.locator('input[aria-label="Feet"]');
  await dialog.first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  const opened = (await dialog.count()) > 0;
  d.check(opened, "Set Scale opened the calibration dialog");
  if (opened) {
    await dialog.first().fill("10");
    await page.locator('input[aria-label="Inches"]').first().fill("0");
    await page.locator("button.btn", { hasText: /^Set scale$/ }).first().click();
    await dialog.first().waitFor({ state: "hidden", timeout: 5000 });
    await page.waitForFunction(
      () => {
        const t = document.querySelector(".sb-scale")?.textContent ?? "";
        return t.length > 0 && !/uncalibrat/i.test(t);
      },
      null,
      { timeout: 5000 },
    );
    const afterScale = (await scaleText()).trim();
    d.check(
      !/uncalibrat/i.test(afterScale) && afterScale.length > 0,
      `SET SCALE TOOK: the status bar reads a real scale now ("${beforeScale}" → "${afterScale}")`,
    );
  }
}

/* ── Region Scale — two phases, and the dialog is as far as the DOM sees ──── */

/**
 * `CalibrateRegionTool` is a TWO-PHASE gesture: drag the region, then measure a
 * known span inside it, which opens the same calibration dialog scoped to that
 * rect.
 *
 * ⚠⚠ The check stops at the dialog, and says so rather than inventing an
 * oracle. A region calibration lands in `useCalibrationStore` and is drawn as a
 * chip on the CANVAS — there is no DOM to read it from, and the status bar shows
 * the page scale, which the Set Scale step above has already changed. Asserting
 * "the scale is set" here would pass on the previous step's work.
 */
if (await arm("Region Scale", "Measure")) {
  await d.dragCanonical(300, 640, 520, 560, { size: PAGE }); // phase 1: the region
  await waitFrames(3);
  await d.dragCanonical(320, 600, 460, 600, { size: PAGE }); // phase 2: a span inside it
  const feet = page.locator('input[aria-label="Feet"]');
  await feet.first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  const opened = (await feet.count()) > 0;
  d.check(opened, "Region Scale's two-phase gesture opened the calibration dialog");
  if (opened) {
    await page.locator("button.tool", { hasText: /^Cancel$/ }).first().click().catch(() => {});
    await feet.first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  }
}

console.log(`\n${TOOLS.length - failures.length}/${TOOLS.length} tools produced their markup from a real gesture.`);
for (const f of failures) console.log("   ✗", f);

/**
 * ⚠ The tools this probe does NOT drive, listed so the number above is read
 * against the whole taxonomy rather than against itself.
 */
/**
 * ⚠ What this probe does NOT drive, kept in step with what it does.
 *
 * ⚠⚠ This line was STALE for one run — it still named text, callout, stamp,
 * image, capture, setscale and regionscale as undriven while the table above
 * drove all seven. A note about coverage that the coverage has outgrown is the
 * same defect `engine/sourceHygiene.test.ts` exists to catch, one directory
 * over: **a claim in a comment is a claim.**
 */
console.log(
  "\nnot driven here: select / pan / zoom — they make no markup, so the viewport is " +
    "their oracle, and probe-continuous already drives pan and zoom; takeoff, which arms " +
    "Length and is checked in probe-occlusion. Region Scale is driven as far as its " +
    "DIALOG: its result is a canvas chip and a store entry, with no DOM to read it from.",
);

/* ── the control that only exists for a NON-SOLID line ────────────────────── */

/**
 * ⚠⚠⚠ **NO PROBE HAD EVER PICKED A NON-SOLID LINE STYLE**, so the dash-scale
 * control that appears with one had never rendered — found by the 2026-09-03
 * coverage report, 1,657 bytes of `PropertiesBar` nothing had executed.
 *
 * ⚠ It is gated on `shape.lineStyle !== "solid"`, and `shape` is the ARMED
 * TOOL's style when nothing is selected — so arming a drawing tool and changing
 * the style is the whole recipe. **The pair is the check:** absent on solid,
 * present once a dash is chosen. Asserting only the second would pass on a
 * control that is always there.
 */
d.check(await d.arm("Rectangle"), "the Rectangle tool armed, so the properties bar shows its style");
const lineStyle = d.page.locator('[aria-label="Line style"]').first();
d.check((await lineStyle.count()) > 0, "…and offers a Line style control");

const dashScale = () => d.page.locator(".props-ico", { hasText: "⇔" }).count();
d.check((await dashScale()) === 0, "THE CONTROL — with a SOLID line there is no dash-scale control");

await lineStyle.click();
await page.locator('[role="option"]').first().waitFor({ state: "visible", timeout: 5000 });
const styleOpts = await d.page.locator('[role="option"]').allInnerTexts();
const dashed = styleOpts.map((t) => t.trim()).find((t) => /dash/i.test(t));
d.check(!!dashed, `a dashed style is on offer (${styleOpts.map((t) => t.trim()).join(" · ")})`);
if (dashed) {
  await d.page.locator('[role="option"]', { hasText: new RegExp(`^${dashed}$`) }).first().click();
  await d.page.locator(".props-ico", { hasText: "⇔" }).first().waitFor({ state: "visible", timeout: 5000 });
  d.check(
    (await dashScale()) > 0,
    `⚠⚠ …and choosing ${JSON.stringify(dashed)} reveals the dash-scale control (${await dashScale()})`,
  );
}

process.exit(await d.report("every drawing tool, driven"));
