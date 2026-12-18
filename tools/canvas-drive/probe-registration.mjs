/**
 * PROBE — §171's six registration picks, driven by real clicks on two sheets.
 *
 * This is the case HANDOFF cited as the reason a conductor action is sometimes
 * the only way to verify a canvas feature: "§171's six picks cannot be driven
 * here (trap 10), but `doc.register` takes the six points as parameters, so the
 * same maths was proven live". The maths was proven. The PICKING was not — and
 * the picking is where the interesting failures live: which sheet a pick belongs
 * to, what happens when it lands on the wrong one, whether the six arrive in the
 * order the solver assumes, and whether the dialog the session came from is the
 * one that reopens.
 *
 * The oracle is a SCALE the probe chooses. Both documents are the same file, so
 * three picks repeated identically would solve to identity — which is also what
 * a probe that silently dropped every pick would produce. Instead the second
 * sheet's three points are placed 1.25× further apart than the first's, so the
 * solver must report **80%** (it maps the OVER sheet onto the BASE sheet, i.e.
 * base/over = 1/1.25). Identity, no output, or a swapped direction (125%) all
 * fail. A wrong ORDER fails too: the transform is solved from picks 4-6 → 1-3.
 *
 *   node tools/canvas-drive/probe-registration.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();

/* ── two documents ────────────────────────────────────────────────────────── */

// ⚠ `openSample`, not a hand-rolled File ▸ Open Test — that item is gone, and
// this was the only other place that knew how to load a document.
await d.openSample();

// ⚠ `.dv-tab` exactly — dockview nests `.dv-default-tab` and
// `.dv-default-tab-content` inside each tab, so a `[class*=tab]` match returns
// three elements per document. Ten "tabs" for two documents is the tell, and
// `nth(1)` under that selector is a child of the FIRST tab, not the second
// document: every switch silently stays put.
// ⚠ …and filtered by the file name: dockview gives PANELS tabs of the same
// class, so the bare selector counts the Markups List and friends as documents.
const tabs = d.page.locator(".dv-tab").filter({ hasText: "sample.pdf" });
const tabCount = await tabs.count();
d.check(tabCount === 2, `two documents are open (${tabCount} tabs)`);

const activate = async (i) => {
  await tabs.nth(i).click();
  await d.page.waitForTimeout(1200);
};

/* ── start the session from Compare (§275) ────────────────────────────────── */

await d.page.getByRole("button", { name: "Document", exact: true }).click();
await d.page.waitForTimeout(400);
await d.page.getByRole("menuitem", { name: /Compare Documents/ }).click();
await d.page.waitForTimeout(1500);

/**
 * Start a picking session from whichever Compare dialog is on screen.
 *
 * ⚠⚠ **THE BUTTON IS NOT ALWAYS CALLED THE SAME THING, AND THAT COST A RUN.**
 * With no registration yet it reads *"Align sheets — pick 6 points…"*; once one
 * has solved, the dialog switches to its result branch and the button becomes
 * **"Pick again…"**. Matching only the first label sent this function off to
 * reopen Compare through the Document menu — where the dialog's own
 * `.modal-backdrop` intercepted every click until Playwright timed out. The
 * failure names the backdrop and not the label, which is what makes it slow.
 */
async function arm() {
  const btn = d.page.getByRole("button", { name: /^(Align sheets|Pick again)/ });
  if (!(await btn.count())) return false;
  await btn.click();
  await d.page.waitForTimeout(1200);
  return true;
}

const align = d.page.getByRole("button", { name: /Align sheets/ });
d.check((await align.count()) > 0, "Compare offers the §171 alignment — the sheets are not the same sheet");
await align.click();
await d.page.waitForTimeout(1200);
d.check(
  !(await d.page.getByRole("button", { name: /^Compare$/ }).count()),
  "the dialog got out of the way to let the picks through (it says it will)",
);

/**
 * The three features, and the same three 1.25× further apart. Chosen to stay on
 * the 612 × 792 sheet at both spacings, and well separated — three nearly
 * collinear points make the solve ill-conditioned, which is a property of the
 * maths and not something a probe should discover by accident.
 */
const BASE = [
  { x: 100, y: 600 },
  { x: 400, y: 600 },
  { x: 100, y: 300 },
];
const SCALE = 1.25;
const OVER = BASE.map((p) => ({
  x: BASE[0].x + (p.x - BASE[0].x) * SCALE,
  y: BASE[0].y + (p.y - BASE[0].y) * SCALE,
}));

/* ── the refusal: a pick on the wrong sheet (§171) ────────────────────────── */

// ⚠ Which document is expected first is NOT assumed — it is discovered, because
// asserting the wrong one would make the refusal check pass for the wrong
// reason. Pick on whichever sheet is active; either it is refused (and that IS
// the refusal path) or it was the expected one all along.
await d.clickCanonical(BASE[0].x, BASE[0].y);
await d.page.waitForTimeout(1500);
const refusal = await d.error();
const refused = /wrong sheet/i.test(refusal);
d.check(refused, `a pick on the wrong sheet is refused, and names where to go: "${refusal.slice(0, 55)}…"`);

let baseTab = 0;
let overTab = 1;
if (refused) {
  await d.dismissError();
  // The active tab was the OVER sheet, so the other one is the base.
  // ⚠ `dv-active-tab`, not /active/: `dv-inactive-tab` contains "active" too,
  // so a loose match reports every tab as the active one.
  const active = await tabs.evaluateAll((els) =>
    els.findIndex((e) => e.classList.contains("dv-active-tab")),
  );
  baseTab = active === 0 ? 1 : 0;
  overTab = active === 0 ? 0 : 1;
  await activate(baseTab);
}

/* ── six picks ────────────────────────────────────────────────────────────── */

for (const p of BASE) {
  await d.clickCanonical(p.x, p.y);
  await d.page.waitForTimeout(700);
}
d.check((await d.error()) === "", "the three base picks were all accepted");

await activate(overTab);
for (const p of OVER) {
  await d.clickCanonical(p.x, p.y);
  await d.page.waitForTimeout(700);
}
await d.page.waitForTimeout(2000);

/* ── the sixth pick reopens the dialog it came from, with the solve ───────── */

const text = await d.text();
d.check(/Aligning the revised sheet/i.test(text), "the sixth pick reopened Compare with the registration");

const m = text.match(/scale\s+([\d.]+)%\s*×\s*([\d.]+)%[\s\S]*?rotation\s+(-?[\d.]+)°/i);
d.check(m !== null, `the dialog states the transform${m ? `: ${m[0].replace(/\s+/g, " ").slice(0, 60)}` : ""}`);

if (m) {
  const [sx, sy, rot] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const want = (1 / SCALE) * 100; // 80% — base/over, the direction the solver uses
  // ±1.5%: a click lands on an integer device pixel, which is ~1.2 pt over a
  // 300 pt span at this zoom, and the 1.25× spacing multiplies that once.
  d.check(
    Math.abs(sx - want) < 1.5 && Math.abs(sy - want) < 1.5,
    `it solved the scale the picks describe: ${sx}% × ${sy}% (expected ~${want}%, and 125% would mean the direction is inverted)`,
  );
  d.check(Math.abs(rot) < 1.5, `and no rotation, because none was drawn: ${rot}°`);
}

/**
 * ⚠⚠ **AND A SOLVE LEAVES THE TOOL, WHICH IS WHAT MAKES `PropertiesBar`'s
 * "6 of 6 — done" UNREACHABLE.** The 2026-09-03 coverage report found that
 * string had never rendered even though this probe drives a SUCCESSFUL solve.
 * Reading the gate said why: the completion handler calls
 * `setActiveTool("select")` on a solve — only a FAILURE stays in the tool, which
 * is exactly what the fix directly below this was for. Both places that arm the
 * tool call `begin()` first, so `registerpoint && picks >= 6` can only hold over
 * a failure, and the success arm was dead code wearing a user-facing message.
 *
 * ⚠⚠ **This check is the PIN on that reasoning, not a comment.** The branch was
 * deleted; if a solve ever stays in the tool again the message is needed back,
 * and this is what says so. ⚠ It asserts the registration PROMPT is gone, which
 * is the same condition the deleted branch needed — not merely that the dialog
 * opened, which is already checked above.
 */
const promptAfterSolve = await d.page.evaluate(() =>
  [...document.querySelectorAll(".props-group strong")].map((e) => e.innerText.trim()),
);
d.check(
  !promptAfterSolve.some((t) => /^\d+ of \d+/.test(t) || /^Point \d/.test(t)),
  `⚠⚠ a SOLVE leaves the tool, so no registration counter is on screen (${JSON.stringify(promptAfterSolve.slice(0, 4))})`,
);

/* ── a COLLINEAR pick set must SAY SO, and stay in the tool ───────────────── */

/**
 * ⚠⚠⚠ THE DEFECT THIS CLOSES, FOUND BY FOLLOWING A COVERAGE LEAD THAT LOOKED
 * MERELY UNDRIVEN. `solve` refuses three points on a line — that is unit-tested
 * in `registration.test.ts`. What nobody had ever watched is what the USER is
 * told, and the answer was **nothing at all**: the completion handler put the
 * tool away and reopened the dialog whatever happened, the dialog keys its
 * message off `session.result`, and with none it rendered *"Plotted at different
 * scales, or scanned crooked?"* plus an *"Align sheets — pick 6 points…"*
 * button — **byte-identical to never having picked**.
 *
 * ⚠⚠ Meanwhile the sentence written for this case sat in `PropertiesBar` behind
 * `activeTool === "registerpoint"`, beside the **Undo point** button it tells
 * the user to press — and both places that arm that tool call `begin()`, which
 * resets the picks. So the guidance could never render. **Its own wording was
 * the specification, and the handler did not honour it.**
 *
 * ⚠ The oracle is the MESSAGE plus the tool still being armed. Asserting only
 * that the dialog did not reopen would pass on a build that silently swallowed
 * the whole session.
 */
d.check(await arm(), "the Align sheets session was restarted for the collinear case");

/** Three points ON A LINE — the case `registerFrom3Points` refuses. */
const LINE = [
  { x: 100, y: 200 },
  { x: 250, y: 350 },
  { x: 400, y: 500 },
];

await activate(baseTab);
for (const p of LINE) {
  await d.clickCanonical(p.x, p.y);
  await d.page.waitForTimeout(700);
}
await activate(overTab);
for (const p of LINE) {
  await d.clickCanonical(p.x, p.y);
  await d.page.waitForTimeout(700);
}
await d.page.waitForTimeout(2000);

const after = await d.text();
d.check(
  /lie on a line/i.test(after),
  `⚠⚠ the user is TOLD the points were collinear — this rendered nothing at all before ` +
    `(${/lie on a line/i.test(after) ? "message present" : "MESSAGE ABSENT"})`,
);
d.check(
  /6 of 6 — not solved/i.test(after),
  "…and the counter does not claim 'done' over a solve that failed",
);
d.check(
  (await d.page.getByRole("button", { name: /Undo point/ }).count()) > 0,
  "⚠ the Undo point button the message tells them to press is ON SCREEN — the tool stayed armed",
);
/*
 * ⚠⚠ THIS CHECK WAS WEAK AND MUTATION SAID SO. It first read
 * `!/Aligning the revised sheet/` — which passes either way, because a FAILED
 * solve never produces that sentence: the dialog falls to its other branch.
 * It survived the mutant that restored the old behaviour, i.e. it discriminated
 * nothing.
 * ✅ The sharp oracle is the misleading prompt itself. Reopened over a failed
 * solve, the dialog says *"Plotted at different scales, or scanned crooked?"*
 * and offers to pick six points — **exactly what it says when you have never
 * picked at all.** That sentence appearing IS the defect.
 */
d.check(
  !/Plotted at different scales/i.test(after),
  "the dialog did not come back inviting a fresh six picks as though nothing had happened — " +
    "which is what it did before, and is indistinguishable from never having started",
);

/*
 * ⚠⚠⚠ **THE DEGENERATE REFUSAL IS NOT DRIVEN HERE, AND THE REASON IS A
 * MEASUREMENT.** The 2026-09-03 coverage report flagged `PropertiesBar`'s
 * *"Those points collapse the sheet…"* as never rendered, and it cannot be:
 * `registerFrom3Points`'s collinear guard tests BOTH point sets, with a `span`
 * floor of 1, so every collapsing set a user can click is refused as COLLINEAR
 * first. Measured — `degenerate` needs a source triangle spanning ~1e6 against a
 * target spanning ~1e-3, **a ratio of about 1e9**, which no pair of clicks on a
 * page measured in points can produce.
 *
 * ⚠ It is therefore dead by REACH, not by construction — unlike the two strings
 * deleted on 2026-09-03 — so it stays, and the distinction is pinned in
 * `registration.test.ts` instead, at the level where it is reachable.
 */

process.exit(await d.report("§171 registration — six real picks across two sheets"));
