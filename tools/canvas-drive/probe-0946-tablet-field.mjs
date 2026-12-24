/**
 * Live Playwright tablet/field viewport sweep (`probe-0946-tablet-field.mjs`).
 *
 * Exercises landscape tablet (1024×768) and portrait tablet (768×1024) in both
 * Dark and Light themes. Captures PNGs into CAPTURE_DIR when set.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0946-tablet-field.mjs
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

const d = await open({ expandMarkups: true });
const { page } = d;

const viewports = [
  { name: "tablet-landscape", width: 1024, height: 768, theme: "dark" },
  { name: "tablet-portrait", width: 768, height: 1024, theme: "light" },
];

for (const vp of viewports) {
  if (vp.theme === "light") {
    await page.locator(".menubar-theme button").filter({ hasText: /Dark/i }).click();
    await page.waitForTimeout(150);
    await page.locator(".uisel-option").filter({ hasText: /^Light$/i }).click();
    await page.waitForTimeout(200);
  }
  await page.setViewportSize({ width: vp.width, height: vp.height });
  await page.evaluate(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const { useFormsUiStore } = await import("/src/state/formsUiStore.ts");
    const docId = useDocumentsStore.getState().activeDocId;
    if (docId) {
      useFormsUiStore.getState().setDocFields(docId, [
        { id: "tf1", name: "Inspector Name", type: "text", page: 0, x: 40, y: 700, width: 150, height: 24, value: "", required: true, readOnly: false, hidden: false },
        { id: "tf2", name: "Inspection Date", type: "text", page: 0, x: 210, y: 700, width: 120, height: 24, value: "", required: false, readOnly: false, hidden: false },
      ]);
      useFormsUiStore.getState().setActiveFillField(docId, "tf1");
    }
  });
  await page.waitForTimeout(450);

  const metrics = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    const sb = document.querySelector(".statusbar")?.getBoundingClientRect();
    const mb = document.querySelector(".menubar")?.getBoundingClientRect();
    const mk = document.querySelector(".mk-list")?.getBoundingClientRect();
    const formBar = document.querySelector('[data-testid="vp-form-nav-bar"]')?.getBoundingClientRect();
    const cadBtn = document.querySelector('[data-testid="sb-cad-compact"]')?.getBoundingClientRect();
    return {
      docOverflow,
      sbRight: sb?.right ?? 0,
      mbRight: mb?.right ?? 0,
      mkVisible: Boolean(mk && mk.height > 40),
      mkBottom: mk?.bottom ?? 0,
      formBarLeft: formBar?.left ?? -1,
      formBarRight: formBar?.right ?? -1,
      cadVisible: Boolean(cadBtn && cadBtn.width > 20 && cadBtn.height > 12),
      cadRight: cadBtn?.right ?? 0,
      innerW: window.innerWidth,
      innerH: window.innerHeight,
    };
  });

  d.check(
    metrics.docOverflow <= 1,
    `${vp.name} (${vp.theme}): zero horizontal document overflow (${metrics.docOverflow}px)`,
  );
  d.check(
    metrics.sbRight <= metrics.innerW + 2 && metrics.mbRight <= metrics.innerW + 2,
    `${vp.name} (${vp.theme}): MenuBar & StatusBar fit within viewport (${JSON.stringify(metrics)})`,
  );
  d.check(
    metrics.mkVisible && metrics.mkBottom <= metrics.innerH + 2,
    `${vp.name} (${vp.theme}): Markups List drawer visible inside viewport bounds`,
  );
  d.check(
    metrics.formBarLeft >= -1 && metrics.formBarRight <= metrics.innerW + 2,
    `${vp.name} (${vp.theme}): Contextual Form Fill bar fits inside viewport bounds (${JSON.stringify({ l: metrics.formBarLeft, r: metrics.formBarRight, w: metrics.innerW })})`,
  );
  d.check(
    metrics.cadVisible && metrics.cadRight <= metrics.innerW + 2,
    `${vp.name} (${vp.theme}): compact CAD button visible and fits in StatusBar (${JSON.stringify({ vis: metrics.cadVisible, r: metrics.cadRight, w: metrics.innerW })})`,
  );

  await page.locator('[data-testid="sb-cad-compact"]').click();
  await page.waitForTimeout(150);
  const cadMenuText = await page.evaluate(() => document.querySelector(".ctx-menu, [role='menu']")?.textContent ?? "");
  d.check(
    cadMenuText.includes("ORTHO (F8)") && cadMenuText.includes("OTRACK (F11)"),
    `${vp.name} (${vp.theme}): compact CAD popover shows ORTHO (F8) and OTRACK (F11)`,
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);

  await shot(page, `${vp.name}-${vp.theme}.png`);
}

await page.evaluate(async () => {
  const { useFormsUiStore } = await import("/src/state/formsUiStore.ts");
  useFormsUiStore.getState().setActiveFillField(null, null);
});

d.report("Tablet/field viewport sweep — 1024×768 Dark & 768×1024 Light");
