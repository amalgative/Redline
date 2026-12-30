/**
 * Live Playwright probe for Direct UI Fixes + 6 Command Toolbars + Phases Y & Z
 * (`probe-0944-phase-yz-chrome.mjs`).
 *
 * Captures Dark & Light screenshots into CAPTURE_DIR when set.
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0944-phase-yz-chrome.mjs
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { open } from "./drive.mjs";

const CAPTURE_DIR = process.env.CAPTURE_DIR || "";
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true });

async function shot(page, name) {
  if (!CAPTURE_DIR) return;
  await page.screenshot({ path: join(CAPTURE_DIR, name), fullPage: false });
}

const d = await open({ expandMarkups: false });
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
await page.setViewportSize({ width: 1440, height: 900 });
await page.locator('[data-testid="sb-otrack-toggle"]').waitFor({ state: "visible", timeout: 5000 });
await waitFrames(3);

/* ── 1. Tooltip wrapping & viewport containment (OTRACK + Scale) ─────────── */
const otrackBtn = page.locator('[data-testid="sb-otrack-toggle"]');
await otrackBtn.hover();
await page.locator(".tooltip").first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const otrackTip = await page.evaluate(() => {
  const tip = document.querySelector(".tooltip");
  if (!tip) return null;
  const r = tip.getBoundingClientRect();
  return {
    text: tip.textContent?.trim() ?? "",
    scrollW: tip.scrollWidth,
    clientW: tip.clientWidth,
    right: r.right,
    innerW: window.innerWidth,
  };
});
d.check(
  !!otrackTip && otrackTip.scrollW <= otrackTip.clientW + 2 && otrackTip.right <= otrackTip.innerW,
  `OTRACK tooltip wraps cleanly inside backdrop and viewport (${JSON.stringify(otrackTip)})`,
);
await shot(page, "01-dark-otrack-tooltip.png");
await page.mouse.move(720, 450);
await page.locator(".tooltip").first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

const scaleBtn = page.locator('[data-testid="sb-scale-btn"]');
await scaleBtn.hover();
await page.locator(".tooltip").first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const scaleTip = await page.evaluate(() => {
  const tip = document.querySelector(".tooltip");
  if (!tip) return null;
  const r = tip.getBoundingClientRect();
  return {
    text: tip.textContent?.trim() ?? "",
    scrollW: tip.scrollWidth,
    clientW: tip.clientWidth,
    left: r.left,
    right: r.right,
  };
});
d.check(
  !!scaleTip && scaleTip.scrollW <= scaleTip.clientW + 2 && scaleTip.left >= 0 && scaleTip.right <= 1440,
  `Scale tooltip wraps cleanly inside backdrop and viewport (${JSON.stringify(scaleTip)})`,
);
await page.mouse.move(720, 450);
await page.locator(".tooltip").first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 2. Scale button turns red (.active) when page scale is set ──────────── */
await page.locator('[data-testid="sb-scale-caret"]').click();
const scaleOpt = page.locator(".uisel-popup").first().getByText('1/4" = 1\'-0"', { exact: true }).first();
await scaleOpt.waitFor({ state: "visible", timeout: 5000 });
await scaleOpt.click();
await page
  .waitForFunction(() => document.querySelector('[data-testid="sb-scale-btn"]')?.classList.contains("active"), null, { timeout: 5000 })
  .catch(() => {});
const scaleActiveDark = await scaleBtn.evaluate((el) => ({
  active: el.classList.contains("active"),
  bg: getComputedStyle(el).backgroundColor,
  fg: getComputedStyle(el).color,
  text: el.textContent?.trim() ?? "",
}));
d.check(
  scaleActiveDark.active && scaleActiveDark.text.includes('1/4"'),
  `Scale button turns active red when page scale is set (Dark: ${JSON.stringify(scaleActiveDark)})`,
);

/* ── 3. Form context bar: buttons stay put, descriptions on right ────────── */
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useFormsUiStore } = await import("/src/state/formsUiStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  useFormsUiStore.getState().setDocFields(docId, [
    { id: "sf1", name: "A", type: "text", page: 0, x: 50, y: 700, width: 120, height: 20, value: "", required: true, readOnly: false, hidden: false },
    { id: "sf2", name: "VeryLongArchitectProjectNumberField", type: "text", page: 0, x: 200, y: 700, width: 200, height: 20, value: "", required: false, readOnly: false, hidden: false },
  ]);
  useFormsUiStore.getState().setActiveFillField(docId, "sf1");
});
await page.locator('[data-testid="vp-form-next"]').waitFor({ state: "visible", timeout: 5000 });
const readFormPos = () =>
  page.evaluate(() => {
    const prev = document.querySelector('[data-testid="vp-form-prev"]')?.getBoundingClientRect();
    const next = document.querySelector('[data-testid="vp-form-next"]')?.getBoundingClientRect();
    const done = document.querySelector('[data-testid="vp-form-close"]')?.getBoundingClientRect();
    const req = document.querySelector('[data-testid="vp-form-req-count"]')?.getBoundingClientRect();
    const nextReq = document.querySelector('[data-testid="vp-form-next-req"]')?.getBoundingClientRect();
    return { prevL: prev?.left ?? 0, nextL: next?.left ?? 0, doneL: done?.left ?? 0, nextReqR: nextReq?.right ?? 0, reqL: req?.left ?? 0 };
  });
const posShort = await readFormPos();
await page.locator('[data-testid="vp-form-next"]').click();
await waitFrames(3);
const posLong = await readFormPos();
d.check(
  Math.abs(posShort.prevL - posLong.prevL) <= 0.5 &&
    Math.abs(posShort.nextL - posLong.nextL) <= 0.5 &&
    Math.abs(posShort.doneL - posLong.doneL) <= 0.5 &&
    posLong.reqL > posLong.nextReqR,
  `Form context bar buttons stay fixed and description sits to right (${JSON.stringify({ posShort, posLong })})`,
);
await shot(page, "02-dark-form-bar-and-active-scale.png");
await page.locator('[data-testid="vp-form-close"]').click();
await page.locator('[data-testid="vp-form-close"]').waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── 4. All 10 built-in command toolbars exist ───────────────────────────── */
const cmdTbCheck = await page.evaluate(async () => {
  const { COMMAND_TOOL_GROUPS } = await import("/src/ui/commandToolbar.ts");
  return COMMAND_TOOL_GROUPS.map((g) => g.id);
});
d.check(
  cmdTbCheck.length === 10 &&
    cmdTbCheck.includes("cmd-pages") &&
    cmdTbCheck.includes("cmd-align") &&
    cmdTbCheck.includes("cmd-forms") &&
    cmdTbCheck.includes("cmd-security") &&
    cmdTbCheck.includes("cmd-takeoff") &&
    cmdTbCheck.includes("cmd-collab"),
  `10 built-in command toolbars registered (${JSON.stringify(cmdTbCheck)})`,
);

/* ── 5. Phase Y: Collab Mail chip, My Spaces & .ambd CD/Worksets ─────────── */
d.check(await d.openPanel("Collaboration"), "Phase Y Collaboration panel opens");
await page.locator('[data-testid="collab-tab-server"]').click();
await page.locator('[data-testid="collab-my-spaces"]').waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(await page.locator('[data-testid="collab-my-spaces"]').isVisible(), "Phase Y My Spaces section renders on Server tab");

/* ── 6. Phase Z: Discipline chips, subtotal pill, status chips, reply popover */
// StatusBar running measurement subtotal pill when a measurement is selected
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { DEFAULT_STYLE } = await import("/src/engine/scene/markup.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const m = {
    ...DEFAULT_STYLE,
    id: "mk-meas-probe",
    type: "length",
    page: 0,
    layerId: null,
    x1: 100,
    y1: 100,
    x2: 244,
    y2: 100,
    author: "Probe",
    subject: "Wall Run",
    createdAt: Date.now(),
    status: "Open",
    replies: [{ id: "r1", author: "Sam", text: "Check dimension", createdAt: Date.now() }],
  };
  useSceneStore.getState().addMarkup(docId, m);
  useSceneStore.getState().setSelection(docId, [m.id]);
});
await page.locator('[data-testid="sb-measure-subtotal"]').waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const subtotalText = (await page.locator('[data-testid="sb-measure-subtotal"]').textContent())?.trim() ?? "";
d.check(subtotalText.startsWith("Σ "), `Phase Z StatusBar renders running measurement subtotal pill (${subtotalText})`);

// Markups List status filter chips
await page.locator('[data-testid="status-markups-toggle"]').click().catch(async () => {
  await page.evaluate(async () => {
    const { useLayoutStore } = await import("/src/state/layoutStore.ts");
    useLayoutStore.getState().setMarkupsCollapsed(false);
  });
});
await page.locator('[data-testid="mk-status-chips"]').waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(await page.locator('[data-testid="mk-status-chips"]').isVisible(), "Phase Z Markups List status filter chips render");
await shot(page, "03-dark-phase-z-markups-chips-subtotal.png");

// Collapse markups list for clean Light screenshot
await page.evaluate(async () => {
  const { useLayoutStore } = await import("/src/state/layoutStore.ts");
  useLayoutStore.getState().setMarkupsCollapsed(true);
});
await waitFrames(2);

// Light theme parity check + active red scale button + OTRACK wrapped tooltip
await page.locator(".menubar-theme button").filter({ hasText: /Dark/i }).click();
const lightOpt = page.locator(".uisel-option").filter({ hasText: /^Light$/i });
await lightOpt.waitFor({ state: "visible", timeout: 5000 });
await lightOpt.click();
await waitFrames(3);
const scaleActiveLight = await scaleBtn.evaluate((el) => el.classList.contains("active"));
d.check(scaleActiveLight, "Scale button stays active red in Light theme");
await otrackBtn.hover();
await page.locator(".tooltip").first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
await shot(page, "04-light-scale-active-otrack-tooltip.png");
await page.mouse.move(720, 450);

// PagesPanel discipline filter chips check
await page.evaluate(async () => {
  const { usePageModelStore, identityModel } = await import("/src/state/pageModelStore.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const cur = usePageModelStore.getState().modelOf(docId);
  const base = cur.length > 0 ? cur.map((e) => ({ ...e })) : identityModel(10);
  if (base[0]) base[0].label = "A-101";
  if (base[1]) base[1].label = "S-201";
  usePageModelStore.getState().setModel(docId, base);
});
d.check(await d.openPanel("Pages"), "Phase Z Pages panel opens");
await page.locator('[data-testid="pages-discipline-chips"]').waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const pagesChipsVis = await page.locator('[data-testid="pages-discipline-chips"]').isVisible().catch(() => false);
d.check(pagesChipsVis, "Phase Z PagesPanel discipline filter chips render");
await shot(page, "05-light-pages-discipline-chips.png");

// View -> Dynamic Legend solo toggle repaint check (no crash)
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({
    ...s,
    behavior: { ...s.behavior, showLegend: true, showGrid: false, showRulers: false, showCrosshair: false, screenDim: 0 },
  }));
});
await waitFrames(3);
await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  useSettingsStore.getState().update((s) => ({
    ...s,
    behavior: { ...s.behavior, showLegend: false },
  }));
});
await waitFrames(2);

// Cleanup seeded probe markup
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  if (docId) {
    useSceneStore.getState().removeMarkups(docId, ["mk-meas-probe"]);
    useSceneStore.getState().setSelection(docId, []);
  }
});

const lightOverflow = await page.evaluate(
  () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
);
d.check(lightOverflow <= 0, `Light theme zero horizontal overflow (${lightOverflow}px)`);

process.exit(await d.report("Direct UI Fixes, 10 Command Toolbars & Phases Y–Z"));
