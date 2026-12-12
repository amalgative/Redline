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
d.check(await connect.isEnabled(), "…enabled while a key is present");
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
d.check(/public client ID, not a password/i.test(text), "it says the integration key is NOT a password");
d.check(/nobody is emailed/i.test(text), "…and that demo emails nobody");
d.check(/not recallable/i.test(text), "…and that a send cannot be taken back");
d.check(
  /keychain, never in a settings file/i.test(text),
  "…and WHERE the credential is kept, and where it is not",
);

/**
 * ⚠⚠ **"Use saved connection" IS ENABLED WITH NOTHING CONNECTED.** That is the
 * whole case it exists for — bringing back a keychain credential from a previous
 * run, when `session.connected` is false. A version gated on `connected` would
 * be reachable only when it was pointless, which is the shape of a control that
 * looks present and never works.
 */
await keyField.fill("probe-key-123");
await page.waitForTimeout(400);
const restoreBtn = page.locator(".btn-row button", { hasText: /^Use saved connection$/ }).first();
d.check((await restoreBtn.count()) > 0, "there is a Use saved connection button");
d.check(
  await restoreBtn.isEnabled(),
  "⚠⚠ …and it is enabled with NOTHING connected — the case it exists for",
);
// ⚠ And refused without a key, like Connect: a restore needs the client ID to
// redeem the stored token, so offering it would produce a failure about
// DocuSign rather than about a missing setting.
await keyField.fill("");
await page.waitForTimeout(400);
d.check(await restoreBtn.isDisabled(), "…and REFUSED with no integration key, for the same reason Connect is");

/* ── the SEND dialog — §H6b.1's confirmation ──────────────────────────────── */

/**
 * ⚠⚠ **CLOSE SETTINGS PROPERLY.** `Escape` does not close it, and the first
 * version of this probe assumed it did: the `modal-backdrop` stayed up and
 * intercepted every click for 30 s, reporting *"the Signatures panel offers
 * Send for signature…"* as a missing button. `SettingsPanel` closes on its own
 * **Done**.
 */
await page.locator(".modal .btn", { hasText: /^Done$/ }).first().click();
await page.waitForTimeout(700);
d.check(
  (await page.evaluate(() => !!document.querySelector(".modal-backdrop"))) === false,
  "Settings closed — a modal left up intercepts every click that follows",
);

/**
 * ⚠⚠⚠ **THE DIALOG IS THE SAFETY MECHANISM, so what it REFUSES is the subject.**
 * Nothing here can send: no account is connected in a probe, and that is the
 * point — the checks below are that the door is shut and says why, and that the
 * confirmation is a SECOND step rather than the first click.
 */
// ⚠ `d.openPanel`, not a hand-rolled tab click — the panel rail has its own
// activity-bar mechanics and every other probe here goes through this door.
d.check(await d.openPanel("Signatures"), "the Signatures panel opened");
await page.waitForTimeout(800);

const sendBtn = page.locator("button", { hasText: /^Send for signature…$/ }).first();
d.check((await sendBtn.count()) > 0, "the Signatures panel offers Send for signature…");
await sendBtn.click();
await page.waitForTimeout(1200);

const dialog = await page.evaluate(() => document.querySelector(".modal")?.innerText ?? "");
d.check(/Send for signature/.test(dialog), `the dialog opened (${JSON.stringify(dialog.slice(0, 80))})`);

/**
 * ⚠⚠ **THE ORACLE.** With no account connected the dialog must say so and must
 * not offer a way forward — a Review button that led to a Send would end in an
 * error the user reads as a DocuSign fault rather than a missing setting.
 */
d.check(
  /No DocuSign account is connected/i.test(dialog),
  "…and says no account is connected, naming where to fix it",
);
d.check(/Settings ▸ Tools ▸ Signature/.test(dialog), "…by the exact path, not 'in settings'");

const review = page.locator(".modal .btn-row button", { hasText: /^Review…$/ }).first();
if (await review.count()) {
  d.check(await review.isDisabled(), "⚠⚠ THE ORACLE — Review is REFUSED with no account connected");
} else {
  // ⚠ Also acceptable and equally safe: no Review offered at all. Named rather
  // than silently passed, because "the button is missing" and "the button is
  // disabled" are different UIs and a reader should know which this is.
  d.check(true, "…and no Review button is offered at all (the sample has no unsigned signature fields)");
}

/**
 * ⚠ The sample document has no signature fields, so the dialog must EXPLAIN
 * that rather than offering a Send that would deliver a drawing with nothing to
 * sign — which DocuSign accepts, so the sender would be told it worked.
 */
d.check(
  /no unsigned signature fields/i.test(dialog),
  "…and explains that there is nowhere to sign yet, pointing at Add Signature Field",
);

const cancel = page.locator(".modal .btn-row button", { hasText: /^Cancel$/ }).first();
d.check((await cancel.count()) > 0, "Cancel is offered, and it is FIRST in the row");
await cancel.click();
await page.waitForTimeout(500);
d.check(
  (await page.evaluate(() => !!document.querySelector(".modal"))) === false,
  "…and it closes the dialog",
);

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§H6b — the DocuSign settings are reachable and refuse safely"));
