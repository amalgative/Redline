/**
 * PROBE — 0.9.18 Dialogs Consistency & Screenshot-Driven UI Polish:
 *   1. ExportFormatDialog (.pptx): widens to `.modal--export` (>= 480px) so Format select
 *      shows full "Presentation (.pptx) — rendered sheets" without horizontal overflow.
 *   2. Audits core dialogs (Export, Compare Documents, New PDF, Accessibility, Settings,
 *      Schedule Extractor, Submittal Package) for zero horizontal `.modal-body` overflow in Dark & Light themes.
 *   3. Model3DPanel: verifies grouped `.m3d-toolgroup` toolbar sections (`View`, `Inspect`, `BIM & Sheet`),
 *      Grid toggle (`m3d-grid-toggle`), and themed `.m3d-range` sliders (`accentColor` set).
 *   4. FlagsPanel Punch & RFI cards: verifies `.punch-meta-grid`, `.punch-fields`, and inline `×` remove
 *      button on `.rfi-head-row`.
 *   5. MeasurementsPanel: verifies `"Reset scale"` renders above `measure-assembly-select` when an area markup is selected.
 *   6. Huddles CSS rules: verifies `.huddle-badge-guest` and left-aligned `.huddle-row-detail`.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0922-dialogs-polish.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(700);

async function openMenuDialog(menuName, itemRegex, submenuHoverRegex) {
  await page.getByRole("button", { name: menuName, exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  if (submenuHoverRegex) {
    const hoverItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: submenuHoverRegex }).first();
    await hoverItem.hover();
    await page.waitForTimeout(200);
    await page.getByRole("menuitem", { name: itemRegex }).first().click();
  } else {
    await page.locator(".menu-dropdown").getByRole("menuitem", { name: itemRegex }).first().click();
  }
  await page.waitForTimeout(220);
}

async function auditOpenModal(label) {
  const dlg = page.locator('.modal-backdrop [role="dialog"]').first();
  await dlg.waitFor({ state: "visible", timeout: 5000 });
  const metrics = await dlg.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const body = el.querySelector(".modal-body");
    return {
      width: Math.round(r.width),
      height: Math.round(r.height),
      overflow: body ? Math.max(0, body.scrollWidth - body.clientWidth) : Math.max(0, el.scrollWidth - el.clientWidth),
      scrollW: body ? body.scrollWidth : el.scrollWidth,
      clientW: body ? body.clientWidth : el.clientWidth,
    };
  });
  d.check(metrics.width >= 300 && metrics.height >= 100, `${label} dialog opens visibly (${metrics.width}x${metrics.height})`);
  d.check(
    metrics.overflow <= 2,
    `${label} dialog body has zero horizontal overflow (scrollWidth=${metrics.scrollW}, clientWidth=${metrics.clientW})`,
  );
  return dlg;
}

async function closeModal() {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  if ((await page.locator(".modal-backdrop").count()) > 0) {
    const closeBtn = page.locator('.modal-backdrop button:has-text("Close"), .modal-backdrop button:has-text("Cancel")').first();
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click();
      await page.waitForTimeout(200);
    }
  }
}

/* ── 1. ExportFormatDialog (.pptx) wide layout + full option label ───────── */
await openMenuDialog("File", /Presentation \(\.pptx\)/i, /^Export/i);
const expDlg = await auditOpenModal("Export (.pptx)");
const expInfo = await expDlg.evaluate((el) => {
  const box = el.getBoundingClientRect();
  const sel = el.querySelector('button.uisel, .uisel [role="combobox"], .uisel, select');
  const selRect = sel ? sel.getBoundingClientRect() : null;
  const selText = (sel?.textContent || "").trim();
  const hasExportCls = el.classList.contains("modal--export");
  return { width: Math.round(box.width), selW: selRect ? Math.round(selRect.width) : 0, selText, hasExportCls };
});
d.check(
  expInfo.hasExportCls && expInfo.width >= 480 && expInfo.selW >= 250 && /Presentation \(\.pptx\)/.test(expInfo.selText),
  `Export (.pptx) dialog renders wider layout (${expInfo.width}px) and full format control (${expInfo.selW}px: ${expInfo.selText})`,
);
await closeModal();

/* ── 2. Core dialogs audit in Dark & Light themes ───────────────────────── */
const dialogSpecs = [
  ["New PDF", "File", /^New PDF/i],
  ["Settings", "File", /^Settings/i],
  ["Accessibility", "Document", /^Accessibility/i],
  ["Schedule Extractor", "Document", /^Extract Schedule \/ Table/i],
  ["Compare Documents", "Automate", /^Compare Documents/i],
  ["Submittal Package", "Automate", /Build Submittal Package/i],
];

for (const [label, menu, regex] of dialogSpecs) {
  await openMenuDialog(menu, regex);
  await auditOpenModal(`${label} (Dark)`);
  await closeModal();
}

await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: "light" } }));
});
await page.waitForTimeout(200);
for (const [label, menu, regex] of [
  ["Settings", "File", /^Settings/i],
  ["Accessibility", "Document", /^Accessibility/i],
  ["Submittal Package", "Automate", /Build Submittal Package/i],
]) {
  await openMenuDialog(menu, regex);
  await auditOpenModal(`${label} (Light)`);
  await closeModal();
}
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: "dark" } }));
});

/* ── 3. 3D Model panel: grouped toolbar, Grid toggle, Section Box sliders ── */
d.check(await d.openPanel("3D Model"), "Opened 3D Model panel");
const m3dPanel = page.locator('[data-testid="model3d-panel"]').first();
await m3dPanel.waitFor({ state: "visible", timeout: 10000 });
const sampleAmbd = {
  version: 2,
  name: "Probe Villa",
  project: { name: "Probe Villa" },
  levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
  types: [],
  elements: [
    {
      id: "beam-struct-1",
      name: "W14x22 Girder",
      category: "beam",
      level: "lvl-1",
      phase: "Structure",
      location: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 6000, y: 2000 } },
      parameters: { thickness: 350, height: 500, baseOffset: 2400 },
    },
    {
      id: "duct-mep-1",
      name: "Main Supply Duct",
      category: "duct",
      level: "lvl-1",
      phase: "MEP Rough-In",
      location: { kind: "line", start: { x: 3000, y: 0 }, end: { x: 3000, y: 4000 } },
      parameters: { thickness: 400, height: 400, baseOffset: 2450 },
    },
  ],
};
await m3dPanel.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "probe-villa.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(sampleAmbd), "utf8"),
});
await page.waitForTimeout(700);

const m3dGroups = await page.locator(".m3d-toolgroup").count();
d.check(m3dGroups === 3, `3D Model toolbar renders 3 grouped sections (got ${m3dGroups})`);

const gridBtn = page.locator('[data-testid="m3d-grid-toggle"]').first();
await gridBtn.waitFor({ state: "visible", timeout: 5000 });
await gridBtn.click();
await page.waitForTimeout(100);
d.check(/\bactive\b/.test((await gridBtn.getAttribute("class")) || ""), "3D Model Grid toggle activates cleanly");

const secBoxBtn = page.locator('[data-testid="m3d-section-box-toggle"]').first();
await secBoxBtn.click();
await page.waitForTimeout(150);
const rangeAccent = await page.locator(".m3d-range").first().evaluate((el) => getComputedStyle(el).accentColor);
d.check(
  rangeAccent !== "" && rangeAccent !== "auto",
  `3D Section Box sliders use themed CSS accent-color (${rangeAccent})`,
);

/* ── 4. Flags panel: Punch metadata layout + inline RFI remove button ────── */
d.check(await d.openPanel("Flags"), "Opened Flags panel");
await page.getByRole("button", { name: /^Punch List/i }).first().click();
await page.waitForTimeout(150);
await page.getByRole("button", { name: /\+ Punch Pin/i }).first().click();
await page.waitForTimeout(150);
const punchLayout = await page.evaluate(() => {
  const card = document.querySelector('[data-testid^="punch-item-"]');
  return {
    hasMetaGrid: !!card?.querySelector(".punch-meta-grid"),
    hasFields: !!card?.querySelector(".punch-fields"),
  };
});
d.check(
  punchLayout.hasMetaGrid && punchLayout.hasFields,
  `Punch card renders structured meta grid and stacked fields (${JSON.stringify(punchLayout)})`,
);

await page.locator('[data-testid="punch-rfi-btn"]').first().click();
await page.waitForTimeout(200);
const rfiHeadInfo = await page.evaluate(() => {
  const row = document.querySelector(".rfi-head-row");
  const span = row?.querySelector("span");
  const btn = row?.querySelector("button");
  if (!row || !span || !btn) return null;
  const sr = span.getBoundingClientRect();
  const br = btn.getBoundingClientRect();
  return { topDelta: Math.abs(Math.round(br.top - sr.top)), sameRow: br.right >= sr.right };
});
d.check(
  !!rfiHeadInfo && rfiHeadInfo.topDelta <= 8 && rfiHeadInfo.sameRow,
  `RFI header keeps × remove button inline at top-right (${JSON.stringify(rfiHeadInfo)})`,
);

/* ── 5. Measurements panel: Reset scale positioned above Assembly BOM ───── */
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore, sceneOf } = await import("/src/state/sceneStore.ts");
  const { history } = await import("/src/engine/commands/history.ts");
  const { AddMarkupCommand } = await import("/src/engine/commands/markupCommands.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  if (!docId) return;
  const sc = sceneOf(useSceneStore.getState(), docId);
  const m = {
    id: "probe-area-0922",
    type: "area",
    page: 0,
    layerId: sc.activeLayerId,
    author: "Probe",
    createdAt: Date.now(),
    subject: "Probe Slab",
    strokeColor: "#1d4ed8",
    fillColor: "#3b82f6",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillOpacity: 0.2,
    lineStyle: "solid",
    points: [
      { x: 100, y: 100 },
      { x: 260, y: 100 },
      { x: 260, y: 220 },
      { x: 100, y: 220 },
    ],
  };
  history.execute(new AddMarkupCommand(docId, m));
  useSceneStore.getState().setSelection(docId, [m.id]);
});
d.check(await d.openPanel("Measurements"), "Opened Measurements panel");
await page.waitForTimeout(200);
const resetOrder = await page.evaluate(() => {
  const resetBtn = [...document.querySelectorAll(".pnl-body button")].find((b) => /Reset scale/i.test(b.textContent || ""));
  const asmSel = document.querySelector('[data-testid="measure-assembly-select"]');
  if (!resetBtn || !asmSel) return null;
  return {
    resetTop: Math.round(resetBtn.getBoundingClientRect().top),
    asmTop: Math.round(asmSel.getBoundingClientRect().top),
  };
});
d.check(
  !!resetOrder && resetOrder.resetTop < resetOrder.asmTop,
  `Measurements Reset scale sits cleanly above Takeoff Assembly (${JSON.stringify(resetOrder)})`,
);

/* ── 6. Huddles presence & guest pill stylesheet contract ───────────────── */
const huddleCssOk = await page.evaluate(() => {
  let detailLeft = false;
  let guestPill = false;
  for (const sheet of document.styleSheets) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const r of rules) {
      if (!(r instanceof CSSStyleRule)) continue;
      if (r.selectorText?.includes(".huddle-row > .huddle-row-detail") && r.style.textAlign === "left") detailLeft = true;
      if (r.selectorText?.includes(".huddle-badge-guest") && r.style.borderRadius === "3px") guestPill = true;
    }
  }
  return { detailLeft, guestPill };
});
d.check(
  huddleCssOk.detailLeft && huddleCssOk.guestPill,
  `Huddles stylesheet enforces left-aligned presence & neutral guest pill (${JSON.stringify(huddleCssOk)})`,
);

process.exit(await d.report("0.9.18 dialogs consistency & screenshot-driven polish"));
