/**
 * PROBE — **Automate ▸ Script…**, the Action Wizard's multi-document runner
 * (spec §39.0's other half; `Feature_list.md` §394 *"Script"*, §203).
 *
 * ⚠⚠ **RULE 81 — WRITTEN, NOT YET RUN.** Two other sessions were editing `src/`
 * when this landed, and a probe run drives a live dev server whose HMR they
 * invalidate. A run against a stale server is worse than no run: it certifies a
 * build nobody is looking at. The commit says so and so does this line. ▶ Run it
 * on an idle tree.
 *
 * ## ⚠⚠ What this probe CAN see, which is more than `probe-batchwatermark` can
 *
 * That probe records the wall a browser-driven batch hits: `pickDocuments()` is
 * `if (!hasTauri()) return []`, so `BatchDialog` renders its desktop-only
 * sentence INSTEAD of any controls and there is nothing to drive.
 *
 * This dialog degrades **narrower, on purpose** — a macro is a document, and
 * reading one needs no filesystem. So the macro field, the step list, the
 * unknown-action refusal, the not-undoable warning and the password notice are
 * all live in a browser build, and this probe drives them for real. Only the
 * FILES half says it needs the desktop.
 *
 * ## ⚠⚠⚠ THE ORACLE IS A TRANSITION, NOT A PRESENCE
 *
 * A dialog that rendered the refusal unconditionally would satisfy "the refusal
 * is shown", and so would one that renders a fixed block of warning text. So the
 * decisive checks are a PAIR over the same subject: with a macro naming an
 * action this build lacks, the refusal names **step 2** and Run is **disabled**;
 * with that one step corrected, the same line becomes the run sentence naming
 * the macro and its step count. Only a dialog actually reading the macro can
 * produce both.
 *
 * ⚠ Run stays disabled in BOTH states here, and that is not a weakness of the
 * pair — it is the second claim. In a browser build there are no files, so Run
 * must never become available however good the macro is; a dialog that enabled
 * it would be offering a run that cannot start.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1441/ \
 *     node tools/canvas-drive/probe-macrobatch.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

const modalText = () => page.evaluate(() => document.querySelector(".modal")?.innerText ?? "");
const modalOpen = () => page.evaluate(() => !!document.querySelector(".modal"));
/** The Run button's disabled state, or null when there is no Run button. */
const runDisabled = () =>
  page.evaluate(() => {
    const b = [...document.querySelectorAll(".modal .modal-foot button")].find(
      (x) => (x.textContent ?? "").trim() === "Run",
    );
    return b ? b.disabled : null;
  });
/** The step list the dialog renders for the pasted macro. */
const stepRows = () =>
  page.evaluate(() =>
    [...document.querySelectorAll(".modal .pnl-list li")].map((li) => (li.textContent ?? "").trim()),
  );

/** Automate ▸ <label>, by the row's own TEXT — a row renders its shortcut into the name. */
async function automate(label) {
  await page.getByRole("button", { name: "Automate", exact: true }).click();
  await page.waitForTimeout(300);
  const item = page
    .locator("button", { hasText: new RegExp("^" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })
    .first();
  if (!(await item.isVisible().catch(() => false))) return false;
  await item.click();
  await page.waitForTimeout(900);
  return true;
}

/** Type a macro into the dialog's textarea and let React settle. */
async function paste(macro) {
  await page.locator(".modal textarea").fill(JSON.stringify(macro, null, 2));
  await page.waitForTimeout(500);
}

/* ══ 1. The door exists and opens onto the runner ═════════════════════════ */

/**
 * ⚠ This row was `soon("Script…")` — a signposted door that opened a "coming
 * soon" dialog — until §39.0's runner landed. `registerHonesty.test.ts` records
 * why that distinction is load-bearing: a register row can read `present` on a
 * door that opens onto nothing.
 */
d.check(await automate("Script…"), "Automate ▸ Script… exists and was clicked");
d.check(await modalOpen(), "the dialog opened");

const title = await modalText();
d.check(/Run a Macro over Many PDFs/i.test(title), `…titled for the operation (${title.split("\n")[0]})`);

/* ══ 2. The FILES half degrades, and explains itself ══════════════════════ */

d.check(/desktop app/i.test(title), "the files half says it needs the desktop app");
d.check(
  /no filesystem|read from or write to/i.test(title),
  "…and says WHY — a batch reads and writes a group of files, and this build has nowhere to do it",
);
/**
 * ⚠⚠ THE CONTROL that separates this dialog from `BatchDialog`'s all-or-nothing
 * degrade: the macro field must be PRESENT here, because reading a macro needs
 * no filesystem. If this ever fails, the dialog has been "tidied" into the other
 * shape and every check below it is measuring a wall instead of a feature.
 */
const areas = await page.evaluate(() => document.querySelectorAll(".modal textarea").length);
d.check(areas === 1, `THE CONTROL — the macro field is live in this build (${areas} textarea)`);

/* ══ 3. ⚠⚠ The refusal — an action this build does not have ═══════════════ */

await paste({
  version: 1,
  name: "Probe macro",
  steps: [{ name: "view.navigate", params: { page: 1 } }, { name: "nope.notAnAction" }],
});

const bad = await modalText();
d.check(/Probe macro/.test(bad), "the dialog reads the macro and names it");
d.check(/2 steps/.test(bad), "…and counts its steps");

const badRows = await stepRows();
d.check(badRows.length === 2, `the steps are listed (${badRows.length} rows)`);
d.check(/^1\. view\.navigate/.test(badRows[0] ?? ""), `…numbered, step 1 first (${badRows[0]})`);
d.check(
  /no such action/i.test(badRows[1] ?? ""),
  `…and the unknown one is MARKED in the list (${badRows[1]})`,
);

/**
 * ⚠⚠ THE FIRST HALF OF THE ORACLE. The engine's own sentence, not a second
 * opinion: `batch.macro` throws this exact text, so a user reaching the feature
 * through MCP is told the same thing in the same words.
 */
d.check(/step 2 "nope\.notAnAction"/.test(bad), "⚠⚠ THE ORACLE — the refusal names the STEP and the ACTION");
d.check(/Nothing was run/.test(bad), "…and says nothing would run, not that it would fail partway");
d.check(
  /This run cannot start as it is set up/.test(bad),
  "…and the line above Run describes the REFUSAL, not the operation",
);
d.check((await runDisabled()) === true, "Run is disabled behind the refusal");

/* ══ 4. ⚠⚠ The other half — correct the step and the same line changes ════ */

await paste({
  version: 1,
  name: "Probe macro",
  steps: [
    { name: "view.navigate", params: { page: 1 } },
    { name: "security.set", params: { ownerPassword: "__REDACTED__" } },
  ],
});

const good = await modalText();
/**
 * ⚠⚠ THE SECOND HALF OF THE ORACLE, and it is what makes the first half mean
 * something. The same sentence, same subject, now describing the run — which a
 * dialog rendering a fixed warning block could not produce.
 */
d.check(
  /Run "Probe macro" \(2 steps\) over 0 files/.test(good),
  "⚠⚠ THE ORACLE — with every action known, the line becomes the RUN sentence",
);
d.check(
  /originals are never modified/.test(good),
  "…and states the rule every batch in this app follows",
);

/**
 * ⚠ The two things shown BEFORE a run that are expensive to discover after it.
 * `security.set` is an `effect` AND declares `ownerPassword` as a secret, so one
 * step exercises both — and the redaction sentinel in the params is what makes
 * `secretsNeeded` fire, exactly as a real recording would.
 */
d.check(/undo will not reverse/i.test(good), "the not-undoable steps are named before the run");
d.check(/step 2 security\.set/.test(good), "…by step number and action");
d.check(/fixed path/.test(good), "…including the gap this cannot guard: a fixed output path");
d.check(/ask for a password/i.test(good), "the steps that will prompt are named too");
d.check(/once per file/.test(good), "…and it says how often, which is what a 40-file run turns on");

/**
 * ⚠⚠ THE SECOND CLAIM: Run must stay disabled. A good macro does not make a run
 * possible in a build with no files, and a dialog that enabled it here would be
 * offering something that cannot start.
 */
d.check((await runDisabled()) === true, "⚠⚠ …and Run is STILL disabled, because there are no files");

/* ══ 5. A malformed macro names its problem rather than throwing ══════════ */

await page.locator(".modal textarea").fill("{ not json");
await page.waitForTimeout(400);
const broken = await modalText();
d.check(/not valid JSON/i.test(broken), `a malformed macro says so in words (${broken.split("\n").find((l) => /JSON/i.test(l)) ?? ""})`);
d.check((await runDisabled()) === true, "…and Run is disabled");

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("Automate ▸ Script… — §39.0's macro runner reads a macro before it runs one"));
