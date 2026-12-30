/**
 * PROBE — Markups List: saved views.
 *
 * Owner, 2026-10-03: more than a fixed number of saved views — asked which views,
 * he chose saved arrangements of the Markups List (columns, sort, filter, grouping) to switch
 * between.
 *
 * What only a browser can show: that a saved view really carries the arrangement on screen
 * (a hidden column stays hidden, the grouping comes back, the search is put back in its box),
 * that the menu marks the view the list IS and the one it has drifted from, that views can be
 * added and removed, and that after a RESTART the list is as it was left — in the view last
 * chosen, and with a change that was never saved as a view still in place. The list's
 * arrangement was session-only until now, so that last one is the part a person feels.
 *
 *   node tools/canvas-drive/probe-markupviews.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForFunction(() => !!window.__amed?.documents?.getState()?.activeDocId, null, { timeout: 10000 });

await page.evaluate(() => {
  const a = window.__amed;
  const id = a.documents.getState().activeDocId;
  const base = { layerId: null, author: "probe", createdAt: 0, type: "rectangle", width: 60, height: 40, strokeWidth: 2, strokeOpacity: 1, fillOpacity: 1, lineStyle: "solid", strokeColor: "#ff0000", fillColor: null };
  a.scene.getState().addMarkup(id, { ...base, id: "r1", page: 0, x: 100, y: 600, subject: "Door one", custom: { label: "Door" } });
  a.scene.getState().addMarkup(id, { ...base, id: "r2", page: 0, x: 200, y: 600, subject: "Window", custom: { label: "Window" } });
  a.scene.getState().addMarkup(id, { ...base, id: "r3", page: 1, x: 300, y: 300, subject: "Door two", custom: { label: "Door" } });
});
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr.mk-row").length === 3, null, { timeout: 5000 });

/** The list as drawn: its headers, its group headings, its row subjects, and the search box. */
const list = () =>
  page.evaluate(() => {
    const t = document.querySelector(".mk-table");
    const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
    const headers = [...t.querySelectorAll("thead th")].map(text).filter(Boolean);
    const subj = [...t.querySelectorAll("thead th")].map(text).indexOf("Subject");
    return {
      headers,
      groups: [...t.querySelectorAll("tbody tr.mk-group .mk-group-name")].map(text),
      subjects: [...t.querySelectorAll("tbody tr.mk-row")].map((tr) => text(tr.children[subj])),
      search: document.querySelector(".mk-search-input")?.value ?? null,
    };
  });
const viewsBtn = page.getByRole("button", { name: "Saved views", exact: true });
/** Open the Views menu and read it: each view's name and mark, and what the footer offers. */
async function openViews() {
  if ((await page.locator(".mk-views-menu").count()) === 0) await viewsBtn.click();
  await page.locator(".mk-views-menu").waitFor({ state: "visible", timeout: 5000 });
  return page.evaluate(() => {
    const m = document.querySelector(".mk-views-menu");
    const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
    return {
      views: [...m.querySelectorAll('.mk-views-item:not([data-testid^="mk-builtin-view-"])')].map((it) => ({ name: text(it.querySelector(".mk-views-apply")).replace(/^[✓•]\s*/, ""), state: it.getAttribute("data-view-state") })),
      builtins: m.querySelectorAll('[data-testid^="mk-builtin-view-"]').length,
      none: text(m.querySelector(".mk-views-none")),
      footer: [...m.querySelectorAll(".mk-cols-addbtn")].map(text),
    };
  });
}
const closeViews = async () => {
  await page.keyboard.press("Escape");
  await page.locator(".mk-views-menu").waitFor({ state: "hidden", timeout: 5000 });
};
async function saveAs(name) {
  await openViews();
  await page.locator(".mk-views-menu .mk-cols-addbtn", { hasText: "Save view as…" }).click();
  const inp = page.locator('.mk-views-menu input[aria-label="New view name"]');
  await inp.waitFor({ state: "visible", timeout: 5000 });
  await inp.fill(name);
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    (n) => window.__amed.settings.getState().settings.markupListViews.some((v) => v.name === n),
    name,
    { timeout: 5000 },
  );
}
const applyView = async (name) => {
  await openViews();
  await page.locator('.mk-views-menu .mk-views-item:not([data-testid^="mk-builtin-view-"]) .mk-views-apply', { hasText: name }).click();
  await page.waitForFunction(
    (n) => {
      const s = window.__amed.settings.getState().settings;
      return s.markupListViews.find((v) => v.id === s.markupListActiveView)?.name === n;
    },
    name,
    { timeout: 5000 },
  );
};
const groupBy = async (label) => {
  await page.getByRole("button", { name: "Group by", exact: true }).click();
  const mi = page.locator('.context-menu [role="menuitem"]', { hasText: new RegExp(`^${label}$`) });
  await mi.waitFor({ state: "visible", timeout: 5000 });
  await mi.click();
  await page.locator(".context-menu").waitFor({ state: "hidden", timeout: 5000 });
};
const toggleColumn = async (label) => {
  await page.getByRole("button", { name: "Choose columns", exact: true }).click();
  const item = page.locator(".mk-cols-menu .mk-cols-item", { hasText: new RegExp(`^${label}$`) }).locator("input");
  await item.waitFor({ state: "visible", timeout: 5000 });
  await item.click();
  await page.waitForFunction(() => document.querySelectorAll(".mk-table thead th").length > 0, null, { timeout: 5000 });
  await page.keyboard.press("Escape");
  await page.locator(".mk-cols-menu").waitFor({ state: "hidden", timeout: 5000 });
};
const stored = () =>
  page.evaluate(() => {
    const s = window.__amed.settings.getState().settings;
    return { names: s.markupListViews.map((v) => v.name), active: s.markupListViews.find((v) => v.id === s.markupListActiveView)?.name ?? null, first: s.markupListViews[0] ?? null };
  });

/* ── nothing saved yet ─────────────────────────────────────────────────────── */

d.check((await viewsBtn.count()) === 1 && (await viewsBtn.isVisible()), "the list's header has a Saved views button");
const empty = await openViews();
d.check(empty.builtins >= 5 && empty.views.length === 0 && empty.none === "No saved views yet." && empty.footer.includes("Save view as…"), `with none saved the menu shows ${empty.builtins} built-ins, says no saved views yet, and offers to save one (${JSON.stringify(empty)})`);
await closeViews();
const start = await list();
d.check(start.headers.includes("Author") && start.groups.length === 0 && start.subjects.length === 3, `the control: Author showing, no grouping, three rows (${JSON.stringify(start.headers)})`);

/* ── arrange the list, and save it ─────────────────────────────────────────── */

await toggleColumn("Author");
await groupBy("Label");
await page.getByRole("button", { name: "Search markups", exact: true }).click();
await page.locator(".mk-search-input").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".mk-search-input").fill("door");
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr.mk-row").length === 2, null, { timeout: 5000 });
const arranged = await list();
d.check(!arranged.headers.includes("Author") && arranged.headers.includes("Label") && JSON.stringify(arranged.groups) === '["Label: Door"]' && arranged.subjects.length === 2, `arranged: Author hidden, grouped by Label, searching "door" — one group, two rows (${JSON.stringify(arranged.groups)}, ${arranged.subjects.length} rows)`);

await saveAs("Doors");
const saved = await stored();
d.check(
  JSON.stringify(saved.names) === '["Doors"]' && saved.active === "Doors" && saved.first.groupBy === "label" && saved.first.colVis.author === false && saved.first.search === "door",
  `⛔ Save this view as… keeps the columns, the grouping and the search under that name (${JSON.stringify({ groupBy: saved.first?.groupBy, colVis: saved.first?.colVis, search: saved.first?.search })})`,
);
const afterSave = await openViews();
d.check(JSON.stringify(afterSave.views) === '[{"name":"Doors","state":"active"}]' && !afterSave.footer.some((f) => f.startsWith("Update")), `the menu lists it, ticked as the view the list IS — and offers no Update (${JSON.stringify(afterSave)})`);
await closeViews();

/* ── drift, then back ──────────────────────────────────────────────────────── */

await groupBy("No grouping");
await toggleColumn("Author");
const drifted = await openViews();
d.check(JSON.stringify(drifted.views) === '[{"name":"Doors","state":"changed"}]' && drifted.footer.includes("Update “Doors”"), `⚠⚠ change the list and the view is marked CHANGED, with Update “Doors” offered (${JSON.stringify(drifted)})`);
await page.locator(".mk-views-menu .mk-views-apply", { hasText: "Doors" }).click();
await page.waitForFunction(
  () => document.querySelector(".mk-search-input")?.value === "door" && document.querySelectorAll(".mk-table tbody tr.mk-row").length === 2,
  null,
  { timeout: 5000 },
);
const back = await list();
d.check(!back.headers.includes("Author") && JSON.stringify(back.groups) === '["Label: Door"]' && back.search === "door" && back.subjects.length === 2, `⛔⛔ clicking the view puts the list BACK: Author hidden, grouped, "door" in the search box (${JSON.stringify({ groups: back.groups, search: back.search })})`);
await closeViews();

/* ── a second view, switching, and Update ──────────────────────────────────── */

await page.locator(".mk-search-clear").click();
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr.mk-row").length === 3, null, { timeout: 5000 });
await groupBy("Page");
await saveAs("By page");
d.check(JSON.stringify((await stored()).names) === '["Doors","By page"]' && (await stored()).active === "By page", `a second view is added — two now (${JSON.stringify((await stored()).names)})`);
const byPage = await list();
d.check(JSON.stringify(byPage.groups) === '["Page: 1","Page: 2"]' && byPage.subjects.length === 3, `"By page": grouped by page, all three rows (${JSON.stringify(byPage.groups)})`);
await applyView("Doors");
const doors = await list();
d.check(JSON.stringify(doors.groups) === '["Label: Door"]' && doors.subjects.length === 2, `switching to "Doors" brings its grouping and its search back (${JSON.stringify(doors.groups)}, ${doors.subjects.length} rows)`);
await closeViews();
await applyView("By page");
await closeViews();
// Update: change "By page" to hide Bookmark, and overwrite it.
await toggleColumn("Bookmark");
await openViews();
await page.locator(".mk-views-menu .mk-cols-addbtn", { hasText: "Update “By page”" }).click();
await page.waitForFunction(
  () => window.__amed.settings.getState().settings.markupListViews.find((v) => v.name === "By page")?.colVis?.bookmark === false,
  null,
  { timeout: 5000 },
);
const updated = await page.evaluate(() => window.__amed.settings.getState().settings.markupListViews.find((v) => v.name === "By page"));
d.check(updated?.colVis.bookmark === false && updated?.groupBy === "page" && (await openViews()).views.find((v) => v.name === "By page")?.state === "active", `Update overwrites the view with the list as it is now, and it is ticked again (${JSON.stringify(updated?.colVis)})`);
await closeViews();

/* ── fewer views ───────────────────────────────────────────────────────────── */

await openViews();
await page.getByRole("button", { name: "Delete view Doors", exact: true }).click();
await page.waitForFunction(
  () => !window.__amed.settings.getState().settings.markupListViews.some((v) => v.name === "Doors"),
  null,
  { timeout: 5000 },
);
const fewer = await stored();
d.check(JSON.stringify(fewer.names) === '["By page"]' && fewer.active === "By page", `⛔ × removes a view — one left, and the active one is untouched (${JSON.stringify(fewer)})`);
await closeViews();

/* ── after a restart, the list opens in the view last chosen ───────────────── */

await page.waitForTimeout(1200); // settings are written to disk 800 ms after they last changed
await page.reload();
await page.waitForFunction(() => !!window.__amed?.settings?.getState()?.settings?.markupListViews?.length, null, { timeout: 15000 });
await d.setMarkupsOpen(true);
await page.locator(".mk-table thead th").first().waitFor({ state: "visible", timeout: 10000 });
const reopened = await page.evaluate(() => {
  const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  return {
    headers: [...document.querySelectorAll(".mk-table thead th")].map(text).filter(Boolean),
    groupBy: window.__amed.layout.getState().markupsGroupBy,
    btn: document.querySelector('.mk-table [aria-label="Saved views"]')?.getAttribute("aria-description") ?? null,
  };
});
d.check(
  reopened.headers.includes("Subject") && !reopened.headers.includes("Bookmark") && reopened.groupBy === "page" && reopened.btn === "View: By page",
  `⚠⚠ after a restart the list opens in "By page" — Bookmark still hidden, still grouped by page (${JSON.stringify(reopened)})`,
);

/* ── …and an arrangement NEVER saved as a view is remembered too ─────────── */

// Owner, 2026-10-06: "always reopen as I left it". Hide one more column, save nothing, restart.
await toggleColumn("Fill");
await page.waitForTimeout(1600); // settings are written to disk 800 ms after they last changed
await page.reload();
await page.waitForFunction(() => !!window.__amed?.settings?.getState()?.settings?.markupListViews?.length, null, { timeout: 15000 });
await d.setMarkupsOpen(true);
await page.locator(".mk-table thead th").first().waitFor({ state: "visible", timeout: 10000 });
const unsaved = await page.evaluate(() => {
  const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  return {
    headers: [...document.querySelectorAll(".mk-table thead th")].map(text).filter(Boolean),
    groupBy: window.__amed.layout.getState().markupsGroupBy,
    btn: document.querySelector('.mk-table [aria-label="Saved views"]')?.getAttribute("aria-description") ?? null,
  };
});
d.check(
  unsaved.headers.includes("Subject") && !unsaved.headers.includes("Fill") && !unsaved.headers.includes("Bookmark") && unsaved.groupBy === "page",
  `⛔⛔ a change that was NEVER saved as a view survives the restart too — Fill is still hidden (${JSON.stringify(unsaved.headers)})`,
);
d.check(unsaved.btn === "View: By page (changed)", `…and the Views button says the list has moved on from "By page" (${JSON.stringify(unsaved.btn)})`);

process.exit(await d.report("Markups List — saved views: save, switch, update, delete — and the list reopens as it was left"));
