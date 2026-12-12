/**
 * PROBE — "Save a copy…" on the licence dialog: the file chooser is ON TOP of it.
 *
 * ⛔ FROM 0.7.5 THERE IS NO FIRST-RUN SCREEN (decided 2026-10-20: 0.7.5 ships open source, with the
 * agreement removed). Help ▸ License… shows the Apache licence with the same Save a copy button,
 * so the Help half below stands, under its new name. The first-run half drove the AGREEMENT drawn
 * instead of the application; that screen no longer exists for Redline, so the half now holds the
 * opposite — after a reload with storage cleared the application is up and nothing is drawn over
 * it (`probe-licence.mjs` holds the rest). `gateFileChooser.tsx` is the licensing module's beta
 * path and is held by `saveCopyChooser.test.ts`.
 *
 * Found 2026-10-07. The agreement — in Help, and on the first-run screen — has a "Save a
 * copy…" button. On FIRST RUN it did nothing: that screen is drawn instead of the
 * application, and the file chooser lives in the application, so nobody answered. Owner:
 * "Show the chooser there too."
 * ⚠ From HELP it was reported broken as well — the agreement says z-index 9999, the chooser
 * 100 — and it was NOT: the Help dialog is drawn inside the menu bar's own layer. The first
 * half below is the measurement that settled it, kept so a move of that dialog is seen.
 *
 * ⚠⚠ WHAT THIS CAN AND CANNOT SHOW. In a browser the button itself never reaches the in-app
 * chooser — `pickSaveAnyFile` uses the browser's own save window there — so this asks the
 * chooser the way the desktop app's button does (`requestFilePath`, and on first run through
 * `withFileChooser`), over the REAL agreement and the real stylesheets, and asks the page
 * what is on top. That the desktop BUTTON takes this route is `saveCopyChooser.test.ts`; that
 * a person sees it is a look at a real build.
 *
 *   node tools/canvas-drive/probe-savecopy.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(500);

/** What is on top at the middle of the chooser, and what the layers are. */
const stack = () =>
  page.evaluate(() => {
    const dlg = document.querySelector(".filedlg");
    const z = (q) => {
      const el = document.querySelector(q);
      return el ? getComputedStyle(el).zIndex : null;
    };
    if (!dlg) return { chooser: false, onTop: null, licence: z(".lic-overlay"), backdrop: null };
    const r = dlg.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      chooser: true,
      onTop: hit?.closest(".filedlg") ? "chooser" : hit?.closest(".lic-overlay") ? "agreement" : (hit?.className ?? "nothing"),
      licence: z(".lic-overlay"),
      backdrop: z(".filedlg") === null ? null : getComputedStyle(dlg.parentElement).zIndex,
      title: dlg.getAttribute("aria-label"),
      name: dlg.querySelector(".filedlg-nameinput")?.value ?? null,
    };
  });
/** Ask for a save path the way the desktop app does, without waiting for the answer. */
const ask = (viaGate) =>
  page.evaluate(async (gate) => {
    const req = await import("/src/ui/common/fileDialogRequest.ts");
    const run = () => req.requestFilePath({ mode: "save", title: "Save As", defaultName: "license.md", formats: [] });
    window.__saveCopy = { answered: false, path: undefined, listening: req.fileDialogAvailable() };
    const p = gate ? (await import("/src/ui/gateFileChooser.tsx")).withFileChooser(run) : run();
    void p.then((path) => Object.assign(window.__saveCopy, { answered: true, path }));
    return window.__saveCopy.listening;
  }, viaGate);
const answer = () => page.evaluate(() => window.__saveCopy);

/* ── from Help ▸ License… ───────────────────────────────────────────────────── */

await page.getByRole("button", { name: "Help", exact: true }).click();
await page.waitForTimeout(400);
await page.locator(".menu-item").filter({ has: page.locator(".menu-label", { hasText: /^License…$/ }) }).first().click();
await page.locator(".lic-card").first().waitFor({ state: "visible", timeout: 10_000 });
const helpOpen = await page.evaluate(() => ({ dialogs: document.querySelectorAll(".lic-overlay.lic-help").length, save: [...document.querySelectorAll(".lic-card button")].filter((b) => /Save a copy/.test(b.textContent)).length }));
d.check(helpOpen.dialogs === 1 && helpOpen.save === 1, `fixture: the licence is open from Help, with its Save a copy button (${JSON.stringify(helpOpen)})`);

const listening = await ask(false);
await page.waitForTimeout(600);
const overHelp = await stack();
d.check(listening === true, "fixture: the application's own chooser is the one listening (this page shares its module)");
d.check(overHelp.chooser && overHelp.title === "Save As" && overHelp.name === "license.md", `the chooser opens for the save, holding the suggested name (${JSON.stringify(overHelp)})`);
// ⚠ Asked of the PAGE, not worked out from the two z-indexes — which say the opposite (the
// agreement's 9999 is inside the menu bar's layer, and means nothing against the chooser's 100).
d.check(overHelp.onTop === "chooser", `⛔ from Help, the chooser is ON TOP of the licence dialog — what is at its centre is the chooser (on top: ${overHelp.onTop})`);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const afterHelp = await page.evaluate(() => ({ chooser: document.querySelectorAll(".filedlg").length, dialogs: document.querySelectorAll(".lic-overlay.lic-help").length }));
const cancelled = await answer();
d.check(afterHelp.chooser === 0 && afterHelp.dialogs === 1 && cancelled.answered && cancelled.path === null, `Escape closes the CHOOSER and leaves the licence open — a cancel, not a save (${JSON.stringify({ ...afterHelp, ...cancelled })})`);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

/* ── on first run: NOTHING is drawn over the application (open from 0.7.5) ──────── */

// A machine that has never run Redline: storage cleared, the state the agreement used to appear in.
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.locator(".menubar").first().waitFor({ state: "visible", timeout: 15_000 });
await page.waitForTimeout(500);
const firstRun = await page.evaluate(async () => {
  const req = await import("/src/ui/common/fileDialogRequest.ts");
  return {
    gates: document.querySelectorAll(".lic-overlay").length,
    app: document.querySelectorAll(".menubar").length,
    listening: req.fileDialogAvailable(),
  };
});
d.check(
  firstRun.gates === 0 && firstRun.app === 1 && firstRun.listening === true,
  `⛔ on first run the APPLICATION is up, nothing is drawn over it, and its own chooser is the one listening (${JSON.stringify(firstRun)})`,
);

process.exit(await d.report("Save a copy… — the file chooser is on top of the licence dialog, and first run draws nothing over the application"));
