/**
 * PROBE — Track 1–5 roadmap wave (post-0.9.15):
 *   1. Document > Title-Block Sheet Naming Wizard… (titleblock-wizard-dialog, tbw-scan-btn -> >= 1 row)
 *   2. AI panel visual context scope (ai-scope-visual, ai-attach-sheet-image)
 *   3. Flags panel Punch List view (flags-mode-punch, punch-new-btn, punch-export-pdf)
 *   4. Settings > Advanced > Offline Field Packs (storage-offline-packs) & View > Field Quick Bar (field-save-offline-btn)
 *   5. Measurements panel assemblies (measure-assembly-select, measure-assembly-bom) & Markups List BOM / Baseline (markups-bom-toggle, markups-capture-baseline-btn)
 *   6. File > Export > Document (.docx)… options (export-docx-images, export-docx-tables)
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0916-features.mjs
 */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

/* ── 1. Synthetic PDF with bottom-right title block + Title-Block Wizard ── */
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.HelveticaBold);
const p1 = doc.addPage([612, 792]);
p1.drawText("FIRST FLOOR ARCHITECTURAL PLAN", { x: 48, y: 740, size: 14, font });
p1.drawText("A-101", { x: 495, y: 55, size: 12, font });
p1.drawText("FLOOR PLAN", { x: 370, y: 55, size: 11, font });
const pdfBytes = Array.from(await doc.save());

await page.evaluate(async (arr) => {
  const { bus } = await import("/src/ipc/bus.ts");
  const u8 = new Uint8Array(arr);
  bus.emit("document:openBytes", {
    name: "track15-fixture.pdf",
    bytes: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
  });
}, pdfBytes);
await page.waitForTimeout(900);

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Title-Block Sheet Naming Wizard/i }).first().click();

const tbwDlg = page.locator('[data-testid="titleblock-wizard-dialog"]').first();
await tbwDlg.waitFor({ state: "visible", timeout: 8000 });
d.check((await tbwDlg.count()) === 1, "Title-Block Sheet Naming Wizard dialog opens");
await tbwDlg.locator('[data-testid="tbw-scan-btn"]').click();
const tbwRow0 = tbwDlg.locator('[data-testid="tbw-row-0"]').first();
await tbwRow0.waitFor({ state: "visible", timeout: 5000 });
const tbwInputVal = await tbwRow0.locator("input").first().inputValue();
const tbwText = await tbwDlg.innerText();
d.check(/Detected Sheet Names \(1\)/i.test(tbwText) && /A-101/i.test(tbwInputVal), `Title-Block Wizard scans and detects sheet A-101 (${tbwInputVal})`);
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 2. AI Panel visual context scope + snapshot button ─────────────────── */
d.check(await d.openPanel("AI"), "AI panel opens");
const ctxToggle = page.locator('[data-testid="ai-context-toggle"]').first();
await ctxToggle.waitFor({ state: "visible", timeout: 8000 });
await ctxToggle.click();
const visualScopeBtn = page.locator('[data-testid="ai-scope-visual"]').first();
await visualScopeBtn.waitFor({ state: "visible", timeout: 8000 });
await visualScopeBtn.click();
d.check((await visualScopeBtn.getAttribute("aria-pressed")) === "true", "AI panel switches cleanly to Visual context scope");
d.check(
  (await page.locator('[data-testid="ai-attach-sheet-image"]').count()) === 1,
  "AI panel exposes Capture Sheet Image button",
);

/* ── 3. Flags Panel Punch List view ─────────────────────────────────────── */
d.check(await d.openPanel("Flags"), "Flags panel opens");
const punchModeBtn = page.locator('[data-testid="flags-mode-punch"]').first();
await punchModeBtn.waitFor({ state: "visible", timeout: 8000 });
await punchModeBtn.click();
await page.locator('[data-testid="punch-new-btn"]').waitFor({ state: "visible", timeout: 5000 });
d.check((await page.locator('[data-testid="punch-new-btn"]').count()) === 1, "Flags Punch List exposes New Punch Item button");
d.check((await page.locator('[data-testid="punch-export-pdf"]').count()) === 1, "Flags Punch List exposes Export PDF button");

/* ── 4. Measurements panel assembly BOM & Markups List BOM / Baseline ───── */
d.check(await d.arm("Length"), "Length tool armed");
await d.dragCanonical(120, 620, 320, 620);
await page.waitForTimeout(700);
d.check(await d.openPanel("Measurements"), "Measurements panel opens");
const assemblySel = page.locator('[data-testid="measure-assembly-select"]').first();
await assemblySel.waitFor({ state: "visible", timeout: 8000 });
d.check((await assemblySel.count()) === 1, "Measurements panel exposes Parametric Assembly selector");
await d.pickSelect(assemblySel, { index: 1 });
const assemblyBom = page.locator('[data-testid="measure-assembly-bom"]').first();
await assemblyBom.waitFor({ state: "visible", timeout: 5000 });
d.check((await assemblyBom.count()) === 1, "Measurements panel exposes Assembly BOM preview");

const bomToggle = page.locator('[data-testid="markups-bom-toggle"]').first();
if ((await bomToggle.count()) === 0 || !(await bomToggle.isVisible())) {
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Markups List/i }).first().click();
}
await bomToggle.waitFor({ state: "visible", timeout: 8000 });
await bomToggle.click();
const baselineBtn = page.locator('[data-testid="markups-capture-baseline-btn"]').first();
await baselineBtn.waitFor({ state: "visible", timeout: 5000 });
d.check((await baselineBtn.count()) === 1, "Markups List BOM drawer opens with Capture Baseline button");

/* ── 5. Storage offline packs + Field Quick Bar ─────────────────────────── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Settings/i }).first().click();
await page.waitForTimeout(300);
await page.getByRole("button", { name: "Advanced", exact: true }).click();
const offlinePacks = page.locator('[data-testid="storage-offline-packs"]').first();
await offlinePacks.waitFor({ state: "visible", timeout: 8000 });
d.check((await offlinePacks.count()) === 1, "Settings > Advanced exposes Offline Field Packs section");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

await page.getByRole("button", { name: "View", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Field Quick Bar/i }).first().click();
const saveOfflineBtn = page.locator('[data-testid="field-save-offline-btn"]').first();
await saveOfflineBtn.waitFor({ state: "visible", timeout: 8000 });
d.check((await saveOfflineBtn.count()) === 1, "Field Quick Bar exposes Save Offline button");
// Toggle back off so default UI state stays clean for other probes
await page.getByRole("button", { name: "View", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Field Quick Bar/i }).first().click();
await page.waitForTimeout(300);

/* ── 6. Export Format Dialog DOCX image/table toggles ────────────────────── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const exportItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Export/i }).first();
await exportItem.hover();
await page.waitForTimeout(200);
await page.getByRole("menuitem", { name: /Document \(\.docx\)/i }).first().click();

const docxImgToggle = page.locator('[data-testid="export-docx-images"] [role="switch"]').first();
const docxTblToggle = page.locator('[data-testid="export-docx-tables"] [role="switch"]').first();
await docxImgToggle.waitFor({ state: "visible", timeout: 8000 });
d.check((await docxImgToggle.count()) === 1, "DOCX Export exposes Embed sheet images toggle");
d.check((await docxTblToggle.count()) === 1, "DOCX Export exposes Include extracted tables toggle");
await docxImgToggle.click();
d.check((await docxImgToggle.getAttribute("aria-checked")) === "true", "DOCX Embed sheet images toggle switches on");
await page.keyboard.press("Escape");

process.exit(await d.report("Track 1-5 features"));
