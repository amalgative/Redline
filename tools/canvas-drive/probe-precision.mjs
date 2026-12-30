/**
 * PROBE — §138 / spec §43.0 **Sketch to Scale: precision keyboard input.**
 *
 * Rule 81: no UI ships without a probe in the same commit. The parser, the
 * projection and ortho are unit-tested and mutation-proved in
 * `measure/precisionInput.test.ts` (25 tests, 6 mutants) — none of which can
 * tell you the field OPENS, that it reads the sheet's real calibration, or that
 * the point it computes lands on the drawing.
 *
 * ## The oracle
 *
 * ⚠⚠ **A LENGTH, MEASURED BACK OFF THE SHEET — not "a markup appeared".** The
 * probe calibrates the page to a scale IT CHOOSES, types an exact distance, and
 * then reads the Markups List's own measurement. A field that opened and did
 * nothing, a projection that ignored the scale, and one that drew the right
 * shape at the wrong size all produce "a markup appeared"; only the number
 * separates them.
 *
 *   node tools/canvas-drive/probe-precision.mjs   (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

/*
 * ⚠ `measurementColumn: true` — without it the Markups List shows "—" where the
 * measured value goes, and the oracle below reads null on a feature that worked.
 * Measured: two runs lost to that before the option was found in `drive.mjs`.
 */
const d = await open({ measurementColumn: true });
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

const waitUntilText = (re, timeoutMs = 5000) =>
  page.waitForFunction((pattern) => new RegExp(pattern, "i").test(document.body.innerText), re.source, {
    timeout: timeoutMs,
  });

/* ── calibrate: 200 pt = 100 ft, so 1 pt = 0.5 ft ─────────────────────────── */

d.check(await d.arm("Set Scale"), "the Set Scale tool armed");
await d.dragCanonical(100, 700, 300, 700, { size: PAGE });   // 200 canonical pt

const feet = page.getByLabel("Feet");
await feet.waitFor({ state: "visible", timeout: 5000 });
d.check((await feet.count()) > 0, "the calibration dialog asks for a real distance");
await feet.fill("100");
await page.getByRole("button", { name: "Set scale", exact: true }).click();
await feet.waitFor({ state: "hidden", timeout: 5000 });
await page.waitForFunction(
  () => {
    const el = document.querySelector('[data-testid="sb-scale-btn"], [title^="Page scale"]');
    return !!el && /1"\s*=\s*[\d,]+/.test(el.textContent ?? "");
  },
  null,
  { timeout: 5000 },
);
/*
 * ⚠⚠⚠ **THIS WAS `!/Uncalibrated/i.test(await d.text())` AND MUTATION PROVED IT
 * COULD NOT FAIL.** Driven with `StatusBar.tsx` rendering `""` in place of the
 * word, the check **passed and the whole probe exited 0** — because an absence
 * over the whole page cannot tell *"the sheet is calibrated"* from *"the status
 * bar is not showing the scale"*, or from the element being hidden by a setting.
 * The precondition every later check rests on proved nothing.
 *
 * ✅ Positive, and off the element that owns the claim: 200 canonical points were
 * called 100 ft, so 1 pt = 0.5 ft and the status bar must report **1" = 36'**
 * (72 × 0.5). A number that is READ BACK cannot be satisfied by an absence.
 */
const scaleText = await page.evaluate(() => {
  const el = document.querySelector('[data-testid="sb-scale-btn"], [title^="Page scale"]');
  return el ? el.textContent.trim() : "<no scale element>";
});
const perInch = scaleText.match(/1"\s*=\s*([\d,]+(?:\.\d+)?)/);
d.check(
  !!perInch && Math.abs(Number(perInch[1].replace(/,/g, "")) - 36) < 1.5,
  `the sheet is calibrated and the status bar says so — 1" = 36' at 0.5 ft/pt ` +
    `(got ${JSON.stringify(scaleText)}); the projection refuses without a scale`,
);

/* ── draw a line by typing its length ─────────────────────────────────────── */

/*
 * ⚠⚠ THE **LENGTH** TOOL, NOT LINE, AND THAT IS THE ORACLE'S DOING. Both are
 * `ShapeTool`s and both accept precision input identically — but a Line is a
 * SHAPE and carries no measurement, so its Markups List row reports "—" and
 * there is no number to check the projection against. Measured: the first
 * version drew a Line and the row read `1 Line Line user … — —`.
 */
d.check(await d.arm("Length"), "the Length tool armed");

/**
 * ⚠⚠ The first point is a real press-and-release IN PLACE. `ShapeTool` treats a
 * click without movement as "waiting for the second point", which is exactly the
 * state precision input is for — and a drag would finish the line before
 * anything could be typed.
 */
const a = await d.toClient(150, 400, PAGE);
await page.mouse.move(a.x, a.y);
await page.mouse.down();
await page.mouse.up();
await waitFrames(3);

// Typing a digit on the canvas is what opens the field.
await page.keyboard.press("5");
await page.waitForFunction(
  () => [...document.querySelectorAll("input")].some((e) => e.value === "5"),
  null,
  { timeout: 5000 },
);

const fieldOpen = await page.locator("input").evaluateAll((els) => els.some((e) => e.value === "5"));
d.check(fieldOpen, "⚠ typing a digit mid-draw OPENED the precision field with that digit in it");

/*
 * ⚠⚠ THE UNIT MUST BE ON SCREEN. A bare number means whatever unit the field
 * says, and 50 feet against 50 millimetres is the difference between a wall and
 * a pencil line. The parser CANNOT enforce this — it takes the unit as an
 * argument — so the only place it can be checked is here.
 */
/*
 * ⚠⚠ **READ FROM THE FIELD, NOT FROM THE PAGE — this check used to be
 * `/'/.test(await d.text())`, and an apostrophe is the commonest character in a
 * user interface.** It would have passed on the `50'-0"` in a Markups List row,
 * on any *"can't"* in any hint, and on a field showing no unit at all. The claim
 * is *"the unit is displayed BESIDE THE FIELD"*, so the span beside the field is
 * what is read.
 */
const unitShown = await page.evaluate(() => {
  const el = document.activeElement;
  if (!(el instanceof HTMLInputElement)) return "<the field is not focused>";
  return el.parentElement?.lastElementChild?.textContent ?? "<no unit beside it>";
});
d.check(
  unitShown === "'",
  `…and the ACTIVE UNIT is displayed beside the field (${JSON.stringify(unitShown)}) — the half ` +
    `the parser cannot enforce, because it TAKES the unit as an argument`,
);

await page.keyboard.type("0 @0");   // → 50 @0
await page.waitForFunction(
  () => document.activeElement instanceof HTMLInputElement && document.activeElement.value === "50 @0",
  null,
  { timeout: 5000 },
);
d.check(/50/.test(await d.text()), "the field echoes what it understood");

await page.keyboard.press("Enter");
await page.waitForFunction(
  () => document.querySelectorAll("tbody tr").length === 1,
  null,
  { timeout: 5000 },
);

/* ── the oracle: the length the sheet reports ─────────────────────────────── */

d.check((await d.countRows()) === 1, `one measurement was drawn (${await d.countRows()} rows)`);

/**
 * 50 ft at 0.5 ft per point is 100 canonical points — and the Markups List
 * reports the REAL length, so it must read ~50.
 *
 * ⚠ The tolerance is one foot: the first point is a click on an integer device
 * pixel, which at this zoom is a fraction of a point, and the calibration drag
 * carries the same rounding once.
 */
/*
 * ⚠⚠ NOT `d.measurementOf` — IT IS THE WRONG INSTRUMENT HERE, and it says so
 * quietly by returning null. Its regex reads `pt²|pt|sq`, i.e. an UNCALIBRATED
 * value; this sheet is calibrated on purpose, so the row reports FEET and the
 * helper matches nothing. Read as "no measurement", that is a passing feature
 * reported as a broken one.
 */
const row = await page.locator("tbody tr").first().innerText();
const m = row.match(/([\d,]+(?:\.\d+)?)\s*'/);
const measured = m ? Number(m[1].replace(/,/g, "")) : null;
d.check(
  measured !== null && Math.abs(measured - 50) < 1,
  `⚠⚠ THE LINE IS 50 FEET BECAUSE 50 WAS TYPED (${measured}) — a field that opened and did ` +
    `nothing, or a projection that ignored the scale, both still put a markup on the sheet. ` +
    `Row: ${JSON.stringify(row.replace(/\s+/g, " ").slice(0, 90))}`,
);

/* ══ THE THREE THINGS A LENGTH CANNOT SEE ══════════════════════════════════
 *
 * ⚠⚠⚠ **A TYPED LENGTH IS BLIND TO DIRECTION, AND THAT IS HOW THE DUE-EAST
 * DEFECT SURVIVED THIS PROBE'S FIRST VERSION.** `50 @0` measures 50 ft whether
 * the projection honoured the angle, ignored it, or invented one — the Markups
 * List reports the same number for every segment of that length, in every
 * direction. So the oracle below is an **AREA**: a triangle's square footage
 * depends on the angle BETWEEN its legs and on nothing else, and it survives
 * the anchor landing a few points off from grid snap because the shape does not
 * change when it is translated.
 */

/** Every calibrated area on the sheet, in square feet, as the list reports it. */
async function areasSF() {
  const rows = await page.locator("tbody tr").allInnerTexts();
  return rows
    .map((t) => t.match(/([\d,]+(?:\.\d+)?)\s*SF/))
    .filter(Boolean)
    .map((m) => Number(m[1].replace(/,/g, "")));
}

/** A press-and-release in place at a canonical point — one polygon vertex. */
async function clickCanonical(x, y) {
  const c = await d.toClient(x, y, PAGE);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.up();
  await waitFrames(3);
}

/* ── the direction: `50` follows where you are POINTING, not due east ─────── */

d.check(await d.arm("Area"), "the Area tool armed");
await clickCanonical(100, 250);

/*
 * ⚠⚠ THE MOUSE MOVE IS THE EXPERIMENT. It is the only thing that gives the
 * gesture a direction, and a distance typed with no angle follows it. 150
 * canonical points due north, so a few points of snap jitter cannot rotate it
 * enough to matter.
 */
const north = await d.toClient(100, 400, PAGE);
await page.mouse.move(north.x, north.y);
await waitFrames(3);

await page.keyboard.press("5");
await page.waitForFunction(
  () => /at\s*-?[\d.]+°\s*—\s*the way you are pointing/i.test(document.body.innerText),
  null,
  { timeout: 5000 },
);
/*
 * ⚠⚠⚠ **THE ANGLE IS READ, NOT THE PHRASE — AND MUTATION IS WHY.** This check
 * was `/the way you are pointing/` and it SURVIVED the mutant that restores the
 * whole due-east defect: with `?? 0` back the projection still succeeds, still
 * reports an angle, and the sentence still appears — saying 0° while claiming
 * to follow a cursor aimed north. A check on a phrase the failure path also
 * produces passes either way, which is the fourteenth session's lesson in this
 * probe's own file.
 */
const pointing = (await d.text()).match(/at\s*(-?[\d.]+)°\s*—\s*the way you are pointing/i);
d.check(
  !!pointing && Math.abs(Number(pointing[1]) - 90) < 3,
  `⚠ the field names the angle it took FROM THE GESTURE (${pointing?.[1]}° — north is 90) — it used to ` +
    'say "along the current direction" and draw due east',
);
await page.keyboard.type("0");
await page.keyboard.press("Enter");
await waitFrames(4);

// The second leg carries its own angle: after a typed vertex the cursor sits ON
// the anchor, so there is no direction to follow and the field would refuse.
await page.keyboard.press("5");
await page.waitForFunction(
  () => document.activeElement instanceof HTMLInputElement && document.activeElement.value === "5",
  null,
  { timeout: 5000 },
);
await page.keyboard.type("0 @0");
await page.keyboard.press("Enter");
await waitFrames(4);

await page.keyboard.press("Enter"); // close the polygon
await page.waitForFunction(
  () => [...document.querySelectorAll("tbody tr")].some((r) => /[\d,]+(?:\.\d+)?\s*SF/.test(r.innerText)),
  null,
  { timeout: 5000 },
);

const tri = await areasSF();
/*
 * 50 ft north then 50 ft east, at 0.5 ft per point: a right triangle with two
 * 50 ft legs — 1250 SF.
 *
 * ⚠⚠ **WITH THE `?? 0` DEFAULT BACK, BOTH LEGS RUN EAST AND THE TRIANGLE
 * COLLAPSES TO A LINE.** That is the whole point of measuring an area here: the
 * broken version draws two markup segments of exactly the right length, and a
 * length oracle calls it a pass.
 */
d.check(
  tri.length === 1 && Math.abs(tri[0] - 1250) < 60,
  `⚠⚠⚠ THE TRIANGLE IS 1250 SF, SO THE FIRST LEG WENT NORTH (${JSON.stringify(tri)}) — ` +
    `due east would put both legs on one line and give 0`,
);

/* ── the ortho affordance, and then ortho itself ──────────────────────────── */

d.check(await d.arm("Area"), "the Area tool armed again");
await clickCanonical(350, 250);
await page.keyboard.press("5");
await page.waitForFunction(
  () => [...document.querySelectorAll("button")].some((b) => /^Ortho o(n|ff)/.test(b.innerText.trim())),
  null,
  { timeout: 5000 },
);

/*
 * ⚠ Rule 81's second instrument: `classNames.test.ts` proves a class RESOLVES;
 * only this can say the control is PAINTED, on top, and takes a click. Ortho
 * was a stored setting with no control anywhere before this commit — a mode
 * that silently squares every typed angle and says nothing.
 */
const orthoAt = await page.evaluate(() => {
  const el = [...document.querySelectorAll("button")].find((b) => /^Ortho o(n|ff)/.test(b.innerText.trim()));
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return { visible: false };
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const hit = document.elementFromPoint(cx, cy);
  return { visible: true, x: cx, y: cy, on: !!hit && (el === hit || el.contains(hit)), text: el.innerText.trim() };
});
d.check(!!orthoAt && orthoAt.visible, "⚠ the ortho control is in the precision field and has a box");
d.check(!!orthoAt && orthoAt.on, "…and nothing is painted over it — it can actually be clicked");
d.check(!!orthoAt && /^Ortho off/.test(orthoAt.text), `…and it starts off (${orthoAt?.text})`);

await page.mouse.click(orthoAt.x, orthoAt.y);
await waitUntilText(/Ortho on/);
d.check(/Ortho on/.test(await d.text()), "⚠⚠ clicking it turns ortho ON, in the field, mid-gesture");

/*
 * ⚠⚠ AND THE FIELD KEPT THE FOCUS. The button preventDefaults its mousedown for
 * exactly this: a toggle that emptied the field would cost the user the
 * dimension they were halfway through typing, and "0 @30" landing on the canvas
 * instead would switch tools.
 */
await page.keyboard.type("0 @30");
await page.waitForFunction(
  () => /ortho, not the 30. typed/i.test(document.body.innerText),
  null,
  { timeout: 5000 },
);
const echo = await d.text();
/*
 * ⚠⚠ **THE FIELD'S OWN VALUE, NOT THE PAGE'S TEXT — AND MUTATION IS WHY.** This
 * was `/50/.test(await d.text())`, which matched the `50'-0"` sitting in the
 * Markups List from the first check twenty lines up. It passed cheerfully under
 * the mutant that DROPS the button's `preventDefault`, where focus left the
 * field, "0 @30" went to the canvas and the typing was lost. A check that reads
 * the whole page cannot tell one 50 from another.
 */
/*
 * ⚠ The FOCUSED element, which is the claim: "the field kept the keyboard".
 * ⚠⚠ Not "some input whose value starts with a digit" — measured, that matched a
 * `2` in the page-number box and passed under the very mutant it was written
 * for. The page is full of inputs; only one has the caret.
 */
const typed = await page.evaluate(() => {
  const el = document.activeElement;
  return el instanceof HTMLInputElement ? el.value : `<${el?.tagName ?? "none"}>`;
});
d.check(typed === "50 @30", `…so the half-typed 50 was still there to finish (${JSON.stringify(typed)})`);
d.check(
  /ortho, not the 30. typed/i.test(echo),
  "⚠⚠⚠ THE ECHO NAMES THE ANGLE THAT WILL BE DRAWN, NOT THE ONE TYPED — it said " +
    '"at 30°" and drew 0° until this commit',
);

await page.keyboard.press("Enter");
await waitFrames(4);
await page.keyboard.press("5");
await page.waitForFunction(
  () => document.activeElement instanceof HTMLInputElement && document.activeElement.value === "5",
  null,
  { timeout: 5000 },
);
await page.keyboard.type("0 @90");
await page.keyboard.press("Enter");
await waitFrames(4);
await page.keyboard.press("Enter"); // close
await page.waitForFunction(
  () => [...document.querySelectorAll("tbody tr")].filter((r) => /[\d,]+(?:\.\d+)?\s*SF/.test(r.innerText)).length === 2,
  null,
  { timeout: 5000 },
);

const both = await areasSF();
const second = both.find((v) => !tri.includes(v)) ?? both[both.length - 1];
/*
 * `50 @30` then `50 @90`. With ortho the first leg is squared to 0°, giving the
 * same 1250 SF right triangle; without it the legs meet at 60° and the area is
 * ½·50·50·sin 60° = 1082.5 SF. **167.5 SF apart, and a length oracle cannot see
 * a bit of it** — both drawings are made of two 50 ft segments.
 */
d.check(
  both.length === 2 && Math.abs(second - 1250) < 60,
  `⚠⚠ ORTHO SQUARED THE TYPED 30° (${JSON.stringify(both)}) — un-squared this triangle is 1082.5 SF`,
);

/* ── a projection refusal reaches the user ────────────────────────────────── */

d.check(await d.arm("Length"), "the Length tool armed for the refusal");
const r0 = await d.toClient(450, 600, PAGE);
await page.mouse.move(r0.x, r0.y);
await page.mouse.down();
await page.mouse.up();
await waitFrames(3);
await page.keyboard.press("d");
await page.waitForFunction(
  () => document.activeElement instanceof HTMLInputElement && document.activeElement.value === "d",
  null,
  { timeout: 5000 },
);
await page.keyboard.type("=12'");
await waitUntilText(/does not place the next point/);
/*
 * ⚠⚠⚠ **THE FAILURE THIS CHECK EXISTS FOR IS SILENCE.** `d=12'` parses
 * perfectly and the PROJECTION refuses it — a diameter is not a next point. The
 * echo was built from the parse alone, so the field showed a cheerful
 * "diameter 12'", Enter did nothing at all, and the field sat there unchanged.
 * Every projection refusal behaved that way: an uncalibrated sheet, `@45` with
 * no length, a distance with no direction.
 */
d.check(
  /does not place the next point/i.test(await d.text()),
  "⚠⚠ a refusal the PROJECTION makes is on screen before Enter is pressed",
);
const before = await d.countRows();
await page.keyboard.press("Enter");
await waitFrames(4);
d.check((await d.countRows()) === before, "…and Enter drew nothing, with the field still open to correct");
await page.keyboard.press("Escape");
await page.waitForFunction(
  () => !(document.activeElement instanceof HTMLInputElement),
  null,
  { timeout: 5000 },
).catch(() => {});

/* ── the field must not swallow a keyup that is not its business ──────────── */

/*
 * ⚠⚠⚠ **THE FIELD STOPS KEY EVENTS, AND THAT IS RIGHT FOR KEYDOWN AND WRONG FOR
 * KEYUP.** The keydown must stop, or the canvas shortcut map switches tools out
 * from under the field. The window KEYUP listener does exactly one thing —
 * clear `spaceHeld` — and it has **no `isTyping` guard**, so a field that stops
 * keyup as well strands the viewport in space-pan: every later drag pans the
 * sheet instead of drawing, with nothing on screen to say why. Written by
 * symmetry, found by reading, and this is the instrument that keeps it out.
 */
/** How far the sheet itself moved during a drag — a pan, in pixels. */
async function dragAndMeasure() {
  const b0 = await d.pageBox();
  const from = await d.toClient(200, 500, PAGE);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y + 80, { steps: 8 });
  await page.mouse.up();
  await waitFrames(4);
  const b1 = await d.pageBox();
  return Math.hypot(b1.left - b0.left, b1.top - b0.top);
}

/*
 * ⚠⚠⚠ **THE CONTROLS COME FIRST, AND THEY ARE THE REASON THIS CHECK MEANS
 * ANYTHING.** The mutant that restores `stopPropagation` SURVIVED the first
 * version of this section — and the reason was not that the fix is unnecessary:
 * a positive control run separately showed a space-drag panning 144 px, so the
 * oracle works. **The mutation missed its path** because by this point in the
 * probe nothing had proved space-pan was still armable at all. A check whose
 * setup silently fails passes for ever. So: pan must HAPPEN, then STOP, and only
 * then is the field's behaviour worth asking about.
 */
d.check(await d.arm("Length"), "the Length tool armed for the space-pan check");
await page.mouse.move((await d.toClient(200, 400, PAGE)).x, (await d.toClient(200, 400, PAGE)).y);
await page.keyboard.down("Space");
await waitFrames(2);
const panned = await dragAndMeasure();
d.check(panned > 20, `CONTROL: holding Space pans the sheet here (${panned.toFixed(1)} px) — without this the rest proves nothing`);
await page.keyboard.up("Space");
await waitFrames(2);
const stopped = await dragAndMeasure();
d.check(stopped < 3, `CONTROL: releasing Space over the canvas stops it (${stopped.toFixed(1)} px)`);

/*
 * ⚠⚠ NOW THE CASE: Space released while the PRECISION FIELD has the keyboard.
 * The window keyup listener is the only thing that clears `spaceHeld` and it has
 * no `isTyping` guard, so a field that stops keyup as well strands the viewport
 * in space-pan — every later drag pans instead of drawing, with nothing on
 * screen to say why.
 */
/*
 * ⚠⚠ RE-ARMED, AND THE CONTROL BELOW IS WHY THIS LINE EXISTS. The second
 * control drag DREW a Length — Length is not `repeatable`, so committing it
 * reverts the active tool to Select. The click that follows then armed nothing,
 * `precisionAnchor()` returned null, and the digit went to the shortcut map
 * instead of opening the field: **the whole section ran with no field in it and
 * passed**, which is exactly how the `stopPropagation` mutant survived its first
 * outing.
 */
d.check(await d.arm("Length"), "the Length tool re-armed after the control drags");
const s0 = await d.toClient(200, 300, PAGE);
await page.mouse.move(s0.x, s0.y);
await page.mouse.down();
await page.mouse.up();
await waitFrames(3);

await page.keyboard.down("Space");   // the viewport arms space-pan
await waitFrames(2);
await page.keyboard.press("5");      // …and the field opens over it
await page.waitForFunction(
  () => document.activeElement instanceof HTMLInputElement && document.activeElement.value === "5",
  null,
  { timeout: 5000 },
);
const heldOpen = await page.evaluate(() =>
  document.activeElement instanceof HTMLInputElement ? document.activeElement.value : "<none>",
);
d.check(heldOpen === "5", `CONTROL: the field really did open over the held Space (${JSON.stringify(heldOpen)})`);
await page.keyboard.up("Space");     // released INTO the field
await waitFrames(2);
await page.keyboard.press("Escape");
await waitFrames(3);

const moved = await dragAndMeasure();
d.check(
  moved < 3,
  `⚠⚠ THE SHEET DID NOT PAN (moved ${moved.toFixed(1)} px) — a swallowed Space keyup leaves ` +
    `spaceHeld set, and every drag after it pans instead of drawing`,
);

/* ══ THE FEATURE HAS TO BE FINDABLE ═══════════════════════════════════════
 *
 * ⚠⚠⚠ **§138 SHIPPED WITH NO SURFACE AT ALL, AND THE COMMAND REGISTER IS WHAT
 * SAID SO.** It reported Sketch to Scale **Absent** on the day the feature
 * shipped — correctly, by its own definition: *"nothing in the product refers to
 * it at all"*. No menu item, no registry action, no tool row, only a keystroke.
 * Everything above this line drives a feature a user could not have found.
 */

/* ── the hint, at the moment the feature is available ─────────────────────── */

/* ⚠ The arm is ASSERTED, not assumed: `d.arm` returns false when the menu path
   does not resolve, and a hint read after a failed arm is the PREVIOUS tool's —
   which is how the Zoom control below first "failed". */
const hintFor = async (label) => {
  if (!(await d.arm(label))) return "<the tool never armed>";
  await page.locator(".tool-hint").first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  await waitFrames(2);
  return page.evaluate(() => document.querySelector(".tool-hint")?.textContent ?? "<no hint>");
};

const lengthHint = await hintFor("Length");
d.check(
  /type a length while drawing/i.test(lengthHint),
  `⚠⚠ an armed drawing tool SAYS a dimension can be typed (${JSON.stringify(lengthHint.slice(0, 80))})`,
);
d.check(/12'-6"|400mm|@45/.test(lengthHint), "…and shows the grammar, so the first attempt can succeed");

/*
 * ⚠⚠ **THE CONTROL, AND IT IS THE HALF THAT MAKES THE CHECK ABOVE MEAN
 * ANYTHING.** Zoom has a hint of its own and does NOT take a typed dimension, so
 * it must show its hint WITHOUT the precision line. A hint appended to every
 * tool would pass the check above and be a lie on ten of them.
 */
const zoomHint = await hintFor("Zoom");
d.check(zoomHint !== "<no hint>", `CONTROL: Zoom still has its own hint (${JSON.stringify(zoomHint.slice(0, 50))})`);
d.check(
  !/type a length while drawing/i.test(zoomHint),
  "CONTROL: …and it does NOT claim a typed dimension — Zoom does not take one",
);

/* ── the settings group, which is the surface the census can see ───────────── */

async function openSettings() {
  await page.getByRole("button", { name: "File", exact: true }).click();
  // ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. The raw form clicks
  // whatever matched FIRST in document order, sighted or not, and reports
  // success from having found *an* element — a false defect report on 2026-09-03.
  const __btn = page.locator("button", {
    hasText: new RegExp("^" + "Settings".replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  }).first();
  await __btn.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  const ok = await __btn.isVisible().catch(() => false);
  if (ok) {
    await __btn.click();
    await page.getByRole("dialog").waitFor({ state: "visible", timeout: 5000 });
  }
  return ok;
}

d.check(await openSettings(), "File ▸ Settings… opened");
/* ⚠ The panel shows GROUP buttons first and only then that group's sub-tabs, so
   "Defaults" has to be opened before "Sketch to Scale" exists in the DOM. */
d.check(
  await (async () => {
    /* ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. Sweep of 2026-09-03. */
    const b = page.getByRole("button", { name: "Defaults", exact: true }).first();
    if (!(await b.isVisible().catch(() => false))) return false;
    await b.click();
    return true;
  })(),
  "the Defaults group opened",
);
const sketchTabBtn = page.getByRole("button", { name: "Sketch to Scale", exact: true }).first();
await sketchTabBtn.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const tabHit = await page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === "Sketch to Scale");
  if (!b) return null;
  const r = b.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return { visible: false };
  b.click();
  return { visible: true };
});
d.check(
  !!tabHit && tabHit.visible,
  "⚠⚠⚠ Settings names the feature — a group of its own, which is the surface the census reads",
);
await waitUntilText(/Ortho/);
const body = await d.text();
d.check(/Ortho/.test(body) && /12'-6"/.test(body), "…and the panel explains the grammar and the ortho mode");

/*
 * ⚠ The setting is the SAME one the field's own toggle writes. Two controls over
 * two different keys would be the defect this section is fixing wearing a
 * different hat.
 */
const box = await page.evaluate(() => {
  const l = [...document.querySelectorAll("label")].find((x) => /Ortho \(constrain/.test(x.innerText));
  const i = l?.querySelector("input[type=checkbox]");
  if (!i) return null;
  const before = i.checked;
  i.click();
  return { before, after: i.checked };
});
/*
 * ⚠⚠ **`before === true` IS THE POINT, AND IT IS A STRONGER CHECK THAN "IT
 * FLIPS".** Nothing here has touched Settings — ortho was switched on earlier in
 * this run by the toggle INSIDE THE PRECISION FIELD. Seeing it already ticked
 * proves the two controls write the SAME key, which is the defect this section
 * would otherwise be re-introducing in a different hat: two surfaces over two
 * settings, each reporting a mode the other does not obey.
 */
d.check(
  !!box && box.before === true && box.after === false,
  `⚠⚠ the checkbox already carried what the FIELD's toggle set, and flips it back (${JSON.stringify(box)})`,
);
await page.getByRole("button", { name: "Done", exact: true }).click();
await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 5000 });

d.check((await d.error()) === "", "and nothing errored on the way");
d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);

process.exit(await d.report("§138 sketch to scale — a length drawn by typing it"));
