/**
 * PROBE — the cutout tools (§645 Polygon Cutout, §647 Ellipse Cutout), driven by
 * real clicks and drags on the canvas.
 *
 * These were in the same bucket as Dynamic Fill: a polygon cutout is a sequence
 * of canvas clicks closed by a double-click, so trap 10 said it could be wired
 * and unit-tested but never driven. What that leaves untested is not the
 * geometry — `cutouts.ts` has its own tests — but the whole chain around it:
 * whether the click reaches the tool, whether the tool finds the Area UNDER the
 * cursor, whether the double-click closes rather than adding a vertex, and
 * whether the subtraction reaches the number the user reads.
 *
 * ⚠ It chains onto a real Dynamic Fill rather than a hand-built markup, so the
 * Area being cut is one the app itself produced. A void cut out of a fixture
 * markup would prove less: the interesting failure is a cutout that lands on
 * geometry the fill made, in canonical coordinates the fill chose.
 *
 * The oracle is arithmetic, not a screenshot: cut a void of known size and the
 * measured area must DROP BY THAT VOID. §645's own warning is that a bad cutout
 * stays plausible — "the total is just too small" — so a probe that only checked
 * "the number changed" would pass on exactly the defect the feature guards.
 *
 *   node tools/canvas-drive/probe-cutouts.mjs      (see README.md for setup)
 */
import { open, RECT } from "./drive.mjs";

const d = await open({ measurementColumn: true });

/* ── an Area to cut from ──────────────────────────────────────────────────── */

d.check(await d.arm("Dynamic Fill"), "Dynamic Fill armed");
await d.clickCanonical(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2);
await d.page.waitForTimeout(9000);

const filled = await d.measurementOf(0);
d.check(filled !== null && filled > 1000, `a fill produced an Area to cut from: ${filled} pt²`);

/* ── §645 Polygon Cutout ──────────────────────────────────────────────────── */

// A 40 × 30 rectangle well inside the filled area, drawn as four clicks and
// closed by double-clicking the last vertex.
const V = { x: RECT.x + 30, y: RECT.y + 30, w: 40, h: 30 };
const VOID_AREA = V.w * V.h;

d.check(await d.arm("Polygon Cutout"), "Polygon Cutout armed");
await d.clickCanonical(V.x, V.y);
await d.clickCanonical(V.x + V.w, V.y);
await d.clickCanonical(V.x + V.w, V.y + V.h);
// ⚠ The close is a DOUBLE-click on the final vertex, not a click on the first.
// If it registered as an ordinary click the ring would be left open and the tool
// still armed — which looks identical to a click that never arrived.
await d.doubleClickCanonical(V.x, V.y + V.h);
await d.page.waitForTimeout(3000);

const afterPoly = await d.measurementOf(0);
d.check(afterPoly !== null && afterPoly < filled, `the polygon cutout REDUCED the area (${filled} → ${afterPoly} pt²)`);

const polyRemoved = filled - afterPoly;
// 2% covers the fill's own ~1 px boundary discretisation on the void's edges;
// the point is that it removed the void's area and not some other number.
const polyOk = Math.abs(polyRemoved - VOID_AREA) / VOID_AREA < 0.02;
d.check(polyOk, `it removed the VOID's area, not some other number: ${polyRemoved.toFixed(1)} pt² vs ${VOID_AREA} expected`);

d.check((await d.error()) === "", "a cutout that landed inside reports no error");

/* ── §647 Ellipse Cutout ──────────────────────────────────────────────────── */

// Dragged, not clicked: the bounding box of a 30 × 20 ellipse, also inside.
const E = { x: RECT.x + 100, y: RECT.y + 30, w: 30, h: 20 };
const ELLIPSE_AREA = Math.PI * (E.w / 2) * (E.h / 2);

const beforeEllipse = afterPoly;
d.check(await d.arm("Ellipse Cutout"), "Ellipse Cutout armed");
await d.dragCanonical(E.x, E.y, E.x + E.w, E.y + E.h);
await d.page.waitForTimeout(3000);

const afterEllipse = await d.measurementOf(0);
d.check(
  afterEllipse !== null && afterEllipse < beforeEllipse,
  `the ellipse cutout REDUCED the area again (${beforeEllipse} → ${afterEllipse} pt²)`,
);

const ellRemoved = beforeEllipse - afterEllipse;
// ⚠ 3%, not 2%: the ellipse is stored as a 64-segment polygon (ELLIPSE_SEGMENTS),
// and an inscribed 64-gon is ~0.13% under the true ellipse by construction. The
// tolerance has to admit the sampling the feature deliberately chose.
const ellOk = Math.abs(ellRemoved - ELLIPSE_AREA) / ELLIPSE_AREA < 0.03;
d.check(ellOk, `it removed πab/4, not the bounding box: ${ellRemoved.toFixed(1)} pt² vs ${ELLIPSE_AREA.toFixed(1)} expected (box would be ${E.w * E.h})`);

/* ── the refusal (§645: a cutout outside the shape is REFUSED) ────────────── */

/**
 * ⚠⚠ THE DRAG MUST START ON THE AREA, and getting this wrong makes the control
 * vacuous. `resolveTarget` prefers a SELECTED area and otherwise hit-tests under
 * the cursor. Nothing is selected at this point in the run, so the hit-test is the
 * path this drag takes: begun on open sheet it resolves NO target, and the tool
 * correctly does nothing at all — no change, no message.
 * ⚠ *(This note used to say arming a tool from the Tools menu clears the selection,
 * "so the hit-test is the only path a menu-armed cutout ever takes". That was the
 * defect, not a fact about the tool; fixed 2026-10-02 and driven at the end of this
 * file.)*
 *
 * That silence is not the refusal §645 describes. The refusal is for a cutout
 * that HAS a target and does not lie within it — so this drag starts inside the
 * filled rectangle and ends well outside it. An earlier version of this probe
 * dragged entirely on open sheet and read the (correct) silence as a defect.
 */
const outsideBefore = await d.measurementOf(0);
d.check(await d.arm("Ellipse Cutout"), "Ellipse Cutout re-armed for the refusal");
await d.dragCanonical(RECT.x + 20, RECT.y + 20, RECT.x + RECT.w + 120, RECT.y + RECT.h + 120);
await d.page.waitForTimeout(3000);

const outsideAfter = await d.measurementOf(0);
d.check(outsideAfter === outsideBefore, `a cutout crossing the boundary changed nothing (${outsideAfter} pt²)`);
const refusal = await d.error();
d.check(/crosses the measurement/i.test(refusal), `and it SAID SO: "${refusal.slice(0, 55)}…"`);

/* ── a SELECTED Area wins over the one under the click ────────────────────── */

/**
 * ⛔⛔ **UNREACHABLE ON SCREEN UNTIL 2026-10-02.** `resolveTarget` prefers the selected
 * Area, and this probe's own note above records why it never ran: arming a tool cleared
 * the selection. So with one Area inside another — a room inside a floor plate — the
 * OUTER one could not be cut where the inner one covered it; the void always went to
 * whichever was on top under the first click.
 *
 * Two Areas added through the store, clear of everything drawn above, the inner
 * one LAST so it is on top. The outer is selected, the tool armed FROM THE MENU, and the
 * void drawn with real clicks wholly inside the inner one.
 * ⚠ The oracle is which markup gained a cutout — not an area, which both would lose.
 */
const NEST = { outer: { x: 300, y: 300, s: 200 }, inner: { x: 340, y: 340, s: 120 } };
const sq = ({ x, y, s }) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const nested = await d.page.evaluate(async ({ outer, inner }) => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const base = { type: "area", page: 0, layerId: null, author: "probe", createdAt: 0, subject: "Area",
    strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid" };
  const s = useSceneStore.getState();
  s.setActiveTool("select");
  s.addMarkup(docId, { ...base, id: "nest-outer", points: outer });
  s.addMarkup(docId, { ...base, id: "nest-inner", points: inner });
  s.setSelection(docId, ["nest-outer"]);
  return { docId, selected: useSceneStore.getState().scenes[docId].selection };
}, { outer: sq(NEST.outer), inner: sq(NEST.inner) });
d.check(nested.selected.length === 1 && nested.selected[0] === "nest-outer", "two nested Areas exist and the OUTER one is selected");

const sceneNow = () => d.page.evaluate(async (docId) => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const sc = useSceneStore.getState().scenes[docId];
  const n = (id) => sc.markups.find((m) => m.id === id)?.cutouts?.length ?? 0;
  return { selection: sc.selection, outer: n("nest-outer"), inner: n("nest-inner"), tool: useSceneStore.getState().activeTool };
}, nested.docId);

d.check(await d.arm("Polygon Cutout"), "Polygon Cutout armed from the Tools menu");
const armed = await sceneNow();
d.check(armed.tool === "polygoncutout", `…and it really is the active tool (${armed.tool})`);
d.check(armed.selection.length === 1 && armed.selection[0] === "nest-outer", `⛔⛔ arming it KEPT the selection — it used to clear it (${JSON.stringify(armed.selection)})`);

const N = { x: NEST.inner.x + 30, y: NEST.inner.y + 30, w: 40, h: 30 };
await d.clickCanonical(N.x, N.y);
await d.clickCanonical(N.x + N.w, N.y);
await d.clickCanonical(N.x + N.w, N.y + N.h);
await d.doubleClickCanonical(N.x, N.y + N.h);
await d.page.waitForTimeout(3000);
const cut = await sceneNow();
d.check(cut.outer === 1, `⛔⛔ the void went to the SELECTED (outer) Area (${cut.outer} cutout)`);
d.check(cut.inner === 0, `…and NOT to the inner one that was on top under every click (${cut.inner})`);
d.check((await d.error()) === "", `no error (${await d.error()})`);

/* The control: with NOTHING selected, the same clicks go to the Area on top. */
await d.page.evaluate(async (docId) => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  useSceneStore.getState().setActiveTool("select");
  useSceneStore.getState().setSelection(docId, []);
}, nested.docId);
d.check(await d.arm("Polygon Cutout"), "Polygon Cutout armed again, nothing selected");
const M = { x: NEST.inner.x + 30, y: NEST.inner.y + 75, w: 40, h: 25 };
await d.clickCanonical(M.x, M.y);
await d.clickCanonical(M.x + M.w, M.y);
await d.clickCanonical(M.x + M.w, M.y + M.h);
await d.doubleClickCanonical(M.x, M.y + M.h);
await d.page.waitForTimeout(3000);
const cut2 = await sceneNow();
d.check(cut2.inner === 1 && cut2.outer === 1, `⚠ the control: unselected, the void goes to the Area under the click (inner ${cut2.inner}, outer ${cut2.outer})`);

process.exit(await d.report("cutouts — polygon and ellipse, on an Area a real fill made; and a SELECTED Area wins"));
