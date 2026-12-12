/**
 * §H1 — the AI transcript must WRAP, and the history row it borrows must not.
 *
 * ⚠⚠ THE DEFECT THIS EXISTS FOR, measured on the release AppImage 2026-08-31.
 * `AiPanel` rendered every message into `pnl-hist-detail`, which is
 * `white-space: nowrap; overflow: hidden; text-overflow: ellipsis` — correct for
 * the Version History one-liner it was built for. An assistant's answer came out
 * as *"PDF redaction is the permanent removal or obscuring of sensi…"* and could
 * only be read by dragging the panel wider until the whole sentence fitted on ONE
 * LINE. It never wraps, so no width makes a paragraph readable.
 *
 * ⚠ It passed every gate. `ui/classNames.test.ts` is green because the class
 * genuinely EXISTS; `tsc` does not know about CSS; the tests do not render; the
 * audit weighs bytes. Rule 53 — correct in the model, unusable on screen — and
 * exactly the hole rule 81 was written to cover.
 *
 * ## What this measures, and why it is not "assert the property is set"
 *
 * Reading `white-space` back would only prove a declaration exists. This lays two
 * spans side by side in the REAL panel, with the SAME text and the SAME width,
 * and compares their RENDERED HEIGHT:
 *
 *   · `pnl-hist-detail`                        → one line   (the CONTROL)
 *   · `pnl-hist-detail pnl-hist-detail--wrap`  → many lines  (the fix)
 *
 * ⚠⚠ THE CONTROL IS THE POINT. Without it this passes against a stylesheet where
 * the base class never clipped at all, and against a browser default — a check
 * that cannot fail reads as coverage. The two elements differ in exactly one
 * class, so the height difference has one available cause.
 *
 * ⚠ Injected rather than driven through a real turn ON PURPOSE, and the limit is
 * stated rather than hidden: a real transcript row needs a model, and the browser
 * build has no transport (`installTauriAiHost` returns false outside Tauri, by
 * design). What this proves is that the RULE IS LIVE IN THE SHIPPED BUNDLE and
 * governs an element inside this panel. That a real answer reaches this class is
 * proved separately, by `classNames.test.ts` over `AiPanel.tsx`'s literals.
 *
 *   node tools/canvas-drive/probe-aiwrap.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();

/* ── the panel itself ──────────────────────────────────────────────────────── */

const opened = await d.openPanel("AI");
d.check(opened, "the AI panel's activity-bar button exists");

/**
 * ⚠ `openPanel` TOGGLES and returns true either way, so its return value is not
 * evidence the panel is on screen. Assert the panel's own title instead.
 */
const panel = d.page.locator(".pnl-wrap", { has: d.page.locator(".pnl-title") }).filter({
  hasText: /AI Assistant/,
});
d.check((await panel.count()) > 0, "the AI panel is on screen, by its own title");

/* ── the measurement ───────────────────────────────────────────────────────── */

const LONG =
  "PDF redaction is the permanent removal or obscuring of sensitive content so it cannot be " +
  "recovered or viewed, which is a sentence deliberately longer than any panel is wide.";

const m = await d.page.evaluate((text) => {
  const host = document.querySelector(".pnl-wrap .pnl-scroll") ?? document.querySelector(".pnl-wrap");
  if (!host) return null;

  const make = (cls) => {
    const el = document.createElement("span");
    el.className = cls;
    el.textContent = text;
    /* ⚠ Same width for both, or the comparison measures the container. */
    el.style.display = "block";
    el.style.width = "240px";
    host.appendChild(el);
    return el;
  };

  const base = make("pnl-hist-detail");
  const wrap = make("pnl-hist-detail pnl-hist-detail--wrap");

  const read = (el) => ({
    h: el.getBoundingClientRect().height,
    ws: getComputedStyle(el).whiteSpace,
    ow: getComputedStyle(el).overflowWrap,
  });
  const out = { base: read(base), wrap: read(wrap) };

  base.remove();
  wrap.remove();
  return out;
}, LONG);

d.check(m !== null, "the panel had a body to measure inside");

if (m) {
  /* ── the CONTROL: the borrowed row still clips, so History is unharmed ────── */
  d.check(
    m.base.ws === "nowrap",
    `THE CONTROL: pnl-hist-detail still computes white-space:nowrap (got "${m.base.ws}") — ` +
      "if this fails the base class stopped clipping and HistoryPanel/VersionPanel changed too",
  );

  /* ── the fix ──────────────────────────────────────────────────────────────── */
  d.check(
    m.wrap.ws === "pre-wrap",
    `the AI modifier computes white-space:pre-wrap (got "${m.wrap.ws}") — a model's own ` +
      "newlines are part of its answer, so `normal` would be wrong too",
  );
  d.check(
    m.wrap.ow === "anywhere",
    `the AI modifier computes overflow-wrap:anywhere (got "${m.wrap.ow}") — one unbroken URL ` +
      "or base64 blob must not widen the panel or vanish",
  );

  /* ── and the thing a reader actually experiences ──────────────────────────── */
  d.check(
    m.wrap.h > m.base.h * 2,
    `the wrapped span RENDERS taller than the clipped one (${Math.round(m.wrap.h)}px vs ` +
      `${Math.round(m.base.h)}px at the same 240px width) — this is the check that fails if ` +
      "the rule is absent from the shipped bundle, whatever the stylesheet source says",
  );
}

/*
 * ⚠⚠ `process.exit(await d.report(...))` — `report()` RETURNS 0/1, it does not
 * exit. The first version of this file called it bare, so it printed FAILED and
 * exited 0, and `run-all.mjs` (which reads the child's status) would have counted
 * a red probe as PASS. Caught by mutating the CSS away and reading the EXIT CODE
 * rather than the output — this repo's oldest rule, pointed at its own harness.
 */
process.exit(await d.report("AI transcript wrapping"));
