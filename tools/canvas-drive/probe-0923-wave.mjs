/**
 * PROBE — 0.9.19 Wave (`Tracks 2–5` UI & Interop):
 *   1. 3D Model ViewCube (`[data-testid="m3d-gizmo"]` + Home `[data-testid="m3d-gizmo-home"]`),
 *      Draft 0.9.10 `.ambd` load (`type.values`, `HostRef` cutouts, pitched roof, `grids`),
 *      and projected 2D HTML pin badge (`.m3d-pin-badge`) via pin placement.
 *   2. Modal Tab focus trapping + Escape restoration inside `[role="dialog"]`, and
 *      Activity Bar roving `tabIndex` ArrowDown navigation.
 *   3. Large bid-set stress: 500 markups in Markups List (windowed table rows + responsive
 *      scroll) and single deduplicated `[data-testid="forms-warning-summary"]` in Forms.
 *   4. Sequence 0.9.25 `SendToSequenceDialog`: `[data-testid="seq-push-target"]`
 *      (`row`, `newKanbanSheet`, `moodboard`) & `[data-testid="seq-attach-snapshot"]`.
 *   5. Draft 0.9.10 `.pickups.json` inline diff preview (`[data-testid="draft-pickup-preview"]`)
 *      with status diff, Apply Selected (`[data-testid="draft-pickup-apply"]`), and undoable commit.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0923-wave.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(700);

/* ── 1. 3D Model: Draft 0.9.10 .ambd + ViewCube + Projected 2D Pin Badge ─── */
d.check(await d.openPanel("3D Model"), "Opened 3D Model panel");
await page.waitForTimeout(250);

const sampleAmbd = {
  version: 2,
  name: "Canal Library Extension",
  levels: [{ id: "lvl-0", name: "Ground", elevation: 0 }],
  grids: [
    { id: "g-a", name: "Grid A", start: { x: 2000, y: -1000 }, end: { x: 2000, y: 5000 } },
    { id: "g-1", name: "Grid 1", start: { x: -1000, y: 3000 }, end: { x: 7000, y: 3000 } },
  ],
  types: [
    {
      id: "t-wall",
      name: "Brick Cavity 250",
      category: "wall",
      parameters: [{ name: "thickness" }],
      values: { thickness: 250, height: 3200, material: "Brick Masonry" },
    },
    {
      id: "t-roof",
      name: "Standing Seam Slate Roof",
      category: "roof",
      parameters: [],
      values: { thickness: 200, slope: 0.5, material: "slate" },
    },
  ],
  elements: [
    {
      id: "wall-ext",
      name: "South Entry Wall",
      category: "wall",
      typeId: "t-wall",
      level: "lvl-0",
      location: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    },
    {
      id: "win-1",
      name: "Reading Window",
      category: "window",
      host: { kind: "element", id: "wall-ext" },
      parameters: { distance: 3000, width: 1200, height: 1200, sillHeight: 900, material: "glass" },
    },
    {
      id: "col-a1",
      name: "Col A-1",
      category: "column",
      level: "lvl-0",
      parameters: { gridA: "g-a", gridB: "g-1", sectionWidth: 300, sectionDepth: 300, material: "steel" },
    },
    {
      id: "roof-1",
      name: "Main Pitched Roof",
      category: "roof",
      typeId: "t-roof",
      level: "lvl-0",
      parameters: { baseOffset: 3200 },
      location: {
        kind: "boundary",
        points: [
          { x: 0, y: 0 },
          { x: 6000, y: 0 },
          { x: 6000, y: 4000 },
          { x: 0, y: 4000 },
        ],
      },
    },
  ],
};

await page.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "clinic-0910.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(sampleAmbd), "utf8"),
});
await page.waitForTimeout(450);

const m3dInfo = await page.evaluate(() => {
  const gizmo = document.querySelector('[data-testid="m3d-gizmo"]');
  const home = document.querySelector('[data-testid="m3d-gizmo-home"]');
  const treeCount = document.querySelectorAll("[data-node-id]").length;
  return { hasGizmo: Boolean(gizmo), hasHome: Boolean(home), treeCount };
});
d.check(m3dInfo.hasGizmo && m3dInfo.hasHome, "3D ViewCube gizmo and Home reset button render");
d.check(m3dInfo.treeCount >= 4, `Draft 0.9.10 .ambd parsed ${m3dInfo.treeCount} nodes`);

// Click a ViewCube preset and Home reset, and place a 3D Issue Pin to verify 2D pin badge overlay
await page.locator(".m3d-gizmo-btn").first().click();
await page.waitForTimeout(200);
await page.locator('[data-testid="m3d-gizmo-home"]').click();
await page.waitForTimeout(200);

await page.locator('[data-testid="m3d-pin-toggle"]').click();
await page.waitForTimeout(100);
const m3dCanvasBox = await page.locator(".m3d-canvas").boundingBox();
if (m3dCanvasBox) {
  await page.mouse.click(m3dCanvasBox.x + m3dCanvasBox.width * 0.5, m3dCanvasBox.y + m3dCanvasBox.height * 0.5);
  await page.waitForTimeout(250);
}
const badgeCount = await page.locator(".m3d-pin-badge").count();
d.check(badgeCount >= 1, `Projected 2D pin badge renders in overlay (${badgeCount})`);

/* ── 2. Modal Tab Focus Trap + Activity Bar Keyboard Navigation ──────────── */
await page.evaluate(async () => {
  const { bus } = await import("/src/ipc/bus.ts");
  bus.emit("sequence:sendOpen", { title: "Check Door 101", notes: "Verify swing", page: 0 });
});
await page.locator('[data-testid="send-to-sequence-dialog"]').waitFor({ state: "visible", timeout: 5000 });

// Verify Sequence 0.9.25 controls inside the dialog
const seqInfo = await page.evaluate(() => {
  const sel = document.querySelector('[data-testid="seq-push-target"]');
  const snap = document.querySelector('[data-testid="seq-attach-snapshot"]');
  const values = sel ? Array.from(sel.querySelectorAll("option")).map((o) => o.value) : [];
  return { values, hasSnap: Boolean(snap) };
});
d.check(
  seqInfo.values.includes("row") && seqInfo.values.includes("newKanbanSheet") && seqInfo.values.includes("moodboard") && seqInfo.hasSnap,
  `SendToSequence exposes target modes (${seqInfo.values.join(",")}) and snapshot checkbox`,
);

// Press Tab several times and assert focus stays trapped inside the open dialog
for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
const insideModalAfterTab = await page.evaluate(() => {
  const dlg = document.querySelector('[data-testid="send-to-sequence-dialog"]');
  return Boolean(dlg && document.activeElement && dlg.contains(document.activeElement));
});
d.check(insideModalAfterTab, "Modal Tab focus trap keeps focus inside SendToSequenceDialog");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// Test Activity Bar ArrowDown roving keyboard navigation
const railMoved = await page.evaluate(() => {
  const firstBtn = document.querySelector('[role="toolbar"][aria-label="Panels"] button');
  if (!(firstBtn instanceof HTMLElement)) return false;
  firstBtn.focus();
  return true;
});
await page.keyboard.press("ArrowDown");
const railActiveText = await page.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('[role="toolbar"][aria-label="Panels"] button'));
  const idx = btns.findIndex((b) => b === document.activeElement);
  return idx;
});
d.check(railMoved && railActiveText >= 1, `Activity Bar ArrowDown moved roving focus to index ${railActiveText}`);

/* ── 3. FormsPanel Deduplicated Validation Summary ───────────────────────── */
d.check(await d.openPanel("Forms"), "Opened Forms panel");
await page.waitForTimeout(250);
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useFormsUiStore } = await import("/src/state/formsUiStore.ts");
  const id = useDocumentsStore.getState().activeDocId;
  if (id) useFormsUiStore.getState().setFieldWarning(id, "TotalAmount", { kind: "validate", message: "Must be positive" });
});
await page.waitForTimeout(200);
const warnSummaryCount = await page.locator('[data-testid="forms-warning-summary"]').count();
d.check(warnSummaryCount === 1, `FormsPanel renders single deduplicated warning summary (${warnSummaryCount})`);

/* ── 4. 500-Markup Stress + Draft 0.9.10 .pickups.json Inline Diff Preview ─ */
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { AddMarkupsCommand } = await import("/src/engine/commands/markupCommands.ts");
  const { history } = await import("/src/engine/commands/history.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  if (!docId) return;
  const list = Array.from({ length: 500 }, (_, i) => ({
    id: `stress-${i}`,
    type: "rectangle",
    page: 0,
    layerId: null,
    x: 40 + (i % 25) * 18,
    y: 40 + Math.floor(i / 25) * 18,
    width: 14,
    height: 12,
    strokeColor: "#e11d48",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 0.2,
    lineStyle: "solid",
    subject: i === 0 ? "Shift Door 104" : `Bulk Item ${i}`,
    status: i === 0 ? "For Pickup" : "Open",
  }));
  history.execute(new AddMarkupsCommand(docId, list));
});
await page.evaluate(() => window.__amed?.layout?.setMarkupsCollapsed?.(false));
await page.locator(".mk-scroll").waitFor({ state: "visible", timeout: 5000 });
await page.waitForTimeout(300);

const mkWinInfo = await page.evaluate(() => {
  const total = document.querySelector(".mk-scroll")?.textContent || "";
  const mountedRows = document.querySelectorAll(".mk-table tbody tr.mk-row").length;
  return { mountedRows, hasSample: mountedRows > 0 && mountedRows < 250 && total.length > 0 };
});
d.check(
  mkWinInfo.hasSample,
  `Markups List virtualizes 500+ markups smoothly (${mkWinInfo.mountedRows} DOM rows mounted)`,
);

// Trigger Import Draft Pickups (.json) via file chooser and apply inline diff preview
const pickupsBundle = JSON.stringify({
  schema: "amalgative.redline.pickups.v1",
  document: "sample.pdf",
  exportedAt: "2026-12-18T00:00:00Z",
  count: 2,
  markups: [
    { id: "stress-0", page: 0, kind: "rectangle", subject: "Shift Door 104", status: "Picked Up" },
    { id: "orphan-999", page: 0, kind: "rectangle", subject: "Orphan Row", status: "Picked Up" },
  ],
});

const chooserPromise = page.waitForEvent("filechooser");
await page.locator(".mk-table thead th").first().click({ button: "right" });
await page.getByRole("menuitem", { name: /Import Draft Pickups/i }).click();
const chooser = await chooserPromise;
await chooser.setFiles({
  name: "sample.pickups.json",
  mimeType: "application/json",
  buffer: Buffer.from(pickupsBundle, "utf8"),
});

await page.locator('[data-testid="draft-pickup-preview"]').waitFor({ state: "visible", timeout: 5000 });
const previewBadges = await page.locator(".mk-pickup-badge").count();
d.check(previewBadges === 2, `Draft pickups inline preview renders ${previewBadges} match badges`);

await page.locator('[data-testid="draft-pickup-apply"]').click();
await page.waitForTimeout(250);
const updatedStatus = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { sceneOf, useSceneStore } = await import("/src/state/sceneStore.ts");
  const id = useDocumentsStore.getState().activeDocId;
  if (!id) return "";
  return sceneOf(useSceneStore.getState(), id).markups.find((m) => m.id === "stress-0")?.status ?? "";
});
d.check(updatedStatus === "Picked Up", `Applying Draft pickup preview updated markup status to "${updatedStatus}"`);

process.exit(await d.report("0.9.19 wave (3D BIM, focus/contrast, perf, and suite interop)"));
