/**
 * PROBE — the Pages panel's menu: what it OFFERS, and what it still refuses.
 *
 * ⚠⚠ **Three items here were greyed out as "not yet built" while the same
 * `shell` command sat ENABLED in the Menu Bar one file over** —
 * `Document ▸ Replace Pages…`, `Document ▸ Flatten Markups…` and
 * `File ▸ Markups Summary (PDF)…` in `MenuBar.tsx`, each with its engine,
 * dialog and wiring shipping. ⚠ Cited by menu path rather than by line: the
 * numbers that were here had drifted onto unrelated code and stayed green,
 * because the citation guard only refuses a pin that lands on a blank line. A user who opened this panel
 * was told a built feature did not exist. Wired on the owner's call, 2026-08-21.
 *
 * ⚠⚠ **No source guard can finish this one, and `sourceHygiene` could not have
 * caught the original defect either**: the false claim was a *disabled menu
 * item*, not prose. `docs/TODO.md`'s A1-A3 were the same class and were closed
 * on 2026-08-05 by reading strings — this survived because it had none to read.
 *
 * ⚠ The DISABLED control below is what makes the rest of this probe mean
 * anything. A check that only asserts "these are enabled" passes just as well if
 * every item in the menu were enabled, including the ones that genuinely do
 * nothing. ⚠⚠ That control USED to be Page Setup; it shipped 2026-08-21, so the
 * control moved to Export/Print Pages rather than being dropped. The menu must
 * always contain something this probe expects to be OFF.
 *
 *   node tools/canvas-drive/probe-pagesmenu.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();

/** Every item in the open menu, with whether it is refusing clicks. */
const items = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].map((el) => ({
      label: el.innerText.trim(),
      off: el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );

/**
 * Choose an item with a REAL mouse press.
 *
 * ⚠ `ContextMenu` binds `onPointerDown` and no `onClick`, so a scripted
 * `.click()` returns happily and does nothing — the trap that made the first
 * `probe-contextmenu.mjs` pass vacuously.
 */
async function choose(label) {
  const at = await d.page.evaluate((want) => {
    const el = [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].find(
      (b) => b.innerText.trim() === want,
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!at) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(1200);
  return true;
}

const openPagesMenu = async () => {
  await d.page.locator('[aria-label="Pages menu"]').first().click();
  await d.page.waitForTimeout(600);
};

/* ── the menu ────────────────────────────────────────────────────────────── */

d.check(await d.openPanel("Pages"), "the Pages panel opened");

await openPagesMenu();
const menu = await items();
d.check(menu.length > 0, `the Pages menu opened (${menu.length} items)`);

/**
 * ⚠ Asserted by LABEL and enabled-state together. "The item exists" was true
 * the whole time it was lying — it existed, greyed, under a comment claiming a
 * missing subsystem.
 */
for (const label of ["Replace Pages…", "Flatten Markups…", "Markups Summary (PDF)…"]) {
  const it = menu.find((x) => x.label === label);
  d.check(!!it, `the menu offers ${label}`);
  d.check(!!it && !it.off, `…and ${label} is ENABLED — its command ships and the Menu Bar dispatches it`);
}

/**
 * ⚠⚠ **Page Setup SHIPPED 2026-08-21 and this was THE CONTROL, so the control
 * moved rather than being deleted.** It read *"Page Setup… is still DISABLED —
 * it is genuinely unbuilt"*, and that was true when written. Export/Print Pages
 * carry the control now; they are the last two `soon()` rows in this menu.
 *
 * ⚠ If they are ever built, this probe needs a new control BEFORE they are
 * enabled — without one, the four assertions above pass just as well against a
 * menu with everything switched on, which is the failure this probe exists to
 * catch. Do not simply remove the last one.
 */
/**
 * ⚠⚠ **THE CONTROL IS A STATE NOW, NOT AN UNBUILT ITEM.**
 *
 * It has been Page Setup, then Export/Print Pages, then Export Pages alone —
 * each time a feature shipped, the control had to move, and the last one left
 * this probe depending on something staying permanently broken. **That is a bad
 * thing to need.** A disabled STATE serves the same purpose and never runs out:
 * `Paste Pages` is greyed while the page clipboard is empty, which is the state
 * this document is in.
 *
 * ⚠ Without a control, the "these items are enabled" checks above pass just as
 * well against a menu with everything switched on — which is the failure this
 * probe exists to catch, and the reason a control must always exist.
 */
const pasteRow = menu.find((x) => /^Paste/.test(x.label));
d.check(!!pasteRow, `the menu lists a Paste row (${pasteRow?.label})`);
d.check(
  !!pasteRow && pasteRow.off,
  "…and it is DISABLED while the page clipboard is empty (THE CONTROL — a state, so it cannot be outgrown)",
);

// §1905 Print Pages shipped 2026-08-21 — the Print dialog, which offers
// "Selected pages" whenever the Pages panel has a selection.
const printPages = menu.find((x) => x.label === "Print Pages…");
d.check(!!printPages, "the menu lists Print Pages…");
d.check(!!printPages && !printPages.off, "…and Print Pages… is ENABLED — it was a soon() stub");

// Page Setup is now built, and is checked the same way the other three are.
const setup = menu.find((x) => x.label === "Page Setup…");
d.check(!!setup, "Page Setup… is listed");
d.check(!!setup && !setup.off, "…and ENABLED — §1873 shipped, and the Menu Bar dispatches the same command");

/* ── and one of them really DISPATCHES ───────────────────────────────────── */

/**
 * ⚠⚠ **An enabled row that dispatches nothing looks exactly like a wired one.**
 * Enabling `soon()`'s `onClick: () => {}` would pass every assertion above. This
 * clicks through to the dialog the command owns, so the check fails unless the
 * item reaches `shell.markupSummary`.
 */
d.check(await choose("Markups Summary (PDF)…"), "Markups Summary (PDF)… is choosable");
const dialogHead = await d.page.evaluate(
  () => document.querySelector(".modal .modal-head")?.innerText.trim() ?? "",
);
d.check(
  dialogHead === "Markups & Takeoff Summary",
  `…and it opened the Markups & Takeoff Summary dialog (head: “${dialogHead}”)`,
);

/**
 * ⚠⚠ **CLOSED BY ITS OWN BUTTON, AND WAITED ON — Escape does not dismiss this
 * one.** The `keyboard.press("Escape")` that used to be here left the Markups
 * Summary dialog up, and the next menu click was swallowed by
 * `.modal-backdrop`; Playwright retried it 57 times and then threw. Nothing was
 * wrong with the product.
 */
async function closeModal() {
  const btn = d.page.locator(".modal-foot button", { hasText: /^(Close|Cancel)$/ }).first();
  if (await btn.count()) await btn.click();
  else await d.page.keyboard.press("Escape");
  await d.page.locator(".modal").waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
}
await closeModal();

/**
 * ⚠⚠⚠ **AND THE SAME CLICK-THROUGH FOR THE ROWS THAT ONLY CLAIMED IT — measured
 * 2026-09-03.** The check above defends **one** row against an enabled-but-dead
 * item; its neighbours got *"…and ENABLED — §1873 shipped, and the Menu Bar
 * dispatches the same command"* on the strength of a disabled flag. **Wiring
 * `Page Setup…` to `shell.printPages` — its neighbour — passed the whole probe.**
 * An item pointing at the WRONG command is invisible to existence and
 * enabled-state, and `RedactionPanel`'s own note calls a control that disagrees
 * with its neighbour about what will happen to the file *the most dangerous
 * thing in the app*.
 *
 * ⚠ Each row is judged by the dialog it OWNS, so a swap between two rows that
 * both open something is still caught: the head has to be the right one.
 */
for (const [label, head] of [
  ["Page Setup…", "Page Setup"],
  ["Print Pages…", "Print"],
]) {
  await openPagesMenu();
  d.check(await choose(label), `${label} is choosable`);
  const got = await d.page.evaluate(
    () => document.querySelector(".modal .modal-head")?.innerText.trim() ?? "",
  );
  d.check(
    got.startsWith(head),
    `⚠⚠ …and it opened ITS OWN dialog, not a neighbour's (expected “${head}…”, got “${got}”)`,
  );
  await closeModal();
}

d.check(d.pageErrors.length === 0, `the page threw nothing (${d.pageErrors.length} errors)`);

process.exit(await d.report("the Pages panel menu — three built commands, and the ones still refused"));
