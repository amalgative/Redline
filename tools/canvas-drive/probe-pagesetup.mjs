/**
 * PROBE — Page Setup (§1873): the dialog, and the limit it has to be honest about.
 *
 * ⚠⚠ **The check that matters is the REFUSAL.** Pages are resized by cropping
 * the source sheet, so this editor can only make a page smaller — nothing in it
 * can enlarge a page or scale its content. A dialog that listed every sheet size
 * and then quietly did nothing on the ones that did not fit would be
 * `docs/TODO.md`'s F11 defect. So the interesting path is not "ARCH D works", it
 * is "ARCH E is refused, says so before Apply, and leaves Apply disabled".
 *
 * ⚠⚠ **Both bundled fixtures are LETTER (612 × 792), and Letter is the SMALLEST
 * sheet in `SHEET_SIZES`** — so on this fixture every standard size is larger
 * and every one of them is correctly refused. Measured, after this probe was
 * first written assuming ARCH D: `sample.pdf` and `multipage.pdf` are both
 * 612 × 792. The "fits" case therefore uses a CUSTOM size, which drives the
 * custom width/height path as well. ⚠ The standard-sheet-that-fits path is
 * consequently NOT driven here, and cannot be until a large-format fixture is
 * committed — said plainly rather than left to look covered (rule 30's cousin:
 * the fixture decides which states a probe can reach).
 *
 * ⚠ `ContextMenu` binds `onPointerDown` and no `onClick` — see
 * `probe-pagesmenu.mjs`. `choose()` uses a real mouse press.
 *
 *   node tools/canvas-drive/probe-pagesetup.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open({ sample: "multipage-archd.pdf" });

const items = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].map((el) => ({
      label: el.innerText.trim(),
      off: el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );

async function choose(label) {
  const at = await d.page.evaluate((want) => {
    const el = [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].find(
      (b) => b.innerText.trim() === want,
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!at) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(1200);
  return true;
}

/** The dialog's body text, and whether Apply is refusing clicks. */
const dialog = () =>
  d.page.evaluate(() => {
    const m = document.querySelector(".modal");
    if (!m) return null;
    const apply = [...m.querySelectorAll("button")].find((b) => /Apply/i.test(b.textContent));
    return {
      head: m.querySelector(".modal-head")?.innerText.trim() ?? "",
      body: m.querySelector(".modal-body")?.innerText ?? "",
      applyOff: apply ? apply.disabled : null,
    };
  });

/**
 * Pick a value in one of the dialog's `Select` popups, by its visible label.
 *
 * ⚠⚠ **The option must be SCROLLED INTO the popup first, and this cost a
 * debugging session.** `SHEET_SIZES` has 14 entries plus two more rows, and the
 * popup caps its height and scrolls — measured at 197 × 264 px starting at
 * y=524, so it ends at y=788 while `ARCH C`'s own `getBoundingClientRect()`
 * reported **y=825**. Clicking that coordinate lands *below the scroller*, on
 * `.modal-backdrop`, whose `onClick` is `onClose` — so the probe silently closed
 * the dialog and then reported every later check as a failure of Page Setup.
 *
 * ⚠ This is **rule 24** — *off-screen is not occluded*. `elementFromPoint` said
 * `modal-backdrop`, which reads exactly like a z-index bug, and the popup's
 * z-index (300 vs the backdrop's 100) is not the problem. A rect is only a place
 * to click if it is inside its own scroll container.
 */
async function pickSelect(ariaLabel, optionText) {
  const trigger = d.page.locator(`[aria-label="${ariaLabel}"]`).first();
  if (!(await trigger.count())) return false;
  await trigger.click();
  await d.page.waitForTimeout(400);
  const at = await d.page.evaluate((want) => {
    const el = [...document.querySelectorAll(".uisel-popup .uisel-option")].find((o) =>
      o.textContent.trim().startsWith(want),
    );
    if (!el) return null;
    el.scrollIntoView({ block: "nearest" });
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    // ⚠ Asserted, not assumed: if the option is still not the thing at that
    // point, clicking would hit whatever is behind it and look like the feature
    // misbehaving rather than the probe missing.
    const hit = document.elementFromPoint(cx, cy);
    return { x: cx, y: cy, onTarget: el === hit || el.contains(hit) };
  }, optionText);
  if (!at) return false;
  if (!at.onTarget) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(900);
  return true;
}

const reportedTotal = async () => {
  const t = await d.text();
  const m = t.match(/Page\s+\d+\s*\/\s*(\d+)/i);
  return m ? Number(m[1]) : null;
};

/* ── it is reachable, and from the panel the spec puts it in ─────────────── */

d.check(await d.openPanel("Pages"), "the Pages panel opened");
d.check((await reportedTotal()) === 4, "the 4-sheet ARCH D fixture opened");

await d.page.locator('[aria-label="Pages menu"]').first().click();
await d.page.waitForTimeout(600);
const menu = await items();
const row = menu.find((x) => x.label === "Page Setup…");
d.check(!!row, "the Pages menu offers Page Setup…");
/**
 * ⚠⚠ It was `soon()` — greyed, under a comment saying it was unbuilt. That was
 * `probe-pagesmenu.mjs`'s CONTROL until this shipped, which is why that probe's
 * control moved to Export/Print Pages rather than being deleted.
 */
d.check(!!row && !row.off, "…and it is ENABLED — it was a soon() stub");
d.check(await choose("Page Setup…"), "Page Setup… is choosable");

let dlg = await dialog();
d.check(dlg?.head === "Page Setup", `…and it opened the dialog (head: “${dlg?.head}”)`);

/* ── ⚠⚠ a size that CANNOT fit — the honest path, and the reason this exists ─ */

/**
 * ⚠⚠ **This is the check that matters.** Pages are resized by cropping, so this
 * editor cannot enlarge one. A dialog that offered ARCH E and then quietly did
 * nothing would be `docs/TODO.md`'s F11 defect — a control doing something other
 * than what its label says — and that is the failure this feature was most
 * likely to ship with, because its NAME promises more than the model can do.
 */
d.check(await pickSelect("Page size", "ARCH E"), "ARCH E was chosen (larger than the ARCH D sheet)");
dlg = await dialog();
d.check(!!dlg && /cannot take that size/.test(dlg.body), "the dialog says the page cannot take that size");
d.check(!!dlg && /cannot enlarge a page/.test(dlg.body), "…and explains why, rather than only refusing");
d.check(!!dlg && /1 refused/.test(dlg.body), `…and counts it as refused (“${dlg?.body.match(/\d+ page selected[^\n]*/)?.[0] ?? ""}”)`);
d.check(!!dlg && /1728 × 2592/.test(dlg.body), "…naming the sheet's ACTUAL size, so the user knows what would fit");
/**
 * ⚠ THE CONTROL for the refusal. A dialog that showed the warning and still let
 * Apply be pressed would pass every check above while doing nothing at all.
 */
d.check(dlg?.applyOff === true, "…and Apply is DISABLED, so it cannot be pressed to no effect");

/* ── ⚠⚠ a STANDARD size that FITS — the half no Letter fixture could reach ── */

d.check(await pickSelect("Page size", "ARCH C"), "ARCH C was chosen (fits inside ARCH D)");
await d.page.waitForTimeout(1200);
dlg = await dialog();
d.check(!!dlg && /1 resized/.test(dlg.body), `the preview says it will resize (“${dlg?.body.match(/\d+ page selected[^\n]*/)?.[0] ?? ""}”)`);
d.check(dlg?.applyOff === false, "…and Apply is enabled");
d.check(!!dlg && !/cannot take that size/.test(dlg.body), "…with no refusal shown");
// ⚠ Matched against the PREVIEW line, not the intro. The first version used
// /(\d+) page/ and matched "The document has 4 pages", reporting the default
// range wrongly — a probe reading the wrong sentence and blaming the feature.
const selected = dlg?.body.match(/(\d+) page selected/)?.[1] ?? null;
d.check(selected === "1", `the range defaults to the current page (${selected})`);

/* ── applying it changes the SHEET ───────────────────────────────────────── */

/** Page 1's thumbnail aspect in the Pages panel — the sheet, not the dialog. */
const thumbRatio = () =>
  d.page.evaluate(() => {
    const img = document.querySelector(".page-thumb img");
    if (!img) return null;
    const r = img.getBoundingClientRect();
    return r.width && r.height ? Math.round((r.width / r.height) * 1000) / 1000 : null;
  });

const beforeRatio = await thumbRatio();
d.check(
  beforeRatio !== null && Math.abs(beforeRatio - 1728 / 2592) < 0.03,
  `page 1 starts at ARCH D's aspect (${beforeRatio})`,
);

const at = await d.page.evaluate(() => {
  const m = document.querySelector(".modal");
  if (!m) return null;
  const apply = [...m.querySelectorAll("button")].find((b) => /Apply/i.test(b.textContent));
  if (!apply) return null;
  const r = apply.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, off: apply.disabled };
});
d.check(!!at && at.off === false, "Apply is on screen and enabled");
if (at) {
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(3000);
}
d.check((await dialog()) === null, "the dialog closed on Apply");

/**
 * ⚠⚠ **The oracle is the SHEET, not the dialog.** A command that dispatched
 * nothing would close the dialog just the same — which is exactly what happened
 * while this probe was being written, when a mis-aimed click closed the modal
 * and every later check blamed the feature.
 */
const afterRatio = await thumbRatio();
// ARCH D is 0.667, ARCH C is 0.750 — a 12% change, far larger than thumbnail
// rounding, and the two are adjacent sheets so this is the tight case.
d.check(
  afterRatio !== null && Math.abs(afterRatio - 1296 / 1728) < 0.025,
  `…and page 1 is now ARCH C's 0.75 (aspect ${afterRatio}, was ${beforeRatio})`,
);

/* ── undo takes the whole dialog back in ONE press ───────────────────────── */

await d.page.keyboard.press("Control+z");
await d.page.waitForTimeout(2000);
const back = await thumbRatio();
d.check(
  back !== null && Math.abs(back - 1728 / 2592) < 0.025,
  `ONE undo restored ARCH D (${back}) — the dialog is a single history entry`,
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("Page Setup — the dialog, and the size it must refuse"));
