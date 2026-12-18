/**
 * PROBE — §725's application clause: *"After a new line style is created, it will appear in the
 * Style lists in the linestyles menu"* — and choosing one changes the sheet, travels in the
 * markup, and survives a save.
 *
 * Rule 81. The renderers, the PDF bake and the file round trips are unit-tested
 * (`render/customLine.test.ts`, the two sweeps); the list itself is (`ui/lineStyleChoices.test.ts`).
 * What only a probe answers: that a style in the user's PALETTE reaches the Style list of a
 * real selected line, that choosing it changes the INK, and that the markup keeps it when the
 * palette no longer has it — the owner's "Copied into each markup" (2026-10-02).
 *
 * ## The oracles
 *
 * - The markup layer's COLOUR sum.
 * - The scene store: the markup carries the pattern's SNAPSHOT, field for field.
 * - ⚠⚠ The palette style DELETED: the ink does not change and the list names the style
 *   "(kept in this markup)" — never "Solid".
 * - The saved file, read in node: `/AmedCustomLine` decodes to the same snapshot.
 *
 *   node tools/canvas-drive/probe-customhatch.mjs   (see README.md for setup)
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

/** Two rails and a tie every 12 pt — a line no built-in style draws. */
const BRICK = {
  id: "probe-rail",
  name: "Probe Rail",
  elements: [
    { kind: "line", id: "a", dash: [], width: 1, offset: 4 },
    { kind: "line", id: "b", dash: [], width: 1, offset: -4 },
    { kind: "vector", id: "t", points: [[0, -5], [0, 5]], interval: 12, offset: 0, closed: false },
  ],
};
const setPalette = (styles) =>
  page.evaluate(async (sts) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({ ...s, lineStyleSets: [{ id: "probe-set", name: "Probe styles", styles: sts }] }));
  }, styles);
await setPalette([BRICK]);

const patternCtl = () => page.locator('[aria-label="Line style"]');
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
    const m = sc.markups.find((x) => x.type === "line");
    return m ? { id: m.id, lineStyle: m.lineStyle, customLine: m.customLine ?? null, selected: sc.selection.includes(m.id) } : null;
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

/* A line, drawn and selected. */
d.check(await d.arm("Line", { group: /^Markup|^Draw|^Shapes/ }), "the Line tool armed");
await d.dragCanonical(120, 220, 420, 220);
await page.waitForTimeout(900);
const drawn = await markupNow();
d.check(!!drawn && drawn.selected, `a line is drawn and selected (${JSON.stringify(drawn)})`);
await d.arm("Select", { group: /^Select|^Navigate|^Markup/ }).catch(() => {});
await page.waitForTimeout(300);

/* ── the list ── */
await patternCtl().click();
await page.waitForTimeout(400);
const options = await page.getByRole("option").allTextContents();
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
d.check(options.includes("Probe Rail — Probe styles"), `⚠⚠ the PALETTE's style is in the Style list, named with its set (${options.join(" · ")})`);
d.check(options.includes("Solid") && options.includes("Dashed"), "…after the built-ins");

/* ── the effect ── */
const solid = await ink();
d.check(await choose("Probe Rail — Probe styles"), "the palette style is choosable");
const hatched = await ink();
d.check(Math.abs(hatched - solid) > solid * 0.001, `⚠⚠ CHOOSING IT CHANGES THE SHEET (ink ${solid} → ${hatched})`);
const after = await markupNow();
d.check(JSON.stringify(after?.customLine) === JSON.stringify(BRICK), `⚠⚠ the markup carries the style's SNAPSHOT, field for field (${JSON.stringify(after?.customLine)?.slice(0, 80)})`);

/* A built-in choice must REPLACE it, or the stale snapshot would keep winning. */
d.check(await choose("Dashed"), "a built-in is choosable on the same markup");
const swapped = await markupNow();
d.check(swapped?.lineStyle === "dashed" && swapped?.customLine === null, `⚠ choosing a built-in CLEARS the snapshot (${JSON.stringify(swapped)})`);
d.check(await choose("Probe Rail — Probe styles"), "…and back to the palette style");
const again = await ink();
d.check(Math.abs(again - hatched) <= Math.max(64, hatched * 0.0005), `…drawing exactly what it drew before (ink ${hatched} → ${again})`);

/* ── the palette loses it; the markup does not ── */
await setPalette([]);
await page.waitForTimeout(700);
const orphaned = await ink();
d.check(Math.abs(orphaned - again) <= Math.max(64, again * 0.0005), `⚠⚠⚠ with the style DELETED from the palette the sheet is unchanged (ink ${again} → ${orphaned})`);
const label = (await shown()).trim();
d.check(/Probe Rail \(kept in this markup\)/.test(label), `⚠⚠ …and the list names it as KEPT IN THE MARKUP, not Solid (${JSON.stringify(label)})`);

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
      const v = a instanceof PDFDict ? a.get(PDFName.of("AmedCustomLine")) : undefined;
      if (v instanceof PDFString || v instanceof PDFHexString) carried = JSON.parse(v.decodeText());
    }
  }
  d.check(JSON.stringify(carried) === JSON.stringify(BRICK), `⚠⚠ the saved file carries the SAME snapshot (${JSON.stringify(carried)?.slice(0, 80)})`);
}

/* ── and back to Solid ── */
d.check(await choose("Solid"), "Solid is choosable");
const cleared = await markupNow();
d.check(cleared?.customLine === null && cleared?.lineStyle === "solid", `…and clears the snapshot (${JSON.stringify(cleared)})`);
d.check(Math.abs((await ink()) - solid) <= Math.max(64, solid * 0.0005), "…and the ink is the plain line's again");

/* ── ⚠⚠ the control: NOT offered where it would not draw ── */
await setPalette([BRICK]);
await page.keyboard.press("Escape");
d.check(await d.arm("Callout", { group: /^Annotate|^Markup|^Draw/ }), "the Callout tool armed");
await d.clickCanonical(120, 420);
await d.doubleClickCanonical(320, 420);
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
await d.arm("Callout", { group: /^Annotate|^Markup|^Draw/ });
await page.waitForTimeout(400);
await patternCtl().click();
await page.waitForTimeout(400);
const calloutOptions = await page.getByRole("option").allTextContents();
await page.keyboard.press("Escape");
d.check(calloutOptions.length === 8 && !calloutOptions.some((o) => /Probe Rail/.test(o)), `⚠⚠ on a CALLOUT the custom style is NOT offered — it would not draw there (${calloutOptions.length} options)`);

const banner = await d.error();
d.check(!banner || /^Saved as a download/.test(banner), `no error banner other than Save As's own download notice (${banner})`);
process.exit(await d.report("§725 — a custom line style from the palette, on a markup, in the file"));
