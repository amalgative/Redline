/**
 * PROBE — §H12's **cursor layer**: other people, on the canvas.
 *
 * ## ⚠⚠⚠ THE CHECK THIS PROBE EXISTS FOR IS A NEGATIVE ONE
 *
 * `CanvasStack` stacks four canvases, and **the markup layer is what an export
 * bakes into the PDF**. A peer's cursor and name drawn there would ship inside
 * the drawing — a colleague's identity in a file sent to a client, printed on a
 * sheet, in a record. Nothing in `tsc`, the unit tests or the audit can see
 * which canvas a `fillRect` landed on; only pixels can. So this reads BOTH
 * layers and requires the peer colour on one and absent from the other.
 *
 * ## ⚠⚠ AND A POSITIVE ONE: IT REPAINTS WITH NO GESTURE
 *
 * A peer moving is the only event in this app that must redraw the canvas while
 * the user does nothing at all. Every probe in this directory works by clicking
 * something; this one asserts the screen changed when nobody touched it, which
 * is the whole difference between a live cursor and a stale one.
 *
 * ⚠ It drives `window.__amed.collab` — see `probe-markupsroom.mjs`'s header for
 * why that is the only door. What is NOT proved here is the REPORTING half:
 * that our own pointer leaves the machine. That needs a socket with somebody on
 * the other end, which is §H12.7's two-clients gate and belongs to a host
 * running the server product. `collabPresence.test.ts` holds the throttling
 * rules; this holds the drawing.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-collabcursors.mjs
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;

/** ⚠ A colour nothing else in this app draws, so a hit is unambiguously a peer.
 *  The real one is `colorForClient`'s hsl; the store is written directly here,
 *  so the value is ours to choose and choosing a loud one is the point. */
const PEER_GREEN = "#00ff00";

/**
 * Green pixels on the TOP canvas (interaction, z4) and on the MARKUP one (z3).
 *
 * ⚠⚠ **By z-index, not by array order.** `drive.mjs` learned this the hard way
 * when the stack grew a fourth canvas and `stack[1]` silently became the wash;
 * every measurement then read an empty layer and reported the app as broken.
 */
const green = () =>
  page.evaluate(() => {
    const byParent = new Map();
    for (const c of document.querySelectorAll("canvas")) {
      if (!byParent.has(c.parentElement)) byParent.set(c.parentElement, []);
      byParent.get(c.parentElement).push(c);
    }
    let stack = null;
    for (const [, cs] of byParent) {
      if (cs.length < 3) continue;
      const z = cs.slice().sort((a, b) => Number(a.style.zIndex || 0) - Number(b.style.zIndex || 0));
      if (!stack || z[0].width * z[0].height > stack[0].width * stack[0].height) stack = z;
    }
    if (!stack) return null;
    const scan = (c) => {
      const px = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
      let n = 0, minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i] > 60 || px[i + 1] < 190 || px[i + 2] > 60 || px[i + 3] < 128) continue;
        const p = i / 4;
        const x = p % c.width, y = (p / c.width) | 0;
        n += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      return { n, minX, minY, maxX, maxY };
    };
    const top = stack[stack.length - 1];
    const raster = stack[0];
    const wash = stack.find((c) => c.style.mixBlendMode === "multiply") ?? null;
    const markup = stack.filter((c) => c !== raster && c !== wash && c !== top)[0];
    return { top: scan(top), markup: markup ? scan(markup) : null };
  });

/** Put peers in the real store — the only way `displaced`/`peers` are ever set. */
const setPeers = (peers) =>
  page.evaluate((p) => window.__amed.collab.setState({ peers: p, state: { phase: "joined", clock: 0 } }), peers);

async function arm(label, group) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.waitForTimeout(250);
  const parent = page
    .locator(".menu-dropdown .menu-parent", { has: page.getByText(group, { exact: true }) })
    .first();
  if (await parent.isVisible().catch(() => false)) await parent.hover();
  await page.waitForTimeout(250);
  const item = page
    .locator(".menu-dropdown .menu-item:not(.disabled)", { has: page.getByText(label, { exact: true }) })
    .first();
  const ok = await item.isVisible().catch(() => false);
  if (ok) await item.click();
  await page.waitForTimeout(400);
  return ok;
}

/* ── a markup for a peer to have selected ─────────────────────────────────── */

d.check(await arm("Rectangle", "Draw"), "the Rectangle tool armed");
await d.dragCanonical(120, 480, 260, 580, { size: PAGE });
await page.waitForTimeout(600);
d.check((await d.countRows()) === 1, "one markup is on the sheet");

const markupId = await page.evaluate(() => {
  const a = window.__amed;
  return a.scene.getState().scenes[a.documents.getState().activeDocId].markups[0].id;
});

/* ── ⚠ the baseline: nothing green before anybody is here ─────────────────── */

const before = await green();
d.check(before !== null, "the canvas stack was found");
d.check(before.top.n === 0, `⚠ THE BASELINE: nothing draws this colour on its own (${before.top.n} px)`);

/* ── ⚠⚠ a peer appears with NO gesture at all ─────────────────────────────── */

/**
 * ⚠⚠⚠ **NOTHING IS CLICKED BETWEEN THESE TWO READS.** If the canvas only
 * repainted on a gesture, a colleague's cursor would appear the next time the
 * user happened to move their mouse — which is to say, never while they are
 * reading. The `useCollabStore` subscription in `Viewport.tsx` is the only
 * thing standing between here and that.
 */
await setPeers([
  { clientId: "c1", name: "Ada", color: PEER_GREEN, page: 0, selection: [], cursor: { x: 400, y: 300 } },
]);
await page.waitForTimeout(700);
const one = await green();
d.check(one.top.n > 0, `⚠⚠⚠ a peer's cursor appears with NO gesture (${one.top.n} px)`);
d.check(one.top.n > 40, `…and it is a cursor and a name tag, not a stray pixel (${one.top.n} px)`);

/**
 * ⚠⚠⚠ **THE NEGATIVE CHECK — a peer must never reach the layer that is BAKED
 * INTO THE EXPORTED PDF.** Drawing a cursor on the markup canvas would put a
 * colleague's name and pointer inside every file saved from this document. No
 * other instrument in this repo can tell which canvas a draw call landed on.
 */
d.check(
  one.markup !== null && one.markup.n === 0,
  `⚠⚠⚠ the peer is NOT on the markup layer, so an export cannot bake them in (${one.markup?.n} px)`,
);

/* ── ⚠ it follows them ────────────────────────────────────────────────────── */

await setPeers([
  { clientId: "c1", name: "Ada", color: PEER_GREEN, page: 0, selection: [], cursor: { x: 150, y: 650 } },
]);
await page.waitForTimeout(700);
const moved = await green();
d.check(moved.top.n > 0, "…and it is still drawn after the move");
d.check(
  Math.abs(moved.top.minX - one.top.minX) > 20 || Math.abs(moved.top.minY - one.top.minY) > 20,
  `⚠ the cursor MOVED rather than being redrawn in place (${one.top.minX},${one.top.minY} → ${moved.top.minX},${moved.top.minY})`,
);

/* ── ⚠⚠⚠ a peer on another page is not on this sheet ──────────────────────── */

/**
 * ⚠⚠⚠ Without the page filter every cursor in a 300-sheet set lands on whatever
 * page is in front, at coordinates that mean nothing there. It reads as cursors
 * teleporting around the drawing rather than as a missing filter, which is why
 * it would survive a look.
 */
await setPeers([
  { clientId: "c1", name: "Ada", color: PEER_GREEN, page: 7, selection: [], cursor: { x: 400, y: 300 } },
]);
await page.waitForTimeout(700);
d.check((await green()).top.n === 0, "⚠⚠⚠ a peer looking at another page draws nothing on this one");

/* ── selections ───────────────────────────────────────────────────────────── */

/**
 * ⚠ No cursor at all on this one, deliberately: a peer who has selected
 * something but whose pointer has not moved since they joined still has a
 * position worth showing, and an outline is the whole drawing in that case.
 */
await setPeers([
  { clientId: "c1", name: "Ada", color: PEER_GREEN, page: 0, selection: [markupId] },
]);
await page.waitForTimeout(700);
const sel = await green();
d.check(sel.top.n > 0, `a peer's selection is outlined with no cursor of their own (${sel.top.n} px)`);
d.check(
  Math.abs(sel.top.minX - moved.top.minX) > 20 || Math.abs(sel.top.minY - moved.top.minY) > 20,
  "⚠ the outline is somewhere else than the cursor was — it is the MARKUP it is drawn around",
);
d.check(sel.markup.n === 0, "⚠⚠ and the outline is not on the markup layer either");

/**
 * ⚠⚠ A selection arrives as bare ids. An id we cannot resolve — a markup we
 * have not received, or one we have seen deleted — must outline NOTHING rather
 * than draw a box at a default position.
 */
await setPeers([{ clientId: "c1", name: "Ada", color: PEER_GREEN, page: 0, selection: ["no-such-markup"] }]);
await page.waitForTimeout(700);
d.check((await green()).top.n === 0, "⚠⚠ an unresolvable selection outlines nothing");

/* ── and they leave ───────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **ABSENCE IS DEPARTURE** — the wire carries the whole roster and there is
 * no `leave` frame, so an empty list is how somebody closing their tab reaches
 * us. A cursor left behind after that is the classic presence bug, and it is
 * indistinguishable on screen from a colleague who has stopped moving.
 */
await setPeers([
  { clientId: "c1", name: "Ada", color: PEER_GREEN, page: 0, selection: [], cursor: { x: 400, y: 300 } },
]);
await page.waitForTimeout(700);
d.check((await green()).top.n > 0, "a peer is back on the canvas");
await setPeers([]);
await page.waitForTimeout(700);
d.check((await green()).top.n === 0, "⚠⚠ an empty roster takes the cursor away — absence IS departure");

process.exit(await d.report("§H12 — the cursor layer: peers on the canvas, and never on the layer that exports"));
