/**
 * PROBE — post-0.9.14 wave (Items 2–6):
 *   1. Forms panel: /Tabs selector (forms-tab-order) & /CO calculation order (forms-calc-order)
 *   2. Tagged Copy dialog: Pre-Check summary & Edit Reading Order shortcut
 *   3. Signatures panel: Request… -> SignatureRequestDialog creating 2-signer request
 *   4. Automate > Build Submittal Package… -> submittal-builder-dialog
 *   5. File > Create PDF from Scanner/Camera… -> scan-import-photo & scan-filter-select
 *   6. Settings > Advanced > Storage -> perf-cache-pages, perf-cache-mb, perf-cache-thumbs
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0915-features.mjs
 */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

/* ── 1. Open a synthetic AcroForm PDF & inspect Forms /Tabs + /CO ────────── */
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
const p1 = doc.addPage([612, 792]);
p1.drawText("Submittal Form Fixtures", { x: 48, y: 740, size: 14, font });
const form = doc.getForm();
const qty = form.createTextField("Qty");
qty.setText("2");
qty.addToPage(p1, { x: 48, y: 680, width: 120, height: 24 });
const total = form.createTextField("Total");
total.setText("20");
total.addToPage(p1, { x: 48, y: 640, width: 120, height: 24 });
const pdfBytes = Array.from(await doc.save());

await page.evaluate(async (arr) => {
  const { bus } = await import("/src/ipc/bus.ts");
  const u8 = new Uint8Array(arr);
  bus.emit("document:openBytes", {
    name: "forms-co-tabs-fixture.pdf",
    bytes: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
  });
}, pdfBytes);
await page.waitForTimeout(900);

d.check(await d.openPanel("Forms"), "Forms panel opens");
const tabOrderSel = page.locator('[data-testid="forms-tab-order"]').first();
await tabOrderSel.waitFor({ state: "visible", timeout: 8000 });
d.check((await tabOrderSel.count()) === 1, "Forms panel renders /Tabs order selector");
await d.pickSelect(tabOrderSel, /By Column/);
d.check(/By Column/.test(await tabOrderSel.innerText()), "Forms /Tabs selector updates to Column order (/C)");
d.check(
  (await page.locator('[data-testid="forms-calc-order"]').count()) === 1,
  "Forms panel renders /CO Calculation Order section",
);

/* ── 2. Document > Save a Tagged Copy… Pre-Check + Edit Reading Order ───── */
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Save a Tagged Copy/i }).first().click();

const precheck = page.locator('[data-testid="tagcopy-preflight-summary"]').first();
await precheck.waitFor({ state: "visible", timeout: 8000 });
d.check((await precheck.count()) === 1, "Tagged Copy displays Pre-Check summary");
d.check(
  (await page.locator('[data-testid="tagcopy-edit-reading-order"]').count()) === 1,
  "Tagged Copy exposes Edit Reading Order… button",
);
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 3. Signatures panel > Request… -> 2-signer envelope ────────────────── */
d.check(await d.openPanel("Signatures"), "Signatures panel opens");
const sigReqBtn = page.locator('[data-testid="sig-request-btn"]').first();
await sigReqBtn.waitFor({ state: "visible", timeout: 8000 });
d.check((await sigReqBtn.count()) === 1, "Signatures panel exposes Request… button");
await sigReqBtn.click();

const sigReqDlg = page.locator('[data-testid="sigreq-dialog"]').first();
await sigReqDlg.waitFor({ state: "visible", timeout: 8000 });
d.check((await sigReqDlg.count()) === 1, "Request Signatures dialog opens");
await sigReqDlg.locator('[data-testid="sigreq-title-input"]').fill("Structural Addendum Signoff");
await sigReqDlg.locator('[data-testid="sigreq-signer-name-0"]').fill("Alice Engineer");
await sigReqDlg.locator('[data-testid="sigreq-signer-email-0"]').fill("alice@firm.example");
await sigReqDlg.locator('[data-testid="sigreq-add-signer"]').click();
await sigReqDlg.locator('[data-testid="sigreq-signer-name-1"]').fill("Bob Principal");
await sigReqDlg.locator('[data-testid="sigreq-signer-email-1"]').fill("bob@firm.example");
await sigReqDlg.locator('[data-testid="sigreq-create-submit"]').click();
await page.waitForTimeout(350);

const trackSelected = await sigReqDlg.locator('[data-testid="sigreq-tab-track"]').getAttribute("aria-selected");
const trackText = await sigReqDlg.innerText();
d.check(trackSelected === "true", "Creating 2-signer request switches to Track Envelopes tab");
d.check(/Structural Addendum Signoff/.test(trackText), "Created 2-signer envelope appears in Track Envelopes list");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 4. Automate > Build Submittal Package… ─────────────────────────────── */
await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Build Submittal Package/i }).first().click();

const subDlg = page.locator('[data-testid="submittal-builder-dialog"]').first();
await subDlg.waitFor({ state: "visible", timeout: 8000 });
d.check((await subDlg.count()) === 1, "Build Submittal Package dialog opens");
d.check((await subDlg.locator('[data-testid="submittal-project-input"]').count()) === 1, "Submittal project input present");
d.check((await subDlg.locator('[data-testid="submittal-add-files"]').count()) === 1, "Submittal Add Files button present");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 5. File > Create PDF from Scanner/Camera… photo import & filters ───── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Create PDF from Scanner\/Camera/i }).first().click();

const importPhotoBtn = page.locator('[data-testid="scan-import-photo"]').first();
await importPhotoBtn.waitFor({ state: "visible", timeout: 8000 });
d.check((await importPhotoBtn.count()) === 1, "Scan dialog shows Import Photo… button");
const filterSel = page.locator('[data-testid="scan-filter-select"]').first();
d.check((await filterSel.count()) === 1, "Scan dialog shows Filter selector");
await d.pickSelect(filterSel, /Enhance/i);
d.check(/Enhance/i.test(await filterSel.innerText()), "Scan Filter switches cleanly to Enhance");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 6. Settings > Advanced > Storage cache budget controls ─────────────── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Settings/i }).first().click();
await page.waitForTimeout(300);

await page.getByRole("button", { name: "Advanced", exact: true }).click();
const pagesInput = page.locator('[data-testid="perf-cache-pages"]').first();
const mbInput = page.locator('[data-testid="perf-cache-mb"]').first();
const thumbsInput = page.locator('[data-testid="perf-cache-thumbs"]').first();
await pagesInput.waitFor({ state: "visible", timeout: 8000 });
d.check((await pagesInput.count()) === 1, "Storage tab exposes perf-cache-pages input");
d.check((await mbInput.count()) === 1, "Storage tab exposes perf-cache-mb input");
d.check((await thumbsInput.count()) === 1, "Storage tab exposes perf-cache-thumbs input");
await pagesInput.fill("48");
await page.waitForTimeout(150);
const updatedPages = await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  return useSettingsStore.getState().settings.behavior.rasterCachePages;
});
d.check(updatedPages === 48, `Updating perf-cache-pages persisted ${updatedPages} to settings store`);
await page.keyboard.press("Escape");

process.exit(await d.report("0.9.15 features"));
