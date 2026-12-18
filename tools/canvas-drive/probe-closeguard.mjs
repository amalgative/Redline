/**
 * PROBE — closing a document with UNSAVED MARKUPS asks first, and Cancel means it.
 *
 * ⚠⚠ **This probe was written to catch the defect it now guards.** Measured
 * 2026-08-28, before the fix: a Dynamic Fill made a real Area, and the tab's ✕
 * destroyed it with **no prompt, no dirty marker and no warning** — tabs went
 * 1 → 0 in silence. That is Draft's `closeGuard`/`quitGuard` defect, which it
 * found by USE on 2026-08-19 (*"The tab's ✕ destroyed the drawing and asked
 * nothing"*) and fixed; Redline had neither guard. Full account in
 * `docs/CLOSE_GUARD_DATA_LOSS.md`.
 *
 * ⚠⚠ **THE ESCAPE HATCH IS HALF THE TEST.** Draft's own note: *"Every case here
 * is about the two halves being kept together: the REFUSAL, and the way OUT of
 * it. A veto whose escape hatch does not work is the trap it was written to
 * prevent."* A guard that asks and then closes anyway, or that asks and can
 * never be dismissed, is worse than none — so Cancel is driven, and the markup
 * is counted again afterwards.
 *
 * ⚠ The document here is opened through the harness's file input, which is
 * `openBytes` — `amedPath: null`, exactly like `File ▸ New PDF…` and
 * `File ▸ New from Template…`. Autosave returns immediately for those
 * (`if (!active?.amedPath || interval <= 0) return`), so this is the case where
 * closing really is destruction and the guard must ASK. A document WITH a
 * sidecar is flushed instead of interrogated, which this probe cannot reach
 * because the browser build has no sidecar at all.
 *
 * ⚠ The fill must land INSIDE the sample's rectangle. A click on open paper
 * LEAKS and makes no markup — the first run of this probe clicked (150, 300)
 * and would have "proved" the defect against a document with nothing to lose.
 *
 * Run: URL=http://localhost:1430/ PW_MODULES=~/.cache/pw/node_modules \
 *        node tools/canvas-drive/probe-closeguard.mjs
 */
import { open, RECT } from "./drive.mjs";

const d = await open();
const dialogOpen = () => d.page.evaluate(() => !!document.querySelector(".modal-backdrop"));
const tabCount = () => d.page.evaluate(() => document.querySelectorAll(".dv-default-tab").length);

/**
 * ⚠⚠ **THE ANTI-NAGGING CONTROL, AND IT COMES FIRST.** A guard that asks on
 * every close is the failure `cadence.ts` names in its own words: an offer that
 * appears every time "trains people to dismiss it — and then it is not there on
 * the one occasion it mattered". This is also the assertion that proves the
 * guard keys on a BASELINE rather than on "does this document have markups":
 * the sample is left completely untouched, including a wait past the background
 * annotation import, and closing it must be silent.
 */
await d.page.waitForTimeout(4000);
d.check((await d.countRows()) === 0, "the untouched sample carries no work (the control's control)");
await d.page.locator(".dv-default-tab-action").first().click();
await d.page.waitForTimeout(1500);
d.check(!(await dialogOpen()), "⚠⚠ closing an UNTOUCHED document asks NOTHING — the guard does not nag");
d.check((await tabCount()) === 0, "and it closes");

// Now the real case: a document with work on it.
await d.openSample();
await d.page.waitForTimeout(1500);

d.check(await d.arm("Dynamic Fill"), "Dynamic Fill armed");
await d.clickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
await d.page.waitForTimeout(1200);

d.check((await d.countRows()) >= 1, "the sheet carries unsaved work before the close");
const tabsBefore = await tabCount();
d.check(tabsBefore === 1, `one document tab is open (${tabsBefore})`);
d.check(!(await dialogOpen()), "no dialog is open before the close (the control)");

/**
 * ⚠⚠ **CLOSING ONE OF SEVERAL PANES DESTROYS NOTHING, AND MUST NOT ASK.**
 * `App.tsx` guards only the LAST view of a document — a claim that went in with
 * the fix and was untested until this block. If the "any other pane still open?"
 * check were wrong, the guard would interrogate the user on a close that loses
 * nothing, which is the same nagging the untouched-document control above
 * exists to prevent, and the way a guard gets trained past.
 */
// ⚠ It is View ▸ Layout ▸ New View, not Window ▸ — the Window menu carries only
// panel toggles. Guessed wrong once; the menu source is `MenuBar.tsx`.
await d.page.getByRole("button", { name: "View", exact: true }).click();
await d.page.waitForTimeout(400);
await d.page.getByRole("menuitem", { name: /^Layout/ }).first().hover();
await d.page.waitForTimeout(400);
const newView = d.page.getByRole("menuitem", { name: /New View/ }).first();
d.check((await newView.count()) > 0, "View ▸ Layout ▸ New View is reachable");
await newView.click();
await d.page.waitForTimeout(1800);

const twoPanes = await tabCount();
d.check(twoPanes === 2, `the document is open in two panes (${twoPanes})`);

await d.page.locator(".dv-default-tab-action").first().click();
await d.page.waitForTimeout(1200);

d.check(!(await dialogOpen()), "⚠⚠ closing ONE of two panes asks NOTHING — only the last view is guarded");
d.check((await tabCount()) === 1, "one pane closed, the other remains");
d.check((await d.countRows()) >= 1, "and the document and its markup are still there");

// ── The ✕, first time: it must ASK and must NOT close.
await d.page.locator(".dv-default-tab-action").first().click();
await d.page.waitForTimeout(1200);

d.check(await dialogOpen(), "⚠⚠ closing a document with unsaved markups ASKS first");
d.check(
  (await tabCount()) === tabsBefore,
  "the document is still open while the question stands — the veto held",
);
const asked = await d.page.evaluate(() => document.querySelector(".modal")?.innerText ?? "");
d.check(/discard/i.test(asked), `the question says what will happen — ${JSON.stringify(asked.slice(0, 120))}`);
d.check(/sample\.pdf/.test(asked), "and it names the document, so the answer is not a guess");

// ── Cancel: the way OUT. The document and the work must both survive.
await d.page.getByRole("button", { name: /^Cancel$/ }).first().click();
await d.page.waitForTimeout(1000);

d.check(!(await dialogOpen()), "Cancel dismisses the question");
d.check((await tabCount()) === tabsBefore, "⚠⚠ Cancel KEEPS the document — the escape hatch works");
d.check((await d.countRows()) >= 1, "⚠⚠ and the markup is still there, not silently dropped");

// ── The ✕ again, then Discard: the guard must not become a document you cannot close.
await d.page.locator(".dv-default-tab-action").first().click();
await d.page.waitForTimeout(1200);
d.check(await dialogOpen(), "the question comes back on a second attempt");

await d.page.getByRole("button", { name: /^Discard$/ }).first().click();
await d.page.waitForTimeout(1500);

d.check(!(await dialogOpen()), "Discard dismisses the question");
d.check((await tabCount()) === 0, "⚠ and the document actually closes — the guard is not a trap");

/**
 * ⚠⚠ **TWO NEW DOCUMENTS MUST BE TELLABLE APART, because the QUIT GUARD names
 * them and that name is all the user gets.**
 *
 * `createNewPdf` passed the bare literal `"Untitled.pdf"`. Driven against the
 * release AppImage on 2026-08-28 with two stranded documents, the quit guard's
 * PLURAL branch — which had never executed before that run — produced:
 *
 *     "Untitled.pdf", "Untitled.pdf" have markups that have not been saved
 *     and no file to save them to. Quitting will discard them.
 *
 * The count and the grammar were right and it identified nothing; the tab bar
 * behind it read `Untitled.pdf` twice as well, so there was nothing to
 * cross-reference. The assertion above — that the singular question "names the
 * document, so the answer is not a guess" — was exactly false in the plural.
 *
 * ⚠ The quit guard itself is NOT reachable from here: `onCloseRequested` is
 * Tauri-only and this is the browser build. What IS reachable is the thing the
 * message is built out of, so that is what this pins. The dialog itself is
 * driven in the release AppImage; see `docs/CLOSE_GUARD_DATA_LOSS.md`.
 */
async function newPdf() {
  await d.page.getByRole("button", { name: "File", exact: true }).click();
  await d.page.waitForTimeout(400);
  // ⚠ By its own TEXT: the row renders its shortcut (Ctrl+N) into the
  // accessible name, so `{ name: /^New PDF…$/ }` matches nothing.
  // ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. The raw form clicks
  // whatever matched FIRST in document order, visible or not, and reports
  // success from having found *an* element — which cost a false defect report in
  // `probe-registersurfaces` on 2026-09-03.
  const newPdf = d.page.locator("button", { hasText: /^New PDF/ }).first();
  if (!(await newPdf.isVisible().catch(() => false))) {
    throw new Error("File ▸ New PDF… not found");
  }
  await newPdf.click();
  await d.page.waitForTimeout(600);
  await d.page.getByRole("button", { name: /^Create$/ }).first().click();
  await d.page.waitForTimeout(1500);
}

const tabLabels = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll(".dv-default-tab")].map((t) => t.innerText.trim()).filter(Boolean),
  );

d.check((await tabCount()) === 0, "the naming block starts from an empty shell (its control)");

await newPdf();
const one = await tabLabels();
d.check(one.length === 1, `one New PDF makes one tab (${one.length})`);
d.check(one[0] === "Untitled.pdf", `⚠ the FIRST name is not rewritten — ${JSON.stringify(one[0])}`);

await newPdf();
const two = await tabLabels();
d.check(two.length === 2, `two New PDFs make two tabs (${two.length})`);
d.check(
  new Set(two).size === 2,
  `⚠⚠ two New PDFs are TELLABLE APART — the quit guard names them and nothing else identifies them: ${JSON.stringify(two)}`,
);
d.check(two[1] === "Untitled-2.pdf", `⚠ and the second follows Draft's -N convention — ${JSON.stringify(two[1])}`);
d.check(
  two.every((t) => t.endsWith(".pdf")),
  `⚠⚠ the suffix is on the STEM, not after the extension — Save As and the export stems strip a trailing .pdf: ${JSON.stringify(two)}`,
);

process.exit(await d.report("Close guard — asks before discarding unsaved markups, and Cancel means it"));
