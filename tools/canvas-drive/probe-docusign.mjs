/**
 * PROBE — §H6b's DocuSign settings are REACHABLE, and the safe defaults hold.
 *
 * ## ⚠⚠⚠ WHY THIS EXISTS AT ALL
 *
 * Three times in one session this repo shipped an engine that nothing could
 * reach: `passwordStore.ts` (a retry loop whose only caller was a test),
 * `settings.trustSystemRoots` (a setting nothing could write to), and the
 * DocuSign module itself — whose first commit produced `cargo` warnings reading
 * *"function `pkce` is never used"*. **Every gate was green each time.** This
 * probe is the instrument that answers "can a person get to it".
 *
 * ## ⚠⚠ WHAT IT CANNOT TEST, AND WHY THAT IS NOT A GAP TO PAPER OVER
 *
 * It cannot sign in. That needs an integration key from a DocuSign developer
 * account, and §H6b.2 makes creating the account, entering the key and
 * completing consent **the owner's, at their keyboard**. What it CAN test is
 * everything that decides whether a mistake is possible:
 *
 * - the controls exist and write to the store (not to nothing);
 * - **production is OFF by default** — one checkbox between a test and an email
 *   to a client, and both report success;
 * - **Connect refuses without a key**, rather than opening a browser at a URL
 *   with an empty `client_id`;
 * - the three sentences that make the choice answerable are on screen.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-docusign.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

/** The settings as the STORE holds them — the only thing worth asserting on. */
const stored = () =>
  page.evaluate(async () => {
    const m = await import("/src/state/settingsStore.ts");
    const s = m.useSettingsStore.getState().settings;
    return { key: s.docusignIntegrationKey, production: s.docusignProduction };
  });

/* ⚠ THE CONTROL, and the default is part of the decision: production OFF, and
   no key, so nothing can be sent by an app nobody has configured. */
const before = await stored();
d.check(before.production === false, `THE CONTROL — production is OFF by default (${before.production})`);
d.check(before.key === "", `…and there is no integration key until somebody enters one (${JSON.stringify(before.key)})`);

/* ── Settings ▸ Tools ▸ Signature ─────────────────────────────────────────── */

// ⚠ `Settings…` is the LAST item of the FILE menu, not Edit; and Settings opens
// on the GENERAL group, so the Tools group tab comes before the subtab. Both
// were rediscovered the hard way by earlier probes.
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.locator(".menu-dropdown .menu-item", { hasText: "Settings" }).first().click();
await page.waitForTimeout(700);
await page.evaluate(() => {
  [...document.querySelectorAll("nav.tabbar-v button.tab")]
    .find((x) => (x.textContent || "").trim() === "Tools")
    ?.click();
});
await page.waitForTimeout(400);
await page.evaluate(() => {
  [...document.querySelectorAll("button.subtab")]
    .find((x) => (x.textContent || "").trim() === "Signature")
    ?.click();
});
await page.waitForTimeout(600);

const section = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
d.check(/DocuSign/.test(section), "the Signature settings carry a DocuSign section");

/* ── ⚠⚠ THE ORACLE: the controls reach the STORE ──────────────────────────── */

const keyField = page.locator('label.frow:has-text("Integration key") input[type="text"]').first();
d.check((await keyField.count()) > 0, "there is an integration-key field");
await keyField.fill("probe-key-123");
await page.waitForTimeout(400);
const afterKey = await stored();
d.check(
  afterKey.key === "probe-key-123",
  `⚠⚠ THE ORACLE — typing a key reaches the settings store (${JSON.stringify(afterKey.key)})`,
);

const prodBox = page.locator('label.frow:has-text("production account") input[type="checkbox"]').first();
d.check((await prodBox.count()) > 0, "there is a production toggle");
d.check(!(await prodBox.isChecked()), "…and it shows the real value, which is off");
await prodBox.click();
await page.waitForTimeout(400);
const afterProd = await stored();
d.check(
  afterProd.production === true,
  `⚠⚠ turning production on reaches the store too (${before.production} → ${afterProd.production})`,
);
// ⚠ Back off, as a REAL round trip. `probe-trustroots` asserted only the final
// value and went green against a control whose handler wrote nowhere.
await prodBox.click();
await page.waitForTimeout(400);
const backOff = await stored();
d.check(
  afterProd.production === true && backOff.production === false,
  `…and back off — a round trip, not a value that never moved (${before.production} → ${afterProd.production} → ${backOff.production})`,
);

/* ── ⚠⚠⚠ CONNECT REFUSES WITHOUT A KEY ────────────────────────────────────── */

/**
 * A Connect button that opened a browser at a URL with an empty `client_id`
 * would look like a DocuSign outage rather than a missing setting — and the
 * user would go and read DocuSign's status page.
 */
const connect = page.locator(".btn-row button", { hasText: /^(Connect…|Reconnect)$/ }).first();
d.check((await connect.count()) > 0, "there is a Connect button");
const connectTitle = (await connect.getAttribute("title")) ?? "";
d.check(
  (await connect.isDisabled()) && /desktop app/i.test(connectTitle),
  `Connect refuses in browser with desktop-app notice (${JSON.stringify(connectTitle)})`,
);
await keyField.fill("");
await page.waitForTimeout(400);
d.check(
  await connect.isDisabled(),
  "⚠⚠ THE ORACLE — Connect is REFUSED with no integration key, not attempted",
);

/* ── the sentences, which are half the feature ─────────────────────────────── */

const text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
/**
 * ⚠ Asserted because each one prevents a specific, expensive mistake, and none
 * of them is decoration:
 *  - a user who thinks the key is a password will store it like one;
 *  - one checkbox separates a test from an email to a client;
 *  - a connection that vanishes on restart reads as a bug unless it was stated.
 */
d.check(/not a secret/i.test(text), "it says the integration key is NOT a secret");
d.check(/no emails sent/i.test(text), "…and that demo emails nobody");
d.check(/cannot be recalled/i.test(text), "…and that a send cannot be taken back");
d.check(
  /OS keychain \(never exported with settings\)/i.test(text),
  "…and WHERE the credential is kept, and where it is not",
);

/**
 * ⚠⚠ "Use saved connection" exists and refuses safely without a key (and on web, requires desktop).
 */
await keyField.fill("probe-key-123");
await page.waitForTimeout(400);
const restoreBtn = page.locator(".btn-row button", { hasText: /^Use saved connection$/ }).first();
d.check((await restoreBtn.count()) > 0, "there is a Use saved connection button");
const restoreTitle = (await restoreBtn.getAttribute("title")) ?? "";
d.check(
  (await restoreBtn.isDisabled()) && /desktop app/i.test(restoreTitle),
  `⚠⚠ …and explains desktop app is needed in browser (${JSON.stringify(restoreTitle)})`,
);
// ⚠ And refused without a key, like Connect: a restore needs the client ID to
// redeem the stored token, so offering it would produce a failure about
// DocuSign rather than about a missing setting.
await keyField.fill("");
await page.waitForTimeout(400);
d.check(await restoreBtn.isDisabled(), "…and REFUSED with no integration key, for the same reason Connect is");

/* ── the SEND door in the browser — §H6b desktop guard ─────────────────────── */

/**
 * ⚠⚠ **CLOSE SETTINGS PROPERLY.** `Escape` does not close it, and the first
 * version of this probe assumed it did: the `modal-backdrop` stayed up and
 * intercepted every click for 30 s. `SettingsPanel` closes on its own **Done**.
 */
await page.locator(".modal .btn", { hasText: /^Done$/ }).first().click();
await page.waitForTimeout(700);
d.check(
  (await page.evaluate(() => !!document.querySelector(".modal-backdrop"))) === false,
  "Settings closed — a modal left up intercepts every click that follows",
);

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.waitForTimeout(300);
await page.locator(".menu-parent").filter({ has: page.locator(".menu-label", { hasText: /^Signatures$/ }) }).first().hover();
await page.waitForTimeout(350);
const sendItem = page.locator(".menu-submenu .menu-item").filter({ has: page.locator(".menu-label", { hasText: /^Send via DocuSign…$/ }) }).first();
const sendInfo = await sendItem.evaluate((el) => ({
  count: el ? 1 : 0,
  disabled: el.classList.contains("disabled") || el.getAttribute("aria-disabled") === "true",
  title: el.getAttribute("title") ?? "",
})).catch(() => ({ count: 0, disabled: false, title: "" }));
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
d.check(sendInfo.count === 1, "Document ▸ Signatures lists Send via DocuSign…");
d.check(sendInfo.disabled && /desktop app/i.test(sendInfo.title), `…and refuses in the browser with desktop notice (${JSON.stringify(sendInfo.title)})`);

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§H6b — the DocuSign settings are reachable and refuse safely"));
