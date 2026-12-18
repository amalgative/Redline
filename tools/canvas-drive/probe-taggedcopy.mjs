/**
 * PROBE — `spec.md` §34.6: Document ▸ Save a Tagged Copy… — the form, what it refuses to
 * choose for you, the report, and a saved file that carries the tags.
 *
 * Rule 81. The engine is unit-tested (`engine/a11y/tagDocument.test.ts`) and its output is
 * judged by veraPDF (`tagDocument.veraPdf.test.ts`); none of that proves the menu reaches
 * the dialog, that the language is NOT pre-chosen, that a description typed against sheet 1
 * lands on sheet 1 of the file a user saves, or that an already-tagged document is refused
 * where a user reads it.
 *
 * ## The oracles
 *
 * - The dialog's own state (`data-tagcopy-state`) and its sentences, read off the DOM.
 * - ⚠⚠ The CONTROL on the language: Tag is DISABLED until one is chosen, and the field
 *   starts empty — this computer's language is a button, not a default.
 * - ⚠⚠ The saved bytes are read in NODE with pdf-lib: the structure tree walked from the
 *   catalog, the typed description on the sheet it was typed against, the drawn markup as
 *   an `/Annot` element pointing at a real annotation, `/Lang` as a string.
 * - ⚠⚠⚠ THE HONEST HALF, twice: before anything is written the dialog says the text on a
 *   sheet is NOT read; and for this document (Helvetica, not embedded) the report says the
 *   copy is NOT marked as PDF/UA and the saved file carries no `pdfuaid`.
 * - ⚠ The open document is NOT changed: Save As afterwards writes an untagged file.
 * - ⚠ The refusal, on screen: the tagged copy, opened, cannot be tagged again.
 *
 * ⚠ veraPDF is deliberately NOT run here. Its verdict on this writer's output is the unit
 * suite's, where a host without it SKIPS and is counted; requiring it here would take the
 * whole dialog dark on the Linux host, which has none (2026-10-02).
 *
 *   node tools/canvas-drive/probe-taggedcopy.mjs   (see README.md for setup)
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFString, decodePDFRawStream } from "pdf-lib";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { open, PAGE } from "./drive.mjs";

/* ⚠ The sheet labels are READ from the fixture, not assumed. The first run of this probe
   expected "1", "2", … and failed four checks — sample.pdf carries its own /PageLabels
   ("A-1" …), which the dialog had rightly used. */
const LABELS = await (async () => {
  const src = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(new URL("../../fixtures/sample.pdf", import.meta.url))), verbosity: 0 }).promise;
  const l = await src.getPageLabels();
  await src.loadingTask.destroy();
  return l;
})();

const d = await open();
const { page } = d;
await page.waitForTimeout(1000);

/* ── a markup, so the copy has something besides sheets to tag ────────────── */

d.check(await d.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ }), "the Rectangle tool armed");
await d.dragCanonical(120, 480, 260, 580, { size: PAGE });
await page.waitForTimeout(700);
d.check((await d.countRows()) === 1, `one markup in the document (${await d.countRows()})`);

/* ── capture what a save writes ───────────────────────────────────────────── */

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
      window.__saved.push({ href: this.href, name: this.download });
      return;
    }
    return real.apply(this, arguments);
  };
});
const savedCount = () => page.evaluate(() => window.__saved.length);
const savedAt = async (i) => {
  const s = await page.evaluate(async (k) => {
    const e = window.__saved[k];
    const blob = e && window.__blobs.get(e.href);
    return blob ? { name: e.name, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) } : null;
  }, i);
  return s ? { name: s.name, bytes: new Uint8Array(s.bytes) } : null;
};

async function documentMenu(label) {
  await page.getByRole("button", { name: "Document", exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.locator(".menu-dropdown .menu-item").filter({ has: page.locator(".menu-label", { hasText: label }) }).first();
  const ok = (await item.count()) > 0 && !(await item.evaluate((el) => el.classList.contains("disabled") || el.hasAttribute("disabled")));
  if (ok) await item.click();
  else await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  return ok;
}
const dialog = page.locator("[data-tagcopy-dialog]");
const state = () => page.evaluate(() => document.querySelector("[data-tagcopy-state]")?.getAttribute("data-tagcopy-state") ?? "<none>");
async function waitState(want, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if ((await state()) === want) return true;
    await page.waitForTimeout(250);
  }
  return false;
}
const textOf = (sel) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, " ").trim() ?? "", sel);

/* ── the route, and the form ──────────────────────────────────────────────── */

d.check(await documentMenu(/^Save a Tagged Copy…$/), "⚠ Document ▸ Save a Tagged Copy… is on the menu and enabled");
d.check((await dialog.count()) === 1, "…and it opens the dialog");
d.check(await waitState("form"), `the document is read and the form is shown (state: ${await state()})`);

const langInput = page.getByLabel("Document language");
const titleInput = page.getByLabel("Title", { exact: true });
const go = page.locator("[data-tagcopy-go]");
const sheetRows = page.locator("[data-tagcopy-sheets] .frow");

d.check((await sheetRows.count()) === 10, `one description row per sheet of the document (${await sheetRows.count()} of 10)`);
const firstSheet = (await sheetRows.first().locator("span").first().innerText()).trim();
d.check(Array.isArray(LABELS) && LABELS.length === 10, `the control: the fixture's own labels were read (${JSON.stringify(LABELS)})`);
d.check(firstSheet === LABELS?.[0], `…labelled with the document's OWN sheet labels (${JSON.stringify(firstSheet)} = ${JSON.stringify(LABELS?.[0])})`);
const placeholder = await sheetRows.first().locator("input").getAttribute("placeholder");
d.check(placeholder === `Drawing sheet ${LABELS?.[0]}`, `…each showing what it will say if left empty (${JSON.stringify(placeholder)})`);

/* ⚠⚠ The control: nothing is chosen for the user. */
d.check((await langInput.inputValue()) === "", `⚠⚠ the language starts EMPTY (${JSON.stringify(await langInput.inputValue())})`);
d.check(await go.isDisabled(), "⚠⚠ …and Tag is DISABLED until one is chosen");
const appLang = await page.evaluate(() => navigator.language);
const useLang = page.locator("[data-tagcopy-uselang]");
d.check((await useLang.innerText()).trim() === `Use ${appLang}`, `this computer's language is OFFERED as a button (${JSON.stringify((await useLang.innerText()).trim())})`);
await useLang.click();
await page.waitForTimeout(200);
d.check((await langInput.inputValue()) === appLang, `…and pressing it fills the field (${JSON.stringify(await langInput.inputValue())})`);
d.check(await go.isEnabled(), "…which enables Tag");

/* The title: sample.pdf has none of its own, so it is the file name — and SAYS so. */
d.check((await titleInput.inputValue()) === "sample", `the title is offered as the file name (${JSON.stringify(await titleInput.inputValue())})`);
d.check(/FILE NAME/.test(await textOf("[data-tagcopy-titlenote]")), "⚠ …and the dialog SAYS it is the file name, not the document's own title");
await titleInput.fill("");
d.check(await go.isDisabled(), "⚠ an empty title disables Tag — one is never made up");
await titleInput.fill("Sample drawing set");
d.check(!/FILE NAME/.test(await textOf("[data-tagcopy-titlenote]")), "…and once typed, the note stops calling it the file name");

/* ⚠⚠⚠ The honest half, BEFORE anything is written. */
const limits = await textOf("[data-tagcopy-limits]");
d.check(/content-stream order/.test(limits) && /not a claim of visual reading order/.test(limits), `⚠⚠⚠ the dialog says content-stream order is not visual reading order (${JSON.stringify(limits.slice(0, 110))})`);
d.check(/Headings, tables and lists are not generated/.test(limits), "…and that headings, tables and lists are NOT generated");
d.check(/Nothing here looks at the drawing/.test(await textOf("[data-tagcopy-yours]")), "…and that a description is the user's — nothing looks at the drawing");

/* A description against sheet 1 only. */
const typed = "Site plan (north up) — the building and both entrances";
d.check(/^10 of 10 sheets will say only/.test(await textOf("[data-tagcopy-undescribed]")), `before any is typed, all ten are counted as undescribed (${JSON.stringify(await textOf("[data-tagcopy-undescribed]"))})`);
await sheetRows.first().locator("input").fill(typed);
d.check(/^9 of 10 sheets will say only/.test(await textOf("[data-tagcopy-undescribed]")), "⚠ …and the count follows what is typed (9 of 10)");
await langInput.fill("en-GB");

/* ── tag, and the report ──────────────────────────────────────────────────── */

await go.click();
d.check(await waitState("done", 30000), `the copy is made (state: ${await state()})`);
const report = await textOf("[data-tagcopy-report]");
d.check(/10 sheets tagged with \d+ text objects exposed as paragraphs in content-stream order/.test(report), `the report says what was tagged (${JSON.stringify(report.slice(0, 90))})`);
d.check(/9 sheets say only “Drawing sheet” and its number/.test(report), "…how many sheets have no description of their own");
d.check(/1 markup is in the reading structure/.test(report), "…and that the markup is in the reading structure");
d.check(/not a claim of visual reading order/.test(report), "⚠⚠ …and repeats that content-stream order is not visual reading order");
d.check(/NOT marked as PDF\/UA-1, because:/.test(report) && /[Ff]ont/.test(report), `⚠⚠⚠ this document's font is not embedded, so the copy is NOT marked as PDF/UA — and the report says why (${JSON.stringify((/NOT marked[^.]*\./.exec(report) ?? [""])[0].slice(0, 140))})`);
d.check((await savedCount()) === 0, "nothing is written until Save… is pressed");

await page.getByRole("button", { name: "Save…", exact: true }).click();
await page.waitForTimeout(1500);
const copy = await savedAt(0);
d.check(!!copy && copy.bytes.length > 1000, `Save… wrote a file (${copy?.name} — ${copy?.bytes.length ?? 0} bytes)`);
if (!copy) process.exit(await d.report("§34.6 Save a Tagged Copy — nothing was saved"));
d.check(copy.name === "sample (tagged).pdf", `…named as a copy, so it cannot overwrite the original (${JSON.stringify(copy.name)})`);
d.check((await dialog.count()) === 0, "…and the dialog closed");

/* ── the oracle: the SAVED file ───────────────────────────────────────────── */

const doc = await PDFDocument.load(copy.bytes, { updateMetadata: false });
const said = (v) => {
  const s = v ? doc.context.lookup(v) : undefined;
  return s instanceof PDFString || s instanceof PDFHexString ? s.decodeText() : null;
};
const mark = doc.catalog.lookupMaybe(PDFName.of("MarkInfo"), PDFDict);
d.check(mark?.get(PDFName.of("Marked"))?.toString() === "true", "the saved file is marked as tagged");
const root = doc.catalog.lookupMaybe(PDFName.of("StructTreeRoot"), PDFDict);
d.check(!!root, "…and has a structure tree");
if (!root) process.exit(await d.report("§34.6 Save a Tagged Copy — the saved file has no structure tree"));
const lang = doc.catalog.get(PDFName.of("Lang"));
d.check(lang instanceof PDFString && lang.decodeText() === "en-GB", `⚠⚠ /Lang is a STRING and is what was TYPED, not the button's offer (${lang instanceof PDFString ? lang.decodeText() : lang?.constructor?.name})`);
d.check(doc.getTitle() === "Sample drawing set", `the title is what was typed (${JSON.stringify(doc.getTitle())})`);

const documentEl = doc.context.lookup(root.get(PDFName.of("K")), PDFDict);
const sects = doc.context.lookup(documentEl.get(PDFName.of("K")), PDFArray).asArray().map((r) => doc.context.lookup(r, PDFDict));
d.check(sects.length === 10, `one section per sheet (${sects.length})`);
const kidsOf = (sect) => doc.context.lookup(sect.get(PDFName.of("K")), PDFArray).asArray().map((r) => doc.context.lookup(r, PDFDict));
const figureOf = (i) => kidsOf(sects[i]).find((k) => k.get(PDFName.of("S"))?.toString() === "/Figure");
d.check(
  JSON.stringify(sects.map((sct) => said(sct.get(PDFName.of("T"))))) === JSON.stringify(LABELS),
  `…each titled by its sheet's label (${JSON.stringify(sects.map((sct) => said(sct.get(PDFName.of("T")))))})`,
);
d.check(said(figureOf(0)?.get(PDFName.of("Alt"))) === typed, `⚠⚠⚠ sheet 1's figure carries the description TYPED against sheet 1 (${JSON.stringify(said(figureOf(0)?.get(PDFName.of("Alt"))))})`);
d.check(said(figureOf(1)?.get(PDFName.of("Alt"))) === `Drawing sheet ${LABELS?.[1]}`, `⚠ …and sheet 2, left empty, says only what is true of it (${JSON.stringify(said(figureOf(1)?.get(PDFName.of("Alt"))))})`);
d.check(figureOf(0)?.get(PDFName.of("Pg")) === doc.getPages()[0].ref, "…and the figure names its own page");

/* The markup: an /Annot element whose object reference is a real annotation on page 1. */
const annotEls = kidsOf(sects[0]).filter((k) => k.get(PDFName.of("S"))?.toString() === "/Annot");
d.check(annotEls.length === 1, `⚠⚠ the drawn markup is ONE /Annot element in sheet 1's section (${annotEls.length})`);
const k = annotEls[0] ? doc.context.lookup(annotEls[0].get(PDFName.of("K"))) : null;
const objr = k instanceof PDFArray ? doc.context.lookup(k.get(0), PDFDict) : k;
const target = objr instanceof PDFDict ? doc.context.lookupMaybe(objr.get(PDFName.of("Obj")), PDFDict) : undefined;
d.check(target?.get(PDFName.of("Subtype"))?.toString() === "/Square", `…pointing at the rectangle's own annotation (${target?.get(PDFName.of("Subtype"))})`);
const key = target?.get(PDFName.of("StructParent"));
d.check(key instanceof PDFNumber, "…which points back through its /StructParent");

const meta = doc.context.lookup(doc.catalog.get(PDFName.of("Metadata")));
const xmp = meta instanceof PDFRawStream ? new TextDecoder("utf-8").decode(decodePDFRawStream(meta).decode()) : "";
d.check(/Sample drawing set/.test(xmp), "the title is in the XMP packet");
d.check(!/pdfuaid/.test(xmp), "⚠⚠⚠ and NO pdfuaid claim is in the file — what the report said is what was written");

/* ── the open document was not changed ────────────────────────────────────── */

await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: /^Save As/ }).first().click();
await page.waitForTimeout(4000);
const own = await savedAt(1);
d.check(!!own, "Save As wrote the open document");
if (own) {
  const mine = await PDFDocument.load(own.bytes, { updateMetadata: false });
  d.check(own.bytes.length > 1000 && mine.getPageCount() === 10, "…a real ten-page file — the control that the reader can see it");
  d.check(!mine.catalog.has(PDFName.of("StructTreeRoot")), "⚠⚠ …and it is NOT tagged: the open document was never altered");
}

/* ── the refusal, where a user reads it ───────────────────────────────────── */

const opened = await page.evaluate(async (bytes) => {
  const { bus } = await import("/src/ipc/bus.ts");
  return new Promise((resolve) => bus.emit("document:openBytes", { name: "sample (tagged).pdf", bytes: new Uint8Array(bytes).buffer, onOpened: (id) => resolve(!!id) }));
}, Array.from(copy.bytes));
d.check(opened === true, "the tagged copy opens as a document");
await page.waitForTimeout(1200);
d.check(await documentMenu(/^Save a Tagged Copy…$/), "the menu item again, on the tagged copy");
d.check(await waitState("refused"), `⚠⚠ an already-tagged document is REFUSED, before any form is shown (state: ${await state()})`);
d.check(/already has accessibility tags/.test(await textOf("[data-tagcopy-refusal]")), `…in words (${JSON.stringify((await textOf("[data-tagcopy-refusal]")).slice(0, 100))})`);
d.check((await sheetRows.count()) === 0, "…with no rows offered to fill in first");
await page.getByRole("button", { name: "Close", exact: true }).click();
await page.waitForTimeout(300);
d.check((await savedCount()) === 2, `…and nothing more was written (${await savedCount()} saves in all)`);

d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);
process.exit(await d.report("§34.6 Save a Tagged Copy — the form, the report and the saved file"));
