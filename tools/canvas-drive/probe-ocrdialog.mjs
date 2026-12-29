/**
 * PROBE — §H4d's **OcrDialog**, driven.
 *
 * ## ⚠⚠ RULE 81: `ocrDialogModel.test.ts` PROVES THE ARITHMETIC, NOT THE SCREEN
 *
 * Fourteen unit tests say what the confirmation sentence and the resolution
 * figure should be. **None of them renders anything**, so all fourteen pass
 * unchanged over a dialog that computes the right answer and never puts it on
 * screen — or one whose class names resolve to nothing and lays out as
 * unstyled inline text. Two instruments, two questions: this one asks whether a
 * person sees the number.
 *
 * ## ⚠⚠⚠ WHAT THIS CANNOT SEE, SAID PLAINLY
 *
 * The browser preview has no Tauri, so `ocrEngine()` refuses and the dialog is
 * blocked for that reason **in every state below**. So:
 *
 * - The **Recognise button being disabled proves nothing about the page range**
 *   here. `ocrBlockedReason` refuses on the engine before it looks at the
 *   pages, so an empty selection and a full one are equally disabled and a
 *   probe that "checked" the range through the button would be measuring the
 *   missing sidecar. The range is checked through the CONFIRMATION SENTENCE,
 *   which changes.
 * - Nothing here recognises a word. §H4's gate — a hit rectangle within 2 pt on
 *   `FHES` page 6 — needs the packaged app and is named as owed rather than
 *   faked, the same way `probe-ocrdoor.mjs` names it.
 *
 * ⚠⚠ **`sample.pdf` IS TEN PAGES AND MIXED, WHICH IS WHY IT CAN PROVE BOTH
 * BRANCHES OF THE RESOLUTION NOTE.** Measured: page 1 is 612 × 792 pt and the
 * pixel cap never bites on it, so the figure there must EQUAL whatever the
 * chooser says; page 8 is 2160 × 3024 pt — a bid-set sheet — where every offered
 * choice clamps to **146**. A probe run only over the whole document would see
 * 146 throughout and could not tell a wired control from a constant.
 *
 * ⚠⚠⚠ **AND THAT IS NOT HYPOTHETICAL — the first version of this file made
 * exactly that mistake and PASSED.** It asserted `/\b150\b/` over the note
 * with the whole document selected; the note read *"…at about 146 DPI — a page
 * raster is capped in pixels, so a big sheet cannot reach 150"*, and the regex
 * matched the number in the EXPLANATION. Green, over a figure that had not
 * moved. Same shape as the substring matcher in `registerHonesty.test.ts`, found
 * the same day: **a control catches a probe that cannot see; nothing catches one
 * that matches too much except pinning the exact sentence.**
 *
 * ## ⚠⚠ THE CONFIRMATION ASSERTIONS INVERTED ON 2026-09-10 WHEN `ocr.estimate` SHIPPED
 *
 * They used to pin `/^10 pages/` — the number SELECTED. Measured on
 * `sample.pdf`: page 10 already carries selectable text, so OCR refuses it and
 * "10 pages will be recognised" was true of nothing. The sentence now leads with
 * **9**, and that difference is what makes these checks an ORACLE rather than a
 * formatting test: 9 is derived from the document's own extractable text, so a
 * dialog printing `pages.length` cannot produce it.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-ocrdialog.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

const tid = (name) => page.locator(`[data-testid="${name}"]`).first();
const textOf = async (name) => ((await tid(name).count()) ? (await tid(name).textContent())?.trim() ?? "" : "");

/* ── the door opens the dialog ────────────────────────────────────────────── */

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.waitForTimeout(400);
await page.locator(".menu-dropdown .menu-item", { hasText: /^Recogni[sz]e Text \(OCR\)…$/ }).first().click();

/**
 * ⚠ Waited for by CONTENT, never by a fixed delay — the door awaits an IPC
 * round trip and then sizes every page, so how long it takes depends on the
 * document. A delay long enough to be safe on a slow machine hides a hang on a
 * fast one.
 */
const modal = page.locator(".modal", { hasText: /Recogni[sz]e Text \(OCR\)/ }).first();
await modal.waitFor({ state: "visible", timeout: 20_000 });
d.check(await modal.isVisible(), "Document ▸ Recognise Text (OCR)… opens a dialog");

/*
 * ⚠⚠ It is a real modal, not inline content. `SpellCheckDialog` once shipped
 * with eight invented class names that typechecked and unit-tested green; a
 * backdrop that does not exist is what that looks like from here.
 */
const backdrop = await page.locator(".modal-backdrop").count();
d.check(backdrop > 0, `it renders on a backdrop (${backdrop})`);
const box = await modal.evaluate((el) => {
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 24);
  return { w: r.width, h: r.height, own: el.contains(hit) };
});
d.check(box.w > 240 && box.h > 160, `it has real size (${Math.round(box.w)}×${Math.round(box.h)})`);
d.check(box.own, "and it is on top — a point inside it lands on the dialog");

/* ── ⚠⚠⚠ THE OWNER'S CALL: THE COUNT COMES FIRST ─────────────────────────── */

const whole = await textOf("ocr-confirm");
d.check(whole.length > 0, `a confirmation is rendered (${JSON.stringify(whole)})`);
/**
 * ⚠⚠⚠ **THE ASSERTION THIS PROBE EXISTS FOR.** What shipped on 2026-09-09 was
 * a menu item that OCR'd the whole document on one click with no scope and no
 * confirmation. The number of pages is what decides whether to press the
 * button, so it opens the sentence.
 */
/**
 * ⚠⚠⚠ **AND THE COUNT IS THE ONE ANYTHING HAPPENS TO — 9, NOT 10.** §H4d's
 * `ocr.estimate` shipped 2026-09-10 and this assertion INVERTED with it: it used
 * to pin `/^10 pages/`, the number SELECTED. Measured on `sample.pdf`, page 10
 * already carries selectable text and OCR refuses it, so "10 pages will be
 * recognised" was true of nothing.
 *
 * ▶ **9 ≠ 10 is what makes this an oracle rather than a formatting check**: the
 * number is derived from the document's own text, so a dialog that printed
 * `pages.length` — which is what it did — cannot produce it.
 */
d.check(/^9 of the 10 pages in this document/.test(whole), `⚠⚠⚠ it leads with the pages that will RUN — "${whole.slice(0, 34)}…"`);
d.check(
  /other 1 already carries selectable text and will be skipped/.test(whole),
  "…and names what happens to the rest, in the plural the count requires",
);
d.check(/this document/.test(whole), "…and says a blank range means the whole document");
d.check(/rewritten/i.test(whole), "…and that the document's bytes are rewritten — this is not a report");

/* ── the page range is live, and the sentence follows it ──────────────────── */

const range = tid("ocr-range");
d.check((await range.count()) > 0, "there is a page-range field");

await range.fill("1");
await page.waitForTimeout(250);
const one = await textOf("ocr-confirm");
/* ⚠ Page 1 is scanned, so nothing is skipped and there is no "x of y" to state. */
d.check(/^1 page will be recognised/.test(one), `a range of "1" reads as one page (${JSON.stringify(one)})`);
d.check(/None of them already carries selectable text/.test(one), "…and says the estimate found nothing to skip");
/* ⚠ The control for a sentence that merely COUNTS: 1 of 10 is not the whole
   document, and a template that always appended the phrase would pass above. */
d.check(!/this document/.test(one), "…and no longer claims the whole document");

await range.fill("1,2");
await page.waitForTimeout(250);
const two = await textOf("ocr-confirm");
d.check(/^2 pages/.test(two), `a two-page range reads as two pages (${JSON.stringify(two)})`);
d.check(!/this document/.test(two), "…and still does not claim the whole document");

/**
 * ⚠⚠⚠ **THE ESTIMATE'S ORACLE: THE SAME TWO PAGES, SPLIT DIFFERENTLY.** Page 10
 * of `sample.pdf` already carries selectable text and page 1 does not, so a
 * range naming BOTH must read 1 of 2 — while `1,2` above reads a flat 2. A
 * dialog counting the selection cannot tell those two apart, and neither can one
 * that hardcodes anything.
 */
await range.fill("1,10");
await page.waitForTimeout(250);
const split = await textOf("ocr-confirm");
d.check(/^1 of the 2 selected pages will be recognised/.test(split), `⚠⚠⚠ the estimate splits a mixed range (${JSON.stringify(split)})`);
d.check(/other 1 already carries selectable text/.test(split), "…and says which way the other one went");

/**
 * ⚠⚠ **NOTHING TO DO IS ITS OWN SENTENCE, and it must not say it writes.** Page
 * 10 alone is a range where every page is refused — a real state on a scanned
 * section named by a range that overshoots — and "0 pages will be recognised"
 * beside an enabled button is how somebody presses it and waits.
 * ⚠ The BLOCK this also sets cannot be seen here: `ocrBlockedReason` refuses on
 * the missing engine first, so in a browser the button is disabled either way.
 * The sentence is the observable half, as with the page range above.
 */
await range.fill("10");
await page.waitForTimeout(250);
const nothing = await textOf("ocr-confirm");
d.check(/^None of the 1 selected page can be recognised/.test(nothing), `a range of only text pages is refused (${JSON.stringify(nothing)})`);
d.check(!/rewritten/.test(nothing), "…and does NOT say the document's bytes will be rewritten, because they will not");

/**
 * ⚠ A range past the end selects NOTHING rather than clamping — `parsePageRange`'s
 * rule. ⚠⚠ And this is checked through the SENTENCE, not the button: see the
 * header. The button is disabled either way in a browser.
 */
await range.fill("20-30");
await page.waitForTimeout(250);
const none = await textOf("ocr-confirm");
d.check(/No pages are selected/.test(none), `a range past the end selects nothing (${JSON.stringify(none)})`);

await range.fill("");
await page.waitForTimeout(250);

/* ── ⚠⚠ THE RESOLUTION DISCLOSURE, WHICH IS WHY THE DPI CONTROL IS HONEST ── */

const dpiSel = tid("ocr-dpi");
d.check((await dpiSel.count()) > 0, "there is a resolution control");
const opts = (await d.readSelectOptions(dpiSel)).map((t) => t.replace(/\s*DPI$/i, ""));
d.check(opts.join(",") === "150,200,300,400", `it offers §H4d's choices (${opts.join(", ")})`);
d.check(/\b300 DPI\b/.test(await dpiSel.innerText()), "and opens on 300 — what §H4c asks for");

/*
 * ⚠⚠ THE CLAMPED BRANCH, over the whole document. Page 8 is 2160 × 3024 pt and
 * the pixel cap pins it at 146 DPI — the note must NAME the sheet, because a
 * number with no page attached cannot be checked against anything.
 */
const wholeDoc300 = await textOf("ocr-dpi-note");
d.check(/\b146 DPI\b/.test(wholeDoc300), `the clamped figure is stated (${JSON.stringify(wholeDoc300)})`);
d.check(/page 8\b/.test(wholeDoc300), "…and it names WHICH sheet gets it — page 8, the bid-set sheet");
d.check(/capped in pixels/.test(wholeDoc300), "…and says why, so 146 does not read as a bug");

/**
 * ⚠⚠⚠ **THE FINDING, ON SCREEN: ON A BID-SET SHEET THE CHOOSER CHANGES
 * NOTHING.** The cap is on pixels, so it fixes a DPI ceiling per page —
 * `72 × 6144 / 3024 = 146.3` — and 150, 200, 300 and 400 are one run. This is
 * the reason the note exists at all; without it the control looks like it works.
 */
await d.pickSelect(dpiSel, "400 DPI");
await page.waitForTimeout(250);
d.check(
  /\b146 DPI\b/.test(await textOf("ocr-dpi-note")),
  "⚠⚠⚠ raising it to 400 still gives 146 on that sheet — and the note says so rather than hiding it",
);

/**
 * ⚠⚠⚠ **AND HERE IS WHERE THE CONTROL IS PROVED WIRED.** A note that printed a
 * constant would satisfy every assertion above. Page 1 is 612 × 792 pt, the cap
 * never bites, and the figure must therefore EQUAL the chooser — pinned as the
 * whole sentence, not a loose number that the explanation could supply.
 */
await range.fill("1");
await page.waitForTimeout(250);
await d.pickSelect(dpiSel, "300 DPI");
await page.waitForTimeout(250);
const p1at300 = await textOf("ocr-dpi-note");
d.check(
  /Every selected page will be recogni[sz]ed at 300 DPI\./.test(p1at300),
  `⚠ an unclamped page reports the chosen figure exactly (${JSON.stringify(p1at300)})`,
);
await d.pickSelect(dpiSel, "150 DPI");
await page.waitForTimeout(250);
const p1at150 = await textOf("ocr-dpi-note");
d.check(
  /Every selected page will be recogni[sz]ed at 150 DPI\./.test(p1at150),
  `⚠⚠⚠ the figure FOLLOWS the chooser (${JSON.stringify(p1at150)})`,
);
d.check(p1at150 !== p1at300, "…and the two readings differ, so the note is not a constant");
await d.pickSelect(dpiSel, "300 DPI");
await range.fill("");
await page.waitForTimeout(250);
d.check((await textOf("ocr-dpi-note")) === wholeDoc300, "…and it goes back — the note is derived, not accumulated");

/* ── language and deskew ──────────────────────────────────────────────────── */

const langSel = tid("ocr-lang");
d.check((await langSel.count()) > 0, "there is a language control");
/* ⚠ DISABLED here rather than empty-and-clickable: the preview's engine reports
   no languages, and a chooser you can open onto nothing is worse than one you
   cannot. */
d.check(await langSel.locator("button.uisel").first().isDisabled(), "…and with no engine it is disabled rather than offering an empty list");

const deskewBox = tid("ocr-deskew");
d.check((await deskewBox.count()) > 0, "there is a deskew-first control");
d.check(await deskewBox.isChecked(), "…and it is ON by default — §H4b: accuracy collapses on skewed input");
await deskewBox.uncheck();
d.check(!(await deskewBox.isChecked()), "…and it can be turned off");

/* ── ⚠⚠⚠ THE ORACLE: an absent engine is REPORTED, and the run is blocked ── */

const blocked = await textOf("ocr-blocked");
d.check(blocked.length > 0, `the missing engine is reported inside the dialog (${JSON.stringify(blocked)})`);
/**
 * ⚠⚠ **THE ENGINE'S OWN SENTENCE.** `mod.rs` distinguishes three unavailable
 * states with three different fixes, and `commands.ts` promises the report never
 * throws precisely so a dialog can render the difference. A generic "OCR is
 * unavailable" would pass a check for "some text is there".
 */
d.check(
  /browser preview|not available|no OCR engine|ocr:sidecar/i.test(blocked),
  `⚠⚠⚠ THE ORACLE — it is the engine's reason, not a composed one (${JSON.stringify(blocked)})`,
);
d.check(!/undefined|\[object Object\]|^Error:/.test(blocked), "…and a sentence, not a leaked exception");

const run = tid("ocr-run");
d.check((await run.count()) > 0, "there is a Recognise button");
d.check(await run.isDisabled(), "…and it is disabled while the engine cannot run");

/* ── it closes, and it changed nothing ────────────────────────────────────── */

/**
 * ⚠⚠ **DIRTY IT FIRST, OR THE RESET CHECK BELOW IS VACUOUS.** The first version
 * of this file closed the dialog with the range already blank and the defaults
 * untouched, so "re-opening resets it" was true of a dialog that reset nothing.
 * ▶ **Found by mutation, not by reading**: deleting the reset effect left that
 * assertion GREEN while two others went red. A state that is already the default
 * cannot prove it was restored.
 */
await range.fill("3-5");
await page.waitForTimeout(250);
d.check(/^3 pages/.test(await textOf("ocr-confirm")), "a range is in place before closing, so the reset has something to undo");

await page.getByRole("button", { name: "Cancel", exact: true }).first().click();
await page.waitForTimeout(400);
d.check(!(await modal.isVisible()), "Cancel closes it");

/**
 * ⚠⚠ **RESET ON RE-OPEN, and it is `SecurityDialog`'s rule.** A range typed
 * against one document and left in state names entirely different sheets in the
 * next — and the confirmation would say "1 page" about a page nobody chose.
 * ⚠ Proved by typing a range, closing, and re-opening: the sentence must be the
 * whole-document one again.
 */
await page.getByRole("button", { name: "Document", exact: true }).click();
await page.waitForTimeout(400);
await page.locator(".menu-dropdown .menu-item", { hasText: /^Recogni[sz]e Text \(OCR\)…$/ }).first().click();
await modal.waitFor({ state: "visible", timeout: 20_000 });
d.check((await textOf("ocr-confirm")) === whole, "re-opening resets the range — the count is the whole document again");
d.check(await tid("ocr-deskew").isChecked(), "…and deskew-first is back on");
d.check(/\b300 DPI\b/.test(await tid("ocr-dpi").innerText()), "…and the resolution is back to 300");

await page.keyboard.press("Escape");
await page.waitForTimeout(300);
d.check(!(await modal.isVisible()), "Escape closes it too");

/**
 * ⚠⚠ **IT CHANGED NOTHING.** Opening, typing in and cancelling a dialog that
 * rewrites a document's bytes must leave the document exactly as it was.
 */
const rows = await d.countRows();
d.check(rows === 0, `the document is untouched — no markup was added (${rows} rows)`);

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§H4d — the OCR dialog: scope first, and a resolution figure that is true"));
