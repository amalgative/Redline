/**
 * PROBE — Document ▸ Watermark, driven end to end.
 *
 * ## ⚠⚠ THE ORACLE IS THE MARK IN THE SAVED BYTES, NOT THE DIALOG CLOSING
 *
 * A watermark dialog that applied nothing closes exactly the same way, and a
 * `Save As` that dropped the config on the floor produces a file of entirely
 * plausible size. So this drives the real menu, types into the real dialog,
 * saves through the real path, **intercepts the produced bytes, and re-opens
 * them with pdf.js in THIS process** to ask whether the mark is live page text.
 *
 * ⚠ pdf.js runs here in Node, not in the page — a DIFFERENT instrument from the
 * one the app renders with. A probe that asked the app whether the app had
 * drawn something would be one instrument pointed at itself.
 *
 * ⚠⚠ **Compression is why a byte search would not do.** The mark lands in the
 * page content stream, which pdf-lib Flate-compresses, so `bytes.includes("DRAFT")`
 * is false on a perfectly correct file. That check would fail for a reason
 * unrelated to the feature and read as a defect.
 *
 * ## The mutant this exists to die against
 *
 * Make `drawWatermark` in `engine/export/exportPdf.ts` a no-op and this probe
 * must FAIL at the "live page text" check. The engine suites cover the same
 * mutation (`watermark.test.ts`, `watermarkExport.test.ts`); this covers the
 * half they cannot — that the DIALOG reaches the config the export reads, which
 * is the wiring no unit test touches.
 *
 * ⚠ Every click below goes through a Playwright LOCATOR, never a raw
 * `element.click()` inside `page.evaluate`. A synthetic click succeeds against a
 * button React has rendered but not yet wired, and reports "chosen" for a
 * control the user could not have operated — the ghost-click family swept out of
 * 22 sites on 2026-09-03.
 *
 * ## ⚠⚠ WHAT THIS PROBE HAS NOT BEEN SHOWN TO CATCH — no silent caps
 *
 * **The `behind` run-order check has never been watched dying against a mutated
 * build.** `src/` was held by another session's live run when it was written, so
 * it has only ever been seen passing. Its non-vacuity rests on two other things,
 * and a reader should know that is what it rests on:
 *
 * · the OVER-page control in this same run, which asserts the OPPOSITE order on
 *   bytes already saved here — the same extraction logic producing both answers
 *   on real data (over `mk:4 pg:0`, behind `mk:0 pg:1`);
 * · `engine/watermark/watermarkExport.test.ts`, where turning the prepend into
 *   an append leaves **13 of 14** engine tests green and kills only the
 *   run-order check.
 *
 * ▶ Judged sufficient and the judgement is recorded rather than assumed. If you
 * are here because the behind check failed, suspect the probe first: it failed
 * first contact three times for three different accessible-name reasons (a
 * parent's chevron, a hover-toggle, a leaf's keyboard shortcut).
 *
 *   node tools/canvas-drive/probe-watermark.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const d = await open({ sample: "sample.pdf" });
const page = d.page;

/**
 * Capture what the app hands the browser to download.
 *
 * ⚠ Only the browser's SINK is stubbed — never the app's own logic. In a browser
 * build `writeFileBytes` creates an object URL and clicks an `<a download>`;
 * this keeps the blob so the bytes can be read back.
 */
await page.evaluate(() => {
  window.__saved = null;
  const real = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    window.__saved = blob;
    return real(blob);
  };
});

/**
 * Open a top-level menu and click down through its items, by role.
 *
 * ⚠⚠ **A PARENT ROW'S ACCESSIBLE NAME CARRIES ITS CHEVRON.** `MenuRow` renders
 * a submenu parent as `<button>…<span class="menu-label">Watermark</span><span
 * class="menu-arrow">▸</span></button>`, so its accessible name is
 * `"Watermark ▸"` and an anchored `/^Watermark$/` matches NOTHING.
 *
 * ▶ Measured on this probe's first run: it threw after **0 checks**, waiting 30s
 * for `/^Watermark$/`, having clicked "Document" perfectly well. ⚠ That failure
 * is indistinguishable in the output from "the menu entry was never added" —
 * the shape that tempts a fix to the PRODUCT. It was the selector.
 *
 * So the pattern tolerates a trailing arrow, and stays anchored otherwise: a
 * bare substring match would let "Watermark" find a "Watermarks…" that no user
 * asked for.
 */
async function menu(top, ...items) {
  await page.getByRole("button", { name: top, exact: true }).click();
  for (let i = 0; i < items.length; i++) {
    /**
     * ⚠⚠ **A LEAF'S ACCESSIBLE NAME CARRIES ITS SHORTCUT TOO.** `MenuRow` renders
     * `<span class="menu-shortcut">{item.shortcut}</span>` inside the button, so
     * `Save As…` is accessibly named `"Save As… Ctrl+Shift+S"`. `Add…` and
     * `Edit…` have no shortcut, which is precisely why they matched and this did
     * not — the anchored pattern worked right up to the first row that has one.
     *
     * ▶ Run 3 got four checks in and then timed out on `Save As…`. Three runs,
     * three different accessible-name surprises, none of them a product fault:
     * a chevron, a hover-toggle, and now a shortcut.
     */
    const row = page
      .getByRole("menuitem", { name: new RegExp(`^${items[i]}\\s*(▸)?(\\s+\\S+)?$`) })
      .first();
    /**
     * ⚠⚠ **A PARENT IS HOVERED, NEVER CLICKED — clicking one CLOSES it.**
     * `menu-subwrap` opens the submenu on `onMouseEnter` and the parent button's
     * own `onClick` is `setOpenSub((s) => !s)`. Playwright hovers before it
     * clicks, so a click on a parent opens the submenu and then immediately
     * toggles it shut — and the child times out having genuinely never been
     * visible.
     *
     * ▶ Measured: run 2 of this probe threw after 0 checks waiting 30s for
     * `Add…`, one step further than run 1. Hovering is also what a user does.
     */
    if (i < items.length - 1) await row.hover();
    else await row.click();
  }
}

/* ── 1 · the door exists and opens ────────────────────────────────────────── */

await menu("Document", "Watermark", "Add…");
const dialog = page.getByRole("button", { name: /^Apply$/ });
await dialog.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(await dialog.count() > 0, "Document ▸ Watermark ▸ Add… opens a dialog with Apply");

const textBox = page.getByLabel("Watermark text");
await textBox.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(await textBox.count() > 0, "…and the dialog offers a text field");

/* ── 2 · configure it the way the row describes ───────────────────────────── */

await textBox.fill("DRAFT");
const angle = page.getByLabel("Watermark angle");
await angle.fill("45");
d.check((await angle.inputValue()) === "45", "the angle control holds the value it was given");

await page.getByRole("button", { name: /^Apply$/ }).click();
await page.waitForTimeout(300);

/*
 * ⚠ Reading the dialog back would prove the WIDGET moved, not that the product
 * changed — the lesson `probe-settags` records. The oracle is the saved file,
 * below. This only confirms the dialog dismissed so the save is not blocked.
 */
d.check((await page.getByRole("button", { name: /^Apply$/ }).count()) === 0, "the dialog closes on Apply");

/* ── 3 · save, and read the ARTEFACT back ─────────────────────────────────── */

await menu("File", "Save As…");
await page.waitForTimeout(1200);

const bytes = await page.evaluate(async () => {
  if (!window.__saved) return null;
  const buf = await window.__saved.arrayBuffer();
  return Array.from(new Uint8Array(buf));
});
d.check(Array.isArray(bytes) && bytes.length > 0, "Save As produced a file");

let live = [];
if (Array.isArray(bytes) && bytes.length) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  const p1 = await doc.getPage(1);
  const tc = await p1.getTextContent();
  live = tc.items
    .filter((i) => typeof i.str === "string" && Array.isArray(i.transform))
    .map((i) => ({ str: i.str, t: i.transform }));
  await doc.loadingTask.destroy();
}

const run = live.find((r) => r.str.includes("DRAFT"));

/**
 * ⚠⚠ **THE CHECK THE WHOLE PROBE EXISTS FOR.** Everything above would pass
 * against a build whose export ignores the watermark entirely.
 */
d.check(!!run, "⚠⚠ the mark is LIVE PAGE TEXT in the saved file — the artefact, not the dialog");

/**
 * ⚠ And that it is ROTATED. The angle could be dropped between the dialog and
 * the content stream with the text still present, which the check above cannot
 * see. An unrotated run has `b === 0`.
 */
d.check(
  !!run && Math.abs(run.t[1]) > 1,
  `⚠ the mark is rotated as configured (b = ${run ? run.t[1].toFixed(2) : "no run"})`,
);

/**
 * ⚠⚠ **THE CONTROL FOR THE RUN-ORDER CHECK BELOW, AND IT COSTS NOTHING.**
 *
 * The `behind` assertion further down is the only thing that can tell a
 * background from a foreground — a mark rendered OVER the page is present, live,
 * centred and rotated, and passes every other check in this file. Measured by
 * mutation in `watermarkExport.test.ts`: turning the prepend into an append
 * leaves 13 of 14 engine tests green and kills only the order check.
 *
 * ▶ So an order check that has only ever been seen PASSING is the one assertion
 * here that cannot be trusted. This asserts the OPPOSITE order on the save that
 * has already happened — the over-page one — using bytes the probe already
 * holds. **It proves the ordering logic can produce both answers on real data**,
 * without a source mutation and without a second run.
 */
const overStrs = live.map((r) => r.str);
const overMk = overStrs.findIndex((t) => t.includes("DRAFT"));
const overPg = overStrs.findIndex((t) => t.trim() && !t.includes("DRAFT"));
d.check(
  overMk >= 0 && overPg >= 0 && overMk > overPg,
  `⚠⚠ THE CONTROL: without \`behind\`, the mark is drawn AFTER the page content — over, not under (${JSON.stringify({ mk: overMk, pg: overPg, strs: overStrs.slice(0, 6) })})`,
);

/* ── behind: the mark UNDER the page's own content ────────────────────────── */

/**
 * ⚠⚠ **RUN ORDER, NOT PRESENCE.** A "background" that renders OVER the page is
 * present, live, centred and rotated — it passes every check above. In a content
 * stream drawing order IS z-order, so the only thing separating under from over
 * is which is drawn first. `sample.pdf` has its own text, which is the control
 * surface: on a blank sheet the mark is both first and last and this asserts
 * nothing.
 *
 * ⚠ Measured in `watermarkExport.test.ts` by mutation: turning the prepend into
 * an APPEND leaves 13 of 14 engine tests green and kills only this one.
 */
await menu("Document", "Watermark", "Edit…");
await page.getByLabel("Behind the page").check();
await page.getByRole("button", { name: /^Apply$/ }).click();
await page.waitForTimeout(300);
await page.evaluate(() => { window.__saved = null; });
await menu("File", "Save As…");
await page.waitForTimeout(1200);

const behindBytes = await page.evaluate(async () => {
  if (!window.__saved) return null;
  return Array.from(new Uint8Array(await window.__saved.arrayBuffer()));
});

let order = null;
if (Array.isArray(behindBytes) && behindBytes.length) {
  const bd = await pdfjs.getDocument({ data: new Uint8Array(behindBytes) }).promise;
  const btc = await (await bd.getPage(1)).getTextContent();
  const strs = btc.items.filter((i) => typeof i.str === "string").map((i) => i.str);
  const mk = strs.findIndex((t) => t.includes("DRAFT"));
  const pg = strs.findIndex((t) => t.trim() && !t.includes("DRAFT"));
  order = { mk, pg, strs: strs.slice(0, 6) };
  await bd.loadingTask.destroy();
}
d.check(!!order && order.mk >= 0, "the behind mark reaches the saved file");
d.check(
  !!order && order.mk >= 0 && order.pg >= 0 && order.mk < order.pg,
  `⚠⚠ the behind mark is drawn BEFORE the page's own content — under, not over (${JSON.stringify(order)})`,
);

/**
 * ⚠ THE CONTROL. Without it, every check above passes against a build that
 * stamps DRAFT unconditionally — a defect wearing the shape of the feature.
 * Remove the watermark and save again; the mark must be gone.
 */
await menu("Document", "Watermark", "Edit…");
await page.getByRole("button", { name: /^Remove$/ }).click();
await page.waitForTimeout(300);
await page.evaluate(() => { window.__saved = null; });
await menu("File", "Save As…");
await page.waitForTimeout(1200);

const after = await page.evaluate(async () => {
  if (!window.__saved) return null;
  const buf = await window.__saved.arrayBuffer();
  return Array.from(new Uint8Array(buf));
});

let stillThere = true;
if (Array.isArray(after) && after.length) {
  const doc2 = await pdfjs.getDocument({ data: new Uint8Array(after) }).promise;
  const tc2 = await (await doc2.getPage(1)).getTextContent();
  stillThere = tc2.items.some((i) => typeof i.str === "string" && i.str.includes("DRAFT"));
  await doc2.loadingTask.destroy();
}
d.check(!stillThere, "⚠ THE CONTROL: after Remove, the saved file has no mark");

process.exit(await d.report("Document ▸ Watermark"));
