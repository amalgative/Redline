/**
 * PROBE — `spec.md` §45.1: Edit Text on text that lives inside a FORM XObject, both
 * paths, on `fixtures/formtext.pdf`.
 *
 * Rule 81, and §45.1.4's stated gap: `pageText.test.ts` proves both paths inside a
 * form on a document built in memory, but nothing proved that a CLICK reaches text
 * placed through a form's `/Matrix` AND the page's CTM, or that the file the user
 * SAVES carries the edit. `probe-edittext.mjs` drives page content; this drives a form.
 *
 * ## The oracles
 *
 * - ⚠⚠ The fixture's page resources hold NO font at all (see
 *   `tools/make-formxobject-fixture.mjs`): every font is the form's. A build that added
 *   the edit font to the page would write a `Tf` naming nothing, and the saved text
 *   could not be read back by pdf.js in node — which is the check below.
 * - The click must honour BOTH placements, form `/Matrix` (30, 40) and page `cm`
 *   (10, 5); honouring one misses the text by 30-40 pt and opens no dialog.
 * - ⚠⚠ §45.1.3's FIRST rule, which no other probe covers: the run's own family is
 *   offered before any lookalike. The run's font is a SUBSET of Liberation Sans with
 *   no "2", the stand-in computer has the full Liberation Sans, so "ROOM 102" is
 *   refused in the file's own font and accepted in the installed one of the same name.
 *
 *   node tools/canvas-drive/probe-edittextform.mjs   (see README.md for setup)
 */
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { open, PAGE } from "./drive.mjs";

const d = await open({ sample: "form-xobject-text.pdf" });
const { page } = d;
await page.waitForTimeout(1000);

/* A computer whose only installed font is Liberation Sans — the same stand-in as
   probe-edittext, and here it is also the drawing's OWN family. */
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
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const text = ((await (await doc.getPage(1)).getTextContent()).items).map((i) => i.str).join("|");
  await doc.loadingTask.destroy();
  return text;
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

/* ── the control first: the two placements must BOTH be applied ───────────── */

d.check(await menu(/^Edit Text$/), "Edit ▸ PDF Content ▸ Edit Text is on the menu and enabled");
// The form's OWN coordinates, with neither the /Matrix nor the page cm applied —
// where the text would be if a build ignored both placements. ⚠ Measured, not assumed:
// the real boxes are x 140-252 y 641-657 and x 140-201 y 542-556 (`pageTextRuns`), so
// (110, 604) is left of both and between them in y.
await d.clickCanonical(110, 604, { size: PAGE });
await page.waitForTimeout(1200);
d.check((await dialog.count()) === 0, "⚠⚠ THE CONTROL — the form's UNPLACED coordinates hold no text (both placements are real)");

/* ── path 1 on the Helvetica run inside the form ──────────────────────────── */

// ⚠ x 140 = 100 + form 30 + cm 10, y 645 = 600 + 40 + 5: the box the engine reports is
// x 140-252, y 641-657, so this is its centre. Both placements are IN that 140.
await d.clickCanonical(196, 649, { size: PAGE });
await page.waitForTimeout(1500);
d.check((await dialog.count()) === 1, "⚠⚠ a click on text INSIDE the form opens the dialog — /Matrix and the page CTM both applied");
const shown = (await field.inputValue().catch(() => "")) ?? "";
d.check(shown === "SHEET A-01  8.5×11", `it holds the form's text exactly (${JSON.stringify(shown)})`);
await field.fill("SHEET A-99  8.5×11");
await page.getByRole("button", { name: "Replace", exact: true }).click();
await page.waitForTimeout(2500);
d.check((await dialog.count()) === 0, "Replace closes the dialog");
const edited = await savedText();
d.check(/A-99/.test(edited ?? "") && !/A-01/.test(edited ?? ""), `⚠⚠⚠ the SAVED file carries the edit INSIDE the form (${JSON.stringify((edited ?? "").slice(0, 120))})`);
d.check(await menu(/^Undo Edit Text: /), "Undo Edit Text names the form edit");
await page.waitForTimeout(1500);

/* ── path 2 on the subset run: the drawing's OWN family, offered first ────── */

// The subset run: x 140-201, y 542-556 (500 + 40 + 5 = 545 baseline).
await d.clickCanonical(170, 549, { size: PAGE });
await page.waitForTimeout(1500);
d.check((await dialog.count()) === 1, "a click on the subset run inside the form opens the dialog");
const room = (await field.inputValue().catch(() => "")) ?? "";
d.check(room === "ROOM 101", `…holding the subset font's text, read through its ToUnicode (${JSON.stringify(room)})`);
await field.fill("ROOM 102");
await page.getByRole("button", { name: "Replace", exact: true }).click();
await page.waitForTimeout(1500);
const refusal = (await page.locator("[data-edit-text-error]").textContent().catch(() => "")) ?? "";
d.check(/has no “2”/.test(refusal), `⚠⚠ the subset has no "2" and says so by name (${JSON.stringify(refusal)})`);
const inFont = page.getByRole("button", { name: /^Replace in Liberation Sans$/ });
d.check((await inFont.count()) === 1, "⚠⚠⚠ …and the font offered is the drawing's OWN family, §45.1.3's first rule — the installed copy has the glyph the file's subset lacks");
await inFont.click();
await page.waitForTimeout(3000);
d.check((await dialog.count()) === 0, "Replace in Liberation Sans closes the dialog");
d.check(/in Liberation Sans/.test(await notice()), `the notice names the font (${JSON.stringify(await notice())})`);
const room2 = await savedText();
d.check(/ROOM 102/.test(room2 ?? "") && !/ROOM 101/.test(room2 ?? ""), `⚠⚠⚠ the SAVED file carries the new text, drawn in a font added to the FORM's resources (${JSON.stringify((room2 ?? "").slice(0, 120))})`);
d.check(/A-01/.test(room2 ?? ""), "…and the form's other run is untouched by either edit");

d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);
process.exit(await d.report("§45.1 Edit Text inside a form XObject — both paths, clicked and saved"));
