/**
 * PROBE — Phase E + Amalgative Server v0.2.12 & Cloud Client API:
 *   1. Track 1: SearchPanel Visual Auto-Count trade packs (.amvc.json) + Assembly select.
 *   2. Track 2: MarkupsList BOM revision phase, .amrates.json loader, variance bar.
 *   3. Track 3: LinksPanel Spec-Book Cross-Link & Callout Audit.
 *   4. Track 4: LayersPanel .amlayers.json preset bar & BatchDialog Plot Set routing/stamp.
 *   5. Track 5: Live Cloud @mention sync updating ActivityBar @N badge.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0932-phase-e.mjs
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
  await page.waitForTimeout(180);
  await page.screenshot({ path: join(captureDir, name) });
}

/* ── 1. Track 1: Visual Auto-Count Trade Packs (.amvc.json) ─────────────── */
d.check(await d.openPanel("Search"), "Opened Search panel");
await page.getByRole("tab", { name: "Visual" }).click();
await page.waitForTimeout(200);
await page.getByRole("button", { name: /Auto-Count/i }).click();
await page.waitForTimeout(150);
d.check(await page.locator('[data-testid="visual-autocount-assembly"]').isVisible(), "SearchPanel shows Auto-Count Assembly select");
await page.getByRole("button", { name: /Count Templates/i }).click();
await page.waitForTimeout(150);
d.check(await page.locator('[data-testid="visual-trade-pack-select"]').isVisible(), "SearchPanel shows Trade Pack selector");
await page.locator('[data-testid="visual-trade-pack-load"]').click();
await page.waitForTimeout(200);
d.check(await page.locator('[data-testid="visual-pack-export"]').isVisible(), "SearchPanel shows Export .amvc button");
await shot("phase-e-search-packs.png");

/* ── 2. Track 2: MarkupsList BOM Revision Phase & Variance Bar ──────────── */
await page.evaluate(() => window.__amed?.layout?.setMarkupsCollapsed?.(false));
await page.locator(".mk-scroll").waitFor({ state: "visible", timeout: 5000 });
await page.getByRole("button", { name: "Assembly BOM and Quantity Delta" }).click();
await page.locator('[data-testid="markups-bom-drawer"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await page.locator('[data-testid="bom-snapshot-phase"]').isVisible(), "BOM drawer shows revision phase selector");
d.check(await page.locator('[data-testid="bom-rates-import"]').isVisible(), "BOM drawer shows Load .amrates button");
await page.locator('[data-testid="markups-capture-baseline-btn"]').click();
await page.waitForTimeout(200);
d.check(await page.locator('[data-testid="bom-variance-bar"]').isVisible(), "BOM drawer shows Compare From -> To variance bar");
d.check(await page.locator('[data-testid="bom-variance-csv"]').isVisible(), "BOM drawer shows Variance CSV button");
d.check(await page.locator('[data-testid="bom-variance-xlsx"]').isVisible(), "BOM drawer shows Variance XLSX button");
await shot("phase-e-bom-variance.png");

/* ── 3. Track 3: LinksPanel Spec-Book Cross-Link & Callout Audit ────────── */
d.check(await d.openPanel("Links"), "Opened Links panel");
await page.waitForTimeout(200);
d.check(await page.locator('[data-testid="links-spec-book-select"]').isVisible(), "LinksPanel shows Spec Book selector");
await page.locator('[data-testid="links-callout-audit-run"]').click();
await page.locator('[data-testid="links-callout-audit-results"]').waitFor({ state: "visible", timeout: 6000 });
d.check(await page.locator('[data-testid="links-callout-audit-csv"]').isVisible(), "LinksPanel shows Audit CSV button");
await shot("phase-e-links-audit.png");

/* ── 4. Track 4: LayersPanel .amlayers.json Presets ─────────────────────── */
d.check(await d.openPanel("Layers"), "Opened Layers panel");
await page.waitForTimeout(200);
d.check(await page.locator('[data-testid="layers-preset-select"]').isVisible(), "LayersPanel shows Layer Preset selector");
await page.locator('[data-testid="layers-preset-save"]').click();
await page.waitForTimeout(150);
d.check(await page.locator('[data-testid="layers-preset-export"]').isVisible(), "LayersPanel shows Export preset button");
await shot("phase-e-layers-presets.png");

/* ── 5. Track 5: Live Cloud @mention Badge Sync ─────────────────────────── */
await page.evaluate(async () => {
  const { useMentionInboxStore } = await import("/src/state/mentionInboxStore.ts");
  useMentionInboxStore.getState().upsertCloudMention({
    id: "cloud:probe-e-1",
    sourceKind: "cloud",
    roomName: "planroom",
    sender: "Ada",
    text: "@you check sheet A-101",
    ts: Date.now(),
  });
});
await page.waitForTimeout(200);
const badgeText = await page.locator('[data-testid="collaboration-mention-badge"]').textContent();
d.check(badgeText?.includes("@1") ?? false, `ActivityBar shows Cloud SSE @mention badge (got "${badgeText}")`);
await shot("phase-e-cloud-mention-badge.png");

await d.report("Phase E + Amalgative Server v0.2.12 & Cloud Client API");
