/**
 * PROBE — Markups List: the Label column, Group by, and a column added from the list.
 *
 * Owner, 2026-10-03: a way to label markups, group them by label, and add columns to the Markups List. Asked how: **a built-in Label column +
 * Group by**, and **add a column from the list itself**.
 *
 * What only a browser can show: that a label is TYPED into a cell and lands on the markup
 * (and that Undo takes it back), that choosing Group by redraws the list as headed groups
 * with the right rows under each, that folding a heading hides its rows and nothing else,
 * that the Properties panel shows the same label and edits the same value, and that a column
 * made from the column menu appears at once and is itself something to group by.
 *
 *   node tools/canvas-drive/probe-markuplabels.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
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
await page.locator(".mk-table").waitFor({ state: "visible", timeout: 5000 });

// Four rectangles: three on page 1, one on page 2. Subjects name them so rows can be found.
await page.evaluate(() => {
  const a = window.__amed;
  const id = a.documents.getState().activeDocId;
  const base = { layerId: null, author: "probe", createdAt: 0, type: "rectangle", width: 60, height: 40, strokeWidth: 2, strokeOpacity: 1, fillOpacity: 1, lineStyle: "solid", strokeColor: "#ff0000", fillColor: null };
  a.scene.getState().addMarkup(id, { ...base, id: "r1", page: 0, x: 100, y: 600, subject: "One" });
  a.scene.getState().addMarkup(id, { ...base, id: "r2", page: 0, x: 200, y: 600, subject: "Two" });
  a.scene.getState().addMarkup(id, { ...base, id: "r3", page: 0, x: 300, y: 600, subject: "Three" });
  a.scene.getState().addMarkup(id, { ...base, id: "r4", page: 1, x: 100, y: 300, subject: "Four" });
});
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr.mk-row").length === 4, null, { timeout: 5000 });

const markups = () =>
  page.evaluate(() => {
    const a = window.__amed;
    const id = a.documents.getState().activeDocId;
    return Object.fromEntries(a.scene.getState().scenes[id].markups.map((m) => [m.id, m.custom ?? null]));
  });
/** The list as drawn: headers, and every body row in order — a group heading or a markup row. */
const list = () =>
  page.evaluate(() => {
    const t = document.querySelector(".mk-table");
    const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
    const headers = [...t.querySelectorAll("thead th")].map(text);
    const col = (name) => headers.indexOf(name);
    return {
      headers,
      rows: [...t.querySelectorAll("tbody tr")].map((tr) =>
        tr.classList.contains("mk-group")
          ? { group: text(tr.querySelector(".mk-group-name")), count: Number(text(tr.querySelector(".mk-group-count"))), folded: tr.getAttribute("aria-expanded") === "false" }
          : { num: text(tr.children[col("#")]), subject: text(tr.children[col("Subject")]), label: text(tr.children[col("Label")]) },
      ),
    };
  });
const rowOf = (subject) => page.locator(".mk-table tbody tr.mk-row", { has: page.locator("td.mk-subject", { hasText: new RegExp(`^${subject}$`) }) });
const cellOf = async (subject, header) => {
  const i = (await list()).headers.indexOf(header);
  return rowOf(subject).locator("td").nth(i);
};
/** Type into a list cell the way a person does: double-click, type, Enter. */
async function typeInCell(subject, header, text) {
  const cell = await cellOf(subject, header);
  await cell.locator(".mk-editable").dblclick();
  const inp = cell.locator("input");
  await inp.waitFor({ state: "visible", timeout: 5000 });
  await inp.fill(text);
  await page.keyboard.press("Enter");
  await inp.waitFor({ state: "hidden", timeout: 5000 });
  await waitFrames(2);
}

/* ── the Label column ──────────────────────────────────────────────────────── */

const start = await list();
d.check(start.headers.includes("Label"), `the list has a Label column without being asked (${JSON.stringify(start.headers)})`);
d.check(start.rows.length === 4 && start.rows.every((r) => r.label === "—"), `the control: four rows, none labelled (${JSON.stringify(start.rows.map((r) => r.label))})`);

await typeInCell("One", "Label", "Door");
const afterOne = await markups();
d.check(afterOne.r1?.label === "Door" && afterOne.r2 === null, `⛔ a label typed in the list is on THAT markup and no other (${JSON.stringify(afterOne)})`);

await page.keyboard.press("Control+z");
await page
  .waitForFunction(() => {
    const a = window.__amed;
    const id = a.documents.getState().activeDocId;
    return (a.scene.getState().scenes[id].markups.find((m) => m.id === "r1")?.custom ?? null) === null;
  }, null, { timeout: 5000 })
  .catch(() => {});
d.check((await markups()).r1 === null && (await list()).rows[0].label === "—", "⚠ Undo takes the label back — and leaves no empty record behind");
await typeInCell("One", "Label", "Door");
await typeInCell("Two", "Label", "Window");
await typeInCell("Three", "Label", "Door");
const labelled = await list();
d.check(JSON.stringify(labelled.rows.map((r) => r.label)) === '["Door","Window","Door","—"]', `three labelled, one not (${JSON.stringify(labelled.rows.map((r) => r.label))})`);

/* ── Group by ──────────────────────────────────────────────────────────────── */

const groupBtn = page.getByRole("button", { name: "Group by", exact: true });
d.check((await groupBtn.count()) === 1 && (await groupBtn.isVisible()), "the list's header has a Group by button");
const openGroupMenu = async () => {
  await groupBtn.click();
  await page.locator('.context-menu [role="menuitem"]').first().waitFor({ state: "visible", timeout: 5000 });
  return page.locator('.context-menu [role="menuitem"]').evaluateAll((els) => els.map((e) => ({ label: (e.textContent ?? "").replace("✓", "").trim(), ticked: (e.textContent ?? "").includes("✓") })));
};
const menu = await openGroupMenu();
d.check(menu.length > 6 && menu[0].label === "No grouping" && menu[0].ticked && menu.some((m) => m.label === "Label") && menu.some((m) => m.label === "Page"), `its menu offers No grouping (ticked) and the columns — Label and Page among them (${menu.length} entries)`);
await page.locator('.context-menu [role="menuitem"]', { hasText: /^Label$/ }).click();
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr.mk-group").length === 3, null, { timeout: 5000 });

const grouped = await list();
const shape = (l) => l.rows.map((r) => ("group" in r ? `[${r.group} ×${r.count}${r.folded ? " folded" : ""}]` : `${r.num}:${r.subject}`));
d.check(
  JSON.stringify(shape(grouped)) === JSON.stringify(["[Label: Door ×2]", "1:One", "2:Three", "[Label: Window ×1]", "3:Two", "[Label: (none) ×1]", "4:Four"]),
  `⛔⛔ grouped by Label: a heading per label with its rows under it, the unlabelled ones LAST (${JSON.stringify(shape(grouped))})`,
);

// Fold "Door": its two rows go, its heading and count stay, and nothing else moves.
await page.locator(".mk-table tr.mk-group", { hasText: "Label: Door" }).click();
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr").length === 5, null, { timeout: 5000 });
const folded = await list();
d.check(
  JSON.stringify(shape(folded)) === JSON.stringify(["[Label: Door ×2 folded]", "[Label: Window ×1]", "3:Two", "[Label: (none) ×1]", "4:Four"]),
  `⚠⚠ folding a group hides ITS rows only — the heading keeps its count and the rows below keep their numbers (${JSON.stringify(shape(folded))})`,
);
await page.locator(".mk-table tr.mk-group", { hasText: "Label: Door" }).click();
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr").length === 7, null, { timeout: 5000 });
d.check((await list()).rows.length === 7, "clicking the heading again unfolds it");

// A label changed while grouped moves its row to the other group at once.
await typeInCell("Four", "Label", "Window");
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr.mk-group").length === 2, null, { timeout: 5000 });
const moved = await list();
d.check(
  JSON.stringify(shape(moved)) === JSON.stringify(["[Label: Door ×2]", "1:One", "2:Three", "[Label: Window ×2]", "3:Two", "4:Four"]),
  `labelling the last row moves it into its group, and the empty group is gone (${JSON.stringify(shape(moved))})`,
);

// Group by Page uses the page NUMBER people see, not the index from zero.
await openGroupMenu();
await page.locator('.context-menu [role="menuitem"]', { hasText: /^Page$/ }).click();
await page.waitForFunction(() => [...document.querySelectorAll(".mk-table tr.mk-group")].some((tr) => tr.textContent?.includes("Page: 1")), null, { timeout: 5000 });
const byPage = await list();
d.check(
  JSON.stringify(byPage.rows.filter((r) => "group" in r).map((r) => `${r.group} ×${r.count}`)) === JSON.stringify(["Page: 1 ×3", "Page: 2 ×1"]),
  `grouped by Page: "Page: 1" and "Page: 2" — the numbers on screen (${JSON.stringify(byPage.rows.filter((r) => "group" in r))})`,
);

/* ── the same label in Properties ──────────────────────────────────────────── */

await rowOf("Two").locator("td.mk-subject").click();
await waitFrames(2);
const rail = page.getByRole("toolbar").filter({ has: page.getByRole("button", { name: "Pages", exact: true }) }).first();
await rail.getByRole("button", { name: "Properties", exact: true }).first().click();
const propLabel = page.locator(".pnl-field", { has: page.locator("span", { hasText: /^Label$/ }) }).locator("input");
await propLabel.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await propLabel.count()) === 1 && (await propLabel.inputValue()) === "Window", `the Properties panel shows the SAME label for the selected markup (${await propLabel.inputValue().catch(() => "?")})`);
await propLabel.fill("Glazing");
await propLabel.press("Enter");
await page
  .waitForFunction(() => {
    const a = window.__amed;
    const id = a.documents.getState().activeDocId;
    return a.scene.getState().scenes[id].markups.find((m) => m.id === "r2")?.custom?.label === "Glazing";
  }, null, { timeout: 5000 })
  .catch(() => {});
d.check((await markups()).r2?.label === "Glazing" && (await list()).rows.some((r) => r.subject === "Two" && r.label === "Glazing"), "…and a label typed THERE is the one the list shows");

/* ── a column added from the list ──────────────────────────────────────────── */

await page.getByRole("button", { name: "Choose columns", exact: true }).click();
const add = page.locator(".mk-cols-menu .mk-cols-addbtn");
await page.locator(".mk-cols-menu").waitFor({ state: "visible", timeout: 5000 });
d.check((await add.count()) === 1 && (await add.isVisible()), "the column menu ends with Add column…");
// ⚠ The menu is taller than its box (thirty-odd columns), so reaching Add column… means
// scrolling it — and until this change a scroll INSIDE the menu closed it.
const menuBox = await page.locator(".mk-cols-menu").boundingBox();
await page.mouse.move(menuBox.x + 40, menuBox.y + 60);
await page.mouse.wheel(0, 240);
await page.waitForFunction(() => (document.querySelector(".mk-cols-menu")?.scrollTop ?? 0) > 0, null, { timeout: 5000 }).catch(() => {});
const scrolledTo = await page.locator(".mk-cols-menu").evaluate((m) => m.scrollTop).catch(() => -1);
d.check(scrolledTo > 0 && (await add.count()) === 1, `⛔ the column menu SCROLLS under the wheel and stays open (scrolled ${scrolledTo} px)`);
await add.click();
const colNameInput = page.locator('.mk-cols-menu input[aria-label="New column name"]');
await colNameInput.waitFor({ state: "visible", timeout: 5000 });
await colNameInput.fill("Spec section");
await page.keyboard.press("Enter");
await page
  .waitForFunction(
    () => [...document.querySelectorAll(".mk-table thead th")].some((th) => (th.textContent ?? "").includes("Spec section")),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
const withCol = await list();
const saved = await page.evaluate(() => window.__amed.settings.getState().settings.markupCustomColumns.map((c) => c.name));
d.check(withCol.headers.includes("Spec section") && saved.includes("Spec section"), `⛔ the new column is in the list at once, and in Settings ▸ Columns (${JSON.stringify(saved)})`);
await page.keyboard.press("Escape");
await page.locator(".mk-cols-menu").waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
await typeInCell("One", "Spec section", "08 11 13");
const one = (await markups()).r1;
d.check(one && one.label === "Door" && Object.values(one).includes("08 11 13"), `…its cells take a value, kept beside the label (${JSON.stringify(one)})`);
const menu2 = await openGroupMenu();
d.check(menu2.some((m) => m.label === "Spec section") && menu2.find((m) => m.label === "Page")?.ticked === true, "…and it is something to group by; the menu ticks the column in use (Page)");

// No grouping: the plain list again, every row, in order.
await page.locator('.context-menu [role="menuitem"]', { hasText: /^No grouping$/ }).click();
await page.waitForFunction(() => document.querySelectorAll(".mk-table tbody tr.mk-group").length === 0, null, { timeout: 5000 });
const plain = await list();
d.check(JSON.stringify(shape(plain)) === JSON.stringify(["1:One", "2:Two", "3:Three", "4:Four"]), `No grouping gives the plain list back — four rows in drawing order (${JSON.stringify(shape(plain))})`);

process.exit(await d.report("Markups List — Label, Group by, and a column added from the list"));
