/**
 * PROBE — `spec.md` §45.1: Edit ▸ PDF Content ▸ Edit Text — click the drawing's own
 * text, change it in its own font, refuse a character the font cannot draw, undo.
 *
 * Rule 81. The engine is unit-tested against pdf.js and mutation-proved
 * (`engine/edit/pageText.test.ts`); none of that proves the menu arms the tool, that a
 * click on sample.pdf's "Sheet A-01" opens a dialog holding that text, or that the
 * file a user then SAVES carries the edit.
 *
 * ## The oracles
 *
 * - The dialog's field reads the page's text exactly — "Sheet A-01  8.5×11", two spaces
 *   and the × included — which a dialog that invented its content could not match.
 * - ⚠ The CONTROL: a click on empty paper opens NO dialog and says so.
 * - ⚠⚠ The saved bytes are read in NODE by pdf.js: the new text is in the file, the old
 *   text is not; after Undo, the reverse.
 * - §45.1.3 path 2: a stand-in computer with only Liberation Sans. "→" is refused in
 *   the page's Helvetica, the dialog offers Liberation Sans, and the SAVED file carries
 *   the arrow — with a LiberationSans font program inside it.
 *
 *   node tools/canvas-drive/probe-edittext.mjs   (see README.md for setup)
 */
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(1000);

/* A computer whose only installed font is Liberation Sans (the real TTF pdfjs-dist ships). */
await page.evaluate(async () => {
  const regular = new Uint8Array(await (await fetch("/node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf")).arrayBuffer());
  const { useFontStore } = await import("/src/state/fontStore.ts");
  useFontStore.getState().setSource({
    kind: "desktop",
    list: async () => [{ family: "Liberation Sans", weight: 400, italic: false, postScriptName: "LiberationSans", handle: regular }],
    file: async (f) => ({ bytes: f.handle, index: 0 }),
  });
  await useFontStore.getState().load();
});

/* ── capture what Save As writes ──────────────────────────────────────────── */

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
async function savedText() {
  const n = await page.evaluate(() => window.__saved.length);
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole("menuitem", { name: /^Save As/ }).first().click();
  await page.waitForTimeout(4000);
  const bytes = await page.evaluate(async (i) => {
    const blob = window.__blobs.get(window.__saved[i]);
    return blob ? Array.from(new Uint8Array(await blob.arrayBuffer())) : null;
  }, n);
  if (!bytes) return null;
  lastSaved = new Uint8Array(bytes);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const text = ((await (await doc.getPage(1)).getTextContent()).items).map((i) => i.str).join("|");
  await doc.loadingTask.destroy();
  return text;
}
let lastSaved = null;
/** Font programs embedded in the last saved file, by FontName. */
async function embeddedFonts() {
  const lib = await PDFDocument.load(lastSaved);
  return lib.context
    .enumerateIndirectObjects()
    .map(([, o]) => o)
    .filter((o) => o instanceof PDFDict && ["FontFile2", "FontFile3"].some((k) => o.has(PDFName.of(k))))
    .map((o) => String(o.get(PDFName.of("FontName"))));
}

async function menu(label) {
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.waitForTimeout(300);
  await page
    .locator(".menu-parent")
    .filter({ has: page.locator(".menu-label", { hasText: /^PDF Content$/ }) })
    .first()
    .hover();
  await page.waitForTimeout(350);
  const item = page.locator(".menu-submenu .menu-item").filter({ has: page.locator(".menu-label", { hasText: label }) }).first();
  const ok = (await item.count()) > 0 && !(await item.evaluate((el) => el.classList.contains("disabled") || el.hasAttribute("disabled")));
  if (ok) await item.click();
  else await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  return ok;
}
const notice = () => page.evaluate(async () => (await import("/src/state/store.ts")).useAppStore.getState().notice ?? "");
const dialog = page.locator("[data-edit-text-dialog]");
const field = page.getByLabel("New text");

/* ── arm, and the control: empty paper ────────────────────────────────────── */

d.check(await menu(/^Edit Text$/), "⚠ Edit ▸ PDF Content ▸ Edit Text is on the menu and enabled");
await d.clickCanonical(560, 740, { size: PAGE });
await page.waitForTimeout(1200);
d.check((await dialog.count()) === 0, "⚠ CONTROL — a click on empty paper opens no dialog");
d.check(/no page text there/i.test(await notice()), `…and says so (${JSON.stringify(await notice())})`);

/* ── click the sheet number ───────────────────────────────────────────────── */

await d.clickCanonical(190, 326, { size: PAGE });
await page.waitForTimeout(1500);
d.check((await dialog.count()) === 1, "a click on \"Sheet A-01\" opens the Edit Text dialog");
const shown = (await field.inputValue().catch(() => "")) ?? "";
d.check(shown === "Sheet A-01  8.5×11", `⚠⚠ it holds the page's text EXACTLY, spaces and × included (${JSON.stringify(shown)})`);

/* ── a character the font cannot draw is refused, naming it ───────────────── */

await field.fill("Sheet A-02 → 8.5×11");
await page.getByRole("button", { name: "Replace", exact: true }).click();
await page.waitForTimeout(1500);
const refusal = (await page.locator("[data-edit-text-error]").textContent().catch(() => "")) ?? "";
d.check(/has no “→”/.test(refusal), `⚠⚠ an arrow the font has no code for is REFUSED by name (${JSON.stringify(refusal)})`);
d.check((await dialog.count()) === 1, "…and the dialog stays open to try again");

/* ── §45.1.3 path 2: the same text, in another font ───────────────────────── */

const other = page.locator("[data-edit-text-other-font]");
d.check((await other.count()) === 1, "⚠⚠ the refusal OFFERS another font");
const inFont = page.getByRole("button", { name: /^Replace in Liberation Sans$/ });
d.check((await inFont.count()) === 1, "…with Liberation Sans, the installed lookalike for Helvetica, as the choice");
await inFont.click();
await page.waitForTimeout(3000);
d.check((await dialog.count()) === 0, "Replace in Liberation Sans closes the dialog");
d.check(/→ 8\.5×11” in Liberation Sans/.test(await notice()), `the notice names the font (${JSON.stringify(await notice())})`);
const arrow = await savedText();
d.check(/A-02/.test(arrow ?? "") && /→/.test(arrow ?? "") && !/Sheet A-01/.test(arrow ?? ""), `⚠⚠⚠ the SAVED file carries the arrow (${JSON.stringify((arrow ?? "").slice(0, 120))})`);
const fontsIn = await embeddedFonts();
d.check(fontsIn.some((n) => /LiberationSans/.test(n)), `…drawn in an EMBEDDED Liberation Sans (${JSON.stringify(fontsIn)})`);
d.check(await menu(/^Undo Edit Text: .* in Liberation Sans$/), "Undo names the font edit");
await page.waitForTimeout(1500);
const back = await savedText();
d.check(/Sheet A-01/.test(back ?? "") && !/→/.test(back ?? ""), `…and puts the original back (${JSON.stringify((back ?? "").slice(0, 120))})`);

/* ── path 1 again: a replacement that fits the page's own font ────────────── */

await d.clickCanonical(190, 326, { size: PAGE });
await page.waitForTimeout(1500);
d.check((await dialog.count()) === 1, "the text opens again after the undo");

/* ── a replacement that fits ──────────────────────────────────────────────── */

await field.fill("Sheet A-02  8.5×11");
await page.getByRole("button", { name: "Replace", exact: true }).click();
await page.waitForTimeout(2500);
d.check((await dialog.count()) === 0, "Replace closes the dialog");
d.check(/Edited “Sheet A-01  8.5×11” → “Sheet A-02  8.5×11”/.test(await notice()), `the notice says what changed (${JSON.stringify(await notice())})`);
const after = await savedText();
d.check(after !== null, "Save As wrote a file");
d.check(/Sheet A-02/.test(after ?? "") && !/Sheet A-01/.test(after ?? ""), `⚠⚠⚠ the SAVED file carries the edit, not the old text (${JSON.stringify((after ?? "").slice(0, 120))})`);

/* ── undo ─────────────────────────────────────────────────────────────────── */

d.check(await menu(/^Undo Edit Text: /), "Edit ▸ PDF Content ▸ Undo Edit Text names the edit and is enabled");
await page.waitForTimeout(1500);
const undone = await savedText();
d.check(/Sheet A-01/.test(undone ?? "") && !/Sheet A-02/.test(undone ?? ""), `⚠⚠ after Undo the saved file has the original text again (${JSON.stringify((undone ?? "").slice(0, 120))})`);

d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);
process.exit(await d.report("§45.1 Edit Text — click, edit, refuse, save, undo"));
