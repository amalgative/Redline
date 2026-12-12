/**
 * PROBE — the Shortcuts editor, and the tool key that never worked.
 *
 * ## ⚠⚠⚠ WHAT THIS EXISTS TO CATCH
 *
 * The tool keys were written down TWICE: `ui/toolList.ts`'s `key:` field, shown
 * in every tooltip, and two hard-coded maps inside `Viewport.tsx`'s keydown
 * handler, which is what actually fired. They disagreed —
 *
 *     stamp   toolList = "M"   Viewport = (nothing)
 *
 * — so **Stamp advertised a shortcut that did nothing**, and no test could see
 * it: each copy was self-consistent and nothing compared them.
 * `engine/input/keymap.ts` is the one source now.
 *
 * ⚠⚠ **A UNIT TEST CANNOT CLOSE THIS.** `keymap.test.ts` proves the model
 * resolves `M` to `stamp`; only pressing the key proves the app is asking the
 * model. That gap is the entire history of this bug.
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;
await page.waitForTimeout(1200);

const activeTool = () =>
  page.evaluate(async () => {
    const m = await import("/src/state/sceneStore.ts");
    return m.useSceneStore.getState().activeTool;
  });

// ── the defect: the advertised key must fire ───────────────────────────────
await page.evaluate(async () => {
  const m = await import("/src/state/sceneStore.ts");
  m.useSceneStore.getState().setActiveTool("select");
});
d.check((await activeTool()) === "select", "the control: the Select tool is armed to start");

await page.keyboard.press("m");
await page.waitForTimeout(400);
const afterM = await activeTool();
d.check(
  afterM === "stamp",
  `⚠⚠ M ARMS THE STAMP TOOL — the key toolList has always advertised (got "${afterM}")`,
);

// ⚠ A control, so the check above cannot pass by everything arming Stamp.
await page.keyboard.press("r");
await page.waitForTimeout(400);
d.check((await activeTool()) === "rectangle", "the control: R still arms Rectangle");

// ⚠ And Shift+letter still means the MEASURE tool, which used to live in a
// separate branch of the handler and now lives in the chord itself.
await page.keyboard.press("Shift+a");
await page.waitForTimeout(400);
const afterShiftA = await activeTool();
d.check(
  afterShiftA === "area",
  `Shift+A arms Area, not Arrow — the bare/Shift split survived the move (got "${afterShiftA}")`,
);
await page.keyboard.press("a");
await page.waitForTimeout(400);
d.check((await activeTool()) === "arrow", "…and bare A still arms Arrow");

// ── an override actually re-binds ──────────────────────────────────────────
await page.evaluate(async () => {
  const m = await import("/src/state/settingsStore.ts");
  m.useSettingsStore.getState().update((s) => ({ ...s, shortcuts: { rectangle: "Q" } }));
});
await page.waitForTimeout(300);
await page.evaluate(async () => {
  const m = await import("/src/state/sceneStore.ts");
  m.useSceneStore.getState().setActiveTool("select");
});
await page.keyboard.press("q");
await page.waitForTimeout(400);
d.check((await activeTool()) === "rectangle", "⚠⚠ a REMAPPED key fires — Q now arms Rectangle");

/**
 * ⚠⚠ Re-armed to Select FIRST. The previous version pressed R while Rectangle
 * was ALREADY armed from the Q press and asserted it was Rectangle — which is
 * true whether or not R still binds. **A check satisfied by the state it starts
 * in measures nothing**, and it passed on the mutant run of a sibling probe
 * earlier today for exactly that reason.
 */
await page.evaluate(async () => {
  const m = await import("/src/state/sceneStore.ts");
  m.useSceneStore.getState().setActiveTool("select");
});
await page.keyboard.press("r");
await page.waitForTimeout(400);
const afterOldR = await activeTool();
d.check(
  afterOldR === "select",
  `…and R no longer arms anything, because the override MOVED the binding (got "${afterOldR}")`,
);

// ── the editor is on screen and lists what it should ───────────────────────
await page.evaluate(async () => {
  const m = await import("/src/state/settingsStore.ts");
  m.useSettingsStore.getState().update((s) => ({ ...s, shortcuts: {} }));
});
// ⚠ Through the real menu, as `probe-helpmenu.mjs` does. `Settings…` is the
// LAST item of the FILE menu, not Edit — checked in the source, because the
// first version of this probe guessed Edit and timed out for 30 s saying only
// "locator.click: Timeout", which names the symptom and not the menu.
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.locator(".menu-dropdown .menu-item", { hasText: "Settings" }).first().click();
await page.waitForTimeout(700);
// The Shortcuts sub-tab lives under the General group (`subtabbar`).
const shown = await page.evaluate(() => {
  const tab = [...document.querySelectorAll("button.subtab")].find(
    (x) => (x.textContent || "").trim() === "Shortcuts",
  );
  if (!tab) return { found: false, tabs: [...document.querySelectorAll("button.subtab")].map((t) => t.textContent.trim()) };
  tab.click();
  return { found: true, tabs: [] };
});
d.check(shown.found, `the Settings panel offers a Shortcuts section (${(shown.tabs || []).join(" · ")})`);
if (shown.found) {
  await page.waitForTimeout(600);
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll("button")]
      .map((b) => (b.getAttribute("aria-label") || "").trim())
      .filter((l) => l.startsWith("Change the shortcut for ")),
  );
  d.check(
    rows.length >= 15,
    `the editor lists the bindable tools (${rows.length}) — it was a read-only paragraph before`,
  );
  d.check(
    rows.some((r) => r.includes("Stamp")),
    "…including Stamp, whose key this whole change exists for",
  );
}

process.exit(await d.report("Shortcuts — the advertised key fires, and can be remapped"));
