/**
 * Live Playwright probe for Phases U, V & W (`probe-0941-phase-uw.mjs`).
 * Checks:
 *   Phase U — Collaboration panel has zero server version strings, Server tab &
 *             Start Huddle dialog expose LAN discovery (`server-scan-lan`) and
 *             Advanced password generator (`huddle-start-gen-password`), and
 *             QR + handoff URLs never embed room passwords.
 *   Phase V — Family flyouts (Measure/Shape/Markup) are removed, Stamp & Takeoff
 *             recent carets remain functional, custom toolbars create/mount/delete
 *             live on ToolsPanel, and .amtoolbar.json / .amkeys.json bundle buttons
 *             render in Settings.
 *   Phase W — StatusBar OTRACK toggle toggles cleanly, and Settings ▸ Advanced ▸
 *             Storage exposes ARCH-E tile limits & rolling telemetry card.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0941-phase-uw.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.locator('[data-testid="sb-otrack-toggle"]').waitFor({ state: "visible", timeout: 10000 });

/* ── Phase U: Collaboration, LAN discovery & QR invite cards ─────────────── */
d.check(await d.openPanel("Collaboration"), "Collaboration panel opens");
const collabPanel = page.locator('[data-testid="collab-panel"]');
d.check(await collabPanel.isVisible(), "collab-panel is visible");

await page.locator('[data-testid="collab-tab-server"]').click();
await page.locator('[data-testid="collab-server-tab"]').waitFor({ state: "visible", timeout: 5000 });
const serverText = (await page.locator('[data-testid="collab-server-tab"]').innerText()) || "";
d.check(
  serverText.trim().length > 0 && !/\bserver\s+v?\d+\.\d+\.\d+\b/i.test(serverText),
  "Collaboration Server tab does not display server version numbers",
);
const serverScanLan = page.locator('[data-testid="collab-server-tab"] [data-testid="server-scan-lan"]');
await serverScanLan.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(
  await serverScanLan.isVisible(),
  "Collaboration Server tab exposes Scan Network button",
);

await page.locator('[data-testid="collab-tab-huddles"]').click();
await collabPanel.getByRole("button", { name: /^Start$/ }).first().waitFor({ state: "visible", timeout: 5000 });
await collabPanel.getByRole("button", { name: /^Start$/ }).first().click();
const startDlg = page.locator('[data-testid="huddle-start"]');
await startDlg.waitFor({ state: "visible", timeout: 5000 });
d.check(
  await startDlg.locator('[data-testid="server-scan-lan"]').isVisible(),
  "Start Huddle dialog exposes Scan Network button",
);
const adv = startDlg.locator('[data-testid="huddle-start-advanced"]');
d.check(await adv.isVisible(), "Start Huddle dialog has Advanced options");
await adv.locator("summary").click();
await startDlg.locator('[data-testid="huddle-start-gen-password"]').waitFor({ state: "visible", timeout: 5000 });
await startDlg.locator('[data-testid="huddle-start-gen-password"]').click();
await page.waitForFunction(
  () => (document.querySelector('[data-testid="huddle-start-password"]')?.value?.length ?? 0) === 14,
  null,
  { timeout: 5000 },
);
const generatedPw = await startDlg.locator('[data-testid="huddle-start-password"]').inputValue();
d.check(
  generatedPw.length === 14,
  `Start Huddle Generate button populated 14-char password (got len=${generatedPw.length})`,
);
await page.keyboard.press("Escape");
await startDlg.waitFor({ state: "hidden", timeout: 5000 });

const qrCheck = await page.evaluate(async () => {
  const { encodeQrMatrix, qrToSvgPath } = await import("/src/engine/interop/qrCode.ts");
  const { buildCollabHandoffUrls } = await import("/src/engine/interop/collabHandoff.ts");
  const urls = buildCollabHandoffUrls({
    kind: "huddle",
    server: "https://review.firm.example:8788",
    code: "ABC-1234",
  });
  const qr = encodeQrMatrix(urls.webUrl);
  const path = qr ? qrToSvgPath(qr) : "";
  return {
    webUrl: urls.webUrl,
    appUrl: urls.appUrl,
    qrSize: qr?.size ?? 0,
    pathLen: path.length,
    hasPasswordParam: /[?&](?:password|pw|secret)=/i.test(urls.webUrl + urls.appUrl),
  };
});
d.check(qrCheck.qrSize > 0 && qrCheck.pathLen > 20, `QR encoder emits SVG path (size=${qrCheck.qrSize})`);
d.check(!qrCheck.hasPasswordParam, "Handoff URLs & QR never include room passwords");

/* ── Phase V: Custom toolbars, recent carets & bundle buttons ────────────── */
const flyouts = await page.evaluate(() => ({
  measure: document.querySelectorAll('[data-testid="tool-flyout-measure"]').length,
  shape: document.querySelectorAll('[data-testid="tool-flyout-shape"]').length,
  markup: document.querySelectorAll('[data-testid="tool-flyout-markup"]').length,
  stamp: document.querySelectorAll('[data-testid="tool-recent-stamp"]').length,
  takeoff: document.querySelectorAll('[data-testid="tool-recent-takeoff"]').length,
}));
d.check(
  flyouts.measure === 0 && flyouts.shape === 0 && flyouts.markup === 0,
  `Family flyouts removed (${JSON.stringify(flyouts)})`,
);
d.check(
  flyouts.stamp === 1 && flyouts.takeoff === 1,
  "Stamp and Takeoff recent dropdown carets remain present",
);

const stampCaret = page.locator('[data-testid="tool-recent-stamp"]');
await stampCaret.scrollIntoViewIfNeeded();
await stampCaret.waitFor({ state: "visible", timeout: 5000 });
await stampCaret.click();
await page.locator(".uisel-popup").first().waitFor({ state: "visible", timeout: 5000 });
const stampPopupText = (await page.locator(".uisel-popup").first().textContent()) || "";
d.check(
  stampPopupText.includes("Open Stamp Collection"),
  "Stamp recent caret opens dropdown with Open Stamp Collection…",
);
await page.keyboard.press("Escape");
await page.locator(".uisel-popup").first().waitFor({ state: "hidden", timeout: 5000 });

// Settings -> Interface -> Toolbar: export/import + custom toolbar lifecycle
await page.keyboard.press("Control+,");
await page.getByRole("dialog").waitFor({ state: "visible", timeout: 5000 });
await page.getByText("Interface", { exact: true }).first().click();
await page.getByText("Toolbar", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
await page.getByText("Toolbar", { exact: true }).first().click();
await page.locator('[data-testid="toolbar-export-btn"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await page.locator('[data-testid="toolbar-export-btn"]').isVisible(), "toolbar-export-btn visible");
d.check(await page.locator('[data-testid="toolbar-import-btn"]').isVisible(), "toolbar-import-btn visible");

const newNameInput = page.getByLabel("New custom toolbar name");
await newNameInput.fill("Site Walk");
await page.locator('[data-testid="custom-toolbar-create-btn"]').click();
const addItemCombo = page.getByRole("combobox", { name: "Add item to Site Walk" });
await addItemCombo.waitFor({ state: "visible", timeout: 5000 });
await d.pickSelect(addItemCombo, /^Tool: Flag$/i);
await page.locator('[data-testid="settings-custom-toolbars"]').getByRole("button", { name: "+ Item" }).click();
await page.locator('[data-testid="settings-custom-toolbars"]').getByText("Flag").first().waitFor({ state: "visible", timeout: 5000 });
await page.getByRole("dialog").getByRole("button", { name: /^Done$/ }).click();
await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 5000 });

const customGroup = page.locator('[data-testid="custom-toolbar-group"]').first();
await customGroup.waitFor({ state: "visible", timeout: 5000 });
d.check(await customGroup.isVisible(), "Custom toolbar 'Site Walk' mounted on ToolsPanel");
d.check(
  (await customGroup.locator('button[aria-label="Flag"]').count()) === 1,
  "Custom toolbar contains added Flag tool button",
);

// Delete custom toolbar cleanly
await page.keyboard.press("Control+,");
await page.getByRole("dialog").waitFor({ state: "visible", timeout: 5000 });
await page.getByText("Interface", { exact: true }).first().click();
await page.getByText("Toolbar", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
await page.getByText("Toolbar", { exact: true }).first().click();
const delSiteWalkBtn = page.getByRole("button", { name: "Delete Site Walk" });
await delSiteWalkBtn.waitFor({ state: "visible", timeout: 5000 });
await delSiteWalkBtn.click();
await delSiteWalkBtn.waitFor({ state: "hidden", timeout: 5000 });
await page.getByRole("dialog").getByRole("button", { name: /^Done$/ }).click();
await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 5000 });
d.check(
  (await page.locator('[data-testid="custom-toolbar-group"]').count()) === 0,
  "Deleted custom toolbar unmounts cleanly",
);

// Settings -> General -> Shortcuts: export/import .amkeys.json
await page.keyboard.press("Control+,");
const dlg = page.getByRole("dialog");
await dlg.waitFor({ state: "visible", timeout: 5000 });
await dlg.getByText("General", { exact: true }).first().click();
await dlg.getByText("Shortcuts", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
await dlg.getByText("Shortcuts", { exact: true }).first().click();
await page.locator('[data-testid="shortcuts-export-btn"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await page.locator('[data-testid="shortcuts-export-btn"]').isVisible(), "shortcuts-export-btn visible");
d.check(await page.locator('[data-testid="shortcuts-import-btn"]').isVisible(), "shortcuts-import-btn visible");
await page.keyboard.press("Escape");
await dlg.waitFor({ state: "hidden", timeout: 5000 });

/* ── Phase W: OTRACK toggle & ARCH-E render telemetry ────────────────────── */
const otrackBtn = page.locator('[data-testid="sb-otrack-toggle"]');
const wasPressed = (await otrackBtn.getAttribute("aria-pressed")) === "true";
await otrackBtn.click();
await page.waitForFunction(
  (expected) => document.querySelector('[data-testid="sb-otrack-toggle"]')?.getAttribute("aria-pressed") === expected,
  wasPressed ? "false" : "true",
  { timeout: 5000 },
);
d.check(
  ((await otrackBtn.getAttribute("aria-pressed")) === "true") !== wasPressed,
  "StatusBar OTRACK toggle changes aria-pressed",
);
await otrackBtn.click();
await page.waitForFunction(
  (expected) => document.querySelector('[data-testid="sb-otrack-toggle"]')?.getAttribute("aria-pressed") === expected,
  wasPressed ? "true" : "false",
  { timeout: 5000 },
);

await page.keyboard.press("Control+,");
const dlgAdv = page.getByRole("dialog");
await dlgAdv.waitFor({ state: "visible", timeout: 5000 });
await dlgAdv.getByText("Advanced", { exact: true }).first().click();
await dlgAdv.getByText("Storage", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
await dlgAdv.getByText("Storage", { exact: true }).first().click();
const tel = page.locator('[data-testid="perf-tile-telemetry"]');
await tel.waitFor({ state: "visible", timeout: 5000 });
await tel.scrollIntoViewIfNeeded();
const telText = (await tel.locator("..").locator("..").textContent()) || "";
d.check(telText.includes("ARCH-E"), "Storage telemetry card mentions ARCH-E tile limits");
d.check(
  await page.locator('[data-testid="perf-tile-telemetry-reset"]').isVisible(),
  "Telemetry reset button visible",
);
await page.keyboard.press("Escape");

await d.report("Phases U, V & W");
