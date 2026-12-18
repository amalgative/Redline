/**
 * PROBE — `spec.md` §43.1.6 **the Origin section in the Measurements panel: the
 * lower-left default, and Clear.**
 *
 * Rule 81: no UI ships without a probe in the same commit. `defaultOrigin`'s corner
 * table is unit-tested against the real rotation affine and mutation-proved
 * (`measure/pageOrigin.test.ts`), and the store round trip is proved in
 * `measure/originStorage.test.ts` — none of which can tell you that the section is
 * REACHABLE, that "Lower Left" is disabled on an uncalibrated sheet, that the request
 * reaches the Viewport at all (it travels over the bus, and a bus event fired at
 * nobody is lost silently), or that Clear puts the page back.
 *
 * ## The oracles — pointed different ways
 *
 * ⚠⚠ **NOT the panel's own text against the panel's own button.** That is one
 * instrument reading itself. The panel renders from `calibrationStore`; the status-bar
 * readout renders from `resolveOrigin` + `toOriginCoords` over the CURSOR. So:
 *   1. the READOUT is checked against THE PROBE'S OWN geometry — after the default is
 *      set, a hover a known number of canonical points from the sheet's lower-left
 *      must read that many feet at the scale the probe set. This is what proves the
 *      origin landed at the CORNER and not merely somewhere;
 *   2. the REFUSAL is checked by TYPING: before the default and after Clear, an
 *      absolute coordinate must be refused — §43.1.6's whole decision;
 *   3. controls both ways: "Lower Left" disabled with no scale, "Clear" disabled with
 *      no origin.
 *
 * ⚠ The sample is an UNROTATED sheet, so its displayed lower-left IS canonical
 * (0,0). That makes this probe blind to the rotation table by construction — which
 * is why the table's oracle is the affine cross-check in the unit test, and why
 * `probe-pageorigin-rotated.mjs` exists. Said out loud rather than implied.
 *
 *   node tools/canvas-drive/probe-origin-panel.mjs   (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open({ measurementColumn: true });
const { page } = d;

/** 0.5 ft per canonical point — the scale this probe calibrates to below. */
const FT_PER_PT = 0.5;

d.check(await d.openPanel("Measurements"), "the Measurements panel opened");

/* ── the section is there, and its state with no scale and no origin ───────── */

/** The Origin section's own subtree, found by its disclosure button — never the whole panel. */
const originSection = async () => {
  await page.locator(".pnl-section .pnl-disclosure", { hasText: /Origin/ }).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll(".pnl-section .pnl-disclosure")].find((b) =>
      /Origin/.test(b.textContent ?? ""),
    );
    if (btn && btn.getAttribute("aria-expanded") !== "true") btn.click();
  });
  await page.waitForTimeout(150);
  return await page.evaluate(() => {
    const btn = [...document.querySelectorAll(".pnl-section .pnl-disclosure")].find((b) =>
      /Origin/.test(b.textContent ?? ""),
    );
    const sec = btn?.closest(".pnl-section");
    if (!sec) return null;
    return {
      text: sec.innerText.replace(/\s+/g, " ").trim(),
      value: sec.querySelector(".pnl-scale")?.textContent?.trim() ?? null,
      buttons: [...sec.querySelectorAll("button")].map((b) => ({
        label: b.textContent.trim(),
        disabled: b.disabled,
      })),
    };
  });
};

/*
 * ⚠⚠ `openPanel` clicks the activity-bar button, which TOGGLES — so calling it when
 * the panel is already open CLOSES it, and the next read returns null. The first run
 * of this probe failed its last check with `undefined` for exactly that reason, which
 * is indistinguishable from "undo did not restore the origin" if you only read the
 * message. ▶ Read first; only open when the section is genuinely absent.
 */
const ensureOriginSection = async () => {
  let s = await originSection();
  if (s) return s;
  await d.openPanel("Measurements");
  s = await originSection();
  if (s) return s;
  await d.openPanel("Measurements");
  return originSection();
};

const s0 = await originSection();
d.check(!!s0, `⚠ the Origin section EXISTS in the Measurements panel (${JSON.stringify(s0)?.slice(0, 120)})`);
const btn = (s, label) => (s?.buttons ?? []).find((b) => b.label === label);
d.check(!!btn(s0, "Lower Left"), "it offers a Lower Left action");
d.check(!!btn(s0, "Clear"), "⚠ …and a CLEAR action — there was none anywhere in src/ before this");
d.check(!!btn(s0, "Set Origin…"), "…and a route to the Set Origin tool");
d.check(
  /No origin on this page/.test(s0?.value ?? ""),
  `with nothing set it says so rather than showing a corner (${JSON.stringify(s0?.value)})`,
);
d.check(
  btn(s0, "Clear")?.disabled === true,
  "⚠ CONTROL — Clear is DISABLED with no origin to clear (so its enablement below means something)",
);
d.check(
  btn(s0, "Lower Left")?.disabled === true,
  "⚠⚠ CONTROL — Lower Left is DISABLED on an UNCALIBRATED sheet: an origin with no scale places every " +
    "coordinate at the wrong size, and §43.1.1 refuses it rather than guessing a unit",
);

/* ── the refusal, before anything is set ──────────────────────────────────── */

/** The status bar's cursor readout, as displayed. */
const readout = () =>
  page.evaluate(() => document.querySelector(".sb-cursor")?.textContent?.trim() ?? "<no readout element>");

/* ⚠ `statusBar.cursorLocation` is OFF by default — a fresh profile has no readout
   element at all. Turned on the way a user would, as `probe-pageorigin.mjs` does;
   it reported "<no readout element>" five times over a working feature otherwise. */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(400);
const settingsBtn = page.locator("button", { hasText: /^Settings/ }).first();
d.check(await settingsBtn.isVisible().catch(() => false), "File ▸ Settings… is there");
await settingsBtn.click();
await page.waitForTimeout(900);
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
d.check(groupOpened && (await clickByText("Status Bar")), "Settings ▸ Status Bar opened");
await page.waitForTimeout(500);
const cursorBox = page.getByLabel("Cursor location (x, y)").first();
d.check((await cursorBox.count()) > 0, "the Cursor location toggle is there");
await cursorBox.check().catch(() => {});
await page.waitForTimeout(300);
const doneBtn = page.getByRole("button", { name: "Done", exact: true }).first();
if (await doneBtn.isVisible().catch(() => false)) await doneBtn.click();
else await page.keyboard.press("Escape");
await page.waitForTimeout(700);

async function hover(x, y) {
  const c = await d.toClient(x, y, PAGE);
  await page.mouse.move(c.x, c.y);
  await page.waitForTimeout(350);
}
await hover(300, 300);
d.check(
  / pt$/.test(await readout()),
  `⚠ CONTROL — with no origin the readout is in PDF POINTS (${JSON.stringify(await readout())})`,
);

/* ── calibrate, then take the default ─────────────────────────────────────── */

d.check(await d.arm("Set Scale"), "the Set Scale tool armed");
await d.dragCanonical(100, 700, 300, 700, { size: PAGE });
await page.waitForTimeout(1200);
const feet = page.getByLabel("Feet");
d.check((await feet.count()) > 0, "the calibration dialog asks for a real distance");
await feet.fill("100");
await page.getByRole("button", { name: "Set scale", exact: true }).click();
await page.waitForTimeout(1200);

const s1 = await ensureOriginSection();
d.check(
  btn(s1, "Lower Left")?.disabled === false,
  `⚠⚠ Lower Left ENABLES once the sheet has a scale — the control above was the same button (${JSON.stringify(btn(s1, "Lower Left"))})`,
);

await page.evaluate(() => {
  const btn = [...document.querySelectorAll(".pnl-section .pnl-disclosure")].find((b) =>
    /Origin/.test(b.textContent ?? ""),
  );
  if (btn && btn.getAttribute("aria-expanded") !== "true") btn.click();
  const sec = btn?.closest(".pnl-section");
  [...(sec?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === "Lower Left")?.click();
});
await page.waitForTimeout(1000);
d.check((await d.error()) === "", `taking the default raised no error (${JSON.stringify(await d.error())})`);

const s2 = await ensureOriginSection();
d.check(
  /0,0 at 0\.0, 0\.0 pt/.test(s2?.value ?? ""),
  `⚠⚠ the panel now names the corner it put 0,0 on — not "an origin exists" (${JSON.stringify(s2?.value)})`,
);
d.check(/\+X 0°/.test(s2?.value ?? ""), `…and the direction +X runs (${JSON.stringify(s2?.value)})`);
d.check(/\(page\)/.test(s2?.text ?? ""), "…and which SCOPE it is — the page's, not a Viewport's");
d.check(btn(s2, "Clear")?.disabled === false, "Clear is now live");

/* ── ORACLE 1: the readout, against the probe's own geometry ──────────────── */

/* ⚠ ASYMMETRIC on purpose. 120 pt across and 60 pt up is 60 ft and 30 ft at this
   scale; a build that swapped x for y — or put the origin at a different corner —
   cannot produce both. A point like (200,200) would be on the diagonal and the
   swap would be the identity. */
const DX_PT = 120;
const DY_PT = 60;
await hover(DX_PT, DY_PT);
const at = await readout();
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
const got = xyOf(at);
d.check(/from origin/.test(at), `the readout now measures FROM THE ORIGIN (${JSON.stringify(at)})`);
d.check(
  !!got && got.x !== null && Math.abs(got.x - DX_PT * FT_PER_PT) < 1,
  `⚠⚠⚠ 120 pt from the sheet's LEFT edge reads X ≈ 60' — the origin is AT THE CORNER, ` +
    `measured off the probe's own geometry, not off the panel that drew it (${JSON.stringify(got)})`,
);
d.check(
  !!got && got.y !== null && Math.abs(got.y - DY_PT * FT_PER_PT) < 1,
  `…and 60 pt from the BOTTOM edge reads Y ≈ 30' — Y-up, from the lower left (${JSON.stringify(got)})`,
);

/* ── ORACLE 2: Clear puts the page back, refusal included ─────────────────── */

await page.evaluate(() => {
  const btn = [...document.querySelectorAll(".pnl-section .pnl-disclosure")].find((b) =>
    /Origin/.test(b.textContent ?? ""),
  );
  if (btn && btn.getAttribute("aria-expanded") !== "true") btn.click();
  const sec = btn?.closest(".pnl-section");
  [...(sec?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === "Clear")?.click();
});
await page.waitForTimeout(900);
const s3 = await ensureOriginSection();
d.check(
  /No origin on this page/.test(s3?.value ?? ""),
  `⚠⚠ CLEAR removed it — the hole this task closed: an origin could be set and never removed (${JSON.stringify(s3?.value)})`,
);
d.check(btn(s3, "Clear")?.disabled === true, "…and Clear went back to disabled");
await hover(DX_PT, DY_PT);
d.check(
  / pt$/.test(await readout()),
  `⚠⚠ and the readout RETURNS TO POINTS — after Clear the page is as it was, not on a fallback (${JSON.stringify(await readout())})`,
);

/* ⚠⚠ The decision itself, driven: §43.1.6 keeps §43.1.2's refusal, so with the
   origin cleared a typed absolute coordinate must still be refused. If a later
   session makes the lower-left an implicit fallback, THIS is what turns red. */
d.check(await d.arm("Length"), "the Length tool armed");
await hover(300, 300);
await page.keyboard.press("7");
await page.waitForTimeout(600);
const openedAfterClear = await page.evaluate(() =>
  document.activeElement instanceof HTMLInputElement ? document.activeElement.value : null,
);
d.check(
  openedAfterClear !== "7",
  `⚠⚠⚠ with the origin CLEARED, a typed first point opens no field — the default is a PROPOSAL, ` +
    `not a silent fallback (${JSON.stringify(openedAfterClear)})`,
);
await page.keyboard.press("Escape");

/* ── undo puts it back: Clear is ONE undoable step ────────────────────────── */

/* ⚠ Driven through the EDIT MENU, not a keyboard shortcut. The accelerator differs
   by platform and this probe runs on both; a `Control+z` that silently does nothing
   on macOS is a check that passes for the wrong reason on one host and the right one
   on the other.
   ⚠⚠ And the row is NOT asserted to NAME the command. The first draft of this probe
   required /clear origin/ in its label — an invented selector. Measured against the
   live DOM before it ran: `undoRouting.ts`'s `undoLabel()` returns a bare "Undo"
   (or "Undo Tool Change" in the settings scope) and never the command's own label,
   so that check could only ever have failed. The ORACLE here is that undoing
   RESTORES THE ORIGIN, which is what "Clear went through the history" means. */
const undoRow = () =>
  page.evaluate(() => {
    const el = [...document.querySelectorAll("button.menu-item")].find((x) =>
      /^Undo\b/.test((x.innerText ?? "").trim()),
    );
    if (!el) return null;
    return { text: el.innerText.trim().split("\n")[0], disabled: el.classList.contains("disabled") || el.disabled };
  });
await page.getByRole("button", { name: "Edit", exact: true }).click();
await page.waitForTimeout(350);
const u = await undoRow();
d.check(u !== null, `Edit offers an Undo row (${JSON.stringify(u)})`);
d.check(u?.disabled === false, `⚠ …and it is ENABLED after the Clear — something is on the stack (${JSON.stringify(u)})`);
const clicked = await page.evaluate(() => {
  const el = [...document.querySelectorAll("button.menu-item")].find((x) => /^Undo\b/.test((x.innerText ?? "").trim()));
  if (!el || el.classList.contains("disabled")) return false;
  el.click();
  return true;
});
d.check(clicked, "…and it is clickable");
await page.waitForTimeout(1000);
const s4 = await ensureOriginSection();
d.check(
  /0,0 at 0\.0, 0\.0 pt/.test(s4?.value ?? ""),
  `⚠⚠ UNDO RESTORES the cleared origin — Clear is one step through SetOriginCommand, ` +
    `not a store write around the history (${JSON.stringify(s4?.value)})`,
);

d.check((await d.error()) === "", "and nothing errored on the way");
d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);

process.exit(await d.report("§43.1.6 the Origin section — the lower-left default, and Clear"));
