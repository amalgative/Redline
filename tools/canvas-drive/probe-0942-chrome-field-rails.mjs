/**
 * Live Playwright probe for Tracks 1 & 2 (`probe-0942-chrome-field-rails.mjs`).
 * Checks:
 *   1. MenuBar .mb-btn height matches .menubar .uisel dropdowns (26px parity).
 *   2. StatusBar Scale button uses split .sb-btn + .sb-btn.sb-caret and updates scale.
 *   3. Contextual Form Fill bar mounts inside .props-bar flush under .menubar only
 *      when filling a field, suppresses tool style controls, navigates Prev/Next/Check,
 *      and dismisses via Done.
 *   4. FieldQuickBar is in-flow (never fixed), >=40px touch targets, 0px horizontal
 *      overflow at 1440px, and NEVER occludes File dropdown across bottom/left/right.
 *   5. Activity Bar displays 4 cluster separators on rail + 5 group headings & Reset
 *      in Settings ▸ Interface ▸ Activity Bar.
 *   6. Auto-fit rails adapt seamlessly at 1440x900 (Tools 2, Activity 1), 1280x720
 *      (Tools 3, Activity 2), show overflow cue when pinned to 1 lane, and keep
 *      MenuBar height parity & zero horizontal overflow in Light theme.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0942-chrome-field-rails.mjs
 */
import { open } from "./drive.mjs";

const d = await open({ expandMarkups: false });
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.locator(".menubar .uisel").first().waitFor({ state: "visible", timeout: 10000 });
await page.locator('[data-testid="tools-panel"]').waitFor({ state: "visible", timeout: 10000 });

/* ── 1. MenuBar height parity ────────────────────────────────────────────── */
async function checkMenuBarParity(label) {
  const res = await page.evaluate(() => {
    const mb = [...document.querySelectorAll(".mb-btn")].map((el) => el.getBoundingClientRect().height);
    const sel = [...document.querySelectorAll(".menubar .uisel")].map((el) => el.getBoundingClientRect().height);
    const ref = sel[0] ?? 0;
    const allMatch = mb.length > 0 && sel.length > 0 && [...mb, ...sel].every((h) => Math.abs(h - ref) <= 0.5);
    return { mb, sel, ref, allMatch };
  });
  d.check(res.allMatch, `MenuBar height parity (${label}): mb=${res.mb} sel=${res.sel}`);
}
await checkMenuBarParity("Dark");

/* ── 2. StatusBar split Scale menu button ────────────────────────────────── */
const scaleInfo = await page.evaluate(() => {
  const btn = document.querySelector('[data-testid="sb-scale-btn"]');
  const caret = document.querySelector('[data-testid="sb-scale-caret"]');
  return {
    btnHasSbBtn: !!btn?.classList.contains("sb-btn"),
    caretHasSbBtn: !!caret?.classList.contains("sb-btn") && !!caret?.classList.contains("sb-caret"),
  };
});
d.check(scaleInfo.btnHasSbBtn && scaleInfo.caretHasSbBtn, "StatusBar Scale button uses split .sb-btn + .sb-caret");

await page.locator('[data-testid="sb-scale-caret"]').click();
const scalePopup = page.locator(".uisel-popup").first();
await scalePopup.waitFor({ state: "visible", timeout: 5000 });
d.check(await scalePopup.isVisible(), "StatusBar Scale preset popup opens");
await scalePopup.getByText('1/8" = 1\'-0"', { exact: true }).first().click();
await page.waitForFunction(
  () => (document.querySelector('[data-testid="sb-scale-btn"]')?.textContent ?? "").includes('1/8"'),
  undefined,
  { timeout: 5000 },
).catch(() => {});
const scaleText = (await page.locator('[data-testid="sb-scale-btn"]').textContent()) || "";
d.check(scaleText.includes('1/8"'), `StatusBar Scale updated after menu pick (got "${scaleText.trim()}")`);

/* ── 3. Contextual Form Fill bar below File menu ─────────────────────────── */
d.check(
  (await page.locator('[data-testid="vp-form-nav-bar"]').count()) === 0,
  "Form nav bar is hidden when no form field is active",
);
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useFormsUiStore } = await import("/src/state/formsUiStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  useFormsUiStore.getState().setDocFields(docId, [
    { id: "f1", name: "ProjectName", type: "text", page: 0, x: 50, y: 700, width: 160, height: 20, value: "", required: true, readOnly: false, hidden: false },
    { id: "f2", name: "SheetDate", type: "text", page: 0, x: 240, y: 700, width: 120, height: 20, value: "", required: false, readOnly: false, hidden: false },
  ]);
  useFormsUiStore.getState().setActiveFillField(docId, "f1");
});
await page.locator('[data-testid="vp-form-nav-bar"]').waitFor({ state: "visible", timeout: 5000 });
const formGeom = await page.evaluate(() => {
  const bar = document.querySelector('[data-testid="vp-form-nav-bar"]');
  const props = bar?.closest(".props-bar");
  const mb = document.querySelector(".menubar");
  return {
    insidePropsBar: !!props,
    deltaTop: props && mb ? Math.abs(props.getBoundingClientRect().top - mb.getBoundingClientRect().bottom) : 999,
    reqText: document.querySelector('[data-testid="vp-form-req-count"]')?.textContent?.trim() ?? "",
    hasLeakingColorCtl: !!props?.querySelector('input[type="color"], .props-ico'),
  };
});
d.check(formGeom.insidePropsBar && formGeom.deltaTop <= 2, `Form Fill bar sits flush inside .props-bar under MenuBar (delta=${formGeom.deltaTop}px)`);
d.check(formGeom.reqText === "· 1 req left", `Form req count renders separator (${formGeom.reqText})`);
d.check(!formGeom.hasLeakingColorCtl, "Contextual Form Fill bar suppresses drawing-tool controls");

await page.evaluate(async () => {
  const { bus } = await import("/src/ipc/bus.ts");
  const { useFormsUiStore } = await import("/src/state/formsUiStore.ts");
  window.__formFocusEvents = [];
  window.__offFormFocus = bus.on("forms:focusField", (ev) => {
    window.__formFocusEvents.push(ev);
    useFormsUiStore.getState().setActiveFillField(ev.docId, ev.fieldId);
  });
});
await page.locator('[data-testid="vp-form-next"]').click();
await page.waitForFunction(
  () => (document.querySelector('[data-testid="vp-form-nav-bar"]')?.textContent ?? "").includes("2 / 2"),
  undefined,
  { timeout: 5000 },
).catch(() => {});
const nextText = (await page.locator('[data-testid="vp-form-nav-bar"]').textContent()) || "";
d.check(nextText.includes("2 / 2") && nextText.includes("SheetDate"), `vp-form-next advances to field 2 (${nextText.trim()})`);

await page.locator('[data-testid="vp-form-prev"]').click();
await page.waitForFunction(
  () => (document.querySelector('[data-testid="vp-form-nav-bar"]')?.textContent ?? "").includes("1 / 2"),
  undefined,
  { timeout: 5000 },
).catch(() => {});
const prevText = (await page.locator('[data-testid="vp-form-nav-bar"]').textContent()) || "";
d.check(prevText.includes("1 / 2") && prevText.includes("ProjectName"), `vp-form-prev returns to field 1 (${prevText.trim()})`);
await page.evaluate(() => { window.__offFormFocus?.(); delete window.__offFormFocus; });

await page.locator('[data-testid="vp-form-validate"]').click();
await page.locator('[data-testid="vp-form-close"]').click();
await page.locator('[data-testid="vp-form-nav-bar"]').waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
d.check(
  (await page.locator('[data-testid="vp-form-nav-bar"]').count()) === 0,
  "Clicking Done closes contextual Form Fill bar",
);

/* ── 4. In-flow FieldQuickBar & zero File menu occlusion (all 3 docks) ───── */
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, fieldMode: true } }));
});
const fb = page.locator('[data-testid="field-quick-bar"]');
await fb.waitFor({ state: "visible", timeout: 5000 });
const fbStats = await fb.evaluate((el) => ({
  position: getComputedStyle(el).position,
  overflow: el.scrollWidth - el.clientWidth,
  minBtnH: Math.round(el.querySelector(".tool")?.getBoundingClientRect().height ?? 0),
}));
d.check(fbStats.position !== "fixed", `FieldQuickBar is in-flow (position=${fbStats.position})`);
d.check(fbStats.minBtnH >= 40, `FieldQuickBar touch target >= 40px (${fbStats.minBtnH}px)`);
d.check(fbStats.overflow <= 2, `FieldQuickBar fits at 1440px (overflow=${fbStats.overflow}px)`);

for (const expectedDock of ["bottom", "left", "right"]) {
  await page.waitForFunction(
    (dock) => document.querySelector('[data-testid="field-quick-bar"]')?.getAttribute("data-dock") === dock,
    expectedDock,
    { timeout: 5000 },
  ).catch(() => {});
  const curDock = await fb.getAttribute("data-dock");
  d.check(curDock === expectedDock, `FieldQuickBar docked at ${expectedDock} (got ${curDock})`);
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.locator(".menu-dropdown").first().waitFor({ state: "visible", timeout: 5000 });
  const hit = await page.evaluate(() => {
    const dd = document.querySelector(".menu-dropdown");
    if (!dd) return { open: false, hitInDropdown: false, hitInFieldBar: false };
    const r = dd.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + 40, r.top + 16);
    return {
      open: true,
      hitInDropdown: dd.contains(top),
      hitInFieldBar: !!top?.closest(".field-bar"),
    };
  });
  d.check(
    hit.open && hit.hitInDropdown && !hit.hitInFieldBar,
    `File dropdown is never occluded when FieldQuickBar docked ${expectedDock}`,
  );
  await page.keyboard.press("Escape");
  await page.locator(".menu-dropdown").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await page.locator('[data-testid="field-bar-dock-btn"]').click();
}

// Collapse & expand toggle
await page.locator('[data-testid="field-quickbar-toggle"]').click();
await page.waitForFunction(
  () => document.querySelector('[data-testid="field-quickbar-toggle"]')?.getAttribute("aria-expanded") === "false",
  undefined,
  { timeout: 5000 },
).catch(() => {});
d.check(
  (await page.locator('[data-testid="field-quickbar-toggle"]').getAttribute("aria-expanded")) === "false",
  "FieldQuickBar collapses cleanly",
);
await page.locator('[data-testid="field-quickbar-toggle"]').click();
await page.waitForFunction(
  () => document.querySelector('[data-testid="field-quickbar-toggle"]')?.getAttribute("aria-expanded") === "true",
  undefined,
  { timeout: 5000 },
).catch(() => {});

// Disable Field Mode before checking standard desktop auto-fit rails
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, fieldMode: false } }));
});
await fb.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

/* ── 5. Activity Bar cluster dividers & grouped Settings ─────────────────── */
d.check(
  (await page.locator('[data-testid="activity-bar"] .tool-sep').count()) === 4,
  "Activity Bar displays 4 cluster separators",
);
await page.keyboard.press("Control+,");
await page.locator('.modal-backdrop [role="dialog"]').first().waitFor({ state: "visible", timeout: 10000 });
await page.getByText("Interface", { exact: true }).first().click();
await page.getByText("Activity Bar", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
await page.getByText("Activity Bar", { exact: true }).first().click();
await page.locator('[data-testid="actbar-reset-btn"]').waitFor({ state: "visible", timeout: 5000 });
d.check((await page.locator('[data-testid^="act-group-"]').count()) === 5, "Activity Bar Settings shows 5 group headings");
d.check(await page.locator('[data-testid="actbar-reset-btn"]').isVisible(), "Reset to Grouped Default button visible");
await page.keyboard.press("Escape");
await page.locator(".modal-backdrop").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

/* ── 6. Auto-fit rails across 1440x900, 1280x720, pinned 1 col & Light ───── */
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForFunction(
  () => document.querySelector('[data-testid="tools-panel"]')?.getAttribute("data-lanes") === "2",
  undefined,
  { timeout: 5000 },
).catch(() => {});
const rail900 = await page.evaluate(() => {
  const tp = document.querySelector('[data-testid="tools-panel"]');
  const ab = document.querySelector('[data-testid="activity-bar"]');
  const tr = tp?.getBoundingClientRect();
  const lenBtn = tp?.querySelector('button[aria-label="Length"]');
  const areaBtn = tp?.querySelector('button[aria-label="Area"]');
  return {
    tpLanes: tp?.getAttribute("data-lanes"),
    tpFit: !!tp && tp.scrollHeight <= tp.clientHeight + 2,
    abLanes: ab?.getAttribute("data-lanes"),
    abFit: !!ab && ab.scrollHeight <= ab.clientHeight + 2,
    measureVisible:
      !!lenBtn && !!areaBtn &&
      lenBtn.getBoundingClientRect().bottom <= (tr?.bottom ?? 0) + 1 &&
      areaBtn.getBoundingClientRect().bottom <= (tr?.bottom ?? 0) + 1,
  };
});
d.check(
  rail900.tpLanes === "2" && rail900.tpFit && rail900.measureVisible,
  `1440x900 ToolsPanel auto-fits 2 lanes with Measure tools visible (${JSON.stringify(rail900)})`,
);
d.check(rail900.abLanes === "1" && rail900.abFit, `1440x900 ActivityBar stays 1 lane with zero scroll`);

await page.setViewportSize({ width: 1280, height: 720 });
await page.waitForFunction(
  () =>
    document.querySelector('[data-testid="tools-panel"]')?.getAttribute("data-lanes") === "3" &&
    document.querySelector('[data-testid="activity-bar"]')?.getAttribute("data-lanes") === "2",
  undefined,
  { timeout: 5000 },
).catch(() => {});
const rail720 = await page.evaluate(() => {
  const tp = document.querySelector('[data-testid="tools-panel"]');
  const ab = document.querySelector('[data-testid="activity-bar"]');
  return {
    tpLanes: tp?.getAttribute("data-lanes"),
    tpFit: !!tp && tp.scrollHeight <= tp.clientHeight + 2,
    abLanes: ab?.getAttribute("data-lanes"),
    abFit: !!ab && ab.scrollHeight <= ab.clientHeight + 2,
  };
});
d.check(
  rail720.tpLanes === "3" && rail720.tpFit && rail720.abLanes === "2" && rail720.abFit,
  `1280x720 auto-fits ToolsPanel 3 lanes & ActivityBar 2 lanes (${JSON.stringify(rail720)})`,
);

await page.setViewportSize({ width: 1440, height: 900 });
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, layout: { ...s.layout, toolbarColumns: 1 } }));
});
await page.waitForFunction(
  () => document.querySelector('[data-testid="tools-panel"]')?.getAttribute("data-lanes") === "1",
  undefined,
  { timeout: 5000 },
).catch(() => {});
const pinned = await page.evaluate(() => {
  const tp = document.querySelector('[data-testid="tools-panel"]');
  return { lanes: tp?.getAttribute("data-lanes"), overflowEnd: tp?.getAttribute("data-overflow-end") };
});
d.check(
  pinned.lanes === "1" && pinned.overflowEnd === "true",
  `Pinned 1-col ToolsPanel sets data-overflow-end="true" (${JSON.stringify(pinned)})`,
);
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({ ...s, layout: { ...s.layout, toolbarColumns: "auto" } }));
});
await page.waitForFunction(
  () => document.querySelector('[data-testid="tools-panel"]')?.getAttribute("data-lanes") === "2",
  undefined,
  { timeout: 5000 },
).catch(() => {});

// Light theme check
await page.locator(".menubar-theme button").filter({ hasText: /Dark/i }).click();
await page.locator(".uisel-option").filter({ hasText: /^Light$/i }).waitFor({ state: "visible", timeout: 5000 });
await page.locator(".uisel-option").filter({ hasText: /^Light$/i }).click();
await page.waitForFunction(
  () => document.documentElement.dataset.theme === "light" || (document.querySelector(".menubar-theme")?.textContent ?? "").includes("Light"),
  undefined,
  { timeout: 5000 },
).catch(() => {});
await checkMenuBarParity("Light");
const lightOverflow = await page.evaluate(
  () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
);
d.check(lightOverflow <= 0, `Light theme zero horizontal overflow (${lightOverflow}px)`);

await d.report("Track 1 & 2 — Contextual Form Bar, Docked Field Bar, Auto-Fit Rails & Chrome Parity");
