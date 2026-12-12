/**
 * PROBE — the text Highlight marks the text it was DRAGGED OVER, and nothing
 * else, on a sheet plotted by Amalgative Draft.
 *
 * ## ⚠⚠ The defect (owner, 2026-09-27)
 *
 * On `A-101 Ground Floor Plan.pdf` (ARCH D, from Draft's plotter), dragging the
 * Highlight over "GENERAL NOTES" marked "CANAL BRANCH LIBRARY" in the title
 * block. Measured on that sheet before the fix: a drag 1.5 pt under the
 * heading's baseline produced **69 marks, none of them on the heading**.
 *
 * Cause — `src/ui/textCaretSnap.ts` has the measurement: between runs, the
 * caret APIs return the text layer DIV with a CHILD INDEX read off pdf.js's
 * stacked `<br>` line boxes, so a gap resolved to an unrelated run by DOM
 * order; and the browser's own drag-select then re-wrote the app's focus to
 * that index on every `mousemove`. Two writers, one selection, and neither was
 * positional.
 *
 * ## The fixture: `fixtures/plotted-text.pdf`
 *
 * Built by `tools/make-plotted-text-fixture.mjs` in the plotter's form — 139
 * runs, each `cm`-placed around an identity `Tm` and ending in `T*`, title
 * block first and notes last. The committed Letter fixtures carry two runs and
 * one `<br>`; on them the gap maps to nothing and the defect cannot show.
 *
 * ## The oracle — GEOMETRY, against the FIXTURE's own numbers
 *
 * The target's box comes from the generator (position) and pdf-lib's Helvetica
 * metrics (width) — not from the text layer under test. Each drag must yield at
 * least one mark; the marks must cover ≥ 90 % of the heading's width; and EVERY
 * mark must sit on the heading's line. The decoy — the run the defect actually
 * marked — is checked by name as well.
 *
 * ⚠ **Controls, both of which run first:**
 * - **the trap is ARMED**: the layer holds ≥ 50 `<br>`s, and the raw caret API
 *   at a gap point under the heading answers with the layer DIV, not a run. If
 *   either stops being true, every drag below would pass without testing the
 *   fix, so the probe fails instead.
 * - **the decoy CAN be seen**: a drag straight along "CANAL BRANCH LIBRARY"
 *   yields marks on it, so "no mark on the decoy" is not vacuous.
 *
 *   node tools/canvas-drive/probe-highlighttarget.mjs      (see README.md for setup)
 */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { open } from "./drive.mjs";
import { DECOY, SHEET, TARGET } from "../make-plotted-text-fixture.mjs";

const d = await open({ sample: "plotted-text.pdf" });
const { page } = d;

/* ── the fixture's own boxes, canonical pt (Y-up) ──────────────────────────── */
const metrics = await PDFDocument.create();
const bold = await metrics.embedFont(StandardFonts.HelveticaBold);
const boxOf = (r) => ({
  x0: r.x,
  x1: r.x + bold.widthOfTextAtSize(r.str, r.size),
  y0: r.y - 0.25 * r.size, // descender
  y1: r.y + 0.95 * r.size, // cap height and a margin
});
const T = boxOf(TARGET);
const D = boxOf(DECOY);

d.check(await d.arm("Highlight", { group: /^Annotate/ }), "the Highlight tool armed");

/**
 * Canonical → client through the sheet's OWN on-screen box — the active text
 * layer host, which the app sizes to the page (W × H at the viewport's scale).
 * ⚠ Not `d.pageBox()`: that finds the paper by sampling every 2nd pixel, and a
 * 1-2 px error is 3-6 pt on a fitted ARCH D sheet — the whole size of the gap
 * this probe aims into. The first version of this probe used it and put its
 * "1.5 pt under the baseline" drag on the NOTE LINE below instead.
 */
const box = await page.evaluate(() => {
  const r = document.querySelector(".text-layer.active")?.getBoundingClientRect();
  return r && r.width > 0 ? { left: r.left, top: r.top, w: r.width, h: r.height } : null;
});
if (!box) throw new Error("no active text layer — the Highlight tool did not arm its overlay");
const toClient = (x, y) => ({ x: box.left + (x * box.w) / SHEET.width, y: box.top + box.h - (y * box.h) / SHEET.height });
const ptPerPx = SHEET.width / box.w;

/* ── control 1: the trap is armed ──────────────────────────────────────────── */
/**
 * Walk down from the heading's baseline, ½ pt at a time, to the first point
 * where the raw caret API answers with the layer DIV — the gap between the
 * heading and the note line under it. That MEASURED y is where the decisive
 * drag below runs, so the probe aims at the gap in this browser at this zoom
 * rather than at a y somebody derived.
 */
const armed = await page.evaluate(
  ({ pts }) => {
    const host = document.querySelector(".text-layer.active");
    const caretNode = (x, y) => {
      const pos = document.caretPositionFromPoint?.(x, y);
      return pos ? pos.offsetNode : document.caretRangeFromPoint?.(x, y)?.startContainer;
    };
    const hit = pts.find((p) => host && caretNode(p.x, p.y) === host);
    return { brs: host?.querySelectorAll("br").length ?? 0, gapY: hit ? hit.cy : null };
  },
  {
    pts: Array.from({ length: 20 }, (_, i) => {
      const cy = TARGET.y - 0.5 * (i + 1);
      return { ...toClient((T.x0 + T.x1) / 2, cy), cy };
    }),
  },
);
d.check(armed.brs >= 50, `the text layer stacks ${armed.brs} <br> line boxes (the plotter's T*-per-run structure; need ≥ 50)`);
d.check(
  armed.gapY != null,
  `the raw caret API answers with the layer DIV in the gap under "${TARGET.str}" — ` +
    `${armed.gapY == null ? "found nowhere in 10 pt" : `at ${(TARGET.y - armed.gapY).toFixed(1)} pt under the baseline`}` +
    ` (the DOM-index answer the fix must not trust)`,
);

/* ── one drag, and what it marked ──────────────────────────────────────────── */
async function drag(ax, ay, bx, by) {
  const a = toClient(ax, ay);
  const b = toClient(bx, by);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(a.x + ((b.x - a.x) * i) / 10, a.y + ((b.y - a.y) * i) / 10);
    await page.waitForTimeout(25);
  }
  await page.mouse.up();
  await page.waitForTimeout(600);
  return await page.evaluate(() => {
    const st = window.__amed.scene.getState();
    const id = window.__amed.documents.getState().activeDocId;
    const marks = st.scenes[id].markups
      .filter((m) => m.type === "highlight")
      .map((m) => ({ x0: m.x, x1: m.x + m.width, y0: m.y, y1: m.y + m.height }));
    st.setMarkups(id, []);
    return marks;
  });
}
const overlaps = (m, b) => m.x0 < b.x1 && m.x1 > b.x0 && m.y0 < b.y1 && m.y1 > b.y0;
const onLine = (m, b) => {
  const cy = (m.y0 + m.y1) / 2;
  return cy > b.y0 && cy < b.y1 && m.x0 > b.x0 - 3 && m.x1 < b.x1 + 3;
};
function covered(marks, b) {
  const xs = marks.filter((m) => overlaps(m, b)).map((m) => [Math.max(m.x0, b.x0), Math.min(m.x1, b.x1)]);
  xs.sort((p, q) => p[0] - q[0]);
  let sum = 0;
  let end = b.x0;
  for (const [s, e] of xs) {
    if (e <= end) continue;
    sum += e - Math.max(s, end);
    end = e;
  }
  return sum / (b.x1 - b.x0);
}
const fmt = (ms) => ms.map((m) => `[${m.x0.toFixed(0)},${m.y0.toFixed(0)} ${(m.x1 - m.x0).toFixed(0)}×${(m.y1 - m.y0).toFixed(0)}]`).slice(0, 4).join(" ");

/* ── control 2: the decoy can be seen ──────────────────────────────────────── */
{
  const midY = DECOY.y + 0.35 * DECOY.size;
  const marks = await drag(D.x0 + 1, midY, D.x1 - 1, midY);
  d.check(
    marks.length > 0 && marks.some((m) => overlaps(m, D)),
    `CONTROL — a drag along "${DECOY.str}" marks it (${marks.length} mark(s): ${fmt(marks)})`,
  );
}

/* ── the drags over the heading ────────────────────────────────────────────── */
const midY = TARGET.y + 0.35 * TARGET.size;
const cases = [
  ["through the glyphs", T.x0 - 3, midY, T.x1 + 3, midY],
  ["1.5 pt under the baseline", T.x0 - 3, TARGET.y - 1.5, T.x1 + 3, TARGET.y - 1.5],
  ...(armed.gapY != null
    ? [["IN THE MEASURED GAP under the baseline — where the defect lived", T.x0 - 3, armed.gapY, T.x1 + 3, armed.gapY]]
    : []),
  ["under the baseline to above the caps", T.x0 - 2, TARGET.y - 1.8, T.x1 + 3, TARGET.y + 1.1 * TARGET.size],
  ["from the gap LEFT of the first glyph", T.x0 - 5, midY, T.x1 - 2, midY],
];
for (const [label, ax, ay, bx, by] of cases) {
  const marks = await drag(ax, ay, bx, by);
  const cov = covered(marks, T);
  const stray = marks.filter((m) => !onLine(m, T));
  d.check(marks.length > 0, `${label}: the drag made a highlight (${marks.length} mark(s))`);
  d.check(cov >= 0.9, `${label}: it covers ${(cov * 100).toFixed(0)}% of "${TARGET.str}" (need ≥ 90%)`);
  d.check(
    marks.length > 0 && stray.length === 0,
    `${label}: every mark is on the heading's line — ${stray.length} elsewhere ${fmt(stray)}`,
  );
  d.check(
    marks.length > 0 && !marks.some((m) => overlaps(m, D)),
    `${label}: nothing on "${DECOY.str}"`,
  );
}

/* ── a drag through blank sheet anchors on nothing ─────────────────────────── */
{
  const marks = await drag(1000, 400, 1300, 400);
  d.check(marks.length === 0, `a drag across blank sheet marks nothing — ${marks.length} mark(s) ${fmt(marks)}`);
}
console.log(`  (sheet at ${(1 / ptPerPx).toFixed(3)} px/pt; heading ${(TARGET.size / ptPerPx).toFixed(1)} px tall on screen)`);

process.exit(await d.report("the text Highlight marks the dragged text, positionally, on a plotted sheet"));
