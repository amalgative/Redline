/**
 * PROBE — Tracks 2–6 Post-0.9.15 Feature Verification:
 *   1. Track 2 (Office Exports): PPTX cover/notes/summary/aspect, DOCX markups toggle, XLSX schedules toggle, & conductor actions (`export.docx`, `export.pptx`, `export.xlsx`)
 *   2. Track 3 (AcroJS Warnings): Forms panel live validation warning summary (`forms-warning-summary`)
 *   3. Track 4 (Accessibility Tag Tree & PDF/UA Pre-Check): `a11y-pdfua-precheck`, Add Tag Node, Artifact, Delete, & Sync Reading Order
 *   4. Track 5 (Field Quick Bar & Collab Universal Link): `field-zoom-fit` & `collab-copy-universal-link`
 *   5. Track 6 (RFI Closeout Merge & Multi-Doc Action Wizard): `rfi-attach-0`, `rfi-note-0`, `rfi-export-closeout`, `macro-batch-pick-folder`, `macro-batch-use-set`
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0920-features.mjs
 */
import { PDFDocument, PDFName } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
const waitFrames = (n = 2) =>
  page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const step = () => {
          if (--left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    n,
  );
await page.locator("canvas").first().waitFor({ state: "visible", timeout: 5000 });
await waitFrames(3);

/* ── 1. Track 2: Office Export Options & Conductor Actions ───────────────── */
const hasOfficeConductor = await page.evaluate(async () => {
  const { conductor } = await import("/src/engine/conductor/conductor.ts");
  return conductor.has("export.docx") && conductor.has("export.pptx") && conductor.has("export.xlsx");
});
d.check(hasOfficeConductor, "Conductor registers export.docx, export.pptx, and export.xlsx");

async function openExportFormat(menuRegex) {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  const exportItem = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Export/i }).first();
  await exportItem.hover();
  const fmtItem = page.getByRole("menuitem", { name: menuRegex }).first();
  await fmtItem.waitFor({ state: "visible", timeout: 5000 });
  await fmtItem.click();
}

await openExportFormat(/Presentation \(\.pptx\)/i);
for (const tid of ["export-pptx-aspect", "export-pptx-cover", "export-pptx-notes", "export-pptx-summary"]) {
  const loc = page.locator(`[data-testid="${tid}"]`).first();
  await loc.waitFor({ state: "visible", timeout: 5000 });
  d.check((await loc.count()) === 1, `PPTX export renders ${tid}`);
}
await page.keyboard.press("Escape");
await page.locator('[data-testid="export-pptx-aspect"]').waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

await openExportFormat(/Document \(\.docx\)/i);
const docxMarkups = page.locator('[data-testid="export-docx-markups"] [role="switch"]').first();
await docxMarkups.waitFor({ state: "visible", timeout: 5000 });
d.check((await docxMarkups.count()) === 1, "DOCX export renders Include markups & comments table toggle");
await page.keyboard.press("Escape");
await docxMarkups.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

await openExportFormat(/Spreadsheet \(\.xlsx\)/i);
const xlsxSchedules = page.locator('[data-testid="export-xlsx-schedules"] [role="switch"]').first();
await xlsxSchedules.waitFor({ state: "visible", timeout: 5000 });
d.check((await xlsxSchedules.count()) === 1, "XLSX export renders Include detected PDF schedules toggle");
await page.keyboard.press("Escape");
await xlsxSchedules.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 2. Track 3: Forms Panel Live Validation Warning Summary ─────────────── */
d.check(await d.openPanel("Forms"), "Forms panel opens");
const docIdForWarn = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useFormsUiStore } = await import("/src/state/formsUiStore.ts");
  const id = useDocumentsStore.getState().activeDocId;
  if (id) {
    useFormsUiStore.getState().setFieldWarning(id, "BudgetAmount", {
      kind: "validation",
      message: "Value must be between 0 and 10000",
    });
  }
  return id;
});
d.check(!!docIdForWarn, "Resolved active document ID for form warning check");
const warnBanner = page.locator('[data-testid="forms-warning-summary"]').first();
await warnBanner.waitFor({ state: "visible", timeout: 5000 });
d.check(
  /BudgetAmount:\s*Value must be between 0 and 10000/.test((await warnBanner.textContent()) || ""),
  "Forms panel displays live AcroJS validation warning summary",
);
await page.evaluate(async (id) => {
  const { useFormsUiStore } = await import("/src/state/formsUiStore.ts");
  if (id) useFormsUiStore.getState().clearDocWarnings(id);
}, docIdForWarn);
await warnBanner.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
d.check((await page.locator('[data-testid="forms-warning-summary"]').count()) === 0, "Clearing form warnings dismisses summary banner");

/* ── 3. Track 4: Accessibility PDF/UA Pre-Check & Tag Tree CRUD ─────────── */
const taggedDoc = await PDFDocument.create();
taggedDoc.addPage([612, 792]);
const ctx = taggedDoc.context;
const sRoot = ctx.obj({ Type: PDFName.of("StructTreeRoot") });
const sRootRef = ctx.register(sRoot);
const pRef1 = ctx.register(ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("P"), P: sRootRef }));
const pRef2 = ctx.register(ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("P"), P: sRootRef }));
const pRef3 = ctx.register(ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("P"), P: sRootRef }));
sRoot.set(PDFName.of("K"), ctx.obj([pRef1, pRef2, pRef3]));
taggedDoc.catalog.set(PDFName.of("StructTreeRoot"), sRootRef);
const taggedBytes = Array.from(await taggedDoc.save());

await page.evaluate(async (arr) => {
  const { bus } = await import("/src/ipc/bus.ts");
  const u8 = new Uint8Array(arr);
  bus.emit("document:openBytes", {
    name: "tag-crud-probe.pdf",
    bytes: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
  });
}, taggedBytes);
await page
  .waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    return useDocumentsStore.getState().getActive()?.name === "tag-crud-probe.pdf";
  }, null, { timeout: 8000 })
  .catch(() => {});

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Accessibility/i }).first().click();

const a11yDlg = page.locator("[data-a11y-dialog]").first();
await a11yDlg.waitFor({ state: "visible", timeout: 5000 });
const precheckBox = a11yDlg.locator('[data-testid="a11y-pdfua-precheck"]').first();
await precheckBox.waitFor({ state: "visible", timeout: 5000 });
d.check(
  /automated checks/i.test((await precheckBox.textContent()) || ""),
  "Accessibility dialog renders live PDF/UA Pre-Check results",
);

const tagTreeBox = a11yDlg.locator('[data-testid="a11y-tag-tree"]').first();
await page
  .waitForFunction(
    () => /Structure Tag Tree \(3\)/.test(document.querySelector('[data-testid="a11y-tag-tree"]')?.textContent ?? ""),
    null,
    { timeout: 8000 },
  )
  .catch(() => {});
d.check((await tagTreeBox.locator('[data-testid="a11y-sync-reading-order"]').count()) === 1, "Accessibility Tag Tree exposes Sync Reading Order button");
await d.pickSelect(tagTreeBox.locator('[data-testid="a11y-tag-add-role"]'), "/H1");
await tagTreeBox.locator('[data-testid="a11y-tag-add-title"]').fill("Sheet Header");
await tagTreeBox.locator('[data-testid="a11y-tag-add-btn"]').click();
await page
  .waitForFunction(
    () => /Added \/H1 tag node/i.test(document.querySelector('[data-testid="a11y-tag-tree"]')?.textContent ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
d.check(/Added \/H1 tag node/i.test(await tagTreeBox.innerText()), "Add Tag Node inserts new /H1 node");

await page.waitForFunction(
  () => {
    const b = document.querySelector('[data-testid="a11y-tag-artifact-0"]');
    return !!b && !b.hasAttribute("disabled");
  },
  null,
  { timeout: 5000 },
);
await tagTreeBox.locator('[data-testid="a11y-tag-artifact-0"]').click();
await page
  .waitForFunction(
    () => /Marked tag #1 as \/Artifact/i.test(document.querySelector('[data-testid="a11y-tag-tree"]')?.textContent ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
d.check(/Marked tag #1 as \/Artifact/i.test(await tagTreeBox.innerText()), "Artifact button converts tag node to /Artifact");

await page.waitForFunction(
  () => {
    const b = document.querySelector('[data-testid="a11y-tag-delete-0"]');
    return !!b && !b.hasAttribute("disabled");
  },
  null,
  { timeout: 5000 },
);
await tagTreeBox.locator('[data-testid="a11y-tag-delete-0"]').click();
await page
  .waitForFunction(
    () => /Removed \/Artifact tag node/i.test(document.querySelector('[data-testid="a11y-tag-tree"]')?.textContent ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
d.check(/Removed \/Artifact tag node/i.test(await tagTreeBox.innerText()), "Delete button removes tag node");

await page.waitForFunction(
  () => {
    const b = document.querySelector('[data-testid="a11y-sync-reading-order"]');
    return !!b && !b.hasAttribute("disabled");
  },
  null,
  { timeout: 8000 },
);
await tagTreeBox.locator('[data-testid="a11y-sync-reading-order"]').click();
await page
  .waitForFunction(
    () => {
      const txt = document.querySelector('[data-testid="a11y-tag-tree"]')?.textContent ?? "";
      return /Synced \d+ tag/i.test(txt) || /Structure tags already match page reading order/i.test(txt);
    },
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
d.check(
  /Synced \d+ tag/i.test(await tagTreeBox.innerText()) || /Structure tags already match page reading order/i.test(await tagTreeBox.innerText()),
  "Sync Reading Order -> Tag Tree executes cleanly",
);

await page.keyboard.press("Escape");
await a11yDlg.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 4. Track 5: Field Quick Bar Fit Page & Collab Universal Link ────────── */
await page.getByRole("button", { name: "View", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Field Quick Bar/i }).first().click();
const fitBtn = page.locator('[data-testid="field-zoom-fit"]').first();
await fitBtn.waitFor({ state: "visible", timeout: 5000 });
d.check((await fitBtn.count()) === 1, "Field Quick Bar renders Fit Page button");
await page.getByRole("button", { name: "View", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /Field Quick Bar/i }).first().click();
await fitBtn.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

d.check(await d.openPanel("Collaboration"), "Collaboration panel opens");
await page.evaluate(async () => {
  const { bus } = await import("/src/ipc/bus.ts");
  bus.emit("collab:handoff", {
    kind: "huddle",
    server: "https://collab.example.com",
    code: "HUD-9",
    source: "web",
  });
});
const copyUniversalBtn = page.locator('[data-testid="collab-copy-universal-link"]').first();
await copyUniversalBtn.waitFor({ state: "visible", timeout: 5000 });
d.check((await copyUniversalBtn.count()) === 1, "Collaboration panel banner exposes Copy Universal Link");
// Dismiss the auto-opened join modal if present
await page.keyboard.press("Escape");
await waitFrames(2);

/* ── 5. Track 6: RFI Closeout Controls & Action Wizard Multi-Doc Sources ── */
d.check(await d.openPanel("Flags"), "Flags panel opens");
await page.locator('[data-testid="flags-mode-punch"]').first().click();
await page.evaluate(async () => {
  const { useRfiLogStore } = await import("/src/state/rfiLogStore.ts");
  useRfiLogStore.getState().upsert({
    id: "rfi-probe-closeout",
    rfiNumber: "RFI-09",
    punchId: "punch-probe-09",
    punchNumber: "P-09",
    title: "Confirm slab edge detail",
    sheetLabel: "A-101",
    trade: "Structural",
    assignee: "Pat",
    status: "open",
  });
});
const rfiNote0 = page.locator('[data-testid="rfi-note-0"]').first();
await rfiNote0.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await page.locator('[data-testid="rfi-export-closeout"]').count()) === 1, "RFI Log renders Export Closeout button");
d.check((await page.locator('[data-testid="rfi-attach-0"]').count()) === 1, "RFI row renders Attach button");
d.check((await rfiNote0.count()) === 1, "RFI row renders Closeout response note input");
await rfiNote0.fill("Issued ASI-04 structural detail.");
await page
  .waitForFunction(async () => {
    const { useRfiLogStore } = await import("/src/state/rfiLogStore.ts");
    return useRfiLogStore.getState().entries.find((e) => e.id === "rfi-probe-closeout")?.responseNotes === "Issued ASI-04 structural detail.";
  }, null, { timeout: 5000 })
  .catch(() => {});
const savedNote = await page.evaluate(async () => {
  const { useRfiLogStore } = await import("/src/state/rfiLogStore.ts");
  return useRfiLogStore.getState().entries.find((e) => e.id === "rfi-probe-closeout")?.responseNotes;
});
d.check(savedNote === "Issued ASI-04 structural detail.", "RFI response note persists to rfiLogStore");

await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Script…$/ }).first().click();
const macroDlg = page.getByRole("dialog", { name: "Run a Macro over Many PDFs" }).first();
await macroDlg.waitFor({ state: "visible", timeout: 5000 });
d.check((await macroDlg.locator('[data-testid="macro-batch-pick-folder"]').count()) === 1, "Macro Runner exposes Choose Folder button");
d.check((await macroDlg.locator('[data-testid="macro-batch-use-set"]').count()) === 1, "Macro Runner exposes Use Open Set button");
await page.keyboard.press("Escape");

process.exit(await d.report("Tracks 2-6 post-0.9.15 features (Office exports, AcroJS warnings, PDF/UA Tag Tree, Field/Collab, RFI Closeout & Macro sources)"));
