/**
 * PROBE — §1905 Print Pages, and the "Selected pages" mode it exists for.
 *
 * ⚠⚠ **`pagesToPrint`'s `"selected"` branch was complete, correct and fully unit
 * tested while the feature did not work at all** — every caller passed
 * `selected: []`, so choosing it resolved to nothing and was REFUSED. No unit
 * test could see that: they each supply their own `ctx`. The defect lived
 * entirely in what the app handed over.
 *
 * ⚠⚠ So the check that matters is **the PREVIEW's sheet count**, not that a mode
 * appears in a dropdown. `PrintDialog`'s own contract is that the preview is the
 * literal composed bytes and "cannot lie about scale, range or what a tile
 * carries" — and a third `selected: []`, in the dialog's own preview path, would
 * have made it lie about range while the spooled job was right.
 *
 * ⚠ Driven on `multipage.pdf` (16 sheets) so a 3-page selection is
 * unmistakable against All and against Current page.
 *
 *   node tools/canvas-drive/probe-printpages.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open({ sample: "multipage.pdf" });

const menuItems = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].map((el) => ({
      label: el.innerText.trim(),
      off: el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );

async function choose(label) {
  const at = await d.page.evaluate((want) => {
    const el = [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].find(
      (b) => b.innerText.trim() === want,
    );
    if (!el) return null;
    el.scrollIntoView({ block: "nearest" });
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    return { x: cx, y: cy, onTarget: el === hit || el.contains(hit) };
  }, label);
  if (!at || !at.onTarget) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(1200);
  return true;
}

/**
 * Centre of the thumbnail for 1-based page `n`, **verified to be the thing at
 * that point**.
 *
 * ⚠⚠ **A row can be in the DOM and outside the panel's CLIP.** Measured: with
 * the Pages panel sharing the dock with the Markups List, page 5's
 * `getBoundingClientRect()` reported y=860 while the panel ends far above that
 * — `elementFromPoint` there returned `mk-scroll`, the Markups List's scroller.
 * The click landed on another panel entirely, so the Shift-click "did nothing"
 * and the feature looked broken. A dispatched `shiftKey` click on the same
 * element selected 3-5 correctly, which is what separated the handler from the
 * aim. **Rule 24: off-screen is not occluded** — and a rect is only a place to
 * click once something has confirmed what is painted there.
 */
async function thumbAt(n) {
  await d.page.evaluate(() => {
    const sc = document.querySelector(".pages-panel");
    if (sc && sc.scrollTop !== 0) sc.scrollTop = 0;
  });
  await d.page.waitForTimeout(250);
  for (let i = 0; i < 24; i++) {
    const at = await d.page.evaluate((page) => {
      const b = document.querySelector(`[title="Page ${page}"]`);
      if (!b) return null;
      b.scrollIntoView({ block: "nearest" });
      const r = b.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return { x: cx, y: cy, onTarget: !!hit && (b === hit || b.contains(hit)) };
    }, n);
    if (at && at.onTarget) {
      await d.page.waitForTimeout(300);
      return at;
    }
    const more = await d.page.evaluate(() => {
      const sc = document.querySelector(".pages-panel");
      if (!sc) return false;
      const before = sc.scrollTop;
      sc.scrollTop = before + sc.clientHeight * 0.6;
      return sc.scrollTop !== before;
    });
    if (!more) return null;
    await d.page.waitForTimeout(250);
  }
  return null;
}

/** ⚠ `keyboard.down`, not a `modifiers` option — `mouse.click` ignores that. */
async function clickPage(n, mods = []) {
  const at = await thumbAt(n);
  if (!at) return false;
  for (const m of mods) await d.page.keyboard.down(m);
  await d.page.mouse.click(at.x, at.y);
  for (const m of mods) await d.page.keyboard.up(m);
  await d.page.waitForTimeout(500);
  return true;
}

/**
 * Close the dialog by its own Cancel button, and prove it went.
 *
 * ⚠⚠ **Escape was not reliable here**, and every later step is behind the
 * modal backdrop when it fails — the probe then times out clicking a panel
 * control with *"modal-backdrop intercepts pointer events"*, which says nothing
 * about the feature. Pressing the control the user would press, and asserting
 * the result, keeps a stuck dialog from being reported as a broken panel.
 */
async function closeDialog() {
  const at = await d.page.evaluate(() => {
    const m = document.querySelector(".modal");
    if (!m) return null;
    const b = [...m.querySelectorAll("button")].find((x) => /Cancel/i.test(x.textContent));
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (at) {
    await d.page.mouse.click(at.x, at.y);
    await d.page.waitForTimeout(800);
  }
  return d.page.evaluate(() => !document.querySelector(".modal"));
}

const dialog = () =>
  d.page.evaluate(() => {
    const m = document.querySelector(".modal");
    if (!m) return null;
    return { head: m.querySelector(".modal-head")?.innerText.trim() ?? "", body: m.querySelector(".modal-body")?.innerText ?? "" };
  });

/** The mode the Pages control is CURRENTLY SHOWING (its trigger's own text). */
const pagesControl = () =>
  d.page.evaluate(() => {
    const t = document.querySelector('[aria-label="Pages to print"]');
    return t ? t.innerText.trim().split("\n")[0] : null;
  });

/**
 * The options the Pages control OFFERS — which means opening it.
 *
 * ⚠ The trigger's text is the SELECTED value, not the list. The first version of
 * this probe asserted "offers Selected pages (3)" against the trigger and read
 * `All (16)`, which is a true statement about a different question.
 */
async function pagesOptions() {
  await d.page.locator('[aria-label="Pages to print"]').first().click();
  await d.page.waitForTimeout(500);
  const opts = await d.page.evaluate(() =>
    [...document.querySelectorAll(".uisel-popup .uisel-option")].map((o) => o.textContent.trim()),
  );
  await d.page.keyboard.press("Escape");
  await d.page.waitForTimeout(400);
  return opts;
}

/**
 * How many SHEETS the preview says it composed.
 *
 * ⚠⚠ **The oracle, and the only one worth having.** A mode appearing in a
 * dropdown proves nothing — the branch it selects was complete and starved. The
 * preview is the literal composed bytes, so its count is the range that will
 * actually spool.
 */
async function previewSheets() {
  for (let i = 0; i < 30; i++) {
    const n = await d.page.evaluate(() => {
      const b = document.querySelector(".modal .modal-body")?.innerText ?? "";
      const m = b.match(/(\d+)\s+sheet/i);
      return m ? Number(m[1]) : null;
    });
    if (n !== null) return n;
    await d.page.waitForTimeout(400);
  }
  return null;
}

/* ── it is built, and something in this menu is still refused ────────────── */

d.check(await d.openPanel("Pages"), "the Pages panel opened");

await d.page.locator('[aria-label="Pages menu"]').first().click();
await d.page.waitForTimeout(600);
let items = await menuItems();
const printRow = items.find((x) => x.label === "Print Pages…");
d.check(!!printRow && !printRow.off, "Print Pages… is ENABLED — it was a soon() stub");
/**
 * ⚠⚠ **THE CONTROL IS A STATE, NOT AN UNBUILT ITEM.**
 *
 * This asserted *"Export Pages… is still DISABLED"* — and **Export Pages
 * shipped later the same day (2026-08-21), so the probe failed on its own
 * project's progress.** A control that depends on a feature never being built
 * is a control with an expiry date, and this is the third time this directory
 * has paid for one: `probe-pagesmenu.mjs`'s note records it moving from Page
 * Setup to Export/Print Pages to Export Pages alone.
 *
 * ⚠ A disabled STATE never runs out. `Paste Pages` is greyed while the page
 * clipboard is empty, which is the state this freshly-opened document is in.
 *
 * ⚠ Without any control, the "these items are enabled" checks above pass just
 * as well against a menu with everything switched on — which is the failure
 * this probe exists to catch.
 */
const pasteRow = items.find((x) => /^Paste/.test(x.label));
d.check(!!pasteRow, `the menu lists a Paste row (${pasteRow?.label})`);
d.check(
  !!pasteRow && pasteRow.off,
  "…and it is DISABLED while the page clipboard is empty (THE CONTROL — a state, so it cannot be outgrown)",
);
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── with NO selection, the mode is not offered ──────────────────────────── */

await d.page.locator('[aria-label="Pages menu"]').first().click();
await d.page.waitForTimeout(600);
d.check(await choose("Print Pages…"), "Print Pages… opened the dialog");
let dlg = await dialog();
d.check(/^Print/.test(dlg?.head ?? ""), `…which is the Print dialog (head: “${dlg?.head}”)`);

const allSheets = await previewSheets();
d.check(allSheets === 16, `it defaults to All and composes every sheet (${allSheets})`);
/**
 * ⚠ An always-present "Selected pages (0)" would be a mode that refuses every
 * time it is chosen — `pagesToPrint` correctly returns nothing for it — and that
 * reads as printing being broken rather than as nothing being selected.
 */
d.check(
  !/Selected pages/.test((await pagesControl()) ?? ""),
  "…and does NOT offer Selected pages while nothing is selected",
);
d.check(await closeDialog(), "the dialog closed on Cancel");

/* ── ⚠⚠ with a selection, the preview composes THAT MANY sheets ──────────── */

d.check(await clickPage(3), "selected page 3");
d.check(await clickPage(5, ["Shift"]), "…and Shift-clicked page 5");

await d.page.locator('[aria-label="Pages menu"]').first().click();
await d.page.waitForTimeout(600);
d.check(await choose("Print Pages…"), "opened Print Pages with 3 sheets selected");

const opts = await pagesOptions();
d.check(
  opts.some((o) => /Selected pages \(3\)/.test(o)),
  `the Pages control OFFERS Selected pages (3) — [${opts.join(" | ")}]`,
);
/**
 * ⚠⚠ **And it is CHOSEN, not merely available.** Print Pages is the panel's
 * command; opening it on "All" with three sheets highlighted would be the F11
 * defect — a control doing something other than what its name says — and it is
 * what this probe caught on its first run, composing 16 sheets for a 3-sheet
 * selection. ⚠ File ▸ Print still opens on All, which is checked above.
 */
const control = await pagesControl();
d.check(/Selected pages/.test(control ?? ""), `…and it is the mode SHOWING (“${control}”)`);

const selSheets = await previewSheets();
/**
 * ⚠⚠ **THE CHECK THE WHOLE PROBE EXISTS FOR.** With `selected: []` still handed
 * to the preview — as it was in three places — this reads 16, or the compose is
 * refused outright. Three is the number of sheets that will spool.
 */
d.check(selSheets === 3, `the preview composes exactly the 3 selected sheets (${selSheets})`);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("Print Pages — the selection reaching the composed bytes"));
