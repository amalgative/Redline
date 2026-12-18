/**
 * PROBE — `spec.md` §62: the computer's fonts in the picker, the Bold/Italic toggles
 * following the family, and a Text markup exported with its font EMBEDDED.
 *
 * Rule 81. The sfnt reader, the embedding rule, the catalog and the export are
 * unit-tested and mutation-proved (`engine/fonts/*.test.ts`); none of that can tell
 * you the picker opens, lists more than the old six, filters, gates the toggles, or
 * that a font picked in the UI is the font in the file a Save As writes.
 *
 * ## The source, and why it is stood in
 *
 * ⚠ The browser build lists fonts through Local Font Access, which headless
 * Chromium cannot grant, and the desktop list is Rust. So the store's source seam
 * (`useFontStore.setSource`, as `updaterStore.setHost` is for the updater) serves a
 * KNOWN set of ten families: "Liberation Sans" (regular + bold, the real TTFs
 * pdfjs-dist ships), "Probe Single" (one face), "Probe Restricted" (the regular
 * face with fsType set to Restricted License), and seven fillers. What this proves is every
 * surface after the list; the list itself is `fonts.rs`'s enumeration test.
 *
 * ## The oracles
 *
 * - The picker's rows are counted and filtered — size first, then the named row.
 * - A toggle's `disabled` is read, with the enabled family as the control.
 * - ⚠⚠ The saved file is read in NODE, not in the page, by pdf-lib (is a font FILE
 *   inside, and whose) — and a Save As taken BEFORE the font was picked is the
 *   control, so "a font file is inside" cannot pass on a file that always has one.
 *
 *   node tools/canvas-drive/probe-fonts.mjs   (see README.md for setup)
 */
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(1000);

/* ── stand in a known set of installed fonts ─────────────────────────────── */

const seeded = await page.evaluate(async () => {
  const bytes = async (name) =>
    new Uint8Array(await (await fetch(`/node_modules/pdfjs-dist/standard_fonts/${name}`)).arrayBuffer());
  const regular = await bytes("LiberationSans-Regular.ttf");
  const bold = await bytes("LiberationSans-Bold.ttf");
  // A copy whose OS/2 fsType says Restricted License (bit 1) — a licence, not a fault.
  const restricted = regular.slice();
  const n = (restricted[4] << 8) | restricted[5];
  for (let i = 0; i < n; i++) {
    const r = 12 + 16 * i;
    if (String.fromCharCode(...restricted.subarray(r, r + 4)) !== "OS/2") continue;
    const off = (restricted[r + 8] << 24) | (restricted[r + 9] << 16) | (restricted[r + 10] << 8) | restricted[r + 11];
    restricted[off + 8] = 0;
    restricted[off + 9] = 2;
  }
  const face = (family, weight, italic, data) => ({ family, weight, italic, postScriptName: `${family}-${weight}`, handle: data });
  const faces = [
    face("Liberation Sans", 400, false, regular),
    face("Liberation Sans", 700, false, bold),
    face("Probe Single", 400, false, regular),
    face("Probe Restricted", 400, false, restricted),
    ...["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"].map((n) => face(`${n} Filler`, 400, false, regular)),
  ];
  const { useFontStore } = await import("/src/state/fontStore.ts");
  useFontStore.getState().setSource({
    kind: "desktop",
    list: async () => faces,
    file: async (f) => ({ bytes: f.handle, index: 0 }),
  });
  await useFontStore.getState().load();
  return { regular: regular.length, families: useFontStore.getState().families.length };
});
d.check(seeded.regular > 100000 && seeded.families === 10, `the stand-in fonts loaded — real TTF bytes, 10 families (${JSON.stringify(seeded)})`);

/* ── Save As, captured: the bytes the browser would download ─────────────── */

/* ⚠ The BLOB is kept, not the href: the save revokes its object URL straight after
   the click, so fetching the href later fails ("Failed to fetch" — the first run). */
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
async function saveAs() {
  const before = await page.evaluate(() => window.__saved.length);
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole("menuitem", { name: /^Save As/ }).first().click();
  await page.waitForTimeout(4500);
  const bytes = await page.evaluate(async (n) => {
    const blob = window.__blobs.get(window.__saved[n]);
    if (!blob) return null;
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, before);
  return bytes ? new Uint8Array(bytes) : null;
}
/** Embedded font FILES in a saved PDF, by the BaseFont of the font that owns each. */
async function embeddedFonts(bytes) {
  const lib = await PDFDocument.load(bytes);
  const names = [];
  for (const [, o] of lib.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFDict) || !(o.has(PDFName.of("FontFile2")) || o.has(PDFName.of("FontFile3")))) continue;
    names.push(String(o.get(PDFName.of("FontName")) ?? "?"));
  }
  return names;
}

/* ── a Helvetica text box, and the control save ──────────────────────────── */

async function textBox(x, y, content) {
  d.check(await d.arm("Text", { group: /^Markup|^Annotate|^Text/ }), `the Text tool armed for "${content}"`);
  await d.clickCanonical(x, y, { size: PAGE });
  await page.waitForTimeout(500);
  const editor = page.locator("textarea.text-editor-overlay");
  d.check((await editor.count()) > 0, "the text editor opened");
  await editor.fill(content);
  // ⚠ Escape DISCARDS the text — the commit is Ctrl/Cmd+Enter (probe-spellcheck).
  await page.keyboard.press("Control+Enter");
  await page.waitForTimeout(900);
}

await textBox(120, 650, "Plain Helvetica");
const controlBytes = await saveAs();
d.check(!!controlBytes && controlBytes.length > 1000, `the control Save As produced a PDF (${controlBytes?.length ?? 0} bytes)`);
const controlFonts = controlBytes ? await embeddedFonts(controlBytes) : ["<no file>"];
d.check(controlFonts.length === 0, `⚠ CONTROL — a Helvetica-only document embeds NO font file (${JSON.stringify(controlFonts)})`);

/* ── the picker: more than six, filtered as typed ────────────────────────── */

d.check(await d.arm("Text", { group: /^Markup|^Annotate|^Text/ }), "the Text tool armed, so Properties shows its font");
await page.waitForTimeout(500);
const trigger = page.locator("[data-font-picker]").first();
d.check(await trigger.isVisible().catch(() => false), "⚠ the font picker is ON SCREEN in Properties");
await trigger.click();
await page.waitForTimeout(500);
const rows = page.locator("[data-font-picker-pop] [role=option]");
const rowCount = await rows.count();
d.check(rowCount === 10, `⚠⚠ it lists the computer's families — 10, not the old six (${rowCount})`);
const search = page.locator("[data-font-picker-pop] input[type=search]");
d.check(await search.evaluate((el) => el === document.activeElement), "the search field has focus when it opens");
await page.keyboard.type("single");
await page.waitForTimeout(300);
const filtered = await rows.allInnerTexts();
d.check(filtered.length === 1 && filtered[0] === "Probe Single", `typing "single" leaves exactly that family (${JSON.stringify(filtered)})`);
const hit = await rows.first().evaluate((el) => {
  const r = el.getBoundingClientRect();
  const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return t === el || el.contains(t);
});
d.check(hit, "the row is on top, so a click reaches it");
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
d.check((await trigger.innerText()).includes("Probe Single"), `Enter chose it — the picker reads "${(await trigger.innerText()).trim()}"`);

/* ── the toggles follow the family ────────────────────────────────────────── */

const bold = page.getByRole("button", { name: "Bold", exact: true }).first();
const italic = page.getByRole("button", { name: "Italic", exact: true }).first();
d.check(await bold.isDisabled(), "⚠⚠ Bold is DISABLED for a family with one face — the canvas would fake a bold the file cannot carry");
d.check(await italic.isDisabled(), "…and so is Italic");

await trigger.click();
await page.waitForTimeout(400);
await page.keyboard.type("liberation");
await page.waitForTimeout(300);
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
d.check((await trigger.innerText()).includes("Liberation Sans"), "Liberation Sans chosen");
d.check(!(await bold.isDisabled()), "⚠ CONTROL — Bold is ENABLED for a family that has a bold face");
d.check(await italic.isDisabled(), "…while Italic stays disabled: that family has no italic");

/* ── a text box in the picked font, and the file carries the font ────────── */

await textBox(120, 560, "Area Ω → probe");
const savedBytes = await saveAs();
d.check(!!savedBytes && savedBytes.length > 1000, `the Save As produced a PDF (${savedBytes?.length ?? 0} bytes)`);
const saved = savedBytes ? await embeddedFonts(savedBytes) : [];
d.check(
  saved.length >= 1 && saved.every((n) => /LiberationSans/.test(n)),
  `⚠⚠⚠ the saved PDF EMBEDS the picked font — every font file in it is LiberationSans (${JSON.stringify(saved)})`,
);

/* ── a font whose licence forbids embedding: the save SAYS so ─────────────── */

/* ⚠ A positive check, not "no note when nothing fell back": that absence passes
   just as well when fallbacks are never reported at all (probeAssertionShape). */
d.check(await d.arm("Text", { group: /^Markup|^Annotate|^Text/ }), "the Text tool armed again");
await trigger.click();
await page.waitForTimeout(400);
await page.keyboard.type("restricted");
await page.waitForTimeout(300);
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
d.check((await trigger.innerText()).includes("Probe Restricted"), "Probe Restricted chosen");
await textBox(120, 470, "Licensed text");
const restrictedBytes = await saveAs();
d.check(!!restrictedBytes && restrictedBytes.length > 1000, "the Save As with a restricted font still COMPLETED — a font never fails a save");
const afterRestricted = restrictedBytes ? await embeddedFonts(restrictedBytes) : [];
d.check(
  afterRestricted.length === saved.length,
  `⚠⚠ the restricted face was NOT embedded — the file carries only the fonts it did before (${JSON.stringify(afterRestricted)})`,
);
const notice = await page.evaluate(async () => (await import("/src/state/store.ts")).useAppStore.getState().notice ?? "");
d.check(
  /Probe Restricted \(its license does not allow embedding\)/.test(notice),
  `⚠⚠⚠ the save SAYS so, naming the font and why (${JSON.stringify(notice)})`,
);

d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);
process.exit(await d.report("§62 the computer's fonts — picked, gated, and embedded on save"));
