/**
 * PROBE — 0.9.11 shipped workflows: AEC Summary templates & Spreadsheet (.xlsx)
 * format, Smarter Auto-Hyperlink callouts & preview, Collaboration panel & Server/
 * Sequence sync tab, Interactive Reading Order toolbar controls, Tagged Copy bulk
 * sheet-label helper, and Preflight modal check/cancel.
 *
 *   node tools/canvas-drive/probe-0911-features.mjs   (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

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
await page.locator("canvas").first().waitFor({ state: "visible", timeout: 5000 });
await waitFrames(3);

async function menuItemClick(menuName, itemRegex) {
  await page.getByRole("button", { name: menuName, exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  const item = page.locator(".menu-dropdown").getByRole("menuitem", { name: itemRegex }).first();
  const exists = (await item.count()) > 0;
  if (exists) await item.click();
  else await page.keyboard.press("Escape");
  await page.locator(".menu-dropdown").waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  await waitFrames(2);
  return exists;
}

/* ── 1. Place a markup & inspect Markups & Takeoff Summary templates/format ─ */
d.check(await d.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ }), "Rectangle tool armed");
await d.dragCanonical(120, 480, 260, 580, { size: PAGE });
await page
  .waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const { useSceneStore } = await import("/src/state/sceneStore.ts");
    const id = useDocumentsStore.getState().activeDocId;
    return id ? (useSceneStore.getState().scenes[id]?.markups.length ?? 0) === 1 : false;
  }, null, { timeout: 5000 })
  .catch(() => {});
const rowCount = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const id = useDocumentsStore.getState().activeDocId;
  return id ? (useSceneStore.getState().scenes[id]?.markups.length ?? 0) : 0;
});
d.check(rowCount === 1, `one markup placed (${rowCount})`);

await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const markupListParent = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Markup List/ }).first();
await markupListParent.hover();
const sumMenuItem = page.locator(".menu-submenu").getByRole("menuitem", { name: /Markups Summary/i }).first();
await sumMenuItem.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await sumMenuItem.count()) > 0, "File ▸ Markup List ▸ Markups Summary is reachable");
await sumMenuItem.click();

const sumDialog = page.locator('[role="dialog"][aria-label="Markups Summary"]');
await sumDialog.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await sumDialog.count()) === 1, "Markups & Takeoff Summary dialog opens");
const tplTrigger = sumDialog.getByRole("combobox", { name: "Report template" });
const fmtTrigger = sumDialog.getByRole("combobox", { name: "Report format" });
d.check((await tplTrigger.count()) === 1 && (await fmtTrigger.count()) === 1, "template and format selectors render inside Summary dialog");

await fmtTrigger.click();
const xlsxOpt = page.getByRole("option", { name: /Spreadsheet \(\.xlsx\)/i }).first();
await xlsxOpt.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await xlsxOpt.count()) === 1, "Summary format selector offers Spreadsheet (.xlsx)");
await page.keyboard.press("Escape");
await page.getByRole("listbox").waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
await page.keyboard.press("Escape");
await sumDialog.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 2. Smarter Auto-Hyperlink callout option & candidate preview ─────────── */
d.check(await d.openPanel("Links"), "Links panel opens");
const linksBtn = page.getByRole("button", { name: "Auto-Link…" }).first();
if ((await linksBtn.count()) === 0) {
  const hyperTab = page.getByRole("tab", { name: /Hyperlinks/i }).first();
  if ((await hyperTab.count()) > 0) await hyperTab.click();
  await linksBtn.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
}
await linksBtn.click();
const detailCallouts = page.locator(".pnl-autolink").getByText(/Detail \/ Section callouts \(3\/A-501\)/);
await detailCallouts.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const previewLinksBtn = page.locator(".pnl-autolink-actions button").filter({ hasText: /Preview/i }).first();
d.check((await detailCallouts.count()) === 1, "Auto-Link exposes Detail / Section callouts (3/A-501) option");
d.check((await previewLinksBtn.count()) === 1, "Auto-Link exposes candidate Preview action");

/* ── 3. Collaboration Panel & Server/Sequence tab ────────────────────────── */
d.check(await d.openPanel("Collaboration"), "Collaboration panel opens");
const serverTab = page.locator('[data-testid="collab-tab-server"]');
await serverTab.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await serverTab.count()) === 1, "Collaboration panel exposes Server / Integration tab");
await serverTab.click();
await page.locator('[data-testid="collab-server-tab"]').waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await page.locator('[data-testid="collab-server-tab"]').count()) === 1, "Collaboration Server tab renders cleanly");

/* ── 4. Reading Order Overlay & Reorder Controls in Read Aloud Bar ────────── */
await page.getByRole("button", { name: "View", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const rolItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Read Out Loud/ }).first();
d.check((await rolItem.count()) === 1, "View ▸ Read Out Loud menu item exists");
await rolItem.hover();
const readPageItem = page.locator(".menu-submenu").getByRole("menuitem", { name: /^Read Current Page/ }).first();
await readPageItem.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await readPageItem.count()) === 1, "View ▸ Read Out Loud ▸ Read Current Page exists");
await readPageItem.click();

const readBar = page.locator(".read-aloud-bar");
await readBar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await readBar.count()) === 1, "Read Out Loud toolbar opens");
const roToggle = readBar.getByRole("button", { name: "Reading Order" });
await roToggle.click();

const upBtn = readBar.getByRole("button", { name: "Move reading block up" });
await upBtn.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const downBtn = readBar.getByRole("button", { name: "Move reading block down" });
const resetBtn = readBar.getByRole("button", { name: "Reset reading order" });
d.check((await upBtn.count()) === 1 && (await downBtn.count()) === 1 && (await resetBtn.count()) === 1, "Reading Order Up/Down/Reset controls appear when overlay is active");
await readBar.getByRole("button", { name: "Close Read Out Loud" }).click();
await readBar.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 5. Tagged Copy Bulk Alt-Text Helper ─────────────────────────────────── */
d.check(await menuItemClick("Document", /^Save a Tagged Copy…$/), "Document ▸ Save a Tagged Copy… opens");
const tagDlg = page.locator("[data-tagcopy-dialog]");
await tagDlg.locator('[data-tagcopy-state="form"]').waitFor({ state: "visible", timeout: 10000 });
const fillBtn = tagDlg.locator("[data-tagcopy-fill-labels]");
d.check((await fillBtn.count()) === 1, "Tagged Copy dialog provides Fill Empty from Sheet Labels helper");
await fillBtn.click();
await page
  .waitForFunction(
    () => /Every sheet has a description/i.test(document.querySelector("[data-tagcopy-undescribed]")?.textContent ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
const undescribedText = await tagDlg.locator("[data-tagcopy-undescribed]").innerText();
d.check(/Every sheet has a description/i.test(undescribedText), `Fill Empty populates all sheet descriptions (${JSON.stringify(undescribedText)})`);
await page.keyboard.press("Escape");
await tagDlg.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 6. Preflight Modal Check & Clean Close ──────────────────────────────── */
d.check(await menuItemClick("Document", /^Preflight…$/), "Document ▸ Preflight… opens");
const preflightDlg = page.locator('[role="dialog"][aria-label="Preflight"]');
await preflightDlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await preflightDlg.count()) === 1, "Preflight modal renders");
await preflightDlg.getByRole("button", { name: "Check", exact: true }).click();
await preflightDlg.locator(".compare-result").waitFor({ state: "visible", timeout: 10000 });
d.check((await preflightDlg.locator(".compare-result").count()) === 1, "Preflight completes check and displays report");
await preflightDlg.getByRole("button", { name: "Close", exact: true }).click();
await preflightDlg.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

process.exit(await d.report("0.9.11 features"));
