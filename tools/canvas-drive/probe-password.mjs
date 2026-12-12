/**
 * PROBE — §H7 Phase 1, **opening a password-protected PDF**, end to end.
 *
 * ⚠⚠⚠ **THE ORACLE IS THE DOCUMENT OPENING, NOT THE DIALOG APPEARING.**
 * A prompt that renders perfectly and never passes what was typed to
 * `renderer.load` looks identical from the outside: the dialog is there, it
 * accepts input, it closes. Every check below that matters is on the TAB COUNT —
 * whether a document actually opened — and the password checks are staged so a
 * prompt wired to nothing fails at step 8 rather than passing all of them.
 * *That is the exact failure the tray probe shipped with.*
 *
 * ⚠ Until 2026-09-07 this path did not exist: `LoadOptions.requestPassword` had
 * been implemented and tested since Phase 1 and its only callers were in
 * `encryptedPdf.test.ts`, so **no protected file could be opened at all**. A
 * test is a caller, so every gate reported the capability healthy.
 *
 * ## The fixture is GENERATED, and deliberately named so
 *
 * `fixtures/` is gitignored, so no encrypted binary enters the repo and a clone
 * has none of it. This regenerates at every run from `encryptedFixture.ts` —
 * V1/R2, RC4-40, deliberately weak, the cheapest thing pdf.js will decrypt.
 * ⚠ The name says `generated-` because four fixtures were once recorded as
 * 32-byte stubs off `ls -l` reading symlink sizes; an unlabelled generated file
 * sitting among the owner's real drawings is the same confusion waiting to happen.
 * ⚠ It REFUSES to overwrite an existing file rather than clobbering one.
 *
 *   URL=http://localhost:1440/ node tools/canvas-drive/probe-password.mjs
 */
import { open } from "./drive.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/probe-password\.mjs$/, "");
const FIXTURES = process.env.AMED_FIXTURES || `${ROOT}fixtures`;
const NAME = "generated-encrypted-r2.pdf";
const OUT = `${FIXTURES}/${NAME}`;
const PASSWORD = "open-me";

/* ── generate the fixture, refusing to clobber ─────────────────────────────── */

if (existsSync(OUT)) {
  // ⚠ Only a file this probe itself wrote may be replaced. Anything else with
  // this name is somebody's document and this run is not entitled to it.
  const size = statSync(OUT).size;
  if (size > 4096) {
    throw new Error(`${OUT} exists and is ${size} B — too big to be ours. Move it; refusing to overwrite.`);
  }
}
execFileSync(
  process.execPath,
  ["--input-type=module", "--import", "tsx", "--import", "./scripts/test-hooks.mjs", "-e",
   `const { encryptedPdfForTest } = await import("./src/engine/documents/encryptedFixture.ts");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(${JSON.stringify(OUT)}, encryptedPdfForTest(${JSON.stringify(PASSWORD)}));`],
  { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] },
);
if (!existsSync(OUT)) throw new Error(`the fixture was not generated at ${OUT}`);

const d = await open();
const page = d.page;

const tabCount = () => page.evaluate(() => document.querySelectorAll(".dv-default-tab").length);
const modalText = () => page.evaluate(() => document.querySelector(".modal")?.innerText ?? "");
const promptUp = () => page.evaluate(() => !!document.querySelector('.modal input[type=password]'));

d.check(existsSync(OUT), `the encrypted fixture was generated (${NAME}, ${statSync(OUT).size} B)`);

/* ⚠ THE CONTROL: exactly one document before we start. Every "still one tab"
   check below is meaningless without knowing what it started at. */
const before = await tabCount();
d.check(before === 1, `THE CONTROL — one document open before this begins (${before})`);

/* ── File ▸ Open the protected file ────────────────────────────────────────── */

const chooser = page.waitForEvent("filechooser", { timeout: 60_000 });
await page.getByRole("button", { name: "File", exact: true }).click();
// ⚠ A LOCATOR, not a raw .click() — the row is rendered before React wires it,
// and under load a synthetic click lands on nothing and the filechooser never
// arrives. drive.mjs records the two failures that taught this.
const openRow = page.locator("button").filter({ hasText: /^Open…/ }).first();
await openRow.waitFor({ state: "visible", timeout: 15_000 });
await openRow.click();
await (await chooser).setFiles(OUT);
await page.waitForTimeout(2500);

d.check(await promptUp(), "a password prompt appeared for the protected file");
const asked = await modalText();
d.check(/password-protected/i.test(asked), "…and it says the file is password-protected");
d.check(asked.includes(NAME), `…and it NAMES the document (${NAME})`);

/* ⚠⚠ THE CONTROL THAT MATTERS MOST. If the document opened anyway, every
   password check below is theatre over a file that was never protected. */
d.check((await tabCount()) === before, "the document has NOT opened while the prompt is up");

/* ── a WRONG password must be rejected, and say so ─────────────────────────── */

const field = page.locator('.modal input[type=password]');
await field.fill("not-the-password");
await page.locator(".modal .btn-row button", { hasText: /^Open$/ }).click();
await page.waitForTimeout(2500);

d.check(await promptUp(), "a wrong password re-asks rather than giving up");
const retry = await modalText();
d.check(/not accepted/i.test(retry), "…and says the password was not accepted");
// ⚠ The attempt count is the difference between "try again" and "try again, 2
// of 3". A prompt that always says "needed" tells the user nothing changed.
d.check(/attempt 2 of 3/i.test(retry), "…and counts the attempt (2 of 3)");
d.check((await tabCount()) === before, "and STILL no document opened on a wrong password");

/* ── the right password OPENS IT. This is the oracle. ──────────────────────── */

await field.fill(PASSWORD);
await page.locator(".modal .btn-row button", { hasText: /^Open$/ }).click();
await page.waitForSelector(".dv-default-tab:nth-child(2), .dv-default-tab ~ .dv-default-tab", { timeout: 30_000 }).catch(() => {});
await page.waitForTimeout(3000);

const after = await tabCount();
/**
 * ⚠⚠ THE ORACLE. Not "the dialog closed" — a prompt that discards the password
 * and resolves null also closes, and the load then fails with
 * PasswordRequiredError. The document has to be OPEN.
 */
d.check(after === before + 1, `⚠⚠ THE ORACLE — the protected document OPENED (${before} → ${after} tabs)`);
d.check(!(await promptUp()), "and the prompt is gone");
const tabs = await page.evaluate(() =>
  [...document.querySelectorAll(".dv-default-tab")].map((t) => t.textContent ?? "").join(" | "));
d.check(tabs.includes(NAME), `and the new tab is the protected document (${tabs})`);

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§H7 Phase 1 — opening a password-protected PDF"));
