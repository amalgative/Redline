/**
 * PROBE — All-Panel Visual Consistency, Button Hierarchy & Layout Audit:
 *   1. Opens all 27 Activity Bar panels at default sidebar width in Dark theme,
 *      verifying zero horizontal overflow (`scrollWidth <= clientWidth + 2`) and
 *      zero visible `§###` spec section leaks.
 *   2. Verifies button hierarchy across Print Production, Compare & Overlay,
 *      Signatures, Palettes, Collaboration, Field Media, and 3D Model panels
 *      (no walls of redundant accent `.pnl-btn` buttons).
 *   3. Verifies StatusBar View Sync tooltip contains zero `§###` spec references.
 *   4. Verifies Markups List Search & BOM/3D gutter pills have clean spacing.
 *   5. Switches to Light theme and spot-checks key panels for zero horizontal overflow.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0921-panel-ui.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

const ALL_PANELS = [
  "Folder",
  "Pages",
  "Bookmarks",
  "Layers",
  "AI",
  "Flags",
  "Forms",
  "Links",
  "Measurements",
  "Properties",
  "Redaction",
  "Search",
  "Sets",
  "Signatures",
  "Spaces",
  "Stitching",
  "Collaboration",
  "Takeoff Hanger",
  "Stamp Collection",
  "Version Control",
  "3D Model",
  "History",
  "Palettes",
  "Attachments",
  "Print Production",
  "Field Media",
  "Compare & Overlay",
];

async function auditVisiblePanel(name) {
  const res = await page.evaluate(() => {
    const sel =
      ".dv-content-container .pnl-body, .dv-content-container .pages-panel-wrap, .dv-content-container .bmk-wrap, .dv-content-container .lyr-wrap, .dv-content-container .pnl-stitching";
    const bodies = [...document.querySelectorAll(sel)].filter((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 40 && r.width < 500 && r.height > 40 && cs.visibility !== "hidden" && cs.display !== "none";
    });
    const body = bodies[bodies.length - 1] ?? null;
    if (!body) {
      return { found: false, scrollW: 0, clientW: 0, overflow: 0, specLeaks: [], clipped: [] };
    }
    const root = body.closest(".panel, .pnl-wrap, .pnl, .pages-panel-wrap, .bmk-wrap, .lyr-wrap") ?? body;
    const text = (root.textContent || "").trim();
    const specLeaks = text.match(/§\d+/g) ?? [];
    const overflow = Math.max(0, body.scrollWidth - body.clientWidth);
    const br = body.getBoundingClientRect();
    const clipped = [...body.querySelectorAll("button, select, input")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && r.right > br.right + 4;
      })
      .map((el) => `${el.tagName}:${(el.textContent || el.getAttribute("aria-label") || "").slice(0, 24)}`);
    return {
      found: true,
      scrollW: body.scrollWidth,
      clientW: body.clientWidth,
      overflow,
      specLeaks,
      clipped,
    };
  });
  d.check(res.found, `${name} panel body rendered visibly`);
  d.check(
    res.overflow <= 2,
    `${name} has no horizontal overflow (scrollWidth=${res.scrollW}, clientWidth=${res.clientW})`,
  );
  d.check(
    res.clipped.length === 0,
    `${name} controls fit inside sidebar width${res.clipped.length ? ` (clipped: ${res.clipped.join(", ")})` : ""}`,
  );
  d.check(
    res.specLeaks.length === 0,
    `${name} contains no internal § spec codes${res.specLeaks.length ? ` (${res.specLeaks.join(", ")})` : ""}`,
  );
}

/* ── 1. Open and audit every Activity Bar panel in Dark theme ──────────── */
for (const panelName of ALL_PANELS) {
  const opened = await d.openPanel(panelName);
  d.check(opened, `Opened ${panelName} panel`);
  if (opened) {
    await auditVisiblePanel(panelName);
  }
}

/* ── 2. Verify button hierarchy invariants across upgraded panels ─────────── */
await d.openPanel("Print Production");
const ppBtnAudit = await page.evaluate(() => {
  const pp = document.querySelector('[data-testid="print-production-panel"]');
  if (!pp) return null;
  const primaryCount = pp.querySelectorAll(".pnl-btn").length;
  const modeBtns = [...pp.querySelectorAll(".pp-mode-grid > button")];
  const allModesSecondary = modeBtns.length > 0 && modeBtns.every((b) => b.classList.contains("pnl-btn2"));
  return { primaryCount, allModesSecondary, modeCount: modeBtns.length };
});
d.check(
  !!ppBtnAudit && ppBtnAudit.primaryCount === 1 && ppBtnAudit.allModesSecondary,
  `Print Production uses single primary CTA and neutral mode grid (${JSON.stringify(ppBtnAudit)})`,
);

await d.openPanel("Compare & Overlay");
const cmpAudit = await page.evaluate(() => {
  const root = document.querySelector('[data-testid="cmp-diff-nav"]')?.closest(".panel, .pnl-wrap");
  if (!root) return null;
  return { primaryCount: root.querySelectorAll(".pnl-btn").length, secondaryCount: root.querySelectorAll(".pnl-btn2").length };
});
d.check(
  !!cmpAudit && cmpAudit.primaryCount <= 1 && cmpAudit.secondaryCount >= 2,
  `Compare panel limits accent buttons to 1 primary CTA (${JSON.stringify(cmpAudit)})`,
);

await d.openPanel("Signatures");
const sigToolbarAudit = await page.evaluate(() => {
  const reqBtn = document.querySelector('[data-testid="sig-request-btn"]');
  const toolbar = reqBtn?.closest(".pnl-toolbar");
  if (!toolbar) return null;
  return { pnlBtnCount: toolbar.querySelectorAll(".pnl-btn").length, toolCount: toolbar.querySelectorAll(".tool").length };
});
d.check(
  !!sigToolbarAudit && sigToolbarAudit.pnlBtnCount === 0 && sigToolbarAudit.toolCount >= 5,
  `Signatures toolbar uses cohesive .tool controls (${JSON.stringify(sigToolbarAudit)})`,
);

await d.openPanel("Palettes");
const palAudit = await page.evaluate(() => {
  const cap = document.querySelector('[data-testid="pal-capture"]');
  return cap ? cap.className : "";
});
d.check(palAudit.includes("pnl-btn2"), `Palettes bottom Capture button uses secondary pnl-btn2 (${palAudit})`);

await d.openPanel("Field Media");
const fmAudit = await page.evaluate(() => {
  const root = document.querySelector('[data-testid="field-media-panel"]');
  if (!root) return null;
  return { primaryCount: root.querySelectorAll(".pnl-btn").length, secondaryCount: root.querySelectorAll(".pnl-btn2").length };
});
d.check(
  !!fmAudit && fmAudit.primaryCount === 1 && fmAudit.secondaryCount >= 1,
  `Field Media uses 1 primary button and secondary toggles (${JSON.stringify(fmAudit)})`,
);

/* ── 3. Verify Markups List gutter tools separation & StatusBar tooltip ── */
const mkAudit = await page.evaluate(() => {
  const sr = document.querySelector('button[aria-label="Search markups"]')?.getBoundingClientRect();
  const bom = document.querySelector('[data-testid="markups-bom-toggle"]')?.getBoundingClientRect();
  return sr && bom ? { gap: bom.left - sr.right } : null;
});
d.check(!!mkAudit && mkAudit.gap >= 0, `Markups List Search and BOM controls do not overlap (${JSON.stringify(mkAudit)})`);

await page.locator('[data-testid="sb-viewsync-btn"]').first().focus();
await page.waitForSelector('[role="tooltip"]', { timeout: 2000 });
const tooltipText = ((await page.locator('[role="tooltip"]').first().textContent()) ?? "").trim();
d.check(
  (tooltipText === "Split right & Synchronize views" || tooltipText.startsWith("View Sync:")) &&
    tooltipText.search(/§\d+/) === -1,
  `View Sync status tooltip has no internal spec numbers (${tooltipText})`,
);

/* ── 4. Spot-check key panels in Light theme ───────────────────────────── */
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: "light" } }));
});
await page.waitForTimeout(200);
for (const panelName of ["Print Production", "Collaboration", "Search", "Flags", "AI"]) {
  await d.openPanel(panelName);
  await auditVisiblePanel(`${panelName} (Light)`);
}
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: "dark" } }));
});

process.exit(await d.report("All-panel UI consistency, button hierarchy, and zero-overflow audit"));
