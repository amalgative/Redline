/**
 * PROBE — §289 **Reduce File Size** and §291 **Repair PDF**, driven through
 * Document ▸ … in the live app.
 *
 * ⚠⚠⚠ **WHY THIS EXISTS: both features shipped with NO PROBE AT ALL, and their
 * only instrument — their own unit tests — missed three defects in one day.**
 * On 2026-09-02 Repair PDF was found resizing a real sheet to US Letter and
 * reporting it as a fix, and every one of Reduce File Size's six removals turned
 * out to remove the KEY and leave the BYTES. All three were invisible to `tsc`,
 * to the unit suite and to the bundle audit. **The owner asked for this probe on the
 * strength of that.** Rule 81's instrument, applied to a feature that never got
 * one.
 *
 * ## What a probe can see here that a unit test cannot
 *
 * `optimize.ts` is bytes-in-bytes-out and is unit-tested hard. What no unit test
 * reaches is the DIALOG'S OWN CLAIMS: that a candidate the file does not have is
 * offered as un-tickable rather than silently ineffective, that a rewrite which
 * made the file BIGGER says so, and that Repair reports what it found. Each of
 * those is a sentence on screen that the engine cannot be asked about.
 *
 * ## ⚠⚠ THE FIXTURE IS THE REASON THIS IS WORTH RUNNING
 *
 * `sample.pdf` measured 2026-09-02: **6 candidates ABSENT and exactly one
 * present** (the structural rewrite), and the rewrite **GROWS** the file — 6 KB
 * to 6 KB once rounded, so **the on-screen numbers look identical and only the
 * warning tells the truth.** That gives:
 *
 * - a CONTROL for the disabled rows — one row must be tickable, so "everything
 *   is disabled" and "nothing is" both fail;
 * - the `grew` path, which is the one the module's header calls *"the worst
 *   outcome available"* to get wrong, exercised for free.
 *
 * ⚠ The grew/shrank assertion is written against what the dialog PRINTS, not
 * against a remembered outcome: whichever way the numbers go, exactly one of the
 * two sentences must be there and it must be the one the numbers imply. A probe
 * that hard-codes "it grows" starts lying the day the fixture is regenerated.
 *
 *   node tools/canvas-drive/probe-optimize.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

const modalText = () =>
  page.evaluate(() => document.querySelector(".modal")?.innerText ?? "");
const modalOpen = () => page.evaluate(() => !!document.querySelector(".modal"));

/** Document ▸ <label>. ⚠ By its own TEXT — a row renders its shortcut into the accessible name. */
async function documentMenu(label) {
  await page.getByRole("button", { name: "Document", exact: true }).click();
  await page.waitForTimeout(300);
  // ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. `^` anchors it the way
  // the old `startsWith` did; the menu row's shortcut text follows the label, so
  // an unanchored match would be looser than intended.
  const item = page
    .locator("button", { hasText: new RegExp("^" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })
    .first();
  const clicked = await item.isVisible().catch(() => false);
  if (clicked) await item.click();
  await page.waitForTimeout(900);
  return clicked;
}

/** Click a footer button of the open modal by its exact label. */
async function footer(name) {
  const b = page.locator(".modal-foot button", { hasText: new RegExp(`^${name}$`) }).first();
  if (!(await b.count())) return false;
  await b.click();
  return true;
}

/* ── §289 Reduce File Size ─────────────────────────────────────────────────── */

d.check(await documentMenu("Reduce File Size…"), "Document ▸ Reduce File Size… exists and was clicked");
d.check(await modalOpen(), "the dialog opened");

/**
 * ⚠ The analysis is asynchronous — the dialog paints "Analysing…" first. Waiting
 * on the ROWS rather than on a timeout is what stops this from being a race that
 * fails once a month on a slow machine.
 */
await page.locator(".opt-row").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});

const rows = await page.locator(".opt-row").count();
d.check(rows > 0, `the file was analysed and offered ${rows} candidate row(s)`);

const absent = await page.locator(".opt-row.opt-absent").count();
const enabled = await page.locator(".opt-row input[type=checkbox]:not([disabled])").count();
const disabled = await page.locator(".opt-row input[type=checkbox][disabled]").count();

/**
 * ⚠⚠ **THE CONTROL, AND IT IS BOTH HALVES.** A dialog that disabled every row
 * would pass "absent rows are un-tickable"; one that disabled none would pass
 * "something is tickable". `sample.pdf` has exactly one present candidate, so
 * both numbers are pinned.
 */
d.check(enabled >= 1, `at least one candidate is tickable — the control (${enabled})`);
d.check(disabled >= 1, `and at least one is NOT — the absent ones (${disabled})`);
d.check(
  disabled === absent,
  `every row marked "not in this file" is also un-tickable (${absent} marked, ${disabled} disabled)`,
);
d.check(
  /not in this file/i.test(await modalText()),
  "…and the reason is on screen rather than implied by a greyed box",
);

/* ⚠ THE CONTROL for the result: there must be nothing to read BEFORE the run. */
d.check(
  (await page.locator(".compare-result").count()) === 0,
  "THE CONTROL — no result is shown before Reduce is pressed",
);
d.check(
  (await page.locator(".modal-foot button", { hasText: /^Save As…$/ }).count()) === 0,
  "…and Save As… is not offered before there is anything to save",
);

d.check(await footer("Reduce"), "the Reduce button exists and was pressed");
await page.locator(".compare-result").first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});

const resultText = await page.evaluate(
  () => document.querySelector(".compare-result")?.innerText ?? "",
);
d.check(!!resultText, `a result was reported: ${JSON.stringify(resultText.slice(0, 120))}`);

/**
 * ⚠⚠ **THE SIZES, AND THE SENTENCE MUST AGREE WITH THEM.** `formatSize` rounds,
 * so on this fixture both sides read "6 KB" and the numbers alone say nothing —
 * exactly the case where a silent grow would be invisible. The warning is the
 * only thing carrying the fact, which is why it is asserted against the parsed
 * numbers rather than assumed.
 */
const sizes = [...resultText.matchAll(/([\d.]+)\s*(B|KB|MB)/g)].map(
  ([, n, u]) => Number(n) * (u === "MB" ? 1024 * 1024 : u === "KB" ? 1024 : 1),
);
d.check(sizes.length >= 2, `the dialog printed a before and an after (${sizes.join(" → ")})`);

const grewWarning = await page.evaluate(
  () => !!document.querySelector(".compare-result .warn, .modal-body .hint.warn"),
);
const smaller = /% smaller/.test(resultText);
d.check(
  grewWarning !== smaller,
  `exactly one of "made the file larger" and "% smaller" is shown (warn=${grewWarning}, smaller=${smaller})`,
);
if (sizes.length >= 2 && sizes[0] !== sizes[1]) {
  d.check(
    grewWarning === sizes[1] > sizes[0],
    `and it is the one the numbers imply (${sizes[0]} → ${sizes[1]}, warn=${grewWarning})`,
  );
}
if (grewWarning) {
  d.check(
    /larger/i.test(resultText) || /larger/i.test(await modalText()),
    "⚠⚠ a rewrite that GREW the file says so in words — the module calls the silent version the worst outcome available",
  );
  d.check(
    (await page.locator(".modal-foot button", { hasText: /^Save As…$/ }).count()) > 0,
    "…and Save As… is still offered, because the user may have wanted the removals",
  );
}

d.check(await footer("Close"), "the dialog closed");
await page.waitForTimeout(500);
d.check(!(await modalOpen()), "…and it is off screen");

/* ── §291 Repair PDF ───────────────────────────────────────────────────────── */

d.check(await documentMenu("Repair PDF…"), "Document ▸ Repair PDF… exists and was clicked");
d.check(await modalOpen(), "the Repair dialog opened");
const repairBefore = await modalText();
d.check(/Repair PDF/.test(repairBefore), "…and it is the Repair dialog, by its own title");
d.check(
  !/opt-row/.test(repairBefore) && (await page.locator(".opt-row").count()) === 0,
  "Repair offers no removal checkboxes — it rebuilds, it does not strip",
);

d.check(await footer("Repair"), "the Repair button exists and was pressed");
await page.locator(".compare-result").first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
const notes = await page.evaluate(() =>
  [...document.querySelectorAll(".compare-result .hint")].map((n) => n.innerText),
);
d.check(notes.length > 0, `Repair reported what it found (${notes.length} line(s))`);
d.check(
  notes.some((n) => /page/i.test(n)),
  `…including how many pages were read: ${JSON.stringify(notes.find((n) => /page/i.test(n)) ?? "")}`,
);
d.check(
  notes.some((n) => /cross-reference/i.test(n)),
  "…and that the cross-reference table was rebuilt, which IS the repair",
);
/**
 * ⚠⚠ **THE HALF THAT MUST NOT BE PROMISED.** `sample.pdf` is not damaged, so
 * Repair must not claim to have fixed anything — a MediaBox note here would be
 * the 2026-09-02 defect, which "repaired" an inherited page size to US Letter.
 */
d.check(
  !notes.some((n) => /MediaBox/i.test(n)),
  `nothing was missing, so nothing was "fixed": ${JSON.stringify(notes)}`,
);

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
d.check(!(await d.error()), `no error banner (${await d.error()})`);

process.exit(await d.report("§289 Reduce File Size and §291 Repair PDF, through the dialog"));
