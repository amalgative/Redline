/**
 * PROBE — §H4d **Document ▸ Recognise Text (OCR)**, driven.
 *
 * ## ⚠⚠ RULE 81, AND THE DOOR IS THE WHOLE POINT OF THIS COMMIT
 *
 * `ocr_page` (Rust, 22 tests) and `appendTextLayer` (TypeScript, 10 tests with
 * pdf.js as the oracle) were both built and gated with **nothing between them**.
 * `engine/ocr/pipeline.ts` is the seam and has 15 tests of its own — and every
 * one of those injects its side effects, so **none of them renders anything or
 * touches Tauri.** What only this can answer is whether a person can reach it.
 *
 * ## ⚠⚠⚠ THE IPC IS ABSENT IN A BROWSER, AND THAT IS WHAT THIS PROBE MEASURES
 *
 * The dev server has no Tauri, so `ocrEngine()` refuses with *"OCR is not
 * available in the browser preview."* ▶ **That refusal IS the assertion.** It
 * proves the menu item is reachable, that it runs the real callback, that the
 * callback reaches the IPC layer, and that an unavailable engine produces a
 * SENTENCE rather than a crash or a silent no-op.
 *
 * ## ⚠⚠ INVERTED ON 2026-09-10, AND THE INVERSION IS THE RECORD
 *
 * Until §H4d's dialog existed, that refusal arrived in the **menubar banner**,
 * because the door ran the whole document immediately and `setError` was the
 * only place a reason could go. It now arrives INSIDE `OcrDialog`, and this
 * probe went red on a change that was an improvement — which is what a probe
 * pinned to a mechanism does when the mechanism moves.
 *
 * ⚠ It was rewritten rather than deleted, the way `idActions.test.ts` was
 * (rule 17): the question *"does the door reach the IPC and report what it
 * finds"* is still worth asking, and the answer is still no crash and a
 * sentence — in a different place. ⚠⚠ **The banner check is not merely moved,
 * it is INVERTED**: a reason appearing in the banner now means the door skipped
 * its dialog, so its ABSENCE is asserted.
 *
 * ⚠ The dialog's own contents are `probe-ocrdialog.mjs`'s. This one stops at
 * the door, deliberately — two probes failing for one cause name the cause
 * twice; two probes failing separately say which half broke.
 *
 * ⚠ A probe asserting successful recognition would need a Tauri runtime, and
 * this repo has already paid for pretending otherwise: `HANDOFF.md` records a
 * manual signing run recorded as owed for the wrong reason for two days. **What
 * cannot be driven here is named as owed rather than faked** — §H4's own gate
 * (a hit rectangle within 2 pt on `FHES` page 6) needs the built app.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-ocrdoor.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

/* ── the door ─────────────────────────────────────────────────────────────── */

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.waitForTimeout(400);

const menu = await page.evaluate(() =>
  [...document.querySelectorAll(".menu-dropdown .menu-item")].map((e) => e.textContent?.trim() ?? ""),
);
const ocrAt = menu.findIndex((t) => /Recogni[sz]e Text \(OCR\)/.test(t));
const skewAt = menu.findIndex((t) => /Check Scan Skew/.test(t));
d.check(ocrAt >= 0, `Document offers Recognise Text (OCR)… (${menu.length} items)`);
/**
 * ⚠ Beside Check Scan Skew, and the placement is a claim: §H4b says Tesseract's
 * accuracy collapses on skewed input, so skew is what you check BEFORE
 * recognising. The order on the menu is the order of the work.
 */
d.check(
  ocrAt >= 0 && skewAt >= 0 && ocrAt - skewAt === 1,
  `…immediately after Check Scan Skew (${menu[skewAt]} → ${menu[ocrAt]})`,
);
/**
 * ⚠⚠ The ellipsis is not decoration. Check Scan Skew reports and changes
 * nothing; this APPENDS A TEXT LAYER. An item that changes the document and
 * looks like the report above it is the misread that matters here.
 */
d.check(/…$/.test(menu[ocrAt] ?? ""), `it carries an ellipsis — it changes the document (${JSON.stringify(menu[ocrAt])})`);

const item = page.locator(".menu-dropdown .menu-item", { hasText: /^Recogni[sz]e Text \(OCR\)…$/ }).first();
d.check((await item.count()) > 0, "the row is addressable by its exact label");

/* ⚠ Reachability, not just presence: a control can resolve every class, have a
   real size and still sit under something — which no unit test can see. */
const onTop = await item.evaluate((el) => {
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { w: r.width, h: r.height, own: el.contains(hit) };
});
d.check(onTop.w > 40 && onTop.h > 8, `it has real size (${Math.round(onTop.w)}×${Math.round(onTop.h)})`);
d.check(onTop.own, "and a click at its centre lands on it, not on something above it");

/* ── ⚠⚠⚠ THE ORACLE: it runs, and an unavailable engine SAYS SO ──────────── */

await item.click();

/**
 * ⚠ Waited for by CONTENT. `probe-scanskew.mjs`'s rule: a fixed delay long
 * enough to be safe on a slow machine is one that hides a hang on a fast one.
 * ⚠⚠ And the thing waited for is the DIALOG, which the door opens only after an
 * IPC round trip and a pass over every page's size — so how long it takes is a
 * property of the document, not a number that can be guessed.
 */
const modal = page.locator(".modal", { hasText: /Recogni[sz]e Text \(OCR\)/ }).first();
let opened = false;
try {
  await modal.waitFor({ state: "visible", timeout: 20_000 });
  opened = true;
} catch {
  opened = false;
}
d.check(opened, "the door OPENS §H4d's dialog rather than starting an 86-sheet run on one click");

/**
 * ⚠⚠⚠ **THE ORACLE.** In a browser there is no Tauri, so the engine lookup
 * refuses — and the refusal must be a SENTENCE, rendered where the person is
 * looking. A door that opened, ran and reported nothing looks identical to a
 * wired one: the menu closes and nothing appears. This is the check that tells
 * them apart.
 */
const blocked = opened ? ((await page.locator('[data-testid="ocr-blocked"]').first().textContent()) ?? "").trim() : "";
d.check(
  /browser preview|not available|no OCR engine|ocr:sidecar/i.test(blocked),
  `⚠⚠⚠ THE ORACLE — an unavailable engine is REPORTED, with a reason (${JSON.stringify(blocked)})`,
);
/* ⚠ And it is not a stack trace. `undefined`, `[object Object]` and `Error:`
   are what an unhandled rejection looks like once it reaches a banner. */
d.check(
  !/undefined|\[object Object\]|^Error:/.test(blocked),
  "…and the reason is a sentence, not a leaked exception",
);

/**
 * ⚠⚠ **INVERTED, AND NOT MERELY MOVED.** This probe used to read the reason out
 * of the menubar banner. A reason arriving there NOW would mean the door took an
 * early exit and never opened its dialog — the same symptom, the opposite
 * verdict — so its absence is what is asserted.
 * ⚠ `Checking the OCR engine…` is the in-progress notice and is cleared before
 * the dialog opens; a banner still showing it means the door hung.
 */
const banner = await page.evaluate(() => {
  const err = document.querySelector(".menubar-error")?.textContent?.trim();
  const note = document.querySelector(".menubar-notice")?.textContent?.trim();
  return err || note || "";
});
d.check(banner === "", `⚠⚠ nothing was reported in the BANNER — the dialog owns the answer now (${JSON.stringify(banner)})`);

/* ⚠ Closed again, so the checks below measure the document rather than a modal
   sitting over it. */
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

/**
 * ⚠⚠ **IT CHANGED NOTHING.** A refused run must leave the document exactly as
 * it was — `pipeline.ts` writes once, at the end, and only when a word was
 * actually placed.
 */
const rows = await d.countRows();
d.check(rows === 0, `the document is untouched — no markup was added (${rows} rows)`);

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§H4d — Recognise Text (OCR) is reachable, and says why it cannot run"));
