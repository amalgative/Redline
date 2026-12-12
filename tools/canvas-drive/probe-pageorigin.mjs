/**
 * PROBE — `spec.md` §43.1 **a page origin, and coordinates typed from it.**
 *
 * Rule 81: no UI ships without a probe in the same commit. The grammar, the
 * projection, the storage and the tools are unit-tested and mutation-proved
 * (`measure/pageOrigin.test.ts`, `measure/originStorage.test.ts`,
 * `tools/precisionSeam.test.ts`) — none of which can tell you that Set Origin is
 * reachable, that the field OPENS with no shape in progress, or that a typed
 * coordinate lands where the sheet says it is.
 *
 * ## The oracles — two instruments, pointed different ways
 *
 * ⚠⚠ **Not "a markup appeared", and not the readout agreeing with the entry.**
 * Readout and entry share `toOriginCoords`/`fromOriginCoords`, whose inverse
 * property is already a unit test — checking one against the other here would be
 * two instruments pointed the same way. So:
 *   1. the READOUT is checked against the PROBE'S OWN geometry: hovering a point a
 *      known number of canonical points from the click must read that many feet at
 *      the scale the probe set;
 *   2. the DRAWN LINE is checked by a HIT TEST: the Select tool clicked where the
 *      probe computes the line must be selects it, and a click beside it selects
 *      nothing (the control).
 *
 *   node tools/canvas-drive/probe-pageorigin.mjs   (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open({ measurementColumn: true });
const { page } = d;

/** 0.5 ft per canonical point — the scale the calibration below sets. */
const FT_PER_PT = 0.5;

/* ── calibrate: 200 pt = 100 ft ──────────────────────────────────────────── */

d.check(await d.arm("Set Scale"), "the Set Scale tool armed");
await d.dragCanonical(100, 700, 300, 700, { size: PAGE });
await page.waitForTimeout(1200);
const feet = page.getByLabel("Feet");
d.check((await feet.count()) > 0, "the calibration dialog asks for a real distance");
await feet.fill("100");
await page.getByRole("button", { name: "Set scale", exact: true }).click();
await page.waitForTimeout(1000);

/* ── turn the cursor readout on — DRIVEN through Settings, not seeded ────────── */

/* ⚠ Off by default (`statusBar.cursorLocation`), so a fresh profile has no readout
   element at all: the first run of this probe reported "<no readout element>" five
   times over a feature that worked. Enabled the way a user would. */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(400);
const settingsBtn = page.locator("button", { hasText: /^Settings/ }).first();
d.check(await settingsBtn.isVisible().catch(() => false), "File ▸ Settings… is there");
await settingsBtn.click();
await page.waitForTimeout(900);
/* ⚠ By visible TEXT, as probe-precision finds its Settings tabs — the group
   buttons carry more than their word in their accessible name, so a role+name
   lookup found nothing on the first run. */
const clickByText = (label) =>
  page.evaluate((want) => {
    const b = [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === want);
    if (!b) return false;
    const r = b.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    b.click();
    return true;
  }, label);
const groupOpened = await clickByText("Interface");
await page.waitForTimeout(500);
const statusTab = groupOpened && (await clickByText("Status Bar"));
d.check(statusTab, "Settings ▸ Status Bar opened");
await page.waitForTimeout(500);
const cursorBox = page.getByLabel("Cursor location (x, y)").first();
d.check((await cursorBox.count()) > 0, "the Cursor location toggle is there");
await cursorBox.check().catch(() => {});
await page.waitForTimeout(300);
const doneBtn = page.getByRole("button", { name: "Done", exact: true }).first();
if (await doneBtn.isVisible().catch(() => false)) await doneBtn.click();
else await page.keyboard.press("Escape");
await page.waitForTimeout(700);

/** The status bar's cursor readout, as displayed. */
const readout = () =>
  page.evaluate(() => document.querySelector(".sb-cursor")?.textContent?.trim() ?? "<no readout element>");

/**
 * Feet from an architectural or decimal length: `-12'-6 1/2"`, `12'-6"`, `12.5'`, `0'`.
 * ⚠ Returns null rather than 0 on anything it cannot read — a readout that says
 * nothing must never be taken for one that says zero.
 */
function feetOf(text) {
  const m = /(-?)(\d+(?:\.\d+)?)'(?:\s*-?\s*(\d+(?:\.\d+)?)(?:\s+(\d+)\/(\d+))?")?/.exec(text ?? "");
  if (!m) return null;
  const inches = (m[3] ? Number(m[3]) : 0) + (m[4] ? Number(m[4]) / Number(m[5]) : 0);
  const v = Number(m[2]) + inches / 12;
  return m[1] === "-" ? -v : v;
}
/**
 * The value of the FOCUSED input, which is where the precision field puts its first
 * keystroke. ⚠⚠ Not "any input whose value is N": the first run matched the page-
 * number box, which reads 1 on page 1 — and a two-page sample means "2" is in the
 * page count too. That check could pass or fail whatever the field did.
 */
const focusedValue = () =>
  page.evaluate(() => (document.activeElement instanceof HTMLInputElement ? document.activeElement.value : null));

/** X and Y, in feet, from a readout like `X 20'-0", Y 10'-0" from origin`. */
function xyOf(text) {
  const m = /X\s+(.+?),\s*Y\s+(.+?)\s+from/.exec(text ?? "");
  return m ? { x: feetOf(m[1]), y: feetOf(m[2]) } : null;
}
async function hover(x, y) {
  const c = await d.toClient(x, y, PAGE);
  await page.mouse.move(c.x, c.y);
  await page.waitForTimeout(350);
}

/* ── the control: no origin, so a digit over the sheet opens nothing ────────── */

d.check(await d.arm("Length"), "the Length tool armed");
await hover(300, 300);
d.check(/ pt$/.test(await readout()), `with no origin the readout stays in PDF points (${JSON.stringify(await readout())})`);
await page.keyboard.press("7");
await page.waitForTimeout(500);
const openedWithoutOrigin = (await focusedValue()) === "7";
d.check(
  !openedWithoutOrigin,
  "⚠ CONTROL — with NO origin, a digit typed over the sheet with no shape in progress opens no field " +
    "(the gate below must be the origin, not the digit)",
);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

/* ── Set Origin: click, Enter ─────────────────────────────────────────────── */

d.check(await d.arm("Set Origin"), "⚠ the Set Origin tool is REACHABLE from the toolbar");
const O_CLICK = { x: 100, y: 300 };
await d.clickCanonical(O_CLICK.x, O_CLICK.y, { size: PAGE });
await page.waitForTimeout(400);
await page.keyboard.press("Enter");
await page.waitForTimeout(900);
d.check((await d.error()) === "", `setting the origin raised no error (${JSON.stringify(await d.error())})`);

/* ── oracle 1: the readout, against the probe's own geometry ──────────────── */

await hover(O_CLICK.x, O_CLICK.y);
const atOrigin = await readout();
const z = xyOf(atOrigin);
d.check(
  !!z && z.x !== null && z.y !== null && /from origin/.test(atOrigin),
  `over the page the readout now measures FROM THE ORIGIN, in feet (${JSON.stringify(atOrigin)})`,
);
/* ⚠ The click may SNAP (grid, content), so the origin need not be exactly where the
   pointer was. What must hold is that it is CLOSE — and the offset is carried into
   every expectation below rather than assumed away. */
const snapFt = z ? Math.hypot(z.x ?? 99, z.y ?? 99) : 99;
d.check(snapFt <= 3, `the click point reads ~0,0 — the origin is where it was clicked, within snap (${snapFt.toFixed(2)} ft)`);

const DX_PT = 80;
const DY_PT = 40;
await hover(O_CLICK.x + DX_PT, O_CLICK.y + DY_PT);
const away = xyOf(await readout());
const wantX = (z?.x ?? 0) + DX_PT * FT_PER_PT; // 40 ft
const wantY = (z?.y ?? 0) + DY_PT * FT_PER_PT; // 20 ft
d.check(
  !!away && away.x !== null && Math.abs(away.x - wantX) < 1 && away.y !== null && Math.abs(away.y - wantY) < 1,
  `⚠⚠ 80 pt right and 40 pt UP reads X ≈ ${wantX.toFixed(1)}', Y ≈ ${wantY.toFixed(1)}' at 0.5 ft/pt ` +
    `— scale AND axis direction, measured off the probe's geometry (${JSON.stringify(away)})`,
);

/* ── a Length started by TYPING its first point ───────────────────────────── */

d.check(await d.arm("Length"), "the Length tool armed again");
await hover(300, 300);
await page.keyboard.press("2");
await page.waitForTimeout(600);
const opened = (await focusedValue()) === "2";
d.check(opened, `⚠⚠ with an origin, a digit typed with NO shape in progress OPENS the field, focused, holding it (${JSON.stringify(await focusedValue())})`);
await page.keyboard.type("0,10");
await page.waitForTimeout(500);
/* ⚠ Read off the FIELD's own echo line, not the page: `probeAssertionShape` flagged
   the first version, which matched the whole page's text — where "point" and
   "origin" could come from anywhere, including this feature's own tool hint. */
const echo = await page.evaluate(() => {
  const el = document.activeElement;
  if (!(el instanceof HTMLInputElement)) return "<the field is not focused>";
  return el.parentElement?.nextElementSibling?.textContent?.trim() ?? "<no echo line under the field>";
});
d.check(
  /^point 20, 10\s*'?\s*from the page's origin$/.test(echo),
  `⚠⚠ the field says it understood a POINT from the origin before Enter — the decimal-comma rule (${JSON.stringify(echo)})`,
);
await page.keyboard.press("Enter");
await page.waitForTimeout(700);
d.check((await d.countRows()) === 0, "a typed first point alone draws nothing");

await page.keyboard.press("@");
await page.waitForTimeout(500);
await page.keyboard.type("60,0");
await page.waitForTimeout(400);
await page.keyboard.press("Enter");
await page.waitForTimeout(1200);
d.check((await d.countRows()) === 1, `the second typed point finished ONE measurement (${await d.countRows()} rows)`);
const row = await page.locator("tbody tr").first().innerText();
const measured = feetOf(row);
d.check(
  measured !== null && Math.abs(measured - 60) < 0.5,
  `the measurement is 60 ft — started from a typed coordinate, finished by a typed offset (${measured}; ` +
    `row ${JSON.stringify(row.replace(/\s+/g, " ").slice(0, 80))})`,
);

/* ── oracle 2: the hit test — the line is WHERE the coordinates said ──────── */

/* The exact origin, in canonical points, from the click and the measured snap. */
const O = { x: O_CLICK.x - (z?.x ?? 0) / FT_PER_PT, y: O_CLICK.y - (z?.y ?? 0) / FT_PER_PT };
/* 20',10' is 40,20 pt from the origin; the line runs 60' = 120 pt along +X. */
const mid = { x: O.x + 40 + 60, y: O.y + 20 };

d.check(await d.arm("Select", { group: /^Tools|^Select|^Measure/ }), "the Select tool armed");
await d.clickCanonical(mid.x, mid.y + 25, { size: PAGE });
await page.waitForTimeout(600);
const beside = await page.locator(".mk-selected").count();
d.check(beside === 0, `⚠ CONTROL — a click 25 pt BESIDE where the line should be selects nothing (${beside})`);
await d.clickCanonical(mid.x, mid.y, { size: PAGE });
await page.waitForTimeout(600);
const onLine = await page.locator(".mk-selected").count();
d.check(
  onLine === 1,
  `⚠⚠⚠ a click AT (origin + 100, origin + 20) pt SELECTS the line — it was drawn where "20,10" ` +
    `and "@60,0" put it, not merely somewhere (${onLine} selected)`,
);

d.check((await d.error()) === "", "and nothing errored on the way");
d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);

process.exit(await d.report("§43.1 page origin — a line placed by coordinates typed from it"));
