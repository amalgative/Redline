/**
 * PROBE — Tracks 2–5 post-0.9.14 feature wave:
 *   1. Track 2: CSI MasterFormat Pack loader (`asm-csi-pack-select`, `asm-load-csi-btn`) & Set Bid Summary (.xlsx/.pdf) menu items
 *   2. Track 3: Flags Punch List CSV Export/Import (`punch-export-csv`, `punch-import-csv`) & Field RFI Builder (`punch-rfi-btn`)
 *   3. Track 4: 3D->2D Section Cut Projection (`m3d-project-cut-2d`), .ambd BIM Revision Diff (`m3d-ambd-diff-btn`, `m3d-ambd-diff-file`, `m3d-ambd-diff-summary`), & Unified Project Hub Inbox (`collab-hub-inbox`)
 *   4. Track 5: Action Wizard visual step editor (`macro-add-step-select`, `macro-add-step-btn`, `macro-step-edit-0`), Interactive /StructTreeRoot Tag Tree Inspector (`a11y-tag-tree`, `a11y-tag-role-1`, `a11y-apply-tags`), & live `es` Settings/Batch i18n
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0918-features.mjs
 */
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

/* ── 1. Track 2: CSI MasterFormat Pack loader & Set Bid Summary items ───── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Settings/i }).first().click();
const settingsDlg = page.getByRole("dialog", { name: "Settings" }).first();
await settingsDlg.waitFor({ state: "visible", timeout: 5000 });
await settingsDlg.getByRole("button", { name: "Tools", exact: true }).click();
await page.waitForTimeout(200);
await settingsDlg.getByRole("tab", { name: "Assemblies", exact: true }).click();

const csiSelect = settingsDlg.locator('[data-testid="asm-csi-pack-select"] button').first();
const csiBtn = settingsDlg.locator('[data-testid="asm-load-csi-btn"]').first();
await csiSelect.waitFor({ state: "visible", timeout: 5000 });
await csiSelect.click();
await page.locator(".uisel-popup .uisel-option", { hasText: /Div 03/i }).first().click();
await csiBtn.click();
await page.waitForTimeout(250);
const settingsTextAfterCsi = await settingsDlg.innerText();
d.check(/03 30 00 Strip Footing/i.test(settingsTextAfterCsi), "Loading Div 03 CSI MasterFormat pack adds assemblies live");
await settingsDlg.locator("footer .btn").first().click();
await page.waitForTimeout(250);

d.check(await d.openPanel("Sets"), "Sets panel opens");
await page.getByRole("button", { name: "Sets ▾", exact: true }).first().click();
const setsCtxMenu = page.locator('.uisel-popup, [role="menu"]').first();
await setsCtxMenu.waitFor({ state: "visible", timeout: 5000 });
const setsMenuText = await setsCtxMenu.innerText();
d.check(
  /Export Set Bid Summary \(\.xlsx\)/i.test(setsMenuText) && /Export Set Bid Cover \(\.pdf\)/i.test(setsMenuText),
  "Sets menu exposes Set Bid Summary (.xlsx) and Set Bid Cover (.pdf) exports",
);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

/* ── 2. Track 3: Punch CSV Export/Import + Field RFI button ─────────────── */
d.check(await d.openPanel("Flags"), "Flags panel opens");
await page.locator('[data-testid="flags-mode-punch"]').first().click();
const punchNewBtn = page.locator('[data-testid="punch-new-btn"]').first();
await punchNewBtn.waitFor({ state: "visible", timeout: 5000 });
await punchNewBtn.click();
await page.waitForTimeout(250);

d.check((await page.locator('[data-testid="punch-export-csv"]').count()) === 1, "Punch List exposes Export CSV button");
d.check((await page.locator('[data-testid="punch-import-csv"]').count()) === 1, "Punch List exposes Import CSV button");
const rfiBtn = page.locator('[data-testid="punch-rfi-btn"]').first();
await rfiBtn.waitFor({ state: "visible", timeout: 5000 });
d.check((await rfiBtn.count()) === 1, "Punch card exposes Create RFI… action button");

/* ── 3. Track 4: 3D->2D Section Cut Projection + .ambd BIM Revision Diff ── */
d.check(await d.openPanel("3D Model"), "3D Model panel opens");
const m3dPanel = page.locator('[data-testid="model3d-panel"]').first();
await m3dPanel.waitFor({ state: "visible", timeout: 8000 });

const ambdV1 = {
  version: 2,
  name: "Tower Rev 1",
  levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
  types: [],
  elements: [
    {
      id: "wall-1",
      name: "Core Wall W1",
      category: "wall",
      level: "lvl-1",
      location: { start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } },
      parameters: { height: 3200, thickness: 250 },
    },
  ],
};
const ambdV2 = {
  version: 2,
  name: "Tower Rev 2",
  levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
  types: [],
  elements: [
    {
      id: "wall-1",
      name: "Core Wall W1",
      category: "wall",
      level: "lvl-1",
      location: { start: { x: 0, y: 0 }, end: { x: 6500, y: 0 } },
      parameters: { height: 3200, thickness: 250 },
    },
    {
      id: "col-2",
      name: "Column C2",
      category: "column",
      level: "lvl-1",
      location: { position: { x: 2000, y: 1500 } },
    },
  ],
};

await m3dPanel.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "tower-r1.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(ambdV1)),
});
await m3dPanel.locator('[data-testid="m3d-project-cut-2d"]').first().waitFor({ state: "visible", timeout: 8000 });
await m3dPanel.locator('[data-testid="m3d-project-cut-2d"]').first().click();
await page.waitForTimeout(300);
d.check(/Projected \d+ section segment/i.test(await m3dPanel.innerText()), "3D->2D Horizontal Section Cut projects segments onto page");

await m3dPanel.locator('[data-testid="m3d-ambd-diff-file"]').setInputFiles({
  name: "tower-r2.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(ambdV2)),
});
const diffSummary = m3dPanel.locator('[data-testid="m3d-ambd-diff-summary"]').first();
await diffSummary.waitFor({ state: "visible", timeout: 8000 });
const diffText = await diffSummary.innerText();
d.check(/1 added/i.test(diffText) && /1 modified/i.test(diffText), `.ambd BIM Diff summary reports added/modified items (${diffText})`);

/* ── 4. Track 4b: Unified Project Hub Inbox ─────────────────────────────── */
d.check(await d.openPanel("Collaboration"), "Collaboration panel opens");
const hubInbox = page.locator('[data-testid="collab-hub-inbox"]').first();
await hubInbox.waitFor({ state: "visible", timeout: 5000 });
d.check((await hubInbox.locator('[data-testid="collab-hub-filter-punch"]').count()) === 1, "Project Hub Inbox renders Punch filter chip");
await hubInbox.locator('[data-testid="collab-hub-filter-punch"]').click();
await page.waitForTimeout(150);
d.check(/P-01/.test(await hubInbox.innerText()), "Project Hub Inbox surfaces open punch items under Punch filter");

/* ── 5. Track 5a: Action Wizard Visual Step Editor ─────────────────────── */
await page.evaluate(async () => {
  const { saveMacroToLibrary } = await import("/src/engine/macro/scriptLibrary.ts");
  saveMacroToLibrary({
    version: 1,
    name: "Probe Script",
    steps: [{ name: "page.rotate", params: { by: 90 } }],
  });
});
await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Script Manager/i }).first().click();
const scriptDlg = page.locator('.modal-backdrop [role="dialog"]').first();
await scriptDlg.waitFor({ state: "visible", timeout: 5000 });
await scriptDlg.locator('[data-testid="macro-add-step-btn"]').first().click();
await page.waitForTimeout(200);
await scriptDlg.locator('[data-testid="macro-step-edit-0"]').first().click();
const stepTextarea = scriptDlg.getByLabel("Step 1 JSON params").first();
await stepTextarea.waitFor({ state: "visible", timeout: 5000 });
await stepTextarea.fill('{"by": 180}');
await scriptDlg.locator('[data-testid="macro-step-save-0"]').first().click();
await page.waitForTimeout(200);
d.check(/"by":180/.test(await scriptDlg.innerText()), "Action Wizard Visual Step Editor adds and updates step params live");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 6. Track 5b: Interactive /StructTreeRoot Tag Tree Inspector ────────── */
const taggedDoc = await PDFDocument.create();
taggedDoc.addPage([612, 792]);
const ctx = taggedDoc.context;
const sRoot = ctx.obj({ Type: PDFName.of("StructTreeRoot") });
const sRootRef = ctx.register(sRoot);
const figRef = ctx.register(ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("Figure"), P: sRootRef }));
const pRef = ctx.register(ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("P"), P: sRootRef }));
sRoot.set(PDFName.of("K"), ctx.obj([figRef, pRef]));
taggedDoc.catalog.set(PDFName.of("StructTreeRoot"), sRootRef);
const taggedBytes = Array.from(await taggedDoc.save());

await page.evaluate(async (arr) => {
  const { bus } = await import("/src/ipc/bus.ts");
  const u8 = new Uint8Array(arr);
  bus.emit("document:openBytes", {
    name: "tagged-inspect.pdf",
    bytes: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
  });
}, taggedBytes);
await page.waitForTimeout(700);

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Accessibility/i }).first().click();
const a11yDlg = page.locator('[data-a11y-dialog]').first();
await a11yDlg.waitFor({ state: "visible", timeout: 5000 });
const tagTreeBox = a11yDlg.locator('[data-testid="a11y-tag-tree"]').first();
await tagTreeBox.waitFor({ state: "visible", timeout: 5000 });
const roleSel1 = tagTreeBox.locator('[data-testid="a11y-tag-role-1"]').first();
await roleSel1.waitFor({ state: "visible", timeout: 5000 });
await d.pickSelect(roleSel1, "/H2");
await tagTreeBox.locator('[data-testid="a11y-apply-tags"]').first().click();
await page.waitForTimeout(300);
d.check(/Updated 1 structure tag role/i.test(await tagTreeBox.innerText()), "Accessibility Tag Tree Inspector renames /StructElem /S role live");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 7. Track 5c: Final 20-locale i18n pass (Settings sub-tabs & Batch) ── */
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, language: "es" } }));
});
await page.waitForTimeout(250);

await page.locator(".menubar button, .menubar [role='menuitem']").filter({ hasText: /Archivo|File/i }).first().click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Preferencias|Configuraci|Settings|Ajustes/i }).first().click();
const esSettingsDlg = page.locator('.modal-backdrop [role="dialog"]').first();
await esSettingsDlg.waitFor({ state: "visible", timeout: 5000 });
const esSettingsText = await esSettingsDlg.innerText();
d.check(/Perfiles/.test(esSettingsText) && /Atajos/.test(esSettingsText), "Settings sub-tabs translate live into Spanish (es)");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

await page.locator(".menubar button, .menubar [role='menuitem']").filter({ hasText: /Automatizar|Automate/i }).first().click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Compare Documents|Comparar documentos/i }).first().click();
const esBatchDlg = page.locator('.modal-backdrop [role="dialog"]').first();
await esBatchDlg.waitFor({ state: "visible", timeout: 5000 });
d.check(/Comparar documentos por lotes/i.test(await esBatchDlg.innerText()), "Batch dialog header translates live into Spanish (es)");
await page.keyboard.press("Escape");

await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, language: "auto" } }));
});

process.exit(await d.report("Post-0.9.14 Tracks 2-5 features"));
