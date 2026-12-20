/**
 * PROBE — Phase D (1.0.0-rc.1 Stabilization):
 *   1. ARIA landmarks & live regions (`main.stage`, `footer.statusbar`, `status-sr-live`,
 *      notice/error `.menubar-msgrow`, SearchPanel `.pnl-count`).
 *   2. 1,000-markup live virtualization inside Markups List (`tbody tr.mk-row` bounded,
 *      zero horizontal overflow, zero page errors).
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0931-phase-d.mjs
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

/* ── 1. ARIA landmarks & live regions ───────────────────────────────────── */
const landmarks = await page.evaluate(() => {
  const main = document.querySelector('main.stage[aria-label="Document workspace"]');
  const footer = document.querySelector('footer.statusbar[aria-label="Status bar"]');
  const srLive = document.querySelector('[data-testid="status-sr-live"][role="status"][aria-live="polite"]');
  return {
    hasMain: Boolean(main),
    hasFooter: Boolean(footer),
    hasSrLive: Boolean(srLive),
    srText: srLive?.textContent?.trim() ?? "",
  };
});
d.check(landmarks.hasMain, 'main.stage has aria-label="Document workspace"');
d.check(landmarks.hasFooter, 'footer.statusbar has aria-label="Status bar"');
d.check(
  landmarks.hasSrLive && landmarks.srText.includes("Page"),
  `status-sr-live announces page context (got "${landmarks.srText}")`,
);

// Trigger notice → polite status live region
await page.evaluate(async () => {
  const { useAppStore } = await import("/src/state/store.ts");
  useAppStore.getState().setNotice("Phase D live notice");
});
await page.waitForTimeout(150);
const noticeLive = await page.evaluate(() => {
  const row = document.querySelector('.menubar-msgrow[role="status"][aria-live="polite"]');
  return { found: Boolean(row), text: row?.textContent?.trim() ?? "" };
});
d.check(noticeLive.found && noticeLive.text.includes("Phase D live notice"), "Notice banner uses role=status aria-live=polite");

// Trigger error → assertive alert live region
await page.evaluate(async () => {
  const { useAppStore } = await import("/src/state/store.ts");
  useAppStore.getState().setNotice(null);
  useAppStore.getState().setError("Phase D live error");
});
await page.waitForTimeout(150);
const errorLive = await page.evaluate(() => {
  const row = document.querySelector('.menubar-msgrow[role="alert"][aria-live="assertive"]');
  return { found: Boolean(row), text: row?.textContent?.trim() ?? "" };
});
d.check(errorLive.found && errorLive.text.includes("Phase D live error"), "Error banner uses role=alert aria-live=assertive");
await shot("phase-d-a11y-dark.png");

await page.evaluate(async () => {
  const { useAppStore } = await import("/src/state/store.ts");
  useAppStore.getState().setError(null);
  useAppStore.getState().setNotice(null);
});
await page.waitForTimeout(100);

// SearchPanel count live region
d.check(await d.openPanel("Search"), "Opened Search panel");
await page.waitForTimeout(200);
const searchCountLive = await page.evaluate(() => {
  const el = document.querySelector('.pnl-count[role="status"][aria-live="polite"]');
  return Boolean(el);
});
d.check(searchCountLive, 'SearchPanel .pnl-count has role="status" aria-live="polite"');

/* ── 2. 1,000-markup live virtualization & overflow check ───────────────── */
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { AddMarkupsCommand } = await import("/src/engine/commands/markupCommands.ts");
  const { history } = await import("/src/engine/commands/history.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  if (!docId) return;
  const list = Array.from({ length: 1000 }, (_, i) => ({
    id: `phased-stress-${i}`,
    type: "rectangle",
    page: 0,
    layerId: null,
    x: 24 + (i % 40) * 14,
    y: 24 + Math.floor(i / 40) * 14,
    width: 12,
    height: 10,
    strokeColor: "#e11d48",
    strokeWidth: 1,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 0.15,
    lineStyle: "solid",
    subject: `Phase D Item ${i}`,
    status: "Open",
  }));
  history.execute(new AddMarkupsCommand(docId, list));
});
await page.evaluate(() => window.__amed?.layout?.setMarkupsCollapsed?.(false));
await page.locator(".mk-scroll").waitFor({ state: "visible", timeout: 5000 });
await page.waitForTimeout(350);

// Scroll inside the virtualized Markups List
await page.evaluate(() => {
  const scroller = document.querySelector(".mk-scroll");
  if (scroller) scroller.scrollTop = 14000;
});
await page.waitForTimeout(250);

const mkCheck = await page.evaluate(() => {
  const sbCount = document.querySelector(".sb-count")?.textContent?.trim() ?? "";
  const mountedRows = document.querySelectorAll(".mk-table tbody tr.mk-row").length;
  const overflow = {
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  };
  return { sbCount, mountedRows, overflow };
});
d.check(mkCheck.sbCount === "1000", `Status bar markup count shows 1000 (got "${mkCheck.sbCount}")`);
d.check(
  mkCheck.mountedRows > 0 && mkCheck.mountedRows < 120,
  `Markups List virtualizes 1,000 markups cleanly (${mkCheck.mountedRows} rows mounted)`,
);
d.check(
  mkCheck.overflow.scrollW <= mkCheck.overflow.clientW + 1,
  `No horizontal overflow with 1,000 markups (${JSON.stringify(mkCheck.overflow)})`,
);
await shot("phase-d-1000-markups-dark.png");

await d.report("Phase D — 1.0.0-rc.1 Stabilization (ARIA & 1,000-markup scale)");
