/**
 * PROBE — Markups List: the row's right-click menu, the column header's, a menu that scrolls,
 * and the hints on the four header buttons.
 *
 * Owner, 2026-10-06: more right-click options in the Markups List, such as Rename and *"the sort by pop up doesnt scroll currently also the visable
 * columns, views, seach markups and sort by dont have pop up hints when you over oven them"*.
 * Asked which verbs, he took all four groups; a header menu, yes; the app's own tooltips.
 *
 * What only a browser can show: that the hint actually appears over each button; that a menu
 * taller than the window stays inside it, scrolls under the wheel and stays open while it
 * does; that a fly-out opens beside its item when the pointer rests there; that Rename opens
 * the row's own Subject cell for typing; that a label typed after "Edit Label" on three rows
 * lands on all three as ONE undo step; and that the header's menu sorts, groups, hides,
 * renames and deletes the column it was opened on.
 *
 *   node tools/canvas-drive/probe-markupmenus.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForFunction(() => !!window.__amed?.documents?.getState()?.activeDocId, null, { timeout: 10000 });

// Four rectangles: three on page 1, one on page 2. Subjects name them so rows can be found.
await page.evaluate(async () => {
  const a = window.__amed;
  const id = a.documents.getState().activeDocId;
  const base = { layerId: null, author: "probe", createdAt: 0, type: "rectangle", width: 60, height: 40, strokeWidth: 2, strokeOpacity: 1, fillOpacity: 1, lineStyle: "solid", strokeColor: "#ff0000", fillColor: null };
  const layer = a.scene.getState().scenes[id].layers[0].id;
  a.scene.getState().addMarkup(id, { ...base, layerId: layer, id: "r1", page: 0, x: 100, y: 600, subject: "One" });
  a.scene.getState().addMarkup(id, { ...base, layerId: layer, id: "r2", page: 0, x: 200, y: 600, subject: "Two" });
  a.scene.getState().addMarkup(id, { ...base, layerId: layer, id: "r3", page: 0, x: 300, y: 600, subject: "Three" });
  a.scene.getState().addMarkup(id, { ...base, layerId: layer, id: "r4", page: 1, x: 100, y: 300, subject: "Four" });
  await a.conductor.dispatch("layer.create", { name: "Electrical" });
});
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr.mk-row").length === 4, null, { timeout: 5000 });

/** The document as the app holds it: every markup, in drawing order, and the selection. */
const doc = () =>
  page.evaluate(() => {
    const a = window.__amed;
    const id = a.documents.getState().activeDocId;
    const sc = a.scene.getState().scenes[id];
    const layerName = Object.fromEntries(sc.layers.map((l) => [l.id, l.name]));
    return {
      markups: sc.markups.map((m) => ({ id: m.id, subject: m.subject, label: m.custom?.label ?? "", status: m.status ?? "", layer: layerName[m.layerId] ?? null, group: m.groupId ?? null })),
      selection: [...sc.selection].sort(),
    };
  });
const by = async (id) => (await doc()).markups.find((m) => m.id === id);
/** The list as drawn: header texts, and each body row — a group heading or a markup's subject. */
const list = () =>
  page.evaluate(() => {
    const t = document.querySelector(".mk-table");
    const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").replace(/[▲▼]/g, "").trim();
    const headers = [...t.querySelectorAll("thead th")].map(text);
    return {
      headers,
      sorted: [...t.querySelectorAll("thead th[aria-sort]")].map((th) => `${text(th)}:${th.getAttribute("aria-sort")}`),
      rows: [...t.querySelectorAll("tbody tr")].map((tr) => (tr.classList.contains("mk-group") ? `[${text(tr.querySelector(".mk-group-name"))}]` : text(tr.children[headers.indexOf("Subject")]))),
    };
  });
const rowOf = (subject) => page.locator(".mk-table tbody tr.mk-row", { has: page.locator("td.mk-subject", { hasText: new RegExp(`^${subject}$`) }) });
const header = (name) => page.locator(".mk-table thead th", { hasText: new RegExp(`^${name}`) });

const MAIN = ".context-menu:not(.context-submenu)";
const SUB = ".context-menu.context-submenu";
const ITEM = '[role="menuitem"], [role="menuitemradio"]';
/** A menu as drawn: each item's text, whether it is greyed, whether it is ticked. */
const menu = (sel = MAIN) =>
  page.locator(sel).locator(ITEM).evaluateAll((els) =>
    els.map((e) => ({
      label: (e.querySelector(".ctx-label") ?? e).textContent.replace(/[✓▸]/g, "").trim(),
      off: e.getAttribute("aria-disabled") === "true",
      ticked: e.getAttribute("aria-checked") === "true",
      flies: e.getAttribute("aria-haspopup") === "menu",
    })),
  );
const labels = (items) => items.map((i) => i.label);
const item = (label, sel = MAIN) => page.locator(sel).locator(ITEM).filter({ hasText: new RegExp(`^[✓\\s]*${label.replace(/[()]/g, "\\$&")}\\s*▸?$`) });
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
const openRowMenu = async (subject) => {
  await rowOf(subject).locator("td.mk-num").click({ button: "right" });
  await page.locator(MAIN).waitFor({ state: "visible", timeout: 5000 });
};
/** Rest the pointer on a fly-out's item and wait for the second list. */
const fly = async (label) => {
  await item(label).hover();
  await page.locator(SUB).waitFor({ state: "visible", timeout: 5000 });
};
const pick = async (label, sel = MAIN) => {
  await item(label, sel).click();
  await waitFrames(3);
};
const undo = async () => {
  await page.keyboard.press("Control+z");
  await waitFrames(3);
};

/* ── the hints on the four header buttons ──────────────────────────────────── */

const hints = [];
for (const name of ["Choose columns", "Saved views", "Group by", "Search markups"]) {
  await page.getByRole("button", { name, exact: true }).hover();
  await page.locator('.tooltip[role="tooltip"]').first().waitFor({ state: "visible", timeout: 5000 });
  hints.push(await page.locator('.tooltip[role="tooltip"]').evaluateAll((els) => els.map((e) => e.textContent.trim()).join(" | ")));
  await page.mouse.move(700, 300);
  await page.locator('.tooltip[role="tooltip"]').first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
}
d.check(
  JSON.stringify(hints) === JSON.stringify(["Choose columns", "Saved views", "Group by", "Search markups"]),
  `⛔ resting on each of the four header buttons shows the app's own hint, one at a time (${JSON.stringify(hints)})`,
);

/* ── a menu taller than the window ─────────────────────────────────────────── */

// The Group by menu lists every column — thirty-odd. In a short window it cannot all fit.
const full = page.viewportSize();
await page.setViewportSize({ width: full.width, height: 620 });
await waitFrames(3);
await page.getByRole("button", { name: "Group by", exact: true }).click();
await page.locator(MAIN).waitFor({ state: "visible", timeout: 5000 });
const tall = await page.locator(MAIN).evaluate((m) => {
  const r = m.getBoundingClientRect();
  return { items: m.querySelectorAll('[role="menuitem"]').length, top: Math.round(r.top), bottom: Math.round(r.bottom), win: window.innerHeight, content: m.scrollHeight, box: m.clientHeight };
});
d.check(
  tall.items > 25 && tall.top >= 0 && tall.bottom <= tall.win && tall.content > tall.box + 100,
  `⛔⛔ the Group by menu is INSIDE the window, with more in it than fits (${JSON.stringify(tall)})`,
);
const box = await page.locator(MAIN).boundingBox();
await page.mouse.move(box.x + 40, box.y + 80);
await page.mouse.wheel(0, 5000);
await page.waitForFunction((sel) => (document.querySelector(sel)?.scrollTop ?? 0) > 100, MAIN, { timeout: 5000 });
const scrolled = await page.locator(MAIN).evaluateAll((ms) => ms.map((m) => Math.round(m.scrollTop)));
d.check(scrolled.length === 1 && scrolled[0] > 100, `⛔⛔ it SCROLLS under the wheel and stays open (scrollTop ${JSON.stringify(scrolled)})`);
// The last item was out of reach before; click it and the list is grouped by that column.
const lastName = (await menu()).at(-1).label;
await page.locator(MAIN).locator(ITEM).last().click();
await page.locator(MAIN).waitFor({ state: "hidden", timeout: 5000 });
const groupedBy = await page.evaluate(() => {
  const a = window.__amed;
  return a.layout.getState().markupsGroupBy;
});
d.check(typeof groupedBy === "string" && groupedBy !== "", `…and its LAST item ("${lastName}") can be reached and chosen (grouped by ${groupedBy})`);
await page.evaluate(() => window.__amed.layout.getState().setMarkupsGroupBy(null));
// A scroll of the list BEHIND an open menu still closes it — the menu would be left pointing at nothing.
await page.getByRole("button", { name: "Group by", exact: true }).click();
await page.locator(MAIN).waitFor({ state: "visible", timeout: 5000 });
const openBefore = await page.locator(MAIN).count();
await page.evaluate(() => document.querySelector(".mk-scroll").dispatchEvent(new Event("scroll")));
await page.locator(MAIN).waitFor({ state: "hidden", timeout: 5000 });
d.check(openBefore === 1 && (await page.locator(MAIN).count()) === 0, `⚠ a scroll of the list BEHIND the menu still closes it (${openBefore} → ${await page.locator(MAIN).count()})`);
await page.setViewportSize(full);
await waitFrames(3);

/* ── the row menu ──────────────────────────────────────────────────────────── */

await openRowMenu("Two");
const row = await menu();
d.check(
  JSON.stringify(labels(row)) ===
    JSON.stringify(["Go to markup", "Properties", "Reply…", "Rename", "Edit Label", "Set Status", "Check", "Copy", "Duplicate", "Delete", "Move to Layer", "Group", "Ungroup", "Order", "Select All Like This", "Hide", "Lock", "Mark “For Pickup”", "Mark “Back-Checked”", "Send to Sequence…", "Promote to Record Issue (.json)…", "Open in Draft…", "Copy Deep Link", "Export Open Pickups for Draft (.json)…"]),
  `⛔ a row's menu, in order (${JSON.stringify(labels(row))})`,
);
d.check(
  JSON.stringify(labels(row.filter((i) => i.flies))) === JSON.stringify(["Set Status", "Move to Layer", "Order", "Select All Like This"]) &&
    JSON.stringify(labels(row.filter((i) => i.off))) === JSON.stringify(["Group", "Ungroup"]),
  `four of them open a second list; for one ungrouped row only Group and Ungroup are greyed (${JSON.stringify(labels(row.filter((i) => i.off)))})`,
);

// Rename: the row's own Subject cell opens for typing.
await pick("Rename");
// ⚠ Found by position: the row is "Two" by its Subject text, and that text is now an input.
const renameBox = page.locator(".mk-table tbody tr.mk-row").nth(1).locator("td.mk-subject input");
d.check((await renameBox.count()) === 1 && (await renameBox.inputValue()) === "Two" && (await renameBox.evaluate((el) => el === document.activeElement)), "⛔ Rename opens THAT row's Subject for typing, holding the name it has");
await renameBox.fill("Second");
await page.keyboard.press("Enter");
await page.waitForFunction(
  () => {
    const a = window.__amed;
    return a.scene.getState().scenes[a.documents.getState().activeDocId]?.markups.find((m) => m.id === "r2")?.subject === "Second";
  },
  null,
  { timeout: 5000 },
);
d.check((await by("r2")).subject === "Second" && (await list()).rows[1] === "Second", `…and Enter renames the markup (${(await by("r2")).subject})`);
await undo();
d.check((await by("r2")).subject === "Two", "⚠ Undo gives the old name back");

// Set Status: resting on it opens a second list beside it, inside the window.
await openRowMenu("Two");
await fly("Set Status");
const status = await menu(SUB);
const where = await page.evaluate(
  ([m, s]) => {
    const r = (q) => document.querySelector(q)?.getBoundingClientRect();
    const a = r(m);
    const b = r(s);
    return a && b ? { beside: b.left >= a.right - 8 || b.right <= a.left + 8, inside: b.top >= 0 && b.bottom <= window.innerHeight && b.left >= 0 && b.right <= window.innerWidth } : null;
  },
  [MAIN, SUB],
);
d.check(
  status.length >= 3 && status[0].label === "(none)" && status[0].ticked && status.filter((s) => s.ticked).length === 1 && status.some((s) => s.label === "Rejected"),
  `⛔ resting on Set Status opens the statuses, the current one — none — ticked (${JSON.stringify(labels(status))})`,
);
d.check(where?.beside === true && where?.inside === true, `…BESIDE its item and inside the window (${JSON.stringify(where)})`);
await pick("Rejected", SUB);
d.check((await by("r2")).status === "Rejected" && (await page.locator(".context-menu").count()) === 0, `choosing one sets it and closes both lists (${(await by("r2")).status})`);
await openRowMenu("Two");
await fly("Set Status");
d.check(JSON.stringify(labels((await menu(SUB)).filter((s) => s.ticked))) === '["Rejected"]', "…and the tick has moved to it");
await page.keyboard.press("Escape");
if ((await page.locator(".context-menu").count()) > 0) await page.keyboard.press("Escape");
await page.locator(".context-menu").first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

// Select All Like This ▸ Same Page: the three on page 1.
await openRowMenu("Two");
await fly("Select All Like This");
const like = labels(await menu(SUB));
d.check(JSON.stringify(like) === JSON.stringify(["Same Subject (1)", "Same Label (4)", "Same Type (4)", "Same Page (3)"]), `Select All Like This says how many each would select (${JSON.stringify(like)})`);
await pick("Same Page (3)", SUB);
d.check(JSON.stringify((await doc()).selection) === '["r1","r2","r3"]', `⛔ Same Page selects the three markups on that page (${JSON.stringify((await doc()).selection)})`);

// With three selected, the menu says so — and one label typed is for all three, as ONE step.
await openRowMenu("Three");
const three = await menu();
d.check(
  ["Edit Label (3)", "Set Status (3)", "Copy (3)", "Duplicate (3)", "Delete (3)", "Move to Layer (3)", "Group (3)", "Order (3)"].every((l) => labels(three).includes(l)) &&
    labels(three).includes("Rename") &&
    JSON.stringify((await doc()).selection) === '["r1","r2","r3"]',
  `⚠ right-clicking one of three selected rows keeps all three, and the menu counts them (${JSON.stringify(labels(three))})`,
);
await pick("Edit Label (3)");
const labelBox = rowOf("Three").locator("input.mk-edit-input");
d.check((await labelBox.count()) === 1 && (await labelBox.evaluate((el) => el === document.activeElement)), "Edit Label opens the Label cell of the row that was clicked");
await labelBox.fill("Level 2");
await page.keyboard.press("Enter");
await page.waitForFunction(
  () => {
    const a = window.__amed;
    return a.scene.getState().scenes[a.documents.getState().activeDocId]?.markups.filter((m) => m.custom?.label === "Level 2").length === 3;
  },
  null,
  { timeout: 5000 },
);
const lab = (await doc()).markups.map((m) => m.label);
d.check(JSON.stringify(lab) === '["Level 2","Level 2","Level 2",""]', `⛔⛔ the label typed there is on ALL three selected markups, and not the fourth (${JSON.stringify(lab)})`);
await undo();
d.check(JSON.stringify((await doc()).markups.map((m) => m.label)) === '["","","",""]', "⚠⚠ …as ONE undo step: one Undo clears all three");

// Group and Ungroup.
await openRowMenu("Three");
await pick("Group (3)");
const groups = (await doc()).markups.map((m) => m.group);
d.check(groups[0] !== null && groups[0] === groups[1] && groups[1] === groups[2] && groups[3] === null, `Group binds the three selected markups into one group (${JSON.stringify(groups.map((g) => !!g))})`);
await openRowMenu("Three");
d.check((await menu()).find((i) => i.label === "Ungroup")?.off === false, "…after which Ungroup is no longer greyed");
await pick("Ungroup");
d.check((await doc()).markups.every((m) => m.group === null), "Ungroup frees them again");

// Move to Layer, Order, Duplicate and Properties — one row.
await rowOf("Four").locator("td.mk-num").click();
await waitFrames(2);
await openRowMenu("Four");
await fly("Move to Layer");
const layers = await menu(SUB);
d.check(layers.length === 2 && layers[1].label === "Electrical" && layers[0].ticked && layers[1].ticked === false, `Move to Layer lists the document's layers, the markup's own ticked (${JSON.stringify(layers)})`);
await pick("Electrical", SUB);
d.check((await by("r4")).layer === "Electrical", `⛔ choosing a layer moves the markup there (${(await by("r4")).layer})`);

await openRowMenu("Four");
await fly("Order");
d.check(JSON.stringify(labels(await menu(SUB))) === JSON.stringify(["Bring to Front", "Bring Forward", "Send Backward", "Send to Back"]), "Order offers front, forward, backward, back");
await pick("Send to Back", SUB);
d.check(JSON.stringify((await doc()).markups.map((m) => m.id)) === '["r4","r1","r2","r3"]', `Send to Back puts it first in drawing order (${JSON.stringify((await doc()).markups.map((m) => m.id))})`);
await undo();

await openRowMenu("Four");
await pick("Duplicate");
const afterDup = await doc();
d.check(afterDup.markups.length === 5 && afterDup.markups.filter((m) => m.subject === "Four").length === 2, `Duplicate makes a second "Four" (${afterDup.markups.length} markups)`);
await undo();

await openRowMenu("One");
await pick("Properties");
const propSubject = page.locator(".pnl-field", { has: page.locator("span", { hasText: /^Label$/ }) }).locator("input");
await propSubject.waitFor({ state: "visible", timeout: 5000 });
d.check((await propSubject.count()) === 1 && JSON.stringify((await doc()).selection) === '["r1"]', "Properties opens the Properties panel on that markup");

/* ── the column header's menu ──────────────────────────────────────────────── */

const openHeaderMenu = async (name) => {
  await header(name).click({ button: "right" });
  await page.locator(MAIN).waitFor({ state: "visible", timeout: 5000 });
};
await openHeaderMenu("Subject");
const head = await menu();
d.check(
  JSON.stringify(labels(head)) === JSON.stringify(["Sort Ascending", "Sort Descending", "Clear Sort", "Group by This Column", "Hide This Column", "Reset Column Widths"]) &&
    JSON.stringify(labels(head.filter((i) => i.off))) === '["Clear Sort","Reset Column Widths"]' &&
    (await page.locator(".context-menu").count()) === 1,
  `⛔ a column header has its own menu — and only that menu opens (${JSON.stringify(labels(head))})`,
);
await pick("Sort Descending");
const desc = await list();
d.check(JSON.stringify(desc.rows) === '["Two","Three","One","Four"]' && JSON.stringify(desc.sorted) === '["Subject:descending"]', `⛔ Sort Descending sorts by that column, downwards, in one step (${JSON.stringify(desc.rows)})`);
await openHeaderMenu("Subject");
d.check(JSON.stringify(labels((await menu()).filter((i) => i.ticked))) === '["Sort Descending"]', "…and the menu ticks the sort in use");
await pick("Clear Sort");
d.check(JSON.stringify((await list()).rows) === '["One","Two","Three","Four"]' && (await list()).sorted.length === 0, "Clear Sort gives drawing order back");

await openHeaderMenu("Page");
await pick("Group by This Column");
d.check(JSON.stringify((await list()).rows) === '["[Page: 1]","One","Two","Three","[Page: 2]","Four"]', `Group by This Column groups the list by it (${JSON.stringify((await list()).rows)})`);
await openHeaderMenu("Page");
await pick("Stop Grouping");
d.check((await list()).rows.length === 4, "…and the same item, now Stop Grouping, undoes it");

await openHeaderMenu("Author");
await pick("Hide This Column");
const hidden = await list();
d.check(hidden.headers.includes("Subject") && hidden.headers.filter((h) => h === "Author").length === 0 && hidden.headers.length === desc.headers.length - 1, `Hide This Column takes Author out of the list (${JSON.stringify(hidden.headers)})`);

// A custom column: its header can be renamed in place, and deleted — asked first when it holds something.
await page.evaluate(() => {
  const a = window.__amed;
  a.settings.getState().update((st) => ({ ...st, markupCustomColumns: [...st.markupCustomColumns, { id: "spec", name: "Spec" }] }));
  a.layout.getState().setMarkupColVis("custom:spec", true);
});
await header("Spec").waitFor({ state: "visible", timeout: 5000 });
await openHeaderMenu("Spec");
d.check(JSON.stringify(labels(await menu()).slice(-3)) === '["Rename Column","Edit Column / Formula…","Delete Column"]', "a column you added also offers Rename Column, Edit Column / Formula…, and Delete Column");
await pick("Rename Column");
const nameBox = page.locator(".mk-table thead th input.mk-edit-input");
d.check((await nameBox.count()) === 1 && (await nameBox.inputValue()) === "Spec", "Rename Column opens the header itself for typing");
await nameBox.fill("Spec section");
await page.keyboard.press("Enter");
await header("Spec section").waitFor({ state: "visible", timeout: 5000 });
const savedNames = await page.evaluate(() => window.__amed.settings.getState().settings.markupCustomColumns.map((c) => c.name));
d.check((await list()).headers.includes("Spec section") && savedNames.includes("Spec section"), `⛔ …and the new name is on the header and in Settings (${JSON.stringify(savedNames)})`);

// Type a value into the column the way a person does: double-click the cell, type, Enter.
const specCell = rowOf("One").locator("td").nth((await list()).headers.indexOf("Spec section"));
await specCell.locator(".mk-editable").dblclick();
const specInput = specCell.locator("input");
await specInput.waitFor({ state: "visible", timeout: 5000 });
await specInput.fill("08 11 13");
await page.keyboard.press("Enter");
await waitFrames(3);
await openHeaderMenu("Spec section");
await pick("Delete Column");
const ask = page.locator(".modal .modal-body");
await ask.first().waitFor({ state: "visible", timeout: 5000 });
const asked = (await ask.count()) ? (await ask.first().textContent()).replace(/\s+/g, " ").trim() : "";
d.check(/Spec section/.test(asked) && /1 markup /.test(asked) && (await list()).headers.includes("Spec section"), `⛔⛔ deleting a column that HOLDS something asks first, saying how many markups — and nothing is gone yet ("${asked}")`);
await page.getByRole("button", { name: "Delete Column", exact: true }).click();
await header("Spec section").waitFor({ state: "detached", timeout: 5000 });
const goneNames = await page.evaluate(() => window.__amed.settings.getState().settings.markupCustomColumns.map((c) => c.id));
d.check(goneNames.filter((n) => n === "spec").length === 0 && (await list()).headers.filter((h) => h === "Spec section").length === 0 && (await list()).rows.length === 4, `…and on Delete Column the column goes; the rows stay (${JSON.stringify(goneNames)})`);

process.exit(await d.report("Markups List — row menu, header menu, a menu that scrolls, and the header hints"));
