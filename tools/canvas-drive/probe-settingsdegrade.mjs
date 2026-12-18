/**
 * PROBE — a settings file that does not survive parsing is NOT overwritten.
 *
 * ## ⚠⚠⚠ THE ORACLE IS THE STORED BYTES, NOT THE BANNER
 *
 * A banner appearing over a file being quietly overwritten is precisely the
 * failure mode this exists to prevent — the user is told something went wrong
 * while the thing they would want back is destroyed behind the message. So the
 * banner is a CONTROL (it proves the degradation was detected, rather than the
 * app failing some other way) and the ORACLE is that
 * `localStorage["amalgative-settings"]` is **byte-identical** to what was seeded,
 * after the user has changed a setting and reloaded.
 *
 * ## The defect, measured before this was written
 *
 * `spec.md:149` requires *"strip that key, log a warning, and apply the system
 * default"*. The schema implemented strip-and-default across 180 `.catch` sites
 * and never the warning, so a replacement was invisible — and `App.tsx`'s 800 ms
 * autosave wrote the degraded value back over the user's file. **One malformed
 * key cost the whole file, permanently, on disk.**
 *
 * `parseSettings` DEGRADES AND RETURNS A VALUE rather than throwing, so the boot
 * loader's `catch` only ever fired on `JSON.parse` — never on a schema
 * replacement.
 *
 * ## ⚠⚠ Why no unit test can reach this
 *
 * The protection is `if (settingsDegradedRef.current) return;` inside a
 * `useSettingsStore.subscribe` in a `useEffect`. The sequence that matters —
 * degrade, then a user change, then a RESTART — needs the real boot path twice.
 * `engine/settings/degradedLoad.test.ts` covers the DETECTOR; this covers the
 * refusal, and nothing else does.
 *
 *   node tools/canvas-drive/probe-settingsdegrade.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const KEY = "amalgative-settings";

/**
 * A realistic file with ONE malformed value.
 *
 * ⚠ The dictionary is the corrupt field because its loss is the one Draft
 * challenged — and `spellUserWords: [..., 42, ...]` costs the WHOLE dictionary,
 * not the bad entry. The signature and presets are present and VALID so that a
 * fix which threw everything away would be visible as more than one loss.
 */
const CORRUPT = JSON.stringify({
  behavior: { spellUserWords: ["arris", 42, "mullion"], showGrid: false },
  customTools: [{ id: "a", name: "Cloud 2mm", baseTool: "rectangle" }],
  signature: { name: "A. Lockwood", title: "PM", imageDataUrl: null },
});

/** The same file with the dictionary valid — the control seed. */
const CLEAN = JSON.stringify({
  behavior: { spellUserWords: ["arris", "soffit", "mullion"], showGrid: false },
  customTools: [{ id: "a", name: "Cloud 2mm", baseTool: "rectangle" }],
  signature: { name: "A. Lockwood", title: "PM", imageDataUrl: null },
});

const d = await open({ sample: "sample.pdf" });
const page = d.page;

const seed = (v) => page.evaluate(([k, s]) => localStorage.setItem(k, s), [KEY, v]);
const stored = () => page.evaluate((k) => localStorage.getItem(k), KEY);
const reload = async () => {
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500); // boot + well past the 800 ms autosave debounce
};

/** View ▸ Grid ▸ Show Grid — writes `behavior.showGrid` through the settings store. */
async function toggleShowGrid() {
  await page.getByRole("button", { name: "View", exact: true }).click();
  /**
   * ⚠⚠ **THE SUBMENU IS "Grid & Snap", NOT "Grid"** — measured on this probe's
   * first run, which threw after 2 checks waiting 30 s for `/^Grid$/`. A
   * parent's accessible name also carries its chevron (`"Grid & Snap ▸"`), and a
   * CHECKED leaf carries a leading `✓` from `menu-check` — so "Show Grid" is
   * named `"Show Grid"` while off and `"✓ Show Grid"` once on. This toggles it
   * twice across the run, so both forms must match or the second phase fails for
   * a reason that has nothing to do with settings.
   *
   * ⚠ Parents are HOVERED, never clicked: `menu-subwrap` opens on `onMouseEnter`
   * and the parent's own `onClick` toggles it, so Playwright's hover-then-click
   * opens the submenu and immediately shuts it.
   */
  await page.getByRole("menuitem", { name: /^Grid & Snap\s*▸?$/ }).first().hover();
  await page.getByRole("menuitem", { name: /^✓?\s*Show Grid\s*$/ }).first().click();
  await page.waitForTimeout(2000); // let the 800 ms debounce fire and settle
}

/* ── 1 · a DEGRADED file is detected, and not written over ────────────────── */

await seed(CORRUPT);
await reload();

const banner = await page.locator(".menubar-error").first();
const bannerText = (await banner.count()) ? ((await banner.textContent()) ?? "") : "";
d.check(
  /settings/i.test(bannerText),
  `⚠ CONTROL: the degradation is reported to the user (banner: ${JSON.stringify(bannerText.slice(0, 90))})`,
);
d.check(
  /spellUserWords|could not be read/i.test(bannerText),
  "⚠ …and the banner names what happened, so this is the detection and not some other failure",
);

await toggleShowGrid();
await reload();

const afterDegraded = await stored();
d.check(
  afterDegraded === CORRUPT,
  "⚠⚠⚠ THE ORACLE: after a degraded load, a user change and a RESTART, the stored file is BYTE-IDENTICAL",
);
if (afterDegraded !== CORRUPT) {
  console.log("    seeded :", CORRUPT.slice(0, 150));
  console.log("    stored :", String(afterDegraded).slice(0, 150));
}

/* ── 2 · THE CONTROL THAT STOPS THIS BECOMING "SETTINGS DON'T SAVE" ───────── */

/**
 * ⚠⚠ **Not optional, and the assertion a cold reviewer should look for first.**
 * A fix that suppressed autosave unconditionally passes every check above — and
 * would be a worse bug than the one being fixed, presenting as "settings don't
 * save". Suppression must fire ONLY on a degraded load.
 */
await seed(CLEAN);
await reload();

const cleanBanner = await page.locator(".menubar-error").first();
d.check(
  (await cleanBanner.count()) === 0 || !/settings/i.test((await cleanBanner.textContent()) ?? ""),
  "⚠ a CLEAN file raises no settings error",
);

await toggleShowGrid();
await reload();

const afterClean = await stored();
let persisted = null;
try {
  persisted = JSON.parse(String(afterClean))?.behavior?.showGrid;
} catch { /* reported by the check below */ }

d.check(
  afterClean !== CLEAN,
  "⚠⚠ THE CONTROL: a CLEAN file still autosaves — the stored value CHANGED after a user edit",
);
d.check(
  persisted === true,
  `⚠⚠ …and it changed to the value the user chose (behavior.showGrid = ${JSON.stringify(persisted)}, seeded false)`,
);

/*
 * ⚠ The dictionary must also survive a clean round trip — a suppression bug that
 * saved DEFAULTS over a clean file would pass the "it changed" check above.
 */
let words = null;
try {
  words = JSON.parse(String(afterClean))?.behavior?.spellUserWords;
} catch { /* reported below */ }
d.check(
  Array.isArray(words) && words.length === 3,
  `⚠ …without losing the user's dictionary on the way (${JSON.stringify(words)})`,
);

process.exit(await d.report("Settings — a degraded file is not overwritten"));
