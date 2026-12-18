/**
 * PROBE — Visual Search & Auto-Count on the bundled 2-sheet Sample Drawing:
 * opens File ▸ Open Sample Drawing, selects a workstation symbol region on
 * A-101 (1224×792 pt), finds all four identical workstations across the sheet,
 * applies Count markups, and surfaces reusable Count Templates.
 *
 *   node tools/canvas-drive/probe-visual-search.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const SAMPLE_SHEET = { w: 1224, h: 792 };

const d = await open({ expectSheet: false });
const { page } = d;

/* ── 1. Close initial sample.pdf and click Start Screen ▸ Open Sample Drawing ─ */
await page.locator(".dv-default-tab-action").first().click();
await page.locator('[data-testid="start-open-sample"]').waitFor({ state: "visible", timeout: 5000 });
await page.locator('[data-testid="start-open-sample"]').click();
d.check(true, "Start Screen Open Sample Drawing is present and clicked");
await page.waitForTimeout(1500);

const sampleReady = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const st = useDocumentsStore.getState();
  const doc = st.documents.find((x) => x.id === st.activeDocId);
  return doc ? doc.pageCount : 0;
});
d.check(sampleReady >= 2, `Sample Drawing loaded (${sampleReady} pages)`);

/* ── 2. Open Search ▸ Visual and drag around workstation #1 ──────────────── */
d.check(await d.openPanel("Search"), "Search panel opens");
const visualTab = page.getByRole("tab", { name: "Visual", exact: true });
await visualTab.click();
await page.waitForTimeout(300);

const pickBtn = page.getByRole("button", { name: "Select an Area", exact: true });
d.check((await pickBtn.count()) === 1, "Select an Area button renders");
await pickBtn.click();
await page.waitForTimeout(300);

await d.dragCanonical(469, 224, 553, 280, { size: SAMPLE_SHEET });
const previewImg = page.locator('.pnl-visual-preview img[alt="Selected area"]');
await previewImg.waitFor({ state: "visible", timeout: 6000 });
d.check((await previewImg.count()) === 1, "visual template preview image captured");

/* ── 3. Run Visual Search and verify >= 4 workstation hits ───────────────── */
const searchBtn = page.locator(".pnl-wrap").getByRole("button", { name: "Search", exact: true });
await searchBtn.click();

await page.waitForFunction(
  () => document.querySelectorAll(".pnl-visual-hit").length >= 4,
  null,
  { timeout: 12000 },
);
const hitCount = await page.locator(".pnl-visual-hit").count();
d.check(hitCount >= 4, `Visual Search found ${hitCount} matching regions (>= 4)`);

/* ── 4. Check All hits, Apply Count, and verify Count Templates appear ───── */
const checkAll = page.locator(".pnl-wrap label", { hasText: /^All$/ }).locator('input[type="checkbox"]').first();
await checkAll.check();
await page.waitForTimeout(200);

const applyBtn = page.getByRole("button", { name: /^Apply Count \(\d+\)$/ });
d.check((await applyBtn.count()) === 1 && (await applyBtn.isEnabled()), "Apply Count button is enabled after checking hits");
await applyBtn.click();
await page.waitForTimeout(500);

const placedCount = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const id = useDocumentsStore.getState().activeDocId;
  return id
    ? (useSceneStore.getState().scenes[id]?.markups.filter((m) => m.type === "count").length ?? 0)
    : 0;
});
d.check(placedCount >= 4, `Apply Count placed ${placedCount} count markups`);

const tplDisclosure = page.locator(".pnl-disclosure", { hasText: /Count Templates/ }).first();
if ((await tplDisclosure.getAttribute("aria-expanded")) !== "true") {
  await tplDisclosure.click();
}
const templates = page.locator('[data-testid="visual-count-templates"]');
await templates.waitFor({ state: "visible", timeout: 5000 });
d.check((await templates.count()) === 1, "Count Templates section renders after Apply Count");

process.exit(await d.report("Visual Search & Auto-Count"));
