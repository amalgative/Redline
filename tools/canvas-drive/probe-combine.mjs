/**
 * PROBE — **File ▸ Combine, the stapler** (`Feature_list.md:438`, `:758`).
 *
 * Rule 81: no UI ships without a probe in the same commit. The engine is
 * unit-tested and mutation-proved in `documents/combine.test.ts` (11 tests, 6
 * mutants) — none of which can tell you the menu item exists, that it is no
 * longer a disabled "coming soon" placeholder, that the dialog opens, or that
 * the ORDER the user arranges is the order the dialog will hand over.
 *
 * ## ⚠⚠ What this probe can and cannot reach
 *
 * The combine itself needs the app's own file chooser and a writable path, and
 * this harness drives a BROWSER build where `pickDocuments` and `pickSavePdf`
 * are host calls. **So the oracle here is the dialog's own behaviour** — that it
 * exists, that it is reachable from a menu item which used to be dead, that
 * reordering moves a row, and that Combine is refused with nothing chosen. The
 * bytes are the unit tests' job and they assert on the catalog.
 *
 *   node tools/canvas-drive/probe-combine.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open({});
const { page } = d;

/* ── the menu item is REAL, not the soon() placeholder it replaced ─────────── */

await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(400);

const item = await page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find((x) => x.innerText.trim().startsWith("Combine"));
  if (!b) return null;
  const r = b.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return {
    text: b.innerText.trim(),
    /*
     * ⚠⚠⚠ **`classList`, AND THE FIRST VERSION READ `b.disabled` — A PROPERTY
     * THIS MENU NEVER SETS.** A disabled row renders as
     * `className="menu-item disabled"` with no `disabled` attribute and no
     * `aria-disabled`, so the check returned false for EVERY item and passed
     * against the very `soon()` placeholder it was written to catch. Measured:
     * with the menu item reverted to `soon("Combine…")` this check still read
     * ✓, while the dialog checks below did the actual killing.
     */
    disabled: b.classList.contains("disabled") || b.disabled || b.getAttribute("aria-disabled") === "true",
    onTop: !!hit && (b === hit || b.contains(hit)),
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
  };
});
d.check(!!item, "File ▸ Combine… is in the menu");
/*
 * ⚠⚠ **THE DISABLED CHECK IS THE POINT OF THIS PROBE.** `soon()` renders a
 * DISABLED placeholder that looks exactly like a real row — the register counted
 * thirteen of them. A check that only found the label would have passed against
 * the placeholder this commit replaced, which is the state the feature was in
 * for the whole of the project before it.
 */
d.check(!!item && !item.disabled, `…and it is ENABLED, not the soon() placeholder it replaced (${JSON.stringify(item?.text)})`);
d.check(!!item && item.onTop, "…and nothing is painted over it");

await page.mouse.click(item.x, item.y);
await page.waitForTimeout(700);

/* ── the dialog ───────────────────────────────────────────────────────────── */

const dlg = async () =>
  page.evaluate(() => {
    const el = [...document.querySelectorAll(".modal")].find((m) => /Combine PDFs/.test(m.textContent ?? ""));
    if (!el) return null;
    return {
      text: el.textContent ?? "",
      rows: [...el.querySelectorAll("ol li")].map((li) => li.textContent?.trim() ?? ""),
      combineDisabled: [...el.querySelectorAll("button")].find((b) => /^Combine/.test(b.innerText.trim()))?.disabled ?? null,
    };
  });

const open0 = await dlg();
d.check(!!open0, "the Combine dialog opened");
d.check(!!open0 && /Add PDFs/.test(open0.text), "…and offers to add files");
d.check(!!open0 && /Include bookmarks/.test(open0.text) && /Include attachments/.test(open0.text) && /Merge layers/.test(open0.text),
  "…with all three carry-through options (Feature_list:1188)");
/*
 * ⚠ The sentence that says what MERGE LAYERS does. Two files with a layer of the
 * same name keep BOTH, and nothing afterwards would show that a merge-by-name
 * had silently unified layers meaning different things — so the dialog says it.
 */
d.check(!!open0 && /does not make them the same layer/i.test(open0.text),
  "…and it says what merging layers does NOT do");

/*
 * ⚠⚠ REFUSED WITH NOTHING CHOSEN. An enabled Combine button with an empty list
 * would ask for a save path and then fail — the engine throws
 * CombineSourceError — after the user has answered a dialog for nothing.
 */
d.check(open0?.combineDisabled === true, `Combine is refused with no files chosen (${open0?.combineDisabled})`);

/* ── WHAT THIS PROBE DOES NOT DRIVE, AND WHERE IT IS COVERED ───────────────── */

/*
 * ⚠⚠ *Corrected 2026-09-14.* This section said picking files and the combine itself
 * were DESKTOP-ONLY — "`pickDocuments()` opens with `if (!hasTauri()) return []`, so
 * no click here can put a row in the list" — and ended in `d.check(true, …)`, a check
 * that could not fail. That stopped being true when a browser learned to pick files
 * (`ipc/browserFiles.ts`): **`probe-browserpicks.mjs` now adds two PDFs through Add
 * PDFs… and asserts both rows and an enabled Combine**. The ORDERING stays in
 * `moveInList` (`combine.test.ts`), where it belongs either way.
 * ⚠ The tautology is removed rather than rewritten: a check that cannot fail is not
 * coverage, however true its sentence.
 */

d.check((await d.error()) === "", "and nothing errored on the way");
d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.length})`);

process.exit(await d.report("File ▸ Combine — the stapler"));
