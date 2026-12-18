/**
 * PROBE — §796's application clause: *"After a new hatch pattern is created, it will appear in
 * the Hatch lists in the hatch dropdowns"* — and choosing one changes the sheet, travels in the
 * markup, and survives a save.
 *
 * Rule 81. The renderers, the PDF bake and the file round trips are unit-tested
 * (`render/customHatch.test.ts`, the two sweeps); the list itself is (`ui/hatchChoices.test.ts`).
 * What only a probe answers: that a pattern in the user's PALETTE reaches the dropdown of a
 * real selected markup, that choosing it changes the INK, and that the markup keeps it when
 * the palette no longer has it — the owner's "Copied into each markup" (2026-10-02).
 *
 * ## The oracles
 *
 * - The markup layer's COLOUR sum (`probe-hatch.mjs`'s instrument — coverage cannot see a
 *   pattern drawn inside a fill).
 * - The scene store: the markup carries the pattern's SNAPSHOT, field for field.
 * - ⚠⚠ The palette pattern DELETED: the ink does not change and the dropdown names the
 *   pattern "(kept in this markup)" — never "Solid".
 * - The saved file, read in node: `/AmedCustomHatch` decodes to the same snapshot.
 *
 *   node tools/canvas-drive/probe-customhatch.mjs   (see README.md for setup)
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

/** Horizontal lines every 9 pt and verticals every 18 — a pattern no built-in is. */
const BRICK = {
  id: "probe-brick",
  name: "Probe Brick",
  families: [
    { angle: 0, origin: [0, 0], delta: [0, 9], dash: [] },
    { angle: 90, origin: [0, 0], delta: [9, 18], dash: [9, -9] },
  ],
};
const setPalette = (patterns) =>
  page.evaluate(async (pats) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({ ...s, hatchPatternSets: [{ id: "probe-set", name: "Probe set", patterns: pats }] }));
  }, patterns);
await setPalette([BRICK]);

const patternCtl = () => page.locator('[aria-label="Hatch / fill pattern"]');
const ink = () =>
  d.onLayers(({ markup }) => {
    let sum = 0;
    for (let i = 0; i < markup.length; i += 4) sum += markup[i] + markup[i + 1] + markup[i + 2];
    return sum;
  });
const markupNow = () =>
  page.evaluate(async () => {
    const { useSceneStore } = await import("/src/state/sceneStore.ts");
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const sc = useSceneStore.getState().scenes[useDocumentsStore.getState().activeDocId];
    const m = sc.markups.find((x) => x.type === "rectangle");
    return m ? { id: m.id, hatch: m.hatch ?? null, customHatch: m.customHatch ?? null, selected: sc.selection.includes(m.id) } : null;
  });
async function choose(label) {
  await patternCtl().click();
  await page.waitForTimeout(300);
  const opt = page.getByRole("option", { name: label, exact: true }).first();
  const there = await opt.isVisible().catch(() => false);
  if (there) await opt.click();
  else await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  return there;
}
const shown = () => patternCtl().innerText();

/* A filled rectangle, drawn and selected. */
d.check(await d.arm("Rectangle", { group: /^Markup/ }), "the Rectangle tool armed");
await page.locator('[aria-label="Fill color"]').first().click();
await page.waitForTimeout(400);
await page.locator(".colorfield-sw").first().click();
await page.waitForTimeout(500);
await d.dragCanonical(120, 120, 380, 320);
await page.waitForTimeout(900);
const drawn = await markupNow();
d.check(!!drawn && drawn.selected, `a filled rectangle is drawn and selected (${JSON.stringify(drawn)})`);
await d.arm("Select", { group: /^Select|^Navigate|^Markup/ }).catch(() => {});
await page.waitForTimeout(300);

/* ── the list ── */
await patternCtl().click();
await page.waitForTimeout(400);
const options = await page.getByRole("option").allTextContents();
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
d.check(options.includes("Probe Brick — Probe set"), `⚠⚠ the PALETTE's pattern is in the Hatch list, named with its set (${options.join(" · ")})`);
d.check(options.includes("Solid") && options.includes("Diagonal"), "…after Solid and the built-ins");

/* ── the effect ── */
const solid = await ink();
d.check(await choose("Probe Brick — Probe set"), "the palette pattern is choosable");
const hatched = await ink();
d.check(Math.abs(hatched - solid) > solid * 0.001, `⚠⚠ CHOOSING IT CHANGES THE SHEET (ink ${solid} → ${hatched})`);
const after = await markupNow();
d.check(JSON.stringify(after?.customHatch) === JSON.stringify(BRICK), `⚠⚠ the markup carries the pattern's SNAPSHOT, field for field (${JSON.stringify(after?.customHatch)?.slice(0, 80)})`);
d.check(after?.hatch === null, "…and no built-in name beside it");

/* A built-in choice must REPLACE it, or the stale snapshot would keep winning. */
d.check(await choose("Crosshatch"), "a built-in is choosable on the same markup");
const swapped = await markupNow();
d.check(swapped?.hatch === "cross" && swapped?.customHatch === null, `⚠ choosing a built-in CLEARS the snapshot (${JSON.stringify(swapped)})`);
d.check(await choose("Probe Brick — Probe set"), "…and back to the palette pattern");
const again = await ink();
d.check(Math.abs(again - hatched) <= Math.max(64, hatched * 0.0005), `…drawing exactly what it drew before (ink ${hatched} → ${again})`);

/* ── the palette loses it; the markup does not ── */
await setPalette([]);
await page.waitForTimeout(700);
const orphaned = await ink();
d.check(Math.abs(orphaned - again) <= Math.max(64, again * 0.0005), `⚠⚠⚠ with the pattern DELETED from the palette the sheet is unchanged (ink ${again} → ${orphaned})`);
const label = (await shown()).trim();
d.check(/Probe Brick \(kept in this markup\)/.test(label), `⚠⚠ …and the dropdown names it as KEPT IN THE MARKUP, not Solid (${JSON.stringify(label)})`);

/* ⚠ Checked BEFORE the save: in the browser build Save As raises its own notice, "Saved as a
   download…", in the same banner — which is information, not a fault of this feature. */
d.check(!(await d.error()), `no error banner before saving (${await d.error()})`);

/* ── the saved file ── */
await page.evaluate(() => {
  window.__saved = [];
  window.__blobs = new Map();
  const create = URL.createObjectURL;
  URL.createObjectURL = function (b) {
    const u = create.call(URL, b);
    window.__blobs.set(u, b);
    return u;
  };
  const real = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      window.__saved.push(this.href);
      return;
    }
    return real.apply(this, arguments);
  };
});
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: /^Save As/ }).first().click();
await page.waitForTimeout(4000);
const bytes = await page.evaluate(async () => {
  const blob = window.__blobs.get(window.__saved[0]);
  return blob ? Array.from(new Uint8Array(await blob.arrayBuffer())) : null;
});
d.check(!!bytes && bytes.length > 1000, `Save As wrote a file (${bytes?.length ?? 0} bytes)`);
if (bytes) {
  const doc = await PDFDocument.load(new Uint8Array(bytes), { updateMetadata: false });
  let carried = null;
  for (const p of doc.getPages()) {
    const annots = doc.context.lookup(p.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (const r of annots.asArray()) {
      const a = doc.context.lookup(r);
      const v = a instanceof PDFDict ? a.get(PDFName.of("AmedCustomHatch")) : undefined;
      if (v instanceof PDFString || v instanceof PDFHexString) carried = JSON.parse(v.decodeText());
    }
  }
  d.check(JSON.stringify(carried) === JSON.stringify(BRICK), `⚠⚠ the saved file carries the SAME snapshot (${JSON.stringify(carried)?.slice(0, 80)})`);
}

/* ── and back to Solid ── */
d.check(await choose("Solid"), "Solid is choosable");
const cleared = await markupNow();
d.check(cleared?.customHatch === null && cleared?.hatch === null, `…and clears the snapshot (${JSON.stringify(cleared)})`);
d.check(Math.abs((await ink()) - solid) <= Math.max(64, solid * 0.0005), "…and the ink is the solid fill's again");

const banner = await d.error();
d.check(!banner || /^Saved as a download/.test(banner), `no error banner other than Save As's own download notice (${banner})`);
process.exit(await d.report("§796 — a custom hatch from the palette, on a markup, in the file"));
