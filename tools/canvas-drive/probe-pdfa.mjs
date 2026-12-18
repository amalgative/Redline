/**
 * PROBE — `spec.md` §58.1: File ▸ Save a Copy as PDF/A…, the font question, and a
 * written file that veraPDF passes.
 *
 * Rule 81. The converter is unit-tested and its output is validated by veraPDF in
 * `pdfa.veraPdf.test.ts`; none of that proves the menu item is there, that a font
 * not installed produces the QUESTION on screen, that "don't substitute" stops the
 * copy, or that the bytes a user saves are the ones that pass.
 *
 * ## The oracles
 *
 * - The dialog's own state (`data-pdfa-state`) and its sentences, read off the DOM.
 * - ⚠ The CONTROL comes first: answering "Don't substitute" must REFUSE, naming the
 *   font — or a yes that converts proves nothing about whether the question binds.
 * - ⚠⚠ The saved bytes are validated in NODE by veraPDF (PDF/A-3b). Where veraPDF is
 *   not installed that check FAILS with the reason; it never passes unvalidated.
 *
 * ## The fonts, stood in
 *
 * sample.pdf draws with Helvetica and Helvetica-Bold, not embedded. The store's
 * source seam serves a computer that has ONLY Liberation Sans (the real TTFs
 * pdfjs-dist ships), so both Helvetica faces become the question — on every host,
 * whatever it has installed.
 *
 * @requires-bin verapdf
 * @requires verapdf · veraPDF, the PDF/A validator (brew install verapdf; Java) — this probe validates the file it saves
 *
 *   node tools/canvas-drive/probe-pdfa.mjs   (see README.md for setup)
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(1000);

/* ── a computer with only Liberation Sans ─────────────────────────────────── */

const seeded = await page.evaluate(async () => {
  const bytes = async (name) =>
    new Uint8Array(await (await fetch(`/node_modules/pdfjs-dist/standard_fonts/${name}`)).arrayBuffer());
  const regular = await bytes("LiberationSans-Regular.ttf");
  const bold = await bytes("LiberationSans-Bold.ttf");
  const faces = [
    { family: "Liberation Sans", weight: 400, italic: false, postScriptName: "LiberationSans", handle: regular },
    { family: "Liberation Sans", weight: 700, italic: false, postScriptName: "LiberationSans-Bold", handle: bold },
  ];
  const { useFontStore } = await import("/src/state/fontStore.ts");
  useFontStore.getState().setSource({ kind: "desktop", list: async () => faces, file: async (f) => ({ bytes: f.handle, index: 0 }) });
  await useFontStore.getState().load();
  return useFontStore.getState().families.map((f) => f.name);
});
d.check(JSON.stringify(seeded) === '["Liberation Sans"]', `the stand-in computer has only Liberation Sans (${JSON.stringify(seeded)})`);

/* ── a markup, so the copy must carry the editable payload ────────────────── */

d.check(await d.arm("Text", { group: /^Markup|^Annotate|^Text/ }), "the Text tool armed");
await d.clickCanonical(120, 650, { size: PAGE });
await page.waitForTimeout(500);
const editor = page.locator("textarea.text-editor-overlay");
d.check((await editor.count()) > 0, "the text editor opened");
await editor.fill("Archive me");
await page.keyboard.press("Control+Enter");
await page.waitForTimeout(900);
d.check((await d.countRows()) === 1, `one markup in the document (${await d.countRows()})`);

/* ── capture what Save writes ─────────────────────────────────────────────── */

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

async function openDialog() {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.getByRole("menuitem", { name: /^Save a Copy as PDF\/A/ }).first();
  const there = await item.isVisible().catch(() => false);
  if (there) await item.click();
  else await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  return there;
}
const state = () => page.evaluate(() => document.querySelector("[data-pdfa-state]")?.getAttribute("data-pdfa-state") ?? "<none>");
async function waitState(want, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if ((await state()) === want) return true;
    await page.waitForTimeout(250);
  }
  return false;
}
const dialogText = () => page.evaluate(() => document.querySelector("[data-pdfa-dialog]")?.textContent?.replace(/\s+/g, " ") ?? "");

/* ── the question, and the CONTROL: "don't substitute" stops the copy ─────── */

d.check(await openDialog(), "⚠ File ▸ Save a Copy as PDF/A… is on the menu");
d.check(await waitState("question"), `a font not installed produces the QUESTION (state: ${await state()})`);
const asked = await page.evaluate(() => [...document.querySelectorAll("[data-pdfa-font]")].map((e) => e.getAttribute("data-pdfa-font")));
d.check(
  asked.length === 2 && asked.includes("Helvetica") && asked.includes("Helvetica-Bold"),
  `⚠⚠ it asks about both Helvetica faces, ONCE each (${JSON.stringify(asked)})`,
);
const offered = await page.locator('select[aria-label="Instead of Helvetica"] option').allInnerTexts();
d.check(offered[0] === "Use Liberation Sans" && offered.some((o) => /Don't substitute/.test(o)), `the offer names the installed lookalike, and a no (${JSON.stringify(offered)})`);

await page.locator('select[aria-label="Instead of Helvetica"]').selectOption({ label: "Don't substitute — stop" });
await page.getByRole("button", { name: "Convert", exact: true }).click();
d.check(await waitState("refused"), `⚠ CONTROL — declining REFUSES the copy (state: ${await state()})`);
const refusedText = await dialogText();
d.check(/Helvetica \(pages? [^)]*\) is not installed, and you chose not to use a similar font/.test(refusedText), `…naming the font and why (${refusedText.slice(0, 220)})`);
d.check((await page.evaluate(() => window.__saved.length)) === 0, "…and nothing was saved");
await page.getByRole("button", { name: "Cancel", exact: true }).click();
await page.waitForTimeout(400);

/* ── yes: converted, reported, saved ──────────────────────────────────────── */

d.check(await openDialog(), "the menu item again");
d.check(await waitState("question"), "the question again — nothing was remembered from the refusal");
await page.getByRole("button", { name: "Convert", exact: true }).click();
d.check(await waitState("done"), `with both lookalikes accepted, the copy is made (state: ${await state()})`);
const report = await dialogText();
d.check(/Helvetica was not installed — embedded Liberation Sans in its place, as you chose/.test(report), "⚠⚠ the report NAMES the substitution and whose choice it was");
d.check(/markups are kept inside the file/.test(report), "…and that the markups stay editable");
d.check(!/conform/i.test(report), "…and does not claim conformance itself");
await page.getByRole("button", { name: "Save…", exact: true }).click();
await page.waitForTimeout(1500);
const saved = await page.evaluate(async () => {
  const s = window.__saved[0];
  const blob = s && window.__blobs.get(s.href);
  return blob ? { name: s.name, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) } : null;
});
d.check(!!saved && saved.bytes.length > 1000, `Save… wrote a file (${saved?.name} — ${saved?.bytes.length ?? 0} bytes)`);
d.check(/\(PDF-A\)\.pdf$/.test(saved?.name ?? ""), `…named as a PDF/A copy (${saved?.name})`);

/* ── the second instrument: veraPDF on the bytes the user saved ───────────── */

const verapdf = [process.env.VERAPDF, "verapdf", "/opt/homebrew/bin/verapdf", "/usr/local/bin/verapdf", "/usr/bin/verapdf"].find(
  (b) => b && spawnSync(b, ["--version"], { encoding: "utf8" }).status === 0,
);
if (!verapdf) {
  d.check(false, "⛔ veraPDF is not installed on this host (brew install verapdf) — the saved file was NOT validated");
} else if (saved) {
  const dir = mkdtempSync(join(tmpdir(), "probe-pdfa-"));
  const file = join(dir, "copy.pdf");
  writeFileSync(file, Buffer.from(saved.bytes));
  const r = spawnSync(verapdf, ["--flavour", "3b", "--format", "xml", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  rmSync(dir, { recursive: true, force: true });
  const verdict = /isCompliant="(true|false)"/.exec(r.stdout)?.[1];
  const failed = [...r.stdout.matchAll(/clause="([^"]+)" testNumber="(\d+)" status="failed"/g)].map((m) => `${m[1]}-${m[2]}`);
  d.check(verdict !== undefined, `veraPDF produced a verdict (exit ${r.status})`);
  d.check(verdict === "true" && failed.length === 0, `⚠⚠⚠ veraPDF: the file the user saved IS PDF/A-3b compliant (failed: ${JSON.stringify(failed)})`);
}

d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);
process.exit(await d.report("§58.1 Save a Copy as PDF/A — asked, refused, converted, validated"));
