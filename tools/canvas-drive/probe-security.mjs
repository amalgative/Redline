/**
 * PROBE — Automate ▸ Security…, driven end to end.
 *
 * ## ⚠⚠⚠ THE ORACLE IS THE OUTPUT BYTES, NOT THE DIALOG
 *
 * A Protect button that closed its dialog and wrote an unencrypted file passes
 * every presence-shaped check. So this drives the real menu, fills the real
 * form, intercepts the produced bytes, and asks **pdf.js in THIS process**:
 * is `/Encrypt` there, do the permissions read back as the ones ticked, and does
 * the file open the way the chosen password shape says it should.
 *
 * ⚠ pdf.js runs here in Node — a different instrument from the one the app
 * renders with. Asking the app whether the app encrypted something would be one
 * instrument pointed at itself.
 *
 * ## ⚠⚠ NO HOST PATCH, AND THAT IS A MEASURED DIFFERENCE FROM `probe-tray`
 *
 * `encryptPdfBytes` is pure TypeScript over pdf-lib — no `invoke`, nothing that
 * degrades when `hasTauri()` is false. The tray needed `printHost` because its
 * data came from CUPS through IPC; this is computed in the page. The only seam
 * is the SAVE, and the browser build already downloads through
 * `URL.createObjectURL`.
 *
 * ⚠ `pickSavePdf` returns the DEFAULT NAME in a browser build rather than null,
 * so the save proceeds without a picker. That is the first thing this probe
 * meets and it has never been driven before.
 *
 *   node tools/canvas-drive/probe-security.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const d = await open({ sample: "sample.pdf" });
const page = d.page;

await page.evaluate(() => {
  window.__saved = null;
  const real = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => { window.__saved = blob; return real(blob); };
});

/** Open a top-level menu and click down to a leaf. Parents are HOVERED. */
async function menu(top, ...items) {
  await page.getByRole("button", { name: top, exact: true }).click();
  for (let i = 0; i < items.length; i++) {
    /* ⚠ Accessible names carry a chevron on parents, a shortcut on leaves that
       have one, and a leading ✓ when checked — all three cost this harness a
       first-contact failure earlier today. */
    const row = page.getByRole("menuitem", { name: new RegExp(`^✓?\\s*${items[i]}\\s*(▸)?(\\s+\\S+)?$`) }).first();
    if (i < items.length - 1) await row.hover();
    else await row.click();
  }
}

/** The saved blob, as bytes in Node. */
async function savedBytes() {
  const arr = await page.evaluate(async () => {
    if (!window.__saved) return null;
    return Array.from(new Uint8Array(await window.__saved.arrayBuffer()));
  });
  return Array.isArray(arr) && arr.length ? new Uint8Array(arr) : null;
}

/**
 * Fill a field and PROVE the value stuck.
 *
 * ## ⚠⚠⚠ THE RACE THIS EXISTS FOR, MEASURED 2026-09-09
 *
 * `SecurityDialog` clears its fields in a `useEffect` keyed on `open`, which
 * runs **after the first paint**. Playwright's `fill` waits only for the element
 * to be actionable — which it is, as soon as it paints — so a fill that lands
 * between paint and effect is **silently wiped**, `ready` stays false, and
 * Protect is disabled for ever.
 *
 * ▶ This probe threw after 7 checks with *"element is not enabled"*, thirty
 * seconds of it, on a field it had just filled. **It reads exactly like a
 * broken Protect button.**
 *
 * ⚠⚠ **THE PRODUCT IS RIGHT AND MUST NOT BE "FIXED".** That reset is the
 * 2026-09-07 change that stopped document B being protected with document A's
 * password — a security defect, and one this probe's own control caught. The
 * window is a single React commit, so no human can type into it. **The wait
 * belongs in the instrument.**
 *
 * ⚠ A retry rather than a wait-for-empty: the field is already empty on a first
 * open, so "wait until empty" proves nothing about whether the effect has run
 * yet. Re-filling until the value SURVIVES is the only form that cannot be
 * satisfied by the pre-reset state.
 */
async function fillSticky(label, value) {
  const f = page.getByLabel(label);
  for (let i = 0; i < 20; i++) {
    await f.fill(value);
    await page.waitForTimeout(50);
    if ((await f.inputValue()) === value) return true;
  }
  return false;
}

/** Protect the open document with the given shape. */
async function protect({ owner, user, deny = [] }) {
  await page.evaluate(() => { window.__saved = null; });
  await menu("Automate", "Security…");
  d.check(await fillSticky("Owner password", owner), `the owner password stuck (${JSON.stringify(owner)})`);
  if (user) d.check(await fillSticky("Open password", user), "…and so did the open password");
  /* ⚠⚠ EXACT. "Printing" is a SUBSTRING of "High-resolution printing", so a
     loose match resolves to two checkboxes and Playwright refuses under strict
     mode. Measured on first contact — and had it silently taken the first, this
     probe would have been unticking a different permission than it reported. */
  for (const label of deny) await page.getByLabel(label, { exact: true }).uncheck();
  /* ⚠ Asserted rather than waited on: a disabled Protect at this point means the
     owner password did not survive, and a 30-second click timeout names the
     button instead of the cause. */
  const btn = page.getByRole("button", { name: /^Protect$/ });
  d.check(!(await btn.isDisabled()), "Protect is enabled once an owner password is in");
  await btn.click();
  await page.waitForTimeout(1800);
  return savedBytes();
}

/* ── 1 · the door, and the permissions-only shape ─────────────────────────── */

await menu("Automate", "Security…");
await page.getByRole("button", { name: /^Protect$/ }).first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(
  (await page.getByRole("button", { name: /^Protect$/ }).count()) > 0,
  "Automate ▸ Security… opens a dialog with Protect",
);
/* ⚠ The owner password gates the button — it is the only thing that makes /P
   mean anything, so an empty one must not produce a file at all. */
d.check(
  await page.getByRole("button", { name: /^Protect$/ }).isDisabled(),
  "⚠ Protect is DISABLED with no owner password — /P without one protects nothing",
);
d.check((await page.getByLabel("High-resolution printing").count()) > 0, "…and all eight bits are offered, not four");
await page.getByRole("button", { name: /^Cancel$/ }).click();

const permsOnly = await protect({ owner: "owner-secret", user: "", deny: ["Printing"] });
d.check(!!permsOnly, "Protect produced a file");

let doc = null;
if (permsOnly) {
  const text = new TextDecoder("latin1").decode(permsOnly);
  d.check(/\/Encrypt/.test(text), "⚠⚠ the output carries /Encrypt — it is genuinely encrypted");
  /* ⚠⚠⚠ NO PASSWORD PASSED. A permissions-only file must open with no prompt;
     if this throws, the empty-user-password shape is broken. */
  doc = await pdfjs.getDocument({ data: permsOnly.slice() }).promise;
  d.check(true, "⚠⚠ …and it opens with NO password — the permissions-only shape");
  /* ⚠⚠ SPREAD IT. `getPermissions()` returns something ITERABLE but not an
     Array — `flags.includes` is not a function — which is why
     `PdfJsRenderer.ts` does `permissionsFromPdfJs(flags ? [...flags] : null)`
     rather than passing it straight through. Measured here on first contact. */
  const flags = await doc.getPermissions();
  const list = flags ? [...flags] : null;
  const denied = !list || !list.includes(4); // PermissionFlag.PRINT === 4
  d.check(denied, `⚠⚠⚠ THE ORACLE: printing is denied in the OUTPUT, as ticked (flags ${JSON.stringify(list)})`);
  await doc.loadingTask.destroy();
}

/* ── 2 · the CONTROL: a different choice produces a different file ────────── */

/**
 * ⚠⚠ Without this, every check above passes against a build that writes one
 * fixed permission set regardless of the boxes — the checkboxes would be
 * decoration and the oracle would not know.
 */
const allAllowed = await protect({ owner: "owner-secret", user: "" });
if (allAllowed) {
  const doc2 = await pdfjs.getDocument({ data: allAllowed.slice() }).promise;
  const raw2 = await doc2.getPermissions();
  const list2 = raw2 ? [...raw2] : null;
  d.check(
    list2 === null || list2.includes(4),
    `⚠⚠ THE CONTROL: with printing LEFT ON, the output allows it (flags ${JSON.stringify(list2)})`,
  );
  await doc2.loadingTask.destroy();
}

/* ── 3 · a non-empty open password really does demand one ─────────────────── */

const withPw = await protect({ owner: "o", user: "open-me" });
if (withPw) {
  let asked = false;
  try {
    await pdfjs.getDocument({ data: withPw.slice() }).promise;
  } catch (e) {
    asked = /password/i.test(String(e?.name) + String(e?.message));
  }
  d.check(asked, "⚠⚠ a non-empty open password makes the file DEMAND one");
  const ok = await pdfjs.getDocument({ data: withPw.slice(), password: "open-me" }).promise;
  d.check(!!ok, "…and it opens with the password that was typed");
  await ok.loadingTask.destroy();
}

process.exit(await d.report("Automate ▸ Security"));
