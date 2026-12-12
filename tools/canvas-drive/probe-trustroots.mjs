/**
 * PROBE — §H6.6's second trust source has a SWITCH, and the switch is wired.
 *
 * ## ⚠⚠⚠ THE DEFECT THIS EXISTS FOR: A SETTING NOBODY COULD REACH
 *
 * `settings.trustSystemRoots` shipped read-by-the-panel and **unreachable**.
 * The setting existed, `verify()` changed its answer with it, `readSignatures`
 * threaded it, and **no user could touch it** — so a firm that only accepts
 * certificates it has vetted had no way to say so.
 *
 * That is the exact shape `state/passwordStore.ts` records at the top of its own
 * file: *"THE ENGINE SIDE HAS BEEN FINISHED AND UNREACHABLE… a test is a caller,
 * so every gate reported the capability healthy."* Same failure, same session,
 * caught only because the owner asked whether the thing had actually been done.
 *
 * ## ⚠⚠ THE ORACLE IS THE STORE, NOT THE CHECKBOX
 *
 * A checkbox that renders, accepts a click and toggles its own `checked`
 * attribute looks identical to a wired one from the outside — React will happily
 * do all three for a control whose `onChange` writes nowhere. So every check
 * below that decides anything reads `useSettingsStore`, and the render is only
 * asserted so a failure can say *which* half broke.
 *
 * ⚠ What this does NOT prove: that a signature's verdict changes. That needs a
 * document signed by a certificate chaining to a system root, which this repo
 * has no fixture for and cannot make. `pdf/verify.rs`'s
 * `a_verdict_names_the_source_that_vouched_and_explicit_wins_a_tie` is where
 * that half is measured, against real anchors with no browser in the way.
 * **Two instruments, two different questions.**
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-trustroots.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

/** The setting as the STORE holds it — the only thing worth asserting on. */
const stored = () =>
  page.evaluate(async () => {
    const m = await import("/src/state/settingsStore.ts");
    return m.useSettingsStore.getState().settings.trustSystemRoots;
  });

/* ⚠ THE CONTROL. Every "it changed" below is meaningless without knowing what
   it started at, and the default is part of the decision: ON, because off makes
   every commercial certificate read "identity unknown". */
const before = await stored();
d.check(before === true, `THE CONTROL — it defaults to ON (${before})`);

/* ── Settings ▸ Tools ▸ Signature ─────────────────────────────────────────── */

// ⚠ `Settings…` is the LAST item of the FILE menu, not Edit — the same thing
// `probe-shortcuts.mjs` records having guessed wrong and lost 30s to.
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.locator(".menu-dropdown .menu-item", { hasText: "Settings" }).first().click();
await page.waitForTimeout(700);

/**
 * ⚠⚠ **TWO LEVELS, AND THE FIRST VERSION OF THIS PROBE MISSED ONE.** Settings
 * opens on the GENERAL group, whose subtabs are General · Profiles · Shortcuts ·
 * Updates · Licence · About — no Signature anywhere. `Signature` lives under the
 * **Tools** group (`SETTINGS_GROUPS`), so the group tab has to be clicked first.
 * The probe reported the section missing and it was simply on another page.
 */
const grouped = await page.evaluate(() => {
  const g = [...document.querySelectorAll("nav.tabbar-v button.tab")].find(
    (x) => (x.textContent || "").trim() === "Tools",
  );
  if (!g) return { found: false, groups: [...document.querySelectorAll("nav.tabbar-v button.tab")].map((t) => t.textContent.trim()) };
  g.click();
  return { found: true, groups: [] };
});
d.check(grouped.found, `Settings offers a Tools group (${(grouped.groups || []).join(" · ")})`);
await page.waitForTimeout(500);

const opened = await page.evaluate(() => {
  const tab = [...document.querySelectorAll("button.subtab")].find(
    (x) => (x.textContent || "").trim() === "Signature",
  );
  if (!tab) {
    return { found: false, tabs: [...document.querySelectorAll("button.subtab")].map((t) => t.textContent.trim()) };
  }
  tab.click();
  return { found: true, tabs: [] };
});
d.check(opened.found, `Settings offers a Signature section (${(opened.tabs || []).join(" · ")})`);

const box = page.locator('label.frow:has-text("root certificates") input[type="checkbox"]').first();
d.check((await box.count()) > 0, "the trust-roots checkbox is on that page");
d.check(await box.isChecked(), "…and it shows the setting's real value, not a hardcoded default");

/* ── ⚠⚠ THE ORACLE: clicking it reaches the STORE ─────────────────────────── */

await box.click();
await page.waitForTimeout(500);
const afterOff = await stored();
d.check(
  afterOff === false,
  `⚠⚠ THE ORACLE — turning it off reached the settings store (${before} → ${afterOff})`,
);

/* ⚠ And BACK ON, because a one-way switch is the bug `id.untrust` was: a
   control that can only widen is not a control. */
await box.click();
await page.waitForTimeout(500);
const afterOn = await stored();
/**
 * ⚠⚠ **ASSERTED AS A TRANSITION, NOT AS A VALUE — because it passed while the
 * control was broken.** Driven with the `onChange` writing nowhere, the store
 * never moved and this check read `true → true` and went GREEN: "it is on" is
 * satisfied by a switch that never turned off in the first place. Only the pair
 * distinguishes a working toggle from an inert one.
 */
d.check(
  afterOff === false && afterOn === true,
  `…and back on again — a real round trip, not a value that never moved (${before} → ${afterOff} → ${afterOn})`,
);

/* ── the sentence beside it, which is half the feature ────────────────────── */

/**
 * ⚠ Asserted because the words are load-bearing, not decoration. The OS store
 * is a TLS root program — its CAs were audited to vouch for web servers, which
 * is why Adobe keeps a separate list for documents. A toggle that offered this
 * without saying so would be asking the user a question they cannot answer.
 */
const blurb = await page.evaluate(() => {
  const l = [...document.querySelectorAll("label.frow")].find((x) =>
    /root certificates/i.test(x.textContent || ""),
  );
  return (l?.parentElement?.innerText ?? "").replace(/\s+/g, " ");
});
d.check(/web-server trust list/i.test(blurb), `…and it says WHAT those roots vouch for (${JSON.stringify(blurb.slice(0, 140))})`);
d.check(/which source vouched/i.test(blurb), "…and that the panel names the source per signature");

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§H6.6 — the system-roots switch is reachable and wired"));
