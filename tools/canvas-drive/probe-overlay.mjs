/**
 * PROBE — **Document ▸ Overlay Pages…, §277, and that it superimposes IN COLOUR.**
 *
 * ## ⚠⚠⚠ THE ROW SAID *Ships* AND NOTHING HAD EVER DRIVEN THE DIALOG
 *
 * `COMMAND_REGISTER.html` marks *Overlay pages — two sheets superimposed in
 * colour* as **Ships**, on menu items, two conductor actions and an engine with
 * unit tests. Measured 2026-09-05: **no probe opened the dialog.** The engine
 * tests assert `/OCProperties` and `/OC` — deliberately, per their own header,
 * because a file that draws both sheets and registers no groups *"looks
 * completely correct on screen"*.
 *
 * ⚠⚠ **That leaves the exact converse unguarded, and it is what actually
 * happened**: the first tint implementation had flawless optional-content
 * structure and painted **every pixel of the sheet** one colour. Structure
 * cannot see it; this can.
 *
 * ## ⚠ WHY THE COLOUR IS THE CHECK
 *
 * Two monochrome plots stacked in their own ink are indistinguishable, which is
 * the whole reason an overlay is tinted. So the assertion is not *"a third tab
 * appeared"* — it is that the result carries ink in a colour **neither source
 * had**.
 *
 *   node tools/canvas-drive/probe-overlay.mjs   (see README.md for setup)
 */
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";
const d = await open();
const page = d.page;

const FIXTURES =
  process.env.AMED_FIXTURES ||
  fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/probe-overlay\.mjs$/, "fixtures");

/*
 * ⚠ `.dv-default-tab`, the selector `probe-startscreen` already proved, not
 * `.dv-tab`. The latter counts dockview's PANEL tabs too — measured, it reported
 * 3 for a single open document and the names came back
 * `["", "sample.pdf", … , ""]`. Counting the wrong thing here would have read as
 * the app opening documents nobody asked for.
 */
const tabs = () => page.evaluate(() => document.querySelectorAll(".dv-default-tab").length);

/* ── a second document, through the same route a person uses ─────────────── */
d.check((await tabs()) === 1, `the harness opened one document (${await tabs()})`);
{
  const chooser = page.waitForEvent("filechooser", { timeout: 60_000 });
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.locator("button").filter({ hasText: /^Open…/ }).first().click();
  await (await chooser).setFiles(`${FIXTURES}/multipage.pdf`);
  await page.waitForTimeout(4000);
}
d.check((await tabs()) === 2, `…and a SECOND document is open — the overlay needs a pair (${await tabs()})`);

/* ── the dialog ──────────────────────────────────────────────────────────── */
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.waitForTimeout(400);
const item = page.locator("button").filter({ hasText: /^Overlay Pages/ }).first();
d.check(await item.isVisible(), "Document ▸ Overlay Pages… is on the menu");
await item.click();
await page.waitForTimeout(900);

const bottom = page.locator('[aria-label="Bottom layer"]').first();
const top = page.locator('[aria-label="Top layer"]').first();
d.check(await bottom.isVisible(), "the dialog offers a Bottom layer");
d.check(await top.isVisible(), "…and a Top layer");

/*
 * ⚠ The pickers default to two different documents already; setting them
 * explicitly would test the harness's idea of the option values rather than the
 * dialog's. What matters is that Overlay is ENABLED with a valid pair.
 */
const run = page.locator(".modal-foot button", { hasText: /^Overlay$/ }).first();
d.check((await run.count()) > 0, "…and an Overlay button to run it");
d.check(!(await run.isDisabled()), "…enabled, because two different documents are open");
await run.click();
await page.waitForTimeout(9000);

/* ── the effect ──────────────────────────────────────────────────────────── */
d.check((await tabs()) === 3, `⚠⚠ the overlay OPENED AS A NEW DOCUMENT (${await tabs()} tabs)`);
const names = await page.locator(".dv-default-tab").allTextContents();
d.check(
  names.some((n) => /overlay/i.test(n)),
  `…named for what it is, not for either source (${names.join(" · ")})`,
);

/*
 * ⚠⚠ THE COLOUR, which is the row's own words. Read off the markup stack's
 * raster layer: ink in a hue neither drawing carried is the tint, and nothing
 * else in this app would have put it there.
 */
const hue = await d.onLayers(({ raster }) => {
  let blue = 0;
  let ink = 0;
  for (let i = 0; i < raster.length; i += 4) {
    const [r, g, b, a] = [raster[i], raster[i + 1], raster[i + 2], raster[i + 3]];
    if (a < 16 || (r > 240 && g > 240 && b > 240)) continue;
    ink++;
    if (b - r > 30) blue++;
  }
  return { ink, blue };
});
d.check(hue.ink > 0, `the overlaid sheet carries ink at all (${hue.ink} px) — the control for the next check`);
d.check(
  hue.blue > 200,
  `⚠⚠ …and a layer is TINTED — ink in a colour neither source had (${hue.blue} blue of ${hue.ink})`,
);

d.check(!(await d.error()), `no error banner (${await d.error()})`);
process.exit(await d.report("Overlay Pages — two sheets, superimposed in colour"));
