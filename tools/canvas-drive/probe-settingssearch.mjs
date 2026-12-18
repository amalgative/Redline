/**
 * PROBE — Settings: the search box, and Defaults' row of tabs.
 *
 * Owner, 2026-10-03: a search box in Settings; the Defaults tabs were hard to reach because of sideways scrolling; and a way to adjust zoom speed. — the last of which is
 * a setting that exists (General ▸ General) and could not be found, so it is this probe's
 * first query.
 *
 * What only a browser can show: that the rows left on screen are the matching ones (the
 * decision is unit-tested; whether the DOM obeys it is not), that a control found by search
 * still WORKS from the results, that leaving the search restores the panel exactly, and that
 * all nine Defaults tabs are inside the dialog with nothing to scroll sideways.
 *
 *   node tools/canvas-drive/probe-settingssearch.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(600);

await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: /^Settings/ }).first().click();
await page.waitForTimeout(800);

const box = page.locator('input.settings-search[aria-label="Search settings"]').first();
d.check((await box.count()) === 1 && (await box.isVisible()), "Settings has a search box");
d.check(await box.evaluate((el) => document.activeElement === el), "…and it has the keyboard when Settings opens");

/** What is on screen in the Settings body: tab headings, row labels, and the no-match line. */
const seen = () =>
  page.evaluate(() => {
    const body = document.querySelector(".modal-wide .modal-body");
    const vis = (el) => el.getClientRects().length > 0;
    const text = (el) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
    return {
      headings: [...body.querySelectorAll("[data-settings-sub]")].filter(vis).map(text),
      rows: [...body.querySelectorAll(".frow")].filter(vis).map((r) => text(r.querySelector("span") ?? r)),
      hints: [...body.querySelectorAll("p.hint")].filter(vis).length,
      none: body.querySelector("[data-settings-nohits]") ? text(body.querySelector("[data-settings-nohits]")) : null,
      hidden: body.querySelectorAll("[data-search-hide]").length,
      tabs: [...body.querySelectorAll(".subtab")].filter(vis).length,
    };
  });

const before = await seen();
d.check(before.headings.length === 0 && before.hidden === 0 && before.rows.length > 3, `the control: with no query the panel is as it was (${before.rows.length} rows, nothing hidden)`);

/* ── "zoom speed" — the setting that could not be found ───────────────────── */
await box.fill("zoom speed");
await page.waitForTimeout(700);
const zoom = await seen();
d.check(zoom.headings.includes("General ▸ General"), `the matches are under the tab they live on (${JSON.stringify(zoom.headings)})`);
d.check(zoom.rows.some((r) => /^Mouse-wheel zoom speed/.test(r)), `⛔ "zoom speed" finds Mouse-wheel zoom speed (${JSON.stringify(zoom.rows)})`);
d.check(!zoom.rows.some((r) => /^Return to Select after drawing/.test(r)), "…and NOT the rest of the General tab");
d.check(zoom.rows.length >= 1 && zoom.rows.length <= 6, `…a handful of rows, not a page of them (${zoom.rows.length})`);
d.check(zoom.tabs === 0, "the row of tabs steps aside while searching");

// The control in the results is the REAL one: change it there and the setting changes.
const speed = () => page.evaluate(() => window.__amed.settings.getState().settings.behavior.wheelZoomSpeed);
const was = await speed();
const slider = page.locator(".modal-wide .modal-body .frow", { hasText: "Mouse-wheel zoom speed" }).locator('input[type="range"]');
await slider.focus();
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(400);
const now = await speed();
d.check(now > was, `⚠⚠ the slider found by search still works from the results (${was}× → ${now}×)`);
await page.keyboard.press("ArrowLeft");
await page.waitForTimeout(300);
d.check((await speed()) === was, "…and was put back");
d.check(/zoom speed/i.test((await seen()).rows.join("|")), "changing it did not lose the results");

/* ── a word that is only in a HINT ─────────────────────────────────────────── */
await box.fill("comment badge");
await page.waitForTimeout(700);
const hintOnly = await seen();
d.check(hintOnly.rows.some((r) => /^Always show reply indicators/.test(r)), `a word found only in the explanation still finds the control (${JSON.stringify(hintOnly.rows)})`);

/* ── a heading stands only over what stayed under it ──────────────────────── */
// Seen in this probe's first screenshots: "workspace snapshot" matches Profiles' intro
// and must leave its headings (SAVED PROFILES, SAVE CURRENT SETTINGS) hidden below it.
await box.fill("workspace snapshot");
await page.waitForTimeout(700);
const prof = await seen();
const h4s = await page.evaluate(() =>
  [...document.querySelectorAll(".modal-wide .modal-body h4")].filter((el) => el.getClientRects().length > 0).map((el) => (el.textContent ?? "").trim()),
);
d.check(prof.headings.includes("General ▸ Profiles") && prof.hints >= 1, `a match in a tab's introduction shows that introduction (${JSON.stringify(prof.headings)}, ${prof.hints} hint)`);
d.check(prof.hints >= 1 && !h4s.includes("Saved profiles") && !h4s.includes("Save current settings"), `…without the headings of the blocks below it, which hold no match (${JSON.stringify(h4s)})`);

/* ── a TAB's name keeps the whole tab ──────────────────────────────────────── */
await box.fill("units");
await page.waitForTimeout(700);
const units = await seen();
d.check(units.headings.includes("Defaults ▸ Units"), `"units" brings the Units tab (${JSON.stringify(units.headings)})`);
d.check(units.rows.some((r) => /^Measurement system/.test(r)) && units.rows.some((r) => /^Imperial format/.test(r)), "…whole — its rows do not each have to say 'units'");

/* ── nothing matches ───────────────────────────────────────────────────────── */
await box.fill("qqzzxx");
await page.waitForTimeout(700);
const none = await seen();
d.check(none.none === "No setting matches “qqzzxx”." && none.headings.length === 0 && none.rows.length === 0, `no match is said in words, over an empty page (${JSON.stringify(none.none)})`);

/* ── leaving the search restores the panel ─────────────────────────────────── */
await box.fill("zoom speed");
await page.waitForTimeout(600);
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
d.check((await box.inputValue()) === "" && (await box.isVisible()), "Escape clears the search and leaves Settings open");
const after = await seen();
d.check(after.hidden === 0 && after.headings.length === 0 && JSON.stringify(after.rows) === JSON.stringify(before.rows), `⚠⚠ the panel is exactly as it was — nothing left hidden (${after.hidden} hidden, ${after.rows.length} rows)`);

await box.fill("grid spacing");
await page.waitForTimeout(700);
const grid = page.locator('[data-settings-sub="Defaults ▸ Grid & Snap"]');
d.check((await grid.count()) === 1 && (await grid.isVisible()), "“grid spacing” is found under Defaults ▸ Grid & Snap");
await grid.click();
await page.waitForTimeout(700);
const went = await page.evaluate(() => ({
  group: document.querySelector(".modal-wide .tabbar-v .tab.active")?.textContent,
  sub: document.querySelector(".modal-wide .subtab.active")?.textContent,
  hidden: document.querySelectorAll(".modal-wide [data-search-hide]").length,
}));
d.check(went.group === "Defaults" && went.sub === "Grid & Snap" && went.hidden === 0 && (await box.inputValue()) === "", `clicking the heading OPENS that tab, search cleared (${JSON.stringify(went)})`);

/* ── Defaults: nine tabs, all in view ──────────────────────────────────────── */
const strip = await page.evaluate(() => {
  const body = document.querySelector(".modal-wide .modal-body");
  const b = body.getBoundingClientRect();
  const tabs = [...body.querySelectorAll(".subtab")].map((t) => {
    const r = t.getBoundingClientRect();
    return { name: t.textContent, inside: r.left >= b.left - 0.5 && r.right <= b.right + 0.5, top: Math.round(r.top) };
  });
  return { tabs, sideways: body.scrollWidth - body.clientWidth, lines: new Set(tabs.map((t) => t.top)).size };
});
d.check(strip.tabs.length === 9, `Defaults has its nine tabs (${strip.tabs.length})`);
d.check(strip.tabs.every((t) => t.inside), `⛔ every one of them is inside the dialog — none runs off the side (${JSON.stringify(strip.tabs.filter((t) => !t.inside).map((t) => t.name))} outside)`);
d.check(strip.sideways <= 0, `…and the page has nothing to scroll sideways (${strip.sideways} px)`);
d.check(strip.lines >= 2, `the row wrapped onto ${strip.lines} lines to fit`);

process.exit(await d.report("Settings — search, and Defaults' tabs all in view"));
