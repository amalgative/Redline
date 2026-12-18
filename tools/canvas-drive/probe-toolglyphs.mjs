/**
 * PROBE — no two buttons in the toolbar or the panel rail RENDER the same glyph.
 *
 * ## ⚠⚠ RULE 81, AND THE TWO INSTRUMENTS ASK DIFFERENT QUESTIONS
 *
 * `src/ui/icons.test.ts` reads `icons.tsx` and proves the three glyph TABLES
 * hold no duplicate geometry. That is a fact about a source file. It says
 * nothing about what reaches the screen: `ToolIcon` looks a glyph up by tool id
 * and falls back to a neutral dot, so two tools can share a picture without the
 * table containing a duplicate at all — a wrong id, a missing key, a fallback
 * fired twice. **This reads the DOM.**
 *
 * ⚠⚠⚠ **THE DEFECT THAT PROMPTED BOTH.** `dimension` and `lengthdim` shipped
 * with byte-identical path data — two tools, one picture — and every gate was
 * green, because the only test that looked asserted the tool's id was a KEY in
 * `PATHS`. Presence, not distinctness. Reported by the owner, 2026-09-10, from a
 * contact sheet; six live tools had already shipped wearing the fallback dot in
 * 2026-09-08 for the neighbouring reason. **Nothing had ever compared one glyph
 * to another.**
 *
 * ⚠ This is the check that would catch the FALLBACK case specifically: two
 * buttons both rendering the neutral dot are identical in the DOM and perfectly
 * distinct in the table.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-toolglyphs.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

/**
 * Every icon-only button, with the markup its `<svg>` actually rendered.
 *
 * ⚠ Split by SIDE rather than by class: the toolbar and the activity rail use
 * the same `tool-btn` class, and a duplicate that spans the two is a different
 * (and much weaker) complaint than one within a single strip a user scans.
 */
const read = () =>
  page.evaluate(() => {
    const all = [...document.querySelectorAll("button.tool-btn")];
    const grab = (b) => ({
      label: b.getAttribute("aria-label") ?? "",
      svg: (b.querySelector("svg")?.innerHTML ?? "").replace(/\s+/g, " ").trim(),
    });
    const mid = window.innerWidth / 2;
    return {
      toolbar: all.filter((b) => b.getBoundingClientRect().left > mid).map(grab),
      rail: all.filter((b) => b.getBoundingClientRect().left <= mid).map(grab),
    };
  });

const { toolbar, rail } = await read();

/* ── the parse must have seen something ───────────────────────────────────── */

d.check(toolbar.length >= 30, `the toolbar rendered ${toolbar.length} icon buttons`);
d.check(rail.length >= 15, `the activity rail rendered ${rail.length} icon buttons`);
const empty = [...toolbar, ...rail].filter((b) => b.svg === "");
d.check(empty.length === 0, `every button rendered a glyph (${empty.length} empty: ${empty.map((b) => b.label).join(", ")})`);
/**
 * ⚠⚠ The control for a comparison that cannot SEE. If every read came back the
 * same string — one selector too broad, one `innerHTML` always empty — the
 * duplicate check below would report the whole toolbar and the "no duplicates"
 * check would be the only thing keeping it honest. Two glyphs that are KNOWN to
 * differ must differ.
 */
const byLabel = (set, label) => set.find((b) => b.label === label);
const sel = byLabel(toolbar, "Select");
const pan = byLabel(toolbar, "Pan");
d.check(!!sel && !!pan && sel.svg !== pan.svg, "Select and Pan render different markup — the reader can tell glyphs apart at all");

/* ── ⚠⚠⚠ THE ASSERTION: no two buttons in one strip are the same picture ─── */

const dupesIn = (set, where) => {
  const seen = new Map();
  const out = [];
  for (const b of set) {
    const first = seen.get(b.svg);
    if (first) out.push(`${where}: ${first} == ${b.label}`);
    else seen.set(b.svg, b.label);
  }
  return out;
};
const dupes = [...dupesIn(toolbar, "toolbar"), ...dupesIn(rail, "rail")];
d.check(
  dupes.length === 0,
  `⚠⚠⚠ no two buttons render the same glyph${dupes.length ? ` — ${dupes.join("; ")}` : ""}`,
);

/* ── the three pairs this was written for, named individually ─────────────── */

/**
 * ⚠ Named rather than left to the sweep above, so a regression says WHICH pair
 * without anyone reading a list — and because these three are one defect: every
 * one is a DRAW tool and its MEASURE twin, and each twin had been drawn as a
 * copy of the shape it measures.
 */
for (const [draw, measure] of [
  ["Polygon", "Perimeter"],
  ["Polyline", "Multi-Length"],
  ["Dimension", "Length Dimension"],
]) {
  const a = byLabel(toolbar, draw);
  const b = byLabel(toolbar, measure);
  d.check(!!a && !!b, `both ${draw} and ${measure} are on the toolbar`);
  d.check(a && b && a.svg !== b.svg, `⚠ ${draw} and ${measure} render different glyphs`);
}

/**
 * ⚠⚠ **AND THE MEASURE TWIN CARRIES VERTEX NODES, WHICH IS THE RULE RATHER THAN
 * THREE DOODLES.** A measure glyph marks the points it measures; a draw glyph
 * does not. Asserted on the RENDERED markup, so a redraw that dropped the nodes
 * fails here even if the two glyphs still happen to differ.
 * ⚠ Length Dimension is the exception and is stated as one: it is distinguished
 * by being the DIAGONAL bone against Dimension's horizontal, because at 24px a
 * 45° difference is legible where added detail is not.
 */
for (const [draw, measure] of [
  ["Polygon", "Perimeter"],
  ["Polyline", "Multi-Length"],
]) {
  const a = byLabel(toolbar, draw);
  const b = byLabel(toolbar, measure);
  const nodes = (x) => (x?.svg.match(/<circle/g) ?? []).length;
  d.check(nodes(a) === 0, `${draw} is a draw tool and renders no vertex nodes (${nodes(a)})`);
  d.check(nodes(b) > 0, `${measure} renders vertex nodes — it marks what it measures (${nodes(b)})`);
}

/* ── reachability: a distinct glyph on a button nobody can press is no use ── */

/**
 * ⚠ A glyph can resolve every class, have a real size and still sit under
 * something — which no unit test can see. Checked on the pair the owner named.
 */
for (const label of ["Perimeter", "Length Dimension"]) {
  const btn = page.locator(`button.tool-btn[aria-label="${label}"]`).first();
  /**
   * ⚠⚠ **SCROLLED INTO VIEW FIRST, and the first version of this file did not
   * — so both checks FAILED on a perfectly reachable button.** The toolbar is a
   * 39-button vertical strip taller than the viewport; `elementFromPoint`
   * answers only about the visible rectangle and returns `null` outside it, so
   * `el.contains(null)` is false and the report reads *"it is not on top"* for
   * a button that is merely below the fold. ▶ An occlusion check that has not
   * scrolled is measuring the viewport, not the stacking order.
   */
  await btn.scrollIntoViewIfNeeded();
  const box = await btn.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { w: r.width, h: r.height, own: el.contains(hit) };
  });
  d.check(box.w >= 16 && box.h >= 16, `${label} has real size (${Math.round(box.w)}×${Math.round(box.h)})`);
  d.check(box.own, `${label} is on top — a click at its centre lands on it`);
}

/**
 * ⚠⚠ **THE TOOLTIP IS WHAT RESCUES A GLYPH A READER CANNOT PLACE**, and it is
 * NOT the native `title` attribute — every one of these buttons has
 * `title=null`, which is how a check for one would report the whole toolbar as
 * untipped. It is a custom element that mounts on hover. Measured 2026-09-10,
 * after `title` was very nearly reported as a defect.
 */
const tip = await page.evaluate(async () => {
  const b = [...document.querySelectorAll("button.tool-btn")].find((x) => x.getAttribute("aria-label") === "Perimeter");
  b.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 800));
  return [...document.querySelectorAll('[class*="tooltip"],[role="tooltip"]')].map((n) => n.textContent.trim());
});
/**
 * ⚠ Matched as a SUBSTRING: the tooltip reads `Perimeter (⇧P)`, so an exact
 * comparison fails on a tooltip that is doing MORE than the check expected —
 * which is how a probe reports a working feature as broken.
 */
d.check(
  tip.some((t) => t.includes("Perimeter")),
  `hovering a glyph names the tool (${JSON.stringify(tip)})`,
);
/* ⚠ And the shortcut is part of the answer: the tooltip is what rescues a glyph
   a reader cannot place, so it carrying the key binding is worth pinning. */
d.check(
  tip.some((t) => /⇧P|Shift\+P/.test(t)),
  `…and its keyboard shortcut with it (${JSON.stringify(tip)})`,
);

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("no two buttons render the same glyph, and a measure twin marks its vertices"));
