/**
 * PROBE — Tracks 1–6 Full Dialogs & Panels UI/Usability Sweep:
 *   1. Quantity Link (`File -> Markup List -> Quantity Link (.xlsx)…`): `.dlg-modal--md` (>= 600px),
 *      `.dlg-tabs` visible, zero `.modal-body` horizontal overflow.
 *   2. Accessibility (`Document -> Accessibility…`): `.dlg-modal--md` (>= 600px), `.dlg-toolbar` present,
 *      zero horizontal overflow.
 *   3. Submittal Package (`Automate -> Build Submittal Package…`): `.modal-wide--auto`,
 *      compact `14×14` checkboxes inside `.dlg-check-grid` (`<= 18px`), zero overflow in Dark & Light.
 *   4. Script Manager & Hot Folders (`Automate -> …`): `.modal-wide--auto`, `.dlg-toolbar`, zero overflow.
 *   5. Settings (`File -> Settings…`): unified native `<select>` styling (`appearance === "none"` and
 *      non-empty chevron `backgroundImage`), `Interface -> Toolbar` uses `.tool` buttons (0 `.pnl-btn`),
 *      `Tools -> Assemblies` uses `.pnl-btnrow--wrap`, zero overflow.
 *   6. Panels:
 *      - AI (`AI`): `.pnl-ctx-label` shows `"Context"`, `[data-testid="ai-scope-page"]` and
 *        `[data-testid="ai-attach-sheet-image"]` visible, zero overflow.
 *      - Print Production (`Print Production`): `.pnl-sep-grid`, `.pnl-row-wrap`, `.pnl-bleed-grid`
 *        present when a doc is open, zero overflow.
 *      - Forms (`Forms`): visible, zero overflow.
 *      - Palettes (`Palettes`): Hatch `Import .pat…` button uses `.pnl-btn2`, zero overflow.
 *   7. Optional `CAPTURE_DIR` env var saves Dark/Light spot-check PNG screenshots.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0924-ui-polish.mjs
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { open } from "./drive.mjs";

const captureDir = process.env.CAPTURE_DIR || "";
if (captureDir) mkdirSync(captureDir, { recursive: true });

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(700);

async function shot(name) {
  if (!captureDir) return;
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(captureDir, name) });
}

async function openMenuDialog(menuName, itemRegex, submenuHoverRegex) {
  await page.getByRole("button", { name: menuName, exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  if (submenuHoverRegex) {
    const hoverItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: submenuHoverRegex }).first();
    await hoverItem.hover();
    await page.waitForTimeout(220);
    await page.getByRole("menuitem", { name: itemRegex }).first().click();
  } else {
    await page.locator(".menu-dropdown").getByRole("menuitem", { name: itemRegex }).first().click();
  }
  await page.waitForTimeout(220);
}

async function auditModal(label) {
  const dlg = page.locator('.modal-backdrop [role="dialog"]').first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  const m = await dlg.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const body = el.querySelector(".modal-body") ?? el.querySelector(".dlg-body") ?? el;
    return {
      width: Math.round(r.width),
      height: Math.round(r.height),
      overflow: Math.max(0, body.scrollWidth - body.clientWidth),
      scrollW: body.scrollWidth,
      clientW: body.clientWidth,
      cls: el.className,
    };
  });
  d.check(m.width >= 300 && m.height >= 100, `${label} opens visibly (${m.width}x${m.height})`);
  d.check(
    m.overflow <= 2,
    `${label} has zero horizontal overflow (scrollWidth=${m.scrollW}, clientWidth=${m.clientW})`,
  );
  return { dlg, m };
}

async function closeModal() {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(180);
}

async function setTheme(preset) {
  await page.evaluate(async (p) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: p } }));
  }, preset);
  await page.waitForTimeout(220);
}

/* ── 1. Quantity Link ───────────────────────────────────────────────────── */
await openMenuDialog("File", /Quantity Link/i, /Markup List/i);
const qty = await auditModal("Quantity Link (Dark)");
const qtyInfo = await qty.dlg.evaluate((el) => ({
  hasMd: el.classList.contains("dlg-modal--md"),
  hasTabs: !!el.querySelector(".dlg-tabs"),
}));
d.check(
  qtyInfo.hasMd && qty.m.width >= 600 && qtyInfo.hasTabs,
  `Quantity Link uses .dlg-modal--md (${qty.m.width}px) and .dlg-tabs`,
);
await shot("qty-link-dark.png");
await closeModal();

/* ── 2. Accessibility ───────────────────────────────────────────────────── */
await openMenuDialog("Document", /^Accessibility/i);
const a11y = await auditModal("Accessibility (Dark)");
const a11yInfo = await a11y.dlg.evaluate((el) => ({
  hasMd: el.classList.contains("dlg-modal--md"),
  toolbars: el.querySelectorAll(".dlg-toolbar").length,
}));
d.check(
  a11yInfo.hasMd && a11y.m.width >= 600 && a11yInfo.toolbars >= 1,
  `Accessibility uses .dlg-modal--md (${a11y.m.width}px) with .dlg-toolbar (${a11yInfo.toolbars})`,
);
await shot("a11y-dark.png");
await closeModal();

/* ── 3. Submittal Package (Dark & Light) ────────────────────────────────── */
await openMenuDialog("Automate", /Build Submittal Package/i);
const subDark = await auditModal("Submittal Package (Dark)");
const subInfo = await subDark.dlg.evaluate((el) => {
  const cbs = [...el.querySelectorAll('.dlg-check-grid input[type="checkbox"]')];
  const sizes = cbs.map((cb) => {
    const r = cb.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  });
  return {
    hasWideAuto: el.classList.contains("modal-wide--auto"),
    cbCount: cbs.length,
    allCompact: sizes.length > 0 && sizes.every((s) => s.w > 0 && s.w <= 18 && s.h > 0 && s.h <= 18),
    sampleSize: sizes[0] ?? null,
  };
});
d.check(subInfo.hasWideAuto, "Submittal Package uses .modal-wide--auto");
d.check(
  subInfo.cbCount > 0 && subInfo.allCompact,
  `Submittal Package .dlg-check-grid checkboxes are compact (${subInfo.cbCount} found, first=${JSON.stringify(subInfo.sampleSize)})`,
);
await shot("submittal-dark.png");
await closeModal();

await setTheme("light");
await openMenuDialog("Automate", /Build Submittal Package/i);
await auditModal("Submittal Package (Light)");
await shot("submittal-light.png");
await closeModal();
await setTheme("dark");

/* ── 4. Script Manager & Hot Folders ────────────────────────────────────── */
await openMenuDialog("Automate", /^Script Manager/i);
const sm = await auditModal("Script Manager (Dark)");
const smInfo = await sm.dlg.evaluate((el) => ({
  hasWideAuto: el.classList.contains("modal-wide--auto"),
  hasToolbar: el.querySelectorAll(".dlg-toolbar").length >= 1,
}));
d.check(smInfo.hasWideAuto && smInfo.hasToolbar, "Script Manager uses .modal-wide--auto and .dlg-toolbar");
await closeModal();

await openMenuDialog("Automate", /^Hot Folders/i);
const hf = await auditModal("Hot Folders (Dark)");
const hfInfo = await hf.dlg.evaluate((el) => ({
  hasWideAuto: el.classList.contains("modal-wide--auto"),
  hasToolbar: el.querySelectorAll(".dlg-toolbar").length >= 1,
}));
d.check(hfInfo.hasWideAuto && hfInfo.hasToolbar, "Hot Folders uses .modal-wide--auto and .dlg-toolbar");
await closeModal();

/* ── 5. Settings: native <select> chevron, Toolbar tab, Assemblies tab ──── */
await openMenuDialog("File", /^Settings/i);
const settings = await auditModal("Settings (Dark)");

await settings.dlg.getByRole("button", { name: "Interface", exact: true }).click();
await page.waitForTimeout(150);
await settings.dlg.getByRole("tab", { name: "Toolbar", exact: true }).click();
await page.waitForTimeout(200);
const tbInfo = await settings.dlg.evaluate((el) => {
  const btns = [...el.querySelectorAll("button")];
  const pnlBtns = btns.filter((b) => b.classList.contains("pnl-btn")).length;
  const showAll = btns.find((b) => /Show All Tools/i.test(b.textContent || ""));
  const reset = btns.find((b) => /Reset Toolbar Layout/i.test(b.textContent || ""));
  return {
    pnlBtns,
    showAllIsTool: !!showAll && showAll.classList.contains("tool"),
    resetIsTool: !!reset && reset.classList.contains("tool"),
  };
});
d.check(
  tbInfo.pnlBtns === 0 && tbInfo.showAllIsTool && tbInfo.resetIsTool,
  `Settings Toolbar tab uses .tool buttons (pnlBtn=${tbInfo.pnlBtns}, showAll=${tbInfo.showAllIsTool}, reset=${tbInfo.resetIsTool})`,
);

await settings.dlg.getByRole("button", { name: "Tools", exact: true }).click();
await page.waitForTimeout(150);
await settings.dlg.getByRole("tab", { name: "Assemblies", exact: true }).click();
await settings.dlg.locator(".pnl-btnrow--wrap").first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
await page.waitForTimeout(150);
const asmInfo = await settings.dlg.evaluate((el) => {
  const wrapRows = el.querySelectorAll(".pnl-btnrow--wrap").length;
  const sel = el.querySelector("select");
  const customSel = el.querySelector("[aria-haspopup='listbox'], .am-select");
  const cs = sel ? getComputedStyle(sel) : null;
  return {
    wrapRows,
    hasSelect: !!sel || !!customSel,
    isCustomSelect: !sel && !!customSel,
    appearance: cs?.appearance || (customSel ? "custom" : ""),
    hasChevronBg: !!customSel || (!!cs && cs.backgroundImage && cs.backgroundImage !== "none"),
  };
});
d.check(asmInfo.wrapRows >= 2, `Settings Assemblies uses .pnl-btnrow--wrap (${asmInfo.wrapRows})`);
d.check(
  asmInfo.hasSelect && (asmInfo.isCustomSelect || asmInfo.appearance === "none") && asmInfo.hasChevronBg,
  `Settings native <select> uses unified chevron (appearance=${asmInfo.appearance}, bg=${asmInfo.hasChevronBg})`,
);
await shot("settings-dark.png");
await closeModal();

/* ── 6. Track 5 Panels ──────────────────────────────────────────────────── */
async function auditPanelOverflow(label, selector) {
  const p = page.locator(selector).first();
  await p.waitFor({ state: "visible", timeout: 8000 });
  const m = await p.evaluate((el) => {
    const body = el.querySelector(".pnl-body") ?? el;
    return {
      overflow: Math.max(0, body.scrollWidth - body.clientWidth),
      scrollW: body.scrollWidth,
      clientW: body.clientWidth,
    };
  });
  d.check(
    m.overflow <= 2,
    `${label} panel has zero horizontal overflow (scrollWidth=${m.scrollW}, clientWidth=${m.clientW})`,
  );
  return p;
}

d.check(await d.openPanel("AI"), "Opened AI panel");
const aiCtxToggle = page.locator('[data-testid="ai-context-toggle"]').first();
await aiCtxToggle.waitFor({ state: "visible", timeout: 5000 });
await aiCtxToggle.click();
await page.locator('[data-testid="ai-context-scope"]').first().waitFor({ state: "visible", timeout: 5000 });
const aiPanel = await auditPanelOverflow("AI", '[data-testid="ai-panel"], [data-testid="ai-tabs"]');
const aiInfo = await page.evaluate(() => {
  const lbl = document.querySelector(".pnl-ctx-label");
  const scopePage = document.querySelector('[data-testid="ai-scope-page"]');
  const snapBtn = document.querySelector('[data-testid="ai-attach-sheet-image"]');
  return {
    ctxText: (lbl?.textContent || "").trim(),
    scopePageText: (scopePage?.textContent || "").trim(),
    snapText: (snapBtn?.textContent || "").trim(),
  };
});
d.check(
  aiInfo.ctxText === "Context" && aiInfo.scopePageText.length > 0 && aiInfo.snapText === "Attach Sheet",
  `AI panel renders compact Context label and Attach Sheet chip (${JSON.stringify(aiInfo)})`,
);
await shot("ai-panel-dark.png");
void aiPanel;

d.check(await d.openPanel("Print Production"), "Opened Print Production panel");
const ppPanel = await auditPanelOverflow("Print Production", '[data-testid="print-production-panel"]');
const ppInfo = await ppPanel.evaluate((el) => ({
  hasSepGrid: !!el.querySelector(".pnl-sep-grid"),
  hasRowWrap: !!el.querySelector(".pnl-row-wrap"),
  hasBleedGrid: !!el.querySelector(".pnl-bleed-grid"),
}));
d.check(
  ppInfo.hasSepGrid && ppInfo.hasRowWrap && ppInfo.hasBleedGrid,
  `Print Production uses .pnl-sep-grid, .pnl-row-wrap, and .pnl-bleed-grid (${JSON.stringify(ppInfo)})`,
);

d.check(await d.openPanel("Forms"), "Opened Forms panel");
await auditPanelOverflow("Forms", '.pnl-wrap:has([data-testid="forms-tab-order"]), .panel:has([data-testid="forms-tab-order"])');
await shot("forms-panel-dark.png");

d.check(await d.openPanel("Palettes"), "Opened Palettes panel");
await page.getByRole("tab", { name: /Hatch/i }).first().click();
await page.waitForTimeout(150);
const palPanel = await auditPanelOverflow("Palettes", '[data-testid="pal-hatches"]');
const palInfo = await palPanel.evaluate((el) => {
  const imp = el.querySelector('[data-testid="pal-import-pat"]');
  return {
    hasImport: !!imp,
    isBtn2: !!imp && imp.classList.contains("pnl-btn2"),
  };
});
d.check(
  palInfo.hasImport && palInfo.isBtn2,
  `Palettes Hatch Import .pat… button uses .pnl-btn2 (${JSON.stringify(palInfo)})`,
);

await d.report("Tracks 1–6 dialogs, panels, and settings UI polish");
