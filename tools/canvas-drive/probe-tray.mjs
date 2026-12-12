/**
 * PROBE — the Print dialog's PAPER SOURCE picker (§H3).
 *
 * ⚠⚠ **THE PRINTER HALF OF THIS DIALOG WAS UNPROBED UNTIL THIS FILE.** Measured
 * 2026-09-07: `grep -rn "printer" tools/canvas-drive/*.mjs` returned NOTHING
 * across all 52 probes. `probe-printpages` drives the same dialog and asserts
 * only on Pages mode and the preview's sheet count, so the whole printer row —
 * the degrade, the enumeration, and now the tray — had never been looked at by
 * anything that renders.
 *
 * ⚠⚠⚠ **THIS PROBE PATCHES `printHost`, AND WITHOUT THAT IT WOULD MEASURE
 * NOTHING.** The harness has no Tauri runtime — `hasTauri()` is a bare
 * `"__TAURI_INTERNALS__" in window` check and the dev server satisfies it never
 * — so `listPrinters` degrades, the printer list is empty, and a tray picker
 * fed by `printer_input_slots` can only ever render its empty state.
 * ▶ **A probe that could only see the degrade would pass just as well if the
 * picker had never been built**, which under rule 81 is not a probe of the
 * feature at all. It is the vacuous guard this repo keeps paying for, wearing a
 * green tick.
 *
 * ⚠ So the seam is at the IPC boundary and NOWHERE NEARER, which is
 * `probe-helpmenu`'s rule: *"Replace the HOST's launcher, not the menu's
 * handler — patching anything closer to the menu would test the probe's own
 * stub."* Everything this file asserts is real product code reacting to a list:
 * the conditional row, the pre-selection, and the reset. The fake supplies the
 * list and nothing else.
 *
 * ⚠⚠ **THE CHECK THAT MATTERS IS THE RESET, NOT THE PICKER APPEARING.** Tray
 * names are per-queue and share no vocabulary — a plotter's "Roll 2" means
 * nothing to an office queue. A tray left chosen while the printer changes
 * under it sends the OLD queue's name to the NEW one, and **CUPS ignores an
 * option name it does not recognise without any error at all**: the job prints
 * from the default tray while this dialog still shows the drafter's choice.
 * `print/mod.rs`'s own comment on `input_slot` names that as the failure to
 * fear. It is invisible to every unit test, because it is a defect in what the
 * dialog hands over rather than in anything it computes — the same shape as
 * §1905's `selected: []`, which `probe-printpages` exists for.
 *
 *   node tools/canvas-drive/probe-tray.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open({ sample: "multipage.pdf" });

/* ── helpers ──────────────────────────────────────────────────────────────── */

const menuItems = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].map((el) =>
      el.innerText.trim(),
    ),
  );

/**
 * ⚠ Locator, not a raw `element.click()` inside `evaluate`. A raw click reports
 * success from having found *an* element and lands on whatever is first in
 * document order; under load it also fires at a button React has rendered but
 * not yet wired. 22 sites in this directory were converted for that reason.
 */
async function choose(label) {
  const item = d.page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: label });
  if (!(await item.count())) return false;
  await item.first().click();
  await d.page.waitForTimeout(900);
  return true;
}

async function openPrintDialog() {
  await d.page.locator('[aria-label="Pages menu"]').first().click();
  await d.page.waitForTimeout(600);
  const items = await menuItems();
  if (!items.includes("Print Pages…")) return false;
  return await choose("Print Pages…");
}

const dialogOpen = () => d.page.evaluate(() => !!document.querySelector(".modal-backdrop"));

/**
 * ⚠⚠ **CANCEL, NOT ESCAPE — measured, not preferred.** The first run of this
 * probe pressed Escape and every later click died with
 * *"<div class="modal-backdrop"> intercepts pointer events"* for thirty
 * seconds: the dialog was still open and the backdrop swallowed the Pages menu.
 * `PrintDialog` does install a window-level Escape handler, so this is worth
 * knowing about rather than routing around silently — the ESCAPE line below
 * records what actually happens.
 *
 * ⚠ The close is VERIFIED rather than assumed. A close helper that returns
 * without checking is how the next probe inherits the same thirty-second
 * timeout with a different symptom.
 */
async function closeDialog() {
  await d.page.keyboard.press("Escape");
  await d.page.waitForTimeout(500);
  const escapeClosedIt = !(await dialogOpen());
  console.log(`  [diagnostic] Escape closed the Print dialog: ${escapeClosedIt}`);
  if (!escapeClosedIt) {
    await d.page.getByRole("button", { name: /^Cancel$/ }).first().click();
    await d.page.waitForTimeout(400);
  }
  return !(await dialogOpen());
}

/** The trigger for a Select by its aria-label, or null when the row is absent. */
const trigger = (label) => d.page.locator(`button[role="combobox"][aria-label="${label}"]`);

/** What the Select currently DISPLAYS — i.e. the chosen option's label. */
async function shown(label) {
  const t = trigger(label);
  if (!(await t.count())) return null;
  return (await t.first().innerText()).replace(/▾/g, "").trim();
}

/** The options a Select offers, by opening it and reading the portaled listbox. */
async function optionsOf(label) {
  const t = trigger(label);
  if (!(await t.count())) return null;
  await t.first().click();
  await d.page.waitForTimeout(300);
  const opts = await d.page.evaluate(() =>
    [...document.querySelectorAll('[role="listbox"].uisel-popup [role="option"]')].map((el) =>
      el.innerText.trim(),
    ),
  );
  await d.page.keyboard.press("Escape");
  await d.page.waitForTimeout(200);
  return opts;
}

/** Open a Select and click one of its options. */
async function pick(label, option) {
  const t = trigger(label);
  if (!(await t.count())) return false;
  await t.first().click();
  await d.page.waitForTimeout(300);
  const opt = d.page.locator('[role="listbox"].uisel-popup [role="option"]', { hasText: option });
  if (!(await opt.count())) {
    await d.page.keyboard.press("Escape");
    return false;
  }
  await opt.first().click();
  await d.page.waitForTimeout(400);
  return true;
}

/* ── 1. THE DEGRADE, before anything is faked ─────────────────────────────── */

/**
 * ⚠ Asserted FIRST and against the untouched app, because it is the state every
 * non-desktop build is in. It is a STATE, not an unbuilt feature, so it cannot
 * be outgrown the way `probe-printpages`'s "Export Pages… is still disabled"
 * was outgrown by its own project's progress.
 */
d.check(await d.openPanel("Pages"), "the Pages panel opened");
d.check(await openPrintDialog(), "Print Pages… opened the Print dialog");

d.check(
  (await shown("Printer")) === "No printer available",
  `with no Tauri the printer row says so (“${await shown("Printer")}”)`,
);
d.check(
  (await trigger("Paper source").count()) === 0,
  "…and NO Paper source row is rendered — a queue that cannot be read has no tray to choose, and the job must still print",
);
d.check(
  /save a print-ready PDF/i.test(await d.page.evaluate(() => document.body.innerText)),
  "…and the dialog still offers the Save degrade rather than dead-ending",
);

d.check(await closeDialog(), "the Print dialog closes again (so the next open is a fresh mount, not a stale one)");

/* ── 2. give the IPC boundary two real-shaped queues ──────────────────────── */

/**
 * ⚠⚠ `printHost` is a mutable OBJECT for exactly this reason — an ES module
 * namespace is read-only, so `import * as spool` and assigning throws. The
 * three functions patched here are the only three that touch `invoke`.
 *
 * ⚠ `plotter-a` marks a default (`Roll 2`) and `office-b` marks NONE, which is
 * a real CUPS answer and the case that decides whether "Printer default" can be
 * expressed at all. `fax-c` offers no trays — the single-tray/unreadable queue.
 */
const faked = await d.page.evaluate(async () => {
  const m = await import("/src/engine/print/spool.ts");
  if (!m.printHost) return "no printHost export";
  const QUEUES = {
    "plotter-a": { slots: ["Roll 1", "Roll 2", "Manual feed"], def: "Roll 2" },
    "office-b": { slots: ["Tray1", "Tray2"], def: null },
    "fax-c": { slots: [], def: null },
  };
  m.printHost.listPrinters = async () => ({
    printers: [
      { id: "plotter-a", name: "Plotter A", isDefault: true, media: [] },
      { id: "office-b", name: "Office B", isDefault: false, media: [] },
      { id: "fax-c", name: "Fax C", isDefault: false, media: [] },
    ],
  });
  /**
   * ⚠⚠ A CONTROLLABLE DELAY, and the reset check below is worthless without
   * it. Enumeration is an `invoke` round trip to `lpoptions`, so it is never
   * instantaneous in the product; with a zero-delay fake, the effect's own
   * `setTray` lands before anything can be observed and the transient state
   * the reset exists to prevent never appears on screen.
   */
  window.__traySlow = 0;
  m.printHost.listInputSlots = async (p) => {
    if (window.__traySlow) await new Promise((r) => setTimeout(r, window.__traySlow));
    return QUEUES[p]?.slots ?? [];
  };
  m.printHost.defaultInputSlot = async (p) => QUEUES[p]?.def ?? undefined;
  return "ok";
});
d.check(faked === "ok", `the printHost seam was patched at the IPC boundary (${faked})`);

/* ── 3. the picker, populated ─────────────────────────────────────────────── */

d.check(await openPrintDialog(), "the Print dialog re-opened");
d.check((await shown("Printer")) === "Plotter A (default)", `the default queue is chosen (“${await shown("Printer")}”)`);

d.check(
  (await trigger("Paper source").count()) === 1,
  "the Paper source row APPEARS once the queue offers trays",
);

const opts = await optionsOf("Paper source");
d.check(
  JSON.stringify(opts) === JSON.stringify(["Printer default", "Roll 1", "Roll 2", "Manual feed"]),
  `…listing the queue's own trays behind a “Printer default” that sends nothing (${JSON.stringify(opts)})`,
);

/**
 * ⚠⚠ THE PRE-SELECTION. `print/mod.rs` records what its absence cost the
 * sibling that shipped a picker first: every slot listed and NONE selected, so
 * *"absent means the queue's default"* was true and invisible, and a drafter
 * had to choose a tray they did not need in order to learn what would have
 * happened anyway.
 */
d.check(
  (await shown("Paper source")) === "Roll 2",
  `…and the queue's own default tray is PRE-SELECTED, not left blank (“${await shown("Paper source")}”)`,
);

/* ── 4. THE RESET — the check this probe exists for ───────────────────────── */

d.check(await pick("Paper source", "Manual feed"), "a different tray can be chosen");
d.check((await shown("Paper source")) === "Manual feed", "…and the picker holds it");

/**
 * ⚠⚠⚠ **THE STALE WINDOW — MEASURED WHILE THE NEW QUEUE IS STILL LOADING.**
 *
 * This probe's first version asserted only the SETTLED state, and a mutation
 * deleting the reset outright **passed it 21/21**. It had to: the effect's own
 * `.then` calls `setTray("")` for a queue that marks no default, so the end
 * state is identical with the reset and without it. *A check that cannot tell
 * the guard from its absence is not a check* — it is the vacuous guard this
 * directory has been swept for twice.
 *
 * ⚠ What the reset actually protects is the interval BETWEEN the printer
 * changing and the new queue's trays arriving. Without it, "Manual feed" — a
 * plotter roll — sits selected and selectable over an office queue that has no
 * such tray, and a drafter clicking Print in that window sends a name CUPS
 * ignores SILENTLY, printing from the default tray while the dialog says
 * otherwise. That is the whole defect, and it is only visible in flight.
 */
await d.page.evaluate(() => { window.__traySlow = 2500; });
d.check(await pick("Printer", "Office B"), "the PRINTER is switched with a tray already chosen");

const inFlight = await shown("Paper source");
d.check(
  inFlight !== "Manual feed",
  `⚠⚠ WHILE THE NEW QUEUE IS STILL LOADING, the old queue's tray is NOT still selected (showing “${inFlight}”)`,
);
const rollsInFlight = await d.page.evaluate(() =>
  [...document.querySelectorAll('[role="listbox"].uisel-popup [role="option"]')].some((o) =>
    /^Roll /.test(o.innerText),
  ),
);
d.check(!rollsInFlight, "…and no plotter roll is left offered over the office queue");

await d.page.waitForTimeout(3000);
await d.page.evaluate(() => { window.__traySlow = 0; });

/**
 * ⚠⚠ If this reads "Manual feed", the app is about to send a plotter's tray
 * name to an office queue. CUPS would ignore it SILENTLY and print from the
 * default tray, while this dialog went on displaying the drafter's choice.
 * Nothing else in the suite can see this: it is a defect in what the dialog
 * hands over, not in anything it computes.
 */
d.check(
  (await shown("Paper source")) === "Printer default",
  `…and the tray RESETS to the new queue's default rather than carrying over (“${await shown("Paper source")}”)`,
);

const opts2 = await optionsOf("Paper source");
d.check(
  JSON.stringify(opts2) === JSON.stringify(["Printer default", "Tray1", "Tray2"]),
  `…and the list is the NEW queue's trays, with none of the plotter's rolls left in it (${JSON.stringify(opts2)})`,
);

/* ── 5. a queue with no trays loses the row again ─────────────────────────── */

/**
 * ⚠ The same degrade as check 1, reached the other way — from a populated
 * picker rather than from a cold dialog. A row that appears once and then never
 * goes away would offer a choice the queue cannot honour.
 */
d.check(await pick("Printer", "Fax C"), "a queue offering NO trays is chosen");
d.check(
  (await trigger("Paper source").count()) === 0,
  "…and the Paper source row disappears rather than offering an empty list",
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

/**
 * ⚠⚠ `process.exit(await d.report(...))`, never a bare await. `report` returns
 * 0 or 1 deliberately — it once returned the failure COUNT, and a probe with
 * exactly two failing checks exited 2, which `run-all.mjs` prints as
 * "SKIP (setup)": a real, reproducible failure reported as a probe that never
 * ran, and not counted as a failure in the summary.
 */
process.exit(await d.report("Print ▸ Paper source — the tray picker, its default and its reset"));
