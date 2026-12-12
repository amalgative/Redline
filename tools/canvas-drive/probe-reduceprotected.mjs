/**
 * PROBE — Reduce File Size on a PASSWORD-PROTECTED document: refused by name,
 * and pdf-lib's own advice never reaches the user.
 *
 * ⚠⚠⚠ **THIS PROBE WAS MEASURED AS VACUOUS ON THE MORNING OF 2026-09-07 AND
 * BECAME WRITABLE THAT AFTERNOON, BECAUSE THE FEATURE UNDERNEATH IT LANDED.**
 * It could not be written before: `OptimizeDialog` takes its bytes from
 * `docRegistry`, a document only enters `docRegistry` if `renderer.load`
 * succeeds, and **no protected file could be opened at all** — there was no
 * password prompt anywhere in `src/ui`. All 13 fixtures load in pdf.js AND
 * pdf-lib, so no reachable input made the dialog show an error either. An
 * assertion that the user never sees `ignoreEncryption` would have run over a
 * dialog that never showed anything, and passed for that reason.
 * ▶ §H7's password flow made the path driveable. *The arc is the point: a probe
 * that cannot fail is not worth writing, and the honest move was to say so and
 * come back when it could.*
 *
 * ## What it defends, and it is NOT what the brief expected
 *
 * ⚠⚠ **The two error sites in that dialog have DIFFERENT status, measured:**
 * - `analyzeDocument` — the dialog's ANALYSE path — is **NOT** guarded in the
 *   engine. On a protected document it throws pdf-lib's own sentence:
 *   *"…You can use `PDFDocument.load(..., { ignoreEncryption: true })` if you
 *   wish to load the document anyways."* — advice which, followed, produces a
 *   non-empty file of plausible size whose pages are noise. **The dialog's
 *   `describeWriteFailure` filter is the ONLY thing between that and the user.**
 * - `reduceFileSize` — the RUN path — IS guarded in the engine and throws the
 *   stated reason itself, so the filter there is defence in depth.
 * ▶ The defect was reported against the run path. **The live leak is the other
 *   one**, which is why both sites were filtered rather than the one named.
 *
 * ## The oracle
 *
 * Not "an error appeared". The checks are: the operation is REFUSED, no output
 * is offered, the user is told the real reason, and the string
 * `ignoreEncryption` is NEVER on screen.
 * ⚠ `/password-protected/i` is asserted rather than the full sentence, on
 * purpose: `ENCRYPTED_SKIP_REASON` was reworded on 2026-09-07 and that fragment
 * is the part that survives a reword by design. Pinning the whole sentence
 * would make this probe fail on an editorial change and pass on a real one.
 *
 *   URL=http://localhost:1441/ node tools/canvas-drive/probe-reduceprotected.mjs
 */
import { open } from "./drive.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/probe-reduceprotected\.mjs$/, "");
const FIXTURES = process.env.AMED_FIXTURES || `${ROOT}fixtures`;
const NAME = "generated-encrypted-r2.pdf";
const OUT = `${FIXTURES}/${NAME}`;
const PASSWORD = "open-me";

if (existsSync(OUT) && statSync(OUT).size > 4096) {
  throw new Error(`${OUT} exists and is ${statSync(OUT).size} B — too big to be ours. Move it; refusing to overwrite.`);
}
execFileSync(
  process.execPath,
  ["--input-type=module", "--import", "tsx", "--import", "./scripts/test-hooks.mjs", "-e",
   `const { encryptedPdfForTest } = await import("./src/engine/documents/encryptedFixture.ts");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(${JSON.stringify(OUT)}, encryptedPdfForTest(${JSON.stringify(PASSWORD)}));`],
  { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] },
);

const d = await open();
const page = d.page;

const modalOpen = () => page.evaluate(() => !!document.querySelector(".modal"));
const modalText = () => page.evaluate(() => document.querySelector(".modal")?.innerText ?? "");
const errorText = () => page.evaluate(() => document.querySelector(".modal .hint.warn")?.textContent ?? "");
const rowCount = () => page.evaluate(() => document.querySelectorAll(".opt-row").length);
const saveOffered = () =>
  page.evaluate(() => [...document.querySelectorAll(".modal-foot button")].some((b) => /Save As/i.test(b.textContent ?? "")));

/** Document ▸ <label>, by the row's own TEXT — the row renders its shortcut into the accessible name. */
async function documentMenu(label) {
  await page.getByRole("button", { name: "Document", exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.locator("button", { hasText: new RegExp("^" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first();
  if (!(await item.isVisible().catch(() => false))) return false;
  await item.click();
  await page.waitForTimeout(900);
  return true;
}

const closeModal = async () => {
  const b = page.locator(".modal-foot button", { hasText: /^(Cancel|Close)$/ }).first();
  if (await b.count()) await b.click();
  await page.waitForTimeout(600);
};

/* ══ THE CONTROL — the same dialog on an UNPROTECTED document ═══════════════
   ⚠⚠ Without this, "an error appeared for the protected file" cannot be
   attributed to the protection: a dialog that errors on EVERYTHING would pass
   every check below. This proves the dialog reaches a clean, error-free state
   on the very fixture the suite uses everywhere else. */

d.check(await documentMenu("Reduce File Size…"), "Document ▸ Reduce File Size… exists and was clicked");
await page.locator(".opt-row").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
const controlRows = await rowCount();
const controlErr = await errorText();
d.check(controlRows > 0, `THE CONTROL — on sample.pdf it analyses and offers ${controlRows} candidate row(s)`);
d.check(controlErr === "", `THE CONTROL — and shows NO error (${JSON.stringify(controlErr)})`);
await closeModal();

/* ══ open the protected document (only possible since §H7's password flow) ══ */

const chooser = page.waitForEvent("filechooser", { timeout: 60_000 });
await page.getByRole("button", { name: "File", exact: true }).click();
const openRow = page.locator("button").filter({ hasText: /^Open…/ }).first();
await openRow.waitFor({ state: "visible", timeout: 15_000 });
await openRow.click();
await (await chooser).setFiles(OUT);
await page.waitForTimeout(2500);

const field = page.locator('.modal input[type=password]');
await field.waitFor({ state: "visible", timeout: 20_000 });
await field.fill(PASSWORD);
await page.locator(".modal .btn-row button", { hasText: /^Open$/ }).click();
await page.waitForTimeout(4000);

const tabs = await page.evaluate(() =>
  [...document.querySelectorAll(".dv-default-tab")].map((t) => t.textContent ?? "").join(" | "));
d.check(tabs.includes(NAME), `the protected document is open and active (${tabs})`);

/* ══ THE SUBJECT — Reduce File Size on the protected document ═══════════════ */

d.check(await documentMenu("Reduce File Size…"), "Document ▸ Reduce File Size… opens for the protected document");
await page.waitForTimeout(6000); // the analyse path runs and rejects
d.check(await modalOpen(), "the dialog is open");

const shown = await errorText();
const whole = await modalText();

/* ⚠⚠ THE ORACLE, and it is the ABSENCE that matters most. */
d.check(
  !whole.includes("ignoreEncryption"),
  `⚠⚠ THE ORACLE — the user is NEVER shown "ignoreEncryption" (modal says: ${JSON.stringify(shown.slice(0, 90))})`,
);
d.check(/password-protected/i.test(shown), "…and IS told the real reason: password-protected");
d.check(shown !== "", "…the reason is actually rendered, not an empty error region");

/* ⚠ Refused, and nothing offered to save — "the document was not mangled".
   A run that produced output from an encrypted input is the silent-corruption
   defect this whole thread began with. */
d.check((await rowCount()) === 0, `no optimisation candidates were offered (${await rowCount()})`);
d.check(!(await saveOffered()), "and no output is offered to save");

await closeModal();

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("Reduce File Size refuses a protected document, and pdf-lib's advice never reaches the user"));
