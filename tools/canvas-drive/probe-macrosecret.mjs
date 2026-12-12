/**
 * PROBE — **a recorded macro must not contain the document's password**, and
 * replaying one must ask for it. §39 Action Wizard × §H7 permissions.
 *
 * ⚠⚠⚠ **THE ORACLE IS THE RECORDED JSON AND THE STEP'S RESULT — NEVER THE
 * DIALOG APPEARING.** A prompt that renders the right sentence and then hands
 * `replayMacro` nothing looks identical from outside: the modal is there, it
 * takes input, it closes. So the two checks that decide this probe are
 *   1. the string the user typed is **NOT** in the macro JSON, and
 *   2. after typing it at replay, the step reports **ok** —
 * which together can only both hold if the value was redacted on the way out and
 * carried on the way back in.
 *
 * ⚠ The failure this guards is not "no dialog". It is `security.set` running
 * with the literal string `__REDACTED__` as the document's password —
 * `z.string().min(1)` accepts it, so nothing in validation can tell. That
 * produces a file the user cannot open, protected by a password they never
 * chose. The CANCEL leg below is what proves it does not happen.
 *
 * ⚠ Driven through `conductor.dispatch` rather than a panel because there is no
 * Action Wizard panel yet — macros are reachable from the AI gateway and MCP
 * only. That is a real gap in the product, not in this probe: the same actions
 * are what those two clients call.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-macrosecret.mjs
 */
import { open } from "./drive.mjs";

const PASSWORD = "correct-horse-battery-staple";
const TYPED_AT_REPLAY = "typed-at-replay-not-recorded";

const d = await open();
const page = d.page;

const modalText = () => page.evaluate(() => document.querySelector(".modal")?.innerText ?? "");
const promptUp = () => page.evaluate(() => !!document.querySelector(".modal input[type=password]"));

/* ── 1. RECORD: dispatch a real security.set with a real password ──────────── */

const recorded = await page.evaluate(async (password) => {
  const { conductor } = await import("/src/engine/conductor/conductor.ts");
  const start = await conductor.dispatch("macro.startRecording", {});
  if (!start.ok) return { error: `startRecording: ${start.error}` };

  // ⚠ A REAL dispatch of the real action against the open sample, not a fixture
  // action registered by this probe. A test double here would prove the
  // machinery works on a shape nothing ships.
  // ⚠ No outputPath — the bytes come back in the result and nothing is written
  // to the user's disk. This probe must not leave a protected PDF lying around.
  const set = await conductor.dispatch("security.set", {
    ownerPassword: password,
    allow: { print: false },
  });

  const fin = await conductor.dispatch("macro.finishRecording", { name: "probe macro" });
  return { set, fin };
}, PASSWORD);

d.check(!recorded.error, `the recording started and finished (${recorded.error ?? "ok"})`);
d.check(recorded.set?.ok === true, `security.set actually ran with the real password (${recorded.set?.error ?? "ok"})`);

const macroJson = recorded.fin?.result?.macro ?? "";
d.check(macroJson.length > 0, `a macro came back (${macroJson.length} B of JSON)`);

/**
 * ⚠⚠ THE FIRST ORACLE. This is the defect, stated as an assertion: the string
 * the user typed must not be findable anywhere in the file that gets emailed.
 */
d.check(
  !macroJson.includes(PASSWORD),
  `⚠⚠ THE ORACLE — the password is NOT in the recorded macro JSON`,
);
d.check(
  macroJson.includes("__REDACTED__"),
  `…because it was replaced by the sentinel, not by dropping the field`,
);
// ⚠ The step has to SURVIVE. A recorder that protected the password by refusing
// to record the step at all would pass the check above and silently produce a
// macro one step shorter than what the user watched happen.
d.check(
  macroJson.includes("security.set"),
  `…and the step itself is still there, so the macro still replays`,
);
/**
 * ⚠⚠ **THE DEFECT THIS PROBE FOUND.** `macro.startRecording` was being recorded
 * as step 1 of every macro, because the recorder subscribes inside that
 * handler and `dispatch` announces after the handler returns. Replaying such a
 * macro turned recording on and left it on, silently.
 */
d.check(
  !macroJson.includes("macro.startRecording"),
  `⚠⚠ …and the macro does NOT begin by turning recording on`,
);

/* ── 2. REPLAY, CANCELLED: the step must NOT run ───────────────────────────── */

/**
 * ⚠ Run the cancel leg FIRST. If the "type it in" leg ran first and the runner
 * were wired to dispatch the sentinel regardless, the cancel leg would still
 * look fine — ordering it first means the only way past this check is a runner
 * that genuinely refuses.
 */
await page.evaluate(async (macro) => {
  const { conductor } = await import("/src/engine/conductor/conductor.ts");
  // ⚠ NOT awaited into the same evaluate: `macro.run` blocks on the dialog, and
  // awaiting it here would deadlock the page before anything could be typed.
  window.__macroRun = conductor.dispatch("macro.run", { macro });
}, macroJson);

await page.waitForTimeout(1500);
d.check(await promptUp(), "replaying the macro asks for the password");

const asked = await modalText();
d.check(/step \d+/i.test(asked), `…and it names the STEP (${JSON.stringify(asked.slice(0, 120))})`);
d.check(/security\.set/.test(asked), "…and the action");
d.check(/ownerPassword/.test(asked), "…and the FIELD it wants");
// ⚠ The shipped copy says "Open". Nothing is being opened here, and a button
// that describes the wrong consequence is how a user cancels the thing they
// meant to allow.
const buttons = await page.evaluate(() =>
  [...document.querySelectorAll(".modal .btn-row button")].map((b) => b.textContent?.trim() ?? ""),
);
d.check(buttons.includes("Continue"), `…and the button says Continue, not Open (${buttons.join(" | ")})`);

await page.locator(".modal .btn-row button", { hasText: /^Cancel$/ }).click();
await page.waitForTimeout(1500);

const cancelled = await page.evaluate(async () => await window.__macroRun);
d.check(cancelled?.ok === true, "macro.run itself returns a report rather than throwing");
/**
 * ⚠ BY NAME, not by index — and that is not defensiveness, it is how this probe
 * found a defect. It originally asserted `outcomes[0]` and the prompt answered
 * "step 2": the recorder was capturing `macro.startRecording` as step 1, so
 * every macro this app recorded began by turning recording on. Fixed in
 * `macro.ts`; the index is still wrong to depend on.
 */
const outcomeFor = (r, name) => (r?.result?.outcomes ?? []).find((o) => o.name === name);
const cOut = outcomeFor(cancelled, "security.set");
d.check(cOut?.ok === false, "⚠⚠ THE ORACLE — a cancelled prompt FAILS the step");
d.check(
  /was not given the ownerPassword/.test(cOut?.error ?? ""),
  `…and says so by name (${JSON.stringify((cOut?.error ?? "").slice(0, 90))})`,
);
d.check(cancelled?.result?.ok === false, "…and the run as a whole is not reported ok");

/* ── 3. REPLAY, ANSWERED: the step runs with what was TYPED ────────────────── */

await page.evaluate(async (macro) => {
  const { conductor } = await import("/src/engine/conductor/conductor.ts");
  window.__macroRun2 = conductor.dispatch("macro.run", { macro });
}, macroJson);

await page.waitForTimeout(1500);
d.check(await promptUp(), "it asks again on a second run — the value was not written back");

await page.locator(".modal input[type=password]").fill(TYPED_AT_REPLAY);
await page.locator(".modal .btn-row button", { hasText: /^Continue$/ }).click();
await page.waitForTimeout(2500);

const answered = await page.evaluate(async () => await window.__macroRun2);
const aOut = outcomeFor(answered, "security.set");
d.check(aOut?.ok === true, `⚠⚠ THE ORACLE — the step RAN once the password was typed (${aOut?.error ?? "ok"})`);
d.check(answered?.result?.ok === true, "…and the run reports ok");
d.check(!(await promptUp()), "and the prompt is gone");

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§39 × §H7 — a recorded macro carries no password"));
