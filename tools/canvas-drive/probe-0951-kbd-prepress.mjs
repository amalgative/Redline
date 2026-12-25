/**
 * Live Playwright E2E probe (`probe-0951-kbd-prepress.mjs`):
 *   - ContextMenu keyboard navigation: ArrowDown/ArrowUp/.ctx-focused highlight,
 *     ArrowRight opens fly-out submenu, ArrowLeft closes submenu, Escape closes root.
 *   - MarkupsListPanel `F2` inline rename on a selected markup.
 *   - CustomStampDialog QR Code tab (`stamp-tab-qr`) saves a vector SVG QR stamp
 *     into My Stamps (`settings.customTools`).
 *   - Conductor actions: `prepress.setOverlays`, `accessibility.audit`, `accessibility.saveTaggedCopy`.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0951-kbd-prepress.mjs
 */
import { open } from "./drive.mjs";

const d = await open({ expandMarkups: true });
const { page } = d;
await page.waitForTimeout(350);

// 1. Seed a sample markup so both Markups List F2 and ContextMenu submenu have a target.
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  useSceneStore.getState().addMarkup(docId, {
    id: "probe-0951-rect",
    page: 0,
    createdAt: Date.now(),
    author: "QA",
    type: "rectangle",
    subject: "Probe Rect",
    x: 120,
    y: 120,
    width: 140,
    height: 80,
    strokeColor: "#2563eb",
    fillColor: "#bfdbfe",
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    strokeWidth: 2,
    layerId: null,
    comments: "",
    status: "",
    checked: false,
    locked: false,
    hidden: false,
  });
});
await page.waitForTimeout(300);

// 2. ContextMenu keyboard navigation on the Markups List row.
const row = page.locator(".mk-list tbody tr[data-markup-id]").first();
await row.click();
await page.waitForTimeout(150);
await row.click({ button: "right" });
await page.waitForTimeout(200);

const menu = page.locator('.context-menu[role="menu"]').first();
d.check(await menu.isVisible(), "ContextMenu opened on Markups List row");

await page.keyboard.press("ArrowDown");
await page.waitForTimeout(100);
const focusedCount1 = await menu.locator(".uisel-option.ctx-focused").count();
d.check(focusedCount1 === 1, `ArrowDown focuses first enabled menu item (.ctx-focused count=${focusedCount1})`);

// Walk down until we land on a submenu parent (Order / Set Status / Move to Layer / etc.).
let openedSub = false;
for (let i = 0; i < 16; i++) {
  const isParent = await menu.locator(".uisel-option.ctx-focused.ctx-parent").count();
  if (isParent > 0) {
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(150);
    openedSub = await page.locator(".context-submenu").isVisible();
    break;
  }
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(40);
}
d.check(openedSub, "ArrowRight opens fly-out submenu on focused parent item");

await page.keyboard.press("ArrowLeft");
await page.waitForTimeout(120);
d.check(!(await page.locator(".context-submenu").isVisible()), "ArrowLeft closes fly-out submenu while keeping root open");
d.check(await menu.isVisible(), "Root ContextMenu remains open after ArrowLeft");

await page.keyboard.press("Escape");
await page.waitForTimeout(120);
d.check(!(await menu.isVisible()), "Escape closes root ContextMenu");

// 3. Markups List F2 inline rename.
await row.click();
await page.waitForTimeout(120);
await page.locator(".mk-list").focus();
await page.keyboard.press("F2");
await page.waitForTimeout(150);
const editInput = page.locator(".mk-list tbody input").first();
d.check(await editInput.isVisible(), "F2 opens inline Subject rename input in Markups List");
await editInput.fill("Renamed Via F2");
await editInput.press("Enter");
await page.waitForTimeout(200);
const rowText = await row.textContent();
d.check(Boolean(rowText?.includes("Renamed Via F2")), `F2 rename committed ("${rowText?.slice(0, 60)}")`);

// 4. CustomStampDialog QR Code tab saves a QR stamp into settings.customTools.
await page.evaluate(async () => {
  const { bus } = await import("/src/ipc/bus.ts");
  bus.emit("panel:open", { id: "stamp-collection" });
});
await page.waitForTimeout(450);
await page.getByRole("button", { name: /Create Stamp|New Stamp/i }).first().click();
await page.waitForTimeout(250);
await page.getByTestId("stamp-tab-qr").click();
await page.waitForTimeout(150);
await page.getByTestId("stamp-qr-name").fill("Sheet A-101 QR");
await page.getByTestId("stamp-qr-payload").fill("https://redline.amalgative.com/s/A-101");
await page.getByTestId("stamp-qr-caption").fill("A-101");
await page.waitForTimeout(150);
const previewSrc = await page.locator('[role="dialog"] img[alt="QR code stamp preview"]').getAttribute("src");
d.check(Boolean(previewSrc?.startsWith("data:image/svg+xml")), "QR stamp live SVG preview rendered");
await page.getByRole("button", { name: /Save & Place/i }).click();
await page.waitForTimeout(250);
const hasQrTool = await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  return useSettingsStore.getState().settings.customTools.some((t) => t.name === "Sheet A-101 QR");
});
d.check(hasQrTool, "QR Code stamp persisted to settings.customTools");

// 5. Conductor actions: prepress.setOverlays, accessibility.audit, accessibility.saveTaggedCopy.
const results = await page.evaluate(async () => {
  const { conductor } = await import("/src/engine/conductor/conductor.ts");
  const ov = await conductor.dispatch("prepress.setOverlays", {
    tacEnabled: true,
    tacLimitPct: 270,
    trapEnabled: true,
    trapThresholdPct: 80,
  });
  const reset = await conductor.dispatch("prepress.setOverlays", {
    tacEnabled: false,
    trapEnabled: false,
  });
  const audit = await conductor.dispatch("accessibility.audit", {});
  const tagged = await conductor.dispatch("accessibility.saveTaggedCopy", {
    lang: "en-US",
    title: "Probe Tagged Sheet",
    exposeTextRuns: true,
  });
  return { ov, reset, audit, tagged };
});

d.check(
  results.ov.ok && results.ov.result.tacOverlay.enabled === true && results.ov.result.trapOverlay.enabled === true,
  `prepress.setOverlays enabled both live overlays (${JSON.stringify(results.ov.ok ? results.ov.result : results.ov)})`,
);
d.check(
  results.reset.ok && results.reset.result.tacOverlay.enabled === false,
  "prepress.setOverlays resets live overlays cleanly",
);
d.check(
  results.audit.ok && typeof results.audit.result.uaIssueCount === "number",
  `accessibility.audit succeeded (${JSON.stringify(results.audit.ok ? { pages: results.audit.result.pages, uaIssueCount: results.audit.result.uaIssueCount } : results.audit)})`,
);
d.check(
  results.tagged.ok && results.tagged.result.ok === true && results.tagged.result.byteLength > 0,
  `accessibility.saveTaggedCopy succeeded (${JSON.stringify(results.tagged.ok ? results.tagged.result : results.tagged)})`,
);

d.report("Post-0.9.37 E2E — ContextMenu Keyboard Nav, F2 Rename, QR Stamp & Conductor Actions");
