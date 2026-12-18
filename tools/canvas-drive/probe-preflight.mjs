/**
 * PROBE — §H9.3 **Preflight**, through Document ▸ Preflight… in the live app.
 *
 * ⚠⚠⚠ **THE FEATURE WAS FINISHED AND THERE WAS NO WAY IN.** Measured 2026-09-02,
 * the verification engine's ONLY caller was
 * `conductor.register({ name: "preflight.check" })` — the AI action registry.
 * No menu item, no command, no panel, no dialog, no tool row; and the browser
 * build has no AI transport by design, so **a user without an API key could not
 * run it at all**. §138's shape, and the owner ruled the same way. **The route this
 * probe drives is the thing that was missing**, which is why the first check
 * matters more than it looks.
 *
 * ## What this can see that the unit tests cannot
 *
 * `rules.ts` is bytes-in-report-out and is unit-tested hard, including against
 * FHES. What no unit test reaches:
 *
 * - that the menu row exists and reaches the dialog at all;
 * - that **`notChecked` is ON SCREEN**. The module's own header calls a report
 *   that prints its failures loudly and its blind spots elsewhere dishonest, and
 *   a returned array nobody renders is exactly that;
 * - that changing the standard **clears the stale report**, so a findings list
 *   never sits under a dropdown it is not about;
 * - that there is no Fix and no Save As. §H9.3 asks for *"a report, not a
 *   conversion"*, and the guard is what the footer offers.
 *
 * ⚠ Measured on `sample.pdf` 2026-09-02: **3 failures and 2 checks not run**,
 * the same for all three standards — so the standards are told apart by the
 * SUMMARY LINE, which names the standard, and not by their findings. A probe
 * that expected different findings per standard would be asserting something
 * this fixture cannot show.
 *
 *   node tools/canvas-drive/probe-preflight.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

const modalOpen = () => page.evaluate(() => !!document.querySelector(".modal"));
const modalText = () => page.evaluate(() => document.querySelector(".modal")?.innerText ?? "");
const resultText = () =>
  page.evaluate(() => document.querySelector(".modal .compare-result")?.innerText ?? "");

/** Document ▸ <label>. ⚠ By its own TEXT — a row renders its shortcut into the accessible name. */
async function documentMenu(label) {
  await page.getByRole("button", { name: "Document", exact: true }).click();
  await page.waitForTimeout(300);
  // ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. The raw form clicks
  // whatever matched FIRST in document order, sighted or not, and reports
  // success from having found *an* element — a false defect report on 2026-09-03.
  const __btn = page.locator("button", {
    hasText: new RegExp("^" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  }).first();
  const clicked = await __btn.isVisible().catch(() => false);
  if (clicked) await __btn.click();
  await page.waitForTimeout(900);
  return clicked;
}

/* ── the route, which is the thing that did not exist ─────────────────────── */

d.check(await documentMenu("Preflight…"), "⚠⚠ Document ▸ Preflight… EXISTS — the route a keyless user has");
d.check(await modalOpen(), "…and it opens the dialog");
d.check(/Preflight/.test(await modalText()), "…which is the Preflight dialog, by its own title");

/**
 * ⚠⚠ **REPORT AND STOP, rather than crash on the next locator.** With the menu
 * row taken away — the state this feature was actually in — every check below is
 * meaningless, and letting Playwright time out 30 s later turns a clear finding
 * into a crash. `run-all.mjs` exits 1 either way, but a probe whose failure mode
 * is a timeout cannot be told from a broken harness.
 */
if (!(await modalOpen())) process.exit(await d.report("§H9.3 Preflight — no route to the feature"));

/* ── the standard, and its default ────────────────────────────────────────── */

const select = page.locator('.modal [role="combobox"]').first();
d.check((await select.count()) > 0, "the dialog offers a standard to check against");
const defText = (await select.innerText().catch(() => "")).trim();
await select.click();
await page.waitForTimeout(250);
const options = await page.getByRole("option").allInnerTexts();
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
d.check(options.length === 4, `four standards are offered (${options.join(" · ")})`);
d.check(
  [/PDF\/X/, /PDF\/A/, /PDF\/E/, /PDF\/UA/].every((rx) => options.some((o) => rx.test(o))),
  "…PDF/X, PDF/A, PDF/E and PDF/UA, by name rather than by code",
);
d.check(/PDF\/X-1a/.test(defText),
  "PDF/X-1a is the default, matching the conductor action's own");

/* ⚠ THE CONTROL: nothing to read before Check is pressed. Without it, "a report
   appeared" passes against a dialog that always shows one. */
d.check((await resultText()) === "", "THE CONTROL — no report before Check is pressed");

/* ── the report ───────────────────────────────────────────────────────────── */

/**
 * ⚠ `/^Check( again)?$/`, and the tolerance is load-bearing. The button relabels
 * itself once a report exists, so `/^Check$/` matched nothing the moment a stale
 * report was left on screen — and the mutant that leaves one **timed out here
 * instead of failing the check that is about it**, 30 s later and in the wrong
 * place. The strict matcher made a real finding read as a broken harness.
 */
const checkButton = () => page.locator(".modal-foot button", { hasText: /^Check( again)?$/ }).first();

await checkButton().click();
await page.locator(".modal .compare-result").first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
const report = await resultText();
d.check(!!report, `a report was produced: ${JSON.stringify(report.split("\n")[0] ?? "")}`);
d.check(/PDF\/X-1a/.test(report), "…and its summary names the standard it is about");
d.check(/failure/i.test(report), `…and says how many failures (${JSON.stringify(report.split("\n")[0] ?? "")})`);

/**
 * ⚠⚠ **THE HONEST HALF, AND IT IS THE REASON FOR THE PROBE.** `notChecked` is
 * part of the report; a returned array nobody renders is the Flag mistake in
 * report form. These render as `.opt-absent` rows, the same greying an absent
 * option gets in Reduce File Size.
 */
const skipped = await page.locator(".modal .opt-row.opt-absent").count();
const findings = await page.locator(".modal .opt-row:not(.opt-absent)").count();
d.check(skipped > 0, `the rules this build CANNOT evaluate are on screen (${skipped})`);
d.check(findings > 0, `…beside the ones it can — the control for the greying (${findings})`);
d.check(
  /not checked by this build/i.test(await modalText()),
  "…and each says so in words rather than only by being grey",
);
d.check(
  /not a conformance certificate/i.test(report),
  "⚠⚠ a clean list is NOT called a clean bill of health while rules went unevaluated",
);

/* §34: PDF/UA-1, the one standard whose FINDINGS differ. */

/**
 * ⚠⚠ The note at the top of this file says the standards are told apart by their
 * SUMMARY LINE because their findings are the same. **PDF/UA is the first one where
 * that is no longer true**, and it is the stronger check: `sample.pdf` carries no
 * structure at all — like every fixture in this repo (`docs/SPIKE_A11Y.md` §1) — so a
 * UA report must say so IN THE FINDINGS, not merely in its title.
 */
await select.click();
await page.waitForTimeout(250);
await page.getByRole("option", { name: "PDF/UA-1 (accessibility)" }).first().click();
await page.waitForTimeout(300);
d.check((await resultText()) === "", "⚠ changing to PDF/UA clears the stale report, as the other standards do");
await checkButton().click();
await page.locator(".modal .compare-result").first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
const ua = await resultText();
d.check(/PDF\/UA-1/.test(ua), `the summary names PDF/UA-1 (${JSON.stringify(ua.split("\n")[0] ?? "")})`);
const uaText = await modalText();
d.check(/Not a tagged PDF/i.test(uaText), "⚠⚠ …and the FINDINGS say the document is not tagged — which sample.pdf is not");
d.check(/No document language/i.test(uaText), "…and that it declares no language");
d.check(
  !/No output intent/i.test(uaText),
  "⚠⚠⚠ THE CONTROL — no PDF/A rule appears in a UA report. An output intent is a colour concern; running it here would fail every accessible file",
);
d.check(
  /describes what is actually there/i.test(uaText),
  "⚠⚠ the rules NO checker can judge are named on screen — alt text cannot be verified as true",
);
d.check(/checks not run/i.test(ua), "…and the summary carries the count of what was not evaluated");

/* ── a report never converts: what the footer offers is the guard ─────────── */

const footer = await page.locator(".modal-foot button").allInnerTexts();
d.check(
  footer.length === 2 && /Close|Cancel/.test(footer[0]) && /Check/.test(footer[1]),
  `§H9.3 is a REPORT — the footer offers only closing and re-checking (${footer.join(" · ")})`,
);

/* ── changing the standard must not leave a stale report under it ─────────── */

await select.click();
await page.waitForTimeout(250);
await page.getByRole("option", { name: /PDF\/A-1b/ }).first().click();
await page.waitForTimeout(500);
d.check(
  (await resultText()) === "",
  "⚠⚠ changing the standard CLEARS the report — a findings list must never sit under a dropdown it is not about",
);
await checkButton().click();
await page.locator(".modal .compare-result").first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
const second = await resultText();
d.check(/PDF\/A-1b/.test(second), `re-checking reports against the NEW standard: ${JSON.stringify(second.split("\n")[0] ?? "")}`);

d.check(!(await d.error()), `no error banner (${await d.error()})`);

process.exit(await d.report("§H9.3 Preflight — the route, the report, and its blind spots"));
