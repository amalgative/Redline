/**
 * PROBE — selecting and deselecting a markup does NOT move the document.
 *
 * ⚠⚠ **RULE 81.** The owner, 2026-09-14: the quick-properties bar "makes the UI jump
 * around a lot". With nothing selected and a navigation tool active the bar
 * auto-hides, and it used to be REMOVED — so every select/deselect shifted the
 * canvas by the bar's height (HANDOFF already recorded "~30 px"). The setting that
 * reserves its space existed but defaulted OFF; it defaults ON now.
 *
 * ⚠ Measured, not assumed: the canvas's on-screen top with a markup selected, and
 * again after deselecting. The control: the bar's CONTROLS really do hide, so a
 * build where they simply stayed visible cannot pass by accident.
 * ⚠⚠ And the bar's COLOUR does not change (owner, 2026-09-14). The idle bar was
 * `visibility: hidden` as a whole, which showed the app background in its place —
 * a differently coloured strip on every deselect. Only its controls hide now.
 *
 *   node --import tsx tools/canvas-drive/probe-propsbarstable.mjs   (see README.md)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(1000);

/* Defaults, whatever this browser saved before: the probe is about the DEFAULT. */
const defaults = await page.evaluate(async () => {
  const { DEFAULT_SETTINGS } = await import("/src/engine/settings/schema.ts");
  return { reserve: DEFAULT_SETTINGS.layout.quickSettingsReserveSpace, always: DEFAULT_SETTINGS.layout.quickSettingsAlways, edge: DEFAULT_SETTINGS.layout.quickSettings };
});
d.check(defaults.reserve === true, `⚠⚠ reserving the bar's space is the DEFAULT (${JSON.stringify(defaults)})`);

const canvasTop = () =>
  page.evaluate(() => {
    const c = document.querySelector("canvas");
    return c ? Math.round(c.getBoundingClientRect().top) : null;
  });
const bar = () =>
  page.evaluate(() => {
    const b = document.querySelector(".props-bar");
    if (!b) return null;
    const cs = getComputedStyle(b);
    const label = b.querySelector(".props-label");
    return {
      painted: cs.visibility !== "hidden",
      background: cs.backgroundColor,
      border: cs.borderBottomColor,
      controlsVisible: !!label && getComputedStyle(label).visibility !== "hidden",
      height: Math.round(b.getBoundingClientRect().height),
    };
  });

/* Draw a rectangle (it stays selected), then go back to Select and deselect. */
d.check(await d.arm("Rectangle", { group: /^Draw/ }), "fixture: the Rectangle tool armed");
await d.dragCanonical(120, 240, 320, 360, { size: PAGE });
await page.waitForTimeout(700);
await page.keyboard.press("v"); // the Select tool
await page.waitForTimeout(400);
const selCount = await page.evaluate(async () => {
  const dm = (await import("/src/state/documentsStore.ts")).useDocumentsStore.getState();
  return (await import("/src/state/sceneStore.ts")).useSceneStore.getState().scenes[dm.activeDocId]?.selection?.length ?? 0;
});
if (selCount === 0) {
  // select it back if pressing V cleared the selection
  await page.evaluate(async () => {
    const dm = (await import("/src/state/documentsStore.ts")).useDocumentsStore.getState();
    const ss = (await import("/src/state/sceneStore.ts")).useSceneStore;
    const sc = ss.getState().scenes[dm.activeDocId];
    ss.getState().setSelection?.(dm.activeDocId, sc.markups.map((m) => m.id));
  });
  await page.waitForTimeout(400);
}
const withSel = { top: await canvasTop(), bar: await bar() };
d.check(withSel.bar?.painted === true && withSel.bar.controlsVisible === true, `fixture: with a markup selected the bar and its controls show (${JSON.stringify(withSel.bar)})`);
/* ⚠ Positive shape: computed `rgb(…)` (no alpha) is an opaque colour; a transparent
   bar computes as `rgba(0, 0, 0, 0)` and cannot match. */
d.check(/^rgb\(\d+, \d+, \d+\)$/.test(withSel.bar?.background ?? ""), `fixture: the bar has an opaque background colour (${withSel.bar?.background})`);

await page.keyboard.press("Escape");
await page.waitForTimeout(700);
const noSel = { top: await canvasTop(), bar: await bar() };
d.check(noSel.bar !== null && noSel.bar.controlsVisible === false, `THE CONTROL — with nothing selected the bar's controls are HIDDEN, not just left showing (${JSON.stringify(noSel.bar)})`);
d.check(noSel.bar?.painted === true && noSel.bar.background === withSel.bar?.background && noSel.bar.border === withSel.bar?.border,
  `⚠⚠⚠ the bar keeps its colour: background ${withSel.bar?.background} → ${noSel.bar?.background}, border ${withSel.bar?.border} → ${noSel.bar?.border}, painted ${noSel.bar?.painted}`);
d.check(noSel.bar?.height === withSel.bar?.height, `…and its height (${withSel.bar?.height} → ${noSel.bar?.height})`);
d.check(withSel.top !== null && withSel.top === noSel.top, `⚠⚠⚠ the document did not move: canvas top ${withSel.top} selected → ${noSel.top} deselected`);

process.exit(await d.report("selecting and deselecting a markup does not move the document or change the bar's colour"));
