/**
 * PROBE — `spec.md` §34: Document ▸ Accessibility… — supply a language, a title and a
 * field label, and have the SAVED file carry them.
 *
 * Rule 81. The engine is unit-tested against §34.3's own UA report
 * (`engine/a11y/authorMetadata.test.ts`), and none of that proves the menu reaches the
 * dialog, that the dialog lists the document's real form fields, or that what a user
 * types survives into the file they save.
 *
 * ## The oracles
 *
 * - ⚠⚠ The saved bytes are read in NODE: `/Lang` is there **as a string**, the title is
 *   in the XMP packet, `/DisplayDocTitle` is true, and the field carries the typed `/TU`.
 * - ⚠ The dialog lists the fixture's own field names, which a dialog that invented its
 *   contents could not match.
 * - ⚠⚠⚠ THE HONEST HALF, on screen: the dialog says it does NOT add tags and does NOT
 *   mark the file as PDF/UA. §34.4's NO-GO is only useful where a user reads it.
 * - ⚠⚠ THE CONTROL that it does not lie in the file either: `pdfuaid` must be ABSENT
 *   from the saved bytes. A conformance claim is not a setting.
 *
 *   node tools/canvas-drive/probe-accessibility.mjs   (see README.md for setup)
 */
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from "pdf-lib";
import { open } from "./drive.mjs";

const d = await open({ sample: "form-fields.pdf" });
const { page } = d;
await page.waitForTimeout(1000);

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
async function savedBytes() {
  const n = await page.evaluate(() => window.__saved.length);
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole("menuitem", { name: /^Save As/ }).first().click();
  await page.waitForTimeout(4000);
  const bytes = await page.evaluate(async (i) => {
    const blob = window.__blobs.get(window.__saved[i]);
    return blob ? Array.from(new Uint8Array(await blob.arrayBuffer())) : null;
  }, n);
  return bytes ? new Uint8Array(bytes) : null;
}

async function documentMenu(label) {
  await page.getByRole("button", { name: "Document", exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.locator(".menu-dropdown .menu-item").filter({ has: page.locator(".menu-label", { hasText: label }) }).first();
  const ok = (await item.count()) > 0 && !(await item.evaluate((el) => el.classList.contains("disabled") || el.hasAttribute("disabled")));
  if (ok) await item.click();
  else await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  return ok;
}

const dialog = page.locator("[data-a11y-dialog]");
const notice = () => page.evaluate(async () => (await import("/src/state/store.ts")).useAppStore.getState().notice ?? "");

/* ── the route, and the dialog's own contents ─────────────────────────────── */

d.check(await documentMenu(/^Accessibility…$/), "⚠ Document ▸ Accessibility… is on the menu and enabled");
d.check((await dialog.count()) === 1, "…and it opens the Accessibility dialog");

const fieldRows = page.locator("[data-a11y-fields] .frow");
const rows = await fieldRows.count();
d.check(rows > 0, `⚠ the dialog lists the document's OWN form fields (${rows})`);
const firstLabel = await fieldRows.first().locator("span").first().innerText();
/* ⚠ "applicant" is `form-fields.pdf`'s own first field name — MEASURED, not guessed: an
   earlier draft asserted /Text/ and failed, reading "applicant page 1". A dialog that
   invented its contents could not produce the fixture's own names, and the page number
   beside it is read from the widget's page rather than assumed. */
d.check(
  /^applicant\b/.test(firstLabel.trim()) && /page 1/.test(firstLabel),
  `…by the file's OWN field name and page (${JSON.stringify(firstLabel.trim())})`,
);

/* ⚠⚠⚠ The honest half: what it does NOT do, where a user reads it. */
const limits = await page.locator("[data-a11y-limits]").innerText();
d.check(/not/i.test(limits) && /tags/i.test(limits), `⚠⚠ the dialog says it does NOT add structure tags (${JSON.stringify(limits.slice(0, 90))})`);
d.check(/PDF\/UA/.test(limits), "…and that it does not mark the file as PDF/UA — a claim, not a setting");
d.check(/Preflight/.test(limits), "…and points at the report that does check conformance");

/* ── type the three facts, and apply ─────────────────────────────────────── */

await page.getByLabel("Document language").fill("en-GB");
await page.getByLabel("Title", { exact: true }).fill("Sheet A-101 — Site Plan");
await fieldRows.first().locator("input").fill("Your full name");
await page.getByRole("button", { name: "Apply", exact: true }).click();
await page.waitForTimeout(2500);
d.check((await dialog.count()) === 0, "Apply closes the dialog");
const said = await notice();
d.check(/document language/i.test(said) && /title/i.test(said), `the notice names what was written (${JSON.stringify(said)})`);
d.check(/field label/i.test(said), "…including the field label");

/* ── the oracle: the SAVED file carries all of it ────────────────────────── */

const bytes = await savedBytes();
d.check(!!bytes, "Save As wrote a file");
if (!bytes) process.exit(await d.report("§34 Accessibility — nothing was saved"));

const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
const lang = doc.catalog.get(PDFName.of("Lang"));
d.check(lang instanceof PDFString, `⚠⚠ /Lang is a STRING in the saved file, not a name (${lang?.constructor?.name})`);
d.check(lang instanceof PDFString && lang.decodeText() === "en-GB", `…and it is what was typed (${lang instanceof PDFString ? lang.decodeText() : "?"})`);

const prefs = doc.catalog.lookupMaybe(PDFName.of("ViewerPreferences"), PDFDict);
d.check(prefs?.get(PDFName.of("DisplayDocTitle"))?.toString() === "true", "⚠ /DisplayDocTitle is true — without it a reader announces the FILENAME");

const meta = doc.context.lookup(doc.catalog.get(PDFName.of("Metadata")));
const xmp = meta instanceof PDFRawStream ? new TextDecoder("utf-8").decode(decodePDFRawStream(meta).decode()) : "";
d.check(/Sheet A-101/.test(xmp), `⚠⚠ the title is in the XMP packet (${JSON.stringify(xmp.slice(0, 80))})`);
/* ⚠⚠ THE CONTROL, and it is the one this feature is most able to get wrong: it must not
   declare the file PDF/UA. Other software may skip its own checks on that claim. */
d.check(!/pdfuaid/.test(xmp), "⚠⚠⚠ …and NO pdfuaid claim was written — a conformance claim is not a setting");

/* ⚠ `/Annots` is an ARRAY; an earlier draft asked `lookupMaybe(…, PDFDict)` for it and
   threw "Expected instance of PDFDict, but got instance of PDFArray" — after 16 checks,
   which read as a broken probe rather than as the one line that was wrong. */
let tu = null;
for (const p of doc.getPages()) {
  const arr = doc.context.lookup(p.node.get(PDFName.of("Annots")));
  if (!arr || typeof arr.size !== "function") continue;
  for (let i = 0; i < arr.size(); i++) {
    const a = doc.context.lookupMaybe(arr.get(i), PDFDict);
    const v = a?.get(PDFName.of("TU"));
    if (v instanceof PDFString) tu = v.decodeText();
  }
}
d.check(tu === "Your full name", `⚠⚠⚠ the field carries the typed /TU in the saved file (${JSON.stringify(tu)})`);

d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);
process.exit(await d.report("§34 Accessibility — the facts a user supplies, written and saved"));
