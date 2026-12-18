/**
 * PROBE — 0.9.10 shipped workflows: View Sync cover-page offset & label alignment,
 * i18n language switching + RTL document direction, and Workspace Profiles ("All").
 *
 *   node tools/canvas-drive/probe-0910-features.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open({ sample: "multipage.pdf" });
const { page } = d;
await page.waitForTimeout(800);

/* ── 1. View Sync page offset & Align by Sheet Label ──────────────────────── */
const syncBtn = page.locator('[data-testid="sb-viewsync-btn"]');
const syncMenuBtn = page.locator('[data-testid="sb-viewsync-menu"]');
d.check((await syncBtn.count()) === 1, "StatusBar renders View Sync toggle button");
d.check((await syncMenuBtn.count()) === 1, "StatusBar renders View Sync options menu trigger");

await syncMenuBtn.click();
await page.waitForTimeout(300);

const syncMenuEl = page.locator('.context-menu[role="menu"]');
d.check((await syncMenuEl.count()) === 1, "clicking View Sync menu trigger opens ContextMenu popover");

const plusOffsetItem = syncMenuEl.getByRole("menuitem", { name: /Page Offset \+1/i }).first();
d.check((await plusOffsetItem.count()) === 1, "View Sync menu exposes Page Offset +1 action");
await plusOffsetItem.click();
await page.waitForTimeout(250);

const activeOffsetAfterPlus = await page.evaluate(async () => {
  const { useViewSyncStore } = await import("/src/state/viewSyncStore.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const id = useDocumentsStore.getState().activeDocId;
  return id ? (useViewSyncStore.getState().offsets[id] ?? 0) : 0;
});
d.check(activeOffsetAfterPlus === 1, `View Sync offset incremented to +1 (got ${activeOffsetAfterPlus})`);

// Reset offset to 0 cleanly
await syncMenuBtn.click();
await page.waitForTimeout(250);
const resetItem = syncMenuEl.getByRole("menuitem", { name: /Reset/i }).first();
if ((await resetItem.count()) === 1) {
  await resetItem.click({ force: true }).catch(() => {});
  await page.waitForTimeout(150);
}
while ((await syncMenuEl.count()) > 0) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
}

/* ── 2. i18n Language Switcher & RTL Document Direction ───────────────────── */
await page.getByRole("button", { name: "File", exact: true }).click();
await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
const settingsBtn = page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Settings/ }).first();
d.check((await settingsBtn.count()) === 1, "File ▸ Settings… menu item is present");
await settingsBtn.click();
await page.waitForTimeout(500);

const langWrap = page.locator('[data-testid="settings-language-select"]');
d.check((await langWrap.count()) === 1, "Settings renders language selector");

await langWrap.getByRole("combobox").first().click();
await page.waitForTimeout(250);
const arabicOpt = page.getByRole("option", { name: /العربية|Arabic/i }).first();
d.check((await arabicOpt.count()) === 1, "language selector includes Arabic (RTL)");
await arabicOpt.click();
await page.waitForTimeout(300);

const rtlState = await page.evaluate(() => ({
  dir: document.documentElement.dir,
  lang: document.documentElement.lang,
}));
d.check(rtlState.dir === "rtl" && rtlState.lang === "ar", `selecting Arabic applies RTL (dir=${rtlState.dir}, lang=${rtlState.lang})`);

await langWrap.getByRole("combobox").first().click();
await page.waitForTimeout(250);
const autoOpt = page.getByRole("option", { name: /Auto|English/i }).first();
if ((await autoOpt.count()) === 1) {
  await autoOpt.click();
  await page.waitForTimeout(250);
}
const ltrState = await page.evaluate(() => document.documentElement.dir);
d.check(ltrState === "ltr", `switching back restores LTR direction (dir=${ltrState})`);

await page.keyboard.press("Escape");
await page.waitForTimeout(250);

/* ── 3. Workspace Profiles ("All") ────────────────────────────────────────── */
const profileTrigger = page.getByRole("combobox", { name: "Workspace profiles" }).first();
d.check((await profileTrigger.count()) === 1, "Workspace profiles switcher is present");
await profileTrigger.click();
await page.waitForTimeout(250);

const allProfile = page.getByRole("option", { name: /^All$/ }).first();
d.check((await allProfile.count()) === 1, 'Workspace profiles list includes the built-in "All" profile');
await allProfile.click();
await page.waitForTimeout(400);

const profileText = await profileTrigger.innerText();
d.check(/\bAll\b/.test(profileText), `active workspace profile updated to All (${JSON.stringify(profileText)})`);

process.exit(await d.report("0.9.10 features"));
