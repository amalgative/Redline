/**
 * PROBE — **F15: §1208 and §1235's two Sets options, as CONTROLS.**
 *
 * Both are engine rules with thorough unit tests. What a test cannot see is the
 * half the spec spends its words on: **when each control is available.**
 *
 *   §1208 — *"Only applicable when the Sheet Number tag is in use."*
 *   §1235 — *"If the Set is being sorted by a single field, this option is
 *            grayed out."*
 *
 * ⚠⚠ A switch that silently does nothing is the failure mode here, and it is
 * invisible to a unit test: the engine would behave perfectly while the user
 * flipped a control that could never apply. This drives the availability rules
 * through the real panel, and §1235's BOTH ways — a two-field sort offers the
 * choice, a single-field sort takes it away.
 *
 *   node tools/canvas-drive/probe-sets-f15.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

/* ── open the Sets panel and make a Set from the open document ────────────── */

await page.getByRole("button", { name: "Panels" }).getByRole("button", { name: "Sets" }).click().catch(async () => {
  // The activity bar's buttons carry the panel name as their aria-label.
  await page.locator('[aria-label="Panels"] [aria-label="Sets"]').first().click();
});
await page.waitForTimeout(800);
// ⚠ Identified by the panel's own control, not a guessed container class. The
// first draft asserted `.pnl-sets` — which does not exist — and reported the
// panel as closed while its form was plainly on screen.
d.check((await page.locator("button", { hasText: /^Sets ▾$/ }).count()) > 0, "the Sets panel opened");

await page.locator("button", { hasText: /^Add$/ }).first().click();
await page.waitForTimeout(1200);
await page.locator("button.pnl-disclosure").first().click().catch(() => {});
await page.waitForTimeout(300);

const sortBy = page.locator('[aria-label="Sort By"]').first();
d.check((await sortBy.count()) > 0, "a Set exists, so the sorting form is on screen");

/* ── §1208: the switch is unavailable until its tag is in use ─────────────── */

/**
 * ⚠ `Toggle` renders a `<button role="switch">` with its label in a child span
 * and `disabled` on the button itself — not an `<input type=checkbox>`, and not
 * an `aria-label` unless one is passed. Locating it by the label text is what
 * matches the DOM the app actually builds.
 */
const tagToggle = page
  .locator('button[role="switch"]')
  .filter({ hasText: /Sort tagged sheets by sheet number/i })
  .first();
d.check((await tagToggle.count()) > 0, "§1208's switch is in the panel");

/**
 * ⚠ Read the DISABLED state off whatever control the Toggle renders — the
 * assertion is about availability, not about markup. A Set opened from a plain
 * document has no Sheet Number tag in use, so the switch must be unavailable.
 */
const tagDisabled = await tagToggle.isDisabled().catch(() => null);
d.check(
  tagDisabled === true,
  `§1208 is UNAVAILABLE while the Sheet Number tag is not in use — its own precondition (${tagDisabled})`,
);

/* ── §1235: available under a two-field sort, grayed out under one ────────── */

const stackBy = page.locator('[aria-label="Stack revisions by"]').first();
d.check((await stackBy.count()) > 0, "§1235's control is in the panel");

const disabledNow = async () =>
  page.evaluate(() => {
    const el = document.querySelector('[aria-label="Stack revisions by"]');
    if (!el) return null;
    return el.disabled === true || el.getAttribute("aria-disabled") === "true";
  });

// The default sort is File Name, Page Label — two fields, so the choice exists.
d.check((await disabledNow()) === false, "under a TWO-field sort the choice is offered");
/**
 * ⚠ The app's `Select` is a custom combobox (`<button role="combobox">` plus a
 * `.uisel-popup` of `.uisel-option`s), NOT a native `<select>`. Playwright's
 * `selectOption` throws on it and `querySelectorAll("option")` finds nothing —
 * the first draft of this probe did both and read as the control being empty.
 */
async function openChoices(label) {
  await page.locator(`[aria-label="${label}"]`).first().click();
  await page.waitForTimeout(300);
  const items = await page.locator(".uisel-popup .uisel-option").allInnerTexts();
  return items.map((t) => t.trim());
}
async function pick(label, text) {
  await page.locator(`[aria-label="${label}"]`).first().click();
  await page.waitForTimeout(300);
  await page.locator(".uisel-popup .uisel-option", { hasText: new RegExp(`^${text}$`) }).first().click();
  await page.waitForTimeout(700);
}

const fields = await openChoices("Stack revisions by");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
d.check(
  fields.includes("File Name") && fields.includes("Page Label"),
  `and the fields are the Sort By selection's own — ${JSON.stringify(fields)}`,
);

/**
 * ⚠⚠⚠ **AND CHOOSING ONE HAS TO DO SOMETHING — measured 2026-09-03, it was not
 * checked at all.** Everything above asks whether the control EXISTS, is
 * available under the right precondition, and offers the right fields. **Wiring
 * its `onChange` to write `sortOrder` instead of `revisions.stackBy` — the wrong
 * setting entirely — passed the whole probe.** A control that is present,
 * correctly greyed and correctly populated can still be connected to the wrong
 * thing, and none of those three can see it.
 *
 * ⚠ Asserted by READING THE CONTROL BACK, which is the cheapest oracle that
 * closes it: the Select renders `set.options.revisions.stackBy`, so if the write
 * lands anywhere else the displayed value does not move.
 */
/* ⚠ FIRST LINE only — the Select renders its chevron into `innerText`, so the
   raw value is "File Name\n▾" and never equals a clean option label. The first
   version of this check compared the two and reported a working control as
   broken twice over. */
const shown = async () =>
  ((await page.locator('[aria-label="Stack revisions by"]').first().innerText()).split("\n")[0] ?? "").trim();
const before = await shown();
const other = fields.find((f) => f !== before) ?? fields[0];
d.check(
  !!other && other !== before,
  `there is a second field to switch to — the control for the check below (${JSON.stringify(fields)}, showing ${JSON.stringify(before)})`,
);
if (other && other !== before) {
  await pick("Stack revisions by", other);
  d.check(
    (await shown()) === other,
    `⚠⚠ choosing a field CHANGES the setting the control reads — ${JSON.stringify(before)} → ${JSON.stringify(await shown())} (asked for ${JSON.stringify(other)})`,
  );
}

// Now sort by a single field. §1235 says the option is grayed out.
await pick("Sort By", "Page Label Only");
d.check(
  (await disabledNow()) === true,
  "⚠⚠ under a SINGLE-field sort it is grayed out, exactly as §1235 says",
);

process.exit(await d.report("F15 — §1208 and §1235 as controls"));
