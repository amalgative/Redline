/**
 * PROBE — **the Help menu, and that a failed launch SAYS SO.**
 *
 * ## ⚠⚠⚠ THE DEFECT, AND IT CAME FROM A SIBLING REPO
 *
 * `licensing/ui/HelpDialogs.tsx`'s four helpers are `: void` and
 * `void host.openMail(…)` — **a discarded promise**. `openExternal`/`openMail`
 * are `Promise<void>` and ours awaits a Tauri `invoke`, which rejects when the
 * desktop has no handler. Measured 2026-09-05: each returns `undefined` and
 * leaves an **unhandled rejection**, and `MenuBar`'s bare `item.action()` says
 * nothing — the menu closes and no window opens.
 *
 * ▶ Found by the **Amalgative Draft** session, which ran its 298 registered
 * commands headless and watched four unhandled rejections while its command
 * line said *"Opening…"*. ⚠ Draft's symptom was a FALSE SUCCESS; ours was a
 * SILENT NO-OP. Same cause, different lie.
 *
 * ⛔ The vendored file is not edited — `licensingDrift.test.ts` enforces it — so
 * `MenuBar` fixes its own call sites through `launchExternal`.
 *
 * ## ⚠⚠ THIS DRIVES THE FAILURE, it does not merely check the menu exists
 *
 * The host's `openExternal` is replaced with one that rejects, and the probe
 * asserts the app SAYS SO. A probe that only listed the menu items would pass
 * against the original swallow, which is what made this survive.
 *
 *   node tools/canvas-drive/probe-helpmenu.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";
const d = await open();
const page = d.page;

const openHelp = async () => {
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await page.waitForTimeout(400);
};

await openHelp();
const items = await page.locator(".menu-dropdown .menu-item .menu-label").allTextContents();
d.check(items.length >= 7, `the Help menu lists its items (${items.length}: ${items.join(" · ")})`);
for (const want of ["Documentation…", "Report an Issue…", "Request a Feature…", "Support Development…"]) {
  d.check(items.includes(want), `…including ${want}`);
}
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

/*
 * ⚠⚠ Replace the HOST's launcher, not the menu's handler. The bug lived in what
 * the helpers did with the promise, so the fault has to be injected where the
 * promise comes from — patching anything closer to the menu would test the
 * probe's own stub.
 */
const patched = await page.evaluate(async () => {
  const { redlineHost } = await import("/src/licensing/redlineHost.ts");
  if (!redlineHost) return false;
  redlineHost.openExternal = () => Promise.reject(new Error("no default handler for this URL scheme"));
  redlineHost.openMail = () => Promise.reject(new Error("no mail client configured"));
  return true;
});
d.check(patched, "the licence host's launchers were replaced with failing ones");

await openHelp();
const doc = page
  .locator(".menu-dropdown .menu-item")
  .filter({ has: page.getByText("Documentation…", { exact: true }) })
  .first();
d.check(await doc.isVisible(), "Documentation… is choosable");
await doc.click();
await page.waitForTimeout(1200);

/*
 * ⚠ The app's own notice, read off the page. Before the fix this was EMPTY and
 * the console carried an unhandled rejection instead — a user staring at a menu
 * that closed and did nothing.
 */
/*
 * ⚠⚠ Read from `.menubar-error`, which is ALSO where a notice lands — the class
 * is shared and `MenuBar` says so beside it (`.menubar-notice` only re-colours
 * it). The first version of this probe looked for `.notice`/`[role=status]`,
 * found the unrelated "sample.pdf opened" toast, and reported a working fix as
 * broken while `d.error()` was carrying the very message it wanted.
 */
const notice = await d.error();
d.check(
  /could not open/i.test(notice),
  `⚠⚠ A FAILED LAUNCH IS REPORTED — not a silent no-op (${JSON.stringify(notice.slice(0, 120))})`,
);
d.check(
  /no default handler/i.test(notice),
  `…and it carries the REASON, which is what tells a user it is their machine (${JSON.stringify(notice.slice(0, 120))})`,
);

/*
 * ⚠ The usual trailing "no error banner" check is INVERTED here: this probe
 * deliberately caused one, so its absence would mean the fix did nothing. What
 * is checked instead is that the message can be DISMISSED — a banner a user
 * cannot clear is its own defect.
 */
await d.dismissError();
d.check(!(await d.error()), `…and the message can be dismissed (${await d.error()})`);
process.exit(await d.report("the Help menu — a failed launch says so"));
