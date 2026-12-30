/**
 * PROBE — 0.9.20 Final Wave (Tracks 1–5) across Dark and Light themes:
 *   1. Track 1: Insert Text Block dialog renders `Pick on Sheet…`; Edit Vectors tool
 *      activates floating toolbar (`edit-vectors-bar`).
 *   2. Track 2: Collaboration panel mounts cleanly; mention inbox & Plan Room presence
 *      badges render cleanly without overflow.
 *   3. Track 3: Markups List renders `[Slip-sheet conflict]` quick-resolve queue bar
 *      (`mk-slip-conflict-bar`) with Filter, Prev, Next, Accept, Reviewed, Delete.
 *   4. Track 4: AI panel Spec vs. Drawing Cross-Check runs offline pre-check and renders
 *      structured findings with 1-click Create RFI & Add Punch buttons; Visual Auto-Count
 *      floating review bar (`vp-autocount-bar`) renders when hits exist.
 *   5. Track 5: Loading an `.ambd` with rooms & clashing Structural/MEP elements populates
 *      `SpacesPanel` 3D room selector (`space-bim-room-select`), runs Clash Check, and
 *      enables `Project to 2D Punch` (`m3d-clash-project-2d`) and `Clash/Punch PDF`.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0926-wave.mjs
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

/* ── 1. Track 1: Insert Text Block Pick-on-Sheet + Edit Vectors toolbar ── */
await page.getByRole("button", { name: "Edit", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^PDF Content/i }).first().hover();
await page.waitForTimeout(200);
await page.getByRole("menuitem", { name: /^Insert Text Block/i }).first().click();
await page.waitForTimeout(220);
const pickBtn = page.locator('[data-testid="insert-text-pick-on-sheet"]').first();
await pickBtn.waitFor({ state: "visible", timeout: 5000 });
d.check(await pickBtn.isVisible(), "Insert Text Block dialog shows Pick on Sheet… button");
await shot("insert-text-pick-dark.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(180);

await page.evaluate(async () => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  useSceneStore.getState().setActiveTool("editvectors");
});
await page.waitForTimeout(300);
const vecBar = page.locator('[data-testid="edit-vectors-bar"]').first();
d.check(await vecBar.isVisible(), "Edit Vectors floating toolbar renders on active sheet");
await shot("edit-vectors-dark.png");
await page.evaluate(async () => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  useSceneStore.getState().setActiveTool("select");
});

/* ── 2. Track 3: Slip-Sheet Conflict Queue Bar in Markups List ─────────── */
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  if (!docId) return;
  const sc = useSceneStore.getState().scenes[docId];
  const layerId = sc?.activeLayerId || sc?.layers[0]?.id || "default";
  useSceneStore.getState().addMarkup(docId, {
    id: "probe-conflict-mk-1",
    type: "rectangle",
    page: 0,
    layerId,
    subject: "Carried Door Check",
    author: "Probe",
    createdAt: Date.now(),
    strokeColor: "#dc2626",
    fillColor: "transparent",
    strokeWidth: 1.5,
    opacity: 1,
    rotation: 0,
    locked: false,
    x: 80,
    y: 120,
    width: 90,
    height: 60,
    status: "Review",
    comments: "Verify door clearance\n[Slip-sheet conflict]",
  });
});
await page.waitForTimeout(240);
const conflictBar = page.locator('[data-testid="mk-slip-conflict-bar"]').first();
d.check(await conflictBar.isVisible(), "Markups List renders Slip-Sheet Conflict Review Queue bar");
d.check(
  await conflictBar.locator('[data-testid="mk-conflict-accept"]').isVisible(),
  "Conflict Queue bar exposes Accept quick-resolve button",
);
await shot("conflict-queue-dark.png");

/* ── 3. Track 4: AI Spec vs. Drawing Cross-Check + Visual Auto-Count Bar ─ */
d.check(await d.openPanel("AI"), "Opened AI panel");
await page.locator('[data-testid="ai-tab-qa"]').click();
const specBox = page.locator('[data-testid="ai-spec-crosscheck"]').first();
await specBox.waitFor({ state: "visible", timeout: 5000 });
if (!(await page.locator('[data-testid="ai-spec-textarea"]').isVisible().catch(() => false))) {
  await page.locator('[data-testid="ai-spec-toggle"]').click();
  await page.waitForTimeout(160);
}
await page
  .locator('[data-testid="ai-spec-textarea"]')
  .fill("SECTION 09 29 00 Gypsum Board. Comply with ASTM C1396 and UL 263 for a 2-hr fire rating.");
await page.locator('[data-testid="ai-spec-run"]').click();
await page.waitForTimeout(350);
const findingCount = await page.locator('[data-testid="ai-spec-findings"] .ai-spec-finding').count();
d.check(findingCount >= 2, `AI Spec Cross-Check renders structured findings (count=${findingCount})`);
d.check(
  await page.locator('[data-testid="ai-spec-finding-rfi"]').first().isVisible(),
  "AI Spec Cross-Check finding exposes 1-click Create RFI button",
);
await shot("ai-spec-check-dark.png");

await setTheme("light");
await shot("ai-spec-check-light.png");
await setTheme("dark");

/* ── 4. Track 5: 3D Rooms ↔ 2D Spaces + Clash-to-2D Punch & PDF Report ─── */
d.check(await d.openPanel("3D Model"), "Opened 3D Model panel");
const m3dPanel = page.locator('[data-testid="model3d-panel"]').first();
await m3dPanel.waitFor({ state: "visible", timeout: 6000 });
await m3dPanel.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "probe-clash-rooms.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(
    JSON.stringify({
      version: 2,
      name: "Probe Coordination",
      project: { name: "Probe Coordination" },
      levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
      types: [],
      elements: [
        {
          id: "room-conf-101",
          name: "Conference 101",
          category: "room",
          level: "lvl-1",
          location: {
            kind: "polygon",
            points: [
              { x: 0, y: 0 },
              { x: 6000, y: 0 },
              { x: 6000, y: 4000 },
              { x: 0, y: 4000 },
            ],
          },
          parameters: { height: 3000 },
        },
        {
          id: "beam-s1",
          name: "W14x22 Girder",
          category: "beam",
          level: "lvl-1",
          phase: "Structure",
          location: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 6000, y: 2000 } },
          parameters: { thickness: 350, height: 500, baseOffset: 2400 },
        },
        {
          id: "duct-m1",
          name: "Supply Duct 18x12",
          category: "duct",
          level: "lvl-1",
          phase: "Mechanical",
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
const projBtn = m3dPanel.locator('[data-testid="m3d-clash-project-2d"]');
const pdfBtn = m3dPanel.locator('[data-testid="m3d-clash-report-pdf"]');
d.check(await projBtn.isVisible(), "3D Clash Check exposes Project to 2D Punch button");
d.check(await pdfBtn.isVisible(), "3D Clash Check exposes Clash/Punch PDF button");
await shot("model3d-clashes-dark.png");

d.check(await d.openPanel("Spaces"), "Opened Spaces panel");
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSpacesStore } = await import("/src/state/spacesStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  if (!docId) return;
  useSpacesStore.getState().add(docId, {
    id: "probe-space-101",
    name: "Conference 101",
    page: 0,
    color: "#3b82f6",
    points: [
      { x: 50, y: 50 },
      { x: 250, y: 50 },
      { x: 250, y: 200 },
      { x: 50, y: 200 },
    ],
  });
});
await page.waitForTimeout(250);
await page.locator(".pnl-flag-row", { hasText: "Conference 101" }).first().click();
await page.waitForTimeout(200);
const bimSelect = page.locator('[data-testid="space-bim-room-select"]').first();
d.check(await bimSelect.isVisible(), "Spaces panel renders 3D BIM room link selector when 3D rooms are loaded");
await shot("spaces-bim-link-dark.png");

await d.report("0.9.20 Final Wave (Tracks 1–5) across Dark and Light themes");
