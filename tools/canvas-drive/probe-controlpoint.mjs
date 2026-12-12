/**
 * PROBE — §722 Convert Control Point: a poly vertex toggles between a corner
 * and an arc, and the LINE ACTUALLY BENDS.
 *
 * ⚠⚠ **Unit tests cannot finish this feature.** `scene/vertexArc.test.ts` proves
 * the toggle sets a flag and `scene/polyChain.test.ts` proves the flag produces
 * a curved chain of points — and both would still pass if the renderer never
 * read that chain, if the menu item never appeared, or if it appeared and could
 * not be pressed. Rule 81 exists because of a dialog that shipped with eight
 * invented class names, typechecked and unit-tested green.
 *
 * ## The oracle is analytic, and the geometry is chosen to make it sharp
 *
 * Vertices (80,250) (160,290) (240,250). The circle through them is centred
 * (160,190) with r=100 — check: 80² + 60² = 100². At x=120 the ARC is at
 * y≈281.7, while the straight segment from (80,250) to (160,290) is at y=270.
 *
 * So a box around **(120, 282)** contains ink when the vertex is an arc and
 * NONE when it is a corner, ~12pt clear of the straight line. That gap is the
 * measurement; nothing here trusts a screenshot to "look curved".
 *
 * ⚠ Reads the MARKUP LAYER alone. The composite cannot be colour-thresholded —
 * strokes draw at `strokeOpacity` and land between ink and paper — and the
 * markup layer is transparent except where a markup is, so `alpha > 0` IS the
 * mark.
 *
 *   node tools/canvas-drive/probe-controlpoint.mjs      (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;

const V = [
  [80, 250],
  [160, 290],
  [240, 250],
];

/** The portaled menu's item labels, or [] when no menu is up. */
const menuItems = () =>
  page.evaluate(() => {
    const pop = document.querySelector(".uisel-popup");
    if (!pop) return [];
    return [...pop.querySelectorAll("[role=menuitem]")].map((b) => b.innerText.trim()).filter(Boolean);
  });

/**
 * ⚠⚠ A REAL MOUSE PRESS. `ContextMenu`'s items are `div[role=menuitem]` with an
 * `onPointerDown` handler — no `onClick`, no `<button>` — so `el.click()` from
 * script does nothing and every assertion after it passes vacuously. This trap
 * is recorded in `probe-contextmenu.mjs` and cost that probe a rewrite.
 */
async function chooseItem(label) {
  const box = await page.evaluate((want) => {
    const pop = document.querySelector(".uisel-popup");
    const el = [...(pop?.querySelectorAll("[role=menuitem]") ?? [])].find(
      (b) => b.innerText.trim() === want,
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!box) return false;
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(900);
  return true;
}

const rightClickCanonical = async (x, y) => {
  const p = await d.toClient(x, y, PAGE);
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.waitForTimeout(600);
};

const escape = async () => {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
};

/** Markup-layer ink inside a canonical box, as a pixel count. */
async function inkIn(cx, cy, half) {
  const a = await d.toClient(cx - half, cy + half, PAGE); // top-left on screen (Y flips)
  const b = await d.toClient(cx + half, cy - half, PAGE); // bottom-right
  const box = await page.evaluate(
    ([l, t, r, bo]) => {
      const c = document.querySelector("canvas");
      const rect = c.getBoundingClientRect();
      const sx = c.width / rect.width;
      const sy = c.height / rect.height;
      return {
        x: Math.round((l - rect.left) * sx),
        y: Math.round((t - rect.top) * sy),
        w: Math.max(1, Math.round((r - l) * sx)),
        h: Math.max(1, Math.round((bo - t) * sy)),
      };
    },
    [a.x, a.y, b.x, b.y],
  );
  return await d.onLayers(
    new Function(
      "L",
      `const {w,h,markup}=L; const B=${JSON.stringify(box)}; let n=0;
       for (let y=B.y; y<B.y+B.h; y++) for (let x=B.x; x<B.x+B.w; x++) {
         if (x<0||y<0||x>=w||y>=h) continue;
         if (markup[(y*w+x)*4+3] > 0) n++;
       }
       return n;`,
    ),
  );
}

/* ── draw a 3-vertex polyline ─────────────────────────────────────────────── */

d.check(await d.arm("Polyline"), "the Polyline tool armed");
for (const [x, y] of V) {
  await d.clickCanonical(x, y, { size: PAGE });
  await page.waitForTimeout(200);
}
await d.doubleClickCanonical(V[2][0], V[2][1], { size: PAGE });
await page.waitForTimeout(600);

/**
 * ⚠ The scene comes off `window.__amed.scene`, the DEV store bridge App.tsx
 * exposes. Its own comment says why: a dynamic `import()` of the store module
 * yields a DIFFERENT instance with empty state, so reading it that way reports
 * zero however well the import worked.
 */
const polys = () =>
  page.evaluate(() => {
    const st = window.__amed?.scene?.getState();
    const id = window.__amed?.documents?.getState()?.activeDocId;
    if (!st || !id) return null;
    return (st.scenes[id]?.markups ?? []).filter((m) => m.type === "polyline");
  });

const drawn = (await polys())?.length ?? -1;
d.check(drawn === 1, `one polyline is on the sheet (${drawn})`);

/* ── the CONTROL: straight, so the test box is empty ──────────────────────── */

const straightInk = await inkIn(120, 282, 4);
d.check(
  straightInk === 0,
  `⚠ CONTROL — with a corner vertex the arc's box is empty (${straightInk} px). ` +
    "If this is already inked the measurement proves nothing.",
);

/* ── the menu offers it, and says what it WILL do ─────────────────────────── */

await rightClickCanonical(160, 290);
const items1 = await menuItems();
d.check(items1.length > 0, `the context menu opened (${items1.length} items)`);
d.check(
  items1.includes("Convert point to arc"),
  `the menu offers "Convert point to arc" (saw: ${items1.join(" · ")})`,
);
d.check(
  !items1.includes("Convert point to corner"),
  "…and NOT the opposite label — it must say what it will DO, not what the vertex is",
);

/* ── press it, and measure the bend ───────────────────────────────────────── */

d.check(await chooseItem("Convert point to arc"), "the item was pressed (a real pointerdown)");

const arcInk = await inkIn(120, 282, 4);
d.check(
  arcInk > 0,
  `⚠⚠ THE LINE ACTUALLY BENT — ink at the arc's computed position (${arcInk} px, was ${straightInk})`,
);

const flagged = (await polys())?.[0]?.points?.[1]?.arc ?? null;
d.check(flagged === true, `…and the model agrees the middle vertex is an arc (${flagged})`);

/* ── the label flips, and toggling back restores the corner ───────────────── */

await escape();
await rightClickCanonical(160, 290);
const items2 = await menuItems();
d.check(
  items2.includes("Convert point to corner"),
  `the label flipped once it IS an arc (saw: ${items2.join(" · ")})`,
);

d.check(await chooseItem("Convert point to corner"), "the reverse item was pressed");
const backInk = await inkIn(120, 282, 4);
d.check(backInk === 0, `toggling back straightened it (${backInk} px)`);

const cleared = (await polys())?.[0]?.points?.[1]?.arc ?? "gone";
d.check(cleared === "gone", `…and the key is DELETED, not left as \`arc: false\` (${cleared})`);

/* ── the endpoint is refused, not offered-and-inert ───────────────────────── */

await escape();
await rightClickCanonical(80, 250);
const items3 = await menuItems();
d.check(
  items3.length > 0 && !items3.some((t) => t.startsWith("Convert point to")),
  `⚠ an OPEN chain's endpoint is not offered the toggle (saw: ${items3.join(" · ")})`,
);
await escape();

process.exit(await d.report("§722 Convert Control Point — the menu, the bend, and the refusal"));
