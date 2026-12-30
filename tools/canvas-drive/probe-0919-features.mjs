/**
 * PROBE — Track 3–5 Wave-2 Readiness Features:
 *   1. 3D .ambd color-coded revision diff filters (`m3d-diff-filter-all/added/modified/removed`) + Clear
 *   2. Sets menu `Publish ▸ Push Set Bid to Sequence…`
 *   3. Accessibility Tag Tree inline `/Alt` editing, sibling `↑`/`↓` reordering, & `a11y-apply-tags`
 *   4. Flags Punch List persisted Field RFI Log (`punch-rfi-log`, `rfi-export-csv`, `rfi-export-pdf`, `rfi-status-0`)
 *   5. Redaction expanded AEC presets, custom preset save (`redact-save-preset`), & Pre-Burn Review Checklist (`redact-review-drawer`)
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0919-features.mjs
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

/* ── 1. 3D Viewport Color-Coded .ambd Revision Diff Filters + Clear ─────── */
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
    {
      id: "beam-old",
      name: "Header B0",
      category: "beam",
      level: "lvl-1",
      location: { start: { x: 0, y: 1200 }, end: { x: 2400, y: 1200 } },
      parameters: { width: 200, depth: 300 },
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
await m3dPanel.locator('[data-testid="m3d-ambd-diff-file"]').first().waitFor({ state: "visible", timeout: 8000 });
await m3dPanel.locator('[data-testid="m3d-ambd-diff-file"]').setInputFiles({
  name: "tower-r2.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(ambdV2)),
});

const diffSummary = m3dPanel.locator('[data-testid="m3d-ambd-diff-summary"]').first();
await diffSummary.waitFor({ state: "visible", timeout: 8000 });

for (const kind of ["all", "added", "modified", "removed"]) {
  d.check((await m3dPanel.locator(`[data-testid="m3d-diff-filter-${kind}"]`).count()) === 1, `3D diff renders ${kind} filter chip`);
}
await m3dPanel.locator('[data-testid="m3d-diff-filter-added"]').click();
await page
  .waitForFunction(
    () => /active/.test(document.querySelector('[data-testid="m3d-diff-filter-added"]')?.getAttribute("class") ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
d.check(
  /active/.test((await m3dPanel.locator('[data-testid="m3d-diff-filter-added"]').getAttribute("class")) || ""),
  "3D diff Added filter chip activates on click",
);
await m3dPanel.locator('[data-testid="m3d-diff-filter-modified"]').click();
await page
  .waitForFunction(
    () => /active/.test(document.querySelector('[data-testid="m3d-diff-filter-modified"]')?.getAttribute("class") ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
d.check(
  /active/.test((await m3dPanel.locator('[data-testid="m3d-diff-filter-modified"]').getAttribute("class")) || ""),
  "3D diff Modified filter chip activates on click",
);
await m3dPanel.locator('[data-testid="m3d-diff-filter-all"]').click();
await diffSummary.getByRole("button", { name: "Clear", exact: true }).click();
await diffSummary.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
d.check((await m3dPanel.locator('[data-testid="m3d-ambd-diff-summary"]').count()) === 0, "Clearing 3D diff removes diff summary & restores baseline");

/* ── 2. Sets Menu: Publish ▸ Push Set Bid to Sequence… ─────────────────── */
d.check(await d.openPanel("Sets"), "Sets panel opens");
await page.getByRole("button", { name: "Sets ▾", exact: true }).first().click();
const setsMenu = page.locator('.uisel-popup, [role="menu"]').first();
await setsMenu.waitFor({ state: "visible", timeout: 5000 });
d.check(
  /Publish ▸ Push Set Bid to Sequence…/i.test(await setsMenu.innerText()),
  "Sets menu exposes Publish ▸ Push Set Bid to Sequence…",
);
await page.keyboard.press("Escape");
await setsMenu.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 3. Accessibility Tag Tree /Alt editing & sibling reordering ───────── */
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
    name: "tagged-alt-reorder.pdf",
    bytes: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
  });
}, taggedBytes);
await page
  .waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    return useDocumentsStore.getState().getActive()?.name === "tagged-alt-reorder.pdf";
  }, null, { timeout: 8000 })
  .catch(() => {});

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Accessibility/i }).first().click();
const a11yDlg = page.locator("[data-a11y-dialog]").first();
await a11yDlg.waitFor({ state: "visible", timeout: 5000 });
const tagTreeBox = a11yDlg.locator('[data-testid="a11y-tag-tree"]').first();
await tagTreeBox.waitFor({ state: "visible", timeout: 5000 });

const alt0 = tagTreeBox.locator('[data-testid="a11y-tag-alt-0"]').first();
await alt0.fill("North elevation detail");
await tagTreeBox.locator('[data-testid="a11y-tag-down-0"]').first().click();
await waitFrames(2);
await tagTreeBox.locator('[data-testid="a11y-apply-tags"]').first().click();
await page
  .waitForFunction(
    () => /Updated \d+ structure tag change/i.test(document.querySelector('[data-testid="a11y-tag-tree"]')?.textContent ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});

const tagText = await tagTreeBox.innerText();
d.check(/Updated \d+ structure tag change/i.test(tagText), "Applying Tag Tree /Alt edit and move reports updated count");
d.check(
  /\/P\b/.test(await tagTreeBox.locator('[data-testid="a11y-tag-role-0"]').innerText()) &&
    (await tagTreeBox.locator('[data-testid="a11y-tag-alt-1"]').inputValue()) === "North elevation detail",
  "Reordered Tag Tree reloads /P first and persists /Alt on moved /Figure node",
);
await page.keyboard.press("Escape");
await a11yDlg.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 4. Flags Punch List: Persisted Field RFI Log ───────────────────────── */
d.check(await d.openPanel("Flags"), "Flags panel opens");
await page.locator('[data-testid="flags-mode-punch"]').first().click();
await page.evaluate(async () => {
  const { useRfiLogStore } = await import("/src/state/rfiLogStore.ts");
  useRfiLogStore.getState().upsert({
    id: "rfi-probe-01",
    rfiNumber: "RFI-01",
    punchId: "punch-probe-01",
    punchNumber: "P-01",
    title: "Confirm beam bearing elevation",
    sheetLabel: "A-101",
    trade: "Structural",
    assignee: "Jordan",
    status: "draft",
    dueDate: "2026-12-31",
  });
});

const rfiLogBox = page.locator('[data-testid="punch-rfi-log"]').first();
await rfiLogBox.waitFor({ state: "visible", timeout: 5000 });
d.check((await rfiLogBox.locator('[data-testid="rfi-export-csv"]').count()) === 1, "RFI Log renders CSV export button");
d.check((await rfiLogBox.locator('[data-testid="rfi-export-pdf"]').count()) === 1, "RFI Log renders PDF export button");
const statusSel0 = rfiLogBox.locator('[data-testid="rfi-status-0"]').first();
await d.pickSelect(statusSel0, /Answered/i);
await page
  .waitForFunction(async () => {
    const { useRfiLogStore } = await import("/src/state/rfiLogStore.ts");
    return useRfiLogStore.getState().entries.find((e) => e.id === "rfi-probe-01")?.status === "answered";
  }, null, { timeout: 5000 })
  .catch(() => {});
const persistedStatus = await page.evaluate(async () => {
  const { useRfiLogStore } = await import("/src/state/rfiLogStore.ts");
  return useRfiLogStore.getState().entries.find((e) => e.id === "rfi-probe-01")?.status;
});
d.check(persistedStatus === "answered", "RFI Log status selector updates persisted store state");

/* ── 5. Redaction Expanded AEC Presets, Save Preset & Pre-Burn Checklist ── */
d.check(await d.openPanel("Redaction"), "Redaction panel opens");
await page.getByRole("combobox", { name: "PII pattern presets", exact: true }).first().click();
const presetPopup = page.locator(".uisel-popup").first();
await presetPopup.waitFor({ state: "visible", timeout: 5000 });
const presetMenuText = await presetPopup.innerText();
d.check(
  /Currency \/ Bid Cost/i.test(presetMenuText) && /PE \/ License #/i.test(presetMenuText),
  "SearchRedact exposes expanded AEC pattern presets",
);
await page.keyboard.press("Escape");
await presetPopup.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

const searchInput = page.getByLabel("Text to search for and redact", { exact: true }).first();
await searchInput.fill("RFI-\\d{3,4}");
await page.locator('[data-testid="redact-save-preset"]').first().click();
await waitFrames(2);
await page.getByRole("combobox", { name: "PII pattern presets", exact: true }).first().click();
const presetPopup2 = page.locator(".uisel-popup").first();
await presetPopup2.waitFor({ state: "visible", timeout: 5000 });
d.check(/RFI-\\d\{3,4\} ★/.test(await presetPopup2.innerText()), "Save Preset adds custom redaction regex preset");
await page.keyboard.press("Escape");
await presetPopup2.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

await page.getByRole("button", { name: "Rectangle", exact: true }).first().click();
await d.dragCanonical(120, 380, 320, 420);
await page.getByRole("button", { name: /^Apply\s*\(1\)…$/ }).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
await page.getByRole("button", { name: "Rectangle", exact: true }).first().click();
await d.dragCanonical(120, 460, 320, 500);
await page.getByRole("button", { name: /^Apply\s*\(2\)…$/ }).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});

await page.getByRole("button", { name: /^Apply\s*\(2\)…$/ }).first().click();
const reviewDrawer = page.locator('[data-testid="redact-review-drawer"]').first();
await reviewDrawer.waitFor({ state: "visible", timeout: 5000 });
d.check(/p\.1:\s*2/i.test((await reviewDrawer.textContent()) || ""), "Pre-Burn Review Checklist shows per-page mark count (p.1: 2)");
await reviewDrawer.locator('input[type="checkbox"]').first().uncheck();
await page
  .waitForFunction(
    () => /p\.1:\s*1/i.test(document.querySelector('[data-testid="redact-review-drawer"]')?.textContent ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
d.check(
  /p\.1:\s*1/i.test((await reviewDrawer.textContent()) || "") && (await page.getByRole("button", { name: "Purge 1 now", exact: true }).count()) === 1,
  "Unchecking a mark in Pre-Burn Review Checklist updates burn count to 1",
);
await page.getByRole("button", { name: "Cancel", exact: true }).first().click();

process.exit(await d.report("Wave-2 readiness features (3D diff, Sequence push, Tag Tree, RFI log, Redaction checklist)"));
