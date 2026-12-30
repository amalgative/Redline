/**
 * Live Playwright probe for v0.9.29 + Track 2/3 enhancements (`probe-0945-v0929.mjs`):
 *   - StatusBar clickable Page Size -> Page Setup dialog
 *   - Markups List custom column creation + inline Edit Column / Formula… (`mk-col-editor`)
 *   - Markups List batch bar (`mk-batch-fill-color`, `mk-batch-opacity`, `mk-batch-check`/`uncheck`)
 *   - Markups List inline Cost Code edit + keyboard ArrowDown/Space toggle
 *   - `AccessibilityDialog` inline `/T` input, `/Pg` page badge & heading jump (`a11y-heading-jump`)
 *   - `FormsPanel` `/CO` panel cycle warning (`forms-calc-cycles`) + auto-sort button
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0945-v0929.mjs
 */
import { open } from "./drive.mjs";

const d = await open({ expandMarkups: true });
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.locator('[data-testid="sb-page-size"]').waitFor({ state: "visible", timeout: 10000 });

/* ── 1. Seed 3 markups for Markups List checks ────────────────────────────── */
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const now = Date.now();
  const base = {
    page: 0,
    author: "Probe",
    createdAt: now,
    strokeColor: "#e11d48",
    fillColor: "#fecdd3",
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
  };
  useSceneStore.getState().addMarkup(docId, {
    ...base,
    id: "v29-m1",
    type: "rectangle",
    subject: "Door A",
    x: 40,
    y: 40,
    width: 100,
    height: 60,
  });
  useSceneStore.getState().addMarkup(docId, {
    ...base,
    id: "v29-m2",
    type: "rectangle",
    subject: "Door B",
    x: 180,
    y: 40,
    width: 100,
    height: 60,
  });
  useSceneStore.getState().addMarkup(docId, {
    ...base,
    id: "v29-m3",
    type: "rectangle",
    subject: "Window C",
    x: 320,
    y: 40,
    width: 100,
    height: 60,
  });
});
await page.locator('tr[data-markup-id="v29-m1"]').waitFor({ state: "visible", timeout: 5000 });

/* ── 2. StatusBar clickable Page Size -> Page Setup dialog ────────────────── */
const pageSizeBtn = page.locator('[data-testid="sb-page-size"]');
d.check(await pageSizeBtn.isVisible(), "StatusBar clickable Page Size button is visible");
await pageSizeBtn.click();
const pageSetupDialog = page.locator('[role="dialog"][aria-label="Page Setup"]');
await pageSetupDialog.waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
d.check(await pageSetupDialog.isVisible(), "Clicking StatusBar Page Size opens Page Setup dialog");
await page.keyboard.press("Escape");
await pageSetupDialog.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 3. Markups List inline column/formula editor ─────────────────────────── */
await page.locator('button[aria-label="Choose columns"]').first().click();
await page.locator(".mk-cols-menu").first().waitFor({ state: "visible", timeout: 5000 });
const newColBtn = page.locator(".mk-cols-menu button").filter({ hasText: /New column|\+ Add|Add column/i }).first();
if (await newColBtn.isVisible().catch(() => false)) {
  await newColBtn.click();
  await page.locator('input[aria-label="New column name"]').waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
}
const colNameInp = page.locator('input[aria-label="New column name"]');
if (await colNameInp.isVisible().catch(() => false)) {
  await colNameInp.fill("Unit Cost");
  const typeSel = page.getByRole("combobox", { name: "New column type" });
  if (await typeSel.isVisible().catch(() => false)) {
    await d.pickSelect(typeSel, /^Number$/i).catch(() => {});
  }
  await page.locator(".mk-cols-menu button").filter({ hasText: /^Add$/i }).first().click();
  await page.locator(".mk-table thead th").filter({ hasText: "Unit Cost" }).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
}
await page.keyboard.press("Escape");
await page.locator(".mk-cols-menu").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

const unitColHeader = page.locator(".mk-table thead th").filter({ hasText: "Unit Cost" }).first();
const colCreated = await unitColHeader.isVisible().catch(() => false);
d.check(colCreated, "Custom column 'Unit Cost' added to Markups List");
if (colCreated) {
  await unitColHeader.click({ button: "right" });
  const editItem = page.locator(".pnl-menu button, [role='menuitem']").filter({ hasText: /Edit Column/i }).first();
  await editItem.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  d.check(await editItem.isVisible(), "Custom column context menu offers Edit Column / Formula…");
  await editItem.click();
  const colEditor = page.locator('[data-testid="mk-col-editor"]');
  await colEditor.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  d.check(await colEditor.isVisible(), "Inline mk-col-editor bar opens");
  await colEditor.locator('input[type="text"]').first().fill("Unit Price");
  await colEditor.getByRole("button", { name: /^Save$/i }).click();
  await page.locator(".mk-table thead th").filter({ hasText: "Unit Price" }).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  d.check(
    await page.locator(".mk-table thead th").filter({ hasText: "Unit Price" }).first().isVisible(),
    "Saving mk-col-editor updates column header to 'Unit Price'",
  );
}

/* ── 4. Keyboard ArrowDown + Space toggle + batch Fill/Opacity/Check ──────── */
await page.locator('tr[data-markup-id="v29-m1"]').click();
await page.locator(".mk-list").focus();
await page.keyboard.press("ArrowDown");
await page.waitForFunction(
  () => {
    const docId = window.__amed?.documents?.getState()?.activeDocId;
    const sel = docId ? window.__amed?.scene?.getState()?.scenes[docId]?.selection ?? [] : [];
    return sel.includes("v29-m2");
  },
  undefined,
  { timeout: 5000 },
).catch(() => {});
const selAfterDown = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  return useSceneStore.getState().scenes[docId]?.selection ?? [];
});
d.check(selAfterDown.includes("v29-m2"), `ArrowDown advances Markups List selection to v29-m2 (${JSON.stringify(selAfterDown)})`);

await page.keyboard.press("Space");
await page.waitForFunction(
  () => {
    const docId = window.__amed?.documents?.getState()?.activeDocId;
    return docId ? window.__amed?.scene?.getState()?.scenes[docId]?.markups?.find((m) => m.id === "v29-m2")?.checked === true : false;
  },
  undefined,
  { timeout: 5000 },
).catch(() => {});
const checkedAfterSpace = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  return useSceneStore.getState().scenes[docId]?.markups.find((m) => m.id === "v29-m2")?.checked;
});
d.check(checkedAfterSpace === true, `Space toggles checked on selected markup (${checkedAfterSpace})`);

await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  useSceneStore.getState().setSelection(docId, ["v29-m1", "v29-m2"]);
});
const batchBar = page.locator('[data-testid="mk-batch-edit-bar"]');
await batchBar.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(await batchBar.isVisible(), "Multi-select batch edit bar is visible");
d.check(await page.locator('[data-testid="mk-batch-fill-color"]').isVisible(), "Batch Fill Color control is visible");
d.check(await page.locator('[data-testid="mk-batch-opacity"]').isVisible(), "Batch Opacity control is visible");
await page.locator('[data-testid="mk-batch-uncheck"]').click();
await page.waitForFunction(
  () => {
    const docId = window.__amed?.documents?.getState()?.activeDocId;
    const ms = docId ? window.__amed?.scene?.getState()?.scenes[docId]?.markups ?? [] : [];
    return ms.filter((m) => m.id === "v29-m1" || m.id === "v29-m2").every((m) => !m.checked);
  },
  undefined,
  { timeout: 5000 },
).catch(() => {});
const uncheckedBatch = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const ms = useSceneStore.getState().scenes[docId]?.markups ?? [];
  return ms.filter((m) => m.id === "v29-m1" || m.id === "v29-m2").every((m) => !m.checked);
});
d.check(uncheckedBatch === true, "Batch Uncheck clears checked flag on selected markups");

/* ── 5. AccessibilityDialog: add H1 & H3 -> verify /T, /Pg & heading jump ─── */
await page.locator(".menubar button").filter({ hasText: /^Document$/ }).first().click();
await page.locator(".menu-dropdown").first().waitFor({ state: "visible", timeout: 5000 });
await page.locator('[role="menuitem"], .mb-item').filter({ hasText: /Accessibility…/ }).first().click();
const a11yModal = page.locator('[data-testid="a11y-tag-tree"]');
await a11yModal.waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
d.check(await a11yModal.isVisible(), "AccessibilityDialog structure tag tree section opens");
await d.pickSelect(page.locator('[data-testid="a11y-tag-add-role"]'), "/H1");
await page.locator('[data-testid="a11y-tag-add-title"]').fill("Cover");
await page.locator('[data-testid="a11y-tag-add-btn"]').click();
await page.locator('[data-testid="a11y-tag-title-0"]').waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
await d.pickSelect(page.locator('[data-testid="a11y-tag-add-role"]'), "/H3");
await page.locator('[data-testid="a11y-tag-add-title"]').fill("Skipped");
await page.locator('[data-testid="a11y-tag-add-btn"]').click();
const jumpBtn = page.locator('[data-testid="a11y-heading-jump"]');
await jumpBtn.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(await page.locator('[data-testid="a11y-tag-title-0"]').isVisible(), "Inline /T title input renders on structure tag row");
d.check(await page.locator('[data-testid="a11y-tag-page-0"]').isVisible(), "Clickable /Pg badge button renders on newly added tag row");
d.check(await jumpBtn.isVisible(), "a11y-heading-jump button appears on skipped H1->H3 heading warning");
await jumpBtn.click();
await page.keyboard.press("Escape");
await a11yModal.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

/* ── 6. FormsPanel: /CO cyclic calculation reference warning + auto-sort ──── */
await page.evaluate(async () => {
  const { PDFDocument } = await import("/node_modules/.vite/deps/pdf-lib.js");
  const { setFieldProperties, setCalculationOrder } = await import("/src/engine/forms/formWrite.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { replaceDocumentBytes } = await import("/src/engine/documents/registry.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const pdf = await PDFDocument.create();
  const pg = pdf.addPage([612, 792]);
  const form = pdf.getForm();
  form.createTextField("CalcA").addToPage(pg, { x: 40, y: 700, width: 100, height: 24 });
  form.createTextField("CalcB").addToPage(pg, { x: 160, y: 700, width: 100, height: 24 });
  let bytes = await pdf.save();
  bytes = await setFieldProperties(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "CalcA", {
    calculateJs: 'event.value = this.getField("CalcB").value;',
  });
  bytes = await setFieldProperties(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "CalcB", {
    calculateJs: 'event.value = this.getField("CalcA").value;',
  });
  bytes = await setCalculationOrder(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), ["CalcA", "CalcB"]);
  await replaceDocumentBytes(docId, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
});
d.check(await d.openPanel("Forms"), "Forms panel opens");
const coSection = page.locator('[data-testid="forms-calc-order"]');
await coSection.waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
d.check(await coSection.isVisible(), "FormsPanel /CO section is visible");
await coSection.locator("button").first().click();
await page.locator('[data-testid="forms-calc-cycles"]').waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(await page.locator('[data-testid="forms-calc-cycles"]').isVisible(), "FormsPanel /CO shows circular calculation reference warning");
d.check(await page.locator('[data-testid="forms-calc-autosort"]').isVisible(), "FormsPanel /CO renders Sort by Dependencies button");

d.report("v0.9.29 + Tracks 2–3 E2E — StatusBar Page Setup, mk-col-editor, batch edit, keyboard nav, A11y & Forms /CO");
