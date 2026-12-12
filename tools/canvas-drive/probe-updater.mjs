/**
 * PROBE — the in-app updater's surfaces: Settings ▸ Updates, Help ▸ Check for
 * Updates…, the status-bar indicator, and the update panel's install button.
 *
 * ⚠⚠ RULE 81. Owner's calls, 2026-09-14: "updater first" before the first public
 * build; checks ON by default and can be turned off; Windows and macOS install
 * updates too. The Tauri plugin cannot run in a browser, so the platform seam
 * (`useUpdaterStore.setHost`) is replaced with a fake that answers like a
 * desktop build — what this proves is every SURFACE a person sees and clicks, and
 * that the install button follows the install source (U3). What it cannot see: a
 * real download, signature check or restart — that is the first signed release.
 *
 *   node --import tsx tools/canvas-drive/probe-updater.mjs   (see README.md)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

const notice = () => page.evaluate(async () => (await import("/src/state/store.ts")).useAppStore.getState().notice);

/* ── 1. In a browser: Help ▸ Check for Updates… answers, and the panel is not offered ── */
await page.getByRole("button", { name: "Help", exact: true }).click();
await page.waitForTimeout(300);
const helpItem = page.locator(".menu-item").filter({ has: page.locator(".menu-label", { hasText: /^Check for Updates…$/ }) }).first();
d.check((await helpItem.count()) === 1, "Help ▸ Check for Updates… is on the menu");
await helpItem.click();
await page.waitForTimeout(500);
d.check(/web version updates itself when you reload/.test((await notice()) ?? ""), `⚠ in a browser it ANSWERS (§5.1: silence is not an answer) — ${JSON.stringify(await notice())}`);

/* ── 2. Settings ▸ General ▸ Updates: the read-out, the switch ON by default, the button ── */
await page.evaluate(async () => (await import("/src/state/store.ts")).useAppStore.getState().setNotice(null));
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.locator(".menu-dropdown .menu-item", { hasText: "Settings" }).first().click();
await page.waitForTimeout(700);
await page.evaluate(() => [...document.querySelectorAll("button.subtab")].find((x) => (x.textContent || "").trim() === "Updates")?.click());
await page.waitForTimeout(500);
const section = page.locator("[data-updates-settings]").first();
d.check((await section.count()) === 1 && (await section.isVisible()), "Settings ▸ Updates shows the updater section (it was a 'coming soon' placeholder)");
const text = ((await section.textContent()) ?? "").replace(/\s+/g, " ");
/* ⚠ Positive shape (probeAssertionShape): the automatic-check SWITCH is a live control —
   the placeholder's was disabled — rather than "the words 'coming soon' are absent". */
d.check((await section.locator('input[type="checkbox"]:not([disabled])').count()) >= 1, "…and its switch is a live control, not the placeholder's disabled one");
/* ⚠ The expected version is READ from the build the server is serving, never written
   here. This said "0.7.0 B1" and went red at the 0.7.1 B release with nothing broken
   — a probe that fails on every version bump teaches people to ignore it. */
const installed = await page.evaluate(async () => (await import("/src/version.ts")).VERSION.display);
d.check(/^\d+\.\d+\.\d+/.test(installed), `the build's own version was read (${JSON.stringify(installed)})`);
d.check(text.includes(installed), `…with the installed version, ${installed} — ${text.slice(0, 120)}`);
const auto = section.locator('label.frow:has-text("Check for updates automatically") input[type="checkbox"]').first();
d.check((await auto.count()) === 1 && (await auto.isChecked()), "⚠⚠ automatic checks are ON by default (owner's call)");
await auto.click();
await page.waitForTimeout(300);
const stored = await page.evaluate(async () => (await import("/src/state/settingsStore.ts")).useSettingsStore.getState().settings.updates.autoCheck);
d.check(stored === false, `…and turning it off reaches the setting (${stored})`);
await auto.click();
d.check(/IP address/.test(text), "…and the hint says what a check sends, IP included (the privacy page's claim)");
// ⚠ Settings has no Escape — it closes with Done (measured: the backdrop was still up).
await page.locator(".modal .btn", { hasText: /^Done$/ }).first().click();
await page.waitForTimeout(400);

/* ── 3. A desktop-like host with an offer: indicator → panel → install button follows U3 ── */
async function withHost(source) {
  await page.evaluate(async (src) => {
    const { useUpdaterStore } = await import("/src/state/updaterStore.ts");
    window.__upd = { download: 0, install: 0 };
    useUpdaterStore.getState().setHost({
      isSupported: () => true,
      installSource: () => src,
      /* ⚠ An offer no build will ever be at, so it is always NEWER than what is installed —
         "0.7.1" was an offer of the version already installed once 0.7.1 B shipped. */
      check: async () => ({ version: "9.9.9", notes: "Fixes.", bytes: null }),
      download: async (p) => { window.__upd.download++; p(10, 10); },
      installAndRestart: async () => { window.__upd.install++; },
    });
    await useUpdaterStore.getState().runCheck(Date.now(), true, true);
  }, source);
  await page.waitForTimeout(500);
}

await withHost("windows-installer");
const indicator = page.locator("[data-update-indicator]").first();
d.check((await indicator.count()) === 1 && (await indicator.isVisible()), `the status bar shows the update — "${(await indicator.textContent().catch(() => ""))}"`);
d.check((await page.locator("[data-update-panel]").count()) === 0, "⚠⚠ the CHECK did not open the panel by itself (§5: the user picks the moment)");
await indicator.click();
await page.waitForTimeout(500);
const panel = page.locator("[data-update-panel]").first();
d.check((await panel.isVisible()), "clicking the indicator opens the update panel");
d.check(((await panel.textContent()) ?? "").includes("9.9.9"), "…naming the offered version");
const install = panel.getByRole("button", { name: "Install and restart" });
d.check((await install.count()) === 1 && (await install.isVisible()), "⚠⚠⚠ a WINDOWS installer build is offered 'Install and restart' (it used to be withheld)");
const hit = await install.evaluate((el) => { const b = el.getBoundingClientRect(); const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return t === el || el.contains(t); });
d.check(hit, "…and the button is on top, so a click reaches it");
await install.click();
await page.waitForTimeout(500);
const restart = panel.getByRole("button", { name: "Restart now" });
d.check((await restart.count()) === 1, "after the download, it asks AGAIN before restarting (two clicks, §5)");
d.check((await page.evaluate(() => window.__upd.install)) === 0, "…and nothing has installed yet");
await restart.click();
await page.waitForTimeout(800);
d.check((await page.evaluate(() => window.__upd.install)) === 1, "⚠⚠ 'Restart now' installs — after the quit guard's flush found nothing unsaved");

/* A package-managed Linux install: no button, and it says why (U3). */
await panel.getByRole("button", { name: "Later" }).click();
await page.waitForTimeout(300);
await withHost("package");
await page.locator("[data-update-indicator]").first().click();
await page.waitForTimeout(500);
const panel2 = page.locator("[data-update-panel]").first();
d.check((await panel2.getByRole("button", { name: "Install and restart" }).count()) === 0, "⚠⚠⚠ a .deb/.rpm install is NEVER offered 'Install and restart' (U3)");
d.check(/package manager/i.test((await panel2.textContent()) ?? ""), "…and says to update through the package manager, with a link");
await panel2.getByRole("button", { name: "Later" }).click();
await page.waitForTimeout(300);
d.check((await page.locator("[data-update-panel]").count()) === 0 && (await page.locator("[data-update-indicator]").count()) === 1, "'Later' closes the panel and the indicator stays");

await page.locator("[data-update-indicator]").first().click();
await page.waitForTimeout(400);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
d.check((await page.locator("[data-update-panel]").count()) === 0, "⚠ a REAL Escape key closes the panel (a bubble-phase listener did not — measured)");

process.exit(await d.report("the updater's surfaces: settings, Help check, indicator, panel — and U3's button rule"));
