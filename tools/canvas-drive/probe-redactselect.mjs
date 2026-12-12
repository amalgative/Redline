/**
 * PROBE — Select Redact: a TEXT SELECTION becomes redaction marks.
 *
 * ## ⚠⚠ WHAT THIS EXISTS TO CATCH, WHICH IS NOT "does it draw"
 *
 * Select Redact shares `Viewport.tsx`'s text-selection machinery with Text
 * Highlight — six call sites opt those tools out of the canvas pointer path.
 * A tool that misses one of them **arms, shows a text cursor, and silently does
 * nothing**: no crash, no error, nothing in any gate. That is HANDOFF trap 12's
 * shape, and it is why this drives the real gesture rather than asserting the
 * wiring, which `ui/textMarkWiring.test.ts` already does from source.
 *
 * ⚠⚠ **THE MARK'S TYPE IS THE ASSERTION, NOT THE COUNT.** Both tools emit from
 * the same function, so routing both to `"highlight"` produces marks, on the
 * page, in the right places — and redacts NOTHING, because the Redaction panel
 * collects on `m.type === "redaction"` and Apply purges only what it collects.
 * A count-based check passes on that. The Markups list's Type column is the
 * oracle here for exactly that reason.
 *
 * ⚠ Marking is not removing. Nothing here applies anything —
 * `probe-redactapply.mjs` owns the destructive half.
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const page = d.page;

/** Markups of a given Type, read off the Markups list rather than the store. */
const countOf = (type) =>
  page.locator("tbody tr").evaluateAll(
    (rows, t) => rows.map((r) => r.innerText.split("\t")[2]?.trim()).filter((x) => x === t).length,
    type,
  );

await page.waitForTimeout(1200);
const beforeRed = await countOf("Redaction");
const beforeHi = await countOf("Highlight");
d.check(beforeRed === 0, `the sheet starts with no redaction marks (${beforeRed})`);

// ── arm ────────────────────────────────────────────────────────────────────
const armed = await d.arm("Select Redact", { group: /^Annotate|^Markup|^Tools/ });
d.check(!!armed, "Select Redact armed from the tool menu");
await page.waitForTimeout(600);

// ⚠ The text layer only renders for a real page; without spans there is nothing
// to select and every check below would pass vacuously.
const spans = await page.evaluate(() => {
  const h = document.querySelector('.text-layer[data-page="0"]');
  if (!h) return null;
  const mid = (el) => {
    const b = el.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const s = [...h.querySelectorAll("span")].filter((x) => x.textContent.trim());
  return s.length >= 2 ? { from: mid(s[0]), to: mid(s[Math.min(3, s.length - 1)]), n: s.length } : null;
});
d.check(!!spans, `page 1's text layer offers spans to select (${spans?.n ?? 0})`);
if (!spans) {
  process.exit(await d.report("Select Redact — a text selection becomes redaction marks"));
}

// ── drag a selection across those runs ─────────────────────────────────────
await page.mouse.move(spans.from.x, spans.from.y);
await page.mouse.down();
for (let i = 1; i <= 10; i++) {
  await page.mouse.move(
    spans.from.x + ((spans.to.x - spans.from.x) * i) / 10,
    spans.from.y + ((spans.to.y - spans.from.y) * i) / 10,
  );
  await page.waitForTimeout(30);
}
await page.mouse.up();
await page.waitForTimeout(1200);

const afterRed = await countOf("Redaction");
const afterHi = await countOf("Highlight");

d.check(
  afterRed > beforeRed,
  `⚠⚠ SELECTING TEXT MARKED IT FOR REDACTION (${beforeRed} → ${afterRed})`,
);
/**
 * ⚠⚠⚠ The check that a count cannot make. Both tools emit from one function;
 * if the commit routed Select Redact to "highlight" the marks would appear,
 * look right, and never be redacted.
 */
d.check(
  afterHi === beforeHi,
  `…and they are REDACTIONS, not highlights — the highlight count did not move (${beforeHi} → ${afterHi})`,
);

// ── the Redaction panel counts them ────────────────────────────────────────
const panelCount = await page.evaluate(async () => {
  const btn = [...document.querySelectorAll("button,[role=button]")].find((b) =>
    /redaction/i.test(b.getAttribute("title") || b.getAttribute("aria-label") || b.textContent || ""),
  );
  btn?.click();
  await new Promise((r) => setTimeout(r, 600));
  const el = document.querySelector(".pnl-count");
  return el ? el.textContent.trim() : null;
});
/**
 * ⚠ `> 0` as well as equal. The first version asserted only
 * `Number(panelCount) >= afterRed`, and under the mutation that routes Select
 * Redact to "highlight" that reads `0 >= 0` and **PASSES** — a check that is
 * satisfied by an empty scene is satisfied by the bug. Measured, on the mutant
 * run, not reasoned about afterwards.
 */
d.check(
  panelCount !== null && Number(panelCount) === afterRed && afterRed > 0,
  `the Redaction panel counts the marks the selection made (panel ${panelCount}, list ${afterRed})`,
);

// ── both buttons are on the panel ──────────────────────────────────────────
const buttons = await page.evaluate(() =>
  [...document.querySelectorAll("button.tool")].map((b) => b.textContent.trim()),
);
d.check(buttons.includes("Rectangle Redact"), `the panel offers Rectangle Redact (${buttons.join(" · ")})`);
d.check(buttons.includes("Select Redact"), "the panel offers Select Redact");

/* ── the tool STAYS ARMED after a mark ─────────────────────────────────────
 * ⚠⚠ Reported by the owner: the redaction tool dropped back to the cursor after each
 * mark. `Select Redact` already stayed armed (it writes through
 * `AddMarkupsCommand` and never touches `activeTool`); the DRAG tool reverted,
 * so the two halves of one feature behaved differently.
 * ⚠ Driven with `revertToSelectAfterDraw` left at its DEFAULT (true) — the whole
 * point is that `repeatable` overrides it, and forcing the setting off would
 * make this pass with the flag removed.
 * ───────────────────────────────────────────────────────────────────────── */
const revertDefault = await page.evaluate(async () => {
  const m = await import("/src/state/settingsStore.ts");
  return m.useSettingsStore.getState().settings.behavior.revertToSelectAfterDraw;
});
d.check(revertDefault === true, `the control: revertToSelectAfterDraw is at its default (${revertDefault})`);

const armedRect = await d.arm("Rectangle Redact", { group: /^Annotate|^Markup|^Tools/ });
d.check(!!armedRect, "Rectangle Redact armed");
await page.waitForTimeout(400);
await d.clickCanonical(120, 240);
await page.mouse.down();
await d.clickCanonical(300, 320);
await page.mouse.up();
await page.waitForTimeout(800);
const stillArmed = await page.evaluate(async () => {
  const m = await import("/src/state/sceneStore.ts");
  return m.useSceneStore.getState().activeTool;
});
d.check(
  stillArmed === "redaction",
  `⚠⚠ THE TOOL STAYS ARMED after a mark — you do not redact one region and stop (got "${stillArmed}")`,
);

process.exit(await d.report("Select Redact — a text selection becomes redaction marks"));
