/**
 * PROBE — §141 / §1814: a legend PLACED on the sheet as a markup (owner, 2026-10-02: "Legend as
 * a placed markup" — drag, select, resize, more than one) and a TOOL-SET legend.
 *
 * Rule 81. The rows, the scope rules, the fit-to-box layout and the export are unit-tested
 * (`measure/legendMarkup.test.ts`). What only a probe answers: that View ▸ Place Legend on This
 * Sheet puts a legend where a user can see it, selected; that it can be DRAGGED and RESIZED like
 * any markup; that its settings dialog is reachable from a right-click and changes it; that a
 * second one can be placed; that a tool set's menu offers "Legend"; and that the saved file
 * carries it with its settings and no rows.
 *
 * ## The oracles
 *
 * - The scene store: the legend markup's box, scope, title and selection.
 * - The markup layer's ink inside the box — a legend that existed in the store and drew nothing
 *   would pass every store check.
 * - The saved file, read in node: the embedded payload holds the legend's settings and NO rows.
 *
 *   node tools/canvas-drive/probe-legendmarkup.mjs   (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

const legends = () =>
  page.evaluate(async () => {
    const { useSceneStore } = await import("/src/state/sceneStore.ts");
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const sc = useSceneStore.getState().scenes[useDocumentsStore.getState().activeDocId];
    return sc.markups
      .filter((m) => m.type === "legend")
      .map((m) => ({ id: m.id, x: m.x, y: m.y, width: m.width, height: m.height, scope: m.scope, title: m.title, toolSubjects: m.toolSubjects ?? null, selected: sc.selection.includes(m.id) }));
  });

async function viewMenu(label) {
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.locator(".menu-dropdown .menu-item").filter({ has: page.locator(".menu-label", { hasText: label }) }).first();
  const ok = (await item.count()) > 0 && !(await item.evaluate((el) => el.classList.contains("disabled") || el.hasAttribute("disabled")));
  if (ok) await item.click();
  else await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  return ok;
}

/* A few markups for the legend to count: two Walls runs, one Pipe run. */
await page.evaluate(async () => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const base = { page: 0, layerId: null, author: "probe", createdAt: 0, strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid" };
  useSceneStore.getState().setMarkups(docId, [
    { ...base, id: "w1", type: "length", subject: "Walls", x1: 60, y1: 120, x2: 260, y2: 120 },
    { ...base, id: "w2", type: "length", subject: "Walls", x1: 60, y1: 160, x2: 200, y2: 160 },
    { ...base, id: "p1", type: "length", subject: "Pipe", x1: 60, y1: 200, x2: 120, y2: 200, strokeColor: "#1565c0" },
  ]);
});
await page.waitForTimeout(500);

/* ── place ── */
d.check(await viewMenu(/^Place Legend on This Sheet$/), "⚠ View ▸ Place Legend on This Sheet is on the menu and enabled");
let ls = await legends();
d.check(ls.length === 1, `…and it places ONE legend markup (${ls.length})`);
const first = ls[0];
d.check(!!first && first.selected && first.scope === "page" && first.title === "Legend", `…selected, totalling this sheet, titled "Legend" (${JSON.stringify(first)})`);

const markupInk = () =>
  d.onLayers(({ markup }) => {
    let n = 0;
    for (let i = 3; i < markup.length; i += 4) if (markup[i] > 16) n++;
    return n;
  });
const inkWith = await markupInk();
d.check(inkWith > 0, `the markup layer has ink (${inkWith} px)`);

/* ⚠ The legend DRAWS: hide it and the ink drops. */
await page.evaluate(async (id) => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const sc = useSceneStore.getState().scenes[docId];
  useSceneStore.getState().setMarkups(docId, sc.markups.map((m) => (m.id === id ? { ...m, hidden: true } : m)));
}, first.id);
await page.waitForTimeout(500);
const inkHidden = await markupInk();
d.check(inkWith - inkHidden > 300, `⚠⚠ the legend itself inks its box — hiding it removes ${inkWith - inkHidden} px`);
await page.evaluate(async (id) => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const sc = useSceneStore.getState().scenes[docId];
  useSceneStore.getState().setMarkups(docId, sc.markups.map((m) => (m.id === id ? { ...m, hidden: false } : m)));
  useSceneStore.getState().setSelection(docId, [id]);
}, first.id);
await page.waitForTimeout(500);

/* ── drag ── */
await d.arm("Select", { group: /^Select|^Navigate|^Markup/ }).catch(() => {});
const cx = first.x + first.width / 2;
const cy = first.y + first.height / 2;
await d.dragCanonical(cx, cy, cx + 60, cy - 40, { size: PAGE });
await page.waitForTimeout(700);
ls = await legends();
const moved = ls[0];
d.check(Math.abs(moved.x - (first.x + 60)) < 3 && Math.abs(moved.y - (first.y - 40)) < 3, `⚠⚠ it can be DRAGGED like any markup (${first.x.toFixed(0)},${first.y.toFixed(0)} → ${moved.x.toFixed(0)},${moved.y.toFixed(0)})`);
d.check(Math.abs(moved.width - first.width) < 0.5 && Math.abs(moved.height - first.height) < 0.5, "…and a drag does not resize it");

/* ── resize from the top-right corner ── */
const tr = { x: moved.x + moved.width, y: moved.y + moved.height };
await d.dragCanonical(tr.x, tr.y, tr.x + 80, tr.y + 50, { size: PAGE });
await page.waitForTimeout(700);
ls = await legends();
const resized = ls[0];
d.check(resized.width > moved.width + 40 && resized.height > moved.height + 20, `⚠⚠ it can be RESIZED from a corner (${moved.width.toFixed(0)}×${moved.height.toFixed(0)} → ${resized.width.toFixed(0)}×${resized.height.toFixed(0)})`);

/* ── settings, from a right-click ── */
const rc = { x: resized.x + resized.width / 2, y: resized.y + resized.height / 2 };
const client = await d.toClient(rc.x, rc.y, PAGE);
await page.mouse.click(client.x, client.y, { button: "right" });
await page.waitForTimeout(400);
const settingsItem = page.getByRole("menuitem", { name: "Legend Settings…" }).or(page.getByText("Legend Settings…", { exact: true })).first();
d.check(await settingsItem.isVisible().catch(() => false), "⚠ right-clicking a legend offers Legend Settings…");
await settingsItem.click().catch(() => {});
await page.waitForTimeout(500);
const dialog = page.locator("[data-legend-dialog]");
d.check((await dialog.count()) === 1, "…which opens the settings dialog");
await page.getByLabel("Legend title").fill("Takeoff summary");
await d.pickSelect(page.getByRole("combobox", { name: "Legend totals" }), "Every sheet");
await page.getByRole("button", { name: "Apply", exact: true }).click();
await page.waitForTimeout(600);
ls = await legends();
d.check(ls[0].title === "Takeoff summary" && ls[0].scope === "document", `⚠⚠ …and Apply changes the legend (${JSON.stringify({ title: ls[0].title, scope: ls[0].scope })})`);

/* ── more than one ── */
d.check(await viewMenu(/^Place Legend on This Sheet$/), "the menu item again");
ls = await legends();
d.check(ls.length === 2, `⚠⚠ a SECOND legend can be placed — a document is not limited to one (${ls.length})`);

/* ── §1814: a tool set's Legend ── */
d.check(await d.openPanel("Takeoff Hanger"), "the Takeoff Hanger panel opens");
/* ⚠ `probe-toolsets.mjs`'s technique: a set header's title is styled so a locator click can
   time out on it; the header's own box, clicked by coordinates, is what a user hits. */
const menuItems = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].map((el) => ({
      label: el.innerText.trim(),
      off: el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );
const headCount = await page.locator(".tbx-set .tbx-set-head").count();
let offered = null;
let sawDisabled = null;
for (let i = 0; i < headCount; i++) {
  const hb = await page.evaluate((idx) => {
    const heads = [...document.querySelectorAll(".tbx-set")];
    const s = heads[idx];
    const h = s?.querySelector(".tbx-set-head");
    if (!s || !h) return null;
    h.scrollIntoView({ block: "nearest" });
    const r = h.getBoundingClientRect();
    return { title: s.querySelector(".tbx-set-title")?.textContent.trim() ?? "", x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height };
  }, i);
  if (!hb || !(hb.h > 0)) continue;
  await page.waitForTimeout(150);
  await page.mouse.click(hb.x, hb.y, { button: "right" });
  await page.waitForTimeout(400);
  const items = await menuItems();
  const legendItem = items.find((it) => it.label === "Legend");
  if (legendItem && legendItem.off && !sawDisabled) sawDisabled = hb.title;
  if (legendItem && !legendItem.off) {
    const at = await page.evaluate(() => {
      const el = [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].find((b) => b.innerText.trim() === "Legend");
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(700);
    offered = hb.title;
    break;
  }
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
}
d.check(!!sawDisabled, `⚠ the control: a set whose tools tag NO subject offers Legend DISABLED (${sawDisabled})`);
d.check(!!offered, `⚠⚠ a tool set's menu offers Legend (§1814) — chosen on "${offered}"`);
ls = await legends();
const setLegend = ls.find((l) => l.scope === "toolset");
d.check(!!setLegend && Array.isArray(setLegend.toolSubjects) && setLegend.toolSubjects.length > 0, `…placing a TOOL-SET legend with a snapshot of its subjects (${JSON.stringify(setLegend?.toolSubjects)?.slice(0, 80)})`);

/* ── the saved file ── */
await page.evaluate(() => {
  window.__saved = [];
  window.__blobs = new Map();
  const create = URL.createObjectURL;
  URL.createObjectURL = function (b) {
    const u = create.call(URL, b);
    window.__blobs.set(u, b);
    return u;
  };
  const real = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      window.__saved.push(this.href);
      return;
    }
    return real.apply(this, arguments);
  };
});
d.check(!(await d.error()), `no error banner before saving (${await d.error()})`);
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: /^Save As/ }).first().click();
await page.waitForTimeout(4000);
const bytes = await page.evaluate(async () => {
  const blob = window.__blobs.get(window.__saved[0]);
  return blob ? Array.from(new Uint8Array(await blob.arrayBuffer())) : null;
});
d.check(!!bytes && bytes.length > 1000, `Save As wrote a file (${bytes?.length ?? 0} bytes)`);
if (bytes) {
  const saved = await page.evaluate(async (arr) => {
    const { readMarkupsPayload } = await import("/src/engine/export/exportPdf.ts");
    const payload = await readMarkupsPayload(new Uint8Array(arr));
    return (payload?.markups ?? []).filter((m) => m.type === "legend");
  }, bytes);
  d.check(saved.length === 3, `⚠⚠ the saved file holds all three legends (${saved.length})`);
  d.check(saved.every((m) => !("resolvedLegend" in m)), "⚠⚠⚠ …with their settings and NO rows — a legend's rows are never stored");
}

const banner = await d.error();
d.check(!banner || /^Saved as a download/.test(banner), `no error banner other than Save As's own notice (${banner})`);
process.exit(await d.report("§141 / §1814 — a legend placed as a markup, and a tool set's legend"));
