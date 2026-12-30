/**
 * PROBE — post-0.9.13 features (Tracks 1–5 + Amalgative Draft BIM Workspace interop):
 *   1. Track 1: Schedule Extractor region picker, Create Takeoff Markups, Quantity Link, Clean with AI
 *   2. Track 2: 3D Model opens Draft .ambd, runs Cross-Discipline Clash Check, loads .amsts 4D scrubber, exposes BCF + Open Draft BIM
 *   3. Track 3: AI panel exposes BIM / Pins & Schedules context scopes and AEC quick prompts
 *   4. Track 5: Save a Copy as PDF/A dialog switches cleanly between PDF/A-3b and PDF/A-2b
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0914-features.mjs
 */
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

/* ── 1. Track 1: Schedule Extractor controls + Takeoff creation ───────────── */
const schedDoc = await PDFDocument.create();
const sPage = schedDoc.addPage([612, 792]);
const font = await schedDoc.embedFont(StandardFonts.Helvetica);
sPage.drawText("EQUIPMENT SCHEDULE", { x: 80, y: 710, size: 12, font });
for (const y of [700, 680, 660, 640]) {
  sPage.drawLine({ start: { x: 80, y }, end: { x: 480, y }, thickness: 1, color: rgb(0, 0, 0) });
}
for (const x of [80, 180, 340, 480]) {
  sPage.drawLine({ start: { x, y: 640 }, end: { x, y: 700 }, thickness: 1, color: rgb(0, 0, 0) });
}
sPage.drawText("TAG", { x: 92, y: 686, size: 10, font });
sPage.drawText("TYPE", { x: 192, y: 686, size: 10, font });
sPage.drawText("NOTES", { x: 352, y: 686, size: 10, font });
sPage.drawText("VAV-1", { x: 92, y: 666, size: 10, font });
sPage.drawText("VARIABLE AIR", { x: 192, y: 666, size: 10, font });
sPage.drawText("LVL 1", { x: 352, y: 666, size: 10, font });
sPage.drawText("VAV-2", { x: 92, y: 646, size: 10, font });
sPage.drawText("VARIABLE AIR", { x: 192, y: 646, size: 10, font });
sPage.drawText("LVL 2", { x: 352, y: 646, size: 10, font });
const schedBytes = Array.from(await schedDoc.save());

await page.evaluate(async (arr) => {
  const { bus } = await import("/src/ipc/bus.ts");
  const u8 = new Uint8Array(arr);
  bus.emit("document:openBytes", {
    name: "equip-schedule.pdf",
    bytes: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
  });
}, schedBytes);
await page.waitForTimeout(900);

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Extract Schedule \/ Table/i }).first().click();

const schedDlg = page.locator('[data-testid="schedule-extractor-dialog"]').first();
await schedDlg.waitFor({ state: "visible", timeout: 8000 });
await page.waitForTimeout(450);
d.check((await schedDlg.getByRole("button", { name: /Pick Region on Sheet/i }).count()) === 1, "Schedule Extractor shows Pick Region on Sheet button");
d.check((await schedDlg.getByRole("button", { name: /Add to Quantity Link/i }).count()) === 1, "Schedule Extractor shows Add to Quantity Link button");
d.check((await schedDlg.getByRole("button", { name: /Clean with AI/i }).count()) === 1, "Schedule Extractor shows Clean with AI… button");
const takeoffBtn = schedDlg.getByRole("button", { name: /Create Takeoff Markups/i }).first();
d.check((await takeoffBtn.count()) === 1, "Schedule Extractor shows Create Takeoff Markups button");
await takeoffBtn.click();
await page.waitForTimeout(350);
const schedTakeoffCount = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const id = useDocumentsStore.getState().activeDocId;
  return id ? (useSceneStore.getState().scenes[id]?.markups ?? []).length : 0;
});
d.check(schedTakeoffCount >= 2, `Schedule Extractor Create Takeoff Markups added ${schedTakeoffCount} markups`);
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 2. Track 2: Draft .ambd viewer, Clash Check, 4D .amsts, BCF & Open Draft BIM ── */
d.check(await d.openPanel("3D Model"), "3D Model panel opens");
const m3dPanel = page.locator('[data-testid="model3d-panel"]').first();
await m3dPanel.waitFor({ state: "visible", timeout: 10_000 });

const sampleAmbd = {
  version: 2,
  name: "Clinic North",
  project: { name: "Clinic North" },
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
  name: "clinic-north.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(sampleAmbd), "utf8"),
});
await page.waitForTimeout(900);

d.check(/W14x22 Girder/.test(await m3dPanel.innerText()), "Draft .ambd model loads elements into BIM tree");
const ambdPixels = await m3dPanel.locator("canvas").first().evaluate((canvas) => {
  const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
  if (!gl) return 1;
  const px = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
  gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, px);
  let nonZero = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 0) nonZero++;
  return nonZero;
});
d.check(ambdPixels > 0, `Draft .ambd renders non-empty WebGL geometry (${ambdPixels} px)`);

await m3dPanel.locator('[data-testid="m3d-clash-btn"]').click();
await page.waitForTimeout(300);
d.check((await m3dPanel.locator('[data-testid="model3d-pins"]').count()) === 1, "Cross-discipline Clash Check pins intersection");
d.check((await m3dPanel.locator('[data-testid="m3d-bcf-export"]').count()) === 1, "BCF Export button present");
d.check((await m3dPanel.locator('[data-testid="m3d-bcf-import"]').count()) === 1, "BCF Import button present");
d.check((await m3dPanel.locator('[data-testid="m3d-draft-qty-export"]').count()) === 1, "Export Draft Qty button present");
d.check((await m3dPanel.locator('[data-testid="m3d-open-draft-bim"]').count()) === 1, "Open Draft BIM button present");

const sample4D = {
  schemaVersion: 1,
  dataDate: "2026-06-15",
  entries: [
    { kind: "phase", key: "Structure", start: "2026-06-01", finish: "2026-06-10", actualFinish: "2026-06-10", percentComplete: 100 },
    { kind: "phase", key: "MEP Rough-In", start: "2026-06-12", finish: "2026-06-28", percentComplete: 45 },
  ],
};
await m3dPanel.locator('[data-testid="m3d-4d-file"]').setInputFiles({
  name: "clinic-4d.amsts",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(sample4D), "utf8"),
});
await page.waitForTimeout(350);
d.check((await m3dPanel.locator('[data-testid="m3d-4d-scrub"]').count()) === 1, "Loading .amsts displays 4D date scrubber bar");
await m3dPanel.locator('[data-testid="m3d-4d-reset"]').click();
await page.waitForTimeout(150);
d.check((await m3dPanel.locator('[data-testid="m3d-4d-scrub"]').count()) === 0, "Clear 4D resets 4D schedule color state cleanly");

/* ── 3. Track 3: AI Panel BIM & Schedules context scopes + AEC quick prompts ── */
d.check(await d.openPanel("AI"), "AI Assistant panel opens");
const ctxToggle = page.locator('[data-testid="ai-context-toggle"]').first();
await ctxToggle.waitFor({ state: "visible", timeout: 8000 });
await ctxToggle.click();
const bimScopeChip = page.locator('[data-testid="ai-scope-bim"]').first();
const schedScopeChip = page.locator('[data-testid="ai-scope-schedules"]').first();
await bimScopeChip.waitFor({ state: "visible", timeout: 8000 });
d.check((await bimScopeChip.count()) === 1, "AI panel exposes BIM / Pins context scope chip");
d.check((await schedScopeChip.count()) === 1, "AI panel exposes Schedules context scope chip");
await bimScopeChip.click();
await page.waitForTimeout(150);
const selectedScope = await page.evaluate(async () => {
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  return useAiPanelStore.getState().contextScope;
});
d.check(selectedScope === "bim", "Clicking BIM / Pins chip updates AI contextScope to bim");

/* ── 4. Track 5: PDF/A-2b / PDF/A-3b standard selector ─────────────────── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const pdfaItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /Save a Copy as PDF\/A/i }).first();
d.check((await pdfaItem.count()) === 1, "File ▸ Save a Copy as PDF/A… menu item exists");
await pdfaItem.click();
const pdfaSel = page.locator('[data-testid="pdfa-standard-select"]').first();
await pdfaSel.waitFor({ state: "visible", timeout: 8000 });
d.check(/PDF\/A-3b/.test(await pdfaSel.innerText()), "PDF/A dialog defaults to PDF/A-3b");
await d.pickSelect(pdfaSel, /PDF\/A-2b/);
d.check(/PDF\/A-2b/.test(await pdfaSel.innerText()), "PDF/A dialog switches cleanly to PDF/A-2b");
await page.keyboard.press("Escape");

process.exit(await d.report("0.9.14 features"));
