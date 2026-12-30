/**
 * PROBE — 0.9.21 Wave (Tracks 1–5) across Dark and Light themes:
 *   1. Track 1: Create PDF from Files dialog exposes Bookmarks & Cover Sheet toggles + title input.
 *   2. Track 2: Collect Form Data dialog exposes multi-format (.pdf/.xfdf/.fdf) picker & format selector.
 *   3. Track 3: Edit Vectors v2 toolbar exposes opacity %, dash selector, duplicate button.
 *   4. Track 4: AI Multi-Sheet Spec Audit exposes Scope selector, Compliance Matrix chips, bulk RFI/Punch buttons.
 *   5. Track 4: Visual Search renders confidence tier pills & High Only button in floating review bar.
 *   6. Track 5: 3D Model Clash Check renders collapsible grouped clashes (`m3d-clash-groups`) with status select.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0927-wave.mjs
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { open } from "./drive.mjs";

const captureDir = process.env.CAPTURE_DIR || "";
if (captureDir) mkdirSync(captureDir, { recursive: true });

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(700);

async function shot(name) {
  if (!captureDir) return;
  await page.waitForTimeout(160);
  await page.screenshot({ path: join(captureDir, name) });
}

async function setTheme(preset) {
  await page.evaluate(async (p) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: p } }));
  }, preset);
  await page.waitForTimeout(220);
}

/* ── 1. Track 1: Create PDF from Files (Cover Sheet + Bookmarks) ────────── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Create PDF from Files/i }).first().click();
const bmToggle = page.locator('[data-testid="cff-bookmarks-toggle"]').first();
await bmToggle.waitFor({ state: "visible", timeout: 5000 });
const coverToggle = page.locator('[data-testid="cff-cover-toggle"]').first();
d.check(await bmToggle.isVisible(), "Create PDF from Files shows Bookmarks toggle");
d.check(await coverToggle.isVisible(), "Create PDF from Files shows Cover Sheet toggle");
await coverToggle.check();
const coverTitle = page.locator('[data-testid="cff-cover-title"]').first();
await coverTitle.waitFor({ state: "visible", timeout: 3000 });
d.check(await coverTitle.isVisible(), "Checking Cover Sheet reveals Cover Title input");
await shot("create-from-files-dark.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

/* ── 2. Track 2: Collect Form Data (.pdf/.xfdf/.fdf + .xlsx) ────────────── */
await page.getByRole("button", { name: "Automate", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Collect Form Data/i }).first().click();
const addBtn = page.locator('[data-testid="form-resp-add-files"]').first();
await addBtn.waitFor({ state: "visible", timeout: 5000 });
d.check(await addBtn.isVisible(), "Collect Form Data dialog exposes Add PDF / XFDF / FDF button");
d.check(await page.locator('[data-testid="form-resp-format"]').first().isVisible(), "Collect Form Data shows format selector");
await page.locator('[data-testid="form-resp-file-input"]').setInputFiles({
  name: "response-a.xfdf",
  mimeType: "application/vnd.adobe.xfdf",
  buffer: Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><xfdf xmlns="http://ns.adobe.com/xfdf/"><fields><field name="Inspector"><value>Jordan</value></field><field name="Status"><value>Approved</value></field></fields></xfdf>`,
    "utf8",
  ),
});
await page.waitForTimeout(150);
await page.getByRole("button", { name: /Scan Responses/i }).click();
const summaryStrip = page.locator('[data-testid="form-resp-summary"]').first();
await summaryStrip.waitFor({ state: "visible", timeout: 5000 });
d.check(await summaryStrip.isVisible(), "Collect Form Data renders completion summary pills after scanning XFDF");
await shot("form-response-tracker-dark.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

/* ── 3. Track 3: Edit Vectors v2 floating toolbar ───────────────────────── */
await page.evaluate(async () => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  useSceneStore.getState().setActiveTool("editvectors");
});
await page.waitForTimeout(450);
await page.evaluate(async () => {
  const { useEditVectorStore } = await import("/src/state/editVectorStore.ts");
  const vecs = useEditVectorStore.getState().vectors;
  if (vecs.length > 0) useEditVectorStore.getState().setSelectedId(vecs[0].id);
});
await page.waitForTimeout(220);
const vecBar = page.locator('[data-testid="edit-vectors-bar"]').first();
await vecBar.waitFor({ state: "visible", timeout: 5000 });
d.check(await vecBar.locator('[data-testid="edit-vectors-opacity"]').isVisible(), "Edit Vectors v2 shows Opacity % control");
d.check(await vecBar.locator('[data-testid="edit-vectors-dash"]').isVisible(), "Edit Vectors v2 shows Dash selector");
d.check(await vecBar.locator('[data-testid="edit-vectors-duplicate"]').isVisible(), "Edit Vectors v2 shows Duplicate button");
await shot("edit-vectors-v2-dark.png");
await page.evaluate(async () => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  useSceneStore.getState().setActiveTool("select");
});

/* ── 4. Track 4: AI Multi-Sheet Spec Audit + Compliance Matrix ──────────── */
d.check(await d.openPanel("AI"), "Opened AI panel");
await page.locator('[data-testid="ai-tab-qa"]').click();
const scopeSel = page.locator('[data-testid="ai-spec-scope"]').first();
if (!(await scopeSel.isVisible().catch(() => false))) {
  await page.locator('[data-testid="ai-spec-toggle"]').click();
  await page.waitForTimeout(160);
}
await scopeSel.waitFor({ state: "visible", timeout: 5000 });
d.check(await scopeSel.isVisible(), "AI Spec Cross-Check exposes multi-sheet Scope selector");
await d.pickSelect(scopeSel, /All Open Docs/i);
await page
  .locator('[data-testid="ai-spec-textarea"]')
  .fill("SECTION 09 29 00 Gypsum Board. Comply with ASTM C1396 and UL 263 for a 2-hr fire rating.");
await page.locator('[data-testid="ai-spec-run"]').click();
await page.waitForTimeout(450);
const matrix = page.locator('[data-testid="ai-spec-matrix"]').first();
await matrix.waitFor({ state: "visible", timeout: 5000 });
await matrix.scrollIntoViewIfNeeded();
d.check(await matrix.isVisible(), "AI Multi-Sheet Spec Audit renders compliance matrix chips");
d.check(await page.locator('[data-testid="ai-spec-bulk-rfi"]').isVisible(), "AI Spec Audit exposes bulk Create All RFIs");
d.check(await page.locator('[data-testid="ai-spec-bulk-punch"]').isVisible(), "AI Spec Audit exposes bulk Add All Punches");
await shot("ai-spec-matrix-dark.png");

/* ── 5. Track 4: Visual Auto-Count Confidence Tiers & High Only ─────────── */
d.check(await d.openPanel("Search"), "Opened Search panel");
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSearchStore } = await import("/src/state/searchStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  if (!docId) return;
  const st = useSearchStore.getState();
  st.setMode("visual");
  useSearchStore.setState({
    visualMinScore: 0.5,
    visualResults: [
      { id: "vh-1", docId, page: 0, score: 0.93, rotation: 0, thumbnail: "", bounds: { minX: 40, minY: 40, maxX: 80, maxY: 80 } },
      { id: "vh-2", docId, page: 0, score: 0.74, rotation: 0, thumbnail: "", bounds: { minX: 120, minY: 40, maxX: 160, maxY: 80 } },
      { id: "vh-3", docId, page: 0, score: 0.58, rotation: 0, thumbnail: "", bounds: { minX: 200, minY: 40, maxX: 240, maxY: 80 } },
    ],
    checked: new Set(["vh-1", "vh-2", "vh-3"]),
  });
});
await page.waitForTimeout(280);
const tiers = page.locator('[data-testid="visual-confidence-tiers"]').first();
await tiers.waitFor({ state: "visible", timeout: 5000 });
d.check(await tiers.isVisible(), "Search Visual mode shows confidence tier pills");
d.check(await page.locator('[data-testid="visual-verify-borderline"]').isVisible(), "Search Visual mode shows AI Verify Borderline");
const highOnlyBtn = page.locator('[data-testid="vp-autocount-high-only"]').first();
d.check(await highOnlyBtn.isVisible(), "Floating Auto-Count bar exposes High Only button");
await highOnlyBtn.click();
await page.waitForTimeout(180);
await shot("visual-confidence-tiers-dark.png");

/* ── 6. Track 5: 3D Model Clash Groups & Light theme check ──────────────── */
d.check(await d.openPanel("3D Model"), "Opened 3D Model panel");
const m3dPanel = page.locator('[data-testid="model3d-panel"]').first();
await m3dPanel.waitFor({ state: "visible", timeout: 6000 });
await m3dPanel.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "probe-0927-clashes.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(
    JSON.stringify({
      version: 2,
      name: "Probe 0927 BIM",
      project: { name: "Probe 0927 BIM" },
      levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
      types: [],
      elements: [
        {
          id: "room-101",
          name: "Lobby 101",
          category: "room",
          level: "lvl-1",
          location: { kind: "polygon", points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }] },
          parameters: { height: 3000 },
        },
        {
          id: "beam-1",
          name: "W14 Girder",
          category: "beam",
          level: "lvl-1",
          location: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 5000, y: 2000 } },
          parameters: { thickness: 350, height: 500, baseOffset: 2400 },
        },
        {
          id: "duct-1",
          name: "Supply Duct",
          category: "duct",
          level: "lvl-1",
          location: { kind: "line", start: { x: 2500, y: 0 }, end: { x: 2500, y: 4000 } },
          parameters: { thickness: 450, height: 350, baseOffset: 2500 },
        },
      ],
    }),
    "utf8",
  ),
});
await page.waitForTimeout(800);
await m3dPanel.locator('[data-testid="m3d-clash-btn"]').click();
await page.waitForTimeout(350);
const clashGroups = m3dPanel.locator('[data-testid="m3d-clash-groups"]').first();
await clashGroups.waitFor({ state: "visible", timeout: 5000 });
await clashGroups.scrollIntoViewIfNeeded();
d.check(await clashGroups.isVisible(), "3D Model Clash Check renders collapsible clash groups panel");
await shot("model3d-clash-groups-dark.png");

await setTheme("light");
await shot("model3d-clash-groups-light.png");
await setTheme("dark");

await d.report("0.9.21 Wave (Tracks 1–5) across Dark and Light themes");
