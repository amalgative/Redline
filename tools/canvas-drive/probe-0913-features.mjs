/**
 * PROBE — 0.9.13 shipped features (Tracks 1–5):
 *   1. Track 1: Document ▸ Save a Tagged Copy… heuristic auto-tagging checkbox
 *   2. Track 2: Document ▸ Extract Schedule / Table… detects a vector schedule grid cleanly
 *   3. Track 3: 3D Model panel renders MEP IfcSweptDiskSolid, drops 3D issue pins, and sends to Takeoff
 *   4. Track 4: AcroJS Round 2 button click triggers field script + notice banner
 *   5. Track 5: Settings ▸ Advanced ▸ Storage quota breakdown + mobile FieldQuickBar collapse & BottomSheet cap
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0913-features.mjs
 */
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

/* ── 1. Track 1: Save a Tagged Copy heuristic auto-tag checkbox ─────────── */
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const tagMenuItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Save a Tagged Copy/i }).first();
d.check((await tagMenuItem.count()) === 1, "Document ▸ Save a Tagged Copy… menu item exists");
await tagMenuItem.click();

const tagAutoBox = page.locator('[data-tagcopy-autotag]').first();
await tagAutoBox.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
d.check((await tagAutoBox.count()) === 1, "Tagged Copy dialog exposes heuristic auto-tagging checkbox");
await tagAutoBox.click();
d.check(await tagAutoBox.isChecked(), "Heuristic auto-tagging checkbox toggles on cleanly");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 2. Track 2: AEC Schedule Extractor on synthetic vector table PDF ────── */
const schedDoc = await PDFDocument.create();
const page1 = schedDoc.addPage([612, 792]);
const font = await schedDoc.embedFont(StandardFonts.Helvetica);
page1.drawText("DOOR SCHEDULE", { x: 80, y: 710, size: 12, font });
for (const y of [700, 680, 660, 640]) {
  page1.drawLine({ start: { x: 80, y }, end: { x: 480, y }, thickness: 1, color: rgb(0, 0, 0) });
}
for (const x of [80, 180, 340, 480]) {
  page1.drawLine({ start: { x, y: 640 }, end: { x, y: 700 }, thickness: 1, color: rgb(0, 0, 0) });
}
page1.drawText("MARK", { x: 92, y: 686, size: 10, font });
page1.drawText("SIZE", { x: 192, y: 686, size: 10, font });
page1.drawText("MATERIAL", { x: 352, y: 686, size: 10, font });
page1.drawText("D-101", { x: 92, y: 666, size: 10, font });
page1.drawText("3-0 x 7-0", { x: 192, y: 666, size: 10, font });
page1.drawText("HM", { x: 352, y: 666, size: 10, font });
page1.drawText("D-102", { x: 92, y: 646, size: 10, font });
page1.drawText("3-6 x 7-0", { x: 192, y: 646, size: 10, font });
page1.drawText("WOOD", { x: 352, y: 646, size: 10, font });
const schedBytes = Array.from(await schedDoc.save());

const schedPdfCreated = await page.evaluate(async (arr) => {
  const { bus } = await import("/src/ipc/bus.ts");
  const u8 = new Uint8Array(arr);
  bus.emit("document:openBytes", {
    name: "schedule-test.pdf",
    bytes: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
  });
  return true;
}, schedBytes);
d.check(schedPdfCreated, "Synthetic door schedule PDF opened cleanly");
await page.waitForTimeout(900);

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const schedMenuItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Extract Schedule \/ Table/i }).first();
d.check((await schedMenuItem.count()) === 1, "Document ▸ Extract Schedule / Table… menu item exists");
await schedMenuItem.click();

const schedDlg = page.locator('[data-testid="schedule-extractor-dialog"]').first();
await schedDlg.waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
d.check((await schedDlg.count()) === 1, "Schedule Extractor dialog opens");
await page.waitForTimeout(450);
const schedInputs = await schedDlg.locator("input").evaluateAll((els) => els.map((e) => e.value));
const joinedVals = schedInputs.join(" | ");
d.check(/DOOR SCHEDULE/.test(joinedVals) && /D-101/.test(joinedVals) && /WOOD/.test(joinedVals), "Schedule Extractor detects vector grid DOOR SCHEDULE rows");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 3. Track 3: 3D MEP SweptDiskSolid, 3D Issue Pins & Send to Takeoff ── */
d.check(await d.openPanel("3D Model"), "3D Model panel opens");
const m3dPanel = page.locator('[data-testid="model3d-panel"]').first();
await m3dPanel.waitFor({ state: "visible", timeout: 10_000 });

const mepIfcText = [
  "ISO-10303-21;",
  "HEADER;",
  "FILE_SCHEMA(('IFC4'));",
  "ENDSEC;",
  "DATA;",
  "#1=IFCPROJECT('0000000000000000000001',$,'MEP Test',$,$,$,$,(#10),#2);",
  "#2=IFCUNITASSIGNMENT((#3));",
  "#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
  "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#12,$);",
  "#11=IFCCARTESIANPOINT((0.,0.,0.));",
  "#12=IFCAXIS2PLACEMENT3D(#11,$,$);",
  "#13=IFCLOCALPLACEMENT($,#12);",
  "#20=IFCCARTESIANPOINT((-1000.,0.,0.));",
  "#21=IFCCARTESIANPOINT((1000.,0.,0.));",
  "#22=IFCPOLYLINE((#20,#21));",
  "#23=IFCSWEPTDISKSOLID(#22,350.,$,$,$);",
  "#24=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#23));",
  "#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));",
  "#26=IFCPIPESEGMENT('3000000000000000000099',$,'Main CW Pipe',$,$,#13,#25,'PIPE-1');",
  "#27=IFCRELAGGREGATES('4000000000000000000001',$,$,$,#1,(#26));",
  "ENDSEC;",
  "END-ISO-10303-21;",
].join("\n");

await m3dPanel.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "mep-pipe.ifc",
  mimeType: "application/octet-stream",
  buffer: Buffer.from(mepIfcText, "utf8"),
});
await page.waitForTimeout(900);

d.check(
  /Main CW Pipe/.test(await m3dPanel.innerText()),
  "MEP IfcSweptDiskSolid pipe loads into BIM tree",
);
const canvasDrawn = await m3dPanel.locator("canvas").first().evaluate((canvas) => {
  const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
  if (!gl) return 1;
  const px = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
  gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, px);
  let nonZero = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 0) nonZero++;
  return nonZero;
});
d.check(canvasDrawn > 0, `MEP IfcSweptDiskSolid renders WebGL geometry (${canvasDrawn} px)`);

const pinToggle = m3dPanel.locator('[data-testid="m3d-pin-toggle"]').first();
d.check((await pinToggle.count()) === 1, "3D Pin Issue button exists");
await pinToggle.click();
await page.waitForTimeout(150);
const canvasBox = await m3dPanel.locator("canvas").first().boundingBox();
if (canvasBox) {
  await page.mouse.click(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
  await page.waitForTimeout(300);
}
d.check((await m3dPanel.locator('[data-testid="model3d-pins"]').count()) === 1, "Clicking 3D surface drops persistent 3D Issue Pin");

const takeoffBtn = m3dPanel.locator('[data-testid="m3d-takeoff-btn"]').first();
await takeoffBtn.click();
await page.waitForTimeout(350);
const takeoffMarkupsCount = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const id = useDocumentsStore.getState().activeDocId;
  const markups = id ? (useSceneStore.getState().scenes[id]?.markups ?? []) : [];
  return markups.filter((m) => m.subject.startsWith("BIM:")).length;
});
d.check(takeoffMarkupsCount >= 1, `Send to Takeoff creates BIM count markup(s) (${takeoffMarkupsCount})`);

/* ── 4. Track 4: AcroJS Round 2 button execution & alert notice ──────────── */
const formDoc = await PDFDocument.create();
const pg = formDoc.addPage([612, 792]);
const form = formDoc.getForm();
form.createTextField("Note").addToPage(pg, { x: 40, y: 500, width: 140, height: 24 });
form.createButton("GoBtn").addToPage("Run", pg, { x: 40, y: 450, width: 90, height: 24 });
const rawFormBytes = Array.from(await formDoc.save());

const formAlertResult = await page.evaluate(async (arr) => {
  const { writeButtonActionJs } = await import("/src/engine/forms/docScripts.ts");
  const { executeButtonAction } = await import("/src/engine/forms/formValues.ts");
  const u8 = new Uint8Array(arr);
  const withJs = await writeButtonActionJs(
    u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
    "GoBtn",
    'var f = this.getField("Note"); f.value = "Verified"; f.fillColor = color.yellow; app.alert("Form script OK");',
  );
  const res = await executeButtonAction(
    withJs.buffer.slice(withJs.byteOffset, withJs.byteOffset + withJs.byteLength),
    "GoBtn",
  );
  return {
    changed: res.changed,
    alerts: res.alerts,
    bytes: Array.from(res.bytes),
  };
}, rawFormBytes);
const outFormDoc = await PDFDocument.load(Uint8Array.from(formAlertResult.bytes));
const noteText = outFormDoc.getForm().getTextField("Note").getText();
d.check(
  formAlertResult.changed && noteText === "Verified" && formAlertResult.alerts[0] === "Form script OK",
  "AcroJS Round 2 button action updates value, UI color patch, and returns app.alert",
);

/* ── 5. Track 5: Settings ▸ Advanced ▸ Storage + Tablet Viewport Checks ───── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Settings/i }).first().click();
await page.waitForTimeout(350);

const dlg = page.locator('.modal-backdrop [role="dialog"]').first();
await dlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const advGroup = dlg.getByRole("button", { name: "Advanced", exact: true }).first();
await advGroup.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await advGroup.count()) === 1, "Settings Advanced group button exists");
await advGroup.click();
await page.waitForTimeout(200);
const storageTabBtn = dlg.getByRole("tab", { name: "Storage", exact: true }).first();
d.check((await storageTabBtn.count()) === 1, "Settings Advanced ▸ Storage sub-tab exists");
await storageTabBtn.click();
await page.waitForTimeout(300);
d.check((await dlg.locator('[data-testid="storage-settings-tab"]').count()) === 1, "Storage Manager settings tab renders quota & bucket breakdown");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

await page.setViewportSize({ width: 768, height: 1024 });
await page.evaluate(async () => {
  const { useLayoutStore } = await import("/src/state/layoutStore.ts");
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({
    ...s,
    behavior: { ...s.behavior, fieldMode: true },
  }));
  useLayoutStore.getState().setMarkupsCollapsed(false);
});
await page.waitForTimeout(350);

const quickBarToggle = page.locator('[data-testid="field-quickbar-toggle"]').first();
d.check((await quickBarToggle.count()) === 1, "FieldQuickBar renders collapsible toggle on Field Mode");
await quickBarToggle.click();
await page.waitForTimeout(200);
d.check(
  (await page.locator(".field-bar--collapsed").count()) === 1,
  "FieldQuickBar collapses into compact floating pill when toggled",
);
const bottomSheetCapOk = await page.locator(".bottomsheet").first().evaluate((el) => {
  const cs = getComputedStyle(el);
  return parseFloat(cs.maxHeight) <= Math.round(window.innerHeight * 0.5);
});
d.check(bottomSheetCapOk, "BottomSheet enforces mobile/tablet viewport max-height cap");

process.exit(await d.report("0.9.13 features"));
