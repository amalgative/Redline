/**
 * PROBE — `spec.md` §43.1 on a **ROTATED PAGE**: the one clause of §43.1.5's proof-owed
 * list with nothing behind it.
 *
 * ## ⚠⚠ Why this is a second probe and not a unit test
 *
 * `measure/pageOrigin.test.ts` rotates the ORIGIN (`ORIGIN_90`) and covers anisotropic
 * sheets, refusals and the round trip. It cannot cover a rotated PAGE, and a test that
 * tried would have passed while proving nothing: `projectNextPoint` never sees a page's
 * `/Rotate`. Rotation is absorbed earlier, by `screenToCanon` / `canonToScreen`, and
 * §43.1 stores an origin from a CANONICAL point — so the only layer where a rotated page
 * is visible at all is this one.
 *
 * ## The invariant this is really about
 *
 * An origin is **stored and looked up in the same space**, and that space is canonical.
 * On an unrotated sheet canonical and PDF coordinates are IDENTICAL, so a build that
 * converted between them — or a reader who trusted `PageOrigin.point`'s comment when it
 * still said "in PDF points" — would look correct on every fixture in this repo and put
 * every origin on a rotated sheet in the wrong place. `/Rotate 270` is where that shows.
 *
 * ## The oracles — the same two, pointed the same different ways
 *
 *   1. the READOUT against the PROBE'S OWN geometry: a point a known number of canonical
 *      points from the origin must read that many feet at the scale the probe set;
 *   2. the DRAWN LINE by a HIT TEST, with a click beside it as the control.
 *
 *   node tools/canvas-drive/probe-pageorigin-rotated.mjs   (see README.md for setup)
 */
import { open, PAGE_2 } from "./drive.mjs";

/** ⚠ 792×612 — the canonical box of a 612×792 page turned 270°, not the page's own size. */
const SHEET = PAGE_2;

const d = await open({ sample: "rotated-sheet.pdf", measurementColumn: true });
const { page } = d;

/** 0.5 ft per canonical point — the scale the calibration below sets. */
const FT_PER_PT = 0.5;

/* ── the page really is rotated — the control for everything after it ─────── */

const rotation = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { docRegistry } = await import("/src/engine/documents/registry.ts");
  const a = useDocumentsStore.getState().getActive();
  const rt = a ? docRegistry.get(a.id) : null;
  /* ⚠ a Map, not an array — `pageSizes.get(0)`, which the type says and a `[0]` would
     have read as undefined, failing this control for the wrong reason. */
  return rt?.pageSizes?.get(0) ?? null;
});
d.check(
  !!rotation && rotation.width > rotation.height,
  `⚠⚠ THE CONTROL — the sheet is LANDSCAPE as displayed, so /Rotate 270 was applied ` +
    `(${JSON.stringify(rotation)}); on a build that ignored rotation this probe would be measuring an ordinary page`,
);

const waitFrames = (n = 2) =>
  page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const step = () => {
          if (--left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    n,
  );

/* ── calibrate: 200 canonical pt = 100 ft ────────────────────────────────── */

d.check(await d.arm("Set Scale"), "the Set Scale tool armed");
await d.dragCanonical(200, 300, 400, 300, { size: SHEET });
const feet = page.getByLabel("Feet");
await feet.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await feet.count()) > 0, "the calibration dialog asks for a real distance");
await feet.fill("100");
/* ⚠ "Set scale", exactly as `probe-pageorigin.mjs` clicks it — my first draft guessed
   /^(Apply|OK|Set)$/ and timed out after three checks, which reads as a broken probe. */
await page.getByRole("button", { name: "Set scale", exact: true }).click();
await feet.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
await waitFrames(3);

/* ── the status-bar readout has to be switched on ─────────────────────────── */

/* ⚠ Settings is reached through File, as the unrotated probe does — the readout is OFF
   by default (`statusBar.cursorLocation`), so without this there is no readout element
   at all and every reading below would report "<no readout element>". */
await page.getByRole("button", { name: "File", exact: true }).click();
const settingsBtn = page.locator("button", { hasText: /^Settings/ }).first();
await settingsBtn.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(await settingsBtn.isVisible().catch(() => false), "File ▸ Settings… is there");
await settingsBtn.click();
await page
  .waitForFunction(
    () => [...document.querySelectorAll("button")].some((x) => x.innerText.trim() === "Interface"),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});

const clickByText = (label) =>
  page.evaluate((want) => {
    const b = [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === want);
    if (!b) return false;
    const r = b.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    b.click();
    return true;
  }, label);
await clickByText("Interface");
await page
  .waitForFunction(
    () => [...document.querySelectorAll("button")].some((x) => x.innerText.trim() === "Status Bar"),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
await clickByText("Status Bar");
const cursorBox = page.getByLabel("Cursor location (x, y)").first();
await cursorBox.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
await cursorBox.check().catch(() => {});
await waitFrames(2);
const doneBtn = page.getByRole("button", { name: "Done", exact: true }).first();
if (await doneBtn.isVisible().catch(() => false)) await doneBtn.click();
else await page.keyboard.press("Escape");
await cursorBox.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
await page.locator(".sb-cursor").first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});

const readout = () =>
  page.evaluate(() => document.querySelector(".sb-cursor")?.textContent?.trim() ?? "<no readout element>");

function feetOf(text) {
  const m = /(-?)(\d+(?:\.\d+)?)'(?:\s*-?\s*(\d+(?:\.\d+)?)(?:\s+(\d+)\/(\d+))?")?/.exec(text ?? "");
  if (!m) return null;
  const inches = (m[3] ? Number(m[3]) : 0) + (m[4] ? Number(m[4]) / Number(m[5]) : 0);
  const v = Number(m[2]) + inches / 12;
  return m[1] === "-" ? -v : v;
}
function xyOf(text) {
  const m = /X\s+(.+?),\s*Y\s+(.+?)\s+from/.exec(text ?? "");
  return m ? { x: feetOf(m[1]), y: feetOf(m[2]) } : null;
}
async function hover(x, y) {
  const c = await d.toClient(x, y, SHEET);
  await page.mouse.move(c.x, c.y);
  await waitFrames(3);
}

/* ── Set Origin on the rotated sheet ──────────────────────────────────────── */

d.check(await d.arm("Set Origin"), "the Set Origin tool armed");
/**
 * ⚠⚠ **ASYMMETRIC ON PURPOSE, and the first draft was not.** It read `{250, 250}` — on
 * the diagonal, where swapping x and y is the IDENTITY. The mutation written to prove
 * this probe measures rotation (store the origin in the other space) therefore changed
 * NOTHING and the probe passed, which is indistinguishable from a probe that cannot
 * fail. A coordinate check whose test point is symmetric cannot tell an x from a y.
 */
const O_CLICK = { x: 250, y: 180 };
await d.clickCanonical(O_CLICK.x, O_CLICK.y, { size: SHEET });
await waitFrames(2);
await page.keyboard.press("Enter");
await page
  .waitForFunction(async () => {
    const { usePageOriginStore } = await import("/src/state/pageOriginStore.ts");
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const a = useDocumentsStore.getState().getActive();
    return !!(a && usePageOriginStore.getState().getOrigin(a.id, 0));
  }, null, { timeout: 5000 })
  .catch(() => waitFrames(4));
d.check((await d.error()) === "", `setting the origin on a rotated sheet raised no error (${JSON.stringify(await d.error())})`);

/* ── oracle 1: the readout, against the probe's own geometry ──────────────── */

await hover(O_CLICK.x, O_CLICK.y);
await page
  .waitForFunction(() => /from origin/.test(document.querySelector(".sb-cursor")?.textContent ?? ""), null, { timeout: 5000 })
  .catch(() => {});
const atOrigin = await readout();
const z = xyOf(atOrigin);
d.check(
  !!z && z.x !== null && z.y !== null && /from origin/.test(atOrigin),
  `the readout measures FROM THE ORIGIN, in feet, on a rotated sheet (${JSON.stringify(atOrigin)})`,
);
/* ⚠ The click may snap, so the origin need not be exactly where the pointer was; the
   offset is carried into every expectation below rather than assumed away. */
const snapFt = z ? Math.hypot(z.x ?? 99, z.y ?? 99) : 99;
d.check(snapFt <= 3, `the click point reads ~0,0 within snap (${snapFt.toFixed(2)} ft)`);

const DX_PT = 80;
const DY_PT = 40;
await hover(O_CLICK.x + DX_PT, O_CLICK.y + DY_PT);
await page
  .waitForFunction(
    (prev) => (document.querySelector(".sb-cursor")?.textContent?.trim() ?? "") !== prev,
    atOrigin,
    { timeout: 5000 },
  )
  .catch(() => {});
const away = xyOf(await readout());
const wantX = (z?.x ?? 0) + DX_PT * FT_PER_PT;
const wantY = (z?.y ?? 0) + DY_PT * FT_PER_PT;
d.check(
  !!away && away.x !== null && Math.abs(away.x - wantX) < 1 && away.y !== null && Math.abs(away.y - wantY) < 1,
  `⚠⚠⚠ ON A /Rotate 270 SHEET, 80 canonical pt right and 40 UP still read X ≈ ${wantX.toFixed(1)}', ` +
    `Y ≈ ${wantY.toFixed(1)}' — the origin's axes follow the sheet AS DISPLAYED. A build that stored the ` +
    `origin in PDF space and looked it up in canonical would be wrong here by the rotation, and right on ` +
    `every other fixture in this repo (${JSON.stringify(away)})`,
);

/* ── oracle 2: a line placed by typed coordinates, then hit-tested ────────── */

d.check(await d.arm("Length"), "the Length tool armed");
await hover(300, 300);
await page.keyboard.press("2");
await page.waitForFunction(() => document.activeElement?.tagName === "INPUT", null, { timeout: 5000 }).catch(() => {});
await page.keyboard.type("0,10");
await waitFrames(2);
await page.keyboard.press("Enter");
await waitFrames(3);
d.check((await d.countRows()) === 0, "a typed first point alone draws nothing");
await page.keyboard.press("@");
await page.waitForFunction(() => document.activeElement?.tagName === "INPUT", null, { timeout: 5000 }).catch(() => {});
await page.keyboard.type("60,0");
await waitFrames(2);
await page.keyboard.press("Enter");
await page
  .waitForFunction(() => document.querySelectorAll("tbody tr").length >= 1, null, { timeout: 5000 })
  .catch(() => {});
d.check((await d.countRows()) === 1, `the second typed point finished ONE measurement (${await d.countRows()} rows)`);
const measured = feetOf(await page.locator("tbody tr").first().innerText());
d.check(measured !== null && Math.abs(measured - 60) < 0.5, `the measurement is 60 ft on the rotated sheet (${measured})`);

/* The origin in canonical points, from the click and the measured snap. */
const O = { x: O_CLICK.x - (z?.x ?? 0) / FT_PER_PT, y: O_CLICK.y - (z?.y ?? 0) / FT_PER_PT };
/* `20,10` is 40,20 pt from the origin; the line runs 60 ft = 120 pt along the origin's +X. */
const mid = { x: O.x + 40 + 60, y: O.y + 20 };

d.check(await d.arm("Select", { group: /^Tools|^Select|^Measure/ }), "the Select tool armed");
await d.clickCanonical(mid.x, mid.y + 25, { size: SHEET });
await waitFrames(3);
const beside = await page.locator(".mk-selected").count();
d.check(beside === 0, `⚠ CONTROL — a click 25 pt BESIDE where the line should be selects nothing (${beside})`);
await d.clickCanonical(mid.x, mid.y, { size: SHEET });
await page.locator(".mk-selected").first().waitFor({ state: "attached", timeout: 5000 }).catch(() => {});
const onLine = await page.locator(".mk-selected").count();
d.check(
  onLine === 1,
  `⚠⚠⚠ on the ROTATED sheet a click at (origin + 100, origin + 20) pt SELECTS the line — typed ` +
    `coordinates put it where the readout says they would (${onLine} selected)`,
);

d.check((await d.error()) === "", "and nothing errored on the way");
d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);

process.exit(await d.report("§43.1 page origin on a ROTATED page — the readout and the placement"));
